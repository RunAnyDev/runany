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
 * and failing that, the first slug that contains it.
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
 * The shape a slug has. A slug that does not match it cannot name an
 * article, and reading it would build a path outside /blog/{slug}/.
 */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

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
  if (!slug || !SLUG_PATTERN.test(slug)) return null;

  const response = await env.ASSETS.fetch(new URL(`/blog/${slug}/index.md`, request.url));

  if (!response.ok) return null;

  return response.text();
}
