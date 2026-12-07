/**
 * RFC 8414 authorization server metadata.
 *
 * Serves /.well-known/oauth-authorization-server, the well-known URI of
 * RFC 8414 Section 3. A client that wants to authenticate with runany.dev
 * reads this document to learn the issuer, the authorization endpoint, the
 * token endpoint and the key set that signs the tokens.
 *
 * The document describes the Cloudflare Access team of this site, which is
 * the authorization server that issues the tokens the protected paths
 * accept. It is relayed from the team domain, so it always reports the
 * endpoints that are really in use.
 *
 * Why a Pages Function instead of a file in apps/web/public:
 *   - The document has no file extension, so the Pages asset server would
 *     fall back to "application/octet-stream" instead of the JSON media
 *     type, and the response headers have to be set explicitly.
 *   - The document is relayed from the authorization server, so it cannot be
 *     a static file.
 */

import { authorizationServerResponse } from '../_lib/authorization-server.js';

export async function onRequest({ request }) {
  return authorizationServerResponse(request);
}
