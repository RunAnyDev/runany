/**
 * Claim ceremony of the agent registration profile in auth.md.
 *
 * Serves POST /api/agent/oauth/claim and GET /api/agent/oauth/claim.
 *
 * The agent posts here to start the ceremony, which answers with the
 * materials the agent hands to the user: a code and the verification URI
 * where the user signs in. The agent then polls the token endpoint until
 * the user confirmed the registration.
 *
 * The GET answers the status of a registration, which is the polling
 * surface of the ceremony.
 */

import { findClaim, randomUserCode, refreshClaim } from '../../../_lib/oauth-store.js';
import { AUTHORIZATION_ENDPOINT, CLAIM_TTL } from '../../../_lib/oauth-config.js';
import { error, json, readBody } from '../../../_lib/http.js';

export async function onRequest({ request, env }) {
  const url = new URL(request.url);

  if (request.method === 'GET') {
    const claimToken = url.searchParams.get('claim_token');
    if (!claimToken) {
      return error('invalid_request', 'The request names no claim token');
    }

    const claim = await findClaim(env, claimToken);
    if (!claim) {
      return error('invalid_request', 'The claim is unknown', { status: 404 });
    }

    return json({
      status: claim.claimed_at ? 'claimed' : 'pending',
      expires_at: new Date(claim.expires_at * 1000).toISOString(),
    });
  }

  if (request.method !== 'POST') {
    return error('invalid_request', 'The claim endpoint accepts POST requests', { status: 405 });
  }

  const body = await readBody(request);
  const claimToken = body.claim_token;

  if (!claimToken) {
    return error('invalid_request', 'The request names no claim token');
  }

  const claim = await findClaim(env, claimToken);
  if (!claim) {
    return error('invalid_request', 'The claim is unknown', { status: 404 });
  }

  const now = Math.floor(Date.now() / 1000);
  if (claim.expires_at < now) {
    return error('claim_expired', 'The registration has expired. Register again.', { status: 410 });
  }

  if (claim.claimed_at) {
    return json({
      registration_id: `reg_${claimToken.slice(0, 12)}`,
      status: 'completed',
      expires_at: new Date(claim.expires_at * 1000).toISOString(),
    });
  }

  // A fresh code and verification URI, so that a user who missed the first
  // window can try again.
  const userCode = randomUserCode();
  await refreshClaim(env, claimToken, userCode);

  return json({
    registration_id: `reg_${claimToken.slice(0, 12)}`,
    claim_attempt_id: `cla_${userCode.replace('-', '').toLowerCase()}`,
    status: 'initiated',
    expires_at: new Date(claim.expires_at * 1000).toISOString(),
    claim_attempt: {
      user_code: userCode,
      expires_in: CLAIM_TTL,
      verification_uri: `${AUTHORIZATION_ENDPOINT}?claim_token=${encodeURIComponent(claimToken)}&user_code=${encodeURIComponent(userCode)}`,
      interval: 5,
    },
  });
}
