/**
 * Check the HTTP Message Signatures key directory of a site.
 *
 * Fetches the key directory and verifies it the way a site that receives a
 * signed agent request would:
 *
 *   - the response has the media type the directory draft asks for;
 *   - the body is a JSON Web Key Set with at least one key;
 *   - the response carries a signature of the key set that covers the
 *     authority and the body, and the signature is valid for the key that the
 *     directory publishes.
 *
 * Run with: node scripts/check-web-bot-auth.mjs [url]
 *
 * The url defaults to the production site. Pass a different url to check a
 * preview deployment.
 */

import { buildSignatureBase, verifyEd25519 } from '../functions/_lib/http-signatures.js';
import { DIRECTORY_MEDIA_TYPE, DIRECTORY_PATH } from '../functions/_lib/web-bot-auth.js';

const ORIGIN = (process.argv[2] || 'https://runany.dev').replace(/\/$/, '');
const DIRECTORY_URL = `${ORIGIN}${DIRECTORY_PATH}`;

const failures = [];

function check(condition, message) {
  if (!condition) failures.push(message);
}

const response = await fetch(DIRECTORY_URL, { headers: { accept: DIRECTORY_MEDIA_TYPE } });

if (!response.ok) {
  console.error(`${DIRECTORY_URL} answered ${response.status}`);
  process.exit(1);
}

const contentType = response.headers.get('content-type') || '';
check(
  contentType.startsWith(DIRECTORY_MEDIA_TYPE),
  `the media type is "${contentType}", expected "${DIRECTORY_MEDIA_TYPE}"`,
);

const body = await response.text();
const directory = JSON.parse(body);

check(Array.isArray(directory.keys), 'the directory has no key set');
check(directory.keys && directory.keys.length > 0, 'the directory publishes no key');
check(
  directory.keys.every((key) => !('d' in key)),
  'the directory publishes the private half of a key',
);

const input = response.headers.get('signature-input');
const signature = response.headers.get('signature');
const digest = response.headers.get('content-digest');

check(Boolean(input), 'the response carries no Signature-Input header');
check(Boolean(signature), 'the response carries no Signature header');

if (input && signature) {
  const innerList = input.slice(input.indexOf('(') + 1, input.indexOf(')'));
  const parameterText = input.slice(input.indexOf(')') + 1);

  const items = [...innerList.matchAll(/"([^"]+)"((?:;[^;\s]+)*)/g)].map((match) => ({
    name: match[1],
    parameters: [...match[2].matchAll(/;([a-z0-9-]+)(?:=("[^"]*"))?/g)].map((parameter) => ({
      name: parameter[1],
      value: parameter[2] === undefined ? null : parameter[2].slice(1, -1),
    })),
  }));

  const parameters = {};
  for (const match of parameterText.matchAll(/;([a-z0-9-]+)=("[^"]*"|\d+)/g)) {
    parameters[match[1]] = match[2].startsWith('"') ? match[2].slice(1, -1) : Number(match[2]);
  }

  check(
    parameters.tag === 'http-message-signatures-directory',
    `the signature is tagged "${parameters.tag}", expected "http-message-signatures-directory"`,
  );
  check(typeof parameters.keyid === 'string', 'the signature names no key');
  check(typeof parameters.created === 'number', 'the signature has no creation time');
  check(typeof parameters.expires === 'number', 'the signature has no expiry');
  check(
    parameters.expires > Math.floor(Date.now() / 1000),
    'the signature of the directory has already expired',
  );

  const components = items.map((item) => {
    const value = (() => {
      if (item.name === '@authority') return new URL(DIRECTORY_URL).host;
      if (item.name === 'content-digest') return response.headers.get('content-digest');
      throw new Error(`unexpected covered component ${item.name}`);
    })();
    return { name: item.name, parameters: item.parameters, value };
  });

  const signatureParams = {
    components: items.map((item) => ({ name: item.name, parameters: item.parameters })),
    parameters: Object.entries(parameters).map(([name, value]) => ({ name, value })),
  };

  const base = buildSignatureBase(components, signatureParams);
  const key = directory.keys.find((candidate) => candidate.kid === parameters.keyid);

  check(Boolean(key), `the directory publishes no key with the key id "${parameters.keyid}"`);
  check(Boolean(digest), 'the response carries no Content-Digest header');

  if (key && digest) {
    const publicKey = await crypto.subtle.importKey('jwk', key, 'Ed25519', true, ['verify']);
    const raw = signature.slice(signature.indexOf('=') + 2, -1);
    const valid = await verifyEd25519(publicKey, base, raw);

    check(valid, 'the signature of the directory does not verify against the published key');

    if (valid) {
      const expected = Buffer.from(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)),
      ).toString('base64');
      check(
        digest === `sha-256=:${expected}:`,
        'the Content-Digest header does not match the body that was served',
      );
    }
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`FAIL ${failure}`);
  process.exit(1);
}

console.log(`OK ${DIRECTORY_URL} publishes a signed key directory with ${directory.keys.length} key(s)`);
