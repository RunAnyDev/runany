/**
 * The MCP Server Card at the location SEP-2127 reserves.
 *
 * The specification reserves GET <streamable-http-url>/server-card, so the
 * card of the server at https://runany.dev/mcp lives at
 * https://runany.dev/mcp/server-card. The same document is also served at
 * /.well-known/mcp/server-card.json.
 */

import { serverCardResponse } from '../_lib/mcp-card.js';

export async function onRequest({ request }) {
  return serverCardResponse(request);
}
