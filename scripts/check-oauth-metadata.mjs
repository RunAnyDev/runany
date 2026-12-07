#!/usr/bin/env node
/**
 * Validates the OAuth metadata of runany.dev.
 *
 * The metadata is what an agent reads to learn that runany.dev accepts
 * tokens from Cloudflare Access, so a broken document sends agents to the
 * wrong authorization server or makes them give up. Two documents are
 * checked: the RFC 9728 protected resource metadata and the RFC 8414
 * authorization server metadata that runany.dev relays at
 * /.well-known/oauth-authorization-server and /.well-known/openid-configuration.
 *
 * This script checks:
 *
 *   1. The protected resource document builds and carries the members
 *      RFC 9728 Section 3 requires: "resource" and "authorization_servers".
 *   2. "resource" is an absolute https URL without a fragment, and the
 *      path-suffixed variants describe the resource they are published for.
 *   3. "authorization_servers" is a non-empty array of https issuer URLs.
 *   4. Every issuer is a live authorization server: it publishes RFC 8414
 *      authorization server metadata whose "issuer" matches, and that
 *      metadata carries an authorization endpoint, a token endpoint and
 *      PKCE support.
 *   5. The optional members that are published are well formed
 *      ("scopes_supported", "bearer_methods_supported", "jwks_uri").
 *   6. The well-known URIs this repo serves follow the RFC 9728 Section 3.1
 *      path rule.
 *   7. The authorization server metadata carries the members RFC 8414
 *      Section 2 requires, and it still agrees with the document the
 *      authorization server publishes, so the relayed copy never drifts.
 *
 * Run with: node scripts/check-oauth-metadata.mjs
 * Offline (skip the network checks): node scripts/check-oauth-metadata.mjs --offline
 */

import { existsSync, readFileSync } from 'node:fs';
import path, { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  protectedResourceMetadata,
  isProtectedPath,
  PROTECTED_PATH_PREFIX,
} from '../functions/_lib/protected-resource.js';
import { APP_AUDIENCE, ISSUER, JWKS_URI, RESOURCE } from '../functions/_lib/access-tokens.js';
import {
  AS_METADATA_URL,
  authorizationServerMetadata,
  DISCOVERY_PATHS,
} from '../functions/_lib/authorization-server.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const OFFLINE = process.argv.includes('--offline');

const METADATA_ROUTE = '/.well-known/oauth-protected-resource';
const AGENT_ROUTE = `${PROTECTED_PATH_PREFIX}/whoami`;

const errors = [];

function fail(message) {
  errors.push(message);
}

function readText(filePath) {
  return existsSync(filePath) ? readFileSync(filePath, 'utf-8') : '';
}

// --- 1. The document itself ------------------------------------------------

const document = protectedResourceMetadata('');
const agentDocument = protectedResourceMetadata(AGENT_ROUTE);

if (typeof document.resource !== 'string' || !document.resource) {
  fail('metadata: "resource" is required (RFC 9728 Section 3)');
} else {
  let resource;
  try {
    resource = new URL(document.resource);
  } catch {
    fail(`metadata: "resource" (${document.resource}) is not a valid URL`);
  }

  if (resource) {
    if (resource.protocol !== 'https:') {
      fail(`metadata: "resource" must use https, got "${resource.protocol}"`);
    }
    if (resource.hash) {
      fail('metadata: "resource" must not have a fragment component');
    }
    if (resource.origin !== RESOURCE) {
      fail(`metadata: "resource" must be on ${RESOURCE}, got "${resource.origin}"`);
    }
  }
}

if (!Array.isArray(document.authorization_servers) || document.authorization_servers.length === 0) {
  fail('metadata: "authorization_servers" is required (RFC 9728 Section 3)');
} else {
  for (const [index, server] of document.authorization_servers.entries()) {
    let url;
    try {
      url = new URL(server);
    } catch {
      fail(`metadata: authorization_servers[${index}] (${server}) is not a valid URL`);
      continue;
    }
    if (url.protocol !== 'https:') {
      fail(`metadata: authorization_servers[${index}] must use https`);
    }
    if (url.hash) {
      fail(`metadata: authorization_servers[${index}] must not have a fragment component`);
    }
  }
}

if (document.scopes_supported !== undefined) {
  if (
    !Array.isArray(document.scopes_supported) ||
    document.scopes_supported.length === 0 ||
    document.scopes_supported.some((scope) => typeof scope !== 'string' || !scope)
  ) {
    fail('metadata: "scopes_supported" must be a non-empty array of strings');
  }
}

if (document.bearer_methods_supported !== undefined) {
  if (
    !Array.isArray(document.bearer_methods_supported) ||
    !document.bearer_methods_supported.includes('header')
  ) {
    fail('metadata: "bearer_methods_supported" must list "header"');
  }
}

if (document.jwks_uri !== undefined && document.jwks_uri !== JWKS_URI) {
  fail(`metadata: "jwks_uri" must be the authorization server key set (${JWKS_URI})`);
}

// --- 2. The path-suffixed variant ------------------------------------------

if (agentDocument.resource !== `${RESOURCE}${AGENT_ROUTE}`) {
  fail(`metadata: the path variant must describe ${RESOURCE}${AGENT_ROUTE}, got "${agentDocument.resource}"`);
}

if (!isProtectedPath(AGENT_ROUTE)) {
  fail(`metadata: ${AGENT_ROUTE} should be reported as a protected path`);
}

if (agentDocument.protected !== true) {
  fail(`metadata: the path variant for ${AGENT_ROUTE} must be marked protected`);
}

// --- 3. The routes this repo serves ----------------------------------------

const functionRoutes = [
  // The metadata is served by a middleware because Cloudflare Pages cannot
  // route a file and a directory of the same name at the same time, and the
  // well-known URI has to answer both the exact path and every path below it.
  'functions/.well-known/_middleware.js',
  'functions/_lib/protected-resource.js',
  'functions/_lib/access-tokens.js',
];

for (const route of functionRoutes) {
  if (!existsSync(join(root, route))) {
    fail(`${route}: missing. The metadata endpoint has to be a Pages Function so it can set its own content type.`);
  }
}

// The discovery documents are Pages Functions too: they have no file
// extension, so the asset server would answer them with the wrong media
// type, and they relay the document of the authorization server.
const discoveryRoutes = [
  'functions/_lib/authorization-server.js',
  'functions/.well-known/oauth-authorization-server.js',
  'functions/.well-known/openid-configuration.js',
];

for (const route of discoveryRoutes) {
  if (!existsSync(join(root, route))) {
    fail(`${route}: missing. The discovery documents have to be Pages Functions so they can set their own content type and relay the authorization server metadata.`);
  }
}

const openapiPath = join(root, 'apps/web/public/api/openapi.json');
if (existsSync(openapiPath)) {
  try {
    const openapi = JSON.parse(readFileSync(openapiPath, 'utf-8'));
    const paths = Object.keys(openapi.paths || {});
    if (!paths.some((entry) => entry.startsWith(`${AGENT_ROUTE}`))) {
      fail(`openapi.json: the protected endpoint ${AGENT_ROUTE} is not documented`);
    }
    for (const discoveryPath of DISCOVERY_PATHS) {
      if (!paths.includes(discoveryPath)) {
        fail(`openapi.json: the discovery document ${discoveryPath} is not documented`);
      }
    }
  } catch (err) {
    fail(`openapi.json: invalid JSON (${err.message})`);
  }
}

// --- 5. The authorization server metadata this site publishes ---------------

const asDocument = await authorizationServerMetadata({ live: false });

if (typeof asDocument.issuer !== 'string' || !asDocument.issuer) {
  fail('authorization server metadata: "issuer" is required (RFC 8414 Section 2)');
} else if (asDocument.issuer !== ISSUER) {
  fail(
    `authorization server metadata: "issuer" must be the issuer of the tokens (${ISSUER}), got "${asDocument.issuer}"`,
  );
}

for (const member of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
  const value = asDocument[member];

  if (typeof value !== 'string' || !value) {
    fail(`authorization server metadata: "${member}" is required (RFC 8414 Section 2)`);
    continue;
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    fail(`authorization server metadata: "${member}" (${value}) is not a valid URL`);
    continue;
  }

  if (url.protocol !== 'https:') {
    fail(`authorization server metadata: "${member}" must use https`);
  }
  if (url.hash) {
    fail(`authorization server metadata: "${member}" must not have a fragment component`);
  }
}

if (asDocument.jwks_uri !== JWKS_URI) {
  fail(
    `authorization server metadata: "jwks_uri" must be the key set of the authorization server (${JWKS_URI})`,
  );
}

if (
  !Array.isArray(asDocument.grant_types_supported) ||
  !asDocument.grant_types_supported.includes('authorization_code')
) {
  fail('authorization server metadata: "grant_types_supported" must list "authorization_code"');
}

if (
  !Array.isArray(asDocument.response_types_supported) ||
  !asDocument.response_types_supported.includes('code')
) {
  fail('authorization server metadata: "response_types_supported" must list "code"');
}

if (
  !Array.isArray(asDocument.code_challenge_methods_supported) ||
  !asDocument.code_challenge_methods_supported.includes('S256')
) {
  fail('authorization server metadata: "code_challenge_methods_supported" must list "S256"');
}

// The relayed document is a copy of the document the authorization server
// publishes. If the authorization server changes it, the copy has to change
// with it, otherwise runany.dev points clients at endpoints that no longer
// exist.
async function checkAgreementWithAuthorizationServer() {
  const response = await fetch(AS_METADATA_URL, { headers: { accept: 'application/json' } });

  if (!response.ok) {
    fail(`${AS_METADATA_URL}: authorization server metadata returned status ${response.status}`);
    return;
  }

  let live;
  try {
    live = await response.json();
  } catch (err) {
    fail(`${AS_METADATA_URL}: authorization server metadata is not JSON (${err.message})`);
    return;
  }

  for (const member of [
    'issuer',
    'authorization_endpoint',
    'token_endpoint',
    'revocation_endpoint',
    'registration_endpoint',
  ]) {
    if (live[member] !== undefined && live[member] !== asDocument[member]) {
      fail(
        `authorization server metadata: the relayed "${member}" (${asDocument[member]}) no longer matches the authorization server (${live[member]})`,
      );
    }
  }

  for (const member of [
    'response_types_supported',
    'response_modes_supported',
    'grant_types_supported',
    'token_endpoint_auth_methods_supported',
    'code_challenge_methods_supported',
  ]) {
    if (JSON.stringify(live[member]) !== JSON.stringify(asDocument[member])) {
      fail(
        `authorization server metadata: the relayed "${member}" no longer matches the authorization server`,
      );
    }
  }
}

// --- 6. The authorization server is real ------------------------------------

async function checkAuthorizationServer(server) {
  const url = new URL('/.well-known/oauth-authorization-server', server);
  const response = await fetch(url, { headers: { accept: 'application/json' } });

  if (!response.ok) {
    fail(`${server}: authorization server metadata returned status ${response.status}`);
    return;
  }

  let metadata;
  try {
    metadata = await response.json();
  } catch (err) {
    fail(`${server}: authorization server metadata is not JSON (${err.message})`);
    return;
  }

  if (metadata.issuer !== server) {
    fail(`${server}: authorization server metadata declares issuer "${metadata.issuer}"`);
  }

  for (const member of ['authorization_endpoint', 'token_endpoint']) {
    if (typeof metadata[member] !== 'string' || !metadata[member]) {
      fail(`${server}: authorization server metadata is missing "${member}"`);
    }
  }

  const challenges = metadata.code_challenge_methods_supported;
  if (!Array.isArray(challenges) || !challenges.includes('S256')) {
    fail(`${server}: authorization server metadata does not support PKCE S256`);
  }
}

async function checkKeySet() {
  const response = await fetch(JWKS_URI, { headers: { accept: 'application/json' } });

  if (!response.ok) {
    fail(`${JWKS_URI}: key set returned status ${response.status}`);
    return;
  }

  let payload;
  try {
    payload = await response.json();
  } catch (err) {
    fail(`${JWKS_URI}: key set is not JSON (${err.message})`);
    return;
  }

  if (!Array.isArray(payload.keys) || payload.keys.length === 0) {
    fail(`${JWKS_URI}: key set carries no keys`);
    return;
  }

  if (!payload.keys.some((key) => key.kty === 'RSA' && key.alg === 'RS256')) {
    fail(`${JWKS_URI}: key set carries no RS256 key`);
  }
}

if (!OFFLINE) {
  for (const server of document.authorization_servers) {
    try {
      await checkAuthorizationServer(server);
    } catch (err) {
      fail(`${server}: authorization server metadata could not be read (${err.message})`);
    }
  }

  try {
    await checkAgreementWithAuthorizationServer();
  } catch (err) {
    fail(`${AS_METADATA_URL}: authorization server metadata could not be read (${err.message})`);
  }

  try {
    await checkKeySet();
  } catch (err) {
    fail(`${JWKS_URI}: key set could not be read (${err.message})`);
  }

  // The audience tag is part of the contract between the metadata and the
  // Access application that protects the resource.
  if (!/^[0-9a-f]{64}$/.test(APP_AUDIENCE)) {
    fail(`access application audience tag "${APP_AUDIENCE}" is not a 64 character hex string`);
  }
} else {
  const authMd = readText(join(root, 'apps/web/public/auth.md'));
  if (!authMd.includes('oauth-protected-resource')) {
    fail('auth.md: does not mention the OAuth protected resource metadata');
  }
  for (const discoveryPath of DISCOVERY_PATHS) {
    if (!authMd.includes(discoveryPath.replace('/.well-known/', ''))) {
      fail(`auth.md: does not mention the discovery document ${discoveryPath}`);
    }
  }
}

// --- 7. Report -------------------------------------------------------------

if (errors.length > 0) {
  console.error('OAuth metadata validation failed:\n');
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(
  `OAuth metadata OK: resource ${document.resource}, ` +
    `authorization server ${document.authorization_servers.join(', ')}, ` +
    `protected resource metadata at ${RESOURCE}${METADATA_ROUTE}, ` +
    `authorization server metadata at ${RESOURCE}${DISCOVERY_PATHS.join(', ')}.`,
);
