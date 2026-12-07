/**
 * Signing keys of the runany.dev authorization server.
 *
 * The authorization server signs its access tokens, its ID tokens and its
 * identity assertions with one RSA key. The private key lives in the
 * OAUTH_SIGNING_KEY secret of the Pages project; the public key is
 * published at /.well-known/jwks.json so that a client can verify a token
 * without calling back.
 *
 * The key id in the header of a token is the RFC 7638 thumbprint of the
 * public key. It changes when the key changes, so a client can tell which
 * key signed a token.
 *
 * The key is imported twice: once extractable, to read the public part of
 * the key for the key set, and once not extractable, for signing. Only the
 * non-extractable copy is used to sign.
 *
 * Rotating the key means writing a new PEM into the secret:
 *
 *   openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 \
 *     -out ~/.runany/oauth-signing-key.pem
 *   node -e "const fs=require('fs');fs.writeFileSync('/tmp/secret.json',JSON.stringify({OAUTH_SIGNING_KEY:fs.readFileSync(process.argv[1],'utf8')}))" ~/.runany/oauth-signing-key.pem
 *   npx wrangler pages secret bulk /tmp/secret.json --project-name runany
 *   rm /tmp/secret.json
 *
 * The tokens that were signed with the old key stop being accepted at once,
 * because the key id of the old key is no longer published.
 */

const keyCache = new Map();

const ALGORITHM = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function pemToBytes(pem) {
  const base64 = pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  return base64ToBytes(base64);
}

function base64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The RFC 7638 thumbprint of a public key.
 *
 * @param {{kty: string, n: string, e: string}} jwk public key
 */
async function thumbprint(jwk) {
  const canonical = JSON.stringify({ e: jwk.e, kty: jwk.kty, n: jwk.n });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return base64Url(new Uint8Array(digest));
}

/**
 * The signing key of the authorization server.
 *
 * @param {{OAUTH_SIGNING_KEY?: string}} env bindings of the Pages project
 * @returns {Promise<{key: CryptoKey, jwk: object, kid: string}>}
 */
export async function signingKey(env) {
  const pem = env && env.OAUTH_SIGNING_KEY;
  if (!pem) {
    throw new Error('OAUTH_SIGNING_KEY is not set: the authorization server has no signing key');
  }

  const cached = keyCache.get(pem);
  if (cached) return cached;

  const der = pemToBytes(pem);

  // The extractable copy is only used to read the public part of the key.
  const readable = await crypto.subtle.importKey('pkcs8', der, ALGORITHM, true, ['sign']);
  const exported = await crypto.subtle.exportKey('jwk', readable);

  const publicJwk = { kty: exported.kty, n: exported.n, e: exported.e };
  const kid = await thumbprint(publicJwk);

  // The copy that signs is not extractable.
  const key = await crypto.subtle.importKey('pkcs8', der, ALGORITHM, false, ['sign']);

  const entry = { key, jwk: { ...publicJwk, alg: 'RS256', use: 'sig', kid }, kid };
  keyCache.set(pem, entry);
  return entry;
}

/**
 * The public key set of the authorization server.
 *
 * @param {{OAUTH_SIGNING_KEY?: string}} env bindings of the Pages project
 */
export async function keySet(env) {
  const { jwk } = await signingKey(env);
  return { keys: [jwk] };
}

/**
 * Sign a JSON Web Signature.
 *
 * @param {{OAUTH_SIGNING_KEY?: string}} env bindings of the Pages project
 * @param {object} payload claims of the token
 * @param {{typ?: string}} [options] header options
 * @returns {Promise<string>} compact serialization of the signature
 */
export async function signJwt(env, payload, options = {}) {
  const { key, kid } = await signingKey(env);
  const encoder = new TextEncoder();

  const header = base64Url(encoder.encode(JSON.stringify({ alg: 'RS256', kid, typ: options.typ || 'JWT' })));
  const body = base64Url(encoder.encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign(ALGORITHM.name, key, encoder.encode(`${header}.${body}`));

  return `${header}.${body}.${base64Url(new Uint8Array(signature))}`;
}

/**
 * Verify a token that this authorization server signed.
 *
 * @param {{OAUTH_SIGNING_KEY?: string}} env bindings of the Pages project
 * @param {string} token compact serialization of the signature
 * @returns {Promise<{ok: true, payload: object} | {ok: false, error: string, description: string}>}
 */
export async function verifyJwt(env, token) {
  if (typeof token !== 'string' || token.length === 0) {
    return { ok: false, error: 'invalid_token', description: 'No token was presented' };
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, error: 'invalid_token', description: 'The token is not a JSON Web Signature' };
  }

  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const decoder = new TextDecoder();

  let header;
  let payload;
  try {
    header = JSON.parse(decoder.decode(base64ToBytes(encodedHeader.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(encodedHeader.length / 4) * 4, '='))));
    payload = JSON.parse(decoder.decode(base64ToBytes(encodedPayload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(encodedPayload.length / 4) * 4, '='))));
  } catch {
    return { ok: false, error: 'invalid_token', description: 'The token header or payload is not valid JSON' };
  }

  if (header.alg !== 'RS256') {
    return { ok: false, error: 'invalid_token', description: `The token algorithm "${header.alg}" is not supported` };
  }

  let key;
  try {
    const { jwk, kid } = await signingKey(env);
    if (header.kid !== kid) {
      return { ok: false, error: 'invalid_token', description: 'The token was signed with an unknown key' };
    }
    key = await crypto.subtle.importKey('jwk', jwk, ALGORITHM, true, ['verify']);
  } catch (err) {
    return { ok: false, error: 'invalid_token', description: `The signing key could not be loaded (${err.message})` };
  }

  const encoder = new TextEncoder();
  let signatureValid;
  try {
    signatureValid = await crypto.subtle.verify(
      ALGORITHM.name,
      key,
      base64ToBytes(encodedSignature.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(encodedSignature.length / 4) * 4, '=')),
      encoder.encode(`${encodedHeader}.${encodedPayload}`),
    );
  } catch {
    signatureValid = false;
  }

  if (!signatureValid) {
    return { ok: false, error: 'invalid_token', description: 'The signature of the token is not valid' };
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === 'number' && now > payload.exp) {
    return { ok: false, error: 'invalid_token', description: 'The token has expired' };
  }
  if (typeof payload.nbf === 'number' && now < payload.nbf) {
    return { ok: false, error: 'invalid_token', description: 'The token is not valid yet' };
  }

  return { ok: true, payload };
}

export { base64Url };
