/**
 * The identity and the capability surface of the runany.dev MCP server.
 *
 * This module is the single source of truth for everything the Server Card
 * advertises. The card and the running server both read it, which is how
 * SEP-2127's "Consistency with Runtime Behavior" requirement is satisfied:
 * the card cannot claim a protocol version, a capability or an endpoint that
 * the server does not have, because both come from the same constants.
 */

/** The origin this server is published under. */
export const ORIGIN = 'https://runany.dev';

/** The server name. The SEP-2127 schema wants a reverse DNS name. */
export const MCP_NAME = 'runany.dev/archive';

/** The display name of the server. */
export const MCP_TITLE = 'runany.dev Archive';

/** The version of the server implementation. */
export const MCP_VERSION = '1.0.0';

/** One line about what the server does. The schema caps this at 100 characters. */
export const MCP_DESCRIPTION =
  'Searches and browses the runany.dev archive of AI setup, developer tool and self-hosting guides.';

/**
 * The protocol revision that carries its version in every request instead of
 * in an initialize handshake.
 */
export const MODERN_PROTOCOL_VERSION = '2026-07-28';

/**
 * The protocol revisions that use the initialize handshake.
 */
export const LEGACY_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18'];

/**
 * Every protocol revision this server speaks, newest first.
 */
export const SUPPORTED_PROTOCOL_VERSIONS = [MODERN_PROTOCOL_VERSION, ...LEGACY_PROTOCOL_VERSIONS];

/** Where the MCP server listens. */
export const MCP_ENDPOINT = `${ORIGIN}/mcp`;

/**
 * The location SEP-2127 reserves for a Server Card: the streamable HTTP URL
 * with the /server-card suffix appended.
 */
export const SERVER_CARD_PATH = '/mcp/server-card';

/**
 * The well-known path the isitagentready.com scanner probes first.
 */
export const SERVER_CARD_WELL_KNOWN_PATH = '/.well-known/mcp/server-card.json';

/**
 * The capabilities the server declares. The same object is returned by
 * initialize and by server/discover, and it is what the card advertises.
 */
export const SERVER_CAPABILITIES = {
  tools: { listChanged: false },
  resources: { subscribe: false, listChanged: false },
  prompts: { listChanged: false },
};

/** The icon a client may show for this server. */
export const SERVER_ICONS = [
  { src: `${ORIGIN}/favicon.svg`, mimeType: 'image/svg+xml', sizes: ['any'] },
];

/** Guidance for a client that has just connected. */
export const SERVER_INSTRUCTIONS =
  'This server reads the public runany.dev article archive. Use search_articles to find guides by keyword, ' +
  'list_recent_posts for the newest articles, list_posts_by_topic to browse one tag or category, and get_article ' +
  'for one article by slug. Read runany://articles/{slug} for the full text of an article.';

/**
 * The tools this server offers. The names mirror the skills of the A2A
 * endpoint at /a2a/v1, so both protocols answer the same questions.
 */
export const TOOLS = [
  {
    name: 'search_articles',
    title: 'Search articles',
    description:
      'Searches every published article by keyword across titles, summaries, tags and categories, and returns the best matches with their canonical URL.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Keywords to search for, for example "self-hosted llm docker".',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          default: 5,
          description: 'How many articles to return at most.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'list_recent_posts',
    title: 'List recent posts',
    description:
      'Returns the most recently published articles, newest first, with publish date, category and tags.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          default: 5,
          description: 'How many articles to return at most.',
        },
      },
    },
  },
  {
    name: 'list_posts_by_topic',
    title: 'List posts by topic',
    description:
      'Lists published articles filtered by one tag or one category, such as self-hosted, dev-tools, ai-setup, tutorial, review or news.',
    inputSchema: {
      type: 'object',
      properties: {
        tag: {
          type: 'string',
          description: 'The tag to filter by, for example "self-hosted".',
        },
        category: {
          type: 'string',
          description: 'The category to filter by, for example "tutorial".',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          default: 5,
          description: 'How many articles to return at most.',
        },
      },
    },
  },
  {
    name: 'get_article',
    title: 'Get one article',
    description:
      'Returns the title, summary, publish date, tags and canonical URL of a single article, looked up by its slug.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          description: 'The slug of the article, for example "running-ollama-laptop".',
        },
      },
      required: ['slug'],
    },
  },
];

/**
 * The resources that are not parameterised. The templates are listed
 * separately, because the protocol reports them under resources/templates/list.
 */
export const RESOURCES = [
  {
    uri: 'runany://posts',
    name: 'recent-posts',
    title: 'Recent articles',
    description: 'The most recently published articles of the runany.dev archive, newest first.',
    mimeType: 'application/json',
  },
  {
    uri: 'runany://topics',
    name: 'topics',
    title: 'Topics',
    description: 'Every tag and category of the archive with the number of articles each one carries.',
    mimeType: 'application/json',
  },
];

/**
 * The parameterised resources, reported by resources/templates/list.
 */
export const RESOURCE_TEMPLATES = [
  {
    uriTemplate: 'runany://posts/{slug}',
    name: 'post',
    title: 'Article metadata',
    description: 'The metadata of one article: title, summary, publish date, tags and canonical URL.',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'runany://articles/{slug}',
    name: 'article',
    title: 'Article text',
    description: 'The full text of one article, in Markdown.',
    mimeType: 'text/markdown',
  },
];

/**
 * The prompt templates this server offers.
 */
export const PROMPTS = [
  {
    name: 'explore_archive',
    title: 'Explore the archive',
    description:
      'Guides a client through browsing the runany.dev archive and choosing the right tool for what it needs.',
    arguments: [
      {
        name: 'topic',
        description: 'An optional topic to focus on, for example "self-hosted" or "local llm".',
        required: false,
      },
    ],
  },
  {
    name: 'summarize_topic',
    title: 'Summarize a topic',
    description:
      'Asks for a summary of what the runany.dev archive covers on one topic.',
    arguments: [
      {
        name: 'topic',
        description: 'The topic to summarize, for example "docker" or "llm inference".',
        required: true,
      },
    ],
  },
];

/**
 * Build the Server Card document.
 *
 * The document carries the members the SEP-2127 schema defines, and also the
 * shape the isitagentready.com scanner accepts: a top-level name, version and
 * endpoint, plus a serverInfo object. The schema declares no
 * additionalProperties restriction, so one document satisfies both.
 *
 * @returns {object} the card
 */
export function buildServerCard() {
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    name: MCP_NAME,
    title: MCP_TITLE,
    version: MCP_VERSION,
    description: MCP_DESCRIPTION,
    websiteUrl: `${ORIGIN}/`,
    repository: {
      url: 'https://github.com/RunAnyDev/runany',
      source: 'github',
    },
    icons: SERVER_ICONS,
    remotes: [
      {
        type: 'streamable-http',
        url: MCP_ENDPOINT,
        supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
      },
    ],
    // The shape the scanner accepts.
    serverInfo: { name: MCP_NAME, version: MCP_VERSION },
    endpoint: MCP_ENDPOINT,
    // The transport, in the shape the isitagentready.com scanner reads it.
    // The schema puts the transport in remotes[] above; this member repeats
    // it for consumers that read the older card shape.
    transport: { type: 'streamable-http', url: MCP_ENDPOINT },
    url: MCP_ENDPOINT,
    capabilities: SERVER_CAPABILITIES,
  };
}
