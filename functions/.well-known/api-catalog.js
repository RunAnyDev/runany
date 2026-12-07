/**
 * RFC 9727 API catalog.
 *
 * Serves /.well-known/api-catalog as an RFC 9264 Linkset document so agents
 * can discover every public API on runany.dev from a single well-known URI.
 *
 * Why a Pages Function instead of a file in apps/web/public:
 *   - The catalog has no file extension, so the Pages asset server would fall
 *     back to `application/octet-stream`. RFC 9727 Section 4.2 requires the
 *     Linkset media type `application/linkset+json`, so the response headers
 *     have to be set explicitly.
 *   - RFC 9727 Section 2 also requires a HEAD request to this URI to resolve
 *     with a Link header carrying the `api-catalog` relation. Static assets
 *     cannot answer that per-request.
 *
 * The linkset itself lives in ./catalog.json so scripts/check-api-catalog.mjs
 * can validate the same bytes that are served here.
 */

import catalog from './catalog.json';

// RFC 9727 Section 7.3: the registered Profile URI for API catalog linksets.
const PROFILE_URI = 'https://www.rfc-editor.org/info/rfc9727';
const LINKSET_CONTENT_TYPE = `application/linkset+json; profile="${PROFILE_URI}"`;
const CATALOG_URL = 'https://runany.dev/.well-known/api-catalog';

export async function onRequest({ request }) {
  const headers = new Headers({
    'Content-Type': LINKSET_CONTENT_TYPE,
    'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
    'Access-Control-Allow-Origin': '*',
    // RFC 9727 Section 2: the HEAD response must carry the api-catalog
    // relation. It is also sent on GET so the relation is discoverable from
    // either method.
    'Link': `<${CATALOG_URL}>; rel="api-catalog"`,
  });

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  return new Response(`${JSON.stringify(catalog, null, 2)}\n`, {
    status: 200,
    headers,
  });
}
