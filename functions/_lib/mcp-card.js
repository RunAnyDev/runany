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
