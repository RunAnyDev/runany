/**
 * Signed fetching for the publisher scripts.
 *
 * The publisher sends requests to other sites: it reads the GitHub trending
 * page, it asks the Hacker News search API for stories and it probes a
 * product site for its social card. Those requests are automated traffic, and
 * Web Bot Auth lets the site that receives them check that they really came
 * from runany.dev instead of from somebody who copied a user agent.
 *
 * The signature is sent with the three headers of the profile:
 *
 *   Signature-Agent   points the verifier at the key directory
 *   Signature-Input   lists the covered components and the parameters
 *   Signature         holds the signature itself
 *
 * The private key is read from the WEB_BOT_AUTH_SIGNING_KEY environment
 * variable, or from ~/.runany/web-bot-auth-signing-key.pem, which is where the
 * key lives next to the key of the authorization server. When no key is
 * available the request is sent unsigned, because a missing key must not stop
 * the publisher.
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { signAgentRequest } from '../../functions/_lib/web-bot-auth.js';

const KEY_FILE = join(homedir(), '.runany', 'web-bot-auth-signing-key.pem');

/**
 * The private key of this site, if it is available.
 *
 * @returns {string | null} the key in PKCS8 PEM form
 */
export function loadSigningKey() {
  const fromEnv = process.env.WEB_BOT_AUTH_SIGNING_KEY;
  if (fromEnv) return fromEnv;

  if (existsSync(KEY_FILE)) {
    return readFileSync(KEY_FILE, 'utf8');
  }

  return null;
}

/**
 * Fetch a URL with a Web Bot Auth signature.
 *
 * @param {string} url the URL to fetch
 * @param {RequestInit} [init] the fetch options
 * @returns {Promise<Response>}
 */
export async function signedFetch(url, init = {}) {
  const headers = new Headers(init.headers || {});
  const pem = loadSigningKey();

  if (pem) {
    // The request is built without a body, because the signature only covers
    // the authority and the Signature-Agent header, and the body of the real
    // request must not be consumed before it is sent.
    const template = new Request(url, { method: init.method || 'GET', headers });
    const signed = await signAgentRequest({ pem, request: template });

    signed.forEach((value, name) => headers.set(name, value));
  }

  return fetch(url, { ...init, headers });
}
