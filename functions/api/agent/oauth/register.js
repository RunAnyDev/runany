/**
 * Dynamic client registration (RFC 7591).
 *
 * Serves POST /api/agent/oauth/register, the endpoint an agent calls to
 * register itself as a client of the authorization server. The endpoint
 * answers with the client identifier, and with a client secret when the
 * client asks for a confidential one.
 *
 * The registration is the first step of the agent registration profile in
 * auth.md: it is what lets an agent start without anybody handing it a
 * credential. The credentials that the agent receives here are only a
 * client identifier, and the token it gets in the end still needs a user
 * who signs in at the authorization endpoint.
 */

import { countClients, randomToken, saveClient, sha256Hex } from '../../../_lib/oauth-store.js';
import { MAX_CLIENTS, SCOPES_SUPPORTED } from '../../../_lib/oauth-config.js';
import { error, json, readBody } from '../../../_lib/http.js';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Whether a redirect URI is acceptable.
 *
 * The URI has to be absolute and free of a fragment. A plain http URI is
 * only allowed for a loopback address, which is the native client case of
 * RFC 8252 Section 7.3.
 *
 * @param {string} uri the redirect URI of the client
 */
function isAllowedRedirectUri(uri) {
  if (typeof uri !== 'string' || !uri) return false;

  let url;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }

  if (url.hash) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') return LOOPBACK_HOSTS.has(url.hostname);

  return false;
}

export async function onRequest({ request, env }) {
  if (request.method !== 'POST') {
    return error('invalid_request', 'The registration endpoint accepts POST requests', { status: 405 });
  }

  const body = await readBody(request);

  const redirectUris = body.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0) {
    return error('invalid_redirect_uri', 'At least one redirect URI is required');
  }
  if (!redirectUris.every(isAllowedRedirectUri)) {
    return error(
      'invalid_redirect_uri',
      'Every redirect URI has to be an absolute URI without a fragment. A plain http URI is only allowed for a loopback address.',
    );
  }

  const grantTypes = Array.isArray(body.grant_types) && body.grant_types.length > 0
    ? body.grant_types
    : ['authorization_code'];
  const responseTypes = Array.isArray(body.response_types) && body.response_types.length > 0
    ? body.response_types
    : ['code'];

  if (!responseTypes.every((type) => type === 'code')) {
    return error('invalid_client_metadata', 'The only supported response type is "code"');
  }

  const authMethod = body.token_endpoint_auth_method || 'none';
  if (!['none', 'client_secret_basic', 'client_secret_post'].includes(authMethod)) {
    return error('invalid_client_metadata', `The client authentication method "${authMethod}" is not supported`);
  }

  const scope = typeof body.scope === 'string' && body.scope ? body.scope : SCOPES_SUPPORTED.join(' ');

  if ((await countClients(env)) >= MAX_CLIENTS) {
    return error('invalid_client_metadata', 'The authorization server does not accept more clients', { status: 503 });
  }

  const clientId = `client_${randomToken(16)}`;
  let clientSecret = null;
  let clientSecretHash = null;

  if (authMethod !== 'none') {
    clientSecret = randomToken(32);
    clientSecretHash = await sha256Hex(clientSecret);
  }

  const createdAt = Math.floor(Date.now() / 1000);

  await saveClient(env, {
    client_id: clientId,
    client_secret_hash: clientSecretHash,
    client_name: typeof body.client_name === 'string' ? body.client_name : null,
    redirect_uris: redirectUris,
    grant_types: grantTypes,
    response_types: responseTypes,
    token_endpoint_auth_method: authMethod,
    scope,
    created_at: createdAt,
  });

  const registration = {
    client_id: clientId,
    client_id_issued_at: createdAt,
    redirect_uris: redirectUris,
    grant_types: grantTypes,
    response_types: responseTypes,
    token_endpoint_auth_method: authMethod,
    scope,
  };

  if (clientSecret) {
    registration.client_secret = clientSecret;
    registration.client_secret_expires_at = 0;
  }

  if (typeof body.client_name === 'string') registration.client_name = body.client_name;

  return json(registration, { status: 201 });
}
