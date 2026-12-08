#!/usr/bin/env node
/**
 * Generate the Agent Skills discovery index and the skill artifacts.
 *
 * Publishes what the Agent Skills Discovery RFC v0.2.0 describes:
 *
 *   https://github.com/cloudflare/agent-skills-discovery-rfc
 *
 * Output layout, inside the Astro build directory:
 *
 *   dist/.well-known/agent-skills/index.json          the discovery index
 *   dist/.well-known/agent-skills/<name>/SKILL.md      a "skill-md" artifact
 *   dist/.well-known/agent-skills/<name>.tar.gz        an "archive" artifact
 *
 * A skill that only ships a SKILL.md is distributed as "skill-md"; a skill
 * that also ships scripts, references or assets is bundled into a gzip
 * tarball and distributed as "archive". Both kinds carry the SHA-256 digest
 * of the artifact bytes, so a client can verify what it downloads.
 *
 * The digest is computed from the bytes that are actually written to disk,
 * never from the source file, so the index and the served artifact cannot
 * drift apart. The archive members are written deterministically (fixed
 * timestamp, owner, group, permissions and file order), so the same skill
 * produces the same tar bytes; the gzip wrapper around them comes from the
 * zlib of the running Node version, so the digest of an archive is stable
 * for a given build environment.
 *
 * Run with: node scripts/generate-agent-skills.mjs
 * Options:
 *   --skills <dir>   source directory holding the skill folders
 *                     (default: <repo>/skills)
 *   --out <dir>      output directory for the index and the artifacts
 *                     (default: <repo>/apps/web/dist/.well-known/agent-skills)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

/** The schema version this index is written for (RFC v0.2.0). */
export const SCHEMA_URI = 'https://schemas.agentskills.io/discovery/0.2.0/schema.json';

/** Public path of the discovery index. */
export const PUBLIC_PREFIX = '/.well-known/agent-skills';

/** A skill name: lowercase alphanumerics and single hyphens (Agent Skills spec). */
const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Maximum length of the description field (Agent Skills spec). */
const MAX_DESCRIPTION_LENGTH = 1024;

// --- Frontmatter -------------------------------------------------------------

/**
 * Read the YAML frontmatter of a SKILL.md.
 *
 * The Agent Skills frontmatter is a small, flat subset of YAML, so a focused
 * parser is enough and keeps the build free of a YAML dependency. It
 * understands scalars, folded (">") and literal ("|") block scalars and one
 * level of nested mapping, which covers everything the spec allows plus the
 * optional "metadata" map.
 */
export function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return null;

  const lines = match[1].split(/\r?\n/);
  const data = {};
  let currentKey = null;
  let currentMode = null;
  let currentLines = [];
  let nestedKey = null;

  const flush = () => {
    if (currentKey === null) return;
    const value = currentMode === 'folded'
      ? currentLines.join(' ').trim()
      : currentMode === 'literal'
        ? currentLines.join('\n')
        : currentLines.join('\n');

    if (currentMode === null) {
      data[currentKey] = value;
    } else {
      data[currentKey] = value;
    }
    currentKey = null;
    currentMode = null;
    currentLines = [];
    nestedKey = null;
  };

  for (const line of lines) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue;

    const indented = /^\s/.test(line);

    if (!indented) {
      flush();
      const kv = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(line);
      if (!kv) continue;
      const [, key, rest] = kv;

      if (rest === '>' || rest === '|' || rest === '>-' || rest === '|-') {
        currentKey = key;
        currentMode = rest.startsWith('>') ? 'folded' : 'literal';
        currentLines = [];
        continue;
      }

      if (rest === '') {
        // Either an empty scalar or a nested mapping. The nested map is
        // collected into an object so "metadata" keeps its keys.
        currentKey = key;
        currentMode = 'map';
        currentLines = [];
        nestedKey = null;
        continue;
      }

      currentKey = key;
      currentMode = null;
      currentLines = [rest];
      flush();
      continue;
    }

    // Indented line: either a continuation of the current block scalar or a
    // key of the nested mapping.
    if (currentMode === 'folded' || currentMode === 'literal') {
      currentLines.push(line.trim());
      continue;
    }

    if (currentMode === 'map') {
      const kv = /^\s+([A-Za-z0-9_.-]+):\s*(.*)$/.exec(line);
      if (!kv) continue;
      if (nestedKey === null) {
        data[currentKey] = {};
        nestedKey = kv[1];
        data[currentKey][nestedKey] = kv[2];
      } else {
        data[currentKey][nestedKey] = kv[2];
      }
    }
  }

  flush();

  return data;
}

/** The description may be written as a folded block; normalize whitespace. */
function normalizeDescription(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

// --- Skill discovery ---------------------------------------------------------

/**
 * List the skill folders in the source directory.
 *
 * Every subdirectory that holds a SKILL.md is a skill. The folder name has to
 * match the "name" field of the frontmatter, as the Agent Skills spec
 * requires.
 */
export function collectSkills(skillsDir) {
  if (!fs.existsSync(skillsDir)) return [];

  const skills = [];

  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;

    const dir = path.join(skillsDir, entry.name);
    const skillFile = path.join(dir, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;

    const text = fs.readFileSync(skillFile, 'utf-8');
    const frontmatter = parseFrontmatter(text) || {};

    skills.push({
      dir,
      folder: entry.name,
      name: frontmatter.name ?? entry.name,
      description: normalizeDescription(frontmatter.description),
      license: frontmatter.license ?? null,
      files: listFiles(dir),
    });
  }

  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

/** Every file in a skill folder, relative to the folder, sorted by path. */
function listFiles(dir) {
  const files = [];

  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.DS_Store') continue;
      const full = path.join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        const stat = fs.statSync(full);
        files.push({
          name: rel,
          path: full,
          size: stat.size,
          executable: (stat.mode & 0o111) !== 0,
        });
      }
    }
  };

  walk(dir, '');
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

// --- Archive building --------------------------------------------------------

const TAR_BLOCK = 512;

/**
 * Build a reproducible gzip tarball from the files of a skill folder.
 *
 * The archive holds the skill directory contents at its root, as the RFC
 * requires: SKILL.md sits at the top level next to scripts/, references/ and
 * assets/. Timestamps, owner and group are fixed so that the same skill
 * always produces the same bytes, and therefore the same digest.
 */
export function buildArchive(files) {
  const blocks = [];

  // Directories first, so an empty directory survives the round trip.
  const dirs = new Set();
  for (const file of files) {
    const parts = file.name.split('/');
    parts.pop();
    let current = '';
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      dirs.add(current);
    }
  }

  for (const dir of [...dirs].sort()) {
    blocks.push(tarHeader(`${dir}/`, 0, 0o755, '5'));
  }

  for (const file of files) {
    const content = fs.readFileSync(file.path);
    const mode = file.executable ? 0o755 : 0o644;
    blocks.push(tarHeader(file.name, content.length, mode, '0'));
    blocks.push(content);

    const padding = (TAR_BLOCK - (content.length % TAR_BLOCK)) % TAR_BLOCK;
    if (padding > 0) blocks.push(Buffer.alloc(padding, 0));
  }

  // Two zero blocks mark the end of a tar archive.
  blocks.push(Buffer.alloc(TAR_BLOCK * 2, 0));

  // Node writes a zero gzip timestamp, so the output is byte stable.
  return zlib.gzipSync(Buffer.concat(blocks), { level: 9 });
}

/** Build one 512 byte ustar header block. */
function tarHeader(name, size, mode, typeflag) {
  const header = Buffer.alloc(TAR_BLOCK, 0);
  const [prefix, shortName] = splitName(name);

  writeString(header, 0, 100, shortName);
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0); // uid
  writeOctal(header, 116, 8, 0); // gid
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, 0); // mtime, fixed for reproducible archives
  header.write('        ', 148, 8, 'ascii'); // checksum placeholder
  header.write(typeflag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  writeString(header, 265, 32, 'runany');
  writeString(header, 297, 32, 'runany');
  writeOctal(header, 329, 8, 0); // devmajor
  writeOctal(header, 337, 8, 0); // devminor
  writeString(header, 345, 155, prefix);

  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');

  return header;
}

/** Split a path into the ustar prefix and name fields when it is too long. */
function splitName(name) {
  if (name.length <= 100) return ['', name];

  const parts = name.split('/');
  for (let i = parts.length - 1; i > 0; i -= 1) {
    const prefix = parts.slice(0, i).join('/');
    const rest = parts.slice(i).join('/');
    if (prefix.length <= 155 && rest.length <= 100) return [prefix, rest];
  }

  throw new Error(`File path is too long for a tar archive: ${name}`);
}

/** Write a NUL terminated string into a fixed width header field. */
function writeString(buffer, offset, length, value) {
  const written = buffer.write(value, offset, length - 1, 'utf-8');
  buffer.fill(0, offset + written, offset + length - 1);
  buffer[offset + length - 1] = 0;
}

/** Write an octal number into a fixed width header field. */
function writeOctal(buffer, offset, length, value) {
  const digits = value.toString(8).padStart(length - 1, '0');
  buffer.write(digits, offset, length - 1, 'ascii');
  buffer[offset + length - 1] = 0;
}

// --- Generation --------------------------------------------------------------

/**
 * Write the discovery index and the skill artifacts into the output
 * directory. Returns the index that was written.
 */
export function generate({ skillsDir, outDir }) {
  const skills = collectSkills(skillsDir);

  // Start from a clean directory so a removed skill cannot leave a stale
  // artifact behind that the index no longer lists.
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const entries = [];

  for (const skill of skills) {
    const isArchive = skill.files.length > 1;

    let artifactName;
    let bytes;

    if (isArchive) {
      artifactName = `${skill.name}.tar.gz`;
      bytes = buildArchive(skill.files);
    } else {
      artifactName = `${skill.name}/SKILL.md`;
      bytes = fs.readFileSync(path.join(skill.dir, 'SKILL.md'));
    }

    const artifactPath = path.join(outDir, artifactName);
    fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
    fs.writeFileSync(artifactPath, bytes);

    entries.push({
      name: skill.name,
      type: isArchive ? 'archive' : 'skill-md',
      description: skill.description,
      url: `${PUBLIC_PREFIX}/${artifactName}`,
      digest: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`,
    });
  }

  const index = { $schema: SCHEMA_URI, skills: entries };
  fs.writeFileSync(path.join(outDir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);

  return index;
}

/**
 * Validate the skill folders against the Agent Skills spec. Returns a list of
 * problems; an empty list means the sources are well formed.
 */
export function validateSources(skillsDir) {
  const problems = [];
  const skills = collectSkills(skillsDir);

  if (skills.length === 0) {
    problems.push(`${skillsDir}: no skill folder with a SKILL.md was found`);
    return problems;
  }

  const seen = new Set();

  for (const skill of skills) {
    const where = `${skill.folder}/SKILL.md`;

    if (skill.name !== skill.folder) {
      problems.push(`${where}: frontmatter name "${skill.name}" does not match the folder name "${skill.folder}"`);
    }

    if (skill.name.length > 64) {
      problems.push(`${where}: name is ${skill.name.length} characters, the limit is 64`);
    }

    if (!NAME_PATTERN.test(skill.name)) {
      problems.push(`${where}: name "${skill.name}" must use lowercase letters, digits and single hyphens only`);
    }

    if (seen.has(skill.name)) {
      problems.push(`${where}: duplicate skill name "${skill.name}"`);
    }
    seen.add(skill.name);

    if (!skill.description) {
      problems.push(`${where}: frontmatter is missing a "description"`);
    } else if (skill.description.length > MAX_DESCRIPTION_LENGTH) {
      problems.push(`${where}: description is ${skill.description.length} characters, the limit is ${MAX_DESCRIPTION_LENGTH}`);
    }

    const skillFile = path.join(skill.dir, 'SKILL.md');
    const text = fs.readFileSync(skillFile, 'utf-8');
    if (!text.startsWith('---')) {
      problems.push(`${where}: missing YAML frontmatter`);
    }
  }

  return problems;
}

// --- CLI ---------------------------------------------------------------------

function parseArgs(argv) {
  const options = {
    skillsDir: path.join(repoRoot, 'skills'),
    outDir: path.join(repoRoot, 'apps/web/dist/.well-known/agent-skills'),
  };

  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--skills') options.skillsDir = path.resolve(argv[++i]);
    else if (argv[i] === '--out') options.outDir = path.resolve(argv[++i]);
  }

  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));

  const problems = validateSources(options.skillsDir);
  if (problems.length > 0) {
    console.error('Agent Skills sources are invalid:\n');
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }

  const index = generate(options);

  console.log(
    `Agent Skills index written: ${index.skills.length} skill${index.skills.length === 1 ? '' : 's'} -> ${path.relative(repoRoot, options.outDir)}`,
  );
  for (const entry of index.skills) {
    console.log(`  - ${entry.name} (${entry.type}) -> ${entry.url}`);
  }
}

// Only run when invoked directly, so the validator can import the helpers.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
