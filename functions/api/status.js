/**
 * Health endpoint for the runany.dev Posts API.
 *
 * Serves the `status` link relation advertised in the RFC 9727 API catalog
 * (functions/.well-known/catalog.json). The check is real rather than a
 * static string: it reads the published posts index through the ASSETS
 * binding and reports the number of posts it could load, so a broken or
 * missing index turns into `degraded` / HTTP 503 instead of a false "ok".
 */

export async function onRequest({ request, env }) {
  let total = null;
  let error = null;

  try {
    const indexUrl = new URL('/api/posts-index.json', request.url);
    const res = await env.ASSETS.fetch(indexUrl);

    if (!res.ok) {
      error = `posts index responded with status ${res.status}`;
    } else {
      const payload = await res.json();
      if (!Array.isArray(payload)) {
        error = 'posts index payload was not a JSON array';
      } else {
        total = payload.length;
      }
    }
  } catch (err) {
    error = 'posts index could not be read';
  }

  const healthy = error === null;

  const body = {
    status: healthy ? 'ok' : 'degraded',
    service: 'runany.dev Posts API',
    checks: {
      'posts-index': {
        status: healthy ? 'ok' : 'unavailable',
        posts: total,
      },
    },
    ...(error ? { error } : {}),
  };

  return new Response(`${JSON.stringify(body, null, 2)}\n`, {
    status: healthy ? 200 : 503,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
