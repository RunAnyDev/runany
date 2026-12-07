/**
 * RFC 9728 protected resource metadata for runany.dev.
 *
 * RFC 9728 ("OAuth 2.0 Protected Resource Metadata") describes how a client
 * discovers which authorization server can issue tokens for a resource. The
 * metadata lives at a well-known URI:
 *
 *   https://runany.dev/.well-known/oauth-protected-resource
 *
 * and, for a resource whose identifier carries a path, RFC 9728 Section 3.1
 * inserts the well-known path between the host and that path:
 *
 *   https://runany.dev/.well-known/oauth-protected-resource/api/agent/whoami
 *
 * The document is built here so both locations stay in sync, and so the
 * validator in scripts/check-oauth-metadata.mjs can check the exact bytes
 * that are served.
 *
 * Cloudflare Access is the authorization server. It publishes its own
 * authorization server metadata (RFC 8414) at
 * https://runany.cloudflareaccess.com/.well-known/oauth-authorization-server
 * and its own protected resource metadata for the paths it protects. The
 * fields it uses ("team_domain", "authentication_methods") are kept here so a
 * client that already understands that document finds the same information
 * here.
 */

import { APP_AUDIENCE, ISSUER, JWKS_URI, RESOURCE, SCOPES_SUPPORTED, TEAM_DOMAIN } from './access-tokens.js';

/** Path prefix that Cloudflare Access protects with an application token. */
export const PROTECTED_PATH_PREFIX = '/api/agent';

/**
 * Whether a path is behind the Access application.
 *
 * @param {string} path path of the resource, for example "/api/agent/whoami"
 */
export function isProtectedPath(path) {
  return path === PROTECTED_PATH_PREFIX || path.startsWith(`${PROTECTED_PATH_PREFIX}/`);
}

/**
 * Build the protected resource metadata document.
 *
 * @param {string} path path of the resource this document describes. Empty
 *   for the site root resource.
 */
export function protectedResourceMetadata(path = '') {
  const resource = path ? `${RESOURCE}${path}` : RESOURCE;
  const protectedResource = isProtectedPath(path);

  const document = {
    resource,
    authorization_servers: [ISSUER],
    scopes_supported: SCOPES_SUPPORTED,
    bearer_methods_supported: ['header'],
    jwks_uri: JWKS_URI,
    resource_name: path ? `runany.dev ${path}` : 'runany.dev',
    resource_documentation: `${RESOURCE}/auth.md`,
    team_domain: TEAM_DOMAIN,
    protected: protectedResource,
    authentication_methods: [
      {
        name: 'oauth',
        description:
          'Obtain an access token from the authorization server using an OAuth 2.0 flow and include it as a bearer token in the request. The user authenticates interactively during the authorization flow.',
        documentation: 'https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/application-token/',
      },
      {
        name: 'cloudflared',
        description:
          'Use `cloudflared access curl` to make the request to the protected resource. This will allow the user to authenticate interactively and authentication information will automatically be added to the request',
        documentation: 'https://developers.cloudflare.com/cloudflare-one/tutorials/cli/',
      },
    ],
  };

  // The site root mixes public reads with protected paths. RFC 9728 has no
  // field for that, so the protected prefix is published as an extension
  // member; clients that do not know it still get a valid document.
  if (!protectedResource) {
    document.protected_paths = [PROTECTED_PATH_PREFIX];
  }

  return document;
}

/**
 * Serialize the metadata document as an HTTP response.
 *
 * @param {Request} request incoming request
 * @param {string} path path of the resource this document describes
 */
export function metadataResponse(request, path = '') {
  const body = `${JSON.stringify(protectedResourceMetadata(path), null, 2)}\n`;

  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
    'Access-Control-Allow-Origin': '*',
  };

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  return new Response(body, { status: 200, headers });
}

export { APP_AUDIENCE, ISSUER, JWKS_URI, RESOURCE, SCOPES_SUPPORTED, TEAM_DOMAIN };
