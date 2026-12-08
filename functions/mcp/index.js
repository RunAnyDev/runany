/**
 * The MCP server of runany.dev.
 *
 * It speaks the Streamable HTTP transport and exposes the public article
 * archive: the same archive the A2A endpoint at /a2a/v1 answers questions
 * about, and the same archive the API at /api/posts serves.
 *
 * Two protocol eras are served at once, as the specification's compatibility
 * matrix describes:
 *
 *   - Modern (2026-07-28): every request declares its protocol version in
 *     params._meta, the MCP-Protocol-Version header carries the same value,
 *     and the SEP-2243 mirror headers Mcp-Method and Mcp-Name are checked
 *     against the body. Every result carries resultType.
 *   - Legacy (2025-11-25 and 2025-06-18): the client opens with an
 *     initialize handshake and no resultType is emitted.
 *
 * The server is stateless. It opens no SSE stream, it mints no session id,
 * and an inbound Mcp-Session-Id header is ignored. Reading is anonymous,
 * exactly as documented in /auth.md.
 */

import {
  findPost,
  listTopics,
  loadPosts,
  postsWithCategory,
  postsWithTag,
  readArticleText,
  scorePost,
  tokenize,
} from '../_lib/archive.js';
import {
  LEGACY_PROTOCOL_VERSIONS,
  MCP_DESCRIPTION,
  MCP_NAME,
  MCP_TITLE,
  MCP_VERSION,
  MODERN_PROTOCOL_VERSION,
  ORIGIN,
  PROMPTS,
  RESOURCES,
  RESOURCE_TEMPLATES,
  SERVER_CAPABILITIES,
  SERVER_ICONS,
  SERVER_INSTRUCTIONS,
  SUPPORTED_PROTOCOL_VERSIONS,
  TOOLS,
} from '../_lib/mcp-config.js';

const JSON_RPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  HEADER_MISMATCH: -32020,
  UNSUPPORTED_PROTOCOL_VERSION: -32022,
};

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;

/** How many articles the runany://posts resource carries. */
const RECENT_RESOURCE_COUNT = 20;

/** The header the modern revision mirrors the protocol version into. */
const PROTOCOL_VERSION_HEADER = 'MCP-Protocol-Version';

/** The header the modern revision mirrors the method into. */
const METHOD_HEADER = 'Mcp-Method';

/** The header the modern revision mirrors the tool, prompt or resource name into. */
const NAME_HEADER = 'Mcp-Name';

/** The _meta member the modern revision carries the protocol version in. */
const PROTOCOL_VERSION_META = 'io.modelcontextprotocol/protocolVersion';

/** The _meta member the modern revision carries the server identity in. */
const SERVER_INFO_META = 'io.modelcontextprotocol/serverInfo';

export async function onRequest({ request, env }) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  if (request.method !== 'POST') {
    return new Response(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: {
          code: JSON_RPC_ERRORS.INVALID_REQUEST,
          message: 'This MCP endpoint accepts POST. It opens no SSE stream and mints no session.',
        },
      })}\n`,
      { status: 405, headers: responseHeaders(null) },
    );
  }

  let payload;

  try {
    payload = await request.json();
  } catch {
    return rpcError(null, JSON_RPC_ERRORS.PARSE_ERROR, 'Request body is not valid JSON.', 400);
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return rpcError(null, JSON_RPC_ERRORS.INVALID_REQUEST, 'Request must be a JSON-RPC object.');
  }

  const { id = null, method, params } = payload;

  if (typeof method !== 'string' || !method) {
    return rpcError(id, JSON_RPC_ERRORS.INVALID_REQUEST, 'Request is missing the "method" member.');
  }

  const negotiation = negotiate(request, method, params);

  if (negotiation.error) {
    return negotiation.error;
  }

  const { version, era } = negotiation;

  if (id === null) {
    // A notification. The server has nothing to answer.
    return new Response(null, { status: 202, headers: responseHeaders(version) });
  }

  try {
    const result = await dispatch(method, params, env, request, version, era);

    if (result && result.error) {
      return rpcError(id, result.error.code, result.error.message, result.error.status, version, result.error.data);
    }

    return rpcResult(id, result.result, version, era);
  } catch (err) {
    return rpcError(
      id,
      JSON_RPC_ERRORS.INVALID_REQUEST,
      'The server could not answer this request.',
      200,
      version,
      { detail: err instanceof Error ? err.message : String(err) },
    );
  }
}

/**
 * Work out which protocol revision the client speaks and check the headers
 * that revision requires.
 *
 * The era follows the resolved version, not the presence of a header: a
 * client that announces 2026-07-28 in _meta is a modern client even when it
 * omits the header, and the modern rules then apply to it.
 *
 * @param {Request} request incoming request
 * @param {string} method the method being called
 * @param {object} params the request parameters
 * @returns {{version: string, era: 'modern'|'legacy'}|{error: Response}}
 */
function negotiate(request, method, params) {
  const headerVersion = (request.headers.get(PROTOCOL_VERSION_HEADER) || '').trim();
  const metaVersion = (params?._meta?.[PROTOCOL_VERSION_META] || '').trim();

  if (headerVersion && metaVersion && headerVersion !== metaVersion) {
    return {
      error: rpcError(
        null,
        JSON_RPC_ERRORS.HEADER_MISMATCH,
        `Header mismatch: ${PROTOCOL_VERSION_HEADER} header value "${headerVersion}" does not match body value "${metaVersion}"`,
        400,
      ),
    };
  }

  const requested = headerVersion || metaVersion;

  if (!requested) {
    // No version anywhere. The initialize handshake announces its version in
    // the body, and every other revision that this server speaks sends the
    // header, so the newest legacy revision is the safe assumption.
    return { version: LEGACY_PROTOCOL_VERSIONS[0], era: 'legacy' };
  }

  if (!SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) {
    return {
      error: rpcError(
        null,
        JSON_RPC_ERRORS.UNSUPPORTED_PROTOCOL_VERSION,
        `Unsupported protocol version "${requested}". This server speaks ${SUPPORTED_PROTOCOL_VERSIONS.join(', ')}.`,
        400,
        null,
        { supported: SUPPORTED_PROTOCOL_VERSIONS, requested },
      ),
    };
  }

  if (requested !== MODERN_PROTOCOL_VERSION) {
    return { version: requested, era: 'legacy' };
  }

  const headerError = checkModernHeaders(request, method, params);

  if (headerError) return { error: headerError };

  return { version: requested, era: 'modern' };
}

/**
 * Check the headers the modern revision requires.
 *
 * Mcp-Method and Mcp-Name mirror members of the request body. The
 * specification requires all three standard headers on a modern request and
 * requires the server to reject a request whose headers disagree with the
 * body, so a missing or a mismatching header is a HeaderMismatch error.
 *
 * @param {Request} request incoming request
 * @param {string} method the method being called
 * @param {object} params the request parameters
 * @returns {Response | null} the error response, or null when the headers agree
 */
function checkModernHeaders(request, method, params) {
  if (!request.headers.get(PROTOCOL_VERSION_HEADER)) {
    return rpcError(
      null,
      JSON_RPC_ERRORS.HEADER_MISMATCH,
      `Header mismatch: the ${PROTOCOL_VERSION_HEADER} header is required on a ${MODERN_PROTOCOL_VERSION} request`,
      400,
    );
  }

  const methodHeader = (request.headers.get(METHOD_HEADER) || '').trim();

  if (!methodHeader) {
    return rpcError(
      null,
      JSON_RPC_ERRORS.HEADER_MISMATCH,
      `Header mismatch: the ${METHOD_HEADER} header is required on a ${MODERN_PROTOCOL_VERSION} request`,
      400,
    );
  }

  if (methodHeader !== method) {
    return rpcError(
      null,
      JSON_RPC_ERRORS.HEADER_MISMATCH,
      `Header mismatch: ${METHOD_HEADER} header value "${methodHeader}" does not match body value "${method}"`,
      400,
    );
  }

  const nameHeader = (request.headers.get(NAME_HEADER) || '').trim();
  const bodyName = bodyNameFor(method, params);

  if (bodyName === null) return null;

  if (!nameHeader) {
    return rpcError(
      null,
      JSON_RPC_ERRORS.HEADER_MISMATCH,
      `Header mismatch: the ${NAME_HEADER} header is required for "${method}" on a ${MODERN_PROTOCOL_VERSION} request`,
      400,
    );
  }

  if (nameHeader !== bodyName) {
    return rpcError(
      null,
      JSON_RPC_ERRORS.HEADER_MISMATCH,
      `Header mismatch: ${NAME_HEADER} header value "${nameHeader}" does not match body value "${bodyName}"`,
      400,
    );
  }

  return null;
}

/**
 * The name a request carries for the methods the specification mirrors into
 * the Mcp-Name header.
 *
 * @param {string} method the method being called
 * @param {object} params the request parameters
 * @returns {string | null}
 */
function bodyNameFor(method, params) {
  if (method === 'tools/call') return typeof params?.name === 'string' ? params.name : '';
  if (method === 'prompts/get') return typeof params?.name === 'string' ? params.name : '';
  if (method === 'resources/read') return typeof params?.uri === 'string' ? params.uri : '';

  return null;
}

/**
 * Run the requested method.
 *
 * @param {string} method the method being called
 * @param {object} params the request parameters
 * @param {object} env the bindings
 * @param {Request} request incoming request
 * @param {string} version the negotiated protocol version
 * @param {'modern'|'legacy'} era the protocol era
 * @returns {Promise<{result: object}|{error: {code: number, message: string, status?: number, data?: unknown}}>}
 */
async function dispatch(method, params, env, request, version, era) {
  switch (method) {
    case 'initialize':
      // The handshake belongs to the legacy revisions. A modern client that
      // sends it gets an error that names the versions this server speaks,
      // because a legacy client has no way to move forward from that error.
      if (era === 'modern') {
        return {
          error: {
            code: JSON_RPC_ERRORS.METHOD_NOT_FOUND,
            message: `"initialize" belongs to the legacy protocol revisions. This server speaks ${SUPPORTED_PROTOCOL_VERSIONS.join(', ')}.`,
            status: 404,
          },
        };
      }

      return { result: initializeResult(params) };
    case 'server/discover':
      return { result: discoverResult() };
    case 'ping':
      return { result: {} };
    case 'logging/setLevel':
      return { result: {} };
    case 'tools/list':
      return { result: { tools: TOOLS } };
    case 'tools/call':
      return { result: await callTool(params, env, request) };
    case 'resources/list':
      return { result: { resources: RESOURCES } };
    case 'resources/templates/list':
      return { result: { resourceTemplates: RESOURCE_TEMPLATES } };
    case 'resources/read': {
      const outcome = await readResource(params, env, request);

      // A failed read is a JSON-RPC error, not a result that carries one.
      return outcome.error ? outcome : { result: outcome };
    }
    case 'prompts/list':
      return { result: { prompts: PROMPTS } };
    case 'prompts/get': {
      const outcome = getPrompt(params);

      return outcome.error ? outcome : { result: outcome };
    }
    default:
      return {
        error: {
          code: JSON_RPC_ERRORS.METHOD_NOT_FOUND,
          message: `Unknown method "${method}".`,
          status: era === 'modern' ? 404 : 200,
        },
      };
  }
}

/**
 * The result of the initialize handshake.
 *
 * @param {object} params the request parameters
 * @returns {object}
 */
function initializeResult(params) {
  const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';

  // The specification says to answer with the requested version when it is
  // supported, and otherwise with a version the server does support. Only the
  // legacy revisions take part in this handshake.
  const negotiated = LEGACY_PROTOCOL_VERSIONS.includes(requested)
    ? requested
    : LEGACY_PROTOCOL_VERSIONS[0];

  return {
    protocolVersion: negotiated,
    capabilities: SERVER_CAPABILITIES,
    serverInfo: {
      name: MCP_NAME,
      title: MCP_TITLE,
      version: MCP_VERSION,
      description: MCP_DESCRIPTION,
      icons: SERVER_ICONS,
      websiteUrl: `${ORIGIN}/`,
    },
    instructions: SERVER_INSTRUCTIONS,
  };
}

/**
 * The result of server/discover.
 *
 * The method belongs to the modern revision, so it always answers with the
 * modern shape, whatever era the request came in under.
 *
 * @returns {object}
 */
function discoverResult() {
  return {
    resultType: 'complete',
    supportedVersions: SUPPORTED_PROTOCOL_VERSIONS,
    capabilities: SERVER_CAPABILITIES,
    _meta: {
      [SERVER_INFO_META]: {
        name: MCP_NAME,
        title: MCP_TITLE,
        version: MCP_VERSION,
        description: MCP_DESCRIPTION,
      },
    },
    instructions: SERVER_INSTRUCTIONS,
    ttlMs: 3600000,
    cacheScope: 'public',
  };
}

/**
 * Call one tool.
 *
 * @param {object} params the request parameters
 * @param {object} env the bindings
 * @param {Request} request incoming request
 * @returns {Promise<object>} a tool result
 */
async function callTool(params, env, request) {
  const name = typeof params?.name === 'string' ? params.name : '';
  const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};

  switch (name) {
    case 'search_articles': {
      const query = typeof args.query === 'string' ? args.query.trim() : '';

      if (!query) return toolError('The "query" argument is required.');

      const limit = readLimit(args.limit);
      const posts = await loadPosts(env, request);
      const tokens = tokenize(query);

      const matches = posts
        .map((post) => ({ post, score: scorePost(post, tokens) }))
        .filter((match) => match.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((match) => match.post);

      if (matches.length === 0) {
        return toolError(
          `No published article matches "${query}". The archive covers AI setup, developer tools, local LLM inference, self-hosted services and automation workflows.`,
        );
      }

      return toolText(
        `Found ${matches.length} article${matches.length === 1 ? '' : 's'} matching "${query}".\n\n${matches.map(formatPost).join('\n\n')}`,
      );
    }

    case 'list_recent_posts': {
      const limit = readLimit(args.limit);
      const posts = await loadPosts(env, request);
      const recent = posts.slice(0, limit);

      if (recent.length === 0) return toolText('The archive is empty.');

      return toolText(
        `The ${recent.length} most recent article${recent.length === 1 ? '' : 's'}:\n\n${recent.map(formatPost).join('\n\n')}`,
      );
    }

    case 'list_posts_by_topic': {
      const tag = typeof args.tag === 'string' ? args.tag.trim().toLowerCase() : '';
      const category = typeof args.category === 'string' ? args.category.trim().toLowerCase() : '';

      if (!tag && !category) {
        return toolError('Pass either a "tag" or a "category" to filter by.');
      }

      const limit = readLimit(args.limit);
      const posts = await loadPosts(env, request);
      const matches = (tag ? postsWithTag(posts, tag) : postsWithCategory(posts, category)).slice(0, limit);

      if (matches.length === 0) {
        return toolError(`No published article is tagged or categorized "${tag || category}".`);
      }

      const kind = tag ? 'tag' : 'category';

      return toolText(
        `${matches.length} article${matches.length === 1 ? '' : 's'} with ${kind} "${tag || category}":\n\n${matches.map(formatPost).join('\n\n')}`,
      );
    }

    case 'get_article': {
      const slug = typeof args.slug === 'string' ? args.slug.trim() : '';

      if (!slug) return toolError('The "slug" argument is required.');

      const posts = await loadPosts(env, request);
      const post = findPost(posts, slug);

      if (!post) return toolError(`No published article matches "${slug}".`);

      return toolText(formatPost(post));
    }

    default:
      return toolError(`Unknown tool "${name}".`);
  }
}

/**
 * Read one resource.
 *
 * @param {object} params the request parameters
 * @param {object} env the bindings
 * @param {Request} request incoming request
 * @returns {Promise<object>}
 */
async function readResource(params, env, request) {
  const uri = typeof params?.uri === 'string' ? params.uri.trim() : '';

  if (uri === 'runany://posts') {
    const posts = await loadPosts(env, request);
    const recent = posts.slice(0, RECENT_RESOURCE_COUNT);

    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify({ total: posts.length, count: recent.length, posts: recent }, null, 2),
        },
      ],
    };
  }

  if (uri === 'runany://topics') {
    const posts = await loadPosts(env, request);

    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(listTopics(posts), null, 2),
        },
      ],
    };
  }

  const postMatch = /^runany:\/\/posts\/(.+)$/.exec(uri);
  const articleMatch = /^runany:\/\/articles\/(.+)$/.exec(uri);

  if (postMatch) {
    const posts = await loadPosts(env, request);
    const post = findPost(posts, decodeURIComponent(postMatch[1]));

    if (!post) {
      return {
        error: {
          code: JSON_RPC_ERRORS.INVALID_PARAMS,
          message: `No published article matches "${postMatch[1]}".`,
        },
      };
    }

    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(post, null, 2),
        },
      ],
    };
  }

  if (articleMatch) {
    const slug = decodeURIComponent(articleMatch[1]);
    const text = await readArticleText(env, request, slug);

    if (text === null) {
      return {
        error: {
          code: JSON_RPC_ERRORS.INVALID_PARAMS,
          message: `No published article matches "${slug}".`,
        },
      };
    }

    return {
      contents: [
        {
          uri,
          mimeType: 'text/markdown',
          text,
        },
      ],
    };
  }

  return {
    error: {
      code: JSON_RPC_ERRORS.INVALID_PARAMS,
      message: `Unknown resource "${uri}".`,
    },
  };
}

/**
 * Build one prompt.
 *
 * @param {object} params the request parameters
 * @returns {object}
 */
function getPrompt(params) {
  const name = typeof params?.name === 'string' ? params.name : '';
  const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};

  if (name === 'explore_archive') {
    const topic = typeof args.topic === 'string' ? args.topic.trim() : '';

    return {
      description: 'Browse the runany.dev archive with the tools this server offers.',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: topic
              ? `Browse the runany.dev archive for "${topic}". Start with list_posts_by_topic or search_articles, then read the full text of the most promising article with the runany://articles/{slug} resource.`
              : 'Browse the runany.dev archive. Start with list_recent_posts to see what is new, then use search_articles or list_posts_by_topic to narrow down, and read the full text of an article with the runany://articles/{slug} resource.',
          },
        },
      ],
    };
  }

  if (name === 'summarize_topic') {
    const topic = typeof args.topic === 'string' ? args.topic.trim() : '';

    if (!topic) {
      return {
        error: {
          code: JSON_RPC_ERRORS.INVALID_PARAMS,
          message: 'The "topic" argument is required.',
        },
      };
    }

    return {
      description: `Summarize what the runany.dev archive covers on "${topic}".`,
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Summarize what the runany.dev archive covers on "${topic}". Use list_posts_by_topic and search_articles to collect the relevant articles, read the most promising ones with the runany://articles/{slug} resource, and then write the summary.`,
          },
        },
      ],
    };
  }

  return {
    error: {
      code: JSON_RPC_ERRORS.INVALID_PARAMS,
      message: `Unknown prompt "${name}".`,
    },
  };
}

/**
 * Format one post for a tool result.
 *
 * @param {object} post a post from the archive
 * @returns {string}
 */
function formatPost(post) {
  const date = String(post.pubDate || '').slice(0, 10);
  const tags = Array.isArray(post.tags) ? post.tags.join(', ') : '';
  const meta = [date, post.category || '', tags ? `tags: ${tags}` : ''].filter(Boolean).join(' · ');
  const lines = [post.title, `${ORIGIN}/blog/${post.slug}/`];

  if (meta) lines.push(meta);
  if (post.description) lines.push(post.description);

  return lines.join('\n');
}

/**
 * Read the result limit from the arguments, clamped to a sane range.
 *
 * @param {unknown} raw the limit as the client sent it
 * @returns {number}
 */
function readLimit(raw) {
  const value = Number.parseInt(raw, 10);

  if (!Number.isFinite(value) || value < 1) return DEFAULT_LIMIT;

  return Math.min(value, MAX_LIMIT);
}

/**
 * A successful tool result.
 *
 * @param {string} text the text of the result
 * @returns {object}
 */
function toolText(text) {
  return { content: [{ type: 'text', text }], isError: false };
}

/**
 * A tool result that reports a failure the caller can act on.
 *
 * @param {string} text the explanation
 * @returns {object}
 */
function toolError(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

/**
 * Build a successful JSON-RPC response.
 *
 * @param {unknown} id the request id
 * @param {object} result the result object
 * @param {string} version the negotiated protocol version
 * @param {'modern'|'legacy'} era the protocol era
 * @returns {Response}
 */
function rpcResult(id, result, version, era) {
  const body = {
    jsonrpc: '2.0',
    id,
    result: era === 'modern' ? { resultType: 'complete', ...result } : result,
  };

  return new Response(`${JSON.stringify(body, null, 2)}\n`, {
    status: 200,
    headers: responseHeaders(version),
  });
}

/**
 * Build a JSON-RPC error response.
 *
 * @param {unknown} id the request id
 * @param {number} code the JSON-RPC error code
 * @param {string} message the error message
 * @param {number} [status] the HTTP status
 * @param {string} [version] the negotiated protocol version
 * @param {object} [data] extra members of the error object
 * @returns {Response}
 */
function rpcError(id, code, message, status = 200, version = null, data = null) {
  const error = { code, message };

  if (data) error.data = data;

  return new Response(`${JSON.stringify({ jsonrpc: '2.0', id, error }, null, 2)}\n`, {
    status,
    headers: responseHeaders(version),
  });
}

/**
 * The headers every response carries.
 *
 * @param {string | null} version the negotiated protocol version
 * @returns {Headers}
 */
function responseHeaders(version) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...corsHeaders(),
  });

  if (version) headers.set(PROTOCOL_VERSION_HEADER, version);

  return headers;
}

/**
 * The CORS headers. The endpoint is public and read-only, so any origin may
 * read it.
 *
 * @returns {Record<string, string>}
 */
function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID',
    'Access-Control-Expose-Headers': 'MCP-Protocol-Version',
  };
}
