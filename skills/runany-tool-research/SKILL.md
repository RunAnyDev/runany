---
name: runany-tool-research
description: Research a developer tool, CLI, AI product, or self-hosted service from primary sources and write a verified runany.dev-style setup guide. Use when writing or fact-checking a tool write-up, verifying install commands, CLI flags, versions, licenses, or pricing before publishing, or deciding what a project actually does from its README, docs, and release notes.
license: MIT
metadata:
  author: runany.dev
  version: "1.0"
---

# runany.dev tool research

How to research a tool and write a guide that survives a reader trying the
steps the same day. Every factual sentence in a runany.dev article has to be
traceable to a source that was actually read. A plausible-sounding flag or an
invented version number is the fastest way to lose a reader's trust, so the
rules below are about sourcing, not style.

## Source order

Read in this order and stop trusting a lower tier when a higher one answers
the question.

1. The project's own `README.md`, `docs/`, or `llms.txt`, read end to end.
2. The GitHub REST API for repository metadata: `GET https://api.github.com/repos/{owner}/{repo}`
   returns `description`, `stargazers_count`, `license.spdx_id`, `default_branch`,
   `pushed_at`, and `topics`. Read the metadata instead of guessing the license.
3. The latest release: `GET /repos/{owner}/{repo}/releases/latest`, or
   `git ls-remote --tags https://github.com/{owner}/{repo}.git` for the tag list.
4. The source tree when the package manifest settles a question the docs leave
   open: `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `wrangler.toml`,
   `Dockerfile`, `Makefile`.
5. The official site or documentation portal as the canonical statement of
   product behaviour.
6. The project blog or an official announcement, as a fallback only.

A search result snippet is not a source. Open the page.

## Rules that are not negotiable

- Never invent a version number, star count, license, dependency, environment
  variable, default port, CLI flag, configuration key, API endpoint, or pricing
  tier. If the README does not say it, do not write it.
- Copy install commands, code blocks, configuration snippets, and environment
  variable names character for character. If a snippet is reformatted for
  readability, link to the original.
- Match the project's own package manager. A `pnpm` project is not installed
  with `npm install`, a `uv` project not with `pip install`, a Rust project not
  with `go build`.
- Do not claim a feature exists ("supports streaming", "ships with
  authentication", "includes rate limiting") unless a document you read
  confirms it.
- Do not mix up tools with similar names. Check the repository path, the
  package name, and the domain before writing the first sentence.
- Do not reuse commands from an earlier write-up without re-reading them
  against the current release. APIs and flags change.

## When the sources do not answer the question

Read the relevant documentation page end to end, then check the project's
issues, discussions, and releases. If the gap is still open, leave the claim
out. A guide that stops at the edge of what is documented is still useful; a
guide with an invented default port is worse than no guide.

If a missing fact is load bearing for the whole article, say so explicitly and
resolve it before writing.

## Research workflow

1. **Fix the subject.** Get the exact repository, package, or product URL. One
   wrong character in a package name points at a different project with a
   similar name.
2. **Read three distinct pages** before drafting: the README, plus two of the
   docs site, the package registry page, the release notes, or an issue
   thread. A page that returns no text counts as not read. If three sources
   are unreachable, skip the project instead of writing a thin article.
3. **Collect the facts as you read**, not afterwards: version, license,
   install command, runtime requirements, entry points, configuration surface,
   deployment model, and the one thing that would make a reader give up.
4. **Check the currency.** Compare the version in the documentation with the
   latest release tag. If a version cannot be verified, write "current main
   branch" or leave the version out.
5. **Draft from the evidence.** Every sentence about the tool traces to a note
   from step 3.
6. **Verify the install path end to end** when the project is small enough to
   try. A guide whose first command fails is a broken guide.

## What a finished guide contains

The article body is prose first. Write the analysis into the sections where it
belongs instead of stacking a fixed checklist of sections at the end.

- A title of at most 60 characters and a description of 150 to 200 characters
  that say what the tool is and why it is worth the reader's time.
- A one-sentence summary the reader can lift into their own notes.
- At least 1,100 words, at least five `##` sections on distinct angles (what
  it is, how it works, how to run it, what to watch for), at least two code
  blocks with a language identifier, at least one table with two data rows,
  at least one inline illustration with descriptive alt text, and at least
  three cited source pages.
- A source note listing the project page, the source repository, the verified
  license, and the announcement or launch thread when there is one.
- Commands exactly as the project documents them, each code block tagged with
  its language.
- Internal notes, prompt text, and generator details kept out of the body.

## Categories

Pick the one that matches the article: `ai-setup` for AI tools and local
inference, `tutorial` for step-by-step guides, `dev-tools` for editors, CLIs,
and developer tooling, `self-hosted` for services you run on a VPS or in
Docker, `review` for product assessments, `news` for announcements and
updates.

## Pre-publish checklist

- Repository metadata fetched from the API matches what the article says.
- The version in the article matches the latest release tag.
- Every install command, flag, environment variable, port, and configuration
  key was copied from the project's own documentation.
- The package manager in the install command matches the project's lockfile.
- Every "the project supports X" sentence has a source behind it.
- The source note names the repository and the official site.

## Common failure modes

- **Recalled install commands.** The memorized `npm install -g` for a tool that
  ships `curl -fsSL https://... | sh`. Check the README.
- **Invented configuration.** A `.env` key that does not exist. Read the
  configuration reference, not the example.
- **Stale flags.** A flag renamed two releases ago. Check the current
  `--help` output or the CLI reference.
- **Two similar tools.** A CLI with the same name as a different project.
  Verify the repository path and the domain before the first sentence.
- **Silent gaps.** A statement that sounds right but has no source behind it.
  If no note supports it, cut it.
