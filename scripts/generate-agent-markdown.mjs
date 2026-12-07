#!/usr/bin/env node
/**
 * Generate Markdown twins of every built HTML page for AI agents.
 *
 * Cloudflare's own "Markdown for Agents" edge converter is only available on
 * Pro/Business/Enterprise plans (on the Free plan the zone setting answers
 * "Not allowed to edit zone setting content_converter"), so this repo
 * publishes pre-built Markdown instead. A Pages Function
 * (functions/_middleware.js) serves the twin when a request carries
 * `Accept: text/markdown` and falls back to the HTML page otherwise.
 *
 * Each twin is written next to its HTML source as `index.md`:
 *   dist/blog/gomodel/index.html -> dist/blog/gomodel/index.md
 * so the Markdown URL mirrors the page URL, which is the layout the llms.txt
 * proposal (v2) describes ("/index.md" relative to the page URL).
 *
 * The output follows the shape Cloudflare's converter produces:
 *   1. YAML frontmatter with title / description / image
 *   2. the page body converted to Markdown
 *   3. JSON-LD preserved as a fenced json block
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import rehypeRemark from 'rehype-remark';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const distDir = path.join(repoRoot, 'apps/web/dist');

if (!fs.existsSync(distDir)) {
  console.error(`Build output not found: ${distDir}`);
  process.exit(1);
}

/** Site chrome rather than page content: dropped wherever it appears. */
const STRIP_TAGS = new Set([
  'script', 'style', 'noscript', 'svg', 'form', 'button', 'nav', 'header', 'footer', 'aside',
]);

/**
 * Class markers for chrome that lives inside otherwise content-bearing tags
 * (the "Related Posts" grid some posts render at the end of the article).
 */
const STRIP_CLASS_HINTS = ['not-prose'];

/**
 * The article body of a blog post is rendered inside a `.prose` container,
 * which holds the MDX slot and nothing else. Using it as the content root
 * keeps layout chrome (breadcrumbs, table of contents, share buttons, the
 * TL;DR summary box) out of the Markdown. Pages without a `.prose` container
 * fall back to `<main>`.
 */
const CONTENT_ROOT_CLASS = 'prose';

const walk = (node, fn) => {
  fn(node);
  if (node.children) for (const child of node.children) walk(child, fn);
};

const classNameOf = (node) => {
  const raw = node?.properties?.className;
  if (!raw) return '';
  return Array.isArray(raw) ? raw.join(' ') : String(raw);
};

const isChrome = (node) => {
  if (node.type !== 'element') return false;
  const cls = classNameOf(node).toLowerCase();
  return STRIP_CLASS_HINTS.some((hint) => cls.includes(hint));
};

/** Find the element that holds the page's actual content. */
const findContentRoot = (tree) => {
  let prose = null;
  let main = null;

  walk(tree, (node) => {
    if (node.type !== 'element') return;
    const cls = classNameOf(node).toLowerCase();
    if (!prose && cls.split(/\s+/).includes(CONTENT_ROOT_CLASS)) prose = node;
    if (!main && node.tagName === 'main') main = node;
  });

  return prose || main || tree;
};

/**
 * Astro renders Shiki-highlighted code blocks as
 * `<pre data-language="bash"><code><span class="line">…</span></code></pre>`.
 * rehype-remark only recognises the language from a `language-*` class on the
 * `<code>` element, so move it across before converting.
 */
const promoteCodeLanguage = (node) => {
  if (node.type === 'element' && node.tagName === 'pre') {
    const lang = node.properties?.dataLanguage;
    const code = (node.children || []).find(
      (c) => c.type === 'element' && c.tagName === 'code',
    );
    if (code && lang) {
      code.properties = code.properties || {};
      code.properties.className = [`language-${lang}`];
    }
  }
  for (const child of node.children || []) promoteCodeLanguage(child);
};

/** Strip chrome and re-root the tree on the content. */
const rehypeExtractContent = () => (tree) => {
  const root = findContentRoot(tree);

  const strip = (node) => {
    if (!node.children) return;
    node.children = node.children.filter((child) => {
      if (child.type === 'element') {
        if (STRIP_TAGS.has(child.tagName)) return false;
        if (isChrome(child)) return false;
      }
      strip(child);
      return true;
    });
  };
  strip(root);
  promoteCodeLanguage(root);

  tree.children = root.children || [];
};

/** Pull the metadata the Markdown frontmatter is built from. */
const extractMeta = (tree) => {
  const meta = {};
  const jsonLd = [];

  walk(tree, (node) => {
    if (node.type !== 'element') return;
    if (node.tagName === 'meta') {
      const { name, property, content } = node.properties || {};
      const key = name || property;
      if (key && content && meta[key] === undefined) meta[key] = content;
    }
    if (node.tagName === 'script' && node.properties?.type === 'application/ld+json') {
      const raw = (node.children || []).map((c) => c.value ?? '').join('').trim();
      if (raw) jsonLd.push(raw);
    }
  });

  return {
    title: meta.title || meta['og:title'] || '',
    description: meta.description || meta['og:description'] || '',
    image: meta.image || meta['og:image'] || '',
    // The whole map is kept so that the frontmatter can be built from any
    // meta tag the page carries, not only from the three picked above.
    meta,
    jsonLd,
  };
};

/**
 * The search discovery block that goes into the frontmatter.
 *
 * The site runs Cloudflare's Search for Agents, which publishes a search
 * endpoint at /.well-known/search. Cloudflare advertises that endpoint by
 * adding <meta name="agent:..."> tags to the HTML it serves, but that
 * happens at the edge: the tags are not part of the built HTML, so a
 * generator that reads the build output cannot find them.
 *
 * A client that asks for Markdown therefore has to be told about the
 * endpoint in the Markdown itself, which is what this block does. The
 * values match the ones Cloudflare injects into the HTML, so both
 * representations advertise the same endpoint.
 *
 * The endpoint keeps the literal {query} placeholder that agents replace
 * with their URL-encoded query.
 */
const AGENT_DOCUMENTATION = 'https://developers.cloudflare.com/ai-search/how-to/search-for-agents/';
const AGENT_INSTRUCTIONS =
  'Use this search API to find relevant content across this site with keywords or natural-language queries, instead of crawling individual pages. Results are returned in Markdown.';

/** Escape a YAML scalar so the frontmatter always parses. */
const yamlString = (value) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '""';
  if (/^[\w][\w .,'/&+()\-]*$/.test(text) && !/:\s/.test(text) && !text.endsWith(':')) {
    return text;
  }
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
};

/** Quote a scalar for the agent block, where the value is always a string. */
const yamlQuoted = (value) => `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** The origin of a URL, or an empty string when the URL cannot be parsed. */
const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};

/**
 * Build the agent block of the frontmatter.
 *
 * The site origin is taken from the page's own og:url, so the endpoint
 * always points at the domain the page is served from.
 */
const buildAgentBlock = (meta) => {
  const origin = originOf(meta['og:url'] || '');

  if (!origin) return [];

  return [
    'agent:',
    `  instructions: ${yamlQuoted(AGENT_INSTRUCTIONS)}`,
    `  endpoint: ${yamlQuoted(`${origin}/.well-known/search?q={query}`)}`,
    `  method: "GET"`,
    `  documentation: ${yamlQuoted(AGENT_DOCUMENTATION)}`,
  ];
};

const buildFrontmatter = (meta) => {
  const lines = ['---'];
  if (meta.title) lines.push(`title: ${yamlString(meta.title)}`);
  if (meta.description) lines.push(`description: ${yamlString(meta.description)}`);
  if (meta.image) lines.push(`image: ${yamlString(meta.image)}`);
  lines.push(...buildAgentBlock(meta.meta));
  lines.push('---');
  return lines.join('\n');
};

/** Collect every built HTML page. */
const htmlFiles = [];
const collectHtml = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectHtml(full);
    } else if (entry.name.endsWith('.html')) {
      htmlFiles.push(full);
    }
  }
};
collectHtml(distDir);

if (htmlFiles.length === 0) {
  console.error(`No HTML pages found under ${distDir}`);
  process.exit(1);
}

const processor = unified()
  .use(rehypeParse, { fragment: false })
  .use(rehypeExtractContent)
  .use(rehypeRemark)
  .use(remarkGfm)
  .use(remarkStringify, { bullet: '-', fences: true });

let written = 0;
let skipped = 0;

for (const file of htmlFiles) {
  const html = fs.readFileSync(file, 'utf8');
  const tree = processor.parse(html);
  const meta = extractMeta(tree);

  let body;
  try {
    // run() applies the transformers (hast -> mdast); stringify() then
    // serialises the mdast with remark-stringify.
    const mdast = await processor.run(tree);
    body = String(processor.stringify(mdast));
  } catch (error) {
    console.warn(`Skipping ${path.relative(distDir, file)}: ${error.message}`);
    skipped += 1;
    continue;
  }

  const sections = [buildFrontmatter(meta)];
  if (body.trim()) sections.push(body.trim());

  if (meta.jsonLd.length) {
    sections.push('```json\n' + meta.jsonLd.join('\n') + '\n```');
  }

  fs.writeFileSync(file.replace(/\.html$/, '.md'), sections.join('\n\n') + '\n', 'utf8');
  written += 1;
}

console.log(`Generated ${written} Markdown twins (${skipped} skipped).`);
