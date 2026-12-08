#!/usr/bin/env node
/**
 * Validate the published agent skills.
 *
 * The Agent Skills Discovery RFC v0.2.0 asks publishers to check that the
 * discovery index and the artifacts it points at agree with each other. This
 * script is that check:
 *
 *   1. Every skill folder holds a SKILL.md whose frontmatter follows the
 *      Agent Skills specification (name matches the folder, name format,
 *      description length).
 *   2. A fresh build of the index parses, carries the v0.2.0 "$schema" URI and
 *      a non-empty "skills" array.
 *   3. Every entry has a valid name, type, description, url and digest, and
 *      the name is unique.
 *   4. The artifact the url points at exists in the build output and its
 *      SHA-256 equals the digest in the index.
 *   5. The Pages Function that serves the subtree exists.
 *   6. The deploy workflow rebuilds when a skill or the generator changes,
 *      so a published skill cannot silently stop reaching production.
 *
 * Run with: node scripts/check-agent-skills.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  SCHEMA_URI,
  PUBLIC_PREFIX,
  collectSkills,
  generate,
  validateSources,
} from './generate-agent-skills.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

const skillsDir = path.join(repoRoot, 'skills');
const functionFile = path.join(repoRoot, 'functions/.well-known/agent-skills/[[path]].js');
const workflowFile = path.join(repoRoot, '.github/workflows/deploy-cloudflare-pages.yml');

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const VALID_TYPES = new Set(['skill-md', 'archive']);

const errors = [];

function fail(message) {
  errors.push(message);
}

// --- 1. The skill sources ----------------------------------------------------

for (const problem of validateSources(skillsDir)) {
  fail(problem);
}

// --- 2. Build a fresh index --------------------------------------------------

let index = null;
let outDir = null;

try {
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skills-'));
  index = generate({ skillsDir, outDir });
} catch (err) {
  fail(`Could not build the discovery index: ${err.message}`);
}

if (index) {
  // --- 3. The index shape ---------------------------------------------------

  if (index.$schema !== SCHEMA_URI) {
    fail(`index.json: "$schema" must be "${SCHEMA_URI}", found "${index.$schema}"`);
  }

  if (!Array.isArray(index.skills) || index.skills.length === 0) {
    fail('index.json: "skills" must be a non-empty array');
  } else {
    const seen = new Set();

    for (const [index_, entry] of index.skills.entries()) {
      const where = `index.json skills[${index_}]`;

      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        fail(`${where}: must be an object`);
        continue;
      }

      if (typeof entry.name !== 'string' || !NAME_PATTERN.test(entry.name)) {
        fail(`${where}: name "${entry.name}" must use lowercase letters, digits and single hyphens only`);
      } else {
        if (entry.name.length > 64) {
          fail(`${where}: name is ${entry.name.length} characters, the limit is 64`);
        }
        if (seen.has(entry.name)) {
          fail(`${where}: duplicate skill name "${entry.name}"`);
        }
        seen.add(entry.name);
      }

      if (!VALID_TYPES.has(entry.type)) {
        fail(`${where}: type "${entry.type}" must be "skill-md" or "archive"`);
      }

      if (typeof entry.description !== 'string' || !entry.description.trim()) {
        fail(`${where}: description must be a non-empty string`);
      } else if (entry.description.length > 1024) {
        fail(`${where}: description is ${entry.description.length} characters, the limit is 1024`);
      }

      if (typeof entry.url !== 'string' || !entry.url) {
        fail(`${where}: url is required`);
        continue;
      }

      if (!entry.url.startsWith(`${PUBLIC_PREFIX}/`)) {
        fail(`${where}: url "${entry.url}" must point at ${PUBLIC_PREFIX}/`);
      }

      if (typeof entry.digest !== 'string' || !DIGEST_PATTERN.test(entry.digest)) {
        fail(`${where}: digest must be "sha256:" followed by 64 lowercase hex characters`);
        continue;
      }

      // --- 4. The artifact the url points at ------------------------------

      const artifactPath = path.join(outDir, entry.url.slice(`${PUBLIC_PREFIX}/`.length));
      if (!fs.existsSync(artifactPath)) {
        fail(`${where}: url "${entry.url}" does not resolve to an artifact in the build output`);
        continue;
      }

      const actual = `sha256:${crypto.createHash('sha256').update(fs.readFileSync(artifactPath)).digest('hex')}`;
      if (actual !== entry.digest) {
        fail(`${where}: digest ${entry.digest} does not match the artifact bytes (${actual})`);
      }

      // A skill-md artifact is the SKILL.md file itself, an archive artifact
      // is a gzip tarball. The name of the file has to follow from the type.
      const artifactName = path.basename(artifactPath);
      if (entry.type === 'skill-md' && artifactName !== 'SKILL.md') {
        fail(`${where}: a skill-md artifact must be named SKILL.md, found "${artifactName}"`);
      }
      if (entry.type === 'archive' && artifactName !== `${entry.name}.tar.gz`) {
        fail(`${where}: an archive artifact must be named "${entry.name}.tar.gz", found "${artifactName}"`);
      }
    }

    // The index has to describe every skill in the source directory.
    const published = new Set(index.skills.map((entry) => entry.name));
    for (const skill of collectSkills(skillsDir)) {
      if (!published.has(skill.name)) {
        fail(`skills/${skill.folder}: the skill is not listed in the discovery index`);
      }
    }
  }
}

// --- 5. The Pages Function ---------------------------------------------------

if (!fs.existsSync(functionFile)) {
  fail(`functions/.well-known/agent-skills/[[path]].js: the Pages Function that serves the index is missing`);
} else {
  const source = fs.readFileSync(functionFile, 'utf-8');
  if (!source.includes(PUBLIC_PREFIX)) {
    fail('functions/.well-known/agent-skills/[[path]].js: the public path of the index is missing');
  }
  if (!source.includes('index.json')) {
    fail('functions/.well-known/agent-skills/[[path]].js: the index file name is missing');
  }
}

// --- 6. The deploy workflow --------------------------------------------------

if (!fs.existsSync(workflowFile)) {
  fail('.github/workflows/deploy-cloudflare-pages.yml: the deploy workflow is missing');
} else {
  const workflow = fs.readFileSync(workflowFile, 'utf-8');
  for (const trigger of ["'skills/**'", "'scripts/generate-agent-skills.mjs'"]) {
    if (!workflow.includes(trigger)) {
      fail(`.github/workflows/deploy-cloudflare-pages.yml: the deploy does not run for ${trigger}`);
    }
  }
}

// --- Report ------------------------------------------------------------------

if (outDir) {
  fs.rmSync(outDir, { recursive: true, force: true });
}

if (errors.length > 0) {
  console.error('Agent Skills validation failed:\n');
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(
  `Agent Skills OK: ${index.skills.length} skill${index.skills.length === 1 ? '' : 's'}, ` +
    `${index.skills.map((entry) => `${entry.name} (${entry.type})`).join(', ')}.`,
);
