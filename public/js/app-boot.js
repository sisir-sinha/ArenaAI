/* ==========================================================================
   Boot orchestrator
   Nothing renders until the access gate says so. Keeps the lock screen the
   first and only thing an unauthenticated visitor can interact with.
   ========================================================================== */
(function () {
  'use strict';

  function boot() {
    const gate = window.ArenaGate;

    // No gate module (e.g. an older static copy): fail closed.
    if (!gate) {
      document.body.classList.add('locked');
      return;
    }

    let started = false;

    // Pick the engine: a configured backend means real streaming; otherwise the
    // static build falls back to its canned demo.
    const pickEngine = () => {
      const remote = window.ArenaAPI && window.ArenaAPI.isRemote();
      if (remote && window.ArenaRealApp) return window.ArenaRealApp;
      return window.ArenaDemo || window.ArenaRealApp || null;
    };

    const start = () => {
      const engine = pickEngine();
      if (started || !engine) return;
      started = true;
      window.__arenaStarted = true;
      document.body.classList.remove('locked');
      window.__arenaEngine = engine === window.ArenaDemo ? 'demo' : 'live';
      try {
        engine.init();
      } catch (err) {
        console.error('App failed to start:', err);
      }
    };

    // 1. If a session already exists, unlock() resolves true straight away.
    // 2. Otherwise the gate is on screen and onReady() fires after login.
    gate.onReady(start);
    gate.unlock().then((unlocked) => { if (unlocked) start(); });

    // "Lock now" lives in the sidebar; wire it once the app is up.
    const lockBtn = document.getElementById('lockNow');
    if (lockBtn) lockBtn.addEventListener('click', () => gate.logout());
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
