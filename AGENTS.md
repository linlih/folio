# AGENTS.md

Guidelines for AI coding agents working in the **Folio（页）** repository.

## 1. Project Overview

Folio is a local-first, open-source (**AGPL-3.0**) cross-platform PKM application (macOS, Windows, Linux, Android; iOS in progress) built with **Tauri 2**, **React 19 + TypeScript**, **TipTap (ProseMirror)**, **@xyflow/react**, **Loro CRDT**, and **SQLite**.

Before making non-trivial architectural or feature changes, consult [`design/ARCHITECTURE.md`](design/ARCHITECTURE.md) and the relevant spec under [`design/`](design/) (`outliner.md`, `query.md`, `inbox-and-tags.md`, `ai.md`, `attachments.md`, `habits.md`, `stats.md`, `toc.md`).

## 2. Repository Structure

```
crates/
  folio-core/     Domain model, doc IDs, Loro schemas, content/index extraction (no IO)
  folio-store/    SQLite persistence (store.db + index.db), queries, backups, compaction, stats
  folio-sync/     E2EE sync client, crypto, protocol, multi-peer simulator
  folio-io/       Import / Markdown & query export
  folio-ai/       Anthropic & OpenAI-compatible streaming client + tool calling
  folio-mcp/      Localhost read-only MCP Streamable HTTP server
  folio-clip/     Link metadata / excerpt fetcher for Inbox
  folio-apk/      Android native plugin bridge (APK updates, share intents, Keystore)
  folio-server/   Self-hosted axum sync relay server
src-tauri/        Thin Tauri 2 shell: IPC commands, windows, diagnostics, desktop/mobile hooks
web/              React frontend + Vitest suite
  src/platform/   Backend interface (`backend.ts`), Tauri impl (`tauri.ts`), memory mock (`memory.ts`)
  src/bindings/   Hand-maintained TS types mirroring Tauri commands (`commands.ts`)
  src/docs/       DocHub, Persistence (single frontend write path), Loro helpers, undo
  src/editor/     TipTap extensions + vendored/patched `src/vendor/loro-prosemirror/`
  src/design/     Design tokens, base styles, light/dark themes
  src/i18n/       `en.json` and `zh.json` UI translations
scripts/          Dev, test, sync-dev, font fetching, and release scripts
design/           Architecture docs, ADRs, mockups, and research
```

## 3. Architectural Invariants (Must Preserve)

1. **Single write path**:
   - In Rust, `Store::apply_update` (`crates/folio-store/src/lib.rs`) is the sole persistence write path for document content.
   - In the frontend, open documents are managed by `DocHub` (`web/src/docs/hub.ts`) and persisted exclusively through `Persistence` (`web/src/docs/persistence.ts`). Never duplicate document content into Zustand stores.
2. **Source of truth vs. derived index**:
   - `store.db` (Loro snapshots + append-only update log + `local_settings` + sync outbox) is the source of truth.
   - `index.db` (FTS5 trigram, backlinks, block refs, tasks, tags) is derived and must remain safely deletable and rebuildable from `store.db`.
3. **Core vs. shell separation**:
   - Keep business logic inside `crates/*` (free of Tauri dependencies). `src-tauri/` should stay a thin IPC wrapper.
4. **Platform abstraction & contract parity**:
   - UI code must never import `@tauri-apps/api` directly; go through `Backend` (`web/src/platform/backend.ts`).
   - Whenever you add or change a Tauri command, update all four places together: `src-tauri/`, `web/src/bindings/commands.ts`, `web/src/platform/tauri.ts`, and `web/src/platform/memory.ts`.
5. **Settings placement**:
   - Settings that should sync across devices belong in the `workspace` Loro doc.
   - Device-specific settings (window geometry, panel toggles, UI language, font download state, etc.) belong in `local_settings` in `store.db`.
6. **CRDT & Editor invariants**:
   - Preserve `bid` block IDs on moves/cuts/drags within a doc; regenerate `bid` when pasting into another card.
   - Concurrently created Loro sub-containers must merge safely rather than overwrite.
   - `web/src/vendor/loro-prosemirror/` is vendored with local patches—read `VENDORED.md` and run editor/concurrency tests if touching binding behavior.
7. **License discipline**:
   - Folio is **AGPL-3.0**. Learn from design docs/ideas of other projects if needed, never copy third-party code verbatim without compatible licensing.

## 4. Development & Verification

### Running locally
- First-time setup (if fonts are missing): `./scripts/fetch-fonts.sh && npm install`
- Frontend-only dev (in-memory backend): `npm run dev`
- Full desktop app dev: `npm run tauri dev`
- Local multi-device sync testing:
  - `scripts/sync-dev.sh server`
  - `scripts/sync-dev.sh copy a` and `scripts/sync-dev.sh copy b` (requires Vite running on port 5173)

### Testing & Verification
Run the full verification suite (same checks as `.github/workflows/ci.yml`):
```bash
./scripts/test.sh
```
This runs:
1. `cargo test --workspace --quiet`
2. `npm --prefix web run --silent typecheck` (`tsc --noEmit`)
3. `npm --prefix web run --silent test` (`vitest run`)

Important testing notes:
- **Bug-fix rule**: Write a failing reproduction test before applying the fix (`design/ARCHITECTURE.md` §0.1).
- **Console errors fail frontend tests**: `web/test/setup.ts` fails any test that emits a non-allowlisted `console.error`.
- **Cross-language fixtures**: If you change how the editor writes Loro documents or how `folio-core` extracts content/index data, verify `crates/folio-core/tests/editor_fixtures.rs` and `crates/folio-io/tests/` (and update fixtures via `UPDATE_FIXTURES=1 npm --prefix web test` when intentional).
- **Loopback socket tests**: A few Rust tests (e.g. `src-tauri`'s APK download test and HTTP tests in `folio-server` / `folio-mcp`) bind/connect to `127.0.0.1` and require localhost networking to pass.
- **PATH in non-interactive shells**: Ensure Rust binaries (`cargo` / `rustc`, e.g. `~/.rustup/toolchains/*/bin` or `~/.cargo/bin`) are on `PATH` when invoking `./scripts/test.sh`.

## 5. UI, i18n, Commits & Releases

- **Internationalization**: Never hardcode user-facing UI strings; add keys to both `web/src/i18n/locales/en.json` and `web/src/i18n/locales/zh.json`, and style using tokens in `web/src/design/tokens.css`.
- **Commits**: Use concise English commit messages, typically prefixed by feature/area (e.g., `Inbox: ...`, `Board: ...`, `Table of contents: ...`), stating the observable behavior. Never commit or push unless the user asks.
- **Releases**: Do not bump version numbers manually across files. Releases are created from a clean `main` branch via `./scripts/release.sh <version> -m "<notes>" [--push]`, which updates `src-tauri/tauri.conf.json`, `web/package.json`, `Cargo.toml`, `package-lock.json`, and `Cargo.lock`, commits, and tags.
