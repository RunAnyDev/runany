/**
 * Web Bot Auth for runany.dev.
 *
 * Web Bot Auth lets a site prove that a request it sends came from its own
 * agent, instead of from somebody who copied its user agent. It is built on
 * HTTP Message Signatures (RFC 9421) and described by the IETF Web Bot Auth
 * working group:
 *
 *   - draft-meunier-webbotauth-httpsig-directory: the key directory that is
 *     published at /.well-known/http-message-signatures-directory;
 *   - draft-meunier-webbotauth-httpsig-protocol: the profile that a signed
 *     request follows.
 *
 * The private key of this site is an Ed25519 key that lives in the
 * WEB_BOT_AUTH_SIGNING_KEY secret of the Pages project. The public half is
 * published in the key directory, so a receiving site can verify a signature
 * without calling back.
 *
 * The key is deliberately not the key of the authorization server. The
 * architecture draft says in its security considerations that an
 * implementation should not reuse a signing key for different purposes, and a
 * token signing key is exactly the key that must not end up in the hands of
 * something that only needs to fetch a page.
 *
 * Rotating the key means writing a new PEM into the secret:
 *
 *   openssl genpkey -algorithm ed25519 -out ~/.runany/web-bot-auth-signing-key.pem
 *   node -e "const fs=require('fs');fs.writeFileSync('/tmp/secret.json',JSON.stringify({WEB_BOT_AUTH_SIGNING_KEY:fs.readFileSync(process.argv[1],'utf8')}))" ~/.runany/web-bot-auth-signing-key.pem
 *   npx wrangler pages secret bulk /tmp/secret.json --project-name runany
 *   rm /tmp/secret.json
 *
 * A verifier that fetched the directory before the rotation keeps the old key
 * in its cache until the cache expires, so the old key should stay in the
 * directory for a while after the new one starts signing.
 */

import {
  base64UrlEncode,
  buildSignatureBase,
  contentDigest,
  encoder,
  serializeInnerList,
  serializeParameters,
  serializeString,
  signEd25519,
} from './http-signatures.js';

/** The media type the key directory must be served with. */
export const DIRECTORY_MEDIA_TYPE = 'application/http-message-signatures-directory+json';

/** The well-known path the key directory is served at. */
export const DIRECTORY_PATH = '/.well-known/http-message-signatures-directory';

/** The tag of a signature that covers a key directory. */
export const DIRECTORY_TAG = 'http-message-signatures-directory';

/** The tag of a signature that covers an agent request. */
export const AGENT_TAG = 'web-bot-auth';

/**
 * The origin of this site, used as the value of the Signature-Agent header.
 */
export const AGENT_ORIGIN = 'https://runany.dev';

/**
 * The URL of the key directory of this site.
 *
 * The member value of the Signature-Agent header points here rather than at
 * the bare origin. The newest draft resolves the well-known path at the
 * origin of the member value, and the earlier drafts take the member value as
 * the location of the directory itself; both end up at this URL, so the
 * request is understood by a verifier of either generation.
 */
export const DIRECTORY_URL = `${AGENT_ORIGIN}${DIRECTORY_PATH}`;

/**
 * The algorithm of the signing key, as registered for HTTP Message Signatures.
 */
export const ALGORITHM = 'ed25519';

/**
 * How long a signature stays valid.
 *
 * The architecture draft recommends an expiry of at most 24 hours and the
 * Cloudflare documentation recommends a short window, because a short window
 * limits how long a captured request can be replayed.
 */
export const DEFAULT_VALIDITY_SECONDS = 300;

const ED25519 = 'Ed25519';

const keyCache = new Map();

function pemToBytes(pem) {
  const base64 = pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * The RFC 8038 thumbprint of an Ed25519 public key.
 *
 * The canonical form of an Ed25519 key is the JSON object with the keys
 * "crv", "kty" and "x" in that order.
 *
 * @param {{kty: string, crv: string, x: string}} jwk
 * @returns {Promise<string>} base64url encoded thumbprint
 */
export async function thumbprint(jwk) {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x });
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(canonical));
  return base64UrlEncode(new Uint8Array(digest));
}

/**
 * Load the signing key.
 *
 * The key is imported twice: once extractable, so the public half can be read
 * for the key directory, and once not extractable, so the copy that signs
 * cannot be exported.
 *
 * @param {string} pem private key in PKCS8 PEM form
 * @returns {Promise<{key: CryptoKey, jwk: object, kid: string}>}
 */
export async function loadSigningKey(pem) {
  if (!pem) {
    throw new Error('WEB_BOT_AUTH_SIGNING_KEY is not set: there is no key to sign with');
  }

  const cached = keyCache.get(pem);
  if (cached) return cached;

  const der = pemToBytes(pem);

  const readable = await crypto.subtle.importKey('pkcs8', der, ED25519, true, ['sign']);
  const exported = await crypto.subtle.exportKey('jwk', readable);

  const publicJwk = { kty: exported.kty, crv: exported.crv, x: exported.x };
  const kid = await thumbprint(publicJwk);

  const key = await crypto.subtle.importKey('pkcs8', der, ED25519, false, ['sign']);

  const entry = { key, jwk: publicJwk, kid };
  keyCache.set(pem, entry);
  return entry;
}

/**
 * The public key set that the key directory serves.
 *
 * The directory lists the keys that are in use. The algorithm is not repeated
 * in the key set, because the value of the `alg` parameter differs between
 * the JOSE registry and the HTTP Message Signatures registry; the signature
 * itself names the algorithm in its `alg` parameter.
 *
 * @param {string} pem private key in PKCS8 PEM form
 * @returns {Promise<{keys: object[]}>}
 */
export async function directoryKeySet(pem) {
  const { jwk, kid } = await loadSigningKey(pem);
  return { keys: [{ ...jwk, kid, use: 'sig' }] };
}

/**
 * Build the value of the Signature-Agent header.
 *
 * The header is a Structured Fields dictionary whose member value is the URL
 * of the key directory of this site.
 *
 * The member carries no `type` parameter. The newest draft defines a `type`
 * parameter and defaults it to `directory` when it is absent, which is what
 * this member means, so the parameter carries no information. The verifier
 * that Cloudflare runs at its edge rejects a member that has parameters it
 * does not know, so leaving it out keeps the request verifiable there as
 * well as by a client of the draft.
 *
 * @param {string} label label of the signature the member belongs to
 * @param {string} [directory] URL of the key directory
 * @returns {string}
 */
export function signatureAgentHeader(label, directory = DIRECTORY_URL) {
  return `${label}="${directory}"`;
}

/**
 * The covered value of the Signature-Agent component.
 *
 * The component selects one member of the dictionary with the key parameter.
 * RFC 9421 Section 2.1.2 canonicalizes such a member by serializing its
 * value and its parameters, without the dictionary key itself.
 *
 * @param {string} [directory] URL of the key directory
 * @returns {string}
 */
function signatureAgentValue(directory = DIRECTORY_URL) {
  return serializeString(directory);
}

/**
 * The signature parameters of an agent request, in the order the drafts use.
 *
 * @param {object} options
 * @returns {Array<{name: string, value?: unknown}>}
 */
function agentParameters({ kid, created, expires, nonce }) {
  return [
    { name: 'created', value: created },
    { name: 'keyid', value: kid },
    { name: 'alg', value: ALGORITHM },
    { name: 'expires', value: expires },
    { name: 'nonce', value: nonce },
    { name: 'tag', value: AGENT_TAG },
  ];
}

/**
 * Sign an outgoing agent request.
 *
 * The result carries the three headers of the Web Bot Auth profile:
 * `Signature-Agent` points a verifier at the key directory, `Signature-Input`
 * lists the covered components and the parameters of the signature, and
 * `Signature` holds the signature itself.
 *
 * The covered components are `@authority`, which binds the signature to the
 * host that is being called, and the whole `signature-agent` header, which
 * binds the signature to the key directory the verifier will use.
 *
 * @param {object} options
 * @param {string} options.pem private key in PKCS8 PEM form
 * @param {Request | {url: string, method?: string, headers?: Headers}} options.request
 * @param {string} [options.label] label of the signature
 * @param {string} [options.origin] origin of the key directory
 * @param {number} [options.validitySeconds] how long the signature stays valid
 * @param {number} [options.created] creation time in seconds since the epoch
 * @returns {Promise<Headers>}
 */
export async function signAgentRequest(options) {
  const {
    pem,
    request,
    label = 'sig1',
    directory = DIRECTORY_URL,
    validitySeconds = DEFAULT_VALIDITY_SECONDS,
    created = Math.floor(Date.now() / 1000),
  } = options;

  const { key, kid } = await loadSigningKey(pem);

  const url = new URL(request.url);
  const expires = created + validitySeconds;
  const nonce = base64UrlEncode(crypto.getRandomValues(new Uint8Array(64)));

  const agentHeader = signatureAgentHeader(label, directory);

  // The signature-agent component selects the member of the dictionary that
  // belongs to this signature, so a verifier knows which origin the key
  // directory is fetched from.
  const agentKeyParameter = [{ name: 'key', value: label }];

  const components = [
    { name: '@authority', value: url.host },
    { name: 'signature-agent', parameters: agentKeyParameter, value: signatureAgentValue(directory) },
  ];

  const signatureParams = {
    components: components.map((component) => ({ name: component.name, parameters: component.parameters })),
    parameters: agentParameters({ kid, created, expires, nonce }),
  };

  const base = buildSignatureBase(components, signatureParams);
  const signature = await signEd25519(key, base);

  const headers = new Headers(request.headers);
  headers.set('Signature-Agent', agentHeader);
  headers.set('Signature-Input', `${label}=${buildSignatureParamsHeader(signatureParams)}`);
  headers.set('Signature', `${label}=:${signature}:`);

  return headers;
}

/**
 * The value of the Signature-Input header: the inner list of the covered
 * components followed by the parameters.
 *
 * @param {{components: Array<object>, parameters?: Array<object>}} signatureParams
 * @returns {string}
 */
function buildSignatureParamsHeader(signatureParams) {
  return `${serializeInnerList(signatureParams.components)}${serializeParameters(signatureParams.parameters)}`;
}

/**
 * Sign the response that serves the key directory.
 *
 * The directory draft asks a directory server to sign its own answer, so
 * that nobody can mirror the directory and register it somewhere else. The
 * signature covers `@authority` with the `req` flag, which ties it to the
 * request that asked for the directory, and `content-digest`, which ties it to
 * the body that was served.
 *
 * @param {object} options
 * @param {string} options.pem private key in PKCS8 PEM form
 * @param {string} options.body the exact bytes of the directory
 * @param {string} options.url the URL the directory was requested from
 * @param {string} [options.label] label of the signature
 * @param {number} [options.validitySeconds] how long the signature stays valid
 * @param {number} [options.created] creation time in seconds since the epoch
 * @returns {Promise<Headers>}
 */
export async function signDirectoryResponse(options) {
  const {
    pem,
    body,
    url,
    label = 'sig1',
    validitySeconds = DEFAULT_VALIDITY_SECONDS,
    created = Math.floor(Date.now() / 1000),
  } = options;

  const { key, kid } = await loadSigningKey(pem);

  const target = new URL(url);
  const expires = created + validitySeconds;
  const nonce = base64UrlEncode(crypto.getRandomValues(new Uint8Array(64)));

  const digest = await contentDigest(encoder.encode(body));

  const components = [
    { name: '@authority', parameters: [{ name: 'req' }], value: target.host },
    { name: 'content-digest', value: digest },
  ];

  const signatureParams = {
    components: components.map((component) => ({ name: component.name, parameters: component.parameters })),
    parameters: [
      { name: 'created', value: created },
      { name: 'keyid', value: kid },
      { name: 'alg', value: ALGORITHM },
      { name: 'expires', value: expires },
      { name: 'nonce', value: nonce },
      { name: 'tag', value: DIRECTORY_TAG },
    ],
  };

  const base = buildSignatureBase(components, signatureParams);
  const signature = await signEd25519(key, base);

  const headers = new Headers();
  headers.set('Content-Digest', digest);
  headers.set('Signature-Input', `${label}=${buildSignatureParamsHeader(signatureParams)}`);
  headers.set('Signature', `${label}=:${signature}:`);

  return headers;
}
