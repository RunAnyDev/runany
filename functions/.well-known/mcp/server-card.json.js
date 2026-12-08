/**
 * The MCP Server Card at the well-known path.
 *
 * This is the path the isitagentready.com scanner probes first. The same
 * document is served at /mcp/server-card, the location SEP-2127 reserves.
 */

import { serverCardResponse } from '../../_lib/mcp-card.js';

export async function onRequest({ request }) {
  return serverCardResponse(request);
}
