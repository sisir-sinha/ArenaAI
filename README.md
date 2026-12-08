# Arena AI — premium chat UI

A fast, private chat interface for the [Arena](https://arena.ai) API. It streams
tokens over SSE, renders full Markdown with syntax-highlighted code cards, and
speaks both Arena endpoint dialects (`/v1/messages` for Claude / Gemini / Qwen,
`/v1/responses` for GPT / Grok / Muse) behind a single toggle-free model picker.

![dark and light themes, streaming, code cards, tables](shots/preview.png)

## Features

- **True token streaming** — server-side SSE proxy, no polling, cancel any time
- **Live model catalogue** — reads `/v1/models`, so every model on your account
  appears in the picker, grouped by provider, with search
- **Automatic dialect routing** — picks `messages` or `responses` per model and
  retries without optional params a model rejects (e.g. `temperature`)
- **Polished Markdown** — GFM tables, task lists, blockquotes, and code cards
  with syntax highlighting, copy, and soft-wrap. Partial tables render as real
  tables mid-stream instead of raw pipes
- **Multiple conversations** — grouped by Today / Yesterday / 7 days, searchable,
  persisted locally, deletable
- **Message actions** — copy, regenerate, edit & resend, thumbs feedback
- **Model settings** — system instructions, temperature, max tokens, auto-scroll,
  syntax highlighting, light/dark theme
- **Keyboard-first** — `Enter` send, `Shift+Enter` newline, `⌘/Ctrl+K` models,
  `⌘/Ctrl+N` new chat, `⌘/Ctrl+/` settings, `⌘/Ctrl+Shift+B` theme, `Esc` stop
- **Markdown export** of the current conversation
- **Zero CDN dependencies** — Markdown, sanitiser and highlighter are bundled
  locally, so it works offline and behind a strict CSP
- Responsive down to small phones, `prefers-reduced-motion` and print styles

## Two ways to run it

| | how | what you get |
| --- | --- | --- |
| **`demo.html`** | open the file — no server, no key, no network | the real UI with canned, token-by-token demo answers |
| **`npm start`** | full app on `http://localhost:8000` | live streaming from the Arena API with every model on your key |

`demo.html` is a single self-contained file (CSS, JS and the Markdown/highlight
libraries are all inlined), built from the real source by
`npm run build:demo`. It's the fastest way to eyeball the interface — including
in sandboxed viewers with no network access. It also ships a "Demo · canned
data" badge so nobody mistakes it for a live model.

## Quick start

```bash
git clone <this repo> && cd ArenaAI
npm install                 # optional: vendor/ files are committed, so run alone works
cp config.example.json config.json
# put your key in config.json
npm start                   # http://localhost:8000
```

`config.json`:

| key | meaning |
| --- | --- |
| `apiKey` | Arena API key (or set `ARENA_API_KEY`) |
| `baseUrl` | defaults to `https://api.arena.ai` |
| `model` | default model id, e.g. `claude-sonnet-5-5` |
| `port` | defaults to `8000` (or `PORT`) |
| `systemPrompt` | optional default system instruction (the UI can override it) |

Check what your key can reach:

```bash
curl https://api.arena.ai/v1/models -H "Authorization: Bearer $ARENA_API_KEY"
```

## Layout

```
demo.html              single-file offline demo (generated, open directly)
scripts/build-demo.mjs inlines CSS/JS/vendor into demo.html
server.js              HTTP server, SSE proxy, model discovery, dialect routing
public/index.html      app shell + inline SVG icon sprite
public/css/styles.css  design system (dark/light, tokens, components)
public/js/markdown.js  marked → DOMPurify → code-card/highlight decoration
public/js/app.js       streaming client, conversations, settings, shortcuts
public/js/demo.js      offline demo engine (canned streams, same DOM contract)
public/vendor/         marked, DOMPurify, highlight.js (bundled locally)
```

## Deployment & CI

| workflow | trigger | what it does |
| --- | --- | --- |
| `deploy-pages.yml` | push to `main`, manual | builds `demo.html`, runs `check:demo`, publishes to **GitHub Pages** |
| `api-smoke.yml` | manual, Mondays 06:00 UTC | probes `/v1/models` and streams a token through `/v1/messages` using repo secrets |

Live demo: **https://sisir-sinha.github.io/ArenaAI/**

The published page is the static demo — canned responses, no API calls, so no
key can leak through GitHub Pages. The key lives only in
**Settings → Secrets and variables → Actions → `ARENA_API_KEY`**, where the
smoke test reads it and the logs mask it.

To point the smoke test at another model, run *Arena API smoke test* from the
Actions tab and pass a `model` input.

`npm run check:demo` guards the single-file contract (no external assets, all
DOM hooks present, inline scripts parse) and runs in CI before every deploy.

## API

| route | purpose |
| --- | --- |
| `GET /api/config` | model list, defaults, key status |
| `GET /api/health` | uptime and catalogue size |
| `POST /api/models` | force-refresh the catalogue |
| `POST /api/chat` | `{ model, messages, system, temperature, maxTokens }` → SSE stream |

SSE events: `start`, `delta` (`{ text }`), `done` (`{ usage, elapsedMs }`),
`aborted`, `error` (`{ message, status }`).

## Notes

- The key stays server-side; the browser never sees it. Don't commit
  `config.json` or share it with a real key.
- History lives in `localStorage`, so it survives refreshes on the same browser.
  Clear it any time from the sidebar.
- Stop cancels the browser connection and the upstream request; billing may still
  include tokens already produced.
- Before public deployment add authentication, rate limiting and HTTPS — this
  build assumes a trusted local operator.
