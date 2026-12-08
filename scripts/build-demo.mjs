/**
 * Builds demo.html — a single self-contained file (inline CSS, JS and vendor
 * libraries, canned streaming responses) that can be previewed anywhere with
 * no server, no network and no API key.
 *
 *   node scripts/build-demo.mjs
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFile(path.join(root, p), 'utf8');

const [html, css, marked, purify, hljs, markdown, demo] = await Promise.all([
  read('public/index.html'),
  read('public/css/styles.css'),
  read('public/vendor/marked.js'),
  read('public/vendor/purify.js'),
  read('public/vendor/highlight.js'),
  read('public/js/markdown.js'),
  read('public/js/demo.js'),
]);

/** Inline a script body, escaping any closing tag sequence inside it. */
const inlineScript = (src) => `<script>\n${src.replace(/<\/script/gi, '<\\/script')}\n</script>`;

let out = html
  .replace(
    '<link rel="stylesheet" href="/css/styles.css" />',
    `<style>\n${css}\n</style>`,
  )
  .replace(
    /<script src="\/vendor\/marked\.js"><\/script>\s*<script src="\/vendor\/purify\.js"><\/script>\s*<script src="\/vendor\/highlight\.js"><\/script>\s*<script src="\/js\/markdown\.js"><\/script>\s*<script src="\/js\/app\.js"><\/script>/,
    [
      inlineScript(marked),
      inlineScript(purify),
      inlineScript(hljs),
      inlineScript(markdown),
      inlineScript(demo),
    ].join('\n'),
  )
  .replace('<title>Arena AI</title>', '<title>Arena AI — offline demo</title>')
  .replace(
    '<meta name="description" content="Arena AI — a fast, private, streaming chat interface for Claude and more." />',
    '<meta name="description" content="Arena AI — self-contained UI demo with canned streaming responses." />',
  );

if (out.includes('/css/styles.css') || out.includes('/js/app.js') || out.includes('/vendor/')) {
  throw new Error('Build failed: a local asset reference survived inlining.');
}

await fs.writeFile(path.join(root, 'demo.html'), out, 'utf8');
const kb = (Buffer.byteLength(out) / 1024).toFixed(0);
console.log(`demo.html written — ${kb} KB, fully self-contained`);
