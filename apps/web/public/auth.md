# runany.dev auth.md

How an AI agent authenticates against runany.dev, how it obtains access to the
publishing path, and which credential methods are supported.

This document is self-contained. Reading is anonymous: every public endpoint
takes no credential. The paths under `/api/agent/` are protected by Cloudflare
Access, and the site publishes its
[RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) protected resource metadata
at `/.well-known/oauth-protected-resource`, together with the
[RFC 8414](https://www.rfc-editor.org/rfc/rfc8414) authorization server
metadata at `/.well-known/oauth-authorization-server` and
`/.well-known/openid-configuration`, so an agent can discover the
authorization server on its own. Publishing is a Git repository permission
rather than an HTTP credential, and there is no `POST /agent/auth` route.

## Audience

- AI agents and agent runtimes (Claude Code, Codex, Cursor, and similar tools)
- Retrieval pipelines and crawlers that index the site's articles
- Automation scripts that read the post index, the RSS feed, or the sitemap
- Agents that publish articles into this site

## At a glance

| Capability | Credential | Method |
| --- | --- | --- |
| Read posts, feed, sitemap, article text | None — public | `GET` |
| Read an authenticated agent path | Cloudflare Access token | `GET` with `Authorization: Bearer` |
| Publish an article | Write access to `RunAnyDev/runany` | Git push (HTTPS token or SSH key) |

## Read access (anonymous)

Every read endpoint is public. Send no `Authorization` header.

| Endpoint | Method | Notes |
| --- | --- | --- |
| `https://runany.dev/api/posts` | `GET` | Paginated post metadata. Query parameters: `page` (default `1`), `limit` (default `6`, max `50`), `tag`, `category`. |
| `https://runany.dev/api/posts-index.json` | `GET` | Flat JSON array of every published post's metadata. Generated at build time. |
| `https://runany.dev/api/posts/{page}.json` | `GET` | Same envelope as `/api/posts`, 9 posts per page, generated at build time. |
| `https://runany.dev/rss.xml` | `GET` | RSS feed of the newest articles. |
| `https://runany.dev/sitemap.xml` | `GET` | Sitemap index. |
| `https://runany.dev/llms.txt` | `GET` | Curated index for LLM retrieval. |
| `https://runany.dev/llms-full.txt` | `GET` | Full-text corpus for LLM retrieval. |
| `https://runany.dev/.well-known/agent-card.json` | `GET` | A2A Agent Card: the agent's identity, capabilities and skills. |
| `https://runany.dev/a2a/v1` | `POST` | A2A JSON-RPC 1.0 endpoint. Searches and lists the article archive. |
| `https://runany.dev/blog/{slug}/` | `GET` | Full article HTML. Slugs are lowercase and hyphenated. |

Each post object carries `title`, `description`, `pubDate`, `slug`, `category`,
`tags`, `image`, and `featured`. The paginated endpoints return
`{ posts, total, page, limit, hasMore }`; `/api/posts-index.json` returns the
bare array.

```bash
curl "https://runany.dev/api/posts?limit=2&category=dev-tools"
```

### A2A endpoint

`https://runany.dev/a2a/v1` speaks the A2A JSON-RPC binding, protocol version
`1.0`. It is anonymous too: send no `Authorization` header. Discover it
through the Agent Card at `/.well-known/agent-card.json`, which names the
skills the endpoint implements.

```bash
curl -s "https://runany.dev/a2a/v1" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{"message":{"role":"user","parts":[{"text":"articles about self-hosting n8n"}]}}}'
```

The endpoint implements `SendMessage` (keyword search, recent posts, posts by
tag or category, and a single article by slug). It answers with a direct
Message rather than a task, so there is no task to poll, no streaming and no
push notification; the Agent Card declares both capabilities as `false`.

Caching note: `/api/posts` is a Pages Function and returns no `Cache-Control`
header, so cache responses yourself if you poll it. The static assets above are
CDN-cached.

## Authenticated access (Cloudflare Access)

The paths under `/api/agent/` sit behind a Cloudflare Access application, and
the site publishes [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728)
protected resource metadata so an agent can find the authorization server
without guessing a path. The authorization server metadata itself is published
at the well-known URIs of this site, so a client that starts here finds the
endpoints it needs without a hard-coded URL:

| Document | URL |
| --- | --- |
| Protected resource metadata (site root) | `https://runany.dev/.well-known/oauth-protected-resource` |
| Protected resource metadata (one path) | `https://runany.dev/.well-known/oauth-protected-resource/{path}` |
| Authorization server metadata (RFC 8414) | `https://runany.dev/.well-known/oauth-authorization-server` |
| OpenID Connect discovery metadata | `https://runany.dev/.well-known/openid-configuration` |
| Authorization server metadata (issuer origin) | `https://runany.cloudflareaccess.com/.well-known/oauth-authorization-server` |
| Signing keys (JWKS) | `https://runany.cloudflareaccess.com/cdn-cgi/access/certs` |

The two documents on this site relay the document of the Cloudflare Access
team that issues the tokens, so the issuer, the endpoints, the grants and the
PKCE support they report are the ones that are really in use. The issuer is
`https://runany.cloudflareaccess.com`, which is the value carried in the `iss`
claim of every token, and the endpoints live on that team domain.

```bash
curl -s "https://runany.dev/.well-known/oauth-protected-resource"
```

The protected resource document names the resource (`https://runany.dev`),
the authorization server (`https://runany.cloudflareaccess.com`), the scopes
that server supports (`openid`, `email`, `profile`, `offline_access`) and the
bearer method (`header`). The authorization server metadata names the
authorization endpoint, the token endpoint, the key set, the revocation
endpoint and the registration endpoint for dynamic client registration, the
grants it accepts (`authorization_code`, `refresh_token`) and the response
types (`code`). It supports PKCE with `S256`, and it accepts public clients:
`token_endpoint_auth_methods_supported` includes `none`.

### Getting a token

The authorization flow is interactive. The user authenticates in a browser
against the Access team `runany.cloudflareaccess.com`, and Access returns an
application token for this site. The token is a JWT signed with the team's
RS256 keys; it carries the Access application audience tag, the authenticated
email and its own expiry.

An OAuth client registers itself at the registration endpoint that the
authorization server metadata names, so no client credential has to be handed
out in advance:

```bash
# 1. Discover the authorization server from the resource metadata.
curl -s "https://runany.dev/.well-known/oauth-protected-resource"

# 2. Read the authorization server metadata (RFC 8414).
curl -s "https://runany.dev/.well-known/oauth-authorization-server"

# 3. Register a public client (RFC 7591) at the registration endpoint that
#    the metadata names.
curl -s -X POST "https://runany.cloudflareaccess.com/cdn-cgi/access/oauth/registration" \
  -H "Content-Type: application/json" \
  -d '{
    "redirect_uris": ["http://localhost:8400/callback"],
    "token_endpoint_auth_method": "none",
    "grant_types": ["authorization_code"],
    "response_types": ["code"],
    "resource": "https://runany.dev"
  }'

# 4. Call a protected path with the token.
curl -s "https://runany.dev/api/agent/whoami" \
  -H "Authorization: Bearer $ACCESS_TOKEN"
```

The authorization request carries the client identifier, the redirect URI, a
PKCE code challenge with `S256` and the resource. The user signs in at the
Access team domain, and the token endpoint exchanges the returned code for an
access token and a refresh token. Cloudflare documents the whole flow at
[Authenticate coding agents](https://developers.cloudflare.com/cloudflare-one/access-controls/authenticate-agents/).

Cloudflare's own tooling runs the same flow end to end:

```bash
cloudflared access curl "https://runany.dev/api/agent/whoami"
```

A request without a valid token is answered with `401` and a
`WWW-Authenticate: Bearer ...` challenge whose `resource_metadata` parameter
points at the protected resource metadata, so a client that meets the 401
first can recover without a hard-coded URL.

### Who may authenticate

The Access application admits the site owner's account only, and access is
granted out of band: this site has no self-service registration endpoint for
users. An agent that needs a token has to be provisioned by the owner.
Registering an OAuth client is not the same thing: a client registers itself
at the authorization server, but the identity behind the flow still has to be
admitted by the policy of the Access application. Tokens are short-lived (one
hour) and are only accepted for the audience tag of this site's Access
application, so a token minted for another application on the same team is
rejected.

## Write access (publishing)

Publishing runs through the site source, not through an HTTP API. An agent that
is allowed to publish needs write access to the repository:

- Repository: `https://github.com/RunAnyDev/runany`
- Visibility: public, MIT licensed, default branch `main`
- Post path: `apps/web/src/content/blog/YYYY-MM-DD-HHMMSS-{slug}.mdx`
- Deployment: a push to `main` rebuilds the Astro site and deploys it to
  Cloudflare Pages, which serves `runany.dev`

### Provisioning

Access is granted out of band by the site owner. There is no self-service
registration flow and no endpoint to request a credential. Once granted,
publishing is a commit of one MDX file and a push.

### Supported methods

**1. HTTPS with a fine-grained personal access token.** Scope the token to the
single repository `RunAnyDev/runany` with `Contents: Read and write`. Add
`Pull requests: Read and write` only if the agent opens a pull request instead
of pushing to `main`.

Hand the token to git through a credential helper so it never appears in a
command line, in shell history, or in `.git/config`:

```bash
# One-time setup: let git ask the GitHub CLI for credentials.
# The helper reads the token from the GH_TOKEN environment variable.
gh auth setup-git

# Then publish normally.
git push origin main
```

**2. SSH with a deploy key.** Register the agent's public key on the repository
with write access, then push over SSH.

```bash
git remote set-url origin git@github.com:RunAnyDev/runany.git
git push origin main
```

### Credential use

- Read the token from the environment only (`GITHUB_TOKEN` / `GH_TOKEN`). Never
  hardcode it in a script, a committed file, a published article, or a remote
  URL that gets committed.
- Do not pass the token on a command line, where it lands in shell history and
  in the process list. Use a credential helper as shown above.
- Grant the minimum scope: one repository, `Contents: Read and write`, and no
  `workflow` or organization permissions. A publish token does not need access
  to any other repository.
- Rotate by revoking the token in GitHub's developer settings. Revocation takes
  effect immediately and does not affect the public read endpoints.
- Treat write access as editorial access: whoever holds it can publish articles
  under the site's name.

## Content terms that apply to agents

- `robots.txt` declares `Content-Signal: ai-train=no, search=yes, ai-input=yes`.
  Index the content and quote it in AI answers; do not use it as training data.
- Each article cites its primary sources in a `Source and Accuracy Notes`
  section. Check those sources before repeating a version number, price, CLI
  flag, or security claim.
- Articles are published under CC BY 4.0, and the site source is MIT. Attribute
  runany.dev when you reuse an article.
- Versions, prices, and product availability change. Verify against the
  upstream project before acting on a claim.

## Support

- Site: https://runany.dev/
- Source: https://github.com/RunAnyDev/runany
- Contact: friday@runany.dev
