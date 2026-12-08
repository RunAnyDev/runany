#!/usr/bin/env node
/**
 * Validates the MCP Server Card published by runany.dev.
 *
 * The card is a promise to other agents: it names an endpoint, lists
 * capabilities and advertises protocol versions. This script checks that the
 * promise matches the code in this repository, so a stale URL, an unsupported
 * protocol version or a capability the MCP endpoint never implemented cannot
 * ship unnoticed.
 *
 *   1. The card carries the members the SEP-2127 schema marks REQUIRED
 *      ($schema, name, version, description) and respects their limits.
 *   2. The name matches the reverse DNS pattern of the schema and the
 *      description fits its 100 character limit.
 *   3. The remote declares a transport the schema allows and an absolute
 *      https URL on the site's own origin.
 *   4. The card satisfies both shapes the isitagentready.com scanner
 *      accepts: { name, version, endpoint } and
 *      { serverInfo: { name, version }, endpoint }.
 *   5. The card and the MCP endpoint agree on the identity, the protocol
 *      versions and the capabilities.
 *   6. Every tool, resource and prompt the card implies exists in the
 *      registry the MCP endpoint serves.
 *   7. Both locations the card is published at are served by a Pages
 *      Function, because a static file cannot set the card media type.
 *
 * Run with: node scripts/check-mcp-server-card.mjs
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MCP_ENDPOINT,
  MCP_NAME,
  MCP_VERSION,
  MODERN_PROTOCOL_VERSION,
  PROMPTS,
  RESOURCES,
  RESOURCE_TEMPLATES,
  SERVER_CAPABILITIES,
  SERVER_CARD_PATH,
  SERVER_CARD_WELL_KNOWN_PATH,
  SUPPORTED_PROTOCOL_VERSIONS,
  TOOLS,
  buildServerCard,
} from '../functions/_lib/mcp-config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const ORIGIN = 'https://runany.dev';
const SCHEMA_URL = 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json';
const NAME_PATTERN = /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/;
const DESCRIPTION_MAX = 100;
const TRANSPORTS = ['streamable-http', 'sse'];

const errors = [];

function fail(message) {
  errors.push(message);
}

function check(condition, message) {
  if (!condition) fail(message);
}

const card = buildServerCard();

// 1. The members the schema marks REQUIRED.
for (const member of ['$schema', 'name', 'version', 'description']) {
  check(typeof card[member] === 'string' && card[member].length > 0, `the card has no "${member}" member`);
}

check(card.$schema === SCHEMA_URL, `"$schema" is "${card.$schema}", expected "${SCHEMA_URL}"`);

// 2. The limits the schema puts on the name and the description.
check(
  NAME_PATTERN.test(card.name),
  `the name "${card.name}" is not a reverse DNS name matching ${NAME_PATTERN}`,
);
check(
  card.description.length <= DESCRIPTION_MAX,
  `the description is ${card.description.length} characters, the schema allows ${DESCRIPTION_MAX}`,
);

// 3. The remote.
check(Array.isArray(card.remotes) && card.remotes.length > 0, 'the card lists no remotes');

for (const remote of card.remotes || []) {
  check(TRANSPORTS.includes(remote.type), `the remote type "${remote.type}" is not one of ${TRANSPORTS.join(', ')}`);
  check(
    typeof remote.url === 'string' && remote.url.startsWith(`${ORIGIN}/`),
    `the remote url "${remote.url}" is not an absolute URL on ${ORIGIN}`,
  );
  check(remote.url.startsWith('https://'), `the remote url "${remote.url}" is not served over https`);
}

check(
  card.remotes?.[0]?.url === MCP_ENDPOINT,
  `the remote url is "${card.remotes?.[0]?.url}", the MCP endpoint is "${MCP_ENDPOINT}"`,
);

// 4. The two shapes the scanner accepts.
check(typeof card.name === 'string', 'the card has no top-level "name"');
check(typeof card.version === 'string', 'the card has no top-level "version"');
check(typeof card.endpoint === 'string', 'the card has no top-level "endpoint"');
check(typeof card.serverInfo?.name === 'string', 'the card has no "serverInfo.name"');
check(typeof card.serverInfo?.version === 'string', 'the card has no "serverInfo.version"');
check(card.endpoint === MCP_ENDPOINT, `the card endpoint is "${card.endpoint}", expected "${MCP_ENDPOINT}"`);
check(
  card.transport?.type === 'streamable-http',
  `the card transport type is "${card.transport?.type}", expected "streamable-http"`,
);
check(card.transport?.url === MCP_ENDPOINT, `the card transport url is "${card.transport?.url}"`);
check(card.url === MCP_ENDPOINT, `the card url is "${card.url}", expected "${MCP_ENDPOINT}"`);

// 5. The card and the endpoint agree.
check(card.name === MCP_NAME, `the card name is "${card.name}", the server name is "${MCP_NAME}"`);
check(card.version === MCP_VERSION, `the card version is "${card.version}", the server version is "${MCP_VERSION}"`);
check(
  card.serverInfo?.name === MCP_NAME,
  `the card serverInfo.name is "${card.serverInfo?.name}", the server name is "${MCP_NAME}"`,
);
check(
  card.serverInfo?.version === MCP_VERSION,
  `the card serverInfo.version is "${card.serverInfo?.version}", the server version is "${MCP_VERSION}"`,
);
check(
  JSON.stringify(card.remotes?.[0]?.supportedProtocolVersions) === JSON.stringify(SUPPORTED_PROTOCOL_VERSIONS),
  `the card advertises ${JSON.stringify(card.remotes?.[0]?.supportedProtocolVersions)}, the server speaks ${JSON.stringify(SUPPORTED_PROTOCOL_VERSIONS)}`,
);
check(
  SUPPORTED_PROTOCOL_VERSIONS.includes(MODERN_PROTOCOL_VERSION),
  'the modern protocol version is not among the supported versions',
);
check(
  JSON.stringify(card.capabilities) === JSON.stringify(SERVER_CAPABILITIES),
  'the card capabilities differ from the capabilities the endpoint declares',
);

// 6. The primitives the card implies exist in the registry.
check(TOOLS.length > 0, 'the server registers no tools');
check(RESOURCES.length > 0, 'the server registers no resources');
check(RESOURCE_TEMPLATES.length > 0, 'the server registers no resource templates');
check(PROMPTS.length > 0, 'the server registers no prompts');

for (const tool of TOOLS) {
  check(typeof tool.name === 'string' && tool.name.length > 0, 'a tool has no name');
  check(typeof tool.description === 'string', `the tool "${tool.name}" has no description`);
  check(tool.inputSchema?.type === 'object', `the tool "${tool.name}" has no object input schema`);
}
for (const resource of RESOURCES) {
  check(typeof resource.uri === 'string', 'a resource has no uri');
  check(typeof resource.name === 'string', `the resource "${resource.uri}" has no name`);
}
for (const template of RESOURCE_TEMPLATES) {
  check(typeof template.uriTemplate === 'string', 'a resource template has no uriTemplate');
  check(typeof template.name === 'string', `the resource template "${template.uriTemplate}" has no name`);
}
for (const prompt of PROMPTS) {
  check(typeof prompt.name === 'string', 'a prompt has no name');
  check(typeof prompt.description === 'string', `the prompt "${prompt.name}" has no description`);
}

// 7. Both locations are served by a Pages Function.
const ROUTE_FILES = {
  [SERVER_CARD_PATH]: join(root, 'functions/mcp/server-card.js'),
  [SERVER_CARD_WELL_KNOWN_PATH]: join(root, 'functions/.well-known/mcp/server-card.json.js'),
};

for (const [route, file] of Object.entries(ROUTE_FILES)) {
  check(existsSync(file), `the route ${route} has no Pages Function at ${file}`);

  if (existsSync(file)) {
    const source = readFileSync(file, 'utf-8');
    check(
      source.includes('serverCardResponse'),
      `the route ${route} does not serve the card through serverCardResponse`,
    );
  }
}

if (errors.length > 0) {
  console.error(`MCP Server Card check failed with ${errors.length} problem(s):`);

  for (const message of errors) {
    console.error(`  - ${message}`);
  }

  process.exit(1);
}

console.log('MCP Server Card is valid.');
console.log(`  card:      ${SERVER_CARD_WELL_KNOWN_PATH} and ${SERVER_CARD_PATH}`);
console.log(`  server:    ${MCP_NAME} ${MCP_VERSION}`);
console.log(`  endpoint:  ${MCP_ENDPOINT}`);
console.log(`  protocols: ${SUPPORTED_PROTOCOL_VERSIONS.join(', ')}`);
console.log(
  `  surface:   ${TOOLS.length} tools, ${RESOURCES.length} resources, ${RESOURCE_TEMPLATES.length} resource templates, ${PROMPTS.length} prompts`,
);
