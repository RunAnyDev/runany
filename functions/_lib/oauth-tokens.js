/**
 * Tokens of the runany.dev authorization server.
 *
 * The authorization server issues three kinds of token:
 *
 *   access token       a bearer token for the protected paths under
 *                      /api/agent, signed with RS256
 *   ID token           the OpenID Connect token of a request that asked for
 *                      the "openid" scope
 *   identity assertion the signed statement about the user that the agent
 *                      registration profile of auth.md hands out after a
 *                      registration has been claimed
 *
 * All three carry the issuer of this authorization server, so a client can
 * check them against the metadata at /.well-known/oauth-authorization-server
 * and the key set at /.well-known/jwks.json.
 */

import { signJwt, verifyJwt } from './oauth-keys.js';
import { ACCESS_TOKEN_TTL, ISSUER, RESOURCE, SITE_RESOURCE } from './oauth-config.js';

/**
 * Whether a resource identifier belongs to this site.
 *
 * @param {string} resource resource identifier
 */
export function isSiteResource(resource) {
  return (
    resource === RESOURCE ||
    resource === SITE_RESOURCE ||
    (typeof resource === 'string' && resource.startsWith(`${RESOURCE}/`))
  );
}

/**
 * The default resource of a request that names none.
 */
export function defaultResource() {
  return RESOURCE;
}

/**
 * Issue an access token.
 *
 * @param {object} env bindings of the Pages project
 * @param {{subject: string, email: string, clientId: string, scope: string, resource: string}} grant
 * @returns {Promise<{token: string, expiresAt: number}>}
 */
export async function issueAccessToken(env, grant) {
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + ACCESS_TOKEN_TTL;

  const payload = {
    iss: ISSUER,
    sub: grant.subject,
    aud: grant.resource || RESOURCE,
    exp: expiresAt,
    iat: now,
    nbf: now,
    scope: grant.scope,
    client_id: grant.clientId,
    type: 'access',
  };

  if (grant.email) payload.email = grant.email;

  const token = await signJwt(env, payload, { typ: 'at+jwt' });
  return { token, expiresAt };
}

/**
 * Issue an ID token.
 *
 * @param {object} env bindings of the Pages project
 * @param {{subject: string, email: string, clientId: string, scope: string}} grant
 * @returns {Promise<string>}
 */
export async function issueIdToken(env, grant) {
  const now = Math.floor(Date.now() / 1000);

  const payload = {
    iss: ISSUER,
    sub: grant.subject,
    aud: grant.clientId,
    exp: now + ACCESS_TOKEN_TTL,
    iat: now,
    auth_time: now,
    type: 'id',
  };

  if (grant.email) payload.email = grant.email;

  return signJwt(env, payload, { typ: 'JWT' });
}

/**
 * Issue the identity assertion of a claimed registration.
 *
 * @param {object} env bindings of the Pages project
 * @param {{subject: string, email: string, clientId: string}} identity
 * @returns {Promise<string>}
 */
export async function issueIdentityAssertion(env, identity) {
  const now = Math.floor(Date.now() / 1000);

  const payload = {
    iss: ISSUER,
    sub: identity.subject,
    aud: identity.clientId,
    exp: now + ACCESS_TOKEN_TTL,
    iat: now,
    type: 'identity_assertion',
  };

  if (identity.email) payload.email = identity.email;

  return signJwt(env, payload, { typ: 'JWT' });
}

/**
 * Check an access token that this authorization server issued.
 *
 * @param {object} env bindings of the Pages project
 * @param {string} token the token the caller presented
 * @returns {Promise<{ok: true, payload: object} | {ok: false, error: string, description: string}>}
 */
export async function verifyAccessToken(env, token) {
  const result = await verifyJwt(env, token);
  if (!result.ok) return result;

  const { payload } = result;

  if (payload.iss !== ISSUER) {
    return {
      ok: false,
      error: 'invalid_token',
      description: `The token was issued by "${payload.iss}" instead of ${ISSUER}`,
    };
  }

  if (payload.type !== 'access') {
    return {
      ok: false,
      error: 'invalid_token',
      description: 'The token is not an access token',
    };
  }

  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.some((audience) => isSiteResource(audience))) {
    return {
      ok: false,
      error: 'invalid_token',
      description: 'The token was not issued for this resource',
    };
  }

  if (typeof payload.sub !== 'string' || !payload.sub) {
    return {
      ok: false,
      error: 'invalid_token',
      description: 'The token names no subject',
    };
  }

  return { ok: true, payload };
}
