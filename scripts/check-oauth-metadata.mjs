#!/usr/bin/env node
/**
 * Validates the OAuth metadata of runany.dev.
 *
 * The metadata is what an agent reads to learn how to authenticate with
 * runany.dev, so a broken document sends agents to the wrong endpoints or
 * makes them give up. Two documents are checked:
 *
 *   - the RFC 9728 protected resource metadata, which names the
 *     authorization server of the site
 *   - the RFC 8414 authorization server metadata of runany.dev, which is
 *     served at /.well-known/oauth-authorization-server and
 *     /.well-known/openid-configuration
 *
 * This script checks:
 *
 *   1. The protected resource document builds and carries the members
 *      RFC 9728 Section 3 requires: "resource" and "authorization_servers".
 *   2. "resource" is an absolute https URL without a fragment, and the
 *      path-suffixed variants describe the resource they are published for.
 *   3. "authorization_servers" names the authorization server of this site,
 *      and the metadata of that server is checked member by member.
 *   4. The authorization server metadata carries the members RFC 8414
 *      Section 2 requires, plus the "agent_auth" block of the agent
 *      registration profile in auth.md.
 *   5. Every endpoint of the authorization server is on the site, and the
 *      endpoints that take a client are the ones the routes of this repo
 *      serve.
 *   6. The well-known URIs this repo serves follow the RFC 9728 Section 3.1
 *      path rule.
 *   7. The identity provider behind the authorization server is live: the
 *      Cloudflare Access team of the site publishes its own metadata.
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
import { APP_AUDIENCE, TEAM_DOMAIN } from '../functions/_lib/access-tokens.js';
import {
  authorizationServerMetadata,
  AS_METADATA_URL,
  AUTHORIZATION_ENDPOINT,
  CLAIM_ENDPOINT,
  DISCOVERY_PATHS,
  IDENTITY_ENDPOINT,
  ISSUER,
  JWKS_URI,
  REGISTRATION_ENDPOINT,
  REVOCATION_ENDPOINT,
  SKILL_URI,
  TOKEN_ENDPOINT,
  USERINFO_ENDPOINT,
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

/**
 * Check that a member of the metadata is an absolute https URL.
 *
 * @param {object} document the metadata document
 * @param {string} member the name of the member
 * @param {string} label the name of the document, for the error message
 */
function checkUrl(document, member, label) {
  const value = document[member];

  if (typeof value !== 'string' || !value) {
    fail(`${label}: "${member}" is required`);
    return;
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    fail(`${label}: "${member}" (${value}) is not a valid URL`);
    return;
  }

  if (url.protocol !== 'https:') {
    fail(`${label}: "${member}" must use https`);
  }
  if (url.hash) {
    fail(`${label}: "${member}" must not have a fragment component`);
  }
}

// --- 1. The protected resource document ------------------------------------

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
    if (resource.origin !== ISSUER) {
      fail(`metadata: "resource" must be on ${ISSUER}, got "${resource.origin}"`);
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
    if (server !== ISSUER) {
      fail(`metadata: authorization_servers[${index}] must be the authorization server of this site (${ISSUER}), got "${server}"`);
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
  fail(`metadata: "jwks_uri" must be the key set of the authorization server (${JWKS_URI})`);
}

// --- 2. The path-suffixed variant ------------------------------------------

if (agentDocument.resource !== `${ISSUER}${AGENT_ROUTE}`) {
  fail(`metadata: the path variant must describe ${ISSUER}${AGENT_ROUTE}, got "${agentDocument.resource}"`);
}

if (!isProtectedPath(AGENT_ROUTE)) {
  fail(`metadata: ${AGENT_ROUTE} should be reported as a protected path`);
}

if (agentDocument.protected !== true) {
  fail(`metadata: the path variant for ${AGENT_ROUTE} must be marked protected`);
}

// --- 3. The authorization server metadata -----------------------------------

const asDocument = authorizationServerMetadata();

if (asDocument.issuer !== ISSUER) {
  fail(`authorization server metadata: "issuer" must be ${ISSUER}, got "${asDocument.issuer}"`);
}

for (const member of [
  'authorization_endpoint',
  'token_endpoint',
  'jwks_uri',
  'registration_endpoint',
  'revocation_endpoint',
  'userinfo_endpoint',
]) {
  checkUrl(asDocument, member, 'authorization server metadata');
}

for (const [member, value] of Object.entries({
  authorization_endpoint: AUTHORIZATION_ENDPOINT,
  token_endpoint: TOKEN_ENDPOINT,
  jwks_uri: JWKS_URI,
  registration_endpoint: REGISTRATION_ENDPOINT,
  revocation_endpoint: REVOCATION_ENDPOINT,
  userinfo_endpoint: USERINFO_ENDPOINT,
})) {
  if (asDocument[member] !== value) {
    fail(`authorization server metadata: "${member}" must be ${value}, got "${asDocument[member]}"`);
  }
}

if (!Array.isArray(asDocument.response_types_supported) || !asDocument.response_types_supported.includes('code')) {
  fail('authorization server metadata: "response_types_supported" must list "code"');
}

if (
  !Array.isArray(asDocument.grant_types_supported) ||
  !asDocument.grant_types_supported.includes('authorization_code')
) {
  fail('authorization server metadata: "grant_types_supported" must list "authorization_code"');
}

if (
  !Array.isArray(asDocument.grant_types_supported) ||
  !asDocument.grant_types_supported.includes('refresh_token')
) {
  fail('authorization server metadata: "grant_types_supported" must list "refresh_token"');
}

if (
  !Array.isArray(asDocument.code_challenge_methods_supported) ||
  !asDocument.code_challenge_methods_supported.includes('S256')
) {
  fail('authorization server metadata: "code_challenge_methods_supported" must list "S256"');
}

if (
  !Array.isArray(asDocument.token_endpoint_auth_methods_supported) ||
  !asDocument.token_endpoint_auth_methods_supported.includes('none')
) {
  fail('authorization server metadata: "token_endpoint_auth_methods_supported" must list "none"');
}

// The agent registration profile of auth.md.
const agentAuth = asDocument.agent_auth;
if (!agentAuth || typeof agentAuth !== 'object') {
  fail('authorization server metadata: the "agent_auth" block of the auth.md profile is missing');
} else {
  if (agentAuth.skill !== SKILL_URI) {
    fail(`agent_auth: "skill" must be ${SKILL_URI}, got "${agentAuth.skill}"`);
  }
  if (agentAuth.register_uri !== REGISTRATION_ENDPOINT) {
    fail(`agent_auth: "register_uri" must be ${REGISTRATION_ENDPOINT}, got "${agentAuth.register_uri}"`);
  }
  if (agentAuth.identity_endpoint !== IDENTITY_ENDPOINT) {
    fail(`agent_auth: "identity_endpoint" must be ${IDENTITY_ENDPOINT}, got "${agentAuth.identity_endpoint}"`);
  }
  if (agentAuth.claim_endpoint !== CLAIM_ENDPOINT) {
    fail(`agent_auth: "claim_endpoint" must be ${CLAIM_ENDPOINT}, got "${agentAuth.claim_endpoint}"`);
  }
  if (!Array.isArray(agentAuth.identity_types_supported) || agentAuth.identity_types_supported.length === 0) {
    fail('agent_auth: "identity_types_supported" must list at least one registration method');
  }
}

// --- 4. The routes this repo serves ----------------------------------------

// The metadata is served by a middleware because Cloudflare Pages cannot
// route a file and a directory of the same name at the same time, and the
// well-known URI has to answer both the exact path and every path below it.
const functionRoutes = [
  'functions/.well-known/_middleware.js',
  'functions/_lib/protected-resource.js',
  'functions/_lib/access-tokens.js',
];

for (const route of functionRoutes) {
  if (!existsSync(join(root, route))) {
    fail(`${route}: missing. The metadata endpoint has to be a Pages Function so it can set its own content type.`);
  }
}

// The discovery documents and the endpoints of the authorization server are
// Pages Functions: the documents have no file extension, so the asset
// server would answer them with the wrong media type, and the endpoints
// need the bindings of the project.
const authorizationRoutes = [
  'functions/_lib/authorization-server.js',
  'functions/_lib/oauth-config.js',
  'functions/_lib/oauth-keys.js',
  'functions/_lib/oauth-store.js',
  'functions/_lib/oauth-tokens.js',
  'functions/.well-known/oauth-authorization-server.js',
  'functions/.well-known/openid-configuration.js',
  'functions/.well-known/jwks.json.js',
  'functions/api/agent/oauth/authorize.js',
  'functions/api/agent/oauth/token.js',
  'functions/api/agent/oauth/register.js',
  'functions/api/agent/oauth/identity.js',
  'functions/api/agent/oauth/claim.js',
  'functions/api/agent/oauth/revoke.js',
  'functions/api/agent/oauth/userinfo.js',
];

for (const route of authorizationRoutes) {
  if (!existsSync(join(root, route))) {
    fail(`${route}: missing. The authorization server is built from Pages Functions.`);
  }
}

// The storage of the authorization server and its schema.
const migrationPath = join(root, 'migrations/0001_oauth.sql');
if (!existsSync(migrationPath)) {
  fail('migrations/0001_oauth.sql: missing. The authorization server needs the schema of its storage.');
} else {
  const migration = readText(migrationPath);
  for (const table of ['oauth_clients', 'oauth_codes', 'oauth_tokens', 'oauth_claims']) {
    if (!migration.includes(table)) {
      fail(`migrations/0001_oauth.sql: the table "${table}" is missing`);
    }
  }
}

// The bindings the authorization server needs have to be read from the
// project, never from a file in the repository.
const storeSource = readText(join(root, 'functions/_lib/oauth-store.js'));
if (!storeSource.includes('OAUTH_DB')) {
  fail('functions/_lib/oauth-store.js: the storage of the authorization server is not read from the OAUTH_DB binding');
}

const keysSource = readText(join(root, 'functions/_lib/oauth-keys.js'));
if (!keysSource.includes('OAUTH_SIGNING_KEY')) {
  fail('functions/_lib/oauth-keys.js: the signing key is not read from the OAUTH_SIGNING_KEY secret');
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
    for (const endpoint of ['/api/agent/oauth/authorize', '/api/agent/oauth/token', '/api/agent/oauth/register']) {
      if (!paths.includes(endpoint)) {
        fail(`openapi.json: the authorization server endpoint ${endpoint} is not documented`);
      }
    }
  } catch (err) {
    fail(`openapi.json: invalid JSON (${err.message})`);
  }
}

// --- 5. The identity provider is live --------------------------------------

/**
 * The Cloudflare Access team of this site is the identity provider behind
 * the authorization server. Its metadata has to stay reachable, because it
 * is where the user signs in.
 */
async function checkIdentityProvider() {
  const url = new URL('/.well-known/oauth-authorization-server', `https://${TEAM_DOMAIN}`);
  const response = await fetch(url, { headers: { accept: 'application/json' } });

  if (!response.ok) {
    fail(`${TEAM_DOMAIN}: identity provider metadata returned status ${response.status}`);
    return;
  }

  let metadata;
  try {
    metadata = await response.json();
  } catch (err) {
    fail(`${TEAM_DOMAIN}: identity provider metadata is not JSON (${err.message})`);
    return;
  }

  if (!metadata.authorization_endpoint || !metadata.token_endpoint) {
    fail(`${TEAM_DOMAIN}: identity provider metadata names no endpoints`);
  }
}

if (!OFFLINE) {
  try {
    await checkIdentityProvider();
  } catch (err) {
    fail(`${TEAM_DOMAIN}: identity provider metadata could not be read (${err.message})`);
  }

  // The audience tag is part of the contract between the metadata and the
  // Access application that protects the authorization endpoint.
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

// --- 6. Report -------------------------------------------------------------

if (errors.length > 0) {
  console.error('OAuth metadata validation failed:\n');
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(
  `OAuth metadata OK: resource ${document.resource}, ` +
    `authorization server ${ISSUER}, ` +
    `protected resource metadata at ${ISSUER}${METADATA_ROUTE}, ` +
    `authorization server metadata at ${ISSUER}${DISCOVERY_PATHS.join(', ')}.`,
);
