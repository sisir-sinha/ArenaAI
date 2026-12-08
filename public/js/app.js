/* ==========================================================================
   Arena AI — chat client
   Handles: streaming SSE, conversations, model picker, settings, shortcuts
   ========================================================================== */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  };

  /* ------------------------------------------------------------------ */
  /* Persistence                                                         */
  /* ------------------------------------------------------------------ */

  const LS = {
    convs: 'arena.convs.v1',
    prefs: 'arena.prefs.v1',
    active: 'arena.active.v1',
  };

  const defaults = {
    model: null,
    system: '',
    temperature: 0.7,
    maxTokens: 4096,
    autoScroll: true,
    highlight: true,
    theme: window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
  };

  const read = (key, fallback) => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch { return fallback; }
  };
  const write = (key, value) => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota */ }
  };

  let prefs = { ...defaults, ...read(LS.prefs, {}) };
  let convs = read(LS.convs, []);
  let activeId = read(LS.active, null);
  let catalog = [];
  let serverDefaults = { defaultSystem: '', defaultModel: '', keyConfigured: false };

  window.__arenaPrefs = prefs;

  /* ------------------------------------------------------------------ */
  /* State helpers                                                       */
  /* ------------------------------------------------------------------ */

  const uid = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  const activeConv = () => convs.find((c) => c.id === activeId) || null;

  function newConversation(seed) {
    const conv = {
      id: uid(),
      title: 'New chat',
      messages: [],
      model: prefs.model || serverDefaults.defaultModel || null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ...seed,
    };
    convs.unshift(conv);
    activeId = conv.id;
    persist();
    renderConversations();
    renderThread();
    return conv;
  }

  function persist() {
    write(LS.convs, convs.slice(0, 80));
    write(LS.active, activeId);
    write(LS.prefs, prefs);
  }

  function touch(conv) {
    conv.updatedAt = Date.now();
    // keep most-recent first
    convs.sort((a, b) => b.updatedAt - a.updatedAt);
    persist();
    renderConversations();
  }

  function titleFrom(text) {
    const clean = window.MD
      ? window.MD.toPlain(text).replace(/\s+/g, ' ').trim()
      : text.replace(/\s+/g, ' ').trim();
    if (!clean) return 'New chat';
    const cut = clean.slice(0, 48);
    return cut.charAt(0).toUpperCase() + cut.slice(1) + (clean.length > 48 ? '…' : '');
  }

  /* ------------------------------------------------------------------ */
  /* Toasts                                                              */
  /* ------------------------------------------------------------------ */

  function toast(msg, kind = 'ok') {
    const t = el('div', 'toast' + (kind === 'err' ? ' err' : ''));
    t.innerHTML = `<svg class="icon"><use href="#${kind === 'err' ? 'i-alert' : 'i-check'}"/></svg><span></span>`;
    t.querySelector('span').textContent = msg;
    $('toasts').appendChild(t);
    setTimeout(() => {
      t.classList.add('out');
      setTimeout(() => t.remove(), 220);
    }, 2100);
  }

  const copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = el('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    }
  };

  /* ------------------------------------------------------------------ */
  /* Theme                                                               */
  /* ------------------------------------------------------------------ */

  function applyTheme() {
    document.documentElement.dataset.theme = prefs.theme;
    $('themeIcon').innerHTML = `<use href="#${prefs.theme === 'dark' ? 'i-moon' : 'i-sun'}"/>`;
  }

  /* ------------------------------------------------------------------ */
  /* Model picker                                                        */
  /* ------------------------------------------------------------------ */

  function currentModel() {
    const conv = activeConv();
    const id = conv?.model || prefs.model;
    return catalog.find((m) => m.id === id) || catalog[0] || null;
  }

  function syncModelButton() {
    const m = currentModel();
    if (!m) return;
    $('modelName').textContent = m.name;
    $('modelProvider').textContent = m.providerLabel || '';
    $('modelDot').style.background = m.accent || 'var(--accent)';
    $('modelDot').style.boxShadow = `0 0 0 3px ${hexAlpha(m.accent || '#8b5cf6', 0.22)}`;
    $('brandSub').textContent = m.name;
  }

  function hexAlpha(hex, a) {
    const h = hex.replace('#', '');
    const n = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const r = parseInt(n.slice(0, 2), 16), g = parseInt(n.slice(2, 4), 16), b = parseInt(n.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${a})`;
  }

  function renderModelList(filter = '') {
    const list = $('modelList');
    const q = filter.trim().toLowerCase();
    const items = catalog.filter((m) =>
      !q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q) || m.providerLabel.toLowerCase().includes(q)
    );

    list.replaceChildren();
    if (!items.length) {
      list.appendChild(el('div', 'conv-empty', 'No models match that search.'));
      return;
    }

    const sel = currentModel();
    let lastGroup = null;

    items.forEach((m) => {
      const group = m.routing ? 'Arena routers' : m.providerLabel;
      if (group !== lastGroup) {
        lastGroup = group;
        list.appendChild(el('div', 'pop-group', window.MD.esc(group)));
      }
      const item = el('button', 'pop-item' + (sel && sel.id === m.id ? ' sel' : ''));
      item.type = 'button';
      item.dataset.model = m.id;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', sel && sel.id === m.id ? 'true' : 'false');
      item.innerHTML = `
        <span class="model-dot" style="background:${m.accent}"></span>
        <span class="pop-meta">
          <span class="pop-name">${window.MD.esc(m.name)}</span>
          <span class="pop-sub">${window.MD.esc(m.id)}</span>
        </span>
        ${(m.tags || []).slice(0, 1).map((t) => `<span class="tag">${window.MD.esc(t)}</span>`).join('')}
        <svg class="icon sm pop-check"><use href="#i-check"/></svg>`;
      item.onclick = () => {
        const conv = activeConv() || newConversation();
        conv.model = m.id;
        prefs.model = m.id;
        persist();
        syncModelButton();
        renderModelList($('modelSearch').value);
        closeModelPop();
        toast(`Switched to ${m.name}`);
      };
      list.appendChild(item);
    });
  }

  function openModelPop() {
    $('modelPop').hidden = false;
    $('modelBtn').setAttribute('aria-expanded', 'true');
    $('modelSearch').value = '';
    renderModelList('');
    setTimeout(() => $('modelSearch').focus(), 40);
  }
  function closeModelPop() {
    $('modelPop').hidden = true;
    $('modelBtn').setAttribute('aria-expanded', 'false');
  }

  /* ------------------------------------------------------------------ */
  /* Conversation list                                                   */
  /* ------------------------------------------------------------------ */

  function renderConversations() {
    const host = $('convScroll');
    const q = $('convSearch').value.trim().toLowerCase();
    host.replaceChildren();

    const items = convs.filter((c) => {
      if (!q) return true;
      if (c.title.toLowerCase().includes(q)) return true;
      return c.messages.some((m) => m.content.toLowerCase().includes(q));
    });

    if (!items.length) {
      host.appendChild(el('div', 'conv-empty', q ? 'No chats match that search.' : 'Your chats will appear here. Start a conversation to get going.'));
      return;
    }

    const buckets = { Today: [], Yesterday: [], 'Previous 7 days': [], Older: [] };
    const dayMs = 86_400_000;
    const now = Date.now();
    items.forEach((c) => {
      const age = now - c.updatedAt;
      if (age < dayMs) buckets.Today.push(c);
      else if (age < 2 * dayMs) buckets.Yesterday.push(c);
      else if (age < 7 * dayMs) buckets['Previous 7 days'].push(c);
      else buckets.Older.push(c);
    });

    Object.entries(buckets).forEach(([label, group]) => {
      if (!group.length) return;
      host.appendChild(el('div', 'conv-group-label', label));
      group.forEach((c) => {
        const row = el('div', 'conv-item' + (c.id === activeId ? ' active' : ''));
        row.innerHTML = `<svg class="icon sm"><use href="#i-chat"/></svg>
          <span class="conv-title"></span>
          <button class="conv-del" aria-label="Delete chat"><svg class="icon sm"><use href="#i-trash"/></svg></button>`;
        row.querySelector('.conv-title').textContent = c.title;
        row.onclick = (e) => {
          if (e.target.closest('.conv-del')) return;
          activeId = c.id;
          persist();
          renderConversations();
          renderThread();
          closeSidebar();
        };
        row.querySelector('.conv-del').onclick = (e) => {
          e.stopPropagation();
          deleteConversation(c.id);
        };
        host.appendChild(row);
      });
    });
  }

  function deleteConversation(id) {
    const i = convs.findIndex((c) => c.id === id);
    if (i < 0) return;
    convs.splice(i, 1);
    if (activeId === id) {
      activeId = convs[0]?.id || null;
      renderThread();
    }
    persist();
    renderConversations();
    toast('Chat deleted');
  }

  /* ------------------------------------------------------------------ */
  /* Thread rendering                                                    */
  /* ------------------------------------------------------------------ */

  function scrollToEnd(force) {
    const host = $('chatScroll');
    if (!force && host.dataset.pin === '0') return;
    host.scrollTop = host.scrollHeight;
  }

  function fmtTime(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function renderThread() {
    const conv = activeConv();
    const thread = $('thread');
    thread.replaceChildren();

    const hasMessages = Boolean(conv && conv.messages.length);
    $('welcome').hidden = hasMessages;

    if (!conv) {
      syncModelButton();
      updateSessionMeter();
      return;
    }

    conv.messages.forEach((m, idx) => {
      addMessageNode(m, idx, conv);
    });

    syncModelButton();
    updateSessionMeter();
    requestAnimationFrame(() => scrollToEnd(true));
  }

  function addMessageNode(msg, index, conv) {
    const isUser = msg.role === 'user';
    const row = el('article', 'msg ' + msg.role);
    row.dataset.index = index;

    if (isUser) {
      row.innerHTML = `
        <div class="msg-main">
          <div class="msg-head">
            <span class="msg-author">You</span>
            <span class="sep"></span>
            <span class="msg-time">${fmtTime(msg.at || Date.now())}</span>
          </div>
          <div class="bubble-user"></div>
          <div class="msg-actions">
            <button class="act" data-act="copy-user" title="Copy"><svg class="icon"><use href="#i-copy"/></svg> Copy</button>
            <button class="act" data-act="edit" title="Edit &amp; resend"><svg class="icon"><use href="#i-pen"/></svg> Edit</button>
          </div>
        </div>`;
      row.querySelector('.bubble-user').textContent = msg.content;
    } else {
      const model = catalog.find((m) => m.id === (msg.model || conv.model)) || currentModel();
      row.innerHTML = `
        <div class="msg-avatar"><svg class="icon"><use href="#i-spark"/></svg></div>
        <div class="msg-main">
          <div class="msg-head">
            <span class="msg-author">Arena AI</span>
            ${model ? `<span class="msg-tag">${window.MD.esc(model.name)}</span>` : ''}
            <span class="sep"></span>
            <span class="msg-time">${fmtTime(msg.at || Date.now())}</span>
          </div>
          <div class="md"></div>
          <div class="msg-actions">
            <button class="act" data-act="copy" title="Copy answer"><svg class="icon"><use href="#i-copy"/></svg> Copy</button>
            <button class="act" data-act="retry" title="Regenerate"><svg class="icon"><use href="#i-refresh"/></svg> Retry</button>
            <button class="act" data-act="like" title="Good answer"><svg class="icon"><use href="#i-thumbup"/></svg></button>
            <button class="act" data-act="dislike" title="Needs work"><svg class="icon"><use href="#i-thumbdown"/></svg></button>
          </div>
          <div class="msg-foot"></div>
        </div>`;
      const md = row.querySelector('.md');
      window.MD.paint(md, msg.content);
      const foot = row.querySelector('.msg-foot');
      const bits = [];
      if (msg.elapsedMs) bits.push(`${(msg.elapsedMs / 1000).toFixed(1)}s`);
      if (msg.usage?.output_tokens) bits.push(`${msg.usage.output_tokens} tokens out`);
      foot.textContent = bits.join(' · ');
      if (!bits.length) foot.remove();
    }

    wireMessageActions(row, msg, conv);
    $('thread').appendChild(row);
    return row;
  }

  function wireMessageActions(row, msg, conv) {
    row.addEventListener('click', async (e) => {
      const btn = e.target.closest('.act');
      if (!btn) return;
      const act = btn.dataset.act;

      if (act === 'copy' || act === 'copy-user') {
        const ok = await copyText(msg.role === 'user' ? msg.content : msg.content);
        if (ok) {
          btn.classList.add('ok');
          const label = btn.lastChild;
          const old = label.textContent;
          label.textContent = ' Copied';
          setTimeout(() => { btn.classList.remove('ok'); label.textContent = old; }, 1400);
        }
      }

      if (act === 'edit') {
        $('prompt').value = msg.content;
        autoGrow();
        $('prompt').focus();
        const i = conv.messages.indexOf(msg);
        if (i >= 0) {
          conv.messages.splice(i);
          persist();
          renderThread();
        }
      }

      if (act === 'retry') {
        const i = conv.messages.indexOf(msg);
        if (i < 0) return;
        const history = conv.messages.slice(0, i);
        conv.messages = history;
        persist();
        renderThread();
        if (history.length && history[history.length - 1].role === 'user') {
          send(history[history.length - 1].content, { reuse: true });
        }
      }

      if (act === 'like' || act === 'dislike') {
        const other = act === 'like' ? 'dislike' : 'like';
        row.querySelector(`[data-act="${other}"]`)?.classList.remove('bad', 'ok');
        btn.classList.toggle(act === 'like' ? 'ok' : 'bad');
        toast(act === 'like' ? 'Glad it helped!' : 'Noted — try Retry or a different model.');
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Composer                                                            */
  /* ------------------------------------------------------------------ */

  const MAX_CHARS = 24_000;

  function autoGrow() {
    const ta = $('prompt');
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.4) + 'px';
    const len = ta.value.length;
    $('counter').textContent = len ? `${len} / ${MAX_CHARS}` : '';
    $('counter').style.color = len > MAX_CHARS ? 'var(--danger)' : '';
    $('sendBtn').disabled = !ta.value.trim() || busy || len > MAX_CHARS;
  }

  /* ------------------------------------------------------------------ */
  /* SSE chat                                                            */
  /* ------------------------------------------------------------------ */

  let busy = false;
  let controller = null;

  function setBusy(state) {
    busy = state;
    $('sendBtn').hidden = state;
    $('stopBtn').hidden = !state;
    $('sendBtn').disabled = state || !$('prompt').value.trim();
    $('streamBadge').classList.toggle('live', state);
    $('streamLabel').textContent = state ? 'Streaming…' : 'Ready';
  }

  async function send(text, opts = {}) {
    const conv = activeConv() || newConversation();
    if (!conv.model && prefs.model) conv.model = prefs.model;
    const clean = text.trim().slice(0, MAX_CHARS);
    if (!clean || busy) return;

    if (!opts.reuse) {
      const at = Date.now();
      conv.messages.push({ role: 'user', content: clean, at });
      if (conv.title === 'New chat') conv.title = titleFrom(clean);
    }

    $('prompt').value = '';
    autoGrow();
    $('welcome').hidden = true;

    // render the user turn immediately if not already rendered
    renderThread();
    touch(conv);

    // assistant placeholder
    const row = el('article', 'msg assistant');
    row.innerHTML = `
      <div class="msg-avatar"><svg class="icon"><use href="#i-spark"/></svg></div>
      <div class="msg-main">
        <div class="msg-head">
          <span class="msg-author">Arena AI</span>
          <span class="msg-tag" data-model-tag></span>
          <span class="sep"></span>
          <span class="msg-time">${fmtTime(Date.now())}</span>
        </div>
        <div class="thinking" data-thinking>
          <span class="dots"><i></i><i></i><i></i></span>
          <span class="thinking-text">Thinking…</span>
        </div>
        <div class="md" data-md style="display:none"></div>
        <div class="msg-actions" data-actions style="display:none">
          <button class="act" data-act="copy" title="Copy answer"><svg class="icon"><use href="#i-copy"/></svg> Copy</button>
          <button class="act" data-act="retry" title="Regenerate"><svg class="icon"><use href="#i-refresh"/></svg> Retry</button>
        </div>
        <div class="msg-foot" data-foot></div>
      </div>`;
    const model = currentModel();
    row.querySelector('[data-model-tag]').textContent = model ? model.name : '';
    $('thread').appendChild(row);

    const mdEl = row.querySelector('[data-md]');
    const thinkEl = row.querySelector('[data-thinking]');
    const actionsEl = row.querySelector('[data-actions]');
    const footEl = row.querySelector('[data-foot]');

    $('chatScroll').dataset.pin = prefs.autoScroll ? '1' : '0';
    scrollToEnd(true);

    controller = new AbortController();
    setBusy(true);

    let acc = '';
    let usage = null;
    const startedAt = performance.now();
    let dirty = false;
    let rafPending = false;
    let streaming = true;
    let lastPaint = 0;
    const MIN_PAINT_MS = 60;

    const flush = () => {
      if (!dirty) return;
      dirty = false;
      window.MD.paint(mdEl, acc, streaming);
      // streaming caret
      if (!mdEl.querySelector('.caret')) {
        const caret = el('span', 'caret');
        mdEl.appendChild(caret);
      }
      scrollToEnd(false);
    };

    const scheduleFlush = () => {
      dirty = true;
      if (rafPending) return;
      rafPending = true;
      const wait = Math.max(0, MIN_PAINT_MS - (performance.now() - lastPaint));
      setTimeout(() => {
        requestAnimationFrame(() => {
          rafPending = false;
          lastPaint = performance.now();
          flush();
        });
      }, wait);
    };

    try {
      const res = await window.ArenaAPI.request('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({
          model: conv.model || prefs.model || undefined,
          messages: conv.messages.map((m) => ({ role: m.role, content: m.content })),
          system: prefs.system || undefined,
          temperature: prefs.temperature,
          maxTokens: prefs.maxTokens,
        }),
        signal: controller.signal,
      });

      if (!res.ok && res.headers.get('content-type')?.includes('application/json')) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Request failed (${res.status})`);
      }
      if (!res.body) throw new Error('Streaming is not supported by this browser.');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finished = false;

      while (!finished) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let sep;
        while ((sep = buffer.indexOf('\n\n')) !== -1) {
          const rawEvent = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);

          const dataLines = rawEvent
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim());
          if (!dataLines.length) continue;

          let payload;
          try { payload = JSON.parse(dataLines.join('\n')); } catch { continue; }

          if (payload.type === 'start') {
            thinkEl.querySelector('.thinking-text').textContent = 'Connecting…';
          } else if (payload.type === 'delta') {
            if (thinkEl.isConnected) thinkEl.remove();
            mdEl.style.display = '';
            acc += payload.text;
            scheduleFlush();
          } else if (payload.type === 'done') {
            usage = payload.usage || null;
            finished = true;
          } else if (payload.type === 'aborted') {
            finished = true;
          } else if (payload.type === 'error') {
            throw new Error(payload.message || 'Upstream error');
          }
        }
      }

      streaming = false;
      flush();
      mdEl.querySelector('.caret')?.remove();

      if (!acc.trim()) throw new Error('The model returned an empty response.');

      const elapsedMs = Math.round(performance.now() - startedAt);
      const answer = {
        role: 'assistant',
        content: acc,
        at: Date.now(),
        model: conv.model || prefs.model || undefined,
        usage,
        elapsedMs,
      };
      conv.messages.push(answer);
      touch(conv);

      actionsEl.style.display = '';
      const bits = [];
      if (elapsedMs > 300) bits.push(`${(elapsedMs / 1000).toFixed(1)}s`);
      if (usage?.output_tokens) bits.push(`${usage.output_tokens} tokens out`);
      footEl.textContent = bits.join(' · ');
      if (!bits.length) footEl.remove();
      wireMessageActions(row, answer, conv);
      updateSessionMeter();
      scrollToEnd(prefs.autoScroll);

    } catch (err) {
      if (err.name === 'AbortError') {
        if (acc.trim()) {
          mdEl.querySelector('.caret')?.remove();
          const answer = { role: 'assistant', content: acc + '\n\n_(stopped)_', at: Date.now(), model: conv.model };
          conv.messages.push(answer);
          touch(conv);
          toast('Generation stopped');
        } else {
          row.remove();
          toast('Generation stopped');
        }
      } else {
        thinkEl.remove();
        mdEl.style.display = '';
        mdEl.replaceChildren(el('div', 'err-card',
          `<svg class="icon"><use href="#i-alert"/></svg>
           <div><b>Something went wrong</b><span></span></div>`));
        mdEl.querySelector('.err-card span').textContent = err.message;
        if (!$('prompt').value.trim()) {
          $('prompt').value = clean;
          autoGrow();
        }
      }
    } finally {
      controller = null;
      setBusy(false);
      autoGrow();
      $('prompt').focus();
      updateSessionMeter();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Session meter                                                       */
  /* ------------------------------------------------------------------ */

  function updateSessionMeter() {
    const conv = activeConv();
    const msgs = conv ? conv.messages.length : 0;
    const chars = conv ? conv.messages.reduce((n, m) => n + m.content.length, 0) : 0;
    const k = chars >= 1000 ? (chars / 1000).toFixed(1) + 'k' : String(chars);
    $('meterVal').textContent = `${k} chars · ${msgs} msg`;
    const pct = Math.min(100, (chars / 8000) * 100);
    $('meterFill').style.width = pct + '%';
  }

  /* ------------------------------------------------------------------ */
  /* Suggestions                                                         */
  /* ------------------------------------------------------------------ */

  const SUGGESTIONS = [
    { icon: 'i-code', title: 'Build something', desc: 'Write a TypeScript utility with tests', prompt: 'Write a TypeScript utility function that debounces an async function, with JSDoc and a usage example.' },
    { icon: 'i-chart', title: 'Analyse data', desc: 'Explain a trend in plain English', prompt: 'Explain how to spot seasonality in a monthly revenue time series, and what chart I should use to show it.' },
    { icon: 'i-pen', title: 'Write & refine', desc: 'Draft a crisp product update', prompt: 'Draft a short product update email announcing a new dark mode, friendly but concise, 120 words max.' },
    { icon: 'i-bulb', title: 'Think it through', desc: 'Compare options with a table', prompt: 'Compare PostgreSQL, SQLite and DuckDB for a small analytics app. Give me a Markdown table and a recommendation.' },
  ];

  function renderSuggestions() {
    const grid = $('suggestGrid');
    grid.replaceChildren();
    SUGGESTIONS.forEach((s) => {
      const b = el('button', 'suggest');
      b.type = 'button';
      b.innerHTML = `
        <span class="suggest-ico"><svg class="icon"><use href="#${s.icon}"/></svg></span>
        <span class="suggest-t">${window.MD.esc(s.title)}</span>
        <span class="suggest-d">${window.MD.esc(s.desc)}</span>`;
      b.onclick = () => {
        $('prompt').value = s.prompt;
        autoGrow();
        send(s.prompt);
      };
      grid.appendChild(b);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Sidebar / mobile                                                    */
  /* ------------------------------------------------------------------ */

  function openSidebar() {
    $('app').classList.add('side-open');
    $('scrim').hidden = false;
  }
  function closeSidebar() {
    $('app').classList.remove('side-open');
    $('scrim').hidden = true;
  }

  /* ------------------------------------------------------------------ */
  /* Settings sheet                                                      */
  /* ------------------------------------------------------------------ */

  function openSettings() {
    $('setSystem').value = prefs.system || '';
    $('setSystem').placeholder = serverDefaults.defaultSystem || 'You are a helpful assistant…';
    $('setTemp').value = prefs.temperature;
    $('setMax').value = prefs.maxTokens;
    syncRange();
    setSwitch($('setAutoScroll'), prefs.autoScroll);
    setSwitch($('setHighlight'), prefs.highlight);
    $('settingsSheet').showModal();
  }

  function syncRange() {
    const t = Number($('setTemp').value);
    $('setTempVal').textContent = t.toFixed(2);
    $('setTemp').style.setProperty('--pct', `${t * 100}%`);
    $('tempHint').textContent =
      t <= 0.3 ? 'Precise — good for code, facts and structured output.'
      : t >= 0.8 ? 'Creative — more variety, slightly less predictable.'
      : 'Balanced — lower is precise, higher is creative.';

    const m = Number($('setMax').value);
    $('setMaxVal').textContent = `${m} tokens`;
    $('setMax').style.setProperty('--pct', `${((m - 256) / (8192 - 256)) * 100}%`);
    $('tempChipVal').textContent = t.toFixed(2);
  }

  function setSwitch(node, on) {
    node.setAttribute('aria-checked', on ? 'true' : 'false');
  }
  const getSwitch = (node) => node.getAttribute('aria-checked') === 'true';

  /* ------------------------------------------------------------------ */
  /* Export                                                             */
  /* ------------------------------------------------------------------ */

  function exportChat() {
    const conv = activeConv();
    if (!conv || !conv.messages.length) return toast('Nothing to export yet', 'err');
    const lines = [
      `# ${conv.title}`,
      '',
      `_Exported ${new Date().toLocaleString()} · model: ${conv.model || 'default'}_`,
      '',
      '---',
      '',
    ];
    conv.messages.forEach((m) => {
      lines.push(m.role === 'user' ? '## You' : '## Arena AI');
      lines.push('');
      lines.push(m.content);
      lines.push('');
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = el('a');
    a.href = url;
    a.download = (conv.title || 'chat').replace(/[^\w\-]+/g, '-').slice(0, 60) + '.md';
    a.click();
    URL.revokeObjectURL(url);
    toast('Chat exported as Markdown');
  }

  /* ------------------------------------------------------------------ */
  /* Keyboard shortcuts                                                  */
  /* ------------------------------------------------------------------ */

  function bindShortcuts() {
    document.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openModelPop();
      } else if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        newConversation();
        $('prompt').focus();
      } else if (mod && e.key === '/') {
        e.preventDefault();
        openSettings();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark';
        applyTheme();
        persist();
      } else if (e.key === 'Escape') {
        closeModelPop();
        if (document.activeElement === $('prompt') && busy) controller?.abort();
        closeSidebar();
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */

  async function loadConfig() {
    try {
      const res = await window.ArenaAPI.request('/api/config');
      const cfg = await res.json();
      catalog = cfg.models || [];
      serverDefaults = cfg;

      if (!prefs.model && cfg.defaultModel) prefs.model = cfg.defaultModel;
      if (prefs.model && !catalog.some((m) => m.id === prefs.model)) prefs.model = cfg.defaultModel;

      $('keyState').textContent = cfg.keyConfigured ? 'API key active' : 'API key missing';
      $('keyState').style.color = cfg.keyConfigured ? 'var(--ok)' : 'var(--danger)';
      $('streamBadge').classList.toggle('warn', !cfg.keyConfigured);

      syncModelButton();
      renderModelList('');
    } catch (err) {
      $('keyState').textContent = 'No backend connected';
      $('keyState').style.color = 'var(--danger)';
      $('modelName').textContent = 'No backend';
      toast('No API backend connected — add one from the lock screen', 'err');
    }
  }

  async function init() {
    applyTheme();
    renderSuggestions();
    bindShortcuts();
    syncRange();

    const startPill = $('boot');

    // Model picker wiring
    $('modelBtn').onclick = (e) => {
      e.stopPropagation();
      $('modelPop').hidden ? openModelPop() : closeModelPop();
    };
    $('modelSearch').oninput = () => renderModelList($('modelSearch').value);
    document.addEventListener('click', (e) => {
      if (!$('modelPop').hidden && !e.target.closest('.model-picker')) closeModelPop();
    });

    // Composer
    const ta = $('prompt');
    ta.addEventListener('input', autoGrow);
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        $('form').requestSubmit();
      }
    });
    $('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const text = ta.value;
      if (text.trim()) send(text);
    });
    $('stopBtn').onclick = () => controller?.abort();

    // Chips
    $('sysChip').onclick = openSettings;
    $('tempChip').onclick = openSettings;

    // Scroll pinning
    const host = $('chatScroll');
    host.addEventListener('scroll', () => {
      const nearBottom = host.scrollHeight - host.scrollTop - host.clientHeight < 90;
      host.dataset.pin = nearBottom ? '1' : '0';
      $('scrollDown').classList.toggle('show', !nearBottom && host.scrollHeight > host.clientHeight);
    });
    $('scrollDown').onclick = () => scrollToEnd(true);

    // Sidebar
    $('newChat').onclick = () => { newConversation(); closeSidebar(); ta.focus(); };
    $('newChatTop').onclick = () => { newConversation(); ta.focus(); };
    $('convSearch').oninput = renderConversations;
    $('sideOpen').onclick = openSidebar;
    $('sideClose').onclick = closeSidebar;
    $('scrim').onclick = closeSidebar;
    $('exportChat').onclick = exportChat;
    $('openSettings').onclick = openSettings;
    $('themeToggle').onclick = () => {
      prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark';
      applyTheme();
      persist();
    };
    $('refreshBtn').onclick = async () => {
      $('refreshBtn').classList.add('on');
      try {
        const res = await window.ArenaAPI.request('/api/models', { method: 'POST' });
        const data = await res.json();
        if (data.models?.length) {
          catalog = data.models;
          syncModelButton();
          renderModelList($('modelSearch')?.value || '');
          toast(`${catalog.length} models available`);
        }
      } catch { toast('Could not refresh models', 'err'); }
      finally { setTimeout(() => $('refreshBtn').classList.remove('on'), 700); }
    };

    // Settings sheet
    $('settingsSheet').addEventListener('click', (e) => {
      if (e.target === $('settingsSheet')) $('settingsSheet').close();
    });
    $('settingsClose').onclick = () => $('settingsSheet').close();
    $('setTemp').oninput = syncRange;
    $('setMax').oninput = syncRange;
    $('setAutoScroll').onclick = (e) => setSwitch(e.currentTarget, !getSwitch(e.currentTarget));
    $('setHighlight').onclick = (e) => setSwitch(e.currentTarget, !getSwitch(e.currentTarget));
    $('settingsSave').onclick = () => {
      prefs.system = $('setSystem').value.trim();
      prefs.temperature = Number($('setTemp').value);
      prefs.maxTokens = Number($('setMax').value);
      prefs.autoScroll = getSwitch($('setAutoScroll'));
      prefs.highlight = getSwitch($('setHighlight'));
      window.__arenaPrefs = prefs;
      persist();
      $('settingsSheet').close();
      toast('Settings saved');
    };
    $('settingsReset').onclick = () => {
      prefs.system = '';
      prefs.temperature = 0.7;
      prefs.maxTokens = 4096;
      prefs.autoScroll = true;
      prefs.highlight = true;
      openSettings();
      toast('Defaults restored — press Save');
    };

    await loadConfig();

    if (!convs.length) newConversation();
    else {
      if (!activeId || !convs.some((c) => c.id === activeId)) activeId = convs[0].id;
      renderConversations();
      renderThread();
    }

    autoGrow();
    renderModelList('');
    setTimeout(() => startPill.classList.add('gone'), 260);
    setTimeout(() => startPill.remove(), 900);

    if (!serverDefaults.keyConfigured) {
      setTimeout(() => toast('No API key found — add it to config.json', 'err'), 900);
    }
  }

  // Started by app-boot.js only after the access gate unlocks.
  window.ArenaRealApp = { init };
  window.ArenaApp = window.ArenaRealApp;
})();
