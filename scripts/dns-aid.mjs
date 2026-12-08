#!/usr/bin/env node
/**
 * DNS for AI Discovery (DNS-AID) records for runany.dev — publish and verify.
 *
 * DNS-AID publishes ServiceMode SVCB records under the `_agents` namespace so an
 * agent can discover this site's endpoints from DNS instead of crawling a
 * homepage. The layout follows draft-mozleywilliams-dnsop-dnsaid-02 (an
 * individual IETF draft, not an adopted standard) plus the convention that
 * agent-readiness tooling checks:
 *
 *   _index._agents.runany.dev.  SVCB 1 runany.dev. alpn="h3,h2,http/1.1" port=443 mandatory="alpn,port"
 *   _a2a._agents.runany.dev.    SVCB 1 runany.dev. alpn="h3,h2,http/1.1" port=443 mandatory="alpn,port" key65010="bap=a2a/1"
 *   _index._agents.runany.dev.  TXT  "agents=knowledge:a2a"
 *
 * Notes on the choices, so nobody has to re-derive them:
 *   - SVCB, not HTTPS. The draft defines every discovery record as SVCB, and an
 *     HTTPS RR's owner name is the origin a client connects to — an underscored
 *     origin cannot carry a public x.509 certificate.
 *   - ServiceMode (priority 1), not AliasMode. The `_index`/`_a2a` names are
 *     published in ServiceMode because that is what the discovery tooling reads.
 *   - TargetName `runany.dev` carries no underscore, as Section 3.2 requires:
 *     the index is reached over TLS.
 *   - alpn lists the protocols this edge actually negotiates. Advertising an
 *     unregistered ALPN id such as "a2a" would send a conforming client into a
 *     handshake the origin cannot finish, so the agent protocol is carried in
 *     key65010 instead.
 *   - key65010 is the numeric presentation form required for the draft's
 *     experimental `bap` parameter until IANA assigns a code point. Per the
 *     draft, unregistered keys stay out of `mandatory` so clients that do not
 *     understand them can still use the record.
 *   - The zone is DNSSEC-signed by Cloudflare. The chain of trust also needs a
 *     DS record at the registrar (Namecheap), otherwise validating resolvers
 *     return no AD flag and the discovery answer is unauthenticated.
 *
 * Usage:
 *   node scripts/dns-aid.mjs verify    # check the live records + DNSSEC state
 *   node scripts/dns-aid.mjs ds         # print the DS record to paste at the registrar
 *   node scripts/dns-aid.mjs publish    # (re)create the records through the cf CLI
 *
 * `verify` reproduces the scanner's pass condition: at least one ServiceMode
 * record carrying an alpn parameter, and every answer DNSSEC-validated (AD=true).
 */

import { execFileSync } from 'node:child_process';

const ZONE = 'runany.dev';
const DOH = 'https://cloudflare-dns.com/dns-query';

/** The names the agent-readiness scanner queries under `_agents`. */
const LABELS = ['_index', '_a2a', '_mcp'];
const TYPES = { SVCB: 64, HTTPS: 65, TXT: 16 };

/** Records this site publishes. `_mcp` is deliberately absent: there is no MCP server. */
const RECORDS = [
  {
    type: 'SVCB',
    name: '_index._agents',
    value: 'alpn="h3,h2,http/1.1" port=443 mandatory="alpn,port"',
  },
  {
    type: 'SVCB',
    name: '_a2a._agents',
    value: 'alpn="h3,h2,http/1.1" port=443 mandatory="alpn,port" key65010="bap=a2a/1"',
  },
  {
    type: 'TXT',
    name: '_index._agents',
    content: 'agents=knowledge:a2a',
  },
];

/** Query a DNS-over-HTTPS JSON resolver. */
async function doh(name, type) {
  const url = `${DOH}?name=${encodeURIComponent(name)}&type=${type}&do=1`;
  const response = await fetch(url, { headers: { accept: 'application/dns-json' } });

  if (!response.ok) throw new Error(`${type} ${name}: resolver responded ${response.status}`);

  return response.json();
}

/** Parse an SVCB/HTTPS answer in presentation format ("1 host. alpn=h2 port=443"). */
function parseSvc(data) {
  const fields = [];
  let current = '';
  let quoted = false;

  for (const ch of data.trim()) {
    if (ch === '"') {
      quoted = !quoted;
      current += ch;
    } else if ((ch === ' ' || ch === '\t') && !quoted) {
      if (current) fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current) fields.push(current);

  const record = { priority: Number.parseInt(fields[0], 10), target: '', alpn: [], port: 0, mandatory: [], custom: [] };

  record.target = (fields[1] || '').replace(/\.$/, '');

  for (const field of fields.slice(2)) {
    const eq = field.indexOf('=');
    const key = (eq === -1 ? field : field.slice(0, eq)).toLowerCase();
    const value = eq === -1 ? '' : field.slice(eq + 1).replace(/^"|"$/g, '');

    if (key === 'alpn') record.alpn = value.split(',').filter(Boolean);
    else if (key === 'port') record.port = Number.parseInt(value, 10);
    else if (key === 'mandatory') record.mandatory = value.split(',').filter(Boolean);
    else if (!['ipv4hint', 'ipv6hint', 'no-default-alpn', 'ech', 'dohpath'].includes(key)) record.custom.push(key);
  }

  return record;
}

/** Verify the published records the way the scanner does. */
async function verify() {
  console.log(`DNS-AID verification for ${ZONE}\n`);

  const records = [];
  let allValidated = true;
  const txtEntries = [];

  for (const label of LABELS) {
    const owner = `${label}._agents.${ZONE}`;

    for (const type of ['SVCB', 'HTTPS']) {
      const reply = await doh(owner, type);
      const answers = (reply.Answer || []).filter((a) => a.type === TYPES[type]);

      if (!answers.length) {
        console.log(`  ${type.padEnd(5)} ${owner.padEnd(34)} no record`);
        continue;
      }

      for (const answer of answers) {
        const parsed = parseSvc(answer.data);
        const validServiceMode = parsed.priority > 0 && parsed.alpn.length > 0;
        const signed = (reply.Answer || []).some((a) => a.type === 46);

        if (!reply.AD) allValidated = false;

        records.push({ owner, type, ...parsed, validServiceMode, signed });

        console.log(
          `  ${type.padEnd(5)} ${owner.padEnd(34)} ${answer.data}\n` +
            `        mode=${parsed.priority > 0 ? 'service' : 'alias'} alpn=[${parsed.alpn.join(',')}] ` +
            `port=${parsed.port} mandatory=[${parsed.mandatory.join(',')}]` +
            `${parsed.custom.length ? ` custom=[${parsed.custom.join(',')}]` : ''}\n` +
            `        validServiceMode=${validServiceMode} rrsig=${signed} dnssecValidated=${reply.AD}`,
        );
      }
    }
  }

  const txt = await doh(`_index._agents.${ZONE}`, 'TXT');
  for (const answer of (txt.Answer || []).filter((a) => a.type === TYPES.TXT)) {
    txtEntries.push(answer.data.replace(/^"|"$/g, ''));
  }
  console.log(`  TXT   _index._agents.${ZONE.padEnd(20)} ${txtEntries.join(', ') || 'no record'}`);

  const service = records.filter((r) => r.validServiceMode).length;
  const alias = records.filter((r) => r.priority === 0).length;

  console.log(`\n  serviceRecordCount = ${service}`);
  console.log(`  aliasRecordCount   = ${alias}`);
  console.log(`  txtIndexEntryCount = ${txtEntries.length}`);
  console.log(`  dnssecValidated    = ${allValidated}`);

  if (!records.length) {
    console.log('\n  RESULT: fail — DNS-AID entrypoint records not found');
    process.exitCode = 1;
  } else if (!service) {
    console.log('\n  RESULT: fail — records found, but none is a valid ServiceMode record with an alpn parameter');
    process.exitCode = 1;
  } else if (!allValidated) {
    console.log('\n  RESULT: fail — records found, but DNSSEC was not validated (publish the DS record at the registrar)');
    process.exitCode = 1;
  } else {
    console.log(`\n  RESULT: pass — ${service} ServiceMode record(s), DNSSEC-validated`);
  }
}

/** Print the DS record that has to exist at the registrar for the chain to validate. */
function ds() {
  const raw = execFileSync('cf', ['dns', 'dnssec', 'get', '-z', ZONE], { encoding: 'utf8' });
  const dnssec = JSON.parse(raw);

  console.log(`Cloudflare DNSSEC status for ${ZONE}: ${dnssec.status}\n`);
  console.log('Add this DS record at the registrar (Namecheap → Domain List → Manage → Advanced DNS → DNSSEC):\n');
  console.log(`  Key Tag:     ${dnssec.key_tag}`);
  console.log(`  Algorithm:   ${dnssec.algorithm} (ECDSAP256SHA256)`);
  console.log(`  Digest Type: ${dnssec.digest_type} (SHA-256)`);
  console.log(`  Digest:      ${dnssec.digest}`);
  console.log(`\n${dnssec.ds}`);
  console.log('\nThe DS must be published at the registrar before validating resolvers set AD=true.');
}

/** Create the records through the cf CLI, skipping any that already exist. */
function publish() {
  for (const record of RECORDS) {
    const body =
      record.type === 'TXT'
        ? { type: 'TXT', name: record.name, ttl: 300, proxied: false, content: record.content }
        : {
            type: 'SVCB',
            name: record.name,
            ttl: 300,
            proxied: false,
            data: { priority: 1, target: ZONE, value: record.value },
          };

    try {
      execFileSync('cf', ['dns', 'records', 'create', '-z', ZONE, '--body', JSON.stringify(body)], {
        encoding: 'utf8',
      });
      console.log(`  created  ${record.type} ${record.name}.${ZONE}`);
    } catch (error) {
      const output = `${error.stdout || ''}${error.stderr || ''}`;
      if (output.includes('identical record already exists')) {
        console.log(`  exists  ${record.type} ${record.name}.${ZONE}`);
      } else {
        console.error(`  FAILED   ${record.type} ${record.name}.${ZONE}: ${output.trim()}`);
        process.exitCode = 1;
      }
    }
  }
}

const command = process.argv[2] || 'verify';

if (command === 'verify') await verify();
else if (command === 'ds') ds();
else if (command === 'publish') publish();
else {
  console.error(`Unknown command "${command}". Use verify, ds or publish.`);
  process.exitCode = 2;
}
