/**
 * Agent Skills discovery (Agent Skills Discovery RFC v0.2.0).
 *
 * Serves the discovery index and the skill artifacts of the subtree:
 *
 *   https://runany.dev/.well-known/agent-skills/index.json
 *   https://runany.dev/.well-known/agent-skills/<name>/SKILL.md
 *   https://runany.dev/.well-known/agent-skills/<name>.tar.gz
 *
 * Why a Pages Function instead of plain files in apps/web/public:
 *   - The RFC requires the index to be served as "application/json" and the
 *     SKILL.md files as "text/markdown" or "text/plain". The Pages asset
 *     server derives the media type from the file extension, which is right
 *     for these two names but not for every artifact a skill may ship, so
 *     the media types are set explicitly here.
 *   - The RFC asks for a Cache-Control policy and for CORS headers on the
 *     skills, and a per-response header is easier to keep correct than a
 *     matching set of _headers rules.
 *
 * The artifacts themselves are static files in the build output. They are
 * written by scripts/generate-agent-skills.mjs, which also writes the index
 * that lists their SHA-256 digests, so the bytes served here are exactly the
 * bytes the digest was computed from.
 *
 * The route file is named [[path]].js because Cloudflare Pages matches a
 * double bracket against any depth of path below it, and hands the matched
 * segments over as an array.
 *
 * The SKILL.md artifacts are answered by the Pages asset server instead of
 * this function: the "/*.md" pattern in apps/web/public/_routes.json keeps
 * every Markdown file off the Functions path, and the asset server already
 * answers them with "text/markdown; charset=utf-8". The index and the
 * archives come through here.
 */

/** The public path of the discovery subtree. */
const PUBLIC_PREFIX = '/.well-known/agent-skills';

/**
 * Media types by file extension. The entries the RFC names come first; the
 * rest cover the file kinds a skill may bundle in references/ or assets/.
 * Scripts are served as plain text: the RFC expects clients not to execute
 * bundled code without an explicit approval.
 */
const CONTENT_TYPES = [
  ['.tar.gz', 'application/gzip'],
  ['.zip', 'application/zip'],
  ['.json', 'application/json; charset=utf-8'],
  ['.md', 'text/markdown; charset=utf-8'],
  ['.markdown', 'text/markdown; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.csv', 'text/csv; charset=utf-8'],
  ['.yaml', 'text/yaml; charset=utf-8'],
  ['.yml', 'text/yaml; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/plain; charset=utf-8'],
  ['.js', 'text/plain; charset=utf-8'],
  ['.mjs', 'text/plain; charset=utf-8'],
  ['.py', 'text/plain; charset=utf-8'],
  ['.sh', 'text/plain; charset=utf-8'],
  ['.toml', 'text/plain; charset=utf-8'],
];

export async function onRequest({ request, env, params }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
      status: 405,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Allow: 'GET, HEAD',
      },
    });
  }

  const segments = pathSegments(params.path);

  // A request for the directory itself answers with the index, so the
  // subtree is usable without knowing the file name of the index.
  if (segments.length === 0) segments.push('index.json');

  if (!segments.every(isSafeSegment)) {
    return notFound();
  }

  const assetPath = `${PUBLIC_PREFIX}/${segments.join('/')}`;
  const asset = await env.ASSETS.fetch(new URL(assetPath, request.url));

  if (!asset.ok) {
    return notFound();
  }

  const headers = new Headers({
    'Content-Type': contentTypeFor(segments[segments.length - 1]),
    'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
  });

  // The asset server already knows the ETag of the file, so the client can
  // revalidate with a conditional request.
  const etag = asset.headers.get('etag');
  if (etag) headers.set('ETag', etag);

  if (request.method === 'HEAD') {
    const length = asset.headers.get('content-length');
    if (length) headers.set('Content-Length', length);
    return new Response(null, { status: 200, headers });
  }

  const body = await asset.arrayBuffer();
  headers.set('Content-Length', String(body.byteLength));

  return new Response(body, { status: 200, headers });
}

/**
 * Split the catch-all route parameter into path segments.
 *
 * Cloudflare Pages hands a splat parameter over as an array of segments. The
 * string case is handled too so the function keeps working if the parameter
 * is ever passed as a raw path.
 */
function pathSegments(value) {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (typeof value === 'string') return value.split('/').filter(Boolean);
  return [];
}

/**
 * Reject anything that could escape the skills directory. Path traversal
 * sequences, absolute paths and empty segments never belong to a skill.
 */
function isSafeSegment(segment) {
  if (!segment || segment === '.' || segment === '..') return false;
  if (segment.includes('/') || segment.includes('\\')) return false;
  if (segment.includes('\0')) return false;
  return true;
}

/** The media type of an artifact, chosen by its file name. */
function contentTypeFor(fileName) {
  const lower = fileName.toLowerCase();
  for (const [extension, type] of CONTENT_TYPES) {
    if (lower.endsWith(extension)) return type;
  }
  return 'application/octet-stream';
}

/** The RFC asks for a 404 for skills or files that do not exist. */
function notFound() {
  return new Response(JSON.stringify({ error: 'Not Found' }), {
    status: 404,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=60',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
