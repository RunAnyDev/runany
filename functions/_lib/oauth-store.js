/**
 * Storage of the runany.dev authorization server.
 *
 * The authorization server keeps three kinds of state in D1: the clients
 * that agents register, the authorization codes that are waiting to be
 * exchanged, and the tokens that were issued. A fourth table holds the
 * pending registration claims of the agent registration profile.
 *
 * Codes, tokens and client secrets are never written to the database in
 * the clear. The table holds the SHA-256 hash of the value instead, so a
 * copy of the database does not hand out usable credentials, and a lookup
 * compares hashes.
 *
 * The schema lives in migrations/0001_oauth.sql.
 */

import { CODE_TTL, MAX_CLIENTS } from './oauth-config.js';

const encoder = new TextEncoder();

function database(env) {
  const db = env && env.OAUTH_DB;
  if (!db) {
    throw new Error('OAUTH_DB is not bound: the authorization server has no storage');
  }
  return db;
}

/**
 * The SHA-256 hash of a value, as a hex string.
 *
 * @param {string} value value to hash
 */
export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * A random secret, base64url encoded.
 *
 * @param {number} [bytes] number of random bytes
 */
export function randomToken(bytes = 32) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  let binary = '';
  for (const byte of buffer) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * A user code that a human can read out and type in.
 *
 * The alphabet leaves out the characters that are easy to confuse.
 */
export function randomUserCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buffer = new Uint8Array(8);
  crypto.getRandomValues(buffer);
  let code = '';
  for (const byte of buffer) code += alphabet[byte % alphabet.length];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * The number of registered clients.
 *
 * @param {object} env bindings of the Pages project
 */
export async function countClients(env) {
  const row = await database(env).prepare('SELECT COUNT(*) AS total FROM oauth_clients').first();
  return row ? Number(row.total) : 0;
}

/**
 * Store a registered client.
 *
 * @param {object} env bindings of the Pages project
 * @param {object} client client record
 */
export async function saveClient(env, client) {
  await database(env)
    .prepare(
      `INSERT INTO oauth_clients
         (client_id, client_secret_hash, client_name, redirect_uris, grant_types, response_types, token_endpoint_auth_method, scope, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      client.client_id,
      client.client_secret_hash,
      client.client_name,
      JSON.stringify(client.redirect_uris),
      JSON.stringify(client.grant_types),
      JSON.stringify(client.response_types),
      client.token_endpoint_auth_method,
      client.scope,
      client.created_at,
    )
    .run();
  return client;
}

/**
 * Read a registered client.
 *
 * @param {object} env bindings of the Pages project
 * @param {string} clientId identifier of the client
 */
export async function findClient(env, clientId) {
  const row = await database(env).prepare('SELECT * FROM oauth_clients WHERE client_id = ?').bind(clientId).first();
  if (!row) return null;

  return {
    client_id: row.client_id,
    client_secret_hash: row.client_secret_hash,
    client_name: row.client_name,
    redirect_uris: JSON.parse(row.redirect_uris),
    grant_types: JSON.parse(row.grant_types),
    response_types: JSON.parse(row.response_types),
    token_endpoint_auth_method: row.token_endpoint_auth_method,
    scope: row.scope,
    created_at: row.created_at,
  };
}

/**
 * Store an authorization code.
 *
 * @param {object} env bindings of the Pages project
 * @param {object} code code record
 */
export async function saveCode(env, code) {
  await database(env)
    .prepare(
      `INSERT INTO oauth_codes
         (code_hash, client_id, redirect_uri, scope, subject, email, code_challenge, code_challenge_method, resource, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      await sha256Hex(code.code),
      code.client_id,
      code.redirect_uri,
      code.scope,
      code.subject,
      code.email,
      code.code_challenge,
      code.code_challenge_method,
      code.resource,
      code.expires_at,
      code.created_at,
    )
    .run();
}

/**
 * Take an authorization code out of storage.
 *
 * The row is deleted by the same statement that reads it, so a code can be
 * exchanged only once.
 *
 * @param {object} env bindings of the Pages project
 * @param {string} code the code the client presents
 */
export async function consumeCode(env, code) {
  const row = await database(env)
    .prepare('DELETE FROM oauth_codes WHERE code_hash = ? RETURNING *')
    .bind(await sha256Hex(code))
    .first();

  if (!row) return null;

  return {
    client_id: row.client_id,
    redirect_uri: row.redirect_uri,
    scope: row.scope,
    subject: row.subject,
    email: row.email,
    code_challenge: row.code_challenge,
    code_challenge_method: row.code_challenge_method,
    resource: row.resource,
    expires_at: row.expires_at,
  };
}

/**
 * Store an issued token together with its refresh token.
 *
 * @param {object} env bindings of the Pages project
 * @param {object} token token record
 */
export async function saveToken(env, token) {
  await database(env)
    .prepare(
      `INSERT INTO oauth_tokens
         (token_hash, client_id, subject, email, scope, resource, refresh_token_hash, expires_at, revoked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .bind(
      await sha256Hex(token.access_token),
      token.client_id,
      token.subject,
      token.email,
      token.scope,
      token.resource,
      token.refresh_token ? await sha256Hex(token.refresh_token) : null,
      token.expires_at,
      token.created_at,
    )
    .run();
}

/**
 * Find an issued token by its refresh token.
 *
 * @param {object} env bindings of the Pages project
 * @param {string} refreshToken the refresh token the client presents
 */
export async function findTokenByRefresh(env, refreshToken) {
  const row = await database(env)
    .prepare('SELECT * FROM oauth_tokens WHERE refresh_token_hash = ? AND revoked_at IS NULL')
    .bind(await sha256Hex(refreshToken))
    .first();

  if (!row) return null;

  return {
    client_id: row.client_id,
    subject: row.subject,
    email: row.email,
    scope: row.scope,
    resource: row.resource,
    expires_at: row.expires_at,
    revoked_at: row.revoked_at,
  };
}

/**
 * Revoke an issued token.
 *
 * @param {object} env bindings of the Pages project
 * @param {string} token the token to revoke
 */
export async function revokeToken(env, token) {
  await database(env)
    .prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE token_hash = ?')
    .bind(Math.floor(Date.now() / 1000), await sha256Hex(token))
    .run();
}

/**
 * Store a pending registration claim.
 *
 * @param {object} env bindings of the Pages project
 * @param {object} claim claim record
 */
export async function saveClaim(env, claim) {
  await database(env)
    .prepare(
      `INSERT INTO oauth_claims
         (claim_hash, user_code, subject, email, scope, resource, expires_at, claimed_at, created_at)
       VALUES (?, ?, NULL, NULL, ?, ?, ?, NULL, ?)`,
    )
    .bind(
      await sha256Hex(claim.claim_token),
      claim.user_code,
      claim.scope,
      claim.resource,
      claim.expires_at,
      claim.created_at,
    )
    .run();
}

/**
 * Read a pending claim.
 *
 * @param {object} env bindings of the Pages project
 * @param {string} claimToken the claim token
 */
export async function findClaim(env, claimToken) {
  const row = await database(env).prepare('SELECT * FROM oauth_claims WHERE claim_hash = ?').bind(await sha256Hex(claimToken)).first();
  if (!row) return null;

  return {
    user_code: row.user_code,
    subject: row.subject,
    email: row.email,
    scope: row.scope,
    resource: row.resource,
    expires_at: row.expires_at,
    claimed_at: row.claimed_at,
  };
}

/**
 * Complete a claim with the identity of the user who signed in.
 *
 * @param {object} env bindings of the Pages project
 * @param {string} claimToken the claim token
 * @param {{subject: string, email: string}} identity the signed in user
 */
export async function completeClaim(env, claimToken, identity) {
  await database(env)
    .prepare('UPDATE oauth_claims SET subject = ?, email = ?, claimed_at = ? WHERE claim_hash = ?')
    .bind(identity.subject, identity.email, Math.floor(Date.now() / 1000), await sha256Hex(claimToken))
    .run();
}

/**
 * Give a pending claim a new user code.
 *
 * @param {object} env bindings of the Pages project
 * @param {string} claimToken the claim token
 * @param {string} userCode the new user code
 */
export async function refreshClaim(env, claimToken, userCode) {
  await database(env)
    .prepare('UPDATE oauth_claims SET user_code = ? WHERE claim_hash = ?')
    .bind(userCode, await sha256Hex(claimToken))
    .run();
}

/**
 * Remove the claims that nobody confirmed and that are past their lifetime.
 *
 * @param {object} env bindings of the Pages project
 */
export async function pruneClaims(env) {
  await database(env)
    .prepare('DELETE FROM oauth_claims WHERE expires_at < ?')
    .bind(Math.floor(Date.now() / 1000))
    .run();
}

/**
 * Remove the codes and tokens that are past their lifetime.
 *
 * @param {object} env bindings of the Pages project
 */
export async function prune(env) {
  const now = Math.floor(Date.now() / 1000);
  const db = database(env);
  await db.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').bind(now - CODE_TTL).run();
  await db.prepare('DELETE FROM oauth_tokens WHERE expires_at < ?').bind(now).run();
  await db.prepare('DELETE FROM oauth_claims WHERE expires_at < ?').bind(now).run();
}

export { MAX_CLIENTS };
