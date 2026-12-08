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
          const slug = path.replace(/^\/blog\//, '').replace(/\/index\.md$/, '');

          if (!FIXTURE_POSTS.some((post) => post.slug === slug)) {
            return new Response('Not found', { status: 404 });
          }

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

  it('names the transport for the card shapes that read it', () => {
    const card = buildServerCard();

    assert.equal(card.transport.type, 'streamable-http');
    assert.equal(card.transport.url, MCP_ENDPOINT);
    assert.equal(card.url, MCP_ENDPOINT);
    assert.equal(card.endpoint, MCP_ENDPOINT);
  });
});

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
    const { response, body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: { _meta: modernMeta() },
      },
      { extraHeaders: { 'Mcp-Method': 'tools/list' } },
    );

    assert.equal(response.status, 200);
    assert.equal(body.result.resultType, 'complete');
    assert.equal(body.result.tools.length, 4);
  });

  it('rejects a modern request without the protocol version header', async () => {
    const { response, body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: { _meta: modernMeta() },
      },
      { version: null, extraHeaders: { 'Mcp-Method': 'tools/list' } },
    );

    assert.equal(response.status, 400);
    assert.equal(body.error.code, -32020);
  });

  it('rejects a modern request whose method header disagrees with the body', async () => {
    const { response, body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: { _meta: modernMeta() },
      },
      { extraHeaders: { 'Mcp-Method': 'tools/call' } },
    );

    assert.equal(response.status, 400);
    assert.equal(body.error.code, -32020);
  });

  it('rejects a protocol version it does not speak', async () => {
    const { response, body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: { _meta: modernMeta('2020-01-01') },
      },
      { version: '2020-01-01', extraHeaders: { 'Mcp-Method': 'tools/list' } },
    );

    assert.equal(response.status, 400);
    assert.equal(body.error.code, -32022);
    assert.ok(body.error.data.supported.includes('2026-07-28'));
  });

  it('answers server/discover with the supported versions', async () => {
    const { body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'server/discover',
        params: { _meta: modernMeta() },
      },
      { extraHeaders: { 'Mcp-Method': 'server/discover' } },
    );

    assert.deepEqual(body.result.supportedVersions, ['2026-07-28', '2025-11-25', '2025-06-18']);
    assert.equal(body.result._meta['io.modelcontextprotocol/serverInfo'].name, 'runany.dev/archive');
  });

  it('negotiates a legacy version in the initialize handshake', async () => {
    const { response, body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'TestClient', version: '1.0.0' },
        },
      },
      { version: null },
    );

    assert.equal(response.status, 200);
    assert.equal(body.result.protocolVersion, '2025-06-18');
    assert.equal(body.result.serverInfo.name, 'runany.dev/archive');
    assert.ok(body.result.capabilities.tools);
  });

  it('rejects the legacy handshake on a modern request', async () => {
    const { response, body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 13,
        method: 'initialize',
        params: {
          protocolVersion: '2026-07-28',
          capabilities: {},
          clientInfo: { name: 'TestClient', version: '1.0.0' },
          _meta: modernMeta(),
        },
      },
      { extraHeaders: { 'Mcp-Method': 'initialize' } },
    );

    assert.equal(response.status, 404);
    assert.equal(body.error.code, -32601);
    assert.match(body.error.message, /2025-06-18/);
  });

  it('answers a legacy request without resultType', async () => {
    const { body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/list',
      },
      { version: '2025-06-18' },
    );

    assert.equal(body.result.resultType, undefined);
    assert.equal(body.result.tools.length, 4);
  });

  it('rejects an unknown method', async () => {
    const { response, body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/nope',
        params: { _meta: modernMeta() },
      },
      { extraHeaders: { 'Mcp-Method': 'tools/nope' } },
    );

    assert.equal(response.status, 404);
    assert.equal(body.error.code, -32601);
  });

  it('searches the archive', async () => {
    const { body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'search_articles',
          arguments: { query: 'ollama' },
          _meta: modernMeta(),
        },
      },
      { extraHeaders: { 'Mcp-Method': 'tools/call', 'Mcp-Name': 'search_articles' } },
    );

    assert.equal(body.result.isError, false);
    assert.match(body.result.content[0].text, /Running Ollama on a laptop/);
  });

  it('reports a tool that found nothing as a tool error', async () => {
    const { body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'search_articles',
          arguments: { query: 'kubernetes' },
          _meta: modernMeta(),
        },
      },
      { extraHeaders: { 'Mcp-Method': 'tools/call', 'Mcp-Name': 'search_articles' } },
    );

    assert.equal(body.result.isError, true);
  });

  it('lists the resources and the templates', async () => {
    const { body: listed } = await rpc(
      {
        jsonrpc: '2.0',
        id: 8,
        method: 'resources/list',
        params: { _meta: modernMeta() },
      },
      { extraHeaders: { 'Mcp-Method': 'resources/list' } },
    );

    assert.equal(listed.result.resources.length, 2);

    const { body: templates } = await rpc(
      {
        jsonrpc: '2.0',
        id: 9,
        method: 'resources/templates/list',
        params: { _meta: modernMeta() },
      },
      { extraHeaders: { 'Mcp-Method': 'resources/templates/list' } },
    );

    assert.equal(templates.result.resourceTemplates.length, 2);
  });

  it('reads one article as a resource', async () => {
    const { body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'resources/read',
        params: {
          uri: 'runany://articles/running-ollama-laptop',
          _meta: modernMeta(),
        },
      },
      {
        extraHeaders: {
          'Mcp-Method': 'resources/read',
          'Mcp-Name': 'runany://articles/running-ollama-laptop',
        },
      },
    );

    assert.match(body.result.contents[0].text, /The article body\./);
  });

  it('answers a resource read that finds nothing with a JSON-RPC error', async () => {
    const { response, body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 14,
        method: 'resources/read',
        params: {
          uri: 'runany://articles/no-such-article',
          _meta: modernMeta(),
        },
      },
      {
        extraHeaders: {
          'Mcp-Method': 'resources/read',
          'Mcp-Name': 'runany://articles/no-such-article',
        },
      },
    );

    assert.equal(response.status, 200);
    assert.equal(body.error.code, -32602);
    assert.equal(body.result, undefined);
  });

  it('answers a prompt that needs an argument it did not get with a JSON-RPC error', async () => {
    const { body } = await rpc(
      {
        jsonrpc: '2.0',
        id: 15,
        method: 'prompts/get',
        params: {
          name: 'summarize_topic',
          arguments: {},
          _meta: modernMeta(),
        },
      },
      { extraHeaders: { 'Mcp-Method': 'prompts/get', 'Mcp-Name': 'summarize_topic' } },
    );

    assert.equal(body.error.code, -32602);
    assert.equal(body.result, undefined);
  });

  it('lists and gets the prompts', async () => {
    const { body: listed } = await rpc(
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'prompts/list',
        params: { _meta: modernMeta() },
      },
      { extraHeaders: { 'Mcp-Method': 'prompts/list' } },
    );

    assert.equal(listed.result.prompts.length, 2);

    const { body: got } = await rpc(
      {
        jsonrpc: '2.0',
        id: 12,
        method: 'prompts/get',
        params: {
          name: 'summarize_topic',
          arguments: { topic: 'docker' },
          _meta: modernMeta(),
        },
      },
      { extraHeaders: { 'Mcp-Method': 'prompts/get', 'Mcp-Name': 'summarize_topic' } },
    );

    assert.equal(got.result.messages[0].role, 'user');
    assert.match(got.result.messages[0].content.text, /docker/);
  });

  it('accepts a notification without a body', async () => {
    const { response, body } = await rpc(
      {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      },
      { version: '2025-06-18' },
    );

    assert.equal(response.status, 202);
    assert.equal(body, null);
  });
});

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

  it('refuses a slug that is not a slug', async () => {
    const text = await readArticleText(stubEnv(), new Request(REQUEST_URL), '../../api/status');
    assert.equal(text, null);
  });
});
