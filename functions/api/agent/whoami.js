/**
 * Identity endpoint for authenticated agents.
 *
 * The path is behind the "runany API" Cloudflare Access application, so a
 * request only reaches this function once Access has validated the caller.
 * The token is checked again here: Cloudflare Access attaches the validated
 * token as `Cf-Access-Jwt-Assertion`, and the function verifies its
 * signature, issuer and audience before it reports the identity.
 *
 * A request that arrives without a valid token is answered with the RFC 9728
 * challenge, so a client that meets the 401 first learns where the protected
 * resource metadata lives.
 */

import { bearerToken, unauthorized, verifyAccessToken } from '../../_lib/access-tokens.js';

export async function onRequest({ request, env }) {
  const token = bearerToken(request);

  if (!token) {
    return unauthorized('invalid_token', 'A Cloudflare Access token is required for this endpoint');
  }

  // The key set location can be overridden for tests. It is not set in
  // production, so the key set of the authorization server is used.
  const jwksUri = env && env.ACCESS_JWKS_URI ? env.ACCESS_JWKS_URI : undefined;
  const result = await verifyAccessToken(token, { jwksUri });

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
