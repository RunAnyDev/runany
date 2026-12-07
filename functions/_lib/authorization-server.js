/**
 * Authorization server metadata for runany.dev.
 *
 * RFC 8414 ("OAuth 2.0 Authorization Server Metadata") lets a client learn
 * how to authenticate without hard-coded endpoints: the issuer, the
 * authorization endpoint, the token endpoint and the key set that signs the
 * tokens. The document is served at two well-known URIs:
 *
 *   https://runany.dev/.well-known/oauth-authorization-server   (RFC 8414)
 *   https://runany.dev/.well-known/openid-configuration          (OIDC Discovery)
 *
 * Cloudflare Access is the authorization server of this site: it issues the
 * application tokens that gate the protected paths and it publishes its own
 * metadata at
 *
 *   https://runany.cloudflareaccess.com/.well-known/oauth-authorization-server
 *
 * This module relays that document, so an agent that starts at runany.dev
 * finds the same endpoints, grants and PKCE support that the authorization
 * server itself reports. The relayed document is fetched live and cached; the
 * snapshot below is the fallback that keeps the endpoint answering when
 * Cloudflare cannot be reached.
 *
 * The relayed document keeps the issuer of the authorization server
 * (https://runany.cloudflareaccess.com) and not the origin that serves it.
 * That issuer is the one carried in the "iss" claim of every issued token,
 * and a client that compares the two — the mix-up protection RFC 8414
 * Section 6.3 asks for — has to find them equal.
 *
 * The OpenID Connect path carries the same document. Cloudflare publishes the
 * same way for its own team domain, where the OpenID Connect discovery
 * document is a subset of the authorization server metadata. This site is an
 * OAuth 2.0 authorization server that issues bearer tokens rather than ID
 * tokens, so it publishes the OAuth metadata at both URIs.
 *
 * Nothing in this file is a secret: it holds public endpoints only.
 */

import { ISSUER, JWKS_URI } from './access-tokens.js';

/** Well-known URI where the authorization server publishes its own metadata. */
export const AS_METADATA_URL = `${ISSUER}/.well-known/oauth-authorization-server`;

/** The well-known URIs on runany.dev that serve the document. */
export const DISCOVERY_PATHS = [
  '/.well-known/oauth-authorization-server',
  '/.well-known/openid-configuration',
];

/**
 * Snapshot of the authorization server metadata.
 *
 * This is the document Cloudflare Access publishes at AS_METADATA_URL, with
 * the key set added — the authorization server metadata does not carry a
 * "jwks_uri" member, while the OpenID Connect discovery document of the same
 * server does. The snapshot is the fallback when the live document cannot be
 * fetched, so it has to carry the same values as the live one.
 */
const SNAPSHOT = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/cdn-cgi/access/oauth/authorization`,
  token_endpoint: `${ISSUER}/cdn-cgi/access/oauth/token`,
  jwks_uri: JWKS_URI,
  response_types_supported: ['code'],
  response_modes_supported: ['query'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
  revocation_endpoint: `${ISSUER}/cdn-cgi/access/oauth/revoke`,
  registration_endpoint: `${ISSUER}/cdn-cgi/access/oauth/registration`,
  code_challenge_methods_supported: ['S256'],
  service_documentation:
    'https://developers.cloudflare.com/cloudflare-one/access-controls/authenticate-agents/',
};

/** How long a fetched document is reused before it is fetched again. */
const CACHE_TTL_MS = 60 * 60 * 1000;

/** How long the fallback is used after a failed fetch before trying again. */
const FAILURE_TTL_MS = 60 * 1000;

let cache = null;

/**
 * The metadata document, as a plain object.
 *
 * @param {{live?: boolean}} [options] `live` (default true) fetches the
 *   document from the authorization server. With `live: false` the snapshot
 *   is returned, which is what the offline checks use.
 */
export async function authorizationServerMetadata(options = {}) {
  const live = options.live !== false;

  if (!live) {
    return { ...SNAPSHOT };
  }

  const now = Date.now();
  if (cache) {
    const ttl = cache.fallback ? FAILURE_TTL_MS : CACHE_TTL_MS;
    if (now - cache.fetchedAt < ttl) return { ...cache.document };
  }

  try {
    const response = await fetch(AS_METADATA_URL, { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`status ${response.status}`);

    const document = await response.json();

    // RFC 8414 Section 6.3: the issuer identifier of the metadata has to be
    // the issuer of the tokens. A document that names another issuer is not
    // relayed, because a client would then send its credentials somewhere
    // else than where the tokens are accepted.
    if (document.issuer !== ISSUER) {
      throw new Error(`unexpected issuer "${document.issuer}"`);
    }

    const merged = {
      ...document,
      jwks_uri: JWKS_URI,
      service_documentation: SNAPSHOT.service_documentation,
    };

    cache = { fetchedAt: now, document: merged, fallback: false };
    return { ...merged };
  } catch {
    // The fallback keeps the well-known URI answering. The document it
    // carries is the verified one, so a client still reaches the same
    // authorization server.
    cache = { fetchedAt: now, document: { ...SNAPSHOT }, fallback: true };
    return { ...SNAPSHOT };
  }
}

/**
 * Serialize the metadata document as an HTTP response.
 *
 * @param {Request} request incoming request
 */
export async function authorizationServerResponse(request) {
  const document = await authorizationServerMetadata();

  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
    'Access-Control-Allow-Origin': '*',
  };

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  return new Response(`${JSON.stringify(document, null, 2)}\n`, { status: 200, headers });
}

export { ISSUER, JWKS_URI, SNAPSHOT };
