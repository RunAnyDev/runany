/**
 * Public key set of the runany.dev authorization server.
 *
 * Serves /.well-known/jwks.json, the key set that a client uses to verify
 * the signature of an access token, an ID token or an identity assertion
 * (RFC 7517).
 *
 * The keys are derived from the signing key of the authorization server, so
 * the key set always describes the key that is actually signing.
 */

import { keySet } from '../_lib/oauth-keys.js';

export async function onRequest({ request, env }) {
  if (request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }

  const keys = await keySet(env);

  return new Response(`${JSON.stringify(keys, null, 2)}\n`, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
