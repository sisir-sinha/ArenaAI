/* ==========================================================================
   API transport
   Lets the static Pages build talk to a backend that is *not* on its own
   origin (your local server via a tunnel, a Cloudflare Worker, Render, …).

   Resolution order for the base URL:
     1. ?api=https://… query param (persisted)
     2. localStorage  arena.api.base
     3. window.__ARENA_API_BASE__ (baked in at build time)
     4. same origin (the Node server serving the page)

   Cross-origin mode uses an Authorization: Bearer <session> header instead of
   a cookie, which sidesteps third-party-cookie blocking entirely.
   ========================================================================== */
(function () {
  'use strict';

  const STORE = 'arena.api.base';
  const TOKEN = 'arena.api.token';

  const clean = (u) => String(u || '').trim().replace(/\/+$/, '');
  const valid = (u) => /^https?:\/\/[^\s]+$/i.test(u);

  function detect() {
    try {
      const q = new URLSearchParams(location.search).get('api');
      if (q && valid(q)) {
        localStorage.setItem(STORE, clean(q));
        return clean(q);
      }
    } catch { /* ignore */ }

    try {
      const stored = clean(localStorage.getItem(STORE));
      if (stored && valid(stored)) return stored;
    } catch { /* ignore */ }

    const baked = clean(window.__ARENA_API_BASE__);
    if (baked && valid(baked) && baked !== location.origin) return baked;

    return ''; // same origin
  }

  let base = detect();

  const isRemote = () => Boolean(base) && base !== location.origin;
  const url = (path) => (base ? base + path : path);

  const getToken = () => {
    try { return localStorage.getItem(TOKEN) || ''; } catch { return ''; }
  };
  const setToken = (t) => {
    try { t ? localStorage.setItem(TOKEN, t) : localStorage.removeItem(TOKEN); } catch { /* ignore */ }
  };

  /** Headers for any API call, including auth when we hold a session token. */
  function headers(extra = {}) {
    const h = { Accept: 'application/json', ...extra };
    const t = getToken();
    if (t && isRemote()) h.Authorization = `Bearer ${t}`;
    return h;
  }

  /** fetch() wrapper: absolute URL, auth header, never sends cookies cross-site. */
  function request(path, opts = {}) {
    return fetch(url(path), {
      ...opts,
      headers: headers(opts.headers || {}),
      credentials: isRemote() ? 'omit' : 'same-origin',
    });
  }

  window.ArenaAPI = {
    get base() { return base; },
    set base(v) {
      base = clean(v);
      try { base ? localStorage.setItem(STORE, base) : localStorage.removeItem(STORE); } catch { /* ignore */ }
    },
    url,
    request,
    isRemote,
    getToken,
    setToken,
    /** Quick reachability probe used by the "connect backend" form. */
    async probe(candidate) {
      const target = clean(candidate);
      if (!valid(target)) return { ok: false, error: 'Enter a full URL, e.g. https://my-worker.workers.dev' };
      try {
        const res = await fetch(`${target}/api/health`, { headers: { Accept: 'application/json' } });
        if (!res.ok) return { ok: false, error: `Backend replied HTTP ${res.status}` };
        const data = await res.json();
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: 'Unreachable — CORS blocked or the URL is wrong.' };
      }
    },
  };
})();
