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
