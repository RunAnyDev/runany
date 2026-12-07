/**
 * Small HTTP helpers for the authorization server.
 *
 * The endpoints of the authorization server answer with JSON and with the
 * status codes RFC 6749 asks for. A token response must not be cached, and
 * an error response must carry the error codes of RFC 6749 Section 5.2.
 */

/**
 * A JSON response.
 *
 * @param {unknown} body the body of the response
 * @param {{status?: number, headers?: Record<string, string>}} [options]
 */
export function json(body, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('Access-Control-Allow-Origin', '*');

  return new Response(`${JSON.stringify(body, null, 2)}\n`, { status: options.status || 200, headers });
}

/**
 * An error response that follows RFC 6749 Section 5.2.
 *
 * @param {string} code error code
 * @param {string} [description] human readable description
 * @param {{status?: number, headers?: Record<string, string>}} [options]
 */
export function error(code, description, options = {}) {
  const body = { error: code };
  if (description) body.error_description = description;

  const headers = new Headers(options.headers || {});
  headers.set('Cache-Control', 'no-store');
  headers.set('Access-Control-Allow-Origin', '*');

  return new Response(`${JSON.stringify(body, null, 2)}\n`, {
    status: options.status || 400,
    headers,
  });
}

/**
 * Read a request body as a form or as JSON.
 *
 * The token endpoint takes form encoded bodies, the registration endpoint
 * takes JSON. Both are accepted everywhere, so a client that sends the
 * wrong one still gets a useful answer.
 *
 * @param {Request} request incoming request
 */
export async function readBody(request) {
  const type = (request.headers.get('content-type') || '').toLowerCase();

  if (type.includes('application/x-www-form-urlencoded')) {
    const form = new URLSearchParams(await request.text());
    return Object.fromEntries(form.entries());
  }

  if (type.includes('application/json')) {
    try {
      const parsed = await request.json();
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  // No content type: try both, form first.
  const text = await request.text();
  if (!text) return {};

  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return Object.fromEntries(new URLSearchParams(text).entries());
  }
}

/**
 * The value of the "authorization" header, without the scheme.
 *
 * @param {Request} request incoming request
 */
export function bearerValue(request) {
  const header = request.headers.get('authorization');
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}
