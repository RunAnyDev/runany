/**
 * Tests for the Cloudflare Access token validation of the resource server.
 *
 * The live authorization flow needs a browser login, so the token path is
 * tested here with a key pair the test owns: a local HTTP server publishes a
 * JSON Web Key Set, tokens are signed with the matching private key, and the
 * same validation code that runs on Cloudflare's edge runs against them.
 *
 * Run with: node --test scripts/access-tokens.test.mjs
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';

import {
  APP_AUDIENCE,
  ISSUER,
  METADATA_URL,
  bearerToken,
  unauthorized,
  verifyAccessToken,
} from '../functions/_lib/access-tokens.js';
import { onRequest } from '../functions/api/agent/whoami.js';

const { subtle, getRandomValues } = globalThis.crypto;

let server;
let jwksUri;
let privateKey;
let publicJwk;
const KEY_ID = 'test-key-id';

function base64Url(bytes) {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function encodeSegment(value) {
  return base64Url(Buffer.from(JSON.stringify(value)));
}

/** Build and sign an access token the way the authorization server does. */
async function signToken(payload, { key = privateKey, kid = KEY_ID } = {}) {
  const header = { alg: 'RS256', kid, typ: 'JWT' };
  const signingInput = `${encodeSegment(header)}.${encodeSegment(payload)}`;
  const signature = await subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    Buffer.from(signingInput),
  );

  return `${signingInput}.${base64Url(signature)}`;
}

function payload(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    aud: [APP_AUDIENCE],
    email: 'agent@example.com',
    exp: now + 3600,
    iat: now,
    nbf: now,
    iss: ISSUER,
    type: 'app',
    sub: '7335d417-61da-459d-899c-0a01c76a2f94',
    ...overrides,
  };
}

before(async () => {
  const keyPair = await subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );

  privateKey = keyPair.privateKey;
  publicJwk = await subtle.exportKey('jwk', keyPair.publicKey);
  publicJwk.kid = KEY_ID;
  publicJwk.alg = 'RS256';
  publicJwk.use = 'sig';

  server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ keys: [publicJwk] }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  jwksUri = `http://127.0.0.1:${server.address().port}/certs`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('verifyAccessToken', () => {
  it('accepts a token signed by the authorization server', async () => {
    const token = await signToken(payload());
    const result = await verifyAccessToken(token, { jwksUri });

    assert.equal(result.ok, true);
    assert.equal(result.payload.email, 'agent@example.com');
    assert.equal(result.payload.aud[0], APP_AUDIENCE);
  });

  it('rejects a token that was not signed by the key set', async () => {
    const otherKeyPair = await subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    );

    const token = await signToken(payload(), { key: otherKeyPair.privateKey });
    const result = await verifyAccessToken(token, { jwksUri });

    assert.equal(result.ok, false);
    assert.equal(result.error, 'invalid_token');
  });

  it('rejects a token that was issued for another audience', async () => {
    const token = await signToken(payload({ aud: ['some-other-application'] }));
    const result = await verifyAccessToken(token, { jwksUri });

    assert.equal(result.ok, false);
    assert.match(result.description, /not issued for this resource/);
  });

  it('rejects a token from another issuer', async () => {
    const token = await signToken(payload({ iss: 'https://other.cloudflareaccess.com' }));
    const result = await verifyAccessToken(token, { jwksUri });

    assert.equal(result.ok, false);
    assert.match(result.description, /issued by/);
  });

  it('rejects an expired token', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await signToken(payload({ exp: now - 60, nbf: now - 120 }));
    const result = await verifyAccessToken(token, { jwksUri });

    assert.equal(result.ok, false);
    assert.match(result.description, /expired/);
  });

  it('rejects a token that is not valid yet', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await signToken(payload({ nbf: now + 600, exp: now + 1200 }));
    const result = await verifyAccessToken(token, { jwksUri });

    assert.equal(result.ok, false);
    assert.match(result.description, /not valid yet/);
  });

  it('rejects a token that is not a JWT', async () => {
    const result = await verifyAccessToken('not-a-token', { jwksUri });

    assert.equal(result.ok, false);
    assert.equal(result.error, 'invalid_token');
  });

  it('rejects a token signed with another algorithm', async () => {
    const header = { alg: 'none', kid: KEY_ID, typ: 'JWT' };
    const token = `${encodeSegment(header)}.${encodeSegment(payload())}.`;

    const result = await verifyAccessToken(token, { jwksUri });

    assert.equal(result.ok, false);
    assert.match(result.description, /algorithm/);
  });
});

describe('bearerToken', () => {
  it('reads the Authorization header', () => {
    const request = new Request('https://runany.dev/api/agent/whoami', {
      headers: { authorization: 'Bearer token-value' },
    });

    assert.equal(bearerToken(request), 'token-value');
  });

  it('reads the token Access attaches to the request', () => {
    const request = new Request('https://runany.dev/api/agent/whoami', {
      headers: { 'cf-access-jwt-assertion': 'assertion-value' },
    });

    assert.equal(bearerToken(request), 'assertion-value');
  });

  it('returns null when no token is presented', () => {
    const request = new Request('https://runany.dev/api/agent/whoami');

    assert.equal(bearerToken(request), null);
  });
});

describe('unauthorized', () => {
  it('challenges with the protected resource metadata', async () => {
    const response = unauthorized('invalid_token', 'No access token');
    const challenge = response.headers.get('www-authenticate');

    assert.equal(response.status, 401);
    assert.match(challenge, /^Bearer realm="runany\.dev"/);
    assert.match(challenge, /error="invalid_token"/);
    assert.match(challenge, new RegExp(`resource_metadata="${METADATA_URL}"`));

    const body = await response.json();
    assert.equal(body.error, 'invalid_token');
    assert.equal(body.resource_metadata, METADATA_URL);
  });
});

describe('whoami endpoint', () => {
  it('answers a request without a token with the RFC 9728 challenge', async () => {
    const response = await onRequest({ request: new Request('https://runany.dev/api/agent/whoami') });

    assert.equal(response.status, 401);
    assert.match(response.headers.get('www-authenticate'), /resource_metadata=/);
  });

  it('reports the identity of a valid token', async () => {
    const token = await signToken(payload());
    const request = new Request('https://runany.dev/api/agent/whoami', {
      headers: { authorization: `Bearer ${token}` },
    });

    const response = await onRequest({ request, env: { ACCESS_JWKS_URI: jwksUri } });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.email, 'agent@example.com');
    assert.equal(body.issuer, ISSUER);
    assert.equal(body.audience[0], APP_AUDIENCE);
  });
});

// The random source has to be available for key generation in every runtime
// the test runs in.
assert.ok(getRandomValues, 'a CSPRNG is required to generate the test key pair');
