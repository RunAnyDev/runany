# MCP Server Card for runany.dev — Design

**Date:** 2026-12-08
**Status:** Approved
**Scope:** A real MCP server at `/mcp` plus a Server Card published at two locations, so that the `mcpServerCard` check of isitagentready.com passes and agents can discover and use the runany.dev archive over MCP.

---

## 1. Goal

Publish an MCP Server Card so MCP-aware agents and registries can discover runany.dev without prior configuration, and satisfy the acceptance check:

```
POST https://isitagentready.com/api/scan
{"url": "https://runany.dev"}
```

with `checks.discovery.mcpServerCard.status === "pass"`.

The card must describe a server that actually exists. runany.dev has no MCP server today (`GET /mcp` → 404, `POST /mcp` → 405 from the static asset server), so a real endpoint is part of the deliverable. Advertising an endpoint that does not answer would be a false claim in a document that agents act on.

## 2. Sources of truth

| Fact | Source |
| --- | --- |
| Card wire format | [SEP-2127](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2127) and the extension repo `modelcontextprotocol/experimental-ext-server-card` (`schema.ts`, `schema.json`, `docs/discovery.md`) |
| Scanner pass criteria | `safa0/isitagentready` → `lib/engine/checks/mcp-server-card.ts`, and `https://isitagentready.com/llms-full.txt` |
| MCP protocol | `https://modelcontextprotocol.io/specification/2026-07-28/*` (modern) and `/specification/2025-11-25/*` (legacy) |
| Protocol era / SDK behaviour | `modelcontextprotocol/typescript-sdk` → `docs/migration/support-2026-07-28.md`; `modelcontextprotocol/go-sdk` → `mcp/streamable_headers.go` |

### 2.1 The two shapes must be reconciled

The final SEP-2127 card is flat: `$schema`, `name`, `version`, `description`, `title`, `websiteUrl`, `repository`, `icons`, `remotes[]`. It deliberately excludes `serverInfo`, `endpoint` and `capabilities`.

The scanner accepts exactly two shapes, and **both require a top-level `endpoint`**:

1. `{ name: string, version: string, endpoint: string }`
2. `{ serverInfo: { name: string, version: string }, endpoint: string }`

A spec-pure card therefore fails the scanner. This is the known gap reported in cloudflare/cloudflare-docs#35497 ("MCP Server Card check predates final SEP-2127").

**Resolution:** one document carries both shapes. The official JSON Schema declares no `additionalProperties: false` on `ServerCard`, so the extra members are valid against it. The document therefore contains the official fields *and* `serverInfo`, `endpoint` and `capabilities`.

`capabilities` is included because the task requires it and because it is truthful: the server really does expose tools, resources and prompts. Its contents are generated from the same module that implements the server, so it cannot claim a capability the server does not have.

### 2.2 Card hosting locations

The discovery doc reserves `GET <streamable-http-url>/server-card` and explicitly declines to recommend a `.well-known` path for the card (it considers `.well-known` site-wide metadata and points to the AI Catalog for domain-level discovery). It also allows any unreserved URI.

Both are used, because they serve two different consumers:

| Location | Why |
| --- | --- |
| `/mcp/server-card` | The location SEP-2127 reserves. Derived from the server URL by appending the suffix, no invention. |
| `/.well-known/mcp/server-card.json` | The path the scanner probes (its first candidate). |

Both serve byte-identical content, because both render the card from the same `buildServerCard()` function.

## 3. Architecture

```
functions/_lib/archive.js                 archive access and search over
                                         /api/posts-index.json, shared with the A2A endpoint
functions/_lib/mcp-config.js              identity, protocol versions, capabilities,
                                         tool / resource / prompt definitions,
                                         and buildServerCard()
functions/_lib/mcp-card.js                ETag, conditional requests, CORS and cache headers
functions/mcp/index.js                    the MCP server (POST /mcp)
functions/mcp/server-card.js              card at /mcp/server-card
functions/.well-known/mcp/server-card.json.js
                                         card at /.well-known/mcp/server-card.json
scripts/check-mcp-server-card.mjs         card + runtime consistency validator
scripts/mcp-server.test.mjs               node:test suite for the server
```

There is no hand-edited card file. The card is generated from the same module the server reads, so the two cannot drift apart.

`mcp-config.js` is the single source of truth. The card and the server both import it, which is how SEP-2127's normative "Consistency with Runtime Behavior" requirement is satisfied structurally rather than by discipline.

### 3.1 The MCP server

Stateless Streamable HTTP. POST only.

| Request | Response |
| --- | --- |
| `POST /mcp` with a JSON-RPC request | `200`, `application/json`, one JSON-RPC object |
| `POST /mcp` with a notification | `202`, empty body |
| `OPTIONS /mcp` | `204` with CORS headers |
| `GET /mcp`, `DELETE /mcp` | `405` — the server opens no SSE stream and mints no session |
| unknown method | `404` with JSON-RPC `-32601` |
| unsupported protocol version | `400` with `-32022` (`UnsupportedProtocolVersionError`) |
| header/body mismatch | `400` with `-32020` (`HeaderMismatch`) |

No `Mcp-Session-Id` is minted or echoed, per the 2026-07-28 rule for servers without sessions. An inbound `Mcp-Session-Id` is ignored.

### 3.2 Protocol eras

The server is **dual-era**, as the specification's compatibility matrix describes.

**Modern — `2026-07-28`:**
- Every request declares its version in `params._meta['io.modelcontextprotocol/protocolVersion']`.
- The `MCP-Protocol-Version` header is required, and must equal the `_meta` value.
- The `Mcp-Method` header is required and must equal the body `method`.
- The `Mcp-Name` header is required on `tools/call`, `resources/read` and `prompts/get`, and must equal the body name or URI.
- Every result carries `resultType: "complete"`.
- `server/discover` is implemented (the spec makes it mandatory for this revision). The result carries `supportedVersions`, `capabilities`, `_meta['io.modelcontextprotocol/serverInfo']` and `instructions`.

**Legacy — `2025-11-25` and `2025-06-18`:**
- `initialize` returns the classic `InitializeResult`: `protocolVersion`, `capabilities`, `serverInfo`, `instructions`.
- If the client requests a version the server supports, that version is echoed; otherwise the server replies with a version it does support.
- No mirror headers are required, and no `resultType` is emitted.

### 3.3 Method dispatch

`initialize`, `notifications/initialized`, `ping`, `server/discover`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list`, `prompts/get`, `logging/setLevel`.

## 4. Capability surface

All four tool names mirror the existing A2A skills at `/a2a/v1`, so the two protocols answer the same questions the same way.

### 4.1 Tools

| Tool | Arguments | Result |
| --- | --- | --- |
| `search_articles` | `query` (string, required), `limit` (integer, 1–20, default 5) | Ranked matches with title, URL, date, category, tags, summary |
| `list_recent_posts` | `limit` (integer, 1–20, default 5) | Most recent articles, newest first |
| `list_posts_by_topic` | `tag` or `category` (string, one required), `limit` | Articles filtered by tag or category |
| `get_article` | `slug` (string, required) | One article: title, URL, date, category, tags, summary |

Every result is `{ content: [{ type: "text", text }], isError: false }`. A tool that cannot satisfy the request returns `isError: true` with an explanatory message rather than a JSON-RPC error, which is how MCP reports tool-level failures.

### 4.2 Resources

| URI | Kind | Content |
| --- | --- | --- |
| `runany://posts` | static | The 20 most recent articles plus the total count of the archive, as JSON |
| `runany://topics` | static | Every tag and category with its article count |
| `runany://posts/{slug}` | template | One article's metadata as JSON |
| `runany://articles/{slug}` | template | One article's full text, read from its Markdown twin |

The `runany://posts` payload is bounded on purpose. The archive holds 1880 articles, and a resource that returned all of them would blow past the context window of the agent reading it. The full index stays available at `/api/posts-index.json` for a client that wants it.

### 4.3 Prompts

| Prompt | Arguments | Purpose |
| --- | --- | --- |
| `explore_archive` | `topic` (optional) | Guides a client through browsing the archive |
| `summarize_topic` | `topic` (required) | Asks for a summary of one topic's coverage |

## 5. The card document

```json
{
  "$schema": "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
  "name": "runany.dev/archive",
  "title": "runany.dev Archive",
  "version": "1.0.0",
  "description": "Searches and browses the runany.dev archive of AI setup, developer tool and self-hosting guides.",
  "websiteUrl": "https://runany.dev/",
  "repository": { "url": "https://github.com/RunAnyDev/runany", "source": "github" },
  "icons": [{ "src": "https://runany.dev/favicon.svg", "sizes": ["any"] }],
  "remotes": [
    {
      "type": "streamable-http",
      "url": "https://runany.dev/mcp",
      "supportedProtocolVersions": ["2026-07-28", "2025-11-25", "2025-06-18"]
    }
  ],
  "serverInfo": { "name": "runany.dev/archive", "version": "1.0.0" },
  "endpoint": "https://runany.dev/mcp",
  "url": "https://runany.dev/mcp",
  "transport": { "type": "streamable-http", "url": "https://runany.dev/mcp" },
  "capabilities": {
    "tools": { "listChanged": false },
    "resources": { "subscribe": false, "listChanged": false },
    "prompts": { "listChanged": false }
  }
}
```

- `name` matches the schema pattern `^[a-zA-Z0-9.-]+/[a-zA-Z0-9._-]+$`.
- `description` is within the schema's 100-character limit.
- `serverInfo` and `version` equal the values the server reports at runtime.
- `capabilities` is the same object the server returns from `server/discover` and `initialize`, so it lists exactly the capability categories the server implements: tools, resources and prompts.
- `endpoint`, `url` and `transport` repeat the transport endpoint for the two card shapes that predate the final schema. `remotes[]` carries the transport for the schema itself; the other three members are additive, and the schema permits extra properties.
- The card lists capability *categories*, not the individual primitives. SEP-2127 deliberately omits tool, resource and prompt definitions from the card, because a static manifest cannot represent a server whose primitives vary by identity or configuration; they are enumerated at runtime through `tools/list`, `resources/list` and `prompts/list`.

### 5.1 Response headers

Per the discovery doc:

```
Content-Type: application/mcp-server-card+json
Cache-Control: public, max-age=3600
ETag: "<fnv1a of the body>"
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, HEAD, OPTIONS
Access-Control-Allow-Headers: Content-Type, If-None-Match
Access-Control-Expose-Headers: ETag
```

`If-None-Match` is honoured and answered with `304`. `HEAD` returns the headers without a body.

## 6. Authentication

**Anonymous and read-only.** The endpoint exposes only the public article archive, exactly like `/a2a/v1` and like every other read endpoint documented in `/auth.md`. The card therefore advertises no `headers` and no authorization scheme.

The site's own authorization server protects `/api/agent/*` and is unchanged by this work. Protected-resource metadata is unaffected, because `/mcp` is not a protected path.

## 7. Checks

### 7.1 `scripts/check-mcp-server-card.mjs`

Asserts, against the exact bytes that are served:
- the four schema-required members are present and correctly typed;
- `name` matches the schema pattern and `description` fits the length limit;
- `remotes[0].type` is a valid transport and `remotes[0].url` is an absolute HTTPS URL;
- `remotes[0].supportedProtocolVersions` equals the server's supported list;
- the scanner's two shapes are both satisfiable (`name`/`version`/`endpoint`, `serverInfo.name`/`serverInfo.version`/`endpoint`);
- the card's `serverInfo` and `version` equal the runtime identity from `mcp-config.js`;
- the card's `capabilities` equal the server's declared capabilities;
- every tool, resource and prompt the card implies exists in the server's registry.

### 7.2 `scripts/mcp-server.test.mjs`

`node --test` suite over the handler, with a stub `ASSETS` binding serving a fixture index:
- `initialize` returns the negotiated version and server info;
- `server/discover` returns the supported versions and capabilities;
- `tools/list` and `tools/call` behave, including the argument validation and the error path;
- `resources/list`, `resources/templates/list` and `resources/read` behave, including an unknown slug;
- `prompts/list` and `prompts/get` behave;
- a missing `MCP-Protocol-Version` on a modern request is rejected with `-32022`;
- a `Mcp-Method` mismatch is rejected with `-32020`;
- an unknown method is rejected with `-32601`;
- `GET` is rejected with `405`.

### 7.3 CI

Both run as new steps in `.github/workflows/ci.yml`, alongside the existing agent-card, API-catalog and OAuth-metadata checks.

## 8. Documentation

| File | Change |
| --- | --- |
| `apps/web/public/auth.md` | The MCP endpoint and both card locations join the anonymous read table |
| `apps/web/public/llms.txt` | The MCP endpoint and card are listed under Core Pages |
| `apps/web/public/api/openapi.json` | The card is described as a GET resource |
| `functions/.well-known/catalog.json` | The RFC 9727 linkset gains an `/mcp` anchor whose `service-desc` is the card |

## 9. Delivery

1. Implement the modules, endpoints, validator and tests.
2. `npm run lint`, `npm run type-check`, the new tests and the new validator.
3. `npm run build:web` and deploy to Cloudflare Pages.
4. Confirm with `curl`: both card paths return `200` with the right media type; `POST /mcp` answers `initialize`, `server/discover` and `tools/list`.
5. Run the scanner and confirm `checks.discovery.mcpServerCard.status === "pass"`.

## 10. Risks

| Risk | Mitigation |
| --- | --- |
| The scanner's rules drift again | The card satisfies both the flat and the `serverInfo` shape, so either rule set matches |
| The card drifts from the running server | Both read `mcp-config.js`; the validator fails the build on any divergence |
| A 2026-07-28 client is rejected | The header rules are the ones the official TypeScript, Go and Python SDKs enforce, so a conforming client passes |
| The archive index grows large | The index is read from the `ASSETS` binding and cached per isolate for five minutes, as `/a2a/v1` already does |
