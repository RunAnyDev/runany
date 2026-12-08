/**
 * HTTP Message Signatures (RFC 9421).
 *
 * This module builds and signs the signature base of an HTTP message. It is
 * deliberately dependency-free and uses only WebCrypto, so the same file runs
 * in a Cloudflare Pages Function (workerd) and in Node.
 *
 * The pieces that matter for Web Bot Auth:
 *
 *   - a signature base is a series of lines, one per covered component, each
 *     terminated by a newline, followed by the signature parameters line
 *     (RFC 9421, Section 2.5);
 *   - a component identifier is a Structured Fields string followed by its
 *     parameters, for example `"@authority";req`;
 *   - the signature parameters are an inner list of component identifiers
 *     followed by parameters, for example
 *     `("@authority" "signature-agent");created=1700000000;tag="web-bot-auth"`.
 *
 * The serialized values of the parameters follow the Structured Fields rules
 * of RFC 8941: a string is quoted, an integer is bare, a boolean is `?1` or
 * `?0`, and a byte sequence is wrapped in colons.
 */

const encoder = new TextEncoder();

/**
 * Base64url encoding without padding (RFC 4648, Section 5).
 *
 * @param {Uint8Array | ArrayBuffer} bytes
 * @returns {string}
 */
export function base64UrlEncode(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Base64url decoding.
 *
 * @param {string} value
 * @returns {Uint8Array}
 */
export function base64UrlDecode(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Base64 encoding with padding, used by Structured Fields byte sequences.
 *
 * @param {Uint8Array | ArrayBuffer} bytes
 * @returns {string}
 */
export function base64Encode(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Serialize a Structured Fields string item.
 *
 * @param {string} value
 * @returns {string}
 */
export function serializeString(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Serialize a Structured Fields item.
 *
 * Accepts a string, a number, a boolean, or an explicit descriptor:
 *   { type: 'token', value: 'abc' }
 *   { type: 'bytes', value: Uint8Array }
 *
 * @param {unknown} item
 * @returns {string}
 */
export function serializeItem(item) {
  if (item === true) return '?1';
  if (item === false) return '?0';
  if (typeof item === 'number') {
    if (!Number.isInteger(item)) throw new Error(`only integers are supported, got ${item}`);
    return String(item);
  }
  if (typeof item === 'string') return serializeString(item);
  if (item && typeof item === 'object' && 'type' in item) {
    if (item.type === 'token') return String(item.value);
    if (item.type === 'bytes') return `:${base64Encode(item.value)}:`;
    throw new Error(`unsupported item type "${item.type}"`);
  }
  throw new Error(`cannot serialize ${typeof item} as a Structured Fields item`);
}

/**
 * Serialize Structured Fields parameters.
 *
 * A parameter whose value is null or undefined is a boolean flag and is
 * serialized without a value, for example `;req`.
 *
 * @param {Array<{name: string, value?: unknown}>} parameters
 * @returns {string}
 */
export function serializeParameters(parameters = []) {
  let out = '';
  for (const parameter of parameters) {
    if (parameter.value === null || parameter.value === undefined) {
      out += `;${parameter.name}`;
      continue;
    }
    out += `;${parameter.name}=${serializeItem(parameter.value)}`;
  }
  return out;
}

/**
 * Serialize a component identifier, for example `"signature-agent";key="sig1"`.
 *
 * @param {string} name
 * @param {Array<{name: string, value?: unknown}>} [parameters]
 * @returns {string}
 */
export function serializeComponentIdentifier(name, parameters = []) {
  return `${serializeString(name)}${serializeParameters(parameters)}`;
}

/**
 * Serialize an inner list of component identifiers.
 *
 * @param {Array<{name: string, parameters?: Array<{name: string, value?: unknown}>}>} items
 * @returns {string}
 */
export function serializeInnerList(items) {
  const parts = items.map((item) => serializeComponentIdentifier(item.name, item.parameters));
  return `(${parts.join(' ')})`;
}

/**
 * Build the signature base of an HTTP message (RFC 9421, Section 2.5).
 *
 * Every covered component contributes one line of the form
 * `"<component-identifier>": <value>`, and the last line holds the signature
 * parameters. The base is ASCII only.
 *
 * @param {Array<{name: string, parameters?: Array<object>, value: string}>} components covered components, in order
 * @param {{components: Array<{name: string, parameters?: Array<object>}>, parameters?: Array<object>}} signatureParams
 * @returns {string}
 */
export function buildSignatureBase(components, signatureParams) {
  const lines = [];

  for (const component of components) {
    lines.push(`${serializeComponentIdentifier(component.name, component.parameters)}: ${component.value}`);
  }

  lines.push(
    `"@signature-params": ${serializeInnerList(signatureParams.components)}${serializeParameters(signatureParams.parameters)}`,
  );

  const base = lines.join('\n');

  // The signature base must be ASCII (RFC 9421, Section 2.5, step 4).
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7F]/.test(base)) {
    throw new Error('the signature base contains a non-ASCII character');
  }

  return base;
}

/**
 * Sign a signature base with an Ed25519 key.
 *
 * @param {CryptoKey} key non-extractable private key
 * @param {string} base signature base
 * @returns {Promise<string>} base64 encoded signature
 */
export async function signEd25519(key, base) {
  const signature = await crypto.subtle.sign('Ed25519', key, encoder.encode(base));
  return base64Encode(signature);
}

/**
 * Verify an Ed25519 signature over a signature base.
 *
 * @param {CryptoKey} key public key
 * @param {string} base signature base
 * @param {string} signature base64 encoded signature
 * @returns {Promise<boolean>}
 */
export async function verifyEd25519(key, base, signature) {
  const bytes = Uint8Array.from(atob(signature), (character) => character.charCodeAt(0));
  return crypto.subtle.verify('Ed25519', key, bytes, encoder.encode(base));
}

/**
 * The RFC 9530 digest of a body, for example `sha-256=:AbC...=:`.
 *
 * @param {Uint8Array | ArrayBuffer} body
 * @returns {Promise<string>}
 */
export async function contentDigest(body) {
  const digest = await crypto.subtle.digest('SHA-256', body instanceof Uint8Array ? body : new Uint8Array(body));
  return `sha-256=:${base64Encode(new Uint8Array(digest))}:`;
}

export { encoder };
