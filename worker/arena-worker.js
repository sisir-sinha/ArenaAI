/**
 * Arena AI — Cloudflare Worker backend
 * ------------------------------------------------------------------
 * Makes the static GitHub Pages UI work for real: the Arena API key lives in
 * Worker secrets, never in the browser. Arena sends no CORS headers, so a
 * browser cannot call it directly — this worker proxies the request and adds
 * CORS for your Pages origin only.
 *
 * Deploy (dashboard, no CLI, free plan):
 *   1. dash.cloudflare.com → Workers & Pages → Create → Worker
 *   2. paste this file, Deploy
 *   3. Settings → Variables and Secrets → add:
 *        ARENA_API_KEY       (secret)  your sk-arena-… key
 *        ARENA_ACCESS_PASSWORD (secret) the chatbot password
 *        ARENA_SESSION_SECRET  (secret) any long random string
 *        ALLOWED_ORIGIN      (text)    https://sisir-sinha.github.io
 *   4. open https://sisir-sinha.github.io/ArenaAI/?api=https://<worker>.workers.dev
 *
 * Local dev:  npx wrangler dev worker/arena-worker.js --var ARENA_API_KEY:...
 */

const ARENA_BASE = 'https://api.arena.ai';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const enc = new TextEncoder();

/* ---------------- helpers ---------------- */

const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });

const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function sign(secret, payload) {
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(payload)));
}

/** Constant-time-ish string compare. */
function equal(a, b) {
  const A = enc.encode(String(a));
  const B = enc.encode(String(b));
  if (A.length !== B.length) return false;
  let diff = 0;
  for (let i = 0; i < A.length; i++) diff |= A[i] ^ B[i];
  return diff === 0;
}

async function verifyPbkdf2(password, stored) {
  const [scheme, digest, iterations, saltB64, hashB64] = String(stored).split('$');
  if (scheme !== 'pbkdf2') return false;
  const raw = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), { name: 'PBKDF2' }, false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: raw(saltB64),
      iterations: Number(iterations),
      hash: `SHA-${digest.replace(/^sha-?/i, '').toUpperCase()}`,
    },
    key,
    raw(hashB64).length * 8,
  );
  return equal(b64url(bits), b64url(raw(hashB64)));
}

async function issueSession(secret) {
  const exp = Date.now() + SESSION_TTL_MS;
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(9)));
  const payload = `${exp}.${nonce}`;
  return { token: `${payload}.${await sign(secret, payload)}`, exp };
}

async function verifySession(token, secret) {
  if (typeof token !== 'string') return { ok: false };
  const i = token.lastIndexOf('.');
  if (i < 1) return { ok: false };
  const payload = token.slice(0, i);
  if (!equal(token.slice(i + 1), await sign(secret, payload))) return { ok: false };
  const exp = Number(payload.split('.')[0]);
  return exp > Date.now() ? { ok: true, exp } : { ok: false };
}

/* ---------------- worker ---------------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGIN || 'https://sisir-sinha.github.io').replace(/\/+$/, '');
    const originOk = origin === allowed || origin === new URL(allowed).origin;

    const cors = originOk
      ? {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      }
      : {};

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: originOk ? 204 : 403, headers: cors });
    }

    if (!originOk && origin) {
      return json({ error: 'Origin not allowed' }, 403, cors);
    }

    const route = url.pathname.replace(/^\/api/, '');

    /* ---- health ---- */
    if (route === '/health') {
      return json({ ok: true, backend: 'arena-worker', keyConfigured: Boolean(env.ARENA_API_KEY) }, 200, cors);
    }

    /* ---- auth ---- */
    if (route === '/auth/status') {
      const bearer = (request.headers.get('Authorization') || '').replace(/^Bearer /i, '');
      const session = await verifySession(bearer, env.ARENA_SESSION_SECRET);
      return json({
        required: true,
        authed: session.ok,
        expiresAt: session.exp || null,
        tokenAuth: true,
      }, 200, cors);
    }

    if (route === '/auth/login' && request.method === 'POST') {
      if (!env.ARENA_ACCESS_PASSWORD && !env.ARENA_ACCESS_HASH) {
        return json({ error: 'Worker is missing ARENA_ACCESS_PASSWORD' }, 500, cors);
      }
      let body = {};
      try { body = await request.json(); } catch { /* ignore */ }
      const password = typeof body.password === 'string' ? body.password : '';

      const ok = env.ARENA_ACCESS_HASH
        ? await verifyPbkdf2(password, env.ARENA_ACCESS_HASH)
        : equal(password, env.ARENA_ACCESS_PASSWORD);

      if (!ok) return json({ error: 'Incorrect password.' }, 401, cors);

      const session = await issueSession(env.ARENA_SESSION_SECRET);
      return json({ ok: true, token: session.token, expiresAt: session.exp }, 200, cors);
    }

    if (route === '/auth/logout') {
      return json({ ok: true }, 200, cors);
    }

    /* ---- everything else needs a session ---- */
    const bearer = (request.headers.get('Authorization') || '').replace(/^Bearer /i, '');
    const session = await verifySession(bearer, env.ARENA_SESSION_SECRET);
    if (!session.ok) return json({ error: 'Authentication required' }, 401, cors);

    if (!env.ARENA_API_KEY) {
      return json({ error: 'Worker is missing ARENA_API_KEY' }, 500, cors);
    }

    /* ---- models ---- */
    if (route === '/config' || route === '/models') {
      const res = await fetch(`${ARENA_BASE}/v1/models`, {
        headers: { Authorization: `Bearer ${env.ARENA_API_KEY}` },
      });
      const data = await res.json();
      const models = (data.data || []).map((m) => ({
        id: m.id,
        name: m.id,
        provider: m.owned_by || 'arena',
        providerLabel: m.owned_by || 'Arena',
        accent: '#8b5cf6',
        endpoint: /^(gpt|grok|muse)/i.test(m.id) ? 'responses' : 'chat',
        routing: m.arena_type === 'routing',
        tags: [],
      }));
      return json({ models, keyConfigured: true, streaming: true }, 200, cors);
    }

    /* ---- chat (streamed straight through) ---- */
    if (route === '/chat' && request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400, cors); }
      const messages = Array.isArray(body.messages) ? body.messages : [];
      if (!messages.length) return json({ error: 'messages required' }, 400, cors);

      const wantsResponses = /^(gpt|grok|muse)/i.test(body.model || '');
      const target = wantsResponses ? '/v1/responses' : '/v1/messages';

      const payload = wantsResponses
        ? {
          model: body.model,
          input: messages.map((m) => ({
            role: m.role,
            content: [{ type: m.role === 'assistant' ? 'output_text' : 'input_text', text: m.content }],
          })),
          stream: true,
          max_output_tokens: body.maxTokens || 4096,
        }
        : {
          model: body.model,
          system: body.system || undefined,
          messages,
          stream: true,
          max_tokens: body.maxTokens || 4096,
          temperature: body.temperature,
        };

      const upstream = await fetch(ARENA_BASE + target, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': env.ARENA_API_KEY,
          Authorization: `Bearer ${env.ARENA_API_KEY}`,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(payload),
      });

      if (!upstream.ok || !upstream.body) {
        const text = await upstream.text().catch(() => '');
        return json({ error: text.slice(0, 400) || `Upstream ${upstream.status}` }, upstream.status, cors);
      }

      // Re-emit Arena's SSE as our own compact event stream.
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      let buf = '';

      const out = new ReadableStream({
        async start(controller) {
          const send = (obj) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
          send({ type: 'start', model: body.model });
          try {
            for await (const chunk of upstream.body) {
              buf += decoder.decode(chunk, { stream: true });
              let nl;
              while ((nl = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, nl).replace(/\r$/, '');
                buf = buf.slice(nl + 1);
                if (!line.startsWith('data:')) continue;
                const raw = line.slice(5).trim();
                if (!raw || raw === '[DONE]') continue;
                let ev;
                try { ev = JSON.parse(raw); } catch { continue; }

                if (ev.type === 'content_block_delta' && ev.delta?.text) send({ type: 'delta', text: ev.delta.text });
                else if (ev.type === 'response.output_text.delta' && ev.delta) send({ type: 'delta', text: ev.delta });
                else if (ev.type === 'message_delta' && ev.usage) send({ type: 'usage', usage: ev.usage });
                else if (ev.type === 'response.completed' && ev.response?.usage) send({ type: 'usage', usage: ev.response.usage });
                else if (ev.type === 'error') send({ type: 'error', message: ev.error?.message || 'Upstream error' });
              }
            }
            send({ type: 'done' });
            controller.enqueue(encoder.encode('event: end\ndata: [DONE]\n\n'));
          } catch (err) {
            send({ type: 'error', message: String(err?.message || err) });
          } finally {
            controller.close();
          }
        },
      });

      return new Response(out, {
        headers: {
          ...cors,
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        },
      });
    }

    return json({ error: 'Not found' }, 404, cors);
  },
};
