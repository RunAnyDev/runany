/**
 * RFC 9728 protected resource metadata.
 *
 * Answers the well-known URIs of RFC 9728 Section 3:
 *
 *   https://runany.dev/.well-known/oauth-protected-resource
 *   https://runany.dev/.well-known/oauth-protected-resource/{path}
 *
 * The second form is the path rule of Section 3.1: for a resource whose
 * identifier carries a path, the well-known path is inserted between the
 * host and that path. A client that follows the `resource_metadata`
 * parameter of a 401 challenge and applies that rule lands here.
 *
 * This is a middleware rather than a route file because Cloudflare Pages
 * cannot serve a route file and a directory of the same name at the same
 * time, and the metadata has to answer both the exact path and every path
 * below it. Every other /.well-known route (the RFC 9727 API catalog, the
 * agent card) is left to its own function.
 */

import { metadataResponse } from '../_lib/protected-resource.js';

const METADATA_PATH = '/.well-known/oauth-protected-resource';

export async function onRequest({ request, next }) {
  const { pathname } = new URL(request.url);

  if (pathname === METADATA_PATH) {
    return metadataResponse(request, '');
  }

  if (pathname.startsWith(`${METADATA_PATH}/`)) {
    const path = pathname
      .slice(METADATA_PATH.length + 1)
      .split('/')
      .filter((segment) => segment.length > 0)
      .map((segment) => decodeURIComponent(segment))
      .join('/');

    return metadataResponse(request, path ? `/${path}` : '');
  }

  return next();
}
