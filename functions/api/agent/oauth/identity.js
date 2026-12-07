/**
 * Start of a registration of the agent registration profile in auth.md.
 *
 * Serves POST /api/agent/oauth/identity. An agent that wants to act for a
 * user registers here and receives the materials of the claim ceremony: a
 * claim token it keeps, and a verification URI it hands to the user.
 *
 * Two registration types are accepted:
 *
 *   service_auth  the agent knows the email of the user. The user has to
 *                 confirm the registration by signing in.
 *   anonymous     the agent knows nothing yet. The registration stays
 *                 pending until a user claims it.
 *
 * The user signs in against the Cloudflare Access application of this site,
 * so the identity that ends up on the token is the identity of a person,
 * not of the agent.
 */

import { pruneClaims, randomToken, randomUserCode, saveClaim } from '../../../_lib/oauth-store.js';
import { AUTHORIZATION_ENDPOINT, CLAIM_ENDPOINT, CLAIM_TTL, RESOURCE, SCOPES_SUPPORTED } from '../../../_lib/oauth-config.js';
import { error, json, readBody } from '../../../_lib/http.js';

export async function onRequest({ request, env }) {
  if (request.method !== 'POST') {
    return error('invalid_request', 'The identity endpoint accepts POST requests', { status: 405 });
  }

  const body = await readBody(request);
  const type = typeof body.type === 'string' && body.type ? body.type : 'anonymous';

  if (!['service_auth', 'anonymous'].includes(type)) {
    return error('invalid_request', `The registration type "${type}" is not supported`);
  }

  if (type === 'service_auth' && typeof body.login_hint === 'string' && body.login_hint && !body.login_hint.includes('@')) {
    return error('invalid_request', 'The login hint has to be an email address');
  }

  // The claims of earlier registrations that nobody confirmed are removed,
  // so the table does not grow without bound.
  await pruneClaims(env);

  const claimToken = randomToken(32);
  const userCode = randomUserCode();
  const now = Math.floor(Date.now() / 1000);
  const scope = SCOPES_SUPPORTED.join(' ');

  await saveClaim(env, {
    claim_token: claimToken,
    user_code: userCode,
    scope,
    resource: RESOURCE,
    expires_at: now + CLAIM_TTL,
    created_at: now,
  });

  const registration = {
    registration_id: `reg_${randomToken(12)}`,
    registration_type: type,
    claim_url: CLAIM_ENDPOINT,
    claim_token: claimToken,
    claim_token_expires: new Date((now + CLAIM_TTL) * 1000).toISOString(),
    post_claim_scopes: SCOPES_SUPPORTED,
  };

  // The ceremony materials come with the registration when the agent named
  // the user. An anonymous registration asks the claim endpoint for them.
  if (type === 'service_auth') {
    registration.claim = {
      user_code: userCode,
      expires_in: CLAIM_TTL,
      verification_uri: `${AUTHORIZATION_ENDPOINT}?claim_token=${encodeURIComponent(claimToken)}&user_code=${encodeURIComponent(userCode)}`,
      interval: 5,
    };
  }

  return json(registration);
}
