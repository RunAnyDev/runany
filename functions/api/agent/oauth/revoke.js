/**
 * Token revocation (RFC 7009).
 *
 * Serves POST /api/agent/oauth/revoke. A client sends the token it wants to
 * revoke; the authorization server marks it as revoked, so the protected
 * paths stop accepting it.
 *
 * The endpoint answers with 200 for a token it knows and for a token it
 * does not know. RFC 7009 Section 2.2 asks for that: a client must not be
 * able to find out whether a token exists.
 */

import { revokeToken } from '../../../_lib/oauth-store.js';
import { error, json, readBody } from '../../../_lib/http.js';

export async function onRequest({ request, env }) {
  if (request.method !== 'POST') {
    return error('invalid_request', 'The revocation endpoint accepts POST requests', { status: 405 });
  }

  const body = await readBody(request);
  const token = body.token;

  if (!token) {
    return error('invalid_request', 'The request names no token');
  }

  await revokeToken(env, token);

  return json({});
}
