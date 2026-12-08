/**
 * Smoke-checks the built demo.html so CI fails loudly if the single-file
 * contract breaks (external assets sneaking back in, missing DOM hooks,
 * syntactically broken inline scripts).
 *
 *   node scripts/check-demo.mjs            # check ./demo.html
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = process.argv[2] || path.join(root, 'demo.html');

const problems = [];
const notes = [];
const fail = (m) => problems.push(m);

const html = await fs.readFile(file, 'utf8').catch(() => {
  fail(`${file} is missing — run "npm run build:demo" first`);
  return '';
});

if (html) {
  /* ---- 1. self-contained: no external or root-relative assets ---- */
  const refs = [...html.matchAll(/\s(?:src|href)\s*=\s*"([^"]+)"/gi)].map((m) => m[1]);
  const external = refs.filter((r) => /^(https?:)?\/\//i.test(r) || /^\/(?!\/)/.test(r));
  if (external.length) fail(`external/root-relative assets: ${[...new Set(external)].slice(0, 5).join(', ')}`);
  else notes.push(`no external asset references (${refs.length} inline/data refs)`);

  /* ---- 2. required DOM hooks exist ---- */
  const ids = [
    'app', 'thread', 'chatScroll', 'prompt', 'form', 'sendBtn', 'stopBtn',
    'modelBtn', 'modelList', 'modelPop', 'convScroll', 'welcome', 'suggestGrid',
    'settingsSheet', 'toasts', 'themeToggle', 'streamLabel',
  ];
  const missing = ids.filter((id) => !new RegExp(`id="${id}"`).test(html));
  if (missing.length) fail(`missing DOM ids: ${missing.join(', ')}`);
  else notes.push(`${ids.length} DOM hooks present`);

  /* ---- 3. inline scripts compile ---- */
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  if (scripts.length < 5) fail(`expected the vendor + app bundles inline, found ${scripts.length} script blocks`);
  scripts.forEach((code, i) => {
    try {
      // compile only — nothing is executed
      new Function(code);
    } catch (err) {
      fail(`inline script #${i + 1} does not parse: ${err.message}`);
    }
  });
  if (!problems.length) notes.push(`${scripts.length} inline script blocks parse`);

  /* ---- 4. the icon sprite survived ---- */
  if (!html.includes('id="i-spark"')) fail('SVG icon sprite missing');

  /* ---- 5. demo must announce itself ---- */
  if (!/canned data/i.test(html)) fail('demo banner text missing — users could mistake it for live output');

  /* ---- 6. access gate must be present and armed ---- */
  if (!/id="gate"/.test(html)) fail('access gate markup missing');
  if (!/__ARENA_ACCESS_HASH__/.test(html)) fail('gate config placeholder missing');
  const armed = /window\.__ARENA_ACCESS_HASH__\s*=\s*"pbkdf2\$/.test(html);
  if (!armed) fail('gate is NOT armed — build with ARENA_ACCESS_HASH (or access-hash.txt) set');
  else notes.push('access gate armed with a PBKDF2 hash');

  /* ---- 7. the plaintext password must never appear in the build ---- */
  const plain = process.env.ARENA_ACCESS_PASSWORD;
  if (plain && html.includes(plain)) fail('plaintext access password leaked into the build');

  /* ---- 8. no server secrets in a static bundle ---- */
  for (const [label, re] of [
    ['Arena API key', /sk-arena-[0-9a-f]{16,}/i],
    ['session secret', /ARENA_SESSION_SECRET\s*[:=]\s*["'][^"']{8,}/],
  ]) {
    if (re.test(html)) fail(`${label} found in the static build`);
  }
}

const kb = (Buffer.byteLength(html) / 1024).toFixed(0);

if (problems.length) {
  console.error(`✖ ${path.basename(file)} failed ${problems.length} check(s):`);
  problems.forEach((p) => console.error('   • ' + p));
  process.exit(1);
}

console.log(`✔ ${path.basename(file)} — ${kb} KB, self-contained and wired up`);
notes.forEach((n) => console.log('   • ' + n));
