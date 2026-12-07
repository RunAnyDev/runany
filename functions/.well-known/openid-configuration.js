/**
 * OpenID Connect discovery metadata.
 *
 * Serves /.well-known/openid-configuration, the well-known URI of OpenID
 * Connect Discovery 1.0 Section 4. Clients that look for an OpenID Connect
 * provider find the same document that RFC 8414 clients find at
 * /.well-known/oauth-authorization-server.
 *
 * The authorization server of this site issues ID tokens for requests that
 * ask for the "openid" scope, and it has a user information endpoint, so
 * the OpenID Connect members of the document are there.
 */

import { authorizationServerResponse } from '../_lib/authorization-server.js';

export async function onRequest({ request }) {
  return authorizationServerResponse(request);
}
