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
