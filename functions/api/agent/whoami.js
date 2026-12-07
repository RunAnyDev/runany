/**
 * Identity endpoint for authenticated agents.
 *
 * The path is protected by the authorization server of this site. A request
 * only reaches this function with a bearer token, and the function checks
 * the token again here before it reports the identity.
 *
 * Two kinds of token are accepted:
 *
 *   - the access token of this site's authorization server, a JWT signed
 *     with the RS256 key of the site and verified against the key set at
 *     /.well-known/jwks.json.
 *   - the application token of Cloudflare Access, which is what the edge
 *     attaches to a request it authenticated itself.
 *
 * A request that arrives without a valid token is answered with the RFC 9728
 * challenge, so a client that meets the 401 first learns where the protected
 * resource metadata lives.
 */

import { bearerToken, unauthorized, verifyAccessToken } from '../../_lib/access-tokens.js';
import { verifyAccessToken as verifyOwnToken } from '../../_lib/oauth-tokens.js';

export async function onRequest({ request, env }) {
  const token = bearerToken(request);

  if (!token) {
    return unauthorized('invalid_token', 'An access token is required for this endpoint');
  }

  // The token of this site's own authorization server comes first.
  let result = await verifyOwnToken(env, token);

  if (!result.ok) {
    // The key set location can be overridden for tests. It is not set in
    // production, so the key set of the Cloudflare Access team is used.
    const jwksUri = env && env.ACCESS_JWKS_URI ? env.ACCESS_JWKS_URI : undefined;
    result = await verifyAccessToken(token, { jwksUri });
  }

  if (!result.ok) {
    return unauthorized(result.error, result.description);
  }

  const payload = result.payload;

  const body = {
    resource: 'https://runany.dev',
    subject: payload.sub ?? null,
    email: payload.email ?? null,
    audience: payload.aud ?? null,
    issuer: payload.iss ?? null,
    token_type: payload.type ?? null,
    scope: payload.scope ?? null,
    issued_at: payload.iat ?? null,
    expires_at: payload.exp ?? null,
  };

  return new Response(`${JSON.stringify(body, null, 2)}\n`, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
