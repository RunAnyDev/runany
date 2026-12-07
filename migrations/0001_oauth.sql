-- Schema for the runany.dev authorization server.
--
-- Three tables hold the state of an OAuth 2.0 authorization server:
--
--   oauth_clients  clients registered by agents (RFC 7591)
--   oauth_codes    short lived authorization codes (RFC 6749 Section 4.1)
--   oauth_tokens   issued access tokens and their refresh tokens
--   oauth_claims   pending claim ceremonies of the agent registration
--                  profile in auth.md
--
-- Codes, tokens and secrets are never stored in the clear: the table holds
-- the SHA-256 hash of the value, so a dump of the database does not hand out
-- usable credentials.

CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_secret_hash TEXT,
  client_name TEXT,
  redirect_uris TEXT NOT NULL,
  grant_types TEXT NOT NULL,
  response_types TEXT NOT NULL,
  token_endpoint_auth_method TEXT NOT NULL,
  scope TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT,
  code_challenge TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL,
  resource TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT,
  scope TEXT NOT NULL,
  resource TEXT,
  refresh_token_hash TEXT,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_claims (
  claim_hash TEXT PRIMARY KEY,
  user_code TEXT NOT NULL,
  subject TEXT,
  email TEXT,
  scope TEXT NOT NULL,
  resource TEXT,
  expires_at INTEGER NOT NULL,
  claimed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS oauth_codes_expires ON oauth_codes (expires_at);
CREATE INDEX IF NOT EXISTS oauth_tokens_refresh ON oauth_tokens (refresh_token_hash);
CREATE INDEX IF NOT EXISTS oauth_tokens_expires ON oauth_tokens (expires_at);
CREATE INDEX IF NOT EXISTS oauth_claims_code ON oauth_claims (user_code);
