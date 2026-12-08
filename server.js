/**
 * Arena AI — premium chat server
 * -------------------------------------------------------------
 *  • Serves the static UI from ./public  (no CDN dependencies)
 *  • Keeps the API key server-side only
 *  • Streams tokens to the browser over SSE
 *  • Speaks both Arena endpoint dialects:
 *      - /v1/messages   (Anthropic-style: Claude, Gemini, Qwen, ...)
 *      - /v1/responses  (OpenAI-style:  GPT, Grok, Muse, ...)
 *  • Discovers the live model catalogue from /v1/models
 */

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  verifyPassword,
  isSupportedHash,
  makeSessionSecret,
  issueSession,
  verifySession,
  parseCookies,
  sessionCookie,
  clearedCookie,
  Throttle,
} from './lib/auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

const configPath = path.join(__dirname, 'config.json');
let config = {};
try {
  config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
} catch {
  console.warn('config.json missing or unreadable — using defaults.');
}

const API_BASE = process.env.ARENA_BASE_URL || config.baseUrl || 'https://api.arena.ai';
const API_KEY = process.env.ARENA_API_KEY || config.apiKey || '';
const DEFAULT_MODEL = config.model || 'claude-sonnet-5-5';
const PORT = Number(process.env.PORT || config.port || 8000);
const HOST = process.env.HOST || '0.0.0.0';

const DEFAULT_SYSTEM = (
  config.systemPrompt ||
  [
    'You are Arena AI, a precise, warm and highly capable assistant.',
    'Format answers with clean GitHub-flavoured Markdown: short paragraphs,',
    'headings only when they help, bullet lists for enumerations, and tables',
    'for comparisons. Always fence code in triple backticks with the correct',
    'language tag. Never invent facts; say when you are unsure.',
  ].join(' ')
).trim();

const keyConfigured = Boolean(API_KEY) && !API_KEY.includes('YOUR_');

/* ------------------------------------------------------------------ */
/* Access control                                                      */
/* ------------------------------------------------------------------ */

// Password hash (never the password itself). Accepts a PBKDF2 hash minted by
// scripts/hash-password.mjs, a scrypt hash, or — for local convenience only —
// a plain value in ARENA_ACCESS_PASSWORD.
const ACCESS_HASH = (process.env.ARENA_ACCESS_HASH || config.accessHash || '').trim();
const ACCESS_PLAIN = (process.env.ARENA_ACCESS_PASSWORD || config.accessPassword || '').trim();
const AUTH_ENABLED = Boolean(ACCESS_HASH || ACCESS_PLAIN);
const AUTH_PLAIN_FALLBACK = !isSupportedHash(ACCESS_HASH) && Boolean(ACCESS_PLAIN);

if (AUTH_ENABLED && AUTH_PLAIN_FALLBACK) {
  console.warn('⚠  Access password is stored in plaintext. Run `npm run hash:password` and use the hash instead.');
}

// Session signing secret: keep it stable across restarts when possible.
const SESSION_SECRET = process.env.ARENA_SESSION_SECRET || config.sessionSecret || makeSessionSecret();
if (!process.env.ARENA_SESSION_SECRET && !config.sessionSecret) {
  console.warn('⚠  Ephemeral session secret — sessions end on restart. Set ARENA_SESSION_SECRET to persist.');
}

const SESSION_TTL_MS = Number(process.env.ARENA_SESSION_TTL_MS || config.sessionTtlMs || 8 * 60 * 60 * 1000);
const COOKIE_SECURE =
  process.env.ARENA_COOKIE_SECURE === 'true' ||
  config.cookieSecure === true ||
  (process.env.ARENA_COOKIE_SECURE !== 'false' && Boolean(process.env.HTTPS || process.env.NODE_ENV === 'production'));

const throttle = new Throttle({ free: 4, base: 30_000, max: 15 * 60_000 });
setInterval(() => throttle.sweep(), 10 * 60_000).unref?.();

/** Verify a submitted password against the configured secret. */
function checkPassword(candidate) {
  if (!AUTH_ENABLED) return true;
  if (AUTH_PLAIN_FALLBACK) {
    const a = Buffer.from(String(candidate ?? ''));
    const b = Buffer.from(ACCESS_PLAIN);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  return verifyPassword(candidate, ACCESS_HASH);
}

function clientKey(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || 'unknown';
}

/**
 * True when the request carries a valid session — either the HttpOnly cookie
 * (same-origin) or an `Authorization: Bearer <token>` header (cross-origin,
 * where third-party cookies are unreliable).
 */
function sessionFrom(req) {
  const auth = String(req.headers.authorization || '');
  if (auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return verifySession(token, SESSION_SECRET);
  }
  const { arena_sid } = parseCookies(req.headers.cookie || '');
  return verifySession(arena_sid, SESSION_SECRET);
}

function isAuthed(req) {
  if (!AUTH_ENABLED) return true;
  return sessionFrom(req).ok;
}

/* ------------------------------------------------------------------ */
/* Model catalogue                                                     */
/* ------------------------------------------------------------------ */

const PROVIDER_META = {
  anthropic: { label: 'Anthropic', accent: '#d97757' },
  openai: { label: 'OpenAI', accent: '#10a37f' },
  google: { label: 'Google', accent: '#4285f4' },
  deepseek: { label: 'DeepSeek', accent: '#4d6bfe' },
  xai: { label: 'xAI', accent: '#c9ced6' },
  meta: { label: 'Meta', accent: '#0866ff' },
  moonshot: { label: 'Moonshot', accent: '#7c5cff' },
  minimax: { label: 'MiniMax', accent: '#ff5c8a' },
  zhipu: { label: 'Zhipu', accent: '#2e97ff' },
  qwen: { label: 'Qwen', accent: '#6f4ef2' },
  thinkingmachines: { label: 'Thinking Machines', accent: '#f2b544' },
  arena: { label: 'Arena Router', accent: '#8b5cf6' },
};

/** Prettify a raw model id into a display name. */
function prettyName(id) {
  const map = [
    [/^claude-/, 'Claude '],
    [/^gpt-/, 'GPT-'],
    [/^grok-/, 'Grok '],
    [/^gemini-/, 'Gemini '],
    [/^qwen/, 'Qwen '],
    [/^glm-/, 'GLM-'],
    [/^kimi-/, 'Kimi '],
    [/^minimax-/, 'MiniMax '],
    [/^muse-/, 'Muse '],
    [/^deepseek-/, 'DeepSeek '],
    [/^inkling-/, 'Inkling '],
    [/^coding-router-preview$/, 'Arena Coding Router'],
    [/^claude-coding-router-preview$/, 'Arena Claude Router'],
  ];
  let out = id;
  for (const [re, prefix] of map) {
    if (re.test(id)) { out = id.replace(re, prefix); break; }
  }
  return out
    .split('-')
    .map((w) => (/^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ')
    .replace(/\b(\d) (\d)\b/g, '$1.$2')
    .replace(/\s+/g, ' ')
    .trim();
}

const FALLBACK_MODELS = [
  'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5',
  'gpt-6-sol', 'gpt-6-astra', 'grok-4.7', 'gemini-4-neon',
  'deepseek-v4p1-flash-1017', 'kimi-k3p1-pro', 'qwen4-max',
].map((id) => ({
  id,
  endpoint: /^(gpt|grok|muse)/.test(id) ? 'responses' : 'chat',
  owned_by: /^gpt/.test(id) ? 'openai' : /^grok/.test(id) ? 'xai' : /^muse/.test(id) ? 'meta' : /^gemini/.test(id) ? 'google' : /^deepseek/.test(id) ? 'deepseek' : /^kimi/.test(id) ? 'moonshot' : /^qwen/.test(id) ? 'qwen' : 'anthropic',
}));

let modelCache = { at: 0, models: [] };

async function getModels(force = false) {
  const fresh = Date.now() - modelCache.at < 5 * 60_000;
  if (!force && fresh && modelCache.models.length) return modelCache.models;

  try {
    const res = await fetch(`${API_BASE}/v1/models`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`models HTTP ${res.status}`);
    const body = await res.json();
    const raw = Array.isArray(body?.data) ? body.data : [];

    const models = raw.map((m) => {
      const endpoint =
        m.arena_endpoint === 'responses' || /^(gpt|grok|muse)/i.test(m.id)
          ? 'responses'
          : 'chat';
      const provider = m.owned_by && PROVIDER_META[m.owned_by] ? m.owned_by : 'arena';
      const routing = m.arena_type === 'routing';
      const tags = [];
      if (routing) tags.push('router');
      if (/opus/i.test(m.id)) tags.push('flagship');
      if (/haiku|flash|mini|small/i.test(m.id)) tags.push('fast');
      if (/sonnet|sol|terra/i.test(m.id)) tags.push('balanced');
      if (/astra|pro|max/i.test(m.id)) tags.push('reasoning');
      return {
        id: m.id,
        name: prettyName(m.id),
        provider,
        providerLabel: PROVIDER_META[provider].label,
        accent: PROVIDER_META[provider].accent,
        endpoint,
        routing,
        tags,
      };
    });

    // Routers first, then group by provider.
    const order = Object.keys(PROVIDER_META);
    models.sort((a, b) => {
      if (a.routing !== b.routing) return a.routing ? -1 : 1;
      const pi = order.indexOf(a.provider) - order.indexOf(b.provider);
      return pi !== 0 ? pi : a.name.localeCompare(b.name);
    });

    modelCache = { at: Date.now(), models };
    return models;
  } catch (err) {
    console.warn('Model discovery failed:', err.message);
    if (modelCache.models.length) return modelCache.models;
    const models = FALLBACK_MODELS.map((m) => ({
      ...m,
      name: prettyName(m.id),
      providerLabel: PROVIDER_META[m.owned_by]?.label || 'Arena',
      accent: PROVIDER_META[m.owned_by]?.accent || '#8b5cf6',
      routing: false,
      tags: [],
    }));
    modelCache = { at: Date.now(), models };
    return models;
  }
}

/* ------------------------------------------------------------------ */
/* Static file serving                                                 */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

async function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  if (rel === '/' || rel === '') rel = '/index.html';

  const target = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!target.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const stat = await fsp.stat(target);
    if (stat.isDirectory()) return serveStatic(req, res, path.join(rel, 'index.html'));
    const body = await fsp.readFile(target);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  }
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > limit) reject(new Error('Request too large'));
    });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------ */
/* SSE plumbing                                                        */
/* ------------------------------------------------------------------ */

function openSSE(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  let closed = false;
  return {
    send(obj) {
      if (closed) return;
      res.write(`data: ${JSON.stringify(obj)}\n\n`);
    },
    done() {
      if (closed) return;
      closed = true;
      res.write('event: end\ndata: [DONE]\n\n');
      res.end();
    },
    get closed() { return closed; },
  };
}

/* ------------------------------------------------------------------ */
/* Upstream streaming (both dialects)                                  */
/* ------------------------------------------------------------------ */

/** Iterate SSE `data:` payloads from an upstream fetch body. */
async function* sseLines(stream) {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of stream) {
    buf += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try { yield JSON.parse(payload); } catch { /* ignore keep-alives */ }
    }
  }
}

/** Anthropic-style /v1/messages stream. */
async function streamMessages({ model, messages, system, maxTokens, temperature, signal, sse }) {
  const body = {
    model,
    max_tokens: maxTokens,
    stream: true,
    messages,
  };
  if (system) body.system = system;
  if (Number.isFinite(temperature)) body.temperature = temperature;

  const post = () => fetch(`${API_BASE}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': API_KEY,
      'anthropic-version': '2023-06-01',
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify(body),
    signal,
  });

  let res = await post();

  for (let attempt = 0; attempt < 3 && !res.ok; attempt++) {
    const text = await res.clone().text().catch(() => '');
    const match = /unsupported parameter[^']*'([\w.]+)'/i.exec(text) ||
                  /'([\w.]+)'\s*is not supported/i.exec(text);
    const param = match?.[1];
    if (!param || !(param in body) || ['model', 'messages', 'stream'].includes(param)) break;
    console.warn(`Model ${model} does not accept "${param}" — retrying without it.`);
    delete body[param];
    res = await post();
  }

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    let msg = text.slice(0, 500);
    try { msg = JSON.parse(text).error?.message || msg; } catch { /* raw */ }
    throw Object.assign(new Error(msg || `Upstream ${res.status}`), { status: res.status });
  }

  let usage = null;
  for await (const ev of sseLines(res.body)) {
    if (ev.type === 'content_block_delta') {
      const t = ev.delta?.text ?? ev.delta?.thinking;
      if (typeof t === 'string' && t) sse.send({ type: 'delta', text: t });
    } else if (ev.type === 'message_start' && ev.message?.usage) {
      usage = { ...usage, ...ev.message.usage };
    } else if (ev.type === 'message_delta' && ev.usage) {
      usage = { ...usage, ...ev.usage };
    } else if (ev.type === 'error') {
      throw new Error(ev.error?.message || 'Upstream stream error');
    }
  }
  return usage;
}

/** OpenAI-style /v1/responses stream. */
async function streamResponses({ model, messages, system, maxTokens, temperature, signal, sse }) {
  const input = messages.map((m) => ({
    role: m.role,
    content: [{ type: m.role === 'assistant' ? 'output_text' : 'input_text', text: m.content }],
  }));

  const body = {
    model,
    input,
    stream: true,
    max_output_tokens: maxTokens,
  };
  if (system) body.instructions = system;
  if (Number.isFinite(temperature)) body.temperature = temperature;

  const post = () => fetch(`${API_BASE}/v1/responses`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify(body),
    signal,
  });

  let res = await post();

  // Some models reject optional sampling params (e.g. temperature). Strip the
  // offender and retry once or twice instead of surfacing a confusing error.
  for (let attempt = 0; attempt < 3 && !res.ok; attempt++) {
    const text = await res.clone().text().catch(() => '');
    const match = /unsupported parameter[^']*'([\w.]+)'/i.exec(text) ||
                  /'([\w.]+)'\s*is not supported/i.exec(text);
    const param = match?.[1];
    if (!param || !(param in body) || param === 'model' || param === 'input') break;
    console.warn(`Model ${model} does not accept "${param}" — retrying without it.`);
    delete body[param];
    res = await post();
  }

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    let msg = text.slice(0, 500);
    try { msg = JSON.parse(text).error?.message || msg; } catch { /* raw */ }
    throw Object.assign(new Error(msg || `Upstream ${res.status}`), { status: res.status });
  }

  let usage = null;
  for await (const ev of sseLines(res.body)) {
    if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string') {
      sse.send({ type: 'delta', text: ev.delta });
    } else if (ev.type === 'response.completed' && ev.response?.usage) {
      usage = ev.response.usage;
    } else if (ev.type === 'response.failed') {
      throw new Error(ev.response?.error?.message || 'Upstream response failed');
    } else if (ev.type === 'error') {
      throw new Error(ev.error?.message || 'Upstream stream error');
    }
  }
  return usage;
}

/* ------------------------------------------------------------------ */
/* Request handling                                                    */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* CORS — only needed when the UI is hosted elsewhere (GitHub Pages)   */
/* ------------------------------------------------------------------ */

const ALLOWED_ORIGINS = String(
  process.env.ARENA_ALLOWED_ORIGINS || config.allowedOrigins || 'https://sisir-sinha.github.io',
)
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

function originAllowed(origin) {
  if (!origin) return false;
  try {
    const o = new URL(origin);
    return ALLOWED_ORIGINS.some((allowed) => {
      if (allowed === '*') return true;
      const a = new URL(allowed);
      // match scheme + host; a path prefix scopes it to a subdirectory deploy
      return a.origin === o.origin && (a.pathname === '/' || o.pathname.startsWith(a.pathname));
    });
  } catch {
    return false;
  }
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (!origin) return false;
  if (!originAllowed(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept');
  res.setHeader('Access-Control-Max-Age', '86400');
  return true;
}

/** Reject cross-site state-changing requests (defence in depth on top of SameSite). */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin fetches from some clients omit it
  try {
    const host = req.headers.host || '';
    if (new URL(origin).host === host) return true;
  } catch {
    return false;
  }
  // Cross-origin UI (e.g. GitHub Pages) talking to this backend.
  return originAllowed(origin);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  // CORS: echo back only allow-listed origins, and answer preflights early.
  const corsAllowed = applyCors(req, res);
  if (req.method === 'OPTIONS') {
    if (pathname.startsWith('/api/') && req.headers.origin && !corsAllowed) {
      return json(res, 403, { error: 'Origin not allowed' });
    }
    res.writeHead(204).end();
    return;
  }

  /* ---- API: public config ---- */
  if (pathname === '/api/config' && req.method === 'GET') {
    // Pre-login callers get only what the login screen needs.
    if (!isAuthed(req)) {
      return json(res, 200, {
        authRequired: AUTH_ENABLED,
        authed: false,
        models: [],
        keyConfigured: false,
        streaming: true,
      });
    }
    const models = await getModels();
    const known = models.some((m) => m.id === DEFAULT_MODEL);
    return json(res, 200, {
      models,
      defaultModel: known ? DEFAULT_MODEL : models[0]?.id || DEFAULT_MODEL,
      defaultSystem: DEFAULT_SYSTEM,
      keyConfigured,
      streaming: true,
      limits: { temperature: [0, 1], maxTokens: [256, 8192], defaultMaxTokens: 4096 },
    });
  }

  /* ---- API: health ---- */
  if (pathname === '/api/health' && req.method === 'GET') {
    const models = await getModels();
    return json(res, 200, {
      ok: true,
      keyConfigured,
      baseUrl: API_BASE,
      models: models.length,
      uptime: Math.round(process.uptime()),
    });
  }

  /* ---- API: model refresh ---- */
  if (pathname === '/api/models' && req.method === 'POST') {
    return json(res, 200, { models: await getModels(true) });
  }

  /* ---- API: auth state ---- */
  if (pathname === '/api/auth/status' && req.method === 'GET') {
    const session = sessionFrom(req);
    return json(res, 200, {
      required: AUTH_ENABLED,
      authed: !AUTH_ENABLED || session.ok,
      expiresAt: session.ok ? session.exp : null,
    });
  }

  /* ---- API: login ---- */
  if (pathname === '/api/auth/login' && req.method === 'POST') {
    if (!sameOrigin(req)) return json(res, 403, { error: 'Cross-origin request rejected' });

    const key = clientKey(req);
    const state = throttle.check(key);
    if (state.locked) {
      const secs = Math.ceil(state.retryAfterMs / 1000);
      res.setHeader('Retry-After', String(secs));
      return json(res, 429, {
        error: `Too many attempts. Try again in ${secs}s.`,
        retryAfterMs: state.retryAfterMs,
      });
    }

    if (!AUTH_ENABLED) {
      return json(res, 200, { ok: true, authDisabled: true });
    }

    let body;
    try {
      body = JSON.parse(await readBody(req, 8_000));
    } catch {
      return json(res, 400, { error: 'Invalid request body' });
    }

    const password = typeof body?.password === 'string' ? body.password : '';
    // Constant-ish work regardless of outcome to blunt timing probes.
    const ok = checkPassword(password);

    if (!ok) {
      const after = throttle.fail(key);
      const left = after.locked ? 0 : after.remaining;
      console.warn(`Failed login from ${key} (${left} attempts left before lockout)`);
      return json(res, 401, {
        error: after.locked
          ? `Too many attempts. Locked for ${Math.ceil(after.retryAfterMs / 1000)}s.`
          : 'Incorrect password.',
        attemptsRemaining: left,
        retryAfterMs: after.retryAfterMs || 0,
      });
    }

    throttle.succeed(key);
    const session = issueSession(SESSION_SECRET, SESSION_TTL_MS);
    res.setHeader('Set-Cookie', sessionCookie(session, { secure: COOKIE_SECURE }));
    // The token is only useful to a client that already proved it knows the
    // password (or is same-origin); the cookie path is preferred otherwise.
    return json(res, 200, {
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt,
      ttlMs: session.ttlMs,
    });
  }

  /* ---- API: logout ---- */
  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    res.setHeader('Set-Cookie', clearedCookie(COOKIE_SECURE));
    return json(res, 200, { ok: true });
  }

  /* ---- API routes require a session; static assets must stay public ---- */
  // The login screen lives in index.html, so the shell and its assets have to
  // be fetchable by an unauthenticated visitor. Only data routes are gated.
  const PUBLIC_API = new Set(['/api/health', '/api/config', '/api/auth/status', '/api/auth/login', '/api/auth/logout']);
  if (pathname.startsWith('/api/') && !PUBLIC_API.has(pathname) && !isAuthed(req)) {
    res.setHeader('Cache-Control', 'no-store');
    return json(res, 401, { error: 'Authentication required', login: '/api/auth/login' });
  }

  /* ---- API: chat (SSE) ---- */
  if (pathname === '/api/chat' && req.method === 'POST') {
    if (!sameOrigin(req)) return json(res, 403, { error: 'Cross-origin request rejected' });
    if (!keyConfigured) {
      return json(res, 400, {
        error: 'No Arena API key configured. Add it to config.json (or ARENA_API_KEY) and restart.',
      });
    }

    let payload;
    try {
      payload = JSON.parse(await readBody(req));
    } catch (err) {
      return json(res, 400, { error: err.message || 'Invalid JSON body' });
    }

    const messages = Array.isArray(payload?.messages) ? payload.messages : null;
    const valid =
      messages?.length &&
      messages.every(
        (m) =>
          m &&
          ['user', 'assistant'].includes(m.role) &&
          typeof m.content === 'string' &&
          m.content.trim().length > 0,
      );
    if (!valid) return json(res, 400, { error: 'messages must be a non-empty array of {role,content}' });

    const models = await getModels();
    const requested = payload.model || DEFAULT_MODEL;
    const info =
      models.find((m) => m.id === requested) ||
      { id: requested, endpoint: /^(gpt|grok|muse)/i.test(requested) ? 'responses' : 'chat' };

    const clamp = (n, lo, hi, dflt) => {
      const v = Number(n);
      return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt;
    };
    const maxTokens = clamp(payload.maxTokens, 256, 8192, 4096);
    const temperature = payload.temperature === undefined
      ? undefined
      : clamp(payload.temperature, 0, 1, 1);
    const system = (payload.system === undefined ? DEFAULT_SYSTEM : String(payload.system)).slice(0, 20_000);

    const sse = openSSE(res);
    const controller = new AbortController();
    req.on('close', () => controller.abort());

    const started = Date.now();
    const opts = {
      model: info.id,
      messages: messages.slice(-40).map((m) => ({ role: m.role, content: m.content.slice(0, 60_000) })),
      system,
      maxTokens,
      temperature,
      signal: controller.signal,
      sse,
    };

    try {
      sse.send({ type: 'start', model: info.id, endpoint: info.endpoint });
      const usage =
        info.endpoint === 'responses'
          ? await streamResponses(opts)
          : await streamMessages(opts);
      sse.send({
        type: 'done',
        model: info.id,
        elapsedMs: Date.now() - started,
        usage,
      });
      sse.done();
    } catch (err) {
      if (controller.signal.aborted) {
        sse.send({ type: 'aborted' });
        sse.done();
        return;
      }
      const status = Number.isInteger(err.status) ? err.status : 502;
      console.error('Chat error:', status, err.message);
      sse.send({ type: 'error', message: err.message || 'Upstream request failed', status });
      sse.done();
    }
    return;
  }

  /* ---- static ---- */
  if (req.method === 'GET' || req.method === 'HEAD') {
    return serveStatic(req, res, pathname);
  }

  return json(res, 404, { error: 'Not found' });
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  ✦  Arena AI  —  premium chat interface');
  console.log('  ─────────────────────────────────────────');
  console.log(`  ▸ UI        http://localhost:${PORT}`);
  console.log(`  ▸ Upstream  ${API_BASE}`);
  console.log(`  ▸ API key   ${keyConfigured ? 'loaded ✓' : 'MISSING ✗ (add it in config.json)'}`);
  console.log(`  ▸ Access    ${AUTH_ENABLED ? 'password required ✓' : 'OPEN — set ARENA_ACCESS_HASH'}${AUTH_PLAIN_FALLBACK ? ' (plaintext fallback)' : ''}`);
  console.log(`  ▸ Model     ${DEFAULT_MODEL}`);
  console.log(`  ▸ CORS      ${ALLOWED_ORIGINS.join(', ')}`);
  console.log('');
});

server.on('error', (err) => {
  console.error('Server error:', err.message);
  process.exitCode = 1;
});
