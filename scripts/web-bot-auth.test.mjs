/**
 * Tests for Web Bot Auth.
 *
 * The signature base of an HTTP message is easy to get subtly wrong, so the
 * implementation is checked against the test vectors that Cloudflare
 * publishes for the Web Bot Auth drafts. The vectors are the ones the
 * working group and the reference implementation agree on, which makes them
 * the only honest way to claim that a signature is interoperable.
 *
 * Run with: node --test scripts/web-bot-auth.test.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import {
  buildSignatureBase,
  serializeInnerList,
  serializeParameters,
  verifyEd25519,
} from '../functions/_lib/http-signatures.js';
import {
  AGENT_TAG,
  DIRECTORY_TAG,
  directoryKeySet,
  loadSigningKey,
  signAgentRequest,
  signDirectoryResponse,
  signatureAgentHeader,
  thumbprint,
} from '../functions/_lib/web-bot-auth.js';

const { subtle } = globalThis.crypto;

const here = dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(readFileSync(join(here, 'fixtures', 'web-bot-auth-vectors.json'), 'utf8'));

/** Import a private key from a JWK of a test vector. */
async function importVectorKey(jwk) {
  return subtle.importKey('jwk', jwk, 'Ed25519', false, ['sign']);
}

/** The Ed25519 vectors of the Web Bot Auth test vectors. */
const ed25519Vectors = vectors.filter((vector) => vector.key.kty === 'OKP');

describe('Web Bot Auth test vectors', () => {
  it('has the Ed25519 vectors of the published test data', () => {
    assert.equal(ed25519Vectors.length, 2);
  });

  it('reproduces the vector without a Signature-Agent header', async () => {
    const vector = ed25519Vectors.find((candidate) => !candidate.signature_agent);
    const key = await importVectorKey(vector.key);

    const created = Math.floor(vector.created_ms / 1000);
    const expires = Math.floor(vector.expires_ms / 1000);

    const components = [{ name: '@authority', value: new URL(vector.target_url).host }];
    const signatureParams = {
      components: [{ name: '@authority' }],
      parameters: [
        { name: 'created', value: created },
        { name: 'keyid', value: vector.signature_input.match(/keyid="([^"]+)"/)[1] },
        { name: 'alg', value: 'ed25519' },
        { name: 'expires', value: expires },
        { name: 'nonce', value: vector.nonce },
        { name: 'tag', value: AGENT_TAG },
      ],
    };

    const base = buildSignatureBase(components, signatureParams);

    const expectedInput = vector.signature_input.slice(vector.signature_input.indexOf('=') + 1);
    assert.equal(
      `${serializeInnerList(signatureParams.components)}${serializeParameters(signatureParams.parameters)}`,
      expectedInput,
    );

    const signature = await subtle.sign('Ed25519', key, new TextEncoder().encode(base));
    const expected = vector.signature.slice(vector.signature.indexOf('=') + 1).replace(/^:|:$/g, '');

    assert.equal(Buffer.from(signature).toString('base64'), expected);
  });

  it('reproduces the vector with a Signature-Agent header', async () => {
    const vector = ed25519Vectors.find((candidate) => candidate.signature_agent);
    const key = await importVectorKey(vector.key);

    const created = Math.floor(vector.created_ms / 1000);
    const expires = Math.floor(vector.expires_ms / 1000);

    // The header value of the vector is a dictionary member, and the covered
    // component selects that member with the key parameter.
    const member = vector.signature_agent.match(/^([a-z0-9]+)="([^"]+)"$/);
    assert.ok(member, 'the vector carries a dictionary member');

    const components = [
      { name: '@authority', value: new URL(vector.target_url).host },
      {
        name: 'signature-agent',
        parameters: [{ name: 'key', value: vector.signature_agent_key }],
        value: `"${member[2]}"`,
      },
    ];

    const signatureParams = {
      components: [
        { name: '@authority' },
        { name: 'signature-agent', parameters: [{ name: 'key', value: vector.signature_agent_key }] },
      ],
      parameters: [
        { name: 'created', value: created },
        { name: 'keyid', value: vector.signature_input.match(/keyid="([^"]+)"/)[1] },
        { name: 'alg', value: 'ed25519' },
        { name: 'expires', value: expires },
        { name: 'nonce', value: vector.nonce },
        { name: 'tag', value: AGENT_TAG },
      ],
    };

    const base = buildSignatureBase(components, signatureParams);

    const expectedInput = vector.signature_input.slice(vector.signature_input.indexOf('=') + 1);
    assert.equal(
      `${serializeInnerList(signatureParams.components)}${serializeParameters(signatureParams.parameters)}`,
      expectedInput,
    );

    const signature = await subtle.sign('Ed25519', key, new TextEncoder().encode(base));
    const expected = vector.signature.slice(vector.signature.indexOf('=') + 1).replace(/^:|:$/g, '');

    assert.equal(Buffer.from(signature).toString('base64'), expected);
  });
});

describe('Web Bot Auth directory', () => {
  it('publishes the public key of the signing key', async () => {
    const keyPair = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    const pem = await exportPkcs8(keyPair.privateKey);

    const set = await directoryKeySet(pem);

    assert.equal(set.keys.length, 1);
    const [key] = set.keys;
    assert.equal(key.kty, 'OKP');
    assert.equal(key.crv, 'Ed25519');
    assert.equal(key.use, 'sig');
    assert.match(key.x, /^[A-Za-z0-9_-]+$/);
    assert.ok(!('d' in key), 'the private half is never published');
    assert.equal(key.kid, await thumbprint(key));
  });

  it('signs the directory response over the authority and the body', async () => {
    const keyPair = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    const pem = await exportPkcs8(keyPair.privateKey);
    const publicJwk = await subtle.exportKey('jwk', keyPair.publicKey);

    const body = '{"keys":[]}\n';
    const headers = await signDirectoryResponse({
      pem,
      body,
      url: 'https://runany.dev/.well-known/http-message-signatures-directory',
    });

    const input = headers.get('Signature-Input');
    const signature = headers.get('Signature');

    assert.match(input, /tag="http-message-signatures-directory"/);
    assert.match(input, /keyid="[^"]+"/);
    assert.match(input, /alg="ed25519"/);
    assert.match(input, /created=\d+/);
    assert.match(input, /expires=\d+/);
    assert.match(input, /"\@authority";req/);
    assert.match(input, /"content-digest"/);
    assert.ok(headers.get('Content-Digest').startsWith('sha-256=:'));

    const verified = await verifySignature(headers, {
      publicJwk,
      authority: 'runany.dev',
      body,
      label: 'sig1',
      tag: DIRECTORY_TAG,
    });
    assert.equal(verified, true);
  });
});

describe('Web Bot Auth agent requests', () => {
  it('signs a request with the three headers of the profile', async () => {
    const keyPair = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    const pem = await exportPkcs8(keyPair.privateKey);
    const publicJwk = await subtle.exportKey('jwk', keyPair.publicKey);

    const headers = await signAgentRequest({
      pem,
      request: new Request('https://example.com/article'),
    });

    assert.equal(
      headers.get('Signature-Agent'),
      'sig1="https://runany.dev/.well-known/http-message-signatures-directory"',
    );
    assert.match(headers.get('Signature-Input'), /^sig1=\("\@authority" "signature-agent";key="sig1"\);/);
    assert.match(headers.get('Signature-Input'), /tag="web-bot-auth"/);
    assert.match(headers.get('Signature-Input'), /alg="ed25519"/);
    assert.match(headers.get('Signature'), /^sig1=:.+:$/);

    const verified = await verifySignature(headers, {
      publicJwk,
      authority: 'example.com',
      label: 'sig1',
      tag: AGENT_TAG,
    });
    assert.equal(verified, true);
  });

  it('binds the signature to the host that is called', async () => {
    const keyPair = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    const pem = await exportPkcs8(keyPair.privateKey);
    const publicJwk = await subtle.exportKey('jwk', keyPair.publicKey);

    const headers = await signAgentRequest({
      pem,
      request: new Request('https://example.com/article'),
    });

    const verified = await verifySignature(headers, {
      publicJwk,
      authority: 'someone-else.example',
      label: 'sig1',
      tag: AGENT_TAG,
    });
    assert.equal(verified, false);
  });

  it('names the key directory in the Signature-Agent header', () => {
    assert.equal(
      signatureAgentHeader('sig1'),
      'sig1="https://runany.dev/.well-known/http-message-signatures-directory"',
    );
  });
});

describe('Web Bot Auth signing key', () => {
  it('refuses to work without a key', async () => {
    await assert.rejects(() => loadSigningKey(''), /WEB_BOT_AUTH_SIGNING_KEY is not set/);
  });
});

/** Export a private key as a PKCS8 PEM, the form the secret holds. */
async function exportPkcs8(privateKey) {
  const der = await subtle.exportKey('pkcs8', privateKey);
  const base64 = Buffer.from(der).toString('base64');
  const lines = base64.match(/.{1,64}/g).join('\n');
  return `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`;
}

/**
 * Verify a signature the way a receiving site does: read the covered
 * components and the parameters out of the Signature-Input header, rebuild the
 * signature base and check the signature against the public key.
 */
async function verifySignature(headers, { publicJwk, authority, body, label = 'sig1', tag }) {
  const input = headers.get('Signature-Input');
  const signatureHeader = headers.get('Signature');

  const innerList = input.slice(input.indexOf('(') + 1, input.indexOf(')'));
  const parameterText = input.slice(input.indexOf(')') + 1);

  // The inner list holds the covered components; each of them may carry
  // parameters of its own, such as the req flag of @authority.
  const items = [...innerList.matchAll(/"([^"]+)"((?:;[^;\s]+)*)/g)].map((match) => ({
    name: match[1],
    parameters: [...match[2].matchAll(/;([a-z0-9-]+)(?:=("[^"]*"))?/g)].map((parameter) => ({
      name: parameter[1],
      value: parameter[2] === undefined ? null : parameter[2].slice(1, -1),
    })),
  }));

  const names = items.map((item) => item.name);

  const parameters = {};
  for (const match of parameterText.matchAll(/;([a-z0-9-]+)=("[^"]*"|\d+)/g)) {
    parameters[match[1]] = match[2].startsWith('"') ? match[2].slice(1, -1) : Number(match[2]);
  }

  assert.equal(parameters.tag, tag);

  const components = items.map((item) => {
    const value = (() => {
      if (item.name === '@authority') return authority;
      if (item.name === 'content-digest') return headers.get('Content-Digest');
      if (item.name === 'signature-agent') {
        // RFC 9421 Section 2.1.2: the covered value of a dictionary member
        // is its value and its parameters, without the dictionary key.
        const member = item.parameters.find((parameter) => parameter.name === 'key');
        const parsed = new RegExp(`(?:^|\\s|;)${member.value}="([^"]+)"((?:;[^;\\s]+)*)`).exec(
          headers.get('Signature-Agent'),
        );
        return `"${parsed[1]}"${parsed[2]}`;
      }
      throw new Error(`unexpected covered component ${item.name}`);
    })();
    return { name: item.name, parameters: item.parameters, value };
  });

  const signatureParams = {
    components: items.map((item) => ({ name: item.name, parameters: item.parameters })),
    parameters: Object.entries(parameters).map(([name, value]) => ({ name, value })),
  };

  const base = buildSignatureBase(components, signatureParams);

  const key = await subtle.importKey('jwk', publicJwk, 'Ed25519', true, ['verify']);
  const signature = signatureHeader.slice(signatureHeader.indexOf('=') + 2, -1);

  return verifyEd25519(key, base, signature);
}
