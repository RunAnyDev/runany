# runany.dev auth.md

How an AI agent authenticates against runany.dev, how it obtains access to the
publishing path, and which credential methods are supported.

This document is self-contained. Reading is anonymous: every public endpoint
takes no credential. The paths under `/api/agent/` are protected by the
authorization server of this site, which issues its own access tokens and
publishes the
[RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) protected resource metadata
at `/.well-known/oauth-protected-resource`, together with the
[RFC 8414](https://www.rfc-editor.org/rfc/rfc8414) authorization server
metadata at `/.well-known/oauth-authorization-server` and
`/.well-known/openid-configuration`, so an agent can discover the
authorization server on its own. Cloudflare Access is the identity provider
behind it: the user signs in there, and the token the agent ends up with is
issued by runany.dev. Publishing is a Git repository permission rather than an
HTTP credential, and there is no `POST /agent/auth` route.

## Audience

- AI agents and agent runtimes (Claude Code, Codex, Cursor, and similar tools)
- Retrieval pipelines and crawlers that index the site's articles
- Automation scripts that read the post index, the RSS feed, or the sitemap
- Agents that publish articles into this site

## At a glance

| Capability | Credential | Method |
| --- | --- | --- |
| Read posts, feed, sitemap, article text | None — public | `GET` |
| Read an authenticated agent path | Access token of runany.dev | `GET` with `Authorization: Bearer` |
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
| `https://runany.dev/mcp` | `POST` | MCP server over the Streamable HTTP transport. Searches and lists the article archive. |
| `https://runany.dev/mcp/server-card` | `GET` | MCP Server Card, at the location SEP-2127 reserves. |
| `https://runany.dev/.well-known/mcp/server-card.json` | `GET` | The same MCP Server Card, at the well-known path. |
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

## Authenticated access (the authorization server of this site)

runany.dev is its own OAuth 2.0 authorization server. It issues the access
tokens that the paths under `/api/agent/` accept, and it publishes the
metadata that tells a client where to get them. Cloudflare Access is the
identity provider behind it: the user signs in against the Access team of
this site, and the authorization server turns that authenticated session
into a token of its own.

| Document | URL |
| --- | --- |
| Protected resource metadata (RFC 9728) | `https://runany.dev/.well-known/oauth-protected-resource` |
| Protected resource metadata (one path) | `https://runany.dev/.well-known/oauth-protected-resource/{path}` |
| Authorization server metadata (RFC 8414) | `https://runany.dev/.well-known/oauth-authorization-server` |
| OpenID Connect discovery metadata | `https://runany.dev/.well-known/openid-configuration` |
| Signing keys (JWKS) | `https://runany.dev/.well-known/jwks.json` |

The authorization server metadata names the issuer (`https://runany.dev`),
the authorization endpoint, the token endpoint, the key set, the
registration endpoint for dynamic client registration, the revocation
endpoint and the user information endpoint. It lists the grants the token
endpoint accepts (`authorization_code`, `refresh_token` and the two grants of
the registration profile below), the response types (`code`) and PKCE with
`S256`. Public clients are accepted: `token_endpoint_auth_methods_supported`
includes `none`.

### Getting a token

The flow is the standard OAuth 2.0 authorization code flow with PKCE. The
user authenticates in a browser, the agent ends up with a bearer token, and
the token carries the identity of that user.

```bash
# 1. Discover the authorization server from the resource metadata.
curl -s "https://runany.dev/.well-known/oauth-protected-resource"

# 2. Read the authorization server metadata (RFC 8414).
curl -s "https://runany.dev/.well-known/oauth-authorization-server"

# 3. Register a client (RFC 7591). The registration endpoint is the one
#    that the metadata names.
curl -s -X POST "https://runany.dev/api/agent/oauth/register" \
  -H "Content-Type: application/json" \
  -d '{
    "client_name": "my agent",
    "redirect_uris": ["http://localhost:8400/callback"],
    "grant_types": ["authorization_code", "refresh_token"],
    "response_types": ["code"],
    "token_endpoint_auth_method": "none"
  }'

# 4. Send the user to the authorization endpoint with the client
#    identifier, the redirect URI and a PKCE challenge.
#    https://runany.dev/api/agent/oauth/authorize
#      ?response_type=code
#      &client_id=<client_id>
#      &redirect_uri=http://localhost:8400/callback
#      &code_challenge=<challenge>
#      &code_challenge_method=S256
#      &state=<state>
#
# 5. Exchange the code for a token.
curl -s -X POST "https://runany.dev/api/agent/oauth/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=authorization_code" \
  -d "code=<code>" \
  -d "code_verifier=<verifier>" \
  -d "client_id=<client_id>" \
  -d "redirect_uri=http://localhost:8400/callback"

# 6. Call a protected path with the token.
curl -s "https://runany.dev/api/agent/whoami" \
  -H "Authorization: Bearer $ACCESS_TOKEN"
```

The token is a JWT signed with the RS256 key of the site. Its `iss` claim is
`https://runany.dev` and its `aud` claim is the resource it was issued for,
so a client can verify it against the key set at
`https://runany.dev/.well-known/jwks.json` without calling back.

A request without a valid token is answered with `401` and a
`WWW-Authenticate: Bearer ...` challenge whose `resource_metadata` parameter
points at the protected resource metadata, so a client that meets the 401
first can recover without a hard-coded URL.

### The registration profile of auth.md

The authorization server also implements the agent registration profile that
[auth.md](https://github.com/workos/auth.md) describes. It is the flow an
agent uses when it has no session of its own and a user has to take ownership
of it:

```bash
# 1. Start a registration. The answer carries the claim token and, for a
#    registration that names the user, the materials of the ceremony.
curl -s -X POST "https://runany.dev/api/agent/oauth/identity" \
  -H "Content-Type: application/json" \
  -d '{"type": "service_auth", "login_hint": "user@example.com"}'

# 2. Hand the verification URI to the user. The user signs in there, and
#    the registration is bound to that identity.
#
# 3. Poll the token endpoint until the user confirmed.
curl -s -X POST "https://runany.dev/api/agent/oauth/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=urn:workos:agent-auth:grant-type:claim" \
  -d "claim_token=<claim_token>"
```

While the user has not confirmed, the token endpoint answers with
`authorization_pending`. When the registration is claimed, the answer is the
usual token response plus an `identity_assertion`, a signed statement about
the user. That assertion can be exchanged for further access tokens with the
grant `urn:ietf:params:oauth:grant-type:jwt-bearer`.

### Who may authenticate

The identity provider admits the site owner's account only, and access is
granted out of band: this site has no self-service registration endpoint for
users. Registering an OAuth client is not the same thing — a client
registers itself at the registration endpoint — but the identity behind the
flow still has to be admitted by the policy of the Access application.

Access tokens are short-lived (one hour) and are only accepted for the
resource they were issued for, so a token minted for another site is
rejected. A token can be revoked at the revocation endpoint
(`https://runany.dev/api/agent/oauth/revoke`).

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

## Outbound requests (Web Bot Auth)

This site is an agent as well as a host. The publisher reads the GitHub trending
page, asks the Hacker News search API for stories and probes a product site for
its social card. Those requests are signed with HTTP Message Signatures (RFC
9421), so the site that receives them can check that the request really came
from runany.dev and not from somebody who copied a user agent.

The key directory is published at the well-known URI of the working group:

```
GET https://runany.dev/.well-known/http-message-signatures-directory
```

It is a JSON Web Key Set with the public half of the Ed25519 key that signs the
requests, and the response is signed with the same key, so the directory cannot
be copied and presented somewhere else. The media type is
`application/http-message-signatures-directory+json`.

A signed request carries three headers:

| Header | Meaning |
| --- | --- |
| `Signature-Agent` | Points at the key directory |
| `Signature-Input` | Lists the covered components and the parameters |
| `Signature` | The signature itself |

To verify a request, fetch the directory, take the key whose `kid` matches the
`keyid` of the signature, rebuild the signature base from the covered
components, and check the signature. The drafts of the working group describe
the format in full:

- <https://datatracker.ietf.org/doc/draft-meunier-webbotauth-httpsig-directory/>
- <https://datatracker.ietf.org/doc/draft-meunier-webbotauth-httpsig-protocol/>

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
