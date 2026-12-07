/**
 * Tests for the authorization server of runany.dev.
 *
 * The authorization server signs its access tokens with an RSA key that
 * lives in a secret of the Pages project. The test generates a key pair of
 * its own and hands it to the code as that secret, so the signing path,
 * the verification path and the key set are tested against each other.
 *
 * Run with: node --test scripts/oauth-server.test.mjs
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { authorizationServerMetadata } from '../functions/_lib/authorization-server.js';
import { protectedResourceMetadata } from '../functions/_lib/protected-resource.js';
import { keySet, signJwt, verifyJwt } from '../functions/_lib/oauth-keys.js';
import { issueAccessToken, issueIdToken, verifyAccessToken } from '../functions/_lib/oauth-tokens.js';
import { randomToken, randomUserCode, sha256Hex } from '../functions/_lib/oauth-store.js';
import { ISSUER, RESOURCE } from '../functions/_lib/oauth-config.js';

const { subtle } = globalThis.crypto;

/** A private key in the PEM form the authorization server reads. */
async function generateSigningKey() {
  const pair = await subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );

  const pkcs8 = await subtle.exportKey('pkcs8', pair.privateKey);
  const base64 = Buffer.from(pkcs8).toString('base64');
  const lines = base64.match(/.{1,64}/g).join('\n');

  return `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`;
}

const env = { OAUTH_SIGNING_KEY: await generateSigningKey() };

function base64Url(bytes) {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeSegment(segment) {
  return JSON.parse(Buffer.from(segment.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8'));
}

describe('authorization server metadata', () => {
  it('names this site as the issuer', () => {
    const metadata = authorizationServerMetadata();
    assert.equal(metadata.issuer, ISSUER);
    assert.equal(metadata.issuer, 'https://runany.dev');
  });

  it('carries the members RFC 8414 requires', () => {
    const metadata = authorizationServerMetadata();

    for (const member of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
      assert.ok(metadata[member], `"${member}" is missing`);
      const url = new URL(metadata[member]);
      assert.equal(url.protocol, 'https:');
      assert.equal(url.origin, ISSUER);
    }
  });

  it('lists the grants and the response types the server implements', () => {
    const metadata = authorizationServerMetadata();

    assert.ok(metadata.grant_types_supported.includes('authorization_code'));
    assert.ok(metadata.grant_types_supported.includes('refresh_token'));
    assert.ok(metadata.response_types_supported.includes('code'));
    assert.ok(metadata.code_challenge_methods_supported.includes('S256'));
    assert.ok(metadata.token_endpoint_auth_methods_supported.includes('none'));
  });

  it('carries the agent_auth block of the auth.md profile', () => {
    const metadata = authorizationServerMetadata();

    assert.ok(metadata.agent_auth, 'the agent_auth block is missing');
    assert.equal(metadata.agent_auth.skill, 'https://runany.dev/auth.md');
    assert.equal(metadata.agent_auth.register_uri, 'https://runany.dev/api/agent/oauth/register');
    assert.ok(metadata.agent_auth.identity_endpoint);
    assert.ok(metadata.agent_auth.claim_endpoint);
    assert.ok(metadata.agent_auth.identity_types_supported.length > 0);
  });

  it('points the protected resource metadata at this authorization server', () => {
    const metadata = protectedResourceMetadata('');
    assert.deepEqual(metadata.authorization_servers, [ISSUER]);
    assert.equal(metadata.jwks_uri, authorizationServerMetadata().jwks_uri);
  });
});

describe('the signing key', () => {
  it('publishes one RS256 key', async () => {
    const { keys } = await keySet(env);

    assert.equal(keys.length, 1);
    assert.equal(keys[0].kty, 'RSA');
    assert.equal(keys[0].alg, 'RS256');
    assert.ok(keys[0].kid, 'the key has no key id');
    assert.ok(keys[0].n, 'the key has no modulus');
    assert.equal(keys[0].d, undefined, 'the key set must not carry private material');
  });

  it('keeps the key id stable across calls', async () => {
    const first = await keySet(env);
    const second = await keySet(env);
    assert.equal(first.keys[0].kid, second.keys[0].kid);
  });
});

describe('the tokens', () => {
  it('verifies a token it signed', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await signJwt(env, {
      iss: ISSUER,
      sub: 'user-1',
      aud: RESOURCE,
      exp: now + 60,
      iat: now,
      type: 'access',
    });

    const result = await verifyJwt(env, token);
    assert.ok(result.ok, result.description);
    assert.equal(result.payload.sub, 'user-1');
    assert.equal(decodeSegment(token.split('.')[0]).alg, 'RS256');
  });

  it('rejects a tampered token', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await signJwt(env, { iss: ISSUER, sub: 'user-1', exp: now + 60, iat: now });

    const [header, payload, signature] = token.split('.');
    const forged = `${header}.${base64Url(Buffer.from(JSON.stringify({ iss: ISSUER, sub: 'user-2', exp: now + 60, iat: now })))}.${signature}`;

    const result = await verifyJwt(env, forged);
    assert.equal(result.ok, false);
  });

  it('rejects an expired token', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await signJwt(env, { iss: ISSUER, sub: 'user-1', exp: now - 10, iat: now - 20 });

    const result = await verifyJwt(env, token);
    assert.equal(result.ok, false);
    assert.match(result.description, /expired/);
  });

  it('issues an access token that names the issuer and the audience', async () => {
    const { token, expiresAt } = await issueAccessToken(env, {
      subject: 'user-1',
      email: 'agent@example.com',
      clientId: 'client-1',
      scope: 'openid email',
      resource: RESOURCE,
    });

    const payload = decodeSegment(token.split('.')[1]);
    assert.equal(payload.iss, ISSUER);
    assert.equal(payload.aud, RESOURCE);
    assert.equal(payload.sub, 'user-1');
    assert.equal(payload.type, 'access');
    assert.equal(payload.exp, expiresAt);
    assert.equal(payload.client_id, 'client-1');

    const result = await verifyAccessToken(env, token);
    assert.ok(result.ok, result.description);
  });

  it('rejects an access token that was issued for another audience', async () => {
    const { token } = await issueAccessToken(env, {
      subject: 'user-1',
      email: 'agent@example.com',
      clientId: 'client-1',
      scope: 'openid',
      resource: 'https://example.com/api',
    });

    const result = await verifyAccessToken(env, token);
    assert.equal(result.ok, false);
    assert.match(result.description, /not issued for this resource/);
  });

  it('rejects a token of another issuer', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await signJwt(env, {
      iss: 'https://example.com',
      sub: 'user-1',
      aud: RESOURCE,
      exp: now + 60,
      iat: now,
      type: 'access',
    });

    const result = await verifyAccessToken(env, token);
    assert.equal(result.ok, false);
    assert.match(result.description, /issued by/);
  });

  it('issues an ID token for the client that asked for it', async () => {
    const token = await issueIdToken(env, {
      subject: 'user-1',
      email: 'agent@example.com',
      clientId: 'client-1',
      scope: 'openid',
    });

    const payload = decodeSegment(token.split('.')[1]);
    assert.equal(payload.iss, ISSUER);
    assert.equal(payload.aud, 'client-1');
    assert.equal(payload.type, 'id');
  });
});

describe('the storage helpers', () => {
  it('hashes a value to the same hex digest every time', async () => {
    const first = await sha256Hex('a-token');
    const second = await sha256Hex('a-token');
    const other = await sha256Hex('another-token');

    assert.equal(first, second);
    assert.notEqual(first, other);
    assert.match(first, /^[0-9a-f]{64}$/);
  });

  it('makes a random token that is not the same twice', () => {
    assert.notEqual(randomToken(), randomToken());
    assert.match(randomToken(), /^[A-Za-z0-9_-]+$/);
  });

  it('makes a user code a person can read out', () => {
    const code = randomUserCode();
    assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.notEqual(code, randomUserCode());
  });
});

describe('the PKCE challenge', () => {
  it('matches the test vector of RFC 7636', async () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const challenge = base64Url(new Uint8Array(digest));

    assert.equal(challenge, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
});
