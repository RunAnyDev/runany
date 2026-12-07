/**
 * Authorization endpoint of the runany.dev authorization server.
 *
 * Serves GET /api/agent/oauth/authorize, the endpoint where a user signs
 * in and an agent asks for permission.
 *
 * The path sits behind the Cloudflare Access application of this site, so
 * the user authenticates there first: Access checks the policy of the
 * application and only then forwards the request to this function with the
 * application token in the Cf-Access-Jwt-Assertion header. The identity in
 * that token is the identity the issued tokens are bound to.
 *
 * Two requests are answered here:
 *
 *   - an authorization request of RFC 6749 Section 4.1.1, which answers
 *     with a redirect that carries an authorization code.
 *   - a claim of the agent registration profile in auth.md, which answers
 *     with a page that confirms the registration.
 */

import { verifyAccessToken } from '../../../_lib/access-tokens.js';
import { findClient, findClaim, completeClaim, randomToken, saveCode } from '../../../_lib/oauth-store.js';
import { CODE_TTL, SCOPES_SUPPORTED } from '../../../_lib/oauth-config.js';
import { defaultResource, isSiteResource } from '../../../_lib/oauth-tokens.js';
import { error } from '../../../_lib/http.js';

/**
 * The identity of the user behind the request.
 *
 * @param {Request} request incoming request
 */
async function signedInUser(request) {
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return null;

  const result = await verifyAccessToken(token);
  if (!result.ok) return null;

  const { payload } = result;
  return {
    subject: payload.sub,
    email: payload.email,
  };
}

/**
 * A redirect that carries an error back to the client (RFC 6749 Section 4.1.2.1).
 *
 * @param {string} redirectUri the redirect URI of the client
 * @param {string} state the state the client sent
 * @param {string} code error code
 * @param {string} description human readable description
 */
function errorRedirect(redirectUri, state, code, description) {
  const target = new URL(redirectUri);
  target.searchParams.set('error', code);
  if (description) target.searchParams.set('error_description', description);
  if (state) target.searchParams.set('state', state);

  return new Response(null, { status: 302, headers: { Location: target.toString() } });
}

/**
 * The page that confirms a claimed registration.
 *
 * @param {{email: string, userCode: string}} claim the completed claim
 */
function claimPage(claim) {
  const body = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Registration confirmed — runany.dev</title>
    <style>
      body { background: #020617; color: #e2e8f0; font-family: ui-sans-serif, system-ui, sans-serif; margin: 0; display: grid; place-items: center; min-height: 100vh; }
      main { max-width: 32rem; padding: 2rem; }
      h1 { color: #f8fafc; font-size: 1.5rem; margin: 0 0 1rem; }
      p { color: #94a3b8; line-height: 1.7; }
      code { background: #1e293b; border-radius: 0.25rem; color: #67e8f9; padding: 0.125rem 0.375rem; }
    </style>
  </head>
  <body>
    <main>
      <h1>Registration confirmed</h1>
      <p>The agent is registered for <strong>${claim.email}</strong>. The confirmation code was <code>${claim.userCode}</code>.</p>
      <p>You can close this tab. The agent picks the token up on its own.</p>
    </main>
  </body>
</html>
`;

  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const params = url.searchParams;

  const identity = await signedInUser(request);
  if (!identity) {
    return error(
      'access_denied',
      'The user is not signed in. This endpoint sits behind the Cloudflare Access application of the site.',
      { status: 401 },
    );
  }

  // A claim of the agent registration profile: the user signs in and the
  // registration is bound to the identity that signed in.
  const claimToken = params.get('claim_token');
  if (claimToken) {
    const claim = await findClaim(env, claimToken);
    if (!claim) {
      return error('invalid_request', 'The claim is unknown.', { status: 404 });
    }
    if (claim.claimed_at) {
      return claimPage({ email: claim.email || identity.email, userCode: claim.user_code });
    }
    if (claim.expires_at < Math.floor(Date.now() / 1000)) {
      return error('expired_token', 'The claim has expired. Register again.', { status: 400 });
    }

    await completeClaim(env, claimToken, { subject: identity.subject, email: identity.email });

    return claimPage({ email: identity.email, userCode: claim.user_code });
  }

  const responseType = params.get('response_type');
  const clientId = params.get('client_id');
  const redirectUri = params.get('redirect_uri');
  const state = params.get('state');
  const codeChallenge = params.get('code_challenge');
  const codeChallengeMethod = params.get('code_challenge_method');
  const requestedScope = params.get('scope');
  const requestedResource = params.get('resource');

  if (responseType !== 'code') {
    return error('unsupported_response_type', 'The only supported response type is "code"');
  }
  if (!clientId) {
    return error('invalid_request', 'The request names no client');
  }
  if (!redirectUri) {
    return error('invalid_request', 'The request names no redirect URI');
  }

  const client = await findClient(env, clientId);
  if (!client) {
    return error('invalid_client', 'The client is not registered');
  }

  // From here on the redirect URI is known to be the one of the client, so
  // errors are reported by redirect instead of in the body.
  if (!client.redirect_uris.includes(redirectUri)) {
    return error('invalid_request', 'The redirect URI is not registered for this client');
  }
  if (!codeChallenge) {
    return errorRedirect(redirectUri, state, 'invalid_request', 'The request names no code challenge');
  }
  if (codeChallengeMethod !== 'S256') {
    return errorRedirect(redirectUri, state, 'invalid_request', 'The code challenge method has to be S256');
  }

  const scope = requestedScope || client.scope || SCOPES_SUPPORTED.join(' ');
  const scopes = scope.split(/\s+/).filter(Boolean);
  const unknownScope = scopes.find((entry) => !SCOPES_SUPPORTED.includes(entry));
  if (unknownScope) {
    return errorRedirect(redirectUri, state, 'invalid_scope', `The scope "${unknownScope}" is not supported`);
  }

  const resource = requestedResource || defaultResource();
  if (!isSiteResource(resource)) {
    return errorRedirect(redirectUri, state, 'invalid_target', 'The requested resource does not belong to this site');
  }

  const code = randomToken(32);
  const now = Math.floor(Date.now() / 1000);

  await saveCode(env, {
    code,
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: scopes.join(' '),
    subject: identity.subject,
    email: identity.email,
    code_challenge: codeChallenge,
    code_challenge_method: codeChallengeMethod,
    resource,
    expires_at: now + CODE_TTL,
    created_at: now,
  });

  const target = new URL(redirectUri);
  target.searchParams.set('code', code);
  if (state) target.searchParams.set('state', state);

  return new Response(null, { status: 302, headers: { Location: target.toString(), 'Cache-Control': 'no-store' } });
}
