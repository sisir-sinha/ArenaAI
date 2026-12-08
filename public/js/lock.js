/* ==========================================================================
   Access gate
   - Node server: password is verified server-side, session in an HttpOnly
     cookie. This file never sees the password or the hash.
   - Static demo (GitHub Pages): there is no server, so verification falls back
     to PBKDF2 in the browser against a hash embedded at build time. That keeps
     the password out of the source, but it is still a client-side gate — it
     deters casual visitors, it cannot stop someone determined.
   Exposes window.ArenaGate with:
     config()   -> { required, mode }
     unlock()   -> Promise<boolean>   (resolves true when a session exists)
     logout()
     onReady(cb)
   ========================================================================== */
(function () {
  'use strict';

  const DEMO_HASH = window.__ARENA_ACCESS_HASH__ || null;
  const STORE_KEY = 'arena.gate.session.v1';
  const TTL_MS = 8 * 60 * 60 * 1000; // must match the server's default

  // A configured backend always wins: real server-side verification beats a
  // browser-side check. Only fall back to 'client' when this is the static
  // build with nobody to verify against.
  const backendConfigured = () => Boolean(window.ArenaAPI && window.ArenaAPI.isRemote());
  let mode = backendConfigured() ? 'server' : (DEMO_HASH ? 'client' : 'server');
  let readyCbs = [];
  let resolved = false;

  const $ = (id) => document.getElementById(id);
  const readSession = () => {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s || typeof s.exp !== 'number' || s.exp < Date.now()) {
        localStorage.removeItem(STORE_KEY);
        return null;
      }
      return s;
    } catch { return null; }
  };
  const writeSession = (exp, nonce) => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ exp, nonce })); } catch { /* private mode */ }
  };
  const clearSession = () => {
    try { localStorage.removeItem(STORE_KEY); } catch { /* ignore */ }
  };

  /* ---------------- PBKDF2 verification (browser) ---------------- */

  // WebCrypto wants hyphenated names ("SHA-256"); a stored "sha256" must not be
  // naively uppercased to "SHA256", which is rejected as unrecognised.
  const webCryptoHash = (digest) => {
    const d = String(digest || '').toLowerCase().replace(/[-_\s]/g, '');
    if (d === 'sha256') return 'SHA-256';
    if (d === 'sha384') return 'SHA-384';
    if (d === 'sha512') return 'SHA-512';
    if (d === 'sha1') return 'SHA-1';
    return String(digest).toUpperCase();
  };

  async function verifyPbkdf2(password, stored) {
    const [scheme, digest, iterations, saltB64, hashB64] = String(stored).split('$');
    if (scheme !== 'pbkdf2') return false;
    const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const salt = b64(saltB64);
    const expected = b64(hashB64);
    const key = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(password), { name: 'PBKDF2' }, false, ['deriveBits'],
    );
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations: Number(iterations), hash: webCryptoHash(digest) },
      key,
      expected.length * 8,
    );
    const got = new Uint8Array(bits);
    if (got.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < got.length; i++) diff |= got[i] ^ expected[i];
    return diff === 0;
  }

  /* ---------------- gate UI ---------------- */
  let attempts = 0;
  let lockUntil = 0;
  let busy = false;

  function el(tag, cls, html) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }

  function showGate() {
    const gate = $('gate');
    gate.hidden = false;
    const label = $('gateMode');
    if (label) {
      label.textContent = mode === 'client'
        ? 'Static demo · verified in your browser, no password is sent anywhere'
        : 'Server-verified · your password never leaves this device';
    }
    document.body.classList.add('locked');
    setTimeout(() => $('gateInput')?.focus(), 120);
    updateCooldown();
  }

  function hideGate() {
    const gate = $('gate');
    gate.classList.add('gate-out');
    document.body.classList.remove('locked');
    setTimeout(() => { gate.hidden = true; gate.classList.remove('gate-out'); }, 320);
  }

  function setBackendOpen(open) {
    const box = $('gateBackend');
    if (!box) return;
    box.hidden = !open;
  }

  function backendMessage(msg, bad) {
    const el = $('gateBackendMsg');
    if (!el) return;
    el.hidden = !msg;
    el.textContent = msg || '';
    el.classList.toggle('bad', Boolean(bad));
  }

  function setError(msg, kind) {
    const box = $('gateError');
    if (!msg) { box.hidden = true; box.textContent = ''; return; }
    box.hidden = false;
    box.textContent = msg;
    box.classList.toggle('shake', true);
    setTimeout(() => box.classList.remove('shake'), 420);
    $('gateCard').classList.toggle('danger', kind === 'danger');
  }

  function updateCooldown() {
    const btn = $('gateBtn');
    const input = $('gateInput');
    const left = lockUntil - Date.now();
    if (left > 0) {
      btn.disabled = true;
      input.disabled = true;
      btn.querySelector('span').textContent = `Locked · ${Math.ceil(left / 1000)}s`;
      setTimeout(updateCooldown, 500);
    } else if (btn.disabled) {
      btn.disabled = false;
      input.disabled = false;
      btn.querySelector('span').textContent = 'Unlock';
      $('gateError').hidden = true;
      $('gateCard').classList.remove('danger');
      input.focus();
    }
  }

  async function submit(password) {
    if (busy) return;
    busy = true;
    const btn = $('gateBtn');
    btn.classList.add('loading');
    btn.disabled = true;
    setError('');

    try {
      if (mode === 'server') {
        const res = await window.ArenaAPI.request('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password }),
        });
        const data = await res.json().catch(() => ({}));

        if (res.ok) {
          // Cross-origin backends can't set cookies we can trust; keep the
          // signed session token instead and send it as a Bearer header.
          if (window.ArenaAPI.isRemote() && data.token) window.ArenaAPI.setToken(data.token);
          hideGate();
          resolveReady();
          return;
        }
        if (res.status === 429 || data.retryAfterMs > 0) {
          lockUntil = Date.now() + (data.retryAfterMs || 30_000);
          setError(data.error || 'Too many attempts.', 'danger');
          updateCooldown();
        } else {
          attempts += 1;
          setError(data.error || 'Incorrect password.', attempts >= 3 ? 'danger' : null);
          $('gateInput').select();
        }
        return;
      }

      // client mode (static demo)
      if (lockUntil > Date.now()) return;
      const ok = await verifyPbkdf2(password, DEMO_HASH);
      if (ok) {
        writeSession(Date.now() + TTL_MS, crypto.randomUUID?.() || String(Math.random()));
        hideGate();
        resolveReady();
      } else {
        attempts += 1;
        if (attempts > 4) {
          const wait = Math.min(15 * 60_000, 30_000 * 2 ** (attempts - 5));
          lockUntil = Date.now() + wait;
          setError(`Too many attempts. Locked for ${Math.ceil(wait / 1000)}s.`, 'danger');
          updateCooldown();
        } else {
          setError(`Incorrect password. ${4 - attempts + 1} attempts left.`, attempts >= 3 ? 'danger' : null);
          $('gateInput').select();
        }
      }
    } catch (err) {
      setError('Cannot reach the server. Is it running?', 'danger');
    } finally {
      busy = false;
      btn.classList.remove('loading');
      if (lockUntil <= Date.now()) btn.disabled = false;
    }
  }

  function resolveReady() {
    if (resolved) return;
    resolved = true;
    readyCbs.forEach((cb) => { try { cb(); } catch { /* isolate */ } });
    readyCbs = [];
  }

  /* ---------------- public API ---------------- */
  const ArenaGate = {
    mode,
    config: () => ({ required: Boolean(DEMO_HASH) || mode === 'server', mode }),

    /** Returns true when the app may start. */
    async unlock() {
      mode = backendConfigured() ? 'server' : (DEMO_HASH ? 'client' : 'server');
      // Server mode: ask the backend whether a session already exists.
      if (mode === 'server') {
        try {
          const res = await window.ArenaAPI.request('/api/auth/status');
          if (res.status === 404 || res.status === 405) {
            // Backend reachable but not Arena AI (or too old to authenticate).
            showGate();
            setError('That backend is not an Arena AI server.', 'danger');
            return false;
          }
          const data = await res.json();
          if (!data.required || data.authed) { resolveReady(); return true; }
          showGate();
          return false;
        } catch {
          showGate();
          setError('No backend connected. Add one below, then unlock.', 'danger');
          setBackendOpen(true);
          return false;
        }
      }

      // Client mode: check the local session first.
      if (readSession()) { resolveReady(); return true; }
      showGate();
      // No backend attached to a static build: say so up front rather than
      // silently serving canned answers.
      if (DEMO_HASH && !backendConfigured()) setBackendOpen(true);
      return false;
    },

    onReady(cb) {
      if (resolved) cb();
      else readyCbs.push(cb);
    },

    async logout() {
      if (mode === 'server') {
        try { await window.ArenaAPI.request('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
      }
      if (window.ArenaAPI) window.ArenaAPI.setToken('');
      clearSession();
      resolved = false;
      location.reload();
    },
  };

  window.ArenaGate = ArenaGate;

  /* ---------------- wire the gate DOM ---------------- */
  document.addEventListener('DOMContentLoaded', () => {
    // Never render the app behind the gate.
    document.body.classList.add('locked');

    const form = $('gateForm');
    const input = $('gateInput');
    if (!form) return; // no gate markup on this build

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = input.value;
      if (!v) return;
      submit(v).then(() => { input.value = ''; });
    });

    $('gateReveal').addEventListener('click', () => {
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      $('gateReveal').classList.toggle('on', !showing);
      $('gateReveal').setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
      input.focus();
    });

    // Clear the error as soon as they start typing again.
    input.addEventListener('input', () => {
      if (!$('gateError').hidden && lockUntil <= Date.now()) setError('');
    });

    /* ---- backend connector ---- */
    const toggle = $('gateBackendToggle');
    const panel = $('gateBackend');
    const urlInput = $('gateBackendUrl');

    if (toggle) {
      toggle.addEventListener('click', () => {
        const opening = panel.hidden;
        setBackendOpen(opening);
        toggle.textContent = opening ? 'Hide' : 'Add a backend';
        if (opening) {
          urlInput.value = window.ArenaAPI?.base || '';
          urlInput.focus();
        }
      });
    }

    $('gateBackendSave')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const candidate = urlInput.value.trim();
      btn.disabled = true;
      backendMessage('Checking…', false);
      const result = await window.ArenaAPI.probe(candidate);
      btn.disabled = false;
      if (!result.ok) {
        backendMessage(result.error, true);
        return;
      }
      window.ArenaAPI.base = candidate;
      backendMessage('Connected — reloading…', false);
      setTimeout(() => location.reload(), 700);
    });

    // Native-share style entry: /?api=https://… already persists via ArenaAPI.
    if (window.ArenaAPI?.isRemote() && urlInput) urlInput.value = window.ArenaAPI.base;

    input.focus();
  });
})();
