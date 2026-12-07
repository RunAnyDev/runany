#!/usr/bin/env node
/**
 * Validates the A2A Agent Card published at /.well-known/agent-card.json.
 *
 * The card is a promise to other agents: it names an endpoint, lists
 * capabilities and advertises skills. This script checks that the promise
 * matches the code in this repository, so a stale URL or a skill the A2A
 * endpoint never implemented cannot ship unnoticed.
 *
 *   1. functions/.well-known/agent-card.data.json parses and carries the
 *      fields the A2A specification marks REQUIRED (name, description,
 *      version, supportedInterfaces, capabilities, defaultInputModes,
 *      defaultOutputModes, skills).
 *   2. Every supported interface declares an absolute https URL on the
 *      site's own origin, a protocol binding and a protocol version.
 *   3. Every URL the card points at is a route this repo actually serves
 *      (Astro pages, Pages Functions or static assets).
 *   4. The interface URL is served by a Pages Function, because a static
 *      file cannot answer the JSON-RPC calls the card advertises.
 *   5. The skill ids in the card are exactly the skills the A2A endpoint
 *      implements.
 *   6. Skill ids are unique and kebab-case, and every skill carries an id,
 *      a name, a description and at least one tag.
 *
 * Run with: node scripts/check-agent-card.mjs
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path, { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const CARD_PATH = join(root, 'functions/.well-known/agent-card.data.json');
const A2A_FUNCTION_PATH = join(root, 'functions/a2a/v1.js');
const WEB_PAGES_DIR = join(root, 'apps/web/src/pages');
const WEB_PUBLIC_DIR = join(root, 'apps/web/public');
const FUNCTIONS_DIR = join(root, 'functions');

const ORIGIN = 'https://runany.dev';
const PROTOCOL_BINDINGS = ['JSONRPC', 'GRPC', 'HTTP+JSON'];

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
 */
function astroRoutes() {
  const routes = new Set();
  for (const file of walk(WEB_PAGES_DIR)) {
    if (!/\.(astro|ts|js|md|mdx)$/.test(file)) continue;
    const rel = path.relative(WEB_PAGES_DIR, file).split(path.sep).join('/');
    if (rel.startsWith('_')) continue;

    let route = rel.replace(/\.(astro|ts|js|md|mdx)$/, '');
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

/**
 * Routes served by Cloudflare Pages Functions (functions/**).
 */
function functionRoutes() {
  const routes = new Set();
  for (const file of walk(FUNCTIONS_DIR)) {
    if (!/\.(js|mjs|ts|mts)$/.test(file)) continue;
    const rel = path.relative(FUNCTIONS_DIR, file).split(path.sep).join('/');
    if (rel.startsWith('_')) continue;
    let route = rel.replace(/\.(js|mjs|ts|mts)$/, '');
    route = route.replace(/\[([^\]]+)\]/g, '{$1}');
    routes.add(`/${route.replace(/^\/+/, '')}`);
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

/**
 * The skills the A2A endpoint implements, read from its source so the card
 * and the endpoint cannot drift apart.
 */
function implementedSkills() {
  if (!existsSync(A2A_FUNCTION_PATH)) {
    fail(`${A2A_FUNCTION_PATH}: missing, the Agent Card has no endpoint to point at`);
    return null;
  }

  const source = readFileSync(A2A_FUNCTION_PATH, 'utf-8');
  const match = source.match(/const SKILLS\s*=\s*\[([^\]]*)\]/);

  if (!match) {
    fail(`${A2A_FUNCTION_PATH}: could not find the SKILLS array`);
    return null;
  }

  return [...match[1].matchAll(/'([^']+)'/g)].map((entry) => entry[1]);
}

/**
 * Check that a card URL is an absolute https URL on the site's own origin
 * and that this repo serves it.
 */
function checkCardUrl(value, label, knownRoutes) {
  if (typeof value !== 'string' || !value) {
    fail(`${label}: missing`);
    return;
  }

  if (!value.startsWith(`${ORIGIN}/`) && value !== `${ORIGIN}/`) {
    fail(`${label}: "${value}" is not an absolute URL on ${ORIGIN}`);
    return;
  }

  const routePath = new URL(value).pathname;

  if (!knownRoutes.has(routePath)) {
    fail(`${label}: "${value}" points at ${routePath}, which this repo does not serve`);
  }
}

// --- 1. Load the card -----------------------------------------------------

const card = readJson(CARD_PATH);

if (card) {
  const knownRoutes = new Set([...astroRoutes(), ...functionRoutes(), ...publicRoutes()]);
  const functionRouteSet = functionRoutes();

  // The A2A specification registers the agent-card.json well-known URI
  // (Section 14.3), and the discovery scanners look for exactly that path.
  const cardRoute = '/.well-known/agent-card.json';

  if (!functionRouteSet.has(cardRoute)) {
    fail(`agent card: ${cardRoute} is not served by a Pages Function in this repo`);
  } else if (!knownRoutes.has(cardRoute)) {
    fail(`agent card: ${cardRoute} is not a route this repo serves`);
  }

  for (const field of ['name', 'description', 'version']) {
    if (typeof card[field] !== 'string' || !card[field].trim()) {
      fail(`agent card: "${field}" is required and must be a non-empty string`);
    }
  }

  if (!Array.isArray(card.supportedInterfaces) || card.supportedInterfaces.length === 0) {
    fail('agent card: "supportedInterfaces" is required and must be a non-empty array');
  } else {
    card.supportedInterfaces.forEach((entry, index) => {
      const where = `agent card: supportedInterfaces[${index}]`;

      if (!entry || typeof entry !== 'object') {
        fail(`${where}: must be an object`);
        return;
      }

      if (typeof entry.url !== 'string' || !entry.url) {
        fail(`${where}: missing "url"`);
      } else {
        if (!entry.url.startsWith(`${ORIGIN}/`)) {
          fail(`${where}: url "${entry.url}" is not an absolute URL on ${ORIGIN}`);
        } else {
          const routePath = new URL(entry.url).pathname;

          if (!knownRoutes.has(routePath)) {
            fail(`${where}: url "${entry.url}" points at ${routePath}, which this repo does not serve`);
          } else if (!functionRouteSet.has(routePath)) {
            fail(
              `${where}: url "${entry.url}" is not served by a Pages Function, but the card advertises it as an agent transport`,
            );
          }
        }
      }

      if (typeof entry.protocolBinding !== 'string' || !entry.protocolBinding) {
        fail(`${where}: missing "protocolBinding"`);
      } else if (!PROTOCOL_BINDINGS.includes(entry.protocolBinding)) {
        fail(
          `${where}: protocolBinding "${entry.protocolBinding}" is not one of ${PROTOCOL_BINDINGS.join(', ')}`,
        );
      }

      if (typeof entry.protocolVersion !== 'string' || !entry.protocolVersion) {
        fail(`${where}: missing "protocolVersion"`);
      } else if (!/^\d+\.\d+$/.test(entry.protocolVersion)) {
        fail(`${where}: protocolVersion "${entry.protocolVersion}" must be in "Major.Minor" form`);
      }
    });
  }

  if (!card.capabilities || typeof card.capabilities !== 'object' || Array.isArray(card.capabilities)) {
    fail('agent card: "capabilities" is required and must be an object');
  } else {
    for (const flag of ['streaming', 'pushNotifications', 'extendedAgentCard']) {
      if (flag in card.capabilities && typeof card.capabilities[flag] !== 'boolean') {
        fail(`agent card: capabilities.${flag} must be a boolean`);
      }
    }
  }

  for (const field of ['defaultInputModes', 'defaultOutputModes']) {
    const value = card[field];

    if (!Array.isArray(value) || value.length === 0) {
      fail(`agent card: "${field}" is required and must be a non-empty array`);
    } else if (value.some((mode) => typeof mode !== 'string' || !mode.includes('/'))) {
      fail(`agent card: "${field}" must contain media types such as "text/plain"`);
    }
  }

  const implemented = implementedSkills();

  if (!Array.isArray(card.skills) || card.skills.length === 0) {
    fail('agent card: "skills" is required and must be a non-empty array');
  } else {
    const seen = new Set();

    card.skills.forEach((skill, index) => {
      const where = `agent card: skills[${index}]`;

      if (!skill || typeof skill !== 'object') {
        fail(`${where}: must be an object`);
        return;
      }

      for (const field of ['id', 'name', 'description']) {
        if (typeof skill[field] !== 'string' || !skill[field].trim()) {
          fail(`${where}: "${field}" is required and must be a non-empty string`);
        }
      }

      if (typeof skill.id === 'string' && skill.id) {
        if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(skill.id)) {
          fail(`${where}: id "${skill.id}" must be lowercase kebab-case`);
        }
        if (seen.has(skill.id)) {
          fail(`${where}: duplicate skill id "${skill.id}"`);
        }
        seen.add(skill.id);

        if (implemented && !implemented.includes(skill.id)) {
          fail(`${where}: id "${skill.id}" is not implemented by the A2A endpoint (${implemented.join(', ')})`);
        }
      }

      if (!Array.isArray(skill.tags) || skill.tags.length === 0) {
        fail(`${where}: "tags" is required and must be a non-empty array`);
      }

      if (skill.examples !== undefined && !Array.isArray(skill.examples)) {
        fail(`${where}: "examples" must be an array when present`);
      }
    });

    if (implemented) {
      for (const id of implemented) {
        if (!seen.has(id)) {
          fail(`agent card: the A2A endpoint implements "${id}" but the card does not advertise it`);
        }
      }
    }
  }

  for (const field of ['documentationUrl', 'iconUrl']) {
    if (card[field] !== undefined) {
      checkCardUrl(card[field], `agent card: "${field}"`, knownRoutes);
    }
  }

  if (card.provider !== undefined) {
    if (!card.provider || typeof card.provider !== 'object') {
      fail('agent card: "provider" must be an object');
    } else {
      if (typeof card.provider.organization !== 'string' || !card.provider.organization.trim()) {
        fail('agent card: provider.organization is required');
      }
      checkCardUrl(card.provider.url, 'agent card: provider.url', knownRoutes);
    }
  }
}

// --- 2. Report -------------------------------------------------------------

if (errors.length > 0) {
  console.error('A2A agent card validation failed:\n');
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(
  `A2A agent card OK: ${card.skills.length} skills, ` +
    `${card.supportedInterfaces.length} supported interface(s), ${card.supportedInterfaces[0].url}.`,
);
