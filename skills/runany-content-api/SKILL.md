---
name: runany-content-api
description: Read runany.dev content programmatically through its public JSON, XML, Markdown and A2A endpoints. Use when fetching the post index, paginating or filtering articles, pulling sitemap or RSS feeds, requesting the Markdown twin of a page, discovering the site API catalog, OpenAPI spec, agent card, or skills index, or wiring runany.dev into a retrieval pipeline.
license: MIT
metadata:
  author: runany.dev
  version: "1.0"
---

# runany.dev content API

runany.dev publishes its whole article archive for machine readers. Everything
listed below is public and anonymous: no credential, no registration, no rate
limit to negotiate. The base URL is `https://runany.dev`.

## Pick the cheapest endpoint that answers the question

| Goal | Request | Returns |
| --- | --- | --- |
| Every post as structured metadata | `GET /api/posts-index.json` | JSON array of all posts |
| Posts, paged | `GET /api/posts/{page}.json` | 9 posts plus `total`, `page`, `limit`, `hasMore` |
| Posts, filtered | `GET /api/posts?page=1&limit=10&tag=self-hosted&category=review` | Filtered, paged posts |
| A page as Markdown | `GET /blog/{slug}/` with `Accept: text/markdown` | Markdown twin of the page |
| The same Markdown, by URL | `GET /blog/{slug}/index.md` | Markdown twin of the page |
| All URLs | `GET /sitemap.xml` | XML sitemap with `lastmod` per URL |
| Recent posts as a feed | `GET /rss.xml` | RSS 2.0 feed |
| Site overview for a model | `GET /llms.txt` | Plain-text site summary |
| Full site text for a model | `GET /llms-full.txt` | Plain-text site documentation |
| The API description | `GET /api/openapi.json` | OpenAPI 3.x specification |
| Human readable API docs | `GET /api/docs/` | HTML documentation |
| Authentication and registration | `GET /auth.md` | Markdown document |
| API catalog | `GET /.well-known/api-catalog` | RFC 9264 linkset |
| A2A agent card | `GET /.well-known/agent-card.json` | A2A agent card |
| Agent skills | `GET /.well-known/agent-skills/index.json` | Agent Skills discovery index |
| Search by message | `POST /a2a/v1` | A2A JSON-RPC, `SendMessage` |

`references/endpoints.md` has the exact field names, query parameters, media
types and response shapes for each of these. Read it when you need the
details; the table above is enough to choose an endpoint.

## Post metadata

Every post entry carries the same fields:

```json
{
  "title": "GoModel: An Open-Source AI Gateway for 41 LLM Providers",
  "description": "GoModel is an open-source AI gateway written in Go ...",
  "pubDate": "2026-12-08T00:35:00.000Z",
  "slug": "gomodel",
  "category": "dev-tools",
  "tags": ["ai-gateway", "llm", "open-source"],
  "image": {
    "url": "https://cdn.runany.dev/blog/thumbnails/gomodel.webp",
    "alt": "GoModel project card"
  },
  "featured": false
}
```

`slug` is the URL segment: the post lives at `/blog/{slug}/`. `pubDate` is an
ISO 8601 timestamp in UTC. `image` is null on the rare post without a
thumbnail.

## Markdown negotiation

Any page of the site can be fetched as Markdown instead of HTML by asking for
it:

```bash
curl -s -H "Accept: text/markdown" https://runany.dev/blog/gomodel/
```

The response carries the YAML frontmatter of the page (`title`,
`description`, `image`) followed by the article body in Markdown, without the
site chrome. The twin is also reachable directly at `/blog/gomodel/index.md`,
which is handy when a client cannot set request headers.

A wildcard `Accept` header such as `*/*` still returns HTML. Name
`text/markdown` explicitly, or request the `.md` URL.

## Filtering and paging

`/api/posts` accepts `page`, `limit`, `tag`, and `category`. The limit is 6
by default and 50 at most. Tag and category matching is case insensitive.

```bash
curl -s "https://runany.dev/api/posts?category=self-hosted&limit=10"
```

`/api/posts/{page}.json` is the static build of the same list: 9 posts per
page, with `total` and `hasMore` so a client knows whether to keep paging.

## Search by message

The A2A endpoint takes a JSON-RPC request. `SendMessage` searches the
archive and answers with a message:

```bash
curl -s -X POST https://runany.dev/a2a/v1 \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"message/send","params":{"message":{"role":"user","parts":[{"kind":"text","text":"self-hosted Ollama on a VPS"}]}}}'
```

The agent card at `/.well-known/agent-card.json` declares the supported
interfaces and capabilities, so read it before sending anything. Requests are
stateless: nothing is stored, and reading never needs a credential.

## What is protected

Reading is anonymous. The paths under `/api/agent/` require an access token
issued by the site's own authorization server, which publishes its metadata at
`/.well-known/oauth-protected-resource`,
`/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration`
and `/.well-known/jwks.json`. `GET /auth.md` explains the flow end to end.

Publishing is a Git repository permission rather than an HTTP credential, so
there is no write endpoint to call.

## Conventions worth knowing

- Pages use trailing slashes; endpoint paths with a file extension do not.
- The sitemap and the RSS feed both carry the same posts; use the sitemap when
  you want `lastmod`, the feed when you want a reader-friendly list.
- Thumbnails live on `cdn.runany.dev` and are WebP, 1200 by 630.
- The post index is regenerated with every deploy, so `total` grows over time.
