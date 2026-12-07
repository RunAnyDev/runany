#!/usr/bin/env node
/**
 * Validates the RFC 9727 API catalog and the resources it points at.
 *
 * RFC 9727 Section 5.4 ("Monitoring and Maintenance") asks publishers to run
 * automated checks for syntax errors in the API catalog and to lint business
 * rules such as duplicate entries. This script is that check:
 *
 *   1. functions/.well-known/catalog.json parses and has a non-empty
 *      "linkset" array.
 *   2. Every entry has an absolute https "anchor" and the service-desc,
 *      service-doc and status link relations.
 *   3. Every href is an absolute https URL on the site's own origin.
 *   4. Anchors are unique.
 *   5. Every path referenced by the catalog is a route this repo actually
 *      serves (derived from the Astro pages, the Pages Functions and the
 *      static assets under apps/web/public).
 *   6. Every anchor is documented in the OpenAPI specification, and that
 *      specification is valid OpenAPI 3.x JSON.
 *
 * Run with: node scripts/check-api-catalog.mjs
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path, { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const CATALOG_PATH = join(root, 'functions/.well-known/catalog.json');
const OPENAPI_PATH = join(root, 'apps/web/public/api/openapi.json');
const WEB_PAGES_DIR = join(root, 'apps/web/src/pages');
const WEB_PUBLIC_DIR = join(root, 'apps/web/public');
const FUNCTIONS_DIR = join(root, 'functions');

const ORIGIN = 'https://runany.dev';
const REQUIRED_RELATIONS = ['service-desc', 'service-doc', 'status'];

const errors = [];

function fail(message) {
  errors.push(message);
}

function readJson(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch (err) {
    fail(`${filePath}: invalid JSON (${err.message})`);
    return null;
  }
}

function walk(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/**
 * Routes served by the Astro build (apps/web/src/pages).
 * `posts/[page].json.ts` becomes /api/posts/{page}.json and `docs.astro`
 * becomes /api/docs/ (the site uses trailingSlash: 'always').
 */
function astroRoutes() {
  const routes = new Set();
  for (const file of walk(WEB_PAGES_DIR)) {
    if (!/\.(astro|ts|js|md|mdx)$/.test(file)) continue;
    const rel = path.relative(WEB_PAGES_DIR, file).split(path.sep).join('/');
    if (rel.startsWith('_')) continue;

    let route = rel.replace(/\.(astro|ts|js|md|mdx)$/, '');
    // Only the final extension is a content type; `posts-index.json.ts` keeps
    // its `.json`, while `[page].json.ts` becomes `{page}.json`.
    route = route.replace(/\[([^\]]+)\]/g, '{$1}');

    route = `/${route.replace(/^\/+/, '')}`;
    if (route.endsWith('/index')) route = route.slice(0, -'/index'.length);
    if (!route.endsWith('.json') && !route.endsWith('.xml') && !route.endsWith('.txt')) {
      route = `${route}/`;
    }
    routes.add(route);
  }
  return routes;
}

/** Routes served by Cloudflare Pages Functions (functions/**). */
function functionRoutes() {
  const routes = new Set();
  for (const file of walk(FUNCTIONS_DIR)) {
    if (!/\.(js|mjs|ts|mts)$/.test(file)) continue;
    const rel = path.relative(FUNCTIONS_DIR, file).split(path.sep).join('/');
    if (rel.startsWith('_')) continue;
    let route = rel.replace(/\.(js|mjs|ts|mts)$/, '');
    route = route.replace(/\[([^\]]+)\]/g, '{$1}');
    route = `/${route.replace(/^\/+/, '')}`;
    routes.add(route);
  }
  return routes;
}

/** Static files served straight from apps/web/public. */
function publicRoutes() {
  const routes = new Set();
  for (const file of walk(WEB_PUBLIC_DIR)) {
    const rel = path.relative(WEB_PUBLIC_DIR, file).split(path.sep).join('/');
    routes.add(`/${rel}`);
  }
  return routes;
}

// --- 1. Load the catalog ---------------------------------------------------

const catalog = readJson(CATALOG_PATH);
if (catalog) {
  if (!Array.isArray(catalog.linkset)) {
    fail('catalog.json: "linkset" must be an array');
  } else if (catalog.linkset.length === 0) {
    fail('catalog.json: "linkset" is empty');
  } else {
    const knownRoutes = new Set([...astroRoutes(), ...functionRoutes(), ...publicRoutes()]);
    const seenAnchors = new Set();

    for (const [index, entry] of catalog.linkset.entries()) {
      const where = `catalog.json linkset[${index}]`;

      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        fail(`${where}: must be an object`);
        continue;
      }

      if (typeof entry.anchor !== 'string' || !entry.anchor) {
        fail(`${where}: missing "anchor"`);
      } else {
        if (!entry.anchor.startsWith(`${ORIGIN}/`)) {
          fail(`${where}: anchor "${entry.anchor}" is not an absolute URL on ${ORIGIN}`);
        }
        if (seenAnchors.has(entry.anchor)) {
          fail(`${where}: duplicate anchor "${entry.anchor}"`);
        }
        seenAnchors.add(entry.anchor);
      }

      for (const relation of REQUIRED_RELATIONS) {
        const links = entry[relation];
        if (!Array.isArray(links) || links.length === 0) {
          fail(`${where}: missing or empty "${relation}" relation`);
          continue;
        }
        for (const link of links) {
          if (!link || typeof link.href !== 'string' || !link.href) {
            fail(`${where}: "${relation}" entry is missing an "href"`);
            continue;
          }
          if (!link.href.startsWith(`${ORIGIN}/`)) {
            fail(`${where}: "${relation}" href "${link.href}" is not an absolute URL on ${ORIGIN}`);
            continue;
          }
          const routePath = new URL(link.href).pathname;
          if (!knownRoutes.has(routePath)) {
            fail(`${where}: "${relation}" href "${link.href}" points at ${routePath}, which this repo does not serve`);
          }
        }
      }
    }
  }
}

// --- 2. Load and check the OpenAPI specification ---------------------------

const openapi = readJson(OPENAPI_PATH);
if (openapi) {
  if (typeof openapi.openapi !== 'string' || !/^3\./.test(openapi.openapi)) {
    fail('openapi.json: missing or unsupported "openapi" version (expected 3.x)');
  }
  if (!openapi.info?.title || !openapi.info?.version) {
    fail('openapi.json: "info.title" and "info.version" are required');
  }
  if (!openapi.paths || typeof openapi.paths !== 'object' || Object.keys(openapi.paths).length === 0) {
    fail('openapi.json: "paths" must be a non-empty object');
  } else if (catalog?.linkset?.length) {
    for (const entry of catalog.linkset) {
      if (typeof entry.anchor !== 'string') continue;
      const anchorPath = new URL(entry.anchor).pathname;
      if (!Object.prototype.hasOwnProperty.call(openapi.paths, anchorPath)) {
        fail(`openapi.json: catalog anchor "${anchorPath}" is not documented in the specification`);
      }
    }
  }
}

// --- 3. Report -------------------------------------------------------------

if (errors.length > 0) {
  console.error('API catalog validation failed:\n');
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(
  `API catalog OK: ${catalog.linkset.length} linkset entr${catalog.linkset.length === 1 ? 'y' : 'ies'}, ` +
    `${Object.keys(openapi.paths).length} OpenAPI paths, ${REQUIRED_RELATIONS.join('/')} relations present.`,
);
