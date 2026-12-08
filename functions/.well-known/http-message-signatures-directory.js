/**
 * The HTTP Message Signatures key directory of runany.dev.
 *
 * Serves /.well-known/http-message-signatures-directory, the key directory
 * that the Web Bot Auth drafts register. It is a JSON Web Key Set (RFC 7517)
 * that holds the public key of the Ed25519 key this site signs its agent
 * requests with, so a site that receives one of those requests can check the
 * signature without calling back.
 *
 * The response is signed with the same key, as the directory draft asks a
 * directory server to do. Without that signature anybody could copy the
 * directory and present the key as their own.
 *
 * The signature covers two components:
 *
 *   - "@authority" with the req flag, which ties the signature to the host
 *     and to the request that asked for the directory;
 *   - "content-digest", which ties the signature to the body that was served.
 *
 * The signature is valid for an hour while the edge caches the response for
 * five minutes, so a cached copy is never handed out with an expired
 * signature. A verifier is asked by the draft to cache the directory itself,
 * so this endpoint is not on a hot path.
 */

import {
  DIRECTORY_MEDIA_TYPE,
  directoryKeySet,
  signDirectoryResponse,
} from '../_lib/web-bot-auth.js';

/** How long the edge may cache the response. */
const CACHE_SECONDS = 300;

/** How long the signature of the response stays valid. */
const SIGNATURE_VALIDITY_SECONDS = 3600;

export async function onRequest({ request, env }) {
  const pem = env && env.WEB_BOT_AUTH_SIGNING_KEY;

  if (!pem) {
    // Without a key there is nothing to publish and nothing to sign with.
    // The body says so, because a bare 503 tells a verifier nothing.
    return new Response(
      `${JSON.stringify(
        {
          error: 'server_error',
          error_description:
            'The key directory is not configured: WEB_BOT_AUTH_SIGNING_KEY is not set on this deployment',
        },
        null,
        2,
      )}\n`,
      {
        status: 503,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      },
    );
  }

  const body = `${JSON.stringify(await directoryKeySet(pem), null, 2)}\n`;

  const signed = await signDirectoryResponse({
    pem,
    body,
    url: request.url,
    validitySeconds: SIGNATURE_VALIDITY_SECONDS,
  });

  const headers = new Headers(signed);
  headers.set('Content-Type', DIRECTORY_MEDIA_TYPE);
  headers.set('Cache-Control', `public, max-age=${CACHE_SECONDS}`);
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers });
  }

  return new Response(body, { status: 200, headers });
}
