# runany.dev endpoint reference

Every endpoint below is public and anonymous. The base URL is
`https://runany.dev`. Media types are the ones the server actually returns.

## Post index

`GET /api/posts-index.json` → `application/json`

A JSON array with one entry per published post, newest first. The whole
archive in one request.

```json
[
  {
    "title": "GoModel: An Open-Source AI Gateway for 41 LLM Providers",
    "description": "GoModel is an open-source AI gateway written in Go that puts 41 providers behind one OpenAI-compatible endpoint.",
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
]
```

Field notes:

| Field | Type | Notes |
| --- | --- | --- |
| `title` | string | Headline of the article |
| `description` | string | Short summary, also used as the meta description |
| `pubDate` | string | ISO 8601 timestamp in UTC |
| `slug` | string | URL segment of the post, `/blog/{slug}/` |
| `category` | string | One of `ai-setup`, `tutorial`, `dev-tools`, `self-hosted`, `review`, `news` |
| `tags` | string[] | Lowercase, hyphenated |
| `image` | object or null | `url` and `alt`; null when the post has no thumbnail |
| `featured` | boolean | Whether the post is highlighted on the homepage |

## Paged posts

`GET /api/posts/{page}.json` → `application/json`

```json
{
  "posts": [],
  "total": 1880,
  "page": 1,
  "limit": 9,
  "hasMore": true
}
```

`page` starts at 1. `limit` is fixed at 9. `hasMore` tells a client whether
another page exists.

## Filtered posts

`GET /api/posts?page=1&limit=10&tag=self-hosted&category=review` → `application/json`

Same response shape as the paged variant.

| Parameter | Default | Range | Notes |
| --- | --- | --- | --- |
| `page` | 1 | 1 and up | Page number |
| `limit` | 6 | 1 to 50 | Number of posts per page |
| `tag` | none | any published tag | Case insensitive match |
| `category` | none | any published category | Case insensitive match |

## Markdown twins

`GET /blog/{slug}/` with `Accept: text/markdown` → `text/markdown; charset=utf-8`

`GET /blog/{slug}/index.md` → `text/markdown; charset=utf-8`

The twin starts with the page frontmatter and continues with the article body
in Markdown, without the site chrome:

```markdown
---
title: "GoModel: An Open-Source AI Gateway for 41 LLM Providers"
description: "GoModel is an open-source AI gateway written in Go ..."
image: "https://cdn.runany.dev/blog/thumbnails/gomodel.webp"
---
```

A wildcard `Accept` header returns HTML. Name `text/markdown` explicitly.

## Feeds and site documents

| Request | Media type | Content |
| --- | --- | --- |
| `GET /sitemap.xml` | `application/xml` | Every URL with its `lastmod` |
| `GET /rss.xml` | `application/xml` | RSS 2.0 feed of the posts |
| `GET /llms.txt` | `text/plain; charset=utf-8` | Site summary and core pages |
| `GET /llms-full.txt` | `text/plain; charset=utf-8` | Full site documentation |
| `GET /auth.md` | `text/markdown; charset=utf-8` | Authentication and registration guide |
| `GET /api/openapi.json` | `application/json` | OpenAPI 3.x specification of the API |
| `GET /api/docs/` | `text/html; charset=utf-8` | Human readable API documentation |

## Discovery documents

| Request | Media type | Content |
| --- | --- | --- |
| `GET /.well-known/api-catalog` | `application/linkset+json` | RFC 9264 linkset of the public API |
| `GET /.well-known/agent-card.json` | `application/json` | A2A agent card |
| `GET /.well-known/agent-skills/index.json` | `application/json` | Agent Skills discovery index |
| `GET /.well-known/oauth-protected-resource` | `application/json` | RFC 9728 protected resource metadata |
| `GET /.well-known/oauth-authorization-server` | `application/json` | RFC 8414 authorization server metadata |
| `GET /.well-known/openid-configuration` | `application/json` | OpenID Connect discovery metadata |
| `GET /.well-known/jwks.json` | `application/json` | Signing keys of the authorization server |

The Agent Skills index follows the discovery RFC v0.2.0: a `$schema` field and
a `skills` array whose entries carry `name`, `type`, `description`, `url`, and
a `sha256:` digest of the artifact.

```json
{
  "$schema": "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
  "skills": [
    {
      "name": "runany-content-api",
      "type": "archive",
      "description": "Read runany.dev content programmatically ...",
      "url": "/.well-known/agent-skills/runany-content-api.tar.gz",
      "digest": "sha256:..."
    }
  ]
}
```

`type` is `skill-md` for a single `SKILL.md` file and `archive` for a bundled
skill. The digest is the SHA-256 of the raw bytes of the artifact at `url`.

## A2A endpoint

`POST /a2a/v1` → `application/json`

JSON-RPC 2.0, A2A protocol version 1.0. Implemented methods:

| Method | Behaviour |
| --- | --- |
| `message/send` | Searches the archive and answers with a message |
| `tasks/list` | Returns an empty list |
| `tasks/get` | `TaskNotFoundError` (-32001) |
| `tasks/cancel` | `TaskNotFoundError` (-32001) |
| `message/stream` | `UnsupportedOperationError` (-32004) |
| `agent/getAuthenticatedExtendedCard` | `UnsupportedOperationError` (-32004) |

The agent card declares the capabilities, with streaming and the extended card
both false. Requests are stateless and need no credential.
