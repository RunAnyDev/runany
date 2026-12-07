/**
 * Token endpoint of the runany.dev authorization server.
 *
 * Serves POST /api/agent/oauth/token and answers four grants:
 *
 *   authorization_code                      RFC 6749 Section 4.1.3
 *   refresh_token                           RFC 6749 Section 6
 *   urn:workos:agent-auth:grant-type:claim  the claim ceremony of auth.md
 *   urn:ietf:params:oauth:grant-type:jwt-bearer
 *                                          RFC 7523, exchanging an identity
 *                                          assertion for an access token
 *
 * The authorization code grant is the standard flow: the client sends the
 * code it got from the authorization endpoint together with the verifier of
 * its PKCE challenge, and gets an access token back.
 */

import {
  consumeCode,
  findClient,
  findClaim,
  findTokenByRefresh,
  randomToken,
  saveToken,
  sha256Hex,
} from '../../../_lib/oauth-store.js';
import { ACCESS_TOKEN_TTL, ISSUER, RESOURCE } from '../../../_lib/oauth-config.js';
import { issueAccessToken, issueIdToken, issueIdentityAssertion, isSiteResource } from '../../../_lib/oauth-tokens.js';
import { verifyJwt } from '../../../_lib/oauth-keys.js';
import { error, json, readBody } from '../../../_lib/http.js';

/** The grant of the claim ceremony of the agent registration profile. */
const CLAIM_GRANT = 'urn:workos:agent-auth:grant-type:claim';

/** The grant that exchanges an identity assertion for an access token. */
const ASSERTION_GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';

/** The client that the registration profile issues tokens for. */
const REGISTRATION_CLIENT = 'urn:runany.dev:agent-registration';

/**
 * The PKCE challenge of a verifier (RFC 7636 Section 4.2).
 *
 * @param {string} verifier the code verifier of the client
 */
async function pkceChallenge(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  let binary = '';
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Check the credential of a client.
 *
 * @param {object} env bindings of the Pages project
 * @param {Request} request incoming request
 * @param {object} body the parsed body of the request
 * @param {object} client the registered client
 */
async function authenticateClient(env, request, body, client) {
  if (client.token_endpoint_auth_method === 'none') return true;

  let presented = null;

  if (client.token_endpoint_auth_method === 'client_secret_basic') {
    const header = request.headers.get('authorization') || '';
    const match = /^Basic\s+(.+)$/i.exec(header.trim());
    if (match) {
      try {
        const decoded = atob(match[1]);
        const separator = decoded.indexOf(':');
        if (separator > 0) {
          presented = decoded.slice(separator + 1);
        }
      } catch {
        presented = null;
      }
    }
  } else {
    presented = body.client_secret || null;
  }

  if (!presented || !client.client_secret_hash) return false;

  const hash = await sha256Hex(presented);
  if (hash.length !== client.client_secret_hash.length) return false;

  // Compare without an early exit.
  let difference = 0;
  for (let i = 0; i < hash.length; i += 1) difference |= hash.charCodeAt(i) ^ client.client_secret_hash.charCodeAt(i);
  return difference === 0;
}

/**
 * The response of a successful grant.
 *
 * @param {object} options the parts of the response
 */
function tokenResponse({ accessToken, expiresIn, scope, refreshToken, idToken, identityAssertion, resource }) {
  const body = {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: expiresIn,
    scope,
  };

  if (refreshToken) body.refresh_token = refreshToken;
  if (idToken) body.id_token = idToken;
  if (identityAssertion) body.identity_assertion = identityAssertion;
  if (resource) body.resource = resource;

  return json(body);
}

export async function onRequest({ request, env }) {
  if (request.method !== 'POST') {
    return error('invalid_request', 'The token endpoint accepts POST requests', { status: 405 });
  }

  const body = await readBody(request);
  const grantType = body.grant_type;

  // --- The claim ceremony of the agent registration profile --------------

  if (grantType === CLAIM_GRANT) {
    const claimToken = body.claim_token;
    if (!claimToken) {
      return error('invalid_request', 'The request names no claim token');
    }

    const claim = await findClaim(env, claimToken);
    if (!claim) {
      return error('invalid_grant', 'The claim is unknown');
    }
    if (!claim.claimed_at) {
      return error('authorization_pending', 'The user has not confirmed the registration yet');
    }
    if (claim.expires_at < Math.floor(Date.now() / 1000)) {
      return error('expired_token', 'The claim has expired. Register again.');
    }

    const resource = claim.resource || RESOURCE;
    const { token, expiresAt } = await issueAccessToken(env, {
      subject: claim.subject,
      email: claim.email,
      clientId: REGISTRATION_CLIENT,
      scope: claim.scope,
      resource,
    });

    const identityAssertion = await issueIdentityAssertion(env, {
      subject: claim.subject,
      email: claim.email,
      clientId: REGISTRATION_CLIENT,
    });

    const refreshToken = randomToken(32);
    await saveToken(env, {
      access_token: token,
      client_id: REGISTRATION_CLIENT,
      subject: claim.subject,
      email: claim.email,
      scope: claim.scope,
      resource,
      refresh_token: refreshToken,
      expires_at: expiresAt,
      created_at: Math.floor(Date.now() / 1000),
    });

    return tokenResponse({
      accessToken: token,
      expiresIn: expiresAt - Math.floor(Date.now() / 1000),
      scope: claim.scope,
      refreshToken,
      identityAssertion,
      resource,
    });
  }

  // --- The exchange of an identity assertion ------------------------------

  if (grantType === ASSERTION_GRANT) {
    const assertion = body.assertion;
    if (!assertion) {
      return error('invalid_request', 'The request names no assertion');
    }

    const verified = await verifyJwt(env, assertion);
    if (!verified.ok) {
      return error('invalid_grant', 'The assertion is not valid');
    }
    if (verified.payload.iss !== ISSUER || verified.payload.type !== 'identity_assertion') {
      return error('invalid_grant', 'The assertion was not issued by this authorization server');
    }

    const resource = body.resource || RESOURCE;
    if (!isSiteResource(resource)) {
      return error('invalid_target', 'The requested resource does not belong to this site');
    }

    const { token, expiresAt } = await issueAccessToken(env, {
      subject: verified.payload.sub,
      email: verified.payload.email,
      clientId: verified.payload.aud || REGISTRATION_CLIENT,
      scope: verified.payload.scope || 'openid email profile',
      resource,
    });

    return tokenResponse({
      accessToken: token,
      expiresIn: expiresAt - Math.floor(Date.now() / 1000),
      scope: verified.payload.scope || 'openid email profile',
      resource,
    });
  }

  // --- The standard grants -------------------------------------------------

  const clientId = body.client_id;
  if (!clientId) {
    return error('invalid_client', 'The request names no client');
  }

  const client = await findClient(env, clientId);
  if (!client) {
    return error('invalid_client', 'The client is not registered');
  }

  if (!(await authenticateClient(env, request, body, client))) {
    return error('invalid_client', 'The client could not be authenticated', { status: 401 });
  }

  if (grantType === 'authorization_code') {
    const code = body.code;
    const codeVerifier = body.code_verifier;
    const redirectUri = body.redirect_uri;

    if (!code) return error('invalid_request', 'The request names no code');
    if (!codeVerifier) return error('invalid_request', 'The request names no code verifier');

    const record = await consumeCode(env, code);
    if (!record) {
      return error('invalid_grant', 'The code is unknown or was used already');
    }
    if (record.expires_at < Math.floor(Date.now() / 1000)) {
      return error('invalid_grant', 'The code has expired');
    }
    if (record.client_id !== clientId) {
      return error('invalid_grant', 'The code was issued to another client');
    }
    if (redirectUri && record.redirect_uri !== redirectUri) {
      return error('invalid_grant', 'The redirect URI does not match the one of the code');
    }
    if ((await pkceChallenge(codeVerifier)) !== record.code_challenge) {
      return error('invalid_grant', 'The code verifier does not match the code challenge');
    }

    const scope = record.scope;
    const { token, expiresAt } = await issueAccessToken(env, {
      subject: record.subject,
      email: record.email,
      clientId,
      scope,
      resource: record.resource,
    });

    let idToken = null;
    if (scope.split(' ').includes('openid')) {
      idToken = await issueIdToken(env, {
        subject: record.subject,
        email: record.email,
        clientId,
        scope,
      });
    }

    let refreshToken = null;
    if (client.grant_types.includes('refresh_token') || scope.split(' ').includes('offline_access')) {
      refreshToken = randomToken(32);
    }

    await saveToken(env, {
      access_token: token,
      client_id: clientId,
      subject: record.subject,
      email: record.email,
      scope,
      resource: record.resource,
      refresh_token: refreshToken,
      expires_at: expiresAt,
      created_at: Math.floor(Date.now() / 1000),
    });

    return tokenResponse({
      accessToken: token,
      expiresIn: ACCESS_TOKEN_TTL,
      scope,
      refreshToken,
      idToken,
      resource: record.resource,
    });
  }

  if (grantType === 'refresh_token') {
    const refreshToken = body.refresh_token;
    if (!refreshToken) return error('invalid_request', 'The request names no refresh token');

    const record = await findTokenByRefresh(env, refreshToken);
    if (!record) {
      return error('invalid_grant', 'The refresh token is unknown or was revoked');
    }
    if (record.client_id !== clientId) {
      return error('invalid_grant', 'The refresh token was issued to another client');
    }

    const resource = record.resource || RESOURCE;
    const { token, expiresAt } = await issueAccessToken(env, {
      subject: record.subject,
      email: record.email,
      clientId,
      scope: record.scope,
      resource,
    });

    const nextRefreshToken = randomToken(32);
    await saveToken(env, {
      access_token: token,
      client_id: clientId,
      subject: record.subject,
      email: record.email,
      scope: record.scope,
      resource,
      refresh_token: nextRefreshToken,
      expires_at: expiresAt,
      created_at: Math.floor(Date.now() / 1000),
    });

    return tokenResponse({
      accessToken: token,
      expiresIn: ACCESS_TOKEN_TTL,
      scope: record.scope,
      refreshToken: nextRefreshToken,
      resource,
    });
  }

  return error('unsupported_grant_type', `The grant "${grantType}" is not supported`);
}
