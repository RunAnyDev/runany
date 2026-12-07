/**
 * A2A Agent Card.
 *
 * Serves the Agent Card for the runany.dev agent at the well-known URI the
 * A2A specification registers:
 *
 *   GET /.well-known/agent-card.json
 *
 * Why a Pages Function instead of a file in apps/web/public:
 *   - The card must be served as `application/json` with the caching headers
 *     the A2A specification asks for (Section 8.6): a Cache-Control max-age
 *     and an ETag so clients can revalidate with If-None-Match instead of
 *     re-downloading an unchanged card. Static assets cannot compute an
 *     ETag per response.
 *   - The card is the discovery entry point for the A2A JSON-RPC endpoint, so
 *     the function is the one place that knows the canonical card URL and
 *     can keep the two in sync.
 *
 * The card data itself lives in ./agent-card.data.json so that
 * scripts/check-agent-card.mjs validates the exact bytes that are served
 * here, the same way scripts/check-api-catalog.mjs validates catalog.json.
 */

import card from './agent-card.data.json';

const AGENT_CARD_URL = 'https://runany.dev/.well-known/agent-card.json';

/**
 * A stable ETag for the card.
 *
 * FNV-1a over the serialized card: cheap, deterministic and dependency-free.
 * The card changes rarely, so the value only has to change when the card
 * changes, not to be a cryptographic digest.
 */
function contentEtag(body) {
  let hash = 0x811c9dc5;

  for (let i = 0; i < body.length; i++) {
    hash ^= body.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return `"${hash.toString(16).padStart(8, '0')}"`;
}

export async function onRequest({ request }) {
  const body = `${JSON.stringify(card, null, 2)}\n`;
  const etag = contentEtag(body);

  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    // A2A specification Section 8.6: agent cards change infrequently, so
    // cache them and let clients revalidate with If-None-Match.
    'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
    'ETag': etag,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept, Content-Type',
    // Advertise the card from the card itself, so a client that reached it
    // by a direct link can confirm the canonical URI it fetched.
    'Link': `<${AGENT_CARD_URL}>; rel="self"`,
  });

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers });
  }

  // Conditional request: the client's cached copy is still current.
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch && ifNoneMatch.split(',').some((value) => value.trim() === etag)) {
    return new Response(null, { status: 304, headers });
  }

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  return new Response(body, { status: 200, headers });
}
