/**
 * Configuration of the runany.dev authorization server.
 *
 * runany.dev is its own OAuth 2.0 authorization server. It issues the
 * access tokens that the protected paths under /api/agent accept, and it
 * publishes the metadata of RFC 8414 that tells a client where to get
 * them:
 *
 *   https://runany.dev/.well-known/oauth-authorization-server
 *   https://runany.dev/.well-known/openid-configuration
 *
 * Cloudflare Access is the identity provider behind it. The user signs in
 * against the Access team of this site, and the authorization server
 * exchanges that authenticated session for a token of its own.
 *
 * Nothing in this file is a secret: it holds public URLs, identifiers and
 * lifetimes.
 */

/** The origin of the site. */
export const ORIGIN = 'https://runany.dev';

/** Issuer identifier of the authorization server (the "iss" claim). */
export const ISSUER = ORIGIN;

/** Where the authorization server publishes its own metadata (RFC 8414). */
export const AS_METADATA_URL = `${ISSUER}/.well-known/oauth-authorization-server`;

/** The well-known URIs on runany.dev that serve the metadata. */
export const DISCOVERY_PATHS = [
  '/.well-known/oauth-authorization-server',
  '/.well-known/openid-configuration',
];

/** Interactive endpoint: the user signs in here. */
export const AUTHORIZATION_ENDPOINT = `${ISSUER}/api/agent/oauth/authorize`;

/** Token endpoint (RFC 6749 Section 3.2). */
export const TOKEN_ENDPOINT = `${ISSUER}/api/agent/oauth/token`;

/** Key set that signs the tokens (RFC 7517). */
export const JWKS_URI = `${ISSUER}/.well-known/jwks.json`;

/** Dynamic client registration (RFC 7591). */
export const REGISTRATION_ENDPOINT = `${ISSUER}/api/agent/oauth/register`;

/** Token revocation (RFC 7009). */
export const REVOCATION_ENDPOINT = `${ISSUER}/api/agent/oauth/revoke`;

/** User information (OpenID Connect Core Section 5.3). */
export const USERINFO_ENDPOINT = `${ISSUER}/api/agent/oauth/userinfo`;

/** Start of a registration ceremony (the auth.md agent registration profile). */
export const IDENTITY_ENDPOINT = `${ISSUER}/api/agent/oauth/identity`;

/** Claim ceremony of a registration (the auth.md agent registration profile). */
export const CLAIM_ENDPOINT = `${ISSUER}/api/agent/oauth/claim`;

/** The agent registration and authentication document of this site. */
export const SKILL_URI = `${ISSUER}/auth.md`;

/** The resource the tokens of this site are issued for. */
export const RESOURCE = `${ISSUER}/api/agent`;

/** The resource identifier of the whole site, accepted as an audience too. */
export const SITE_RESOURCE = ISSUER;

/** Scopes the authorization server understands. */
export const SCOPES_SUPPORTED = ['openid', 'email', 'profile', 'offline_access'];

/** Lifetime of an access token, in seconds. */
export const ACCESS_TOKEN_TTL = 3600;

/** Lifetime of a refresh token, in seconds. */
export const REFRESH_TOKEN_TTL = 60 * 60 * 24 * 30;

/** Lifetime of an authorization code, in seconds. */
export const CODE_TTL = 60;

/** Lifetime of a pending registration claim, in seconds. */
export const CLAIM_TTL = 600;

/** Maximum number of registered clients. */
export const MAX_CLIENTS = 200;
