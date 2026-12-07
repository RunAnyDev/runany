/**
 * Authorization server metadata of runany.dev.
 *
 * RFC 8414 ("OAuth 2.0 Authorization Server Metadata") lets a client learn
 * how to authenticate without hard-coded endpoints: the issuer, the
 * authorization endpoint, the token endpoint and the key set that signs the
 * tokens. The document is served at two well-known URIs:
 *
 *   https://runany.dev/.well-known/oauth-authorization-server   (RFC 8414)
 *   https://runany.dev/.well-known/openid-configuration          (OIDC Discovery)
 *
 * runany.dev is the authorization server of this site. It issues the access
 * tokens that the protected paths under /api/agent accept, and it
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
 * The document carries an "agent_auth" block, the profile of agent
 * registration that auth.md describes. It points at the endpoints a client
 * registers at, starts a registration at, and completes a claim at.
 *
 * Nothing in this file is a secret: it holds public endpoints only.
 */

import {
  AS_METADATA_URL,
  AUTHORIZATION_ENDPOINT,
  CLAIM_ENDPOINT,
  DISCOVERY_PATHS,
  IDENTITY_ENDPOINT,
  ISSUER,
  JWKS_URI,
  REGISTRATION_ENDPOINT,
  REVOCATION_ENDPOINT,
  SCOPES_SUPPORTED,
  SKILL_URI,
  TOKEN_ENDPOINT,
  USERINFO_ENDPOINT,
} from './oauth-config.js';

/** The grant of the claim ceremony of the agent registration profile. */
const CLAIM_GRANT = 'urn:workos:agent-auth:grant-type:claim';

/** The grant that exchanges an identity assertion for an access token. */
const ASSERTION_GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';

/**
 * The authorization server metadata document.
 */
export function authorizationServerMetadata() {
  return {
    issuer: ISSUER,
    authorization_endpoint: AUTHORIZATION_ENDPOINT,
    token_endpoint: TOKEN_ENDPOINT,
    jwks_uri: JWKS_URI,
    registration_endpoint: REGISTRATION_ENDPOINT,
    revocation_endpoint: REVOCATION_ENDPOINT,
    userinfo_endpoint: USERINFO_ENDPOINT,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: [
      'authorization_code',
      'refresh_token',
      CLAIM_GRANT,
      ASSERTION_GRANT,
    ],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: SCOPES_SUPPORTED,
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
    claims_supported: ['sub', 'email', 'email_verified', 'aud', 'exp', 'iat', 'nbf', 'scope', 'client_id'],
    service_documentation: SKILL_URI,

    // The profile of agent registration of auth.md. The agent registers
    // itself, a user claims the registration by signing in, and the claim
    // is exchanged for a token.
    agent_auth: {
      skill: SKILL_URI,
      register_uri: REGISTRATION_ENDPOINT,
      identity_endpoint: IDENTITY_ENDPOINT,
      claim_endpoint: CLAIM_ENDPOINT,
      identity_types_supported: ['service_auth', 'anonymous'],
    },
  };
}

/**
 * Serialize the metadata document as an HTTP response.
 *
 * @param {Request} request incoming request
 */
export function authorizationServerResponse(request) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
    'Access-Control-Allow-Origin': '*',
  };

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  return new Response(`${JSON.stringify(authorizationServerMetadata(), null, 2)}\n`, { status: 200, headers });
}

export {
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
};
