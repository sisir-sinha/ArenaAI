/* ==========================================================================
   Markdown → polished, sanitised HTML
   Depends on: marked (UMD: window.marked), DOMPurify, hljs (optional)
   ========================================================================== */
(function () {
  'use strict';

  const hasMarked = typeof window.marked !== 'undefined';
  if (hasMarked && window.marked.setOptions) {
    window.marked.setOptions({ gfm: true, breaks: true, headerIds: false, mangle: false });
  }

  const PURIFY_CONFIG = {
    ADD_ATTR: ['target', 'rel', 'class'],
    FORBID_TAGS: ['style', 'script', 'iframe', 'form', 'input', 'object', 'embed'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'style'],
  };

  const LANG_LABEL = {
    js: 'JavaScript', javascript: 'JavaScript', ts: 'TypeScript', typescript: 'TypeScript',
    py: 'Python', python: 'Python', bash: 'Bash', sh: 'Shell', shell: 'Shell',
    json: 'JSON', html: 'HTML', xml: 'HTML', css: 'CSS', scss: 'SCSS',
    sql: 'SQL', java: 'Java', go: 'Go', rust: 'Rust', cpp: 'C++', 'c++': 'C++',
    csharp: 'C#', cs: 'C#', php: 'PHP', yaml: 'YAML', yml: 'YAML',
    md: 'Markdown', markdown: 'Markdown', diff: 'Diff', ini: 'INI', toml: 'TOML',
    dockerfile: 'Dockerfile', txt: 'Text', text: 'Text', plaintext: 'Text',
  };

  /** Escape text for safe insertion into HTML attributes/paths. */
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  function langFromClass(cls) {
    const m = /language-([\w+#-]+)/i.exec(cls || '');
    return m ? m[1].toLowerCase() : '';
  }

  /** Wrap <pre> in a code card and add a copy button. */
  function decorateCode(pre) {
    const code = pre.querySelector('code');
    if (!code || pre.closest('.code-card')) return;

    const lang = langFromClass(code.className) || langFromClass(pre.className);
    const raw = code.textContent;

    const card = document.createElement('div');
    card.className = 'code-card';
    card.dataset.lang = lang || 'text';

    const head = document.createElement('div');
    head.className = 'code-head';
    head.innerHTML =
      '<span class="code-dots"><i></i><i></i><i></i></span>' +
      `<span class="code-lang">${esc(LANG_LABEL[lang] || lang || 'code')}</span>` +
      '<span class="spacer"></span>' +
      '<button class="code-btn" data-code-action="copy" type="button" aria-label="Copy code">' +
      '<svg class="icon sm"><use href="#i-copy"/></svg><span>Copy</span></button>' +
      '<button class="code-btn" data-code-action="wrap" type="button" aria-label="Toggle soft wrap">' +
      'Wrap</button>';

    pre.parentNode.insertBefore(card, pre);
    card.appendChild(head);
    card.appendChild(pre);
    pre.dataset.raw = '1';

    // Highlight in place (skip if it's clearly not highlightable)
    if (window.hljs && window.__arenaPrefs?.highlight !== false) {
      try {
        if (lang && window.hljs.getLanguage(lang)) {
          code.innerHTML = window.hljs.highlight(raw, { language: lang, ignoreIllegals: true }).value;
        } else if (lang) {
          code.innerHTML = window.hljs.highlightAuto(raw).value;
        } else {
          code.innerHTML = window.hljs.highlightAuto(raw).value;
        }
        code.classList.add('hljs');
      } catch { /* keep plain text */ }
    }
  }

  /** Wrap wide tables so they scroll instead of blowing the layout. */
  function decorateTables(root) {
    root.querySelectorAll('table').forEach((table) => {
      if (table.parentElement?.classList.contains('table-wrap')) return;
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    });
  }

  /** Harden links + task-list checkboxes. */
  function decorateMisc(root) {
    root.querySelectorAll('a[href]').forEach((a) => {
      const href = a.getAttribute('href') || '';
      if (/^(https?:|mailto:)/i.test(href)) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer nofollow';
      }
    });
    root.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.disabled = true;
    });
  }

  /**
   * While tokens are still arriving, a half-written GFM table renders as raw
   * pipes. Patch the trailing table so it already looks like a table.
   */
  function patchPartialTable(src) {
    const lines = src.split('\n');
    let end = lines.length - 1;
    while (end >= 0 && lines[end].trim() === '') end--;
    let start = end;
    while (start >= 0 && /^\s*\|/.test(lines[start])) start--;
    const block = lines.slice(start + 1, end + 1);
    if (!block.length) return src;

    const isSep = (l) => /^\s*\|[\s:|-]*-[\s:|-]*\|?\s*$/.test(l);
    const cols = Math.max(1, (block[0].match(/\|/g) || []).length - 1);
    const sep = '|' + ' --- |'.repeat(cols);

    if (block.length === 1) {
      lines.splice(start + 2, 0, sep);
    } else if (!isSep(block[1])) {
      lines.splice(start + 2, 0, sep);
    }
    return lines.join('\n');
  }

  /**
   * Render Markdown to safe HTML.
   * @param {string} text raw markdown
   * @returns {string} sanitised HTML
   */
  function renderMarkdown(text, partial) {
    let src = String(text ?? '');
    if (partial && /\|/.test(src)) src = patchPartialTable(src);
    let html;
    if (hasMarked) {
      try {
        html = window.marked.parse(src);
      } catch {
        html = `<p>${esc(src)}</p>`;
      }
    } else {
      html = `<p>${esc(src).replace(/\n/g, '<br>')}</p>`;
    }
    return window.DOMPurify ? window.DOMPurify.sanitize(html, PURIFY_CONFIG) : html;
  }

  /**
   * Render markdown into a container: sanitise, then decorate code/tables/links.
   * @param {HTMLElement} el target container (its children are replaced)
   * @param {string} text markdown source
   * @param {boolean} [partial] true while tokens are still streaming
   */
  function paint(el, text, partial) {
    const scrollHost = el.closest('.chat-scroll');
    const prevTop = scrollHost ? scrollHost.scrollTop : 0;
    el.innerHTML = renderMarkdown(text, partial);
    decorateTables(el);
    el.querySelectorAll('pre').forEach(decorateCode);
    decorateMisc(el);
    if (scrollHost && scrollHost.dataset.pin !== '0') scrollHost.scrollTop = scrollHost.scrollHeight;
    else if (scrollHost) scrollHost.scrollTop = prevTop;
  }

  /** Plain-text (for copy / export) from markdown source. */
  function toPlain(text) {
    return String(text ?? '')
      .replace(/```[\s\S]*?```/g, (m) => m.replace(/```\w*\n?/g, ''))
      .replace(/`([^`]+)`/g, '$1')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__)(.*?)\1/g, '$2')
      .replace(/(\*|_)(.*?)\1/g, '$2')
      .replace(/^#+\s+/gm, '')
      .replace(/^>\s?/gm, '')
      .trim();
  }

  window.MD = { renderMarkdown, paint, toPlain, esc };
})();
