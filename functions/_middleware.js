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
 *
 * Note on the cost of this middleware: because it sits at the root of the
 * functions directory, every HTML page request is handled by a Function
 * instead of being served straight from the asset cache. The static assets
 * (images, CSS, fonts, the Markdown twins) stay off the Function path
 * through _routes.json, so they keep their edge caching and do not count
 * against the daily Pages Functions request allowance.
 */
export async function onRequest({ request, next, env }) {
  const accept = request.headers.get('accept') || '';
  const wantsMarkdown = prefersMarkdown(accept);

  if ((request.method === 'GET' || request.method === 'HEAD') && wantsMarkdown) {
    const url = new URL(request.url);
    const twin = twinPathFor(url.pathname);

    if (twin) {
      const twinResponse = await env.ASSETS.fetch(new URL(twin, url.origin));

      if (twinResponse.ok) {
        let body = null;
        let tokenCount;

        if (request.method === 'HEAD') {
          // The body is not sent for HEAD, but the token estimate still has to
          // describe what a GET would return, so it is derived from the asset
          // size. The body is only read when the size is unknown.
          const size = Number(twinResponse.headers.get('content-length'));
          if (Number.isFinite(size) && size > 0) {
            tokenCount = Math.floor(size / 4);
          } else {
            tokenCount = Math.floor(byteLength(await twinResponse.text()) / 4);
          }
        } else {
          body = await twinResponse.text();
          tokenCount = Math.floor(byteLength(body) / 4);
        }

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
            'Access-Control-Allow-Origin': '*',
            // Match the policy declared in robots.txt.
            'Content-Signal': 'ai-train=no, search=yes, ai-input=yes',
            // Cloudflare estimates tokens as bytes / 4.
            'x-markdown-tokens': String(tokenCount),
          },
        });
      }
    }
  }

  const response = await next();

  // Only the HTML variant has a Markdown counterpart, so only the HTML
  // response has to advertise it. A JSON API response does not vary by
  // Accept and must not be fragmented into two cache entries.
  if (!wantsMarkdown && isHtml(response)) {
    return withVaryAccept(response);
  }

  return response;
}

/**
 * Decide whether the client asked for Markdown.
 *
 * The type has to be named explicitly: a wildcard Accept header (what curl
 * and many crawlers send) means "anything is fine", and HTML must stay the
 * answer for it. A quality value of 0 rejects the type outright.
 *
 * When the client names both text/markdown and text/html, the higher
 * quality wins, so an explicit preference for HTML is honoured.
 */
function prefersMarkdown(acceptHeader) {
  let markdownQuality = null;
  let htmlQuality = null;

  for (const entry of acceptHeader.split(',')) {
    const [type, ...params] = entry.trim().split(';');
    const mediaType = type.trim().toLowerCase();
    if (mediaType !== 'text/markdown' && mediaType !== 'text/html') continue;

    const quality = parseQuality(params);
    if (quality === null) continue;

    if (mediaType === 'text/markdown') {
      markdownQuality = markdownQuality === null ? quality : Math.max(markdownQuality, quality);
    } else {
      htmlQuality = htmlQuality === null ? quality : Math.max(htmlQuality, quality);
    }
  }

  if (markdownQuality === null || markdownQuality === 0) return false;
  if (htmlQuality !== null && htmlQuality > markdownQuality) return false;
  return true;
}

/**
 * Read the q parameter of a media range. A range without a q parameter has
 * quality 1; an unparsable q parameter means the range is not usable.
 */
function parseQuality(params) {
  for (const param of params) {
    const [name, value] = param.split('=');
    if (!name || name.trim().toLowerCase() !== 'q') continue;

    const quality = Number.parseFloat((value || '').trim());
    if (!Number.isFinite(quality)) return null;
    return Math.min(Math.max(quality, 0), 1);
  }
  return 1;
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

/** Whether a response carries an HTML body, which is the variant that has a
 *  Markdown counterpart. */
function isHtml(response) {
  const type = response.headers.get('content-type') || '';
  return type.toLowerCase().includes('text/html');
}

/**
 * Copy a response with `Vary: Accept` added.
 *
 * An existing Vary header is extended rather than replaced, so a response
 * that already varies on something else keeps that rule.
 *
 * Bodies of null-body statuses (204, 304) cannot be reconstructed, so those
 * responses are returned untouched.
 */
function withVaryAccept(response) {
  if (response.status === 204 || response.status === 304) return response;

  const headers = new Headers(response.headers);
  const vary = (headers.get('vary') || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  if (!vary.some((value) => value.toLowerCase() === 'accept')) {
    vary.push('Accept');
  }
  headers.set('Vary', vary.join(', '));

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
