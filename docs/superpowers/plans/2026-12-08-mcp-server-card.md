# MCP Server Card Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a real MCP server at `https://runany.dev/mcp` and publish an MCP Server Card at `/.well-known/mcp/server-card.json` and `/mcp/server-card`, so that `checks.discovery.mcpServerCard.status` is `"pass"` in an isitagentready.com scan.

**Architecture:** A shared config module (`functions/_lib/mcp-config.js`) holds the server identity, the supported protocol versions, the capability object and the tool/resource/prompt registry. The MCP endpoint and both card routes import it, so the card cannot drift from the running server — which is what SEP-2127 makes normative ("Consistency with Runtime Behavior"). A shared archive module (`functions/_lib/archive.js`) holds the article search, used by both the new MCP server and the existing A2A endpoint.

**Tech Stack:** Cloudflare Pages Functions (plain ESM JavaScript, no build step for `functions/`), `node:test` for the test suite, hand-rolled validator scripts in `scripts/` wired into GitHub Actions, Cloudflare Pages for hosting.

## Global Constraints

- Spec: [SEP-2127](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2127) and the extension repo `modelcontextprotocol/experimental-ext-server-card` (`schema.ts`, `schema.json`, `docs/discovery.md`).
- Protocol: `modelcontextprotocol.io/specification/2026-07-28` (modern) and `/specification/2025-11-25` (legacy).
- Supported protocol versions, exactly: `2026-07-28`, `2025-11-25`, `2025-06-18`. No other version may be advertised or accepted.
- Card schema URL, exactly: `https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json`.
- Card media type, exactly: `application/mcp-server-card+json`.
- Server identity: name `runany.dev/archive`, title `runany.dev Archive`, version `1.0.0`.
- Card `description` must be 100 characters or fewer (schema limit).
- Card `name` must match `^[a-zA-Z0-9.-]+/[a-zA-Z0-9._-]+$` (schema pattern).
- MCP endpoint URL, exactly: `https://runany.dev/mcp`.
- The endpoint lives at `functions/mcp/index.js` and the card at `functions/mcp/server-card.js`. `functions/mcp.js` must **not** exist: when a project has both `/functions/foo.js` and `/functions/foo/index.js`, Pages routes the path to the `index.js` one.
- The card must satisfy the scanner's **two** shapes, because the scanner accepts either: `{ name, version, endpoint }` and `{ serverInfo: { name, version }, endpoint }`. Both require a top-level `endpoint`.
- The card must carry the official SEP-2127 members (`$schema`, `name`, `version`, `description`, `title`, `websiteUrl`, `repository`, `icons`, `remotes[]`) **and** the scanner's `serverInfo`, `endpoint`, `url`, `transport` and `capabilities`. The official schema declares no `additionalProperties: false`, so one document satisfies both.
- The card is generated from the shared config module. There is no hand-edited card data file.
- The MCP endpoint is **anonymous and read-only**, matching `/a2a/v1` and the policy documented in `/auth.md`. It is not under the `/api/agent` protected prefix and requires no bearer token.
- The server mints **no** session id: an inbound `Mcp-Session-Id` header is ignored and none is echoed.
- `GET /mcp` and `DELETE /mcp` return `405`. `OPTIONS /mcp` returns `204`.
- The archive index is read through the `ASSETS` binding from `/api/posts-index.json` and cached per isolate for five minutes.
- Article text is read through the `ASSETS` binding from the Markdown twin at `/blog/{slug}/index.md`.
- Never commit credentials, API keys or tokens. No new dependency may be added to `package.json`.
- `npm run lint` and `npm run type-check` must pass. The type-check covers `packages/shared`, `apps/api`, `apps/webhook` and `apps/web` — `functions/` is plain JavaScript and is not type-checked.

---

## File Structure

| Path | Responsibility |
| --- | --- |
| `functions/_lib/archive.js` | **Create.** Archive access: index loading with isolate cache, query tokenising, scoring, lookups, topic listing, article text reading. Shared by the MCP server and the A2A endpoint. |
| `functions/_lib/mcp-config.js` | **Create.** Server identity, protocol versions, capability object, tool/resource/prompt registry, `buildServerCard()`. The single source of truth for the card. |
| `functions/_lib/mcp-card.js` | **Create.** HTTP concern for the card: ETag, conditional requests, CORS and cache headers. |
| `functions/mcp/index.js` | **Create.** The MCP server: JSON-RPC dispatch, protocol-era handling, method implementations. |
| `functions/mcp/server-card.js` | **Create.** Route that serves the card at `/mcp/server-card`. |
| `functions/.well-known/mcp/server-card.json.js` | **Create.** Route that serves the card at `/.well-known/mcp/server-card.json`. |
| `functions/a2a/v1.js` | **Modify.** Import the shared archive helpers instead of keeping local copies. |
| `scripts/mcp-server.test.mjs` | **Create.** `node:test` suite covering the archive module, the endpoint and the card routes. |
| `scripts/check-mcp-server-card.mjs` | **Create.** Validator: the card matches the schema, matches the runtime, and satisfies the scanner's two shapes. |
| `package.json` | **Modify.** Add `test:mcp-server` script. |
| `.github/workflows/ci.yml` | **Modify.** Run the new test and the new validator. |
| `apps/web/public/auth.md` | **Modify.** Document the MCP endpoint and both card locations. |
| `apps/web/public/llms.txt` | **Modify.** List the MCP endpoint and the card. |
| `apps/web/public/api/openapi.json` | **Modify.** Describe the card as a GET resource. |
| `functions/.well-known/catalog.json` | **Modify.** Add an `/mcp` anchor to the RFC 9727 linkset whose `service-desc` is the card. |

---

## Task 1: Shared archive module

The MCP server and the A2A endpoint answer the same questions about the same archive. The search lives here once, and each endpoint formats the answer in its own protocol.

**Files:**
- Create: `functions/_lib/archive.js`
- Modify: `functions/a2a/v1.js` (remove the local copies of `loadPosts`, `tokenize`, `scorePost` and `STOP_WORDS`; import them)
- Test: `scripts/mcp-server.test.mjs`

**Interfaces:**
- Consumes: nothing. This is the first task.
- Produces:
  - `loadPosts(env, request): Promise<Post[]>` — reads `/api/posts-index.json` through `env.ASSETS`, caches for `INDEX_TTL_MS` in the isolate.
  - `tokenize(text): string[]` — lowercase word tokens minus stop words.
  - `scorePost(post, tokens): number` — relevance score of one post for the given tokens.
  - `findPost(posts, slug): Post | null` — exact slug match, then title match, then slug-prefix match.
  - `postsWithTag(posts, tag): Post[]`
  - `postsWithCategory(posts, category): Post[]`
  - `listTopics(posts): { tags: {name, count}[], categories: {name, count}[] }`
  - `readArticleText(env, request, slug): Promise<string | null>` — the Markdown twin at `/blog/{slug}/index.md`, or `null` when absent.
  - `INDEX_TTL_MS`, `STOP_WORDS`

- [ ] **Step 1: Write the failing test**

Create `scripts/mcp-server.test.mjs`:

```js
#!/usr/bin/env node
/**
 * Tests for the MCP server of runany.dev and for the archive helpers it
 * shares with the A2A endpoint.
 *
 * Run with: node --test scripts/mcp-server.test.mjs
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  findPost,
  listTopics,
  loadPosts,
  postsWithCategory,
  postsWithTag,
  readArticleText,
  scorePost,
  tokenize,
} from '../functions/_lib/archive.js';

const FIXTURE_POSTS = [
  {
    title: 'Self-hosting n8n with Docker',
    description: 'Run n8n on a VPS with Docker Compose.',
    pubDate: '2026-03-02T10:00:00.000Z',
    slug: 'self-hosting-n8n-docker',
    category: 'self-hosted',
    tags: ['n8n', 'docker', 'automation'],
    image: { url: 'https://cdn.runany.dev/blog/thumbnails/x.webp', alt: 'x' },
    featured: false,
  },
  {
    title: 'Running Ollama on a laptop',
    description: 'Local LLM inference with Ollama.',
    pubDate: '2026-05-11T08:00:00.000Z',
    slug: 'running-ollama-laptop',
    category: 'ai-setup',
    tags: ['ollama', 'llm'],
    image: { url: 'https://cdn.runany.dev/blog/thumbnails/y.webp', alt: 'y' },
    featured: false,
  },
  {
    title: 'Dolt versus Postgres for versioned data',
    description: 'A comparison of versioned SQL databases.',
    pubDate: '2026-01-20T09:00:00.000Z',
    slug: 'dolt-versus-postgres',
    category: 'review',
    tags: ['database'],
    image: { url: 'https://cdn.runany.dev/blog/thumbnails/z.webp', alt: 'z' },
    featured: false,
  },
];

/** A stub ASSETS binding that serves the fixture index and the twins. */
function stubEnv() {
  return {
    ASSETS: {
      fetch: async (url) => {
        const path = new URL(url).pathname;

        if (path === '/api/posts-index.json') {
          return new Response(JSON.stringify(FIXTURE_POSTS), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }

        if (path.endsWith('/index.md')) {
          return new Response('# Article\n\nThe article body.\n', {
            status: 200,
            headers: { 'content-type': 'text/markdown; charset=utf-8' },
          });
        }

        return new Response('Not found', { status: 404 });
      },
    },
  };
}

const REQUEST_URL = 'https://runany.dev/mcp';

describe('archive helpers', () => {
  it('drops words that carry no signal', () => {
    assert.deepEqual(tokenize('How do I run n8n with Docker?'), ['run', 'n8n', 'docker']);
  });

  it('scores a title match above a description match', () => {
    const tokens = tokenize('n8n');
    assert.ok(scorePost(FIXTURE_POSTS[0], tokens) > 0);
    assert.equal(scorePost(FIXTURE_POSTS[2], tokens), 0);
  });

  it('finds a post by its exact slug', () => {
    assert.equal(findPost(FIXTURE_POSTS, 'running-ollama-laptop').title, 'Running Ollama on a laptop');
  });

  it('returns null for an unknown slug', () => {
    assert.equal(findPost(FIXTURE_POSTS, 'no-such-post'), null);
  });

  it('filters by tag and by category', () => {
    assert.equal(postsWithTag(FIXTURE_POSTS, 'n8n').length, 1);
    assert.equal(postsWithCategory(FIXTURE_POSTS, 'ai-setup').length, 1);
  });

  it('counts the topics of the archive', () => {
    const topics = listTopics(FIXTURE_POSTS);
    assert.equal(topics.tags.find((entry) => entry.name === 'n8n').count, 1);
    assert.equal(topics.categories.find((entry) => entry.name === 'self-hosted').count, 1);
  });

  it('loads the index through the ASSETS binding', async () => {
    const posts = await loadPosts(stubEnv(), new Request(REQUEST_URL));
    assert.equal(posts.length, 3);
  });

  it('reads the Markdown twin of an article', async () => {
    const text = await readArticleText(stubEnv(), new Request(REQUEST_URL), 'running-ollama-laptop');
    assert.match(text, /The article body\./);
  });

  it('returns null when an article has no twin', async () => {
    const text = await readArticleText(stubEnv(), new Request(REQUEST_URL), 'no-such-post');
    assert.equal(text, null);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test scripts/mcp-server.test.mjs`

Expected: FAIL with `Cannot find module '../functions/_lib/archive.js'`.

- [ ] **Step 3: Write the archive module**

Create `functions/_lib/archive.js`:

```js
/**
 * Access to the runany.dev article archive.
 *
 * The archive index is a static asset the build writes to
 * /api/posts-index.json. It is read through the ASSETS binding and kept in
 * the isolate for a few minutes, so a burst of requests reads it once.
 *
 * Two endpoints answer questions about the same archive: the A2A endpoint at
 * /a2a/v1 and the MCP server at /mcp. The search itself lives here, and each
 * endpoint formats the answer in its own protocol.
 */

/** How long the parsed posts index stays cached inside the isolate. */
export const INDEX_TTL_MS = 5 * 60 * 1000;

/**
 * Words that carry no signal in a search query.
 */
export const STOP_WORDS = new Set([
  'a', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'but', 'by', 'do', 'does', 'for', 'from',
  'has', 'have', 'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'our', 'show',
  'that', 'the', 'their', 'them', 'there', 'they', 'this', 'to', 'us', 'was', 'we', 'what',
  'when', 'where', 'which', 'who', 'why', 'will', 'with', 'you', 'your',
]);

/** Cached copy of the posts index for this isolate. */
let indexCache = { at: 0, posts: null };

/**
 * Load the posts index, cached in the isolate for INDEX_TTL_MS.
 *
 * @param {{ASSETS: {fetch: (url: URL) => Promise<Response>}} env bindings
 * @param {Request} request incoming request, used to resolve the origin
 * @returns {Promise<object[]>} every published post, newest first
 */
export async function loadPosts(env, request) {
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

/**
 * Split a query into meaningful lowercase tokens.
 *
 * @param {string} text the query
 * @returns {string[]}
 */
export function tokenize(text) {
  const tokens = text.toLowerCase().match(/[a-z0-9]+/g) || [];

  return tokens.filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

/**
 * Score one post against the query tokens.
 *
 * A title match counts for more than a tag match, and a tag match for more
 * than a description match, so the ranking puts the most direct hit first.
 *
 * @param {object} post a post from the index
 * @param {string[]} tokens tokens of the query
 * @returns {number}
 */
export function scorePost(post, tokens) {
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

/**
 * Find one post by its slug.
 *
 * An exact slug wins. Failing that, a title that contains the slug wins,
 * and failing that, the first slug that starts with it.
 *
 * @param {object[]} posts the archive
 * @param {string} slug the slug to look for
 * @returns {object | null}
 */
export function findPost(posts, slug) {
  if (!slug) return null;

  const wanted = slug.toLowerCase();

  return (
    posts.find((post) => post.slug.toLowerCase() === wanted) ||
    posts.find((post) => post.title.toLowerCase().includes(wanted)) ||
    posts.find((post) => post.slug.toLowerCase().includes(wanted)) ||
    null
  );
}

/**
 * Every post that carries a tag.
 *
 * @param {object[]} posts the archive
 * @param {string} tag the tag
 * @returns {object[]}
 */
export function postsWithTag(posts, tag) {
  const wanted = tag.toLowerCase();

  return posts.filter((post) =>
    Array.isArray(post.tags) && post.tags.some((entry) => String(entry).toLowerCase() === wanted),
  );
}

/**
 * Every post in a category.
 *
 * @param {object[]} posts the archive
 * @param {string} category the category
 * @returns {object[]}
 */
export function postsWithCategory(posts, category) {
  const wanted = category.toLowerCase();

  return posts.filter((post) => (post.category || '').toLowerCase() === wanted);
}

/**
 * Every tag and category of the archive, with the number of articles each
 * one carries.
 *
 * @param {object[]} posts the archive
 * @returns {{tags: {name: string, count: number}[], categories: {name: string, count: number}[]}}
 */
export function listTopics(posts) {
  const tagCounts = new Map();
  const categoryCounts = new Map();

  for (const post of posts) {
    for (const tag of Array.isArray(post.tags) ? post.tags : []) {
      const key = String(tag).toLowerCase();
      tagCounts.set(key, (tagCounts.get(key) || 0) + 1);
    }

    if (post.category) {
      const key = post.category.toLowerCase();
      categoryCounts.set(key, (categoryCounts.get(key) || 0) + 1);
    }
  }

  const toSorted = (counts) =>
    [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return { tags: toSorted(tagCounts), categories: toSorted(categoryCounts) };
}

/**
 * Read the Markdown twin of one article.
 *
 * The twins are written at build time next to their HTML source, so the text
 * of an article is at /blog/{slug}/index.md.
 *
 * @param {{ASSETS: {fetch: (url: URL) => Promise<Response>}} env bindings
 * @param {Request} request incoming request, used to resolve the origin
 * @param {string} slug the article slug
 * @returns {Promise<string | null>} the Markdown, or null when there is none
 */
export async function readArticleText(env, request, slug) {
  const response = await env.ASSETS.fetch(new URL(`/blog/${slug}/index.md`, request.url));

  if (!response.ok) return null;

  return response.text();
}
```

- [ ] **Step 4: Point the A2A endpoint at the shared module**

In `functions/a2a/v1.js`, delete the local `STOP_WORDS`, `indexCache`, `loadPosts`, `tokenize` and `scorePost` definitions, and import them instead. The file already declares `const INDEX_TTL_MS = 5 * 60 * 1000;` and `let indexCache = { at: 0, posts: null };` — remove both.

Replace the import block at the top of the file with:

```js
import {
  loadPosts,
  scorePost,
  tokenize,
} from '../_lib/archive.js';
```

Remove this block from `functions/a2a/v1.js`:

```js
// How long the parsed posts index stays cached inside the isolate.
const INDEX_TTL_MS = 5 * 60 * 1000;
```

Remove this block from `functions/a2a/v1.js`:

```js
// Words that carry no signal in a search query.
const STOP_WORDS = new Set([
  'a', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'but', 'by', 'do', 'does', 'for', 'from',
  'has', 'have', 'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'our', 'show',
  'that', 'the', 'their', 'them', 'there', 'they', 'this', 'to', 'us', 'was', 'we', 'what',
  'when', 'where', 'which', 'who', 'why', 'will', 'with', 'you', 'your',
]);
```

Remove this block from `functions/a2a/v1.js`:

```js
// Cached copy of the posts index for this isolate.
let indexCache = { at: 0, posts: null };
```

Remove these two functions from `functions/a2a/v1.js`:

```js
/** Load the posts index, cached in the isolate for INDEX_TTL_MS. */
async function loadPosts(env, request) {
  ...
}

/** Split a query into meaningful lowercase tokens. */
function tokenize(text) {
  ...
}

/** Score one post against the query tokens. */
function scorePost(post, tokens) {
  ...
}
```

Keep `formatPost`, `searchParts`, `recentParts`, `topicParts`, `articleParts` and the skill-selection helpers in `functions/a2a/v1.js` — they format A2A message parts and stay with that endpoint.

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test scripts/mcp-server.test.mjs`

Expected: PASS, 9 tests.

- [ ] **Step 6: Lint and commit**

```bash
npm run lint
git add functions/_lib/archive.js functions/a2a/v1.js scripts/mcp-server.test.mjs
git commit -m "refactor: share the archive search between the A2A and MCP endpoints"
```

---

## Task 2: The MCP configuration module

**Files:**
- Create: `functions/_lib/mcp-config.js`
- Test: `scripts/mcp-server.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `ORIGIN`, `MCP_NAME`, `MCP_TITLE`, `MCP_VERSION`, `MCP_DESCRIPTION`
  - `MODERN_PROTOCOL_VERSION`, `LEGACY_PROTOCOL_VERSIONS`, `SUPPORTED_PROTOCOL_VERSIONS`
  - `MCP_ENDPOINT`, `SERVER_CARD_PATH`, `SERVER_CARD_WELL_KNOWN_PATH`
  - `SERVER_CAPABILITIES`, `SERVER_ICONS`, `SERVER_INSTRUCTIONS`
  - `TOOLS`, `RESOURCES`, `RESOURCE_TEMPLATES`, `PROMPTS`
  - `buildServerCard(): object` — the Server Card document.

- [ ] **Step 1: Write the failing test**

Append to `scripts/mcp-server.test.mjs`:

```js
import {
  MCP_DESCRIPTION,
  MCP_ENDPOINT,
  MCP_NAME,
  MCP_TITLE,
  MCP_VERSION,
  MODERN_PROTOCOL_VERSION,
  SERVER_CARD_PATH,
  SERVER_CARD_WELL_KNOWN_PATH,
  SUPPORTED_PROTOCOL_VERSIONS,
  buildServerCard,
} from '../functions/_lib/mcp-config.js';

describe('server card', () => {
  it('names the server in reverse DNS form', () => {
    assert.match(MCP_NAME, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
    assert.equal(MCP_NAME, 'runany.dev/archive');
  });

  it('keeps the description within the schema limit', () => {
    assert.ok(MCP_DESCRIPTION.length <= 100, `description is ${MCP_DESCRIPTION.length} characters`);
  });

  it('declares exactly the three supported protocol versions', () => {
    assert.deepEqual(SUPPORTED_PROTOCOL_VERSIONS, ['2026-07-28', '2025-11-25', '2025-06-18']);
    assert.equal(MODERN_PROTOCOL_VERSION, '2026-07-28');
  });

  it('points at the MCP endpoint on the site origin', () => {
    assert.equal(MCP_ENDPOINT, 'https://runany.dev/mcp');
  });

  it('publishes the card at both locations', () => {
    assert.equal(SERVER_CARD_PATH, '/mcp/server-card');
    assert.equal(SERVER_CARD_WELL_KNOWN_PATH, '/.well-known/mcp/server-card.json');
  });

  it('carries the members the SEP-2127 schema requires', () => {
    const card = buildServerCard();

    assert.equal(card.$schema, 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json');
    assert.equal(card.name, MCP_NAME);
    assert.equal(card.version, MCP_VERSION);
    assert.ok(card.description.length > 0);
    assert.equal(card.remotes[0].type, 'streamable-http');
    assert.equal(card.remotes[0].url, MCP_ENDPOINT);
    assert.deepEqual(card.remotes[0].supportedProtocolVersions, SUPPORTED_PROTOCOL_VERSIONS);
  });

  it('satisfies both shapes the scanner accepts', () => {
    const card = buildServerCard();

    assert.equal(typeof card.name, 'string');
    assert.equal(typeof card.version, 'string');
    assert.equal(typeof card.endpoint, 'string');
    assert.equal(typeof card.serverInfo.name, 'string');
    assert.equal(typeof card.serverInfo.version, 'string');
  });

  it('lists the capability categories the server implements', () => {
    const card = buildServerCard();

    assert.ok(card.capabilities.tools);
    assert.ok(card.capabilities.resources);
    assert.ok(card.capabilities.prompts);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test scripts/mcp-server.test.mjs`

Expected: FAIL with `Cannot find module '../functions/_lib/mcp-config.js'`.

- [ ] **Step 3: Write the configuration module**

Create `functions/_lib/mcp-config.js`:

```js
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test scripts/mcp-server.test.mjs`

Expected: PASS, 17 tests.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint
git add functions/_lib/mcp-config.js scripts/mcp-server.test.mjs
git commit -m "feat: describe the MCP server identity and capability surface"
```

---

## Task 3: The MCP server endpoint

**Files:**
- Create: `functions/mcp/index.js`
- Test: `scripts/mcp-server.test.mjs`

**Interfaces:**
- Consumes: `loadPosts`, `tokenize`, `scorePost`, `findPost`, `postsWithTag`, `postsWithCategory`, `listTopics`, `readArticleText` from `functions/_lib/archive.js`; the constants and registries from `functions/_lib/mcp-config.js`.
- Produces: `onRequest({ request, env })` — the Pages Function handler for `POST /mcp`.

- [ ] **Step 1: Write the failing test**

Append to `scripts/mcp-server.test.mjs`:

```js
import { onRequest } from '../functions/mcp/index.js';

/** Send one JSON-RPC message to the MCP endpoint. */
async function rpc(message, { version = '2026-07-28', extraHeaders = {} } = {}) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...extraHeaders,
  };

  if (version) headers['MCP-Protocol-Version'] = version;

  const request = new Request('https://runany.dev/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify(message),
  });

  const response = await onRequest({ request, env: stubEnv() });

  const text = await response.text();

  return { response, body: text ? JSON.parse(text) : null };
}

/** The _meta block a modern request carries. */
function modernMeta(version = '2026-07-28') {
  return { 'io.modelcontextprotocol/protocolVersion': version };
}

describe('mcp endpoint', () => {
  it('refuses a GET', async () => {
    const response = await onRequest({
      request: new Request('https://runany.dev/mcp', { method: 'GET' }),
      env: stubEnv(),
    });

    assert.equal(response.status, 405);
  });

  it('answers a modern request with resultType', async () => {
    const { response, body } = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: { _meta: modernMeta() },
    }, { extraHeaders: { 'Mcp-Method': 'tools/list' } });

    assert.equal(response.status, 200);
    assert.equal(body.result.resultType, 'complete');
    assert.equal(body.result.tools.length, 4);
  });

  it('rejects a modern request without the protocol version header', async () => {
    const { response, body } = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: { _meta: modernMeta() },
    }, { version: null, extraHeaders: { 'Mcp-Method': 'tools/list' } });

    assert.equal(response.status, 400);
    assert.equal(body.error.code, -32020);
  });

  it('rejects a modern request whose method header disagrees with the body', async () => {
    const { response, body } = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: { _meta: modernMeta() },
    }, { extraHeaders: { 'Mcp-Method': 'tools/call' } });

    assert.equal(response.status, 400);
    assert.equal(body.error.code, -32020);
  });

  it('rejects a protocol version it does not speak', async () => {
    const { response, body } = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: { _meta: modernMeta('2020-01-01') },
    }, { version: '2020-01-01', extraHeaders: { 'Mcp-Method': 'tools/list' } });

    assert.equal(response.status, 400);
    assert.equal(body.error.code, -32022);
    assert.ok(body.error.data.supported.includes('2026-07-28'));
  });

  it('answers server/discover with the supported versions', async () => {
    const { body } = await rpc({
      jsonrpc: '2.0',
      id: 2,
      method: 'server/discover',
      params: { _meta: modernMeta() },
    }, { extraHeaders: { 'Mcp-Method': 'server/discover' } });

    assert.deepEqual(body.result.supportedVersions, ['2026-07-28', '2025-11-25', '2025-06-18']);
    assert.equal(body.result._meta['io.modelcontextprotocol/serverInfo'].name, 'runany.dev/archive');
  });

  it('negotiates a legacy version in the initialize handshake', async () => {
    const { response, body } = await rpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'TestClient', version: '1.0.0' },
      },
    }, { version: null });

    assert.equal(response.status, 200);
    assert.equal(body.result.protocolVersion, '2025-06-18');
    assert.equal(body.result.serverInfo.name, 'runany.dev/archive');
    assert.ok(body.result.capabilities.tools);
  });

  it('rejects the legacy handshake on a modern request', async () => {
    const { response, body } = await rpc({
      jsonrpc: '2.0',
      id: 13,
      method: 'initialize',
      params: {
        protocolVersion: '2026-07-28',
        capabilities: {},
        clientInfo: { name: 'TestClient', version: '1.0.0' },
        _meta: modernMeta(),
      },
    }, { extraHeaders: { 'Mcp-Method': 'initialize' } });

    assert.equal(response.status, 404);
    assert.equal(body.error.code, -32601);
    assert.match(body.error.message, /2025-06-18/);
  });

  it('answers a legacy request without resultType', async () => {
    const { body } = await rpc({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/list',
    }, { version: '2025-06-18' });

    assert.equal(body.result.resultType, undefined);
    assert.equal(body.result.tools.length, 4);
  });

  it('rejects an unknown method', async () => {
    const { response, body } = await rpc({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/nope',
      params: { _meta: modernMeta() },
    }, { extraHeaders: { 'Mcp-Method': 'tools/nope' } });

    assert.equal(response.status, 404);
    assert.equal(body.error.code, -32601);
  });

  it('searches the archive', async () => {
    const { body } = await rpc({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'search_articles',
        arguments: { query: 'ollama' },
        _meta: modernMeta(),
      },
    }, { extraHeaders: { 'Mcp-Method': 'tools/call', 'Mcp-Name': 'search_articles' } });

    assert.equal(body.result.isError, false);
    assert.match(body.result.content[0].text, /Running Ollama on a laptop/);
  });

  it('reports a tool that found nothing as a tool error', async () => {
    const { body } = await rpc({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'search_articles',
        arguments: { query: 'kubernetes' },
        _meta: modernMeta(),
      },
    }, { extraHeaders: { 'Mcp-Method': 'tools/call', 'Mcp-Name': 'search_articles' } });

    assert.equal(body.result.isError, true);
  });

  it('lists the resources and the templates', async () => {
    const { body: listed } = await rpc({
      jsonrpc: '2.0',
      id: 8,
      method: 'resources/list',
      params: { _meta: modernMeta() },
    }, { extraHeaders: { 'Mcp-Method': 'resources/list' } });

    assert.equal(listed.result.resources.length, 2);

    const { body: templates } = await rpc({
      jsonrpc: '2.0',
      id: 9,
      method: 'resources/templates/list',
      params: { _meta: modernMeta() },
    }, { extraHeaders: { 'Mcp-Method': 'resources/templates/list' } });

    assert.equal(templates.result.resourceTemplates.length, 2);
  });

  it('reads one article as a resource', async () => {
    const { body } = await rpc({
      jsonrpc: '2.0',
      id: 10,
      method: 'resources/read',
      params: {
        uri: 'runany://articles/running-ollama-laptop',
        _meta: modernMeta(),
      },
    }, { extraHeaders: { 'Mcp-Method': 'resources/read', 'Mcp-Name': 'runany://articles/running-ollama-laptop' } });

    assert.match(body.result.contents[0].text, /The article body\./);
  });

  it('lists and gets the prompts', async () => {
    const { body: listed } = await rpc({
      jsonrpc: '2.0',
      id: 11,
      method: 'prompts/list',
      params: { _meta: modernMeta() },
    }, { extraHeaders: { 'Mcp-Method': 'prompts/list' } });

    assert.equal(listed.result.prompts.length, 2);

    const { body: got } = await rpc({
      jsonrpc: '2.0',
      id: 12,
      method: 'prompts/get',
      params: {
        name: 'summarize_topic',
        arguments: { topic: 'docker' },
        _meta: modernMeta(),
      },
    }, { extraHeaders: { 'Mcp-Method': 'prompts/get', 'Mcp-Name': 'summarize_topic' } });

    assert.equal(got.result.messages[0].role, 'user');
    assert.match(got.result.messages[0].content.text, /docker/);
  });

  it('accepts a notification without a body', async () => {
    const { response, body } = await rpc({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    }, { version: '2025-06-18' });

    assert.equal(response.status, 202);
    assert.equal(body, null);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test scripts/mcp-server.test.mjs`

Expected: FAIL with `Cannot find module '../functions/mcp/index.js'`.

- [ ] **Step 3: Write the endpoint**

Create `functions/mcp/index.js`:

```js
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

  if (typeof id === 'undefined' || id === null) {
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
    if (method === 'initialize') {
      return { version: LEGACY_PROTOCOL_VERSIONS[0], era: 'legacy' };
    }

    // No version anywhere. The revision that asks for one is newer than the
    // ones this server speaks, so the newest legacy revision is assumed.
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
    case 'resources/read':
      return { result: await readResource(params, env, request) };
    case 'prompts/list':
      return { result: { prompts: PROMPTS } };
    case 'prompts/get':
      return { result: getPrompt(params) };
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
  const body = { jsonrpc: '2.0', id, result: era === 'modern' ? { resultType: 'complete', ...result } : result };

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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test scripts/mcp-server.test.mjs`

Expected: PASS, 34 tests.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint
git add functions/mcp/index.js scripts/mcp-server.test.mjs
git commit -m "feat: serve the runany.dev archive over MCP at /mcp"
```

---

## Task 4: The Server Card routes

**Files:**
- Create: `functions/_lib/mcp-card.js`
- Create: `functions/mcp/server-card.js`
- Create: `functions/.well-known/mcp/server-card.json.js`
- Test: `scripts/mcp-server.test.mjs`

**Interfaces:**
- Consumes: `buildServerCard()` from `functions/_lib/mcp-config.js`.
- Produces:
  - `serverCardResponse(request): Response` from `functions/_lib/mcp-card.js`.
  - `onRequest` in both route files.

- [ ] **Step 1: Write the failing test**

Append to `scripts/mcp-server.test.mjs`:

```js
import { serverCardResponse } from '../functions/_lib/mcp-card.js';

describe('server card response', () => {
  it('serves the card as JSON with the card media type', async () => {
    const response = serverCardResponse(new Request('https://runany.dev/mcp/server-card'));

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /application\/mcp-server-card\+json/);

    const card = await response.json();

    assert.equal(card.endpoint, 'https://runany.dev/mcp');
    assert.equal(card.serverInfo.name, 'runany.dev/archive');
  });

  it('caches the card for an hour', async () => {
    const response = serverCardResponse(new Request('https://runany.dev/mcp/server-card'));

    assert.match(response.headers.get('cache-control'), /max-age=3600/);
    assert.ok(response.headers.get('etag'));
  });

  it('answers a conditional request with 304', async () => {
    const first = serverCardResponse(new Request('https://runany.dev/mcp/server-card'));
    const etag = first.headers.get('etag');

    const second = serverCardResponse(
      new Request('https://runany.dev/mcp/server-card', { headers: { 'if-none-match': etag } }),
    );

    assert.equal(second.status, 304);
  });

  it('answers HEAD without a body', async () => {
    const response = serverCardResponse(
      new Request('https://runany.dev/mcp/server-card', { method: 'HEAD' }),
    );

    assert.equal(response.status, 200);
    assert.equal(await response.text(), '');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test scripts/mcp-server.test.mjs`

Expected: FAIL with `Cannot find module '../functions/_lib/mcp-card.js'`.

- [ ] **Step 3: Write the card response helper**

Create `functions/_lib/mcp-card.js`:

```js
/**
 * The HTTP side of the MCP Server Card.
 *
 * SEP-2127 lets a card live at any unreserved URI and reserves
 * GET <streamable-http-url>/server-card as the predictable one. The card is
 * served at that location and at /.well-known/mcp/server-card.json, and both
 * routes use this helper so the two documents can never differ.
 *
 * The discovery document asks for a wide open CORS policy, a one hour cache
 * and an ETag that clients revalidate with.
 */

import { buildServerCard } from './mcp-config.js';

/** The media type a Server Card is served with. */
export const CARD_CONTENT_TYPE = 'application/mcp-server-card+json';

/**
 * A stable ETag for the card.
 *
 * FNV-1a over the serialized card: cheap, deterministic and dependency-free.
 * The card changes rarely, so the value only has to change when the card
 * changes.
 *
 * @param {string} body the serialized card
 * @returns {string}
 */
function contentEtag(body) {
  let hash = 0x811c9dc5;

  for (let i = 0; i < body.length; i++) {
    hash ^= body.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return `"${hash.toString(16).padStart(8, '0')}"`;
}

/**
 * Serve the Server Card.
 *
 * @param {Request} request incoming request
 * @returns {Response}
 */
export function serverCardResponse(request) {
  const body = `${JSON.stringify(buildServerCard(), null, 2)}\n`;
  const etag = contentEtag(body);

  const headers = new Headers({
    'Content-Type': `${CARD_CONTENT_TYPE}; charset=utf-8`,
    // The discovery document asks for a one hour cache.
    'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
    'ETag': etag,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
    'Access-Control-Expose-Headers': 'ETag',
  });

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers });
  }

  const ifNoneMatch = request.headers.get('if-none-match');

  if (ifNoneMatch && ifNoneMatch.split(',').some((value) => value.trim() === etag)) {
    return new Response(null, { status: 304, headers });
  }

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  return new Response(body, { status: 200, headers });
}
```

- [ ] **Step 4: Write the two routes**

Create `functions/mcp/server-card.js`:

```js
/**
 * The MCP Server Card at the location SEP-2127 reserves.
 *
 * The specification reserves GET <streamable-http-url>/server-card, so the
 * card of the server at https://runany.dev/mcp lives at
 * https://runany.dev/mcp/server-card. The same document is also served at
 * /.well-known/mcp/server-card.json.
 */

import { serverCardResponse } from '../_lib/mcp-card.js';

export async function onRequest({ request }) {
  return serverCardResponse(request);
}
```

Create `functions/.well-known/mcp/server-card.json.js`:

```js
/**
 * The MCP Server Card at the well-known path.
 *
 * This is the path the isitagentready.com scanner probes first. The same
 * document is served at /mcp/server-card, the location SEP-2127 reserves.
 */

import { serverCardResponse } from '../../_lib/mcp-card.js';

export async function onRequest({ request }) {
  return serverCardResponse(request);
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test scripts/mcp-server.test.mjs`

Expected: PASS, 38 tests.

- [ ] **Step 6: Lint and commit**

```bash
npm run lint
git add functions/_lib/mcp-card.js functions/mcp/server-card.js functions/.well-known/mcp/server-card.json.js scripts/mcp-server.test.mjs
git commit -m "feat: publish the MCP Server Card at both discovery locations"
```

---

## Task 5: The validator and the CI wiring

**Files:**
- Create: `scripts/check-mcp-server-card.mjs`
- Modify: `package.json` (add the `test:mcp-server` script)
- Modify: `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: `buildServerCard()` and the constants from `functions/_lib/mcp-config.js`.
- Produces: a validator that exits non-zero and prints every problem it found.

- [ ] **Step 1: Write the validator**

Create `scripts/check-mcp-server-card.mjs`:

```js
#!/usr/bin/env node
/**
 * Validates the MCP Server Card published by runany.dev.
 *
 * The card is a promise to other agents: it names an endpoint, lists
 * capabilities and advertises protocol versions. This script checks that the
 * promise matches the code in this repository, so a stale URL, an unsupported
 * protocol version or a capability the MCP endpoint never implemented cannot
 * ship unnoticed.
 *
 *   1. The card carries the members the SEP-2127 schema marks REQUIRED
 *      ($schema, name, version, description) and respects their limits.
 *   2. The name matches the reverse DNS pattern of the schema and the
 *      description fits its 100 character limit.
 *   3. The remote declares a transport the schema allows and an absolute
 *      https URL on the site's own origin.
 *   4. The card satisfies both shapes the isitagentready.com scanner
 *      accepts: { name, version, endpoint } and
 *      { serverInfo: { name, version }, endpoint }.
 *   5. The card and the MCP endpoint agree on the identity, the protocol
 *      versions and the capabilities.
 *   6. Every tool, resource and prompt the card implies exists in the
 *      registry the MCP endpoint serves.
 *   7. Both locations the card is published at are served by a Pages
 *      Function, because a static file cannot set the card media type.
 *
 * Run with: node scripts/check-mcp-server-card.mjs
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MCP_ENDPOINT,
  MCP_NAME,
  MCP_VERSION,
  MODERN_PROTOCOL_VERSION,
  PROMPTS,
  RESOURCES,
  RESOURCE_TEMPLATES,
  SERVER_CAPABILITIES,
  SERVER_CARD_PATH,
  SERVER_CARD_WELL_KNOWN_PATH,
  SUPPORTED_PROTOCOL_VERSIONS,
  TOOLS,
  buildServerCard,
} from '../functions/_lib/mcp-config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const ORIGIN = 'https://runany.dev';
const SCHEMA_URL = 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json';
const NAME_PATTERN = /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/;
const DESCRIPTION_MAX = 100;
const TRANSPORTS = ['streamable-http', 'sse'];

const errors = [];

function fail(message) {
  errors.push(message);
}

function check(condition, message) {
  if (!condition) fail(message);
}

const card = buildServerCard();

// 1. The members the schema marks REQUIRED.
for (const member of ['$schema', 'name', 'version', 'description']) {
  check(typeof card[member] === 'string' && card[member].length > 0, `the card has no "${member}" member`);
}

check(card.$schema === SCHEMA_URL, `"$schema" is "${card.$schema}", expected "${SCHEMA_URL}"`);

// 2. The limits the schema puts on the name and the description.
check(
  NAME_PATTERN.test(card.name),
  `the name "${card.name}" is not a reverse DNS name matching ${NAME_PATTERN}`,
);
check(
  card.description.length <= DESCRIPTION_MAX,
  `the description is ${card.description.length} characters, the schema allows ${DESCRIPTION_MAX}`,
);

// 3. The remote.
check(Array.isArray(card.remotes) && card.remotes.length > 0, 'the card lists no remotes');

for (const remote of card.remotes || []) {
  check(TRANSPORTS.includes(remote.type), `the remote type "${remote.type}" is not one of ${TRANSPORTS.join(', ')}`);
  check(
    typeof remote.url === 'string' && remote.url.startsWith(`${ORIGIN}/`),
    `the remote url "${remote.url}" is not an absolute URL on ${ORIGIN}`,
  );
  check(remote.url.startsWith('https://'), `the remote url "${remote.url}" is not served over https`);
}

check(
  card.remotes?.[0]?.url === MCP_ENDPOINT,
  `the remote url is "${card.remotes?.[0]?.url}", the MCP endpoint is "${MCP_ENDPOINT}"`,
);

// 4. The two shapes the scanner accepts.
check(typeof card.name === 'string', 'the card has no top-level "name"');
check(typeof card.version === 'string', 'the card has no top-level "version"');
check(typeof card.endpoint === 'string', 'the card has no top-level "endpoint"');
check(typeof card.serverInfo?.name === 'string', 'the card has no "serverInfo.name"');
check(typeof card.serverInfo?.version === 'string', 'the card has no "serverInfo.version"');
check(card.endpoint === MCP_ENDPOINT, `the card endpoint is "${card.endpoint}", expected "${MCP_ENDPOINT}"`);

// 5. The card and the endpoint agree.
check(card.name === MCP_NAME, `the card name is "${card.name}", the server name is "${MCP_NAME}"`);
check(card.version === MCP_VERSION, `the card version is "${card.version}", the server version is "${MCP_VERSION}"`);
check(
  card.serverInfo?.name === MCP_NAME,
  `the card serverInfo.name is "${card.serverInfo?.name}", the server name is "${MCP_NAME}"`,
);
check(
  card.serverInfo?.version === MCP_VERSION,
  `the card serverInfo.version is "${card.serverInfo?.version}", the server version is "${MCP_VERSION}"`,
);
check(
  JSON.stringify(card.remotes?.[0]?.supportedProtocolVersions) === JSON.stringify(SUPPORTED_PROTOCOL_VERSIONS),
  `the card advertises ${JSON.stringify(card.remotes?.[0]?.supportedProtocolVersions)}, the server speaks ${JSON.stringify(SUPPORTED_PROTOCOL_VERSIONS)}`,
);
check(
  SUPPORTED_PROTOCOL_VERSIONS.includes(MODERN_PROTOCOL_VERSION),
  'the modern protocol version is not among the supported versions',
);
check(
  JSON.stringify(card.capabilities) === JSON.stringify(SERVER_CAPABILITIES),
  'the card capabilities differ from the capabilities the endpoint declares',
);

// 6. The primitives the card implies exist in the registry.
for (const tool of TOOLS) {
  check(typeof tool.name === 'string' && tool.name.length > 0, 'a tool has no name');
  check(typeof tool.description === 'string', `the tool "${tool.name}" has no description`);
  check(tool.inputSchema?.type === 'object', `the tool "${tool.name}" has no object input schema`);
}
check(TOOLS.length > 0, 'the server registers no tools');
check(RESOURCES.length > 0, 'the server registers no resources');
check(RESOURCE_TEMPLATES.length > 0, 'the server registers no resource templates');
check(PROMPTS.length > 0, 'the server registers no prompts');

for (const resource of RESOURCES) {
  check(typeof resource.uri === 'string', 'a resource has no uri');
  check(typeof resource.name === 'string', `the resource "${resource.uri}" has no name`);
}
for (const template of RESOURCE_TEMPLATES) {
  check(typeof template.uriTemplate === 'string', 'a resource template has no uriTemplate');
  check(typeof template.name === 'string', `the resource template "${template.uriTemplate}" has no name`);
}
for (const prompt of PROMPTS) {
  check(typeof prompt.name === 'string', 'a prompt has no name');
  check(typeof prompt.description === 'string', `the prompt "${prompt.name}" has no description`);
}

// 7. Both locations are served by a Pages Function.
const ROUTE_FILES = {
  [SERVER_CARD_PATH]: join(root, 'functions/mcp/server-card.js'),
  [SERVER_CARD_WELL_KNOWN_PATH]: join(root, 'functions/.well-known/mcp/server-card.json.js'),
};

for (const [route, file] of Object.entries(ROUTE_FILES)) {
  check(existsSync(file), `the route ${route} has no Pages Function at ${file}`);

  if (existsSync(file)) {
    const source = readFileSync(file, 'utf-8');
    check(
      source.includes('serverCardResponse'),
      `the route ${route} does not serve the card through serverCardResponse`,
    );
  }
}

if (errors.length > 0) {
  console.error(`MCP Server Card check failed with ${errors.length} problem(s):`);

  for (const message of errors) {
    console.error(`  - ${message}`);
  }

  process.exit(1);
}

console.log('MCP Server Card is valid.');
console.log(`  card:      ${SERVER_CARD_WELL_KNOWN_PATH} and ${SERVER_CARD_PATH}`);
console.log(`  server:    ${MCP_NAME} ${MCP_VERSION}`);
console.log(`  endpoint:  ${MCP_ENDPOINT}`);
console.log(`  protocols: ${SUPPORTED_PROTOCOL_VERSIONS.join(', ')}`);
console.log(`  surface:   ${TOOLS.length} tools, ${RESOURCES.length} resources, ${RESOURCE_TEMPLATES.length} resource templates, ${PROMPTS.length} prompts`);
```

- [ ] **Step 2: Run the validator to verify it passes**

Run: `node scripts/check-mcp-server-card.mjs`

Expected: exit code 0 and the summary lines.

- [ ] **Step 3: Add the npm script**

In `package.json`, add this line to the `scripts` object, next to `test:oauth-server`:

```json
"test:mcp-server": "node --test scripts/mcp-server.test.mjs",
```

- [ ] **Step 4: Wire the CI**

In `.github/workflows/ci.yml`, add these steps after the `Test OAuth authorization server` step:

```yaml
      - name: Test MCP server
        run: npm run test:mcp-server

      - name: Validate MCP server card
        run: node scripts/check-mcp-server-card.mjs
```

- [ ] **Step 5: Run everything and commit**

```bash
npm run lint
npm run test:mcp-server
node scripts/check-mcp-server-card.mjs
git add scripts/check-mcp-server-card.mjs package.json .github/workflows/ci.yml
git commit -m "test: validate the MCP server card against the running server"
```

---

## Task 6: Documentation

**Files:**
- Modify: `apps/web/public/auth.md`
- Modify: `apps/web/public/llms.txt`
- Modify: `apps/web/public/api/openapi.json`
- Modify: `functions/.well-known/catalog.json`

**Interfaces:**
- Consumes: the URLs and names published above.
- Produces: documentation that names the MCP endpoint and both card locations.

- [ ] **Step 1: Document the MCP endpoint in auth.md**

In `apps/web/public/auth.md`, add a row to the table under "Read access (anonymous)":

```markdown
| `https://runany.dev/mcp` | `POST` | MCP server over the Streamable HTTP transport. Searches and lists the article archive. |
| `https://runany.dev/mcp/server-card` | `GET` | MCP Server Card at the location SEP-2127 reserves. |
| `https://runany.dev/.well-known/mcp/server-card.json` | `GET` | The same MCP Server Card at the well-known path. |
```

- [ ] **Step 2: List the endpoints in llms.txt**

In `apps/web/public/llms.txt`, add these lines to the "Core Pages" list, after the A2A agent card line:

```markdown
- MCP server card: https://runany.dev/.well-known/mcp/server-card.json
- MCP server card (reserved location): https://runany.dev/mcp/server-card
- MCP server (Streamable HTTP): https://runany.dev/mcp
```

- [ ] **Step 3: Describe the card in the OpenAPI document**

In `apps/web/public/api/openapi.json`, add this path to the `paths` object:

```json
"/.well-known/mcp/server-card.json": {
  "get": {
    "summary": "The MCP Server Card of runany.dev",
    "description": "A static metadata document describing the MCP server of runany.dev: its identity, its transport endpoint and the protocol versions it speaks. The same document is served at /mcp/server-card, the location SEP-2127 reserves.",
    "operationId": "getMcpServerCard",
    "tags": ["discovery"],
    "responses": {
      "200": {
        "description": "The Server Card.",
        "content": {
          "application/mcp-server-card+json": {
            "schema": {
              "type": "object",
              "properties": {
                "name": { "type": "string" },
                "version": { "type": "string" },
                "description": { "type": "string" },
                "endpoint": { "type": "string" },
                "serverInfo": { "type": "object" },
                "remotes": { "type": "array", "items": { "type": "object" } }
              },
              "required": ["name", "version", "description", "endpoint"]
            }
          }
        }
      }
    }
  }
}
```

- [ ] **Step 4: Add the MCP server to the API catalog**

In `functions/.well-known/catalog.json`, add this entry to the `linkset` array:

```json
{
  "anchor": "https://runany.dev/mcp",
  "service-desc": [
    {
      "href": "https://runany.dev/.well-known/mcp/server-card.json",
      "type": "application/mcp-server-card+json"
    }
  ],
  "service-doc": [
    {
      "href": "https://runany.dev/llms-full.txt",
      "type": "text/plain"
    }
  ]
}
```

- [ ] **Step 5: Run the catalog validator and commit**

```bash
node scripts/check-api-catalog.mjs
node scripts/check-mcp-server-card.mjs
npm run lint
git add apps/web/public/auth.md apps/web/public/llms.txt apps/web/public/api/openapi.json functions/.well-known/catalog.json
git commit -m "docs: document the MCP server and its Server Card"
```

---

## Task 7: Deploy and verify

**Files:** none. This task deploys and checks.

**Interfaces:**
- Consumes: everything built above.
- Produces: a live MCP server and a passing scanner check.

- [ ] **Step 1: Build the site**

Run: `npm run build:web`

Expected: the Astro build finishes without errors.

- [ ] **Step 2: Deploy to Cloudflare Pages**

Run:

```bash
npm run deploy:cloudflare
```

Expected: wrangler reports the deployment URL.

- [ ] **Step 3: Verify the card at both locations**

```bash
curl -sI https://runany.dev/.well-known/mcp/server-card.json | head -3
curl -sI https://runany.dev/mcp/server-card | head -3
curl -s https://runany.dev/.well-known/mcp/server-card.json | head -20
```

Expected: `HTTP/2 200` for both, with `content-type: application/mcp-server-card+json`.

- [ ] **Step 4: Verify the MCP endpoint**

```bash
curl -s -X POST https://runany.dev/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/list' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}}'
```

Expected: a JSON-RPC result whose `tools` array holds four tools.

- [ ] **Step 5: Verify the A2A endpoint still works**

```bash
curl -s -X POST https://runany.dev/a2a/v1 \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":"1","method":"SendMessage","params":{"message":{"role":"user","parts":[{"text":"find articles about ollama"}]}}}'
```

Expected: a Message whose parts mention the Ollama articles. This is the regression check for the Task 1 refactor.

- [ ] **Step 6: Run the scanner**

```bash
curl -s -X POST https://isitagentready.com/api/scan \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://runany.dev"}' > /tmp/scan-after.json

node -e "const s=require('/tmp/scan-after.json'); console.log(s.checks.discovery.mcpServerCard.status, s.checks.discovery.mcpServerCard.message)"
```

Expected: `pass MCP Server Card found`.

- [ ] **Step 7: Commit any remaining changes**

```bash
git status --short
```

Expected: nothing outstanding. If the build wrote anything, commit it separately.
