# Key Relay — handoff for coding agents

Repo `inathael-58/SillyTavern-KeyRelay` (public) · SillyTavern & TauriTavern extension · version **1.0.2** · default branch `main` · handoff written 2026-12-19.

The README is the user guide (Thai). This file is for whoever changes the code.

Before changing or syncing shared modules or creating an extension, read `AGENTS.md` in `inathael-58/TavernKit`.

## What it does

Automatic API key failover and rotation for both **TauriTavern** and **SillyTavern**. Keeps using the active key until a configured failure occurs (401/403, 429, 402, Gemini `PROHIBITED_CONTENT`/empty candidate, or optional 5xx/529), puts the failing key in cooldown, rotates silently via `/api/secrets/rotate`, and retries the original request transparently (up to `maxRetries` times).

Crucially, TauriTavern converts non-quiet chat generation errors into HTTP 200 OK assistant payloads (`id: "tauritavern-error-..."` / `"tauritavern-error-chunk-..."`, text prefixed with `[API Error]\n...` across OpenAI, Gemini, Claude, and Cohere chunk shapes). Key Relay inspects both standard HTTP/JSON/SSE errors and TauriTavern's synthetic error responses.

## Where its data lives

- Real API keys live in TauriTavern / SillyTavern's own Secret Manager (`/api/secrets/*`). Never stored in extension settings.
- Settings, cooldown timestamps, and up to 5 redacted diagnostic records live in `extensionSettings.key_relay`.

## Talks to

`globalThis.KeyRelay`. Slash commands `/keyrelay` and `/kr-debug`. Uses `SillyTavern.getContext()` and `/api/secrets/*` only (no internal ST module imports).

## Files

- `README.md` — User guide (Thai).
- `index.js` — Runtime fetch interceptor, Secrets REST wrapper, settings UI, opaque report overlay, slash commands, version check.
- `lib.js` — Pure logic (no DOM, no ST imports): provider registry, TauriTavern + ST error extraction, failure classification, random/round-robin selection, cooldowns, key parser, redaction, diagnostic report formatting.
- `style.css` — One visual system via `theme-palette.js` (`--kr-p-*`), width-contained settings root (`contain: inline-size`), phone-safe fixed overlay (`100vh`/`100dvh`).
- `theme-palette.js` — Shared file (`PALETTE_VERSION 4`, same in every repo). Copy whole; never edit here only.
- `manifest.json` — ST extension manifest (`version: "1.0.0"`).
- `package.json` — `npm test` runs `node --test test/*.test.mjs`.
- `test/lib.test.mjs` — Unit tests for `lib.js`.

## Build, test, release

- Tests: `npm test` (runs `node --test test/*.test.mjs`). Run before every commit.
- Release: bump `manifest.json` version **and** `const VERSION` in `index.js` together.
- Verify `manifest.json` parses: `node -e "JSON.parse(require('fs').readFileSync('manifest.json'))"`.

## Watch out

- Never use `window.confirm()`, `window.prompt()`, or native `<dialog>` — they misbehave on iOS WKWebView / TauriTavern. Use inline 2-step confirm bars, inline editors, and the fixed `#kr_overlay` sheet.
- Never import internal ST modules (`../../../secrets.js`, `../../../../script.js`). Keep using `SillyTavern.getContext()` + `/api/secrets/*`.
- In `streamPayloadHasVisibleOutput()`, always check `extractStreamPayloadError()` first so TauriTavern's synthetic `[API Error]` stream chunks are never mistaken for real assistant text.
- Keep `#kr_overlay` below Quick Dock's z-index (`z-index: 10040`).

## Latest changes (newest first)

- 2026-12-19 Show version in Extensions drawer header and add tap-to-reload VPS cache helper (1.0.2)
- 2026-12-13 Keep the settings drawer collapsed by default (1.0.1)
- 2026-12-13 Key Relay 1.0.0: TauriTavern & SillyTavern automatic API key failover

## Efficient Execution & Token Budget
- **Targeted Reads:** Read only files directly relevant to the task. Avoid broad codebase scans when target files are known.
- **No Redundant Reads:** Do not reread an already-inspected file unless it was modified, new evidence requires it, or prior details were lost after context compaction.
- **No Loop Verification:** Reuse findings from previous reads and tool outputs. Do not repeatedly summarize, re-plan, or re-verify established facts.
- **Strict Subagent & Browser Policy:** Never spawn subagents, browser agents, or Playwright unless explicitly requested or strictly required for the task.
- **Scoped Testing:** Run only tests directly related to the changed files or functions (e.g., skip full test suites for CSS/UI tweaks).
- **Stop When Done:** Make focused edits, verify once, then stop immediately and report. If blocked, state the exact blocker instead of repeating the same checks.
