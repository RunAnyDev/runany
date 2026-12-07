/**
 * User information (OpenID Connect Core Section 5.3).
 *
 * Serves GET /api/agent/oauth/userinfo. A client sends the access token it
 * got from the token endpoint and learns the identity behind it.
 */

import { verifyAccessToken } from '../../../_lib/oauth-tokens.js';
import { bearerValue } from '../../../_lib/http.js';

export async function onRequest({ request, env }) {
  const token = bearerValue(request);
  if (!token) {
    return new Response(`${JSON.stringify({ error: 'invalid_token' }, null, 2)}\n`, {
      status: 401,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'WWW-Authenticate': 'Bearer realm="runany.dev", error="invalid_token"',
      },
    });
  }

  const result = await verifyAccessToken(env, token);
  if (!result.ok) {
    return new Response(`${JSON.stringify({ error: result.error, error_description: result.description }, null, 2)}\n`, {
      status: 401,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'WWW-Authenticate': `Bearer realm="runany.dev", error="${result.error}", error_description="${result.description}"`,
      },
    });
  }

  const { payload } = result;
  const claims = { sub: payload.sub };

  if (payload.email) claims.email = payload.email;
  claims.email_verified = true;

  return new Response(`${JSON.stringify(claims, null, 2)}\n`, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
