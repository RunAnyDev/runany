/**
 * Cloudflare Access token validation for the runany.dev resource server.
 *
 * Cloudflare Access is the authorization server for this site: it issues the
 * application tokens that gate the protected paths, and it validates them at
 * the edge before a request reaches the origin. This module re-checks those
 * tokens inside the origin as well, so a request that reaches a Pages Function
 * without a valid Access token is rejected with the RFC 9728 challenge rather
 * than served as anonymous traffic.
 *
 * The token itself is a standard RS256 JWT (see the Cloudflare "Application
 * token" documentation):
 *
 *   header  { "alg": "RS256", "kid": "<key id>", "typ": "JWT" }
 *   payload { "aud": ["<application audience tag>"], "email": "...",
 *             "exp": 1659474457, "iat": ..., "nbf": ...,
 *             "iss": "https://<team>.cloudflareaccess.com", "type": "app",
 *             "sub": "<user id>" }
 *
 * The signature is verified against the team's JSON Web Key Set, the issuer
 * must be the team domain, and the audience must be the Access application
 * that protects this resource.
 *
 * Everything in this file is public metadata: the team domain, the JWKS URI
 * and the application audience tag are printed in tokens and shown in the
 * Cloudflare dashboard. No secret lives here.
 */

/** The Access team domain that issues and validates tokens for runany.dev. */
export const TEAM_DOMAIN = 'runany.cloudflareaccess.com';

/** Issuer identifier of the authorization server (the `iss` claim). */
export const ISSUER = `https://${TEAM_DOMAIN}`;

/** JSON Web Key Set of the authorization server. */
export const JWKS_URI = `${ISSUER}/cdn-cgi/access/certs`;

/** The resource this server hosts. */
export const RESOURCE = 'https://runany.dev';

/** RFC 9728 metadata location, also used in the WWW-Authenticate challenge. */
export const METADATA_URL = `${RESOURCE}/.well-known/oauth-protected-resource`;

/**
 * Audience tag (AUD) of the "runany API" Access application that protects
 * the agent paths. A token is only accepted when its `aud` claim carries this
 * value, so a token minted for another application on the same team cannot be
 * replayed against this one.
 */
export const APP_AUDIENCE =
  '9a36cea5e78708a09f5b30d31d0baf24a44df183eeb3728eb310bf19086d8ae3';

/** Scopes the Access team supports for this resource. */
export const SCOPES_SUPPORTED = ['openid', 'email', 'profile', 'offline_access'];

/** How long a fetched key set is reused before it is fetched again. */
const JWKS_TTL_MS = 60 * 60 * 1000;

const jwksCache = new Map();

/**
 * Read the bearer token from a request.
 *
 * Two headers are accepted:
 *   - `Authorization: Bearer <token>` — what an OAuth client sends.
 *   - `Cf-Access-Jwt-Assertion` — the token Cloudflare Access attaches to the
 *     request after it has validated the caller at the edge.
 */
export function bearerToken(request) {
  const authorization = request.headers.get('authorization');
  if (authorization) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (match) return match[1].trim();
  }

  const assertion = request.headers.get('cf-access-jwt-assertion');
  if (assertion) return assertion.trim();

  return null;
}

function base64UrlToBytes(input) {
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function getSigningKeys(jwksUri) {
  const cached = jwksCache.get(jwksUri);
  if (cached && Date.now() - cached.fetchedAt < JWKS_TTL_MS) {
    return cached.keys;
  }

  const response = await fetch(jwksUri, { headers: { accept: 'application/json' } });
  if (!response.ok) {
    throw new Error(`key set request failed with status ${response.status}`);
  }

  const payload = await response.json();
  jwksCache.set(jwksUri, { fetchedAt: Date.now(), keys: payload.keys || [] });
  return jwksCache.get(jwksUri).keys;
}

/**
 * Validate an Access application token.
 *
 * @param {string} token compact JWS serialization of the token
 * @param {{jwksUri?: string}} [options] key set location. Defaults to the
 *   key set of the authorization server; the override exists so the
 *   validation path can be tested without the network.
 * @returns {Promise<{ok: true, payload: object} | {ok: false, error: string, description: string}>}
 */
export async function verifyAccessToken(token, options = {}) {
  const jwksUri = options.jwksUri || JWKS_URI;

  if (!token || typeof token !== 'string') {
    return { ok: false, error: 'invalid_token', description: 'No access token was presented' };
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, error: 'invalid_token', description: 'Access token is not a JWT' };
  }

  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const decoder = new TextDecoder();

  let header;
  let payload;
  try {
    header = JSON.parse(decoder.decode(base64UrlToBytes(encodedHeader)));
    payload = JSON.parse(decoder.decode(base64UrlToBytes(encodedPayload)));
  } catch {
    return { ok: false, error: 'invalid_token', description: 'Access token header or payload is not valid JSON' };
  }

  if (header.alg !== 'RS256') {
    return {
      ok: false,
      error: 'invalid_token',
      description: `Access token algorithm "${header.alg}" is not supported`,
    };
  }

  let keys;
  try {
    keys = await getSigningKeys(jwksUri);
  } catch {
    return {
      ok: false,
      error: 'invalid_token',
      description: 'Signing keys of the authorization server could not be loaded',
    };
  }

  const jwk = keys.find((key) => key.kid === header.kid);
  if (!jwk) {
    // The key set may have been rotated since it was cached.
    jwksCache.delete(jwksUri);
    return { ok: false, error: 'invalid_token', description: 'Signing key of the access token is unknown' };
  }

  let signatureValid = false;
  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256' },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );

    signatureValid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      base64UrlToBytes(encodedSignature),
      new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
    );
  } catch {
    // A malformed key or signature is a failed verification.
  }

  if (!signatureValid) {
    return { ok: false, error: 'invalid_token', description: 'Signature of the access token is not valid' };
  }

  const now = Math.floor(Date.now() / 1000);

  if (typeof payload.exp === 'number' && now > payload.exp) {
    return { ok: false, error: 'invalid_token', description: 'Access token has expired' };
  }

  if (typeof payload.nbf === 'number' && now < payload.nbf) {
    return { ok: false, error: 'invalid_token', description: 'Access token is not valid yet' };
  }

  if (payload.iss !== ISSUER) {
    return {
      ok: false,
      error: 'invalid_token',
      description: `Access token was issued by "${payload.iss}" instead of ${ISSUER}`,
    };
  }

  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(APP_AUDIENCE)) {
    return {
      ok: false,
      error: 'invalid_token',
      description: 'Access token was not issued for this resource',
    };
  }

  return { ok: true, payload };
}

/**
 * Build the RFC 9728 challenge for a failed request.
 *
 * RFC 9728 Section 3.1 asks a resource server to point the client at its
 * metadata document from the `WWW-Authenticate` header, so a client that
 * meets a 401 first can discover the authorization server on its own.
 */
export function unauthorized(error = 'invalid_token', description = 'Access token is missing or invalid') {
  const safeError = String(error).replace(/[^a-zA-Z0-9_.-]/g, '');
  const safeDescription = String(description).replace(/["\\]/g, '').replace(/[\r\n]/g, ' ');

  return new Response(
    `${JSON.stringify(
      {
        error: safeError,
        error_description: safeDescription,
        resource_metadata: METADATA_URL,
      },
      null,
      2,
    )}\n`,
    {
      status: 401,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'WWW-Authenticate': `Bearer realm="runany.dev", error="${safeError}", error_description="${safeDescription}", resource_metadata="${METADATA_URL}"`,
      },
    },
  );
}
