#!/usr/bin/env node
/**
 * Validates the RFC 9728 protected resource metadata of runany.dev.
 *
 * The metadata is what an agent reads to learn that runany.dev accepts
 * tokens from Cloudflare Access, so a broken document sends agents to the
 * wrong authorization server or makes them give up. This script checks:
 *
 *   1. The document builds and carries the members RFC 9728 Section 3
 *      requires: "resource" and "authorization_servers".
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

const openapiPath = join(root, 'apps/web/public/api/openapi.json');
if (existsSync(openapiPath)) {
  try {
    const openapi = JSON.parse(readFileSync(openapiPath, 'utf-8'));
    const paths = Object.keys(openapi.paths || {});
    if (!paths.some((entry) => entry.startsWith(`${AGENT_ROUTE}`))) {
      fail(`openapi.json: the protected endpoint ${AGENT_ROUTE} is not documented`);
    }
  } catch (err) {
    fail(`openapi.json: invalid JSON (${err.message})`);
  }
}

// --- 4. The authorization server is real ------------------------------------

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
}

// --- 5. Report -------------------------------------------------------------

if (errors.length > 0) {
  console.error('OAuth protected resource metadata validation failed:\n');
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(
  `OAuth metadata OK: resource ${document.resource}, ` +
    `authorization server ${document.authorization_servers.join(', ')}, ` +
    `metadata at ${RESOURCE}${METADATA_ROUTE}.`,
);
