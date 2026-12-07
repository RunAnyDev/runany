/**
 * Content negotiation for AI agents.
 *
 * Cloudflare's own "Markdown for Agents" edge converter is only available on
 * Pro/Business/Enterprise plans (on the Free plan the zone setting answers
 * "Not allowed to edit zone setting content_converter"), so this project
 * publishes a Markdown twin of every page at build time (see
 * scripts/generate-agent-markdown.mjs) and serves it here when a client asks
 * for it:
 *
 *   GET /blog/gomodel/                         -> HTML  (the default)
 *   GET /blog/gomodel/    Accept: text/markdown -> Markdown twin
 *
 * The twins live next to their HTML source (dist/blog/gomodel/index.md), so
 * the Markdown URL mirrors the page URL, matching the llms.txt proposal (v2).
 * A twin is also reachable directly at its own URL.
 *
 * Everything else falls through to the static asset unchanged, which keeps
 * the existing _redirects rules and _headers file in charge of those routes.
 */
export async function onRequest({ request, next, env }) {
  const accept = request.headers.get('accept') || '';
  const wantsMarkdown = /\btext\/markdown\b/i.test(accept);

  if ((request.method === 'GET' || request.method === 'HEAD') && wantsMarkdown) {
    const url = new URL(request.url);
    const twin = twinPathFor(url.pathname);

    if (twin) {
      const response = await env.ASSETS.fetch(new URL(twin, url.origin));

      if (response.ok) {
        const body = request.method === 'HEAD' ? null : await response.text();

        return new Response(body, {
          status: 200,
          headers: {
            'Content-Type': 'text/markdown; charset=utf-8',
            // Caches must keep the Markdown and HTML variants apart, otherwise
            // a cached Markdown body can be served to a browser.
            'Vary': 'Accept',
            'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
            'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'strict-origin-when-cross-origin',
            // Match the policy declared in robots.txt.
            'Content-Signal': 'ai-train=no, search=yes, ai-input=yes',
            // Cloudflare estimates tokens as bytes / 4.
            'x-markdown-tokens': String(Math.floor(byteLength(body) / 4)),
          },
        });
      }
    }
  }

  const response = await next();

  // The HTML variant also has to advertise that a Markdown variant exists,
  // otherwise a cache may hand the Markdown body to a browser.
  if (!wantsMarkdown && !response.headers.has('Vary')) {
    return withVaryAccept(response);
  }

  return response;
}

/**
 * Map a page URL to the path of its Markdown twin.
 *
 *   "/"              -> "/index.md"             (dist/index.md)
 *   "/blog/gomodel/" -> "/blog/gomodel/index.md"
 *
 * Only URLs that look like page routes are mapped. A request for an asset
 * ("/logo.svg") or for a non-page route ("/api/posts") has no twin and must
 * fall through to the static asset or to its own Function.
 */
function twinPathFor(pathname) {
  if (!pathname.endsWith('/')) return null;
  const base = pathname.slice(0, -1);
  return `${base}/index.md`;
}

/**
 * Copy a response with `Vary: Accept` added.
 *
 * Bodies of null-body statuses (204, 304) cannot be reconstructed, so those
 * responses are returned untouched.
 */
function withVaryAccept(response) {
  if (response.status === 204 || response.status === 304) return response;

  const headers = new Headers(response.headers);
  headers.set('Vary', 'Accept');

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Byte length of a string, which is what Cloudflare's token estimate uses. */
function byteLength(text) {
  return text ? new TextEncoder().encode(text).length : 0;
}
