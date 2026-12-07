/**
 * A2A (Agent2Agent) JSON-RPC endpoint for runany.dev.
 *
 * The Agent Card served at /.well-known/agent-card.json declares this URL as
 * the runany.dev JSON-RPC interface (protocolVersion 1.0). It exposes the
 * site's public article archive — the same index that backs /api/posts — to
 * peer agents, so another agent can search or list articles instead of
 * scraping the blog.
 *
 * Implemented methods (A2A v1.0 JSON-RPC binding, specification Section 9):
 *   SendMessage  -> searches the archive and answers with a direct Message
 *   ListTasks    -> empty list (this agent answers directly and creates no
 *                   tasks)
 *   GetTask      -> TaskNotFoundError (-32001)
 *   CancelTask   -> TaskNotFoundError (-32001)
 *
 * SendStreamingMessage and GetExtendedAgentCard are refused with the
 * specification's UnsupportedOperationError (-32004), matching the
 * capabilities declared in the Agent Card (streaming and extendedAgentCard
 * are both false).
 *
 * Requests are stateless: the archive index is read from the ASSETS binding
 * and cached in the isolate for a few minutes. Nothing is written, and no
 * authentication is required — reading is anonymous, exactly as documented in
 * /auth.md.
 */

const ORIGIN = 'https://runany.dev';

// The A2A protocol version this endpoint implements.
const PROTOCOL_VERSION = '1.0';

// How long the parsed posts index stays cached inside the isolate.
const INDEX_TTL_MS = 5 * 60 * 1000;

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;

// JSON-RPC error codes from the A2A specification (Section 5.4).
const ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  TASK_NOT_FOUND: -32001,
  UNSUPPORTED_OPERATION: -32004,
  VERSION_NOT_SUPPORTED: -32009,
};

// The skills declared in the Agent Card. A client may pick one explicitly
// through `params.metadata.skill`; otherwise the skill is inferred from the
// wording of the message.
const SKILLS = ['search-articles', 'list-recent-posts', 'list-by-topic', 'get-article'];

// Words that carry no signal in a search query.
const STOP_WORDS = new Set([
  'a', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'but', 'by', 'do', 'does', 'for', 'from',
  'has', 'have', 'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'our', 'show',
  'that', 'the', 'their', 'them', 'there', 'they', 'this', 'to', 'us', 'was', 'we', 'what',
  'when', 'where', 'which', 'who', 'why', 'will', 'with', 'you', 'your',
]);

// Words that can follow "post" or "article" without naming one. A request
// like "the article about llm" is a search, not a lookup, so these must not
// be mistaken for a slug.
const FILLER_WORDS = new Set([
  'about', 'after', 'all', 'also', 'and', 'any', 'are', 'around', 'as', 'at', 'be', 'bring',
  'called', 'can', 'check', 'describe', 'did', 'do', 'does', 'explain', 'fetch', 'find', 'for',
  'from', 'get', 'give', 'go', 'has', 'have', 'help', 'how', 'i', 'in', 'info', 'is', 'it',
  'latest', 'list', 'me', 'named', 'need', 'new', 'newest', 'of', 'on', 'one', 'open', 'or',
  'please', 'post', 'read', 'recent', 'related', 'see', 'show', 'so', 'tell', 'that', 'the',
  'there', 'titled', 'to', 'us', 'was', 'were', 'what', 'when', 'where', 'which', 'who', 'why',
  'with', 'you', 'your',
]);

// Cached copy of the posts index for this isolate.
let indexCache = { at: 0, posts: null };

export async function onRequest({ request, env }) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, A2A-Version, A2A-Extensions, Authorization',
  });

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers });
  }

  if (request.method !== 'POST') {
    return jsonRpcError(
      null,
      { code: ERROR_CODES.INVALID_REQUEST, message: 'Use POST for JSON-RPC calls.' },
      headers,
      405,
    );
  }

  // A2A-Version is an optional service parameter. A client that announces a
  // version this endpoint does not implement gets VersionNotSupportedError.
  const requestedVersion = (request.headers.get('a2a-version') || '').trim();
  if (requestedVersion && requestedVersion !== PROTOCOL_VERSION) {
    return jsonRpcError(
      null,
      {
        code: ERROR_CODES.VERSION_NOT_SUPPORTED,
        message: `Unsupported A2A version "${requestedVersion}". This agent implements ${PROTOCOL_VERSION}.`,
      },
      headers,
    );
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonRpcError(
      null,
      { code: ERROR_CODES.PARSE_ERROR, message: 'Request body is not valid JSON.' },
      headers,
    );
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return jsonRpcError(
      null,
      { code: ERROR_CODES.INVALID_REQUEST, message: 'Request must be a JSON-RPC object.' },
      headers,
    );
  }

  const { id = null, method, params } = payload;

  if (typeof method !== 'string' || !method) {
    return jsonRpcError(
      id,
      { code: ERROR_CODES.INVALID_REQUEST, message: 'Request is missing the "method" member.' },
      headers,
    );
  }

  try {
    switch (method) {
      case 'SendMessage': {
        const outcome = await sendMessage(params, env, request);

        if (outcome.error) return jsonRpcError(id, outcome.error, headers);

        return jsonRpcResponse(id, outcome.result, headers);
      }
      case 'ListTasks':
        return jsonRpcResponse(id, { tasks: [], nextPageToken: '', pageSize: 0, totalSize: 0 }, headers);
      case 'GetTask':
      case 'CancelTask':
        return jsonRpcError(
          id,
          {
            code: ERROR_CODES.TASK_NOT_FOUND,
            message: 'This agent answers directly and does not create tasks.',
          },
          headers,
        );
      case 'SendStreamingMessage':
      case 'SubscribeToTask':
        return jsonRpcError(
          id,
          {
            code: ERROR_CODES.UNSUPPORTED_OPERATION,
            message: 'This agent does not support streaming. The Agent Card declares capabilities.streaming=false.',
          },
          headers,
        );
      case 'GetExtendedAgentCard':
        return jsonRpcError(
          id,
          {
            code: ERROR_CODES.UNSUPPORTED_OPERATION,
            message: 'This agent does not publish an extended card. The Agent Card declares capabilities.extendedAgentCard=false.',
          },
          headers,
        );
      default:
        return jsonRpcError(
          id,
          { code: ERROR_CODES.METHOD_NOT_FOUND, message: `Unknown method "${method}".` },
          headers,
        );
    }
  } catch (err) {
    return jsonRpcError(
      id,
      {
        code: ERROR_CODES.INVALID_REQUEST,
        message: 'The agent could not answer this request.',
        data: { detail: err instanceof Error ? err.message : String(err) },
      },
      headers,
    );
  }
}

/** Build a JSON-RPC success response. */
function jsonRpcResponse(id, result, headers, status = 200) {
  return new Response(`${JSON.stringify({ jsonrpc: '2.0', id, result }, null, 2)}\n`, {
    status,
    headers,
  });
}

/** Build a JSON-RPC error response. */
function jsonRpcError(id, error, headers, status = 200) {
  return new Response(`${JSON.stringify({ jsonrpc: '2.0', id, error }, null, 2)}\n`, {
    status,
    headers,
  });
}

/**
 * Handle a SendMessage call.
 *
 * The agent answers with a direct Message (not a Task): searching the
 * archive is a simple, immediate interaction, which the specification
 * explicitly allows (Section 3.1.1).
 */
async function sendMessage(params, env, request) {
  const message = params?.message;

  if (!message || typeof message !== 'object') {
    return {
      error: {
        code: ERROR_CODES.INVALID_PARAMS,
        message: 'SendMessage requires a "message" object.',
      },
    };
  }

  const text = extractText(message);

  if (!text) {
    return {
      error: {
        code: ERROR_CODES.INVALID_PARAMS,
        message: 'The message has no text part.',
      },
    };
  }

  const limit = readLimit(params?.metadata);
  const skill = selectSkill(text, params?.metadata);
  const posts = await loadPosts(env, request);

  const parts = runSkill(skill, posts, text, limit);

  return {
    result: {
      message: {
        messageId: crypto.randomUUID(),
        role: 'agent',
        parts,
      },
    },
  };
}

/**
 * Read the text out of a message.
 *
 * A2A v1.0 identifies a text part by the member name (`{ "text": "..." }`),
 * and the v0.3 shape (`{ "kind": "text", "text": "..." }`) carries the same
 * member, so one read covers both.
 */
function extractText(message) {
  const parts = Array.isArray(message.parts) ? message.parts : [];

  return parts
    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

/** Read the result limit from the request metadata, clamped to a sane range. */
function readLimit(metadata) {
  const raw = metadata?.limit;
  const value = Number.parseInt(raw, 10);

  if (!Number.isFinite(value) || value < 1) return DEFAULT_LIMIT;

  return Math.min(value, MAX_LIMIT);
}

/**
 * Choose the skill to run.
 *
 * An explicit `metadata.skill` wins. Otherwise the wording of the message
 * decides: a topic filter, a request for recent posts, or a request for one
 * specific article. Anything else is a keyword search.
 */
function selectSkill(text, metadata) {
  const explicit = typeof metadata?.skill === 'string' ? metadata.skill.trim() : '';

  if (explicit && SKILLS.includes(explicit)) return explicit;

  const lower = text.toLowerCase();

  if (/\b(tag|category|topic)\s*[:=]\s*\S+/.test(lower)) return 'list-by-topic';

  if (/\b(latest|recent|newest|new posts?|this week|this month|today)\b/.test(lower)) {
    return 'list-recent-posts';
  }

  if (extractSlug(text)) return 'get-article';

  return 'search-articles';
}

/**
 * Extract a slug from a message that names one specific article.
 *
 * "get the article with slug gomodel" and "open post named mason-data" name
 * an article; "find articles about n8n" does not. Filler words that follow
 * "post" or "article" are rejected so those stay searches.
 */
function extractSlug(text) {
  const lower = text.toLowerCase();

  const explicit = lower.match(/\bslug\b\s*(?:is|=|:)?\s*["'`]?([a-z0-9][a-z0-9-]{2,})["'`]?/);

  if (explicit && !FILLER_WORDS.has(explicit[1])) return explicit[1];

  const named = lower.match(
    /\b(?:post|article)\s+(?:named\s+|called\s+|titled\s+|with\s+slug\s+)?["'`]?([a-z0-9][a-z0-9-]{2,})["'`]?/,
  );

  if (named && !FILLER_WORDS.has(named[1])) return named[1];

  return null;
}

/** Run the selected skill and return the response parts. */
function runSkill(skill, posts, text, limit) {
  switch (skill) {
    case 'list-recent-posts':
      return recentParts(posts, limit);
    case 'list-by-topic':
      return topicParts(posts, text, limit);
    case 'get-article':
      return articleParts(posts, text);
    case 'search-articles':
    default:
      return searchParts(posts, text, limit);
  }
}

/** Load the posts index, cached in the isolate for INDEX_TTL_MS. */
async function loadPosts(env, request) {
  const now = Date.now();

  if (indexCache.posts && now - indexCache.at < INDEX_TTL_MS) return indexCache.posts;

  const response = await env.ASSETS.fetch(new URL('/api/posts-index.json', request.url));

  if (!response.ok) {
    throw new Error(`posts index responded with status ${response.status}`);
  }

  const posts = await response.json();

  if (!Array.isArray(posts)) throw new Error('posts index payload was not a JSON array');

  indexCache = { at: now, posts };

  return posts;
}

/** Split a query into meaningful lowercase tokens. */
function tokenize(text) {
  const tokens = text.toLowerCase().match(/[a-z0-9]+/g) || [];

  return tokens.filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

/** Score one post against the query tokens. */
function scorePost(post, tokens) {
  const title = (post.title || '').toLowerCase();
  const description = (post.description || '').toLowerCase();
  const category = (post.category || '').toLowerCase();
  const tags = Array.isArray(post.tags) ? post.tags.map((tag) => String(tag).toLowerCase()) : [];

  let score = 0;

  for (const token of tokens) {
    if (title.includes(token)) score += 5;
    if (tags.includes(token)) score += 4;
    if (tags.some((tag) => tag.includes(token))) score += 2;
    if (description.includes(token)) score += 2;
    if (category.includes(token)) score += 1;
  }

  return score;
}

/** Format one post as a readable text part. */
function formatPost(post) {
  const date = String(post.pubDate || '').slice(0, 10);
  const tags = Array.isArray(post.tags) ? post.tags.join(', ') : '';
  const category = post.category || '';

  const lines = [`${post.title}`, `${ORIGIN}/blog/${post.slug}/`];

  const meta = [date, category, tags ? `tags: ${tags}` : ''].filter(Boolean).join(' · ');

  if (meta) lines.push(meta);
  if (post.description) lines.push(post.description);

  return lines.join('\n');
}

/** Build the response parts for a keyword search. */
function searchParts(posts, text, limit) {
  const tokens = tokenize(text);

  if (tokens.length === 0) {
    return [
      textPart(
        'Send a more specific query — for example "self-hosted llm docker" — or ask for the latest posts.',
      ),
    ];
  }

  const matches = posts
    .map((post) => ({ post, score: scorePost(post, tokens) }))
    .filter((match) => match.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((match) => match.post);

  if (matches.length === 0) {
    return [
      textPart(
        `No published article matches "${text}". The archive covers AI setup, developer tools, local LLM inference, self-hosted services and automation workflows.`,
      ),
    ];
  }

  return [
    textPart(
      `Found ${matches.length} article${matches.length === 1 ? '' : 's'} matching "${text}".`,
    ),
    ...matches.map((post) => textPart(formatPost(post))),
  ];
}

/** Build the response parts for the most recent posts. */
function recentParts(posts, limit) {
  const matches = posts.slice(0, limit);

  if (matches.length === 0) return [textPart('The archive is empty.')];

  return [
    textPart(`The ${matches.length} most recent article${matches.length === 1 ? '' : 's'}:`),
    ...matches.map((post) => textPart(formatPost(post))),
  ];
}

/** Build the response parts for a tag or category filter. */
function topicParts(posts, text, limit) {
  const match = text.match(/\b(tag|category|topic)\s*[:=]\s*["'`]?([a-z0-9][a-z0-9-]*)["'`]?/i);

  if (!match) return [textPart('Name a topic, for example "tag: self-hosted" or "category: tutorial".')];

  const kind = match[1].toLowerCase() === 'category' ? 'category' : 'tag';
  const value = match[2].toLowerCase();

  const matches = posts
    .filter((post) => {
      if (kind === 'category') return (post.category || '').toLowerCase() === value;

      return (post.tags || []).some((tag) => String(tag).toLowerCase() === value);
    })
    .slice(0, limit);

  if (matches.length === 0) {
    return [textPart(`No published article is tagged or categorized "${value}".`)];
  }

  return [
    textPart(`${matches.length} article${matches.length === 1 ? '' : 's'} with ${kind} "${value}":`),
    ...matches.map((post) => textPart(formatPost(post))),
  ];
}

/** Build the response parts for a single article lookup. */
function articleParts(posts, text) {
  const slug = extractSlug(text);
  let post = null;
  let needle = slug || text;

  if (slug) {
    const wanted = slug.toLowerCase();

    post =
      posts.find((entry) => entry.slug.toLowerCase() === wanted) ||
      posts.find((entry) => entry.title.toLowerCase().includes(wanted)) ||
      posts.find((entry) => entry.slug.toLowerCase().includes(wanted));
  } else {
    // No slug in the message: fall back to the best keyword match.
    const tokens = tokenize(text);
    const best = posts
      .map((entry) => ({ entry, score: scorePost(entry, tokens) }))
      .filter((match) => match.score > 0)
      .sort((a, b) => b.score - a.score)[0];

    if (best) {
      post = best.entry;
      needle = best.entry.title;
    }
  }

  if (!post) {
    return [textPart(`No published article matches "${needle}".`)];
  }

  return [textPart(formatPost(post))];
}

/** Wrap text in an A2A text part. */
function textPart(text) {
  return { text, mediaType: 'text/plain' };
}
