/**
 * OpenID Connect discovery metadata.
 *
 * Serves /.well-known/openid-configuration, the well-known URI of OpenID
 * Connect Discovery 1.0 Section 4. Clients that look for an OpenID Connect
 * provider find the same document that RFC 8414 clients find at
 * /.well-known/oauth-authorization-server.
 *
 * The document carries the OAuth 2.0 authorization server metadata of the
 * Cloudflare Access team of this site. This site is an OAuth 2.0
 * authorization server that issues bearer tokens rather than ID tokens, so
 * there are no ID token members to add; the authorization server metadata is
 * the part of an OpenID Connect discovery document that is always there.
 */

import { authorizationServerResponse } from '../_lib/authorization-server.js';

export async function onRequest({ request }) {
  return authorizationServerResponse(request);
}
