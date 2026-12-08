/* ==========================================================================
   Arena AI — offline demo engine
   Replaces the network layer with a canned, token-by-token stream so the UI
   can be previewed as a single self-contained file (no server, no CDN).
   It wires up the same DOM ids as the real app.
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
  const esc = window.MD.esc;

  /* ---------------- canned answers ---------------- */

  const ANSWERS = [
    {
      match: /typescript|interface|generic|ts /i,
      model: 'claude-sonnet-5-5',
      text: `Here's a **TypeScript** sample that shows interfaces, a class, generics and an async function.

### 1. Interface + union type
\`\`\`typescript
interface User {
  id: number;
  name: string;
  email: string;
  isActive: boolean;
}

type Role = "admin" | "editor" | "viewer";
\`\`\`

### 2. Class with typed members
\`\`\`typescript
class UserManager {
  private users: User[] = [];

  addUser(user: User): void {
    this.users.push(user);
    console.log(\`✅ Added user: \${user.name}\`);
  }

  getActiveUsers(): User[] {
    return this.users.filter((user) => user.isActive);
  }

  findUserById(id: number): User | undefined {
    return this.users.find((user) => user.id === id);
  }
}
\`\`\`

### 3. Generic function + async work
\`\`\`typescript
function getFirstItem<T>(items: T[]): T | undefined {
  return items[0];
}

async function fetchUserData(id: number): Promise<User> {
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve({ id, name: "Sam", email: "sam@example.com", isActive: true });
    }, 1000);
  });
}
\`\`\`

### What each feature buys you
| Feature | Purpose |
| --- | --- |
| \`interface\` | Describes the shape of a value or contract |
| \`type\` union | Restricts a value to a known set |
| \`class\` + \`private\` | Encapsulates state behind a typed API |
| Generics | Works with any type while preserving type info |
| \`async\`/\`await\` | Keeps asynchronous flows readable |

**To run it:** \`npm i -g typescript ts-node\`, save as \`app.ts\`, then \`ts-node app.ts\`. Or paste it into the TypeScript Playground — no install needed.`,
    },
    {
      match: /sse|stream|event-?source/i,
      model: 'gpt-6-sol',
      text: `**Server-Sent Events** keep one HTTP response open and push text frames as they're ready.

### How it works
- The client sends a normal request; the server replies with \`Content-Type: text/event-stream\`
- Each message is a block of \`field: value\` lines (\`data:\`, \`id:\`, \`event:\`) ending in a blank line
- \`EventSource\` parses frames, reconnects automatically, and resends the last seen id

### Minimal Node.js server
\`\`\`javascript
import { createServer } from "node:http";

createServer((req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });

  let id = 0;
  const timer = setInterval(() => {
    res.write(\`id: \${++id}\\n\`);
    res.write(\`data: \${JSON.stringify({ tick: id })}\\n\\n\`);
    if (id === 10) {
      clearInterval(timer);
      res.end();
    }
  }, 500);

  req.on("close", () => clearInterval(timer));
}).listen(8000);
\`\`\`

### EventSource events
| Event | Fires when |
| --- | --- |
| \`open\` | The connection is established |
| \`message\` | A frame without an \`event:\` field arrives |
| \`error\` | The stream drops or fails |
| custom | A frame names an event, e.g. \`event: delta\` |

> SSE is one-way and text-only — perfect for token streaming, wrong tool for binary or bidirectional traffic.`,
    },
    {
      match: /.*/,
      model: null,
      text: `Got it — here's a quick tour of what this interface does.

### Streaming, not waiting
Answers arrive **token by token** over SSE, with a live caret, elapsed time and token counts under each reply.

### Real Markdown
- **Bold**, *italic*, \`inline code\` and [links](https://example.com)
- Nested lists, blockquotes and tables all render properly
- Code fences become cards with a language label, copy button and syntax highlighting

\`\`\`js
// A code card with highlighting and a copy button
const models = await fetch("/v1/models").then((r) => r.json());
console.log(\`\${models.data.length} models available\`);
\`\`\`

| Surface | What you get |
| --- | --- |
| Composer | Enter to send, Shift+Enter for a new line |
| Model picker | Search, grouped by provider |
| Sidebar | Chats grouped by day, searchable |
| Settings | System prompt, temperature, max tokens |

> Try the model picker, the theme toggle, or press **Retry** on this message — the demo replays a canned stream instantly.`,
    },
  ];

  const MODELS = [
    { id: 'claude-sonnet-5-5', name: 'Claude sonnet 5.5', providerLabel: 'Anthropic', accent: '#d97757' },
    { id: 'claude-opus-5-5', name: 'Claude opus 5.5', providerLabel: 'Anthropic', accent: '#d97757' },
    { id: 'claude-haiku-5-5', name: 'Claude haiku 5.5', providerLabel: 'Anthropic', accent: '#d97757' },
    { id: 'gpt-6-sol', name: 'GPT 6 Sol', providerLabel: 'OpenAI', accent: '#10a37f' },
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', providerLabel: 'Google', accent: '#4285f4' },
    { id: 'grok-4.7', name: 'Grok 4.7', providerLabel: 'xAI', accent: '#c9ced6' },
    { id: 'kimi-k3p1-pro', name: 'Kimi k3p1 pro', providerLabel: 'Moonshot', accent: '#7c5cff' },
    { id: 'qwen4-max', name: 'Qwen 4 Max', providerLabel: 'Qwen', accent: '#6f4ef2' },
  ];

  const prefs = { model: 'claude-sonnet-5-5', temperature: 0.7, autoScroll: true, highlight: true, theme: 'dark' };
  window.__arenaPrefs = prefs;

  let convs = [];
  let activeId = null;
  let busy = false;
  let stopFlag = false;

  const uid = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const activeConv = () => convs.find((c) => c.id === activeId) || null;
  const modelById = (id) => MODELS.find((m) => m.id === id) || MODELS[0];

  function newConversation() {
    const conv = { id: uid(), title: 'New chat', messages: [], model: prefs.model, updatedAt: Date.now() };
    convs.unshift(conv);
    activeId = conv.id;
    renderConvs();
    renderThread();
    return conv;
  }

  function toast(msg, kind) {
    const t = el('div', 'toast' + (kind === 'err' ? ' err' : ''));
    t.innerHTML = `<svg class="icon"><use href="#${kind === 'err' ? 'i-alert' : 'i-check'}"/></svg><span></span>`;
    t.querySelector('span').textContent = msg;
    $('toasts').appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 220); }, 1900);
  }

  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); return true; }
    catch {
      const ta = el('textarea'); ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove(); return ok;
    }
  };

  /* ---------------- theme ---------------- */
  function applyTheme() {
    document.documentElement.dataset.theme = prefs.theme;
    $('themeIcon').innerHTML = `<use href="#${prefs.theme === 'dark' ? 'i-moon' : 'i-sun'}"/>`;
  }

  /* ---------------- model picker ---------------- */
  function renderModels(filter) {
    const q = (filter || '').trim().toLowerCase();
    const list = $('modelList');
    list.replaceChildren();
    MODELS.filter((m) => !q || m.name.toLowerCase().includes(q) || m.providerLabel.toLowerCase().includes(q))
      .forEach((m, i, arr) => {
        const prev = arr[i - 1];
        if (!prev || prev.providerLabel !== m.providerLabel) list.appendChild(el('div', 'pop-group', esc(m.providerLabel)));
        const item = el('button', 'pop-item' + (prefs.model === m.id ? ' sel' : ''));
        item.type = 'button';
        item.innerHTML = `<span class="model-dot" style="background:${m.accent}"></span>
          <span class="pop-meta"><span class="pop-name">${esc(m.name)}</span>
          <span class="pop-sub">${esc(m.id)}</span></span>
          <svg class="icon sm pop-check"><use href="#i-check"/></svg>`;
        item.onclick = () => {
          prefs.model = m.id;
          const c = activeConv(); if (c) c.model = m.id;
          syncModel(); closePop(); toast(`Switched to ${m.name}`);
        };
        list.appendChild(item);
      });
  }

  function syncModel() {
    const m = modelById(activeConv()?.model || prefs.model);
    $('modelName').textContent = m.name;
    $('modelProvider').textContent = m.providerLabel;
    $('modelDot').style.background = m.accent;
    $('brandSub').textContent = m.name;
  }
  function openPop() {
    $('modelPop').hidden = false;
    $('modelBtn').setAttribute('aria-expanded', 'true');
    $('modelSearch').value = '';
    renderModels('');
    setTimeout(() => $('modelSearch').focus(), 40);
  }
  function closePop() {
    $('modelPop').hidden = true;
    $('modelBtn').setAttribute('aria-expanded', 'false');
  }

  /* ---------------- conversations ---------------- */
  function renderConvs() {
    const host = $('convScroll');
    const q = $('convSearch').value.trim().toLowerCase();
    host.replaceChildren();
    const items = convs.filter((c) => !q || c.title.toLowerCase().includes(q));
    if (!items.length) {
      host.appendChild(el('div', 'conv-empty', q ? 'No chats match that search.' : 'Your chats will appear here.'));
      return;
    }
    host.appendChild(el('div', 'conv-group-label', 'Today'));
    items.forEach((c) => {
      const row = el('div', 'conv-item' + (c.id === activeId ? ' active' : ''));
      row.innerHTML = `<svg class="icon sm"><use href="#i-chat"/></svg><span class="conv-title"></span>
        <button class="conv-del" aria-label="Delete chat"><svg class="icon sm"><use href="#i-trash"/></svg></button>`;
      row.querySelector('.conv-title').textContent = c.title;
      row.onclick = (e) => {
        if (e.target.closest('.conv-del')) return;
        activeId = c.id; renderConvs(); renderThread(); closeSide();
      };
      row.querySelector('.conv-del').onclick = (e) => {
        e.stopPropagation();
        convs = convs.filter((x) => x.id !== c.id);
        if (activeId === c.id) activeId = convs[0]?.id || null;
        if (!convs.length) newConversation();
        renderConvs(); renderThread(); toast('Chat deleted');
      };
      host.appendChild(row);
    });
  }

  /* ---------------- thread ---------------- */
  const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  function scrollEnd(force) {
    const host = $('chatScroll');
    if (!force && host.dataset.pin === '0') return;
    host.scrollTop = host.scrollHeight;
  }

  function renderThread() {
    const conv = activeConv();
    $('thread').replaceChildren();
    $('welcome').hidden = Boolean(conv && conv.messages.length);
    if (conv) conv.messages.forEach((m) => addNode(m, conv));
    syncModel();
    meter();
    requestAnimationFrame(() => scrollEnd(true));
  }

  function addNode(msg, conv) {
    const row = el('article', 'msg ' + msg.role);
    if (msg.role === 'user') {
      row.innerHTML = `<div class="msg-main">
        <div class="msg-head"><span class="msg-author">You</span><span class="sep"></span>
        <span class="msg-time">${fmtTime(msg.at)}</span></div>
        <div class="bubble-user"></div>
        <div class="msg-actions">
          <button class="act" data-act="copy"><svg class="icon"><use href="#i-copy"/></svg> Copy</button>
          <button class="act" data-act="edit"><svg class="icon"><use href="#i-pen"/></svg> Edit</button>
        </div></div>`;
      row.querySelector('.bubble-user').textContent = msg.content;
    } else {
      const m = modelById(msg.model || conv.model);
      row.innerHTML = `<div class="msg-avatar"><svg class="icon"><use href="#i-spark"/></svg></div>
        <div class="msg-main">
          <div class="msg-head"><span class="msg-author">Arena AI</span>
            <span class="msg-tag">${esc(m.name)}</span><span class="sep"></span>
            <span class="msg-time">${fmtTime(msg.at)}</span></div>
          <div class="md"></div>
          <div class="msg-actions">
            <button class="act" data-act="copy"><svg class="icon"><use href="#i-copy"/></svg> Copy</button>
            <button class="act" data-act="retry"><svg class="icon"><use href="#i-refresh"/></svg> Retry</button>
            <button class="act" data-act="like"><svg class="icon"><use href="#i-thumbup"/></svg></button>
            <button class="act" data-act="dislike"><svg class="icon"><use href="#i-thumbdown"/></svg></button>
          </div>
          <div class="msg-foot">${msg.elapsed ? `${(msg.elapsed / 1000).toFixed(1)}s · ${Math.round(msg.content.length / 4)} tokens out` : ''}</div>
        </div>`;
      window.MD.paint(row.querySelector('.md'), msg.content);
      if (!msg.elapsed) row.querySelector('.msg-foot').remove();
    }

    row.addEventListener('click', async (e) => {
      const btn = e.target.closest('.act');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'copy') {
        if (await copy(msg.content)) { btn.classList.add('ok'); toast('Copied'); }
        else toast('Copy blocked in this preview', 'err');
      }
      if (act === 'edit') {
        $('prompt').value = msg.content; grow(); $('prompt').focus();
        const i = conv.messages.indexOf(msg);
        if (i >= 0) { conv.messages.splice(i); renderThread(); }
      }
      if (act === 'retry') {
        const i = conv.messages.indexOf(msg);
        if (i < 0) return;
        conv.messages = conv.messages.slice(0, i);
        renderThread();
        const lastUser = [...conv.messages].reverse().find((m) => m.role === 'user');
        if (lastUser) stream(lastUser.content, true);
      }
      if (act === 'like' || act === 'dislike') {
        btn.classList.toggle(act === 'like' ? 'ok' : 'bad');
        toast(act === 'like' ? 'Glad it helped!' : 'Noted — try Retry');
      }
    });

    $('thread').appendChild(row);
    return row;
  }

  function meter() {
    const conv = activeConv();
    const msgs = conv ? conv.messages.length : 0;
    const chars = conv ? conv.messages.reduce((n, m) => n + m.content.length, 0) : 0;
    $('meterVal').textContent = `${chars >= 1000 ? (chars / 1000).toFixed(1) + 'k' : chars} chars · ${msgs} msg`;
    $('meterFill').style.width = Math.min(100, (chars / 8000) * 100) + '%';
  }

  function setBusy(state) {
    busy = state;
    $('sendBtn').hidden = state;
    $('stopBtn').hidden = !state;
    $('sendBtn').disabled = state || !$('prompt').value.trim();
    $('streamBadge').classList.toggle('live', state);
    $('streamLabel').textContent = state ? 'Streaming…' : 'Ready';
  }

  /* ---------------- the fake stream ---------------- */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function stream(text, isRetry) {
    const conv = activeConv() || newConversation();
    if (!isRetry) {
      conv.messages.push({ role: 'user', content: text, at: Date.now() });
      if (conv.title === 'New chat') {
        const t = window.MD.toPlain(text).replace(/\s+/g, ' ').slice(0, 48);
        conv.title = t.charAt(0).toUpperCase() + t.slice(1) + (t.length >= 48 ? '…' : '');
      }
      renderConvs();
    }
    $('welcome').hidden = true;
    renderThread();
    $('prompt').value = '';
    grow();

    const row = el('article', 'msg assistant');
    row.innerHTML = `<div class="msg-avatar"><svg class="icon"><use href="#i-spark"/></svg></div>
      <div class="msg-main">
        <div class="msg-head"><span class="msg-author">Arena AI</span>
          <span class="msg-tag">${esc(modelById(conv.model).name)}</span><span class="sep"></span>
          <span class="msg-time">${fmtTime(Date.now())}</span></div>
        <div class="thinking"><span class="dots"><i></i><i></i><i></i></span>
          <span class="thinking-text">Thinking…</span></div>
        <div class="md" style="display:none"></div>
        <div class="msg-actions" style="display:none">
          <button class="act" data-act="copy"><svg class="icon"><use href="#i-copy"/></svg> Copy</button>
          <button class="act" data-act="retry"><svg class="icon"><use href="#i-refresh"/></svg> Retry</button>
        </div>
        <div class="msg-foot"></div>
      </div>`;
    $('thread').appendChild(row);
    $('chatScroll').dataset.pin = prefs.autoScroll ? '1' : '0';
    scrollEnd(true);

    const mdEl = row.querySelector('.md');
    const think = row.querySelector('.thinking');
    const actions = row.querySelector('.msg-actions');
    const foot = row.querySelector('.msg-foot');

    setBusy(true);
    stopFlag = false;
    const started = performance.now();

    const answer = ANSWERS.find((a) => a.match.test(text)) || ANSWERS[ANSWERS.length - 1];
    if (answer.model) { conv.model = answer.model; syncModel(); }

    await sleep(520);
    if (stopFlag) { row.remove(); setBusy(false); return; }

    think.remove();
    mdEl.style.display = '';
    mdEl.innerHTML = '<span class="caret"></span>';

    const full = answer.text;
    let i = 0;
    while (i < full.length) {
      if (stopFlag) break;
      const step = 2 + Math.floor(Math.random() * 6);
      i = Math.min(full.length, i + step);
      const partial = full.slice(0, i);
      const caret = mdEl.querySelector('.caret');
      window.MD.paint(mdEl, partial, true);
      mdEl.appendChild(caret || el('span', 'caret'));
      scrollEnd(false);
      await sleep(16);
    }

    const finalText = stopFlag ? full.slice(0, i) + (i < full.length ? '\n\n_(stopped)_' : '') : full;
    window.MD.paint(mdEl, finalText, false);
    const elapsed = Math.round(performance.now() - started);

    conv.messages.push({ role: 'assistant', content: finalText, at: Date.now(), model: conv.model, elapsed });
    conv.updatedAt = Date.now();
    actions.style.display = '';
    foot.textContent = `${(elapsed / 1000).toFixed(1)}s · ${Math.round(finalText.length / 4)} tokens out`;
    row._msg = conv.messages[conv.messages.length - 1];
    wireRow(row, conv);

    setBusy(false);
    meter();
    scrollEnd(prefs.autoScroll);
    $('prompt').focus();
  }

  // attach handlers to the freshly streamed node
  function wireRow(row, conv) {
    row.addEventListener('click', async (e) => {
      const btn = e.target.closest('.act');
      if (!btn) return;
      const msg = row._msg;
      if (!msg) return;
      if (btn.dataset.act === 'copy') {
        if (await copy(msg.content)) { btn.classList.add('ok'); toast('Copied'); }
        else toast('Copy blocked in this preview', 'err');
      }
      if (btn.dataset.act === 'retry') {
        const i = conv.messages.indexOf(msg);
        conv.messages = conv.messages.slice(0, i);
        renderThread();
        const lastUser = [...conv.messages].reverse().find((m) => m.role === 'user');
        if (lastUser) stream(lastUser.content, true);
      }
    });
  }

  /* ---------------- composer ---------------- */
  const MAX = 24000;
  function grow() {
    const ta = $('prompt');
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.4) + 'px';
    const len = ta.value.length;
    $('counter').textContent = len ? `${len} / ${MAX}` : '';
    $('sendBtn').disabled = !ta.value.trim() || busy;
  }

  const SUGGESTIONS = [
    { icon: 'i-code', title: 'Sample TypeScript', desc: 'Interfaces, classes, generics', prompt: 'Give me a sample TypeScript program with interfaces, a class and generics.' },
    { icon: 'i-chart', title: 'How SSE works', desc: 'Streaming explained with code', prompt: 'Explain how SSE streaming works and show a minimal Node.js example.' },
    { icon: 'i-pen', title: 'Markdown tour', desc: 'Tables, lists and code cards', prompt: 'Show me what this interface can render.' },
    { icon: 'i-bulb', title: 'Pick a model', desc: 'Try the model switcher', prompt: 'What can this chat interface do?' },
  ];

  function renderSuggestions() {
    const grid = $('suggestGrid');
    grid.replaceChildren();
    SUGGESTIONS.forEach((s) => {
      const b = el('button', 'suggest');
      b.type = 'button';
      b.innerHTML = `<span class="suggest-ico"><svg class="icon"><use href="#${s.icon}"/></svg></span>
        <span class="suggest-t">${esc(s.title)}</span><span class="suggest-d">${esc(s.desc)}</span>`;
      b.onclick = () => { $('prompt').value = s.prompt; grow(); stream(s.prompt); };
      grid.appendChild(b);
    });
  }

  /* ---------------- settings ---------------- */
  function syncRanges() {
    const t = Number($('setTemp').value);
    $('setTempVal').textContent = t.toFixed(2);
    $('setTemp').style.setProperty('--pct', `${t * 100}%`);
    $('tempHint').textContent = t <= 0.3 ? 'Precise — good for code and facts.'
      : t >= 0.8 ? 'Creative — more variety, less predictable.' : 'Balanced — lower is precise, higher is creative.';
    const m = Number($('setMax').value);
    $('setMaxVal').textContent = `${m} tokens`;
    $('setMax').style.setProperty('--pct', `${((m - 256) / 8192 - 256 + 256) / 7936 * 100}%`);
    $('tempChipVal').textContent = t.toFixed(2);
  }
  const sw = (n, on) => n.setAttribute('aria-checked', on ? 'true' : 'false');
  const swGet = (n) => n.getAttribute('aria-checked') === 'true';

  function openSettings() {
    $('settingsSheet').showModal();
    syncRanges();
  }

  /* ---------------- sidebar ---------------- */
  const openSide = () => { $('app').classList.add('side-open'); $('scrim').hidden = false; };
  const closeSide = () => { $('app').classList.remove('side-open'); $('scrim').hidden = true; };

  /* ---------------- boot ---------------- */
  function init() {
    applyTheme();
    renderSuggestions();

    // demo banner
    const banner = el('span', 'badge warn');
    banner.innerHTML = '<span class="dot"></span> Demo · canned data';
    banner.title = 'This file runs offline with simulated responses';
    document.querySelector('.topbar-actions').prepend(banner);

    $('keyState').textContent = 'Offline demo';
    $('keyState').style.color = 'var(--accent)';
    $('streamLabel').textContent = 'Ready';
    $('setSystem').value = '';
    $('setSystem').placeholder = 'You are Arena AI, a precise, warm and highly capable assistant…';
    syncRanges();

    newConversation();

    // composer
    const ta = $('prompt');
    ta.addEventListener('input', grow);
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); }
    });
    $('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = ta.value.trim();
      if (v && !busy) stream(v);
    });
    $('stopBtn').onclick = () => { stopFlag = true; toast('Generation stopped'); };

    // header
    $('modelBtn').onclick = (e) => { e.stopPropagation(); $('modelPop').hidden ? openPop() : closePop(); };
    $('modelSearch').oninput = (e) => renderModels(e.target.value);
    document.addEventListener('click', (e) => {
      if (!$('modelPop').hidden && !e.target.closest('.model-picker')) closePop();
    });
    $('refreshBtn').onclick = () => toast('Offline demo — model list is static');
    $('newChatTop').onclick = () => { newConversation(); ta.focus(); };
    $('newChat').onclick = () => { newConversation(); closeSide(); ta.focus(); };
    $('themeToggle').onclick = () => {
      prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark';
      applyTheme();
    };

    // sidebar
    $('convSearch').oninput = renderConvs;
    $('sideOpen').onclick = openSide;
    $('sideClose').onclick = closeSide;
    $('scrim').onclick = closeSide;
    $('openSettings').onclick = openSettings;
    $('sysChip').onclick = openSettings;
    $('tempChip').onclick = openSettings;
    $('exportChat').onclick = () => {
      const conv = activeConv();
      if (!conv || !conv.messages.length) return toast('Nothing to export yet', 'err');
      const md = [`# ${conv.title}`, '', '---', '', ...conv.messages.flatMap((m) => [
        m.role === 'user' ? '## You' : '## Arena AI', '', m.content, ''])]
        .join('\n');
      try {
        const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
        const a = el('a'); a.href = url; a.download = 'chat.md'; a.click();
        URL.revokeObjectURL(url);
        toast('Exported as Markdown');
      } catch { toast('Download blocked in this preview', 'err'); }
    };

    // scroll pinning
    const host = $('chatScroll');
    host.addEventListener('scroll', () => {
      const near = host.scrollHeight - host.scrollTop - host.clientHeight < 90;
      host.dataset.pin = near ? '1' : '0';
      $('scrollDown').classList.toggle('show', !near && host.scrollHeight > host.clientHeight);
    });
    $('scrollDown').onclick = () => scrollEnd(true);

    // settings sheet
    $('settingsSheet').addEventListener('click', (e) => {
      if (e.target === $('settingsSheet')) $('settingsSheet').close();
    });
    $('settingsClose').onclick = () => $('settingsSheet').close();
    $('setTemp').oninput = syncRanges;
    $('setMax').oninput = syncRanges;
    $('setAutoScroll').onclick = (e) => { const n = e.currentTarget; sw(n, !swGet(n)); prefs.autoScroll = !prefs.autoScroll; };
    $('setHighlight').onclick = (e) => { const n = e.currentTarget; sw(n, !swGet(n)); prefs.highlight = swGet(n); window.__arenaPrefs.highlight = prefs.highlight; };
    $('settingsSave').onclick = () => {
      prefs.temperature = Number($('setTemp').value);
      $('settingsSheet').close();
      toast('Settings saved');
    };
    $('settingsReset').onclick = () => {
      $('setTemp').value = 0.7; $('setMax').value = 4096;
      sw($('setAutoScroll'), true); sw($('setHighlight'), true);
      syncRanges(); toast('Defaults restored');
    };

    // shortcuts
    document.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openPop(); }
      else if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); newConversation(); ta.focus(); }
      else if (mod && e.key === '/') { e.preventDefault(); openSettings(); }
      else if (mod && e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault(); prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark'; applyTheme();
      } else if (e.key === 'Escape') { closePop(); closeSide(); }
    });

    grow();
    const boot = $('boot');
    setTimeout(() => boot.classList.add('gone'), 200);
    setTimeout(() => boot.remove(), 800);
  }

  // Only claim the app slot when there is no real engine to use.
  window.ArenaDemo = { init };
})();
