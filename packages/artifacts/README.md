# @kangyishuai/dsh-artifacts

> Local artifact pages for DSH sessions: the model publishes a self-contained HTML page, a compact row appears in the timeline, and the page refreshes in place in the right sidebar.

[中文](./README.zh-CN.md)

Unofficial plugin for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). Not affiliated with DeepSeek.

> **Status: mechanics verified, library verified (web + desktop).** The preview/versioning behaviours below were measured on a real `dsh --profile web` host in a temporary `DSH_HOME`. The library features (project attribution, multi-kind artifacts, filtering, cascade cleanup, cross-plugin contract) are covered by unit tests, `pnpm smoke:artifacts` (web) and the desktop read-only regression via `pnpm gate artifacts`. See the compatibility table for exactly what was verified.

## What it does

In DSH 0.3.0-rc.5, choose **Standard mode** to let the model call `artifact`. Chat mode excludes this tool.

- **One tool, four verbs.** `artifact` with `action` = `publish` (new artifact), `append` (new version of the same id), `list`, `read`. The body is passed as `content` (or `html` for HTML) and stored under the DSH data root — nothing is uploaded.
- **Five kinds, one library.** `kind` = `html` (default), `markdown`, `json`, `csv`, `image`. Text kinds are stored as UTF-8 and previewed as `<pre>` in the panel; images (PNG / JPEG / GIF / WebP / SVG) are passed as a `data:` URL or bare base64, stored as raw bytes, and previewed with `<img>` through the read-only route. Every list row carries `kind`.
- **Attribution and provenance.** Each artifact records the owning `projectId` / `threadId` (passed by the caller) and the `sessionId` / `toolCallId` derived from the tool call context — `meta.json` keeps the first creator, and every version keeps its own source, so you can answer "which thread produced this version?".
- **Query and metering.** `artifacts/list` filters by project, session, thread, kind, title substring and time window (conditions AND-ed), and returns a `summary` with count/bytes plus a per-project rollup.
- **A compact timeline row.** Each `publish` / `append` call renders as `Artifact <id> 最新 vN [打开预览]` through the `tool.call.toolview` keyed slot, so page markup never enters the conversation log. Ids keep non-ASCII title characters (`q3-报告-2026`). `list` / `read` calls keep a compact neutral row (`Artifact 列表 · 3 项` / `Artifact 读取 · <id> [vN]`, or `失败 · …`) so the call stays visible: a keyed `tool.call.toolview` cell is a **replacement point**, so rendering nothing would hide the whole card. The neutral row has no preview button and fetches nothing.
- **A library list.** With no artifact selected the tab shows a list: generated SVG cover (`GET /artifacts/<id>/cover.svg`) used as a thumbnail, title, kind, version, size, project and timestamp, plus a `n items · X KB` summary, a title search box and kind filters (an empty search result offers a clear button), No headless renderer is involved, so nothing stays resident. The same view accepts a `projectId` parameter, so another plugin can open "this project's artifacts" instead of the global library.
- **Cascade cleanup, by the book.** `artifacts/remove` moves matching artifacts to `artifacts-trash/` (never a bare `rm -rf`), `artifacts/restore` brings them back, and `artifacts/purge` is the explicit hard delete. `artifacts/archive` marks artifacts read-only (the version files stay, appends are refused), and every destructive call supports `dryRun: true` to report count/bytes/ids first — the `bytes` there is every version that will actually move (row `bytes` stays "latest version", `totalBytes` is the all-versions size).
- **A live sidebar panel.** The `artifact` tab type renders the latest version inside a **fully sandboxed** iframe (`sandbox=""`: no `allow-scripts`, no `allow-same-origin`) and polls the host Remote `artifacts/latest`; a new version replaces `srcDoc` on the **same** iframe instead of remounting it. Before rendering, a document CSP is injected at the **very start of the document** (right after the doctype, before any artifact byte): `default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'`. Scripts therefore cannot run in the panel and automatic requests/navigation (images, fonts, fetch, forms, `<base>`, meta refresh) are blocked; a user click on an `<a href>` can still navigate the preview iframe itself, but it stays an opaque origin and cannot reach the host page. Inline styles and `data:` images keep rendering. The HTTP route keeps its own CSP.
- **Old rows point to the latest version.** Every row opens the panel by artifact id, and the panel always reads the newest version, so a row created for `v1` shows `v3` once the page has moved on.
- **A read-only URL.** `GET /artifacts/<id>[?v=N]` serves one version behind the host's connection check, with a strict `Content-Security-Policy`, `nosniff`, and `no-store`. Bad URLs are rejected instead of guessed: a malformed percent-encoded id, or a `?v=` that is not a canonical positive integer (no leading zeros, decimal point or whitespace), is `400`; a version whose bytes no longer match `meta.json` answers `500 artifact version corrupted` instead of serving the body.

## Library API for other plugins

`artifacts` is also a service: other plugins read artifacts through a versioned Remote contract instead of touching this plugin's storage directory.

- host half: `ctx.get("artifacts")` → `undefined` means "not installed" (degrade, do not pretend the library is empty), then call `list` / `latest` / `version` / …
- client half: `ctx.connection.rpc.call("/api", "artifacts/list", { args: { request: { projectId } } })`
- Check `artifacts/version` for the contract. The current version is `artifacts/3`. By default, `list` returns up to 200 rows. `hasMore` indicates additional matches, and `summary` counts only the returned rows.

Method names, parameter schemas, row shape, error codes and the degradation checklist live in [docs/plugin-conventions.md §8](../../docs/plugin-conventions.md#8-跨插件调用契约remote-api).

## Install

```bash
dsh plugin --profile desktop add @kangyishuai/dsh-artifacts
```

Restart the DSH desktop app afterwards. For the web profile, use `dsh plugin --profile web add @kangyishuai/dsh-artifacts` and reload the page.

## Side effects & risks

- **Writes files.** Each artifact is a directory `<data root>/artifacts/<id>/` holding `meta.json` and one `vN.html` file per version. The data root is `config.dataRoot`, else `$DSH_HOME`, else `~/.dsh`. Deleting the directory deletes the artifact; ids carry a random suffix so a deleted id is never reused.
- **Private storage permissions (0.6.1, POSIX).** Activation tightens `<dataRoot>/artifacts/` to `0700` (creating it if missing) and an existing `<dataRoot>/artifacts-trash/` to `0700` (it is not created at activation). Known artifact/trash entry directories (safe single-segment ids, including `<id>.<base36>` trash keys) are tightened to `0700`, and their `meta.json`, `notes.json`, `vN.<ext>` plus recognizable atomic-write temp leftovers to `0600`. Migration changes permissions only, never contents, and is idempotent: unknown top-level/child entries (including unknown symlinks) and hard-linked files are left untouched, unknown directories are not recursed into, and known paths that are symlinks or non-regular files fail closed (warn + `privateStorageReady === false`, without blocking activation; a safe prefix may already have been tightened). The public `dataRoot` — even when it is a shared directory or a symlink path holding other plugins' or users' files — and its parents are never chmod'ed; only the plugin's own `artifacts/` and `artifacts-trash/` trees are guarded. Every private read/write/atomic write/exclusive version publish/move/delete re-checks the guards: symlinks, non-regular files, out-of-root paths and hard-linked write targets fail closed (hard-link reads are allowed and do not change the inode; deletes/moves never follow links, and an internal symlink is only unlinked itself). Version claims keep the `O_EXCL`/`EEXIST` retry semantics. POSIX mode bits are enforced and asserted on POSIX only (Windows skips the mode tests; the guards still run). The canonical atomic-write temp file is created with the process umask and then `chmod 0600` before rename, so it can be briefly readable inside the `0700` plugin directory. Exported/downloaded plain or encrypted HTML share files are produced by the client or a user action outside the plugin directories and are never chmod'ed by this plugin.
- **Writes are crash- and concurrency-safe within one process.** Every version is published through a unique temp file and an exclusive (`O_EXCL`) `vN.<ext>` claim, so two concurrent `append`s to one id each get their own version instead of overwriting each other; after a crash the list skips an artifact that has no versions yet. `read()` re-checks the recorded byte count and SHA-256 and refuses a corrupted version (`artifacts/failed` with `reason: "corrupt-version"`) rather than serving it. Two DSH processes sharing one data root still never overwrite version bytes (the exclusive claim is cross-process), but `meta.json` updates are serialized only inside one process — the last writer can drop the other process's version record from the list.
- **Adds one HTTP route.** `/artifacts/` is registered on the host web server. It rejects unauthenticated requests, answers `GET`/`HEAD` only, and never serves a directory listing.
- **Serves model-authored markup.** The preview iframe is fully sandboxed (`sandbox=""`, no `allow-scripts` / `allow-same-origin`) and page scripts never run: the sandbox blocks execution and the panel injects a document CSP before any artifact byte; the route sends `default-src 'none'` with inline styles only. Treat artifact content as untrusted, the same way the model's other output is treated.
- **No network egress, no telemetry, no install scripts.**

## Sharing and LAN access

Artifacts are **local**: the URL is `http://127.0.0.1:<port>/artifacts/<id>`, served by the DSH host that owns the data. This plugin does not offer "one-click LAN sharing", and it never will without a deliberate opt-in, because the host cannot expose a single route:

- **The desktop app cannot bind a LAN address.** Its host child process takes no `--host`, and `dsh-app://app/*` forwards to loopback with a host cookie. Verified on 0.2.2-rc.3: `lib/main.js` contains no `--host` or `--trusted-host` handling at all.
- **`--host` belongs to the web profile.** `dsh --profile web --host <LAN IP>` binds one concrete local interface and exposes **the whole GUI** — every `/api` route, every plugin route, and this plugin's `/artifacts/` route. `--public-url` only changes the advertised address; it grants no trust, and wildcard hosts are rejected. Add `--trusted-host`, a reverse proxy, and `--tls-cert/--tls-key` before letting anyone else reach it, and treat it as your own security decision.

If someone else needs to see an artifact, use one of these instead:

1. **Export a single file** (the default, safest): self-contained HTML you can send over any channel.
2. **Your own static hosting** (GitHub Pages, an object store, an internal web server) — you own the access control and the lifetime.
3. **A local reverse proxy** in front of the loopback URL, if your network already has one.

Do not treat an artifact URL as an access-control boundary: the route authenticates the browser session, not a person.

## Limits

- Each version can store up to 2 MiB of decoded data. HTML pages never execute scripts: the panel iframe is fully sandboxed and both the URL route and the injected panel CSP forbid scripts (inline styles and `data:` images still render; `blob:` is unreachable without scripts, and relative-URL assets are not available in the opaque-origin iframe). Markdown/CSV are served as `text/plain` so a browser previews instead of downloading them.
- An artifact's kind is fixed at creation: `append` must use the same kind (a different kind is rejected instead of silently mixing formats).
- The panel polls once per second while visible; a push channel is a later optimization.
- If a restored sidebar tab lacks navigation parameters, the plugin tries to reopen the last viewed artifact. It falls back to the library if there is no saved ID or the artifact was deleted.

## What's new in 0.3

- **Version diff** — `artifacts/diff` compares two versions of a text artifact and returns bounded hunks; the panel header has a **Compare** button.
- **Annotations** — leave a one-line note on a specific version (`artifacts/annotate` / `artifacts/notes`); stored per artifact in `notes.json`, corrupt files are never overwritten.
- **Encrypted sharing** — export one version as a **self-contained encrypted HTML** file (AES-256-GCM; password mode uses PBKDF2 600k, link mode keeps the 256-bit key in the URL fragment).

> Encrypted sharing is a **transport envelope, not access control**: the file never talks to a server, but if you hand out the file _and_ the key together, there is no encryption left. No revocation, no per-person access, no audit log.

## Bilingual UI

The panel follows the DSH language setting and supports Chinese and English. It falls back to Chinese if the locale service is unavailable. The `artifact` tool description and API field names use English.

## What's new in 0.6

- **Empty states tell the truth**: a search with no matches now says “No artifacts match “…”” and offers a **Clear search** button, instead of claiming there are no artifacts at all (en/zh).
- **Trash empty state explains itself**: deleted artifacts land there first, and can be restored or deleted for good.
- **Copy the decryption fragment**: after exporting a link-key share, the `#k=…` fragment is shown next to a **Copy** button (clipboard API, with a selection fallback when the clipboard is denied).
- 0.5.1 (same release train): the byte/token display format was unified across all plugins (ADR 0032) — `1 MB` instead of `1.0 MiB`, `1.2K` instead of `1.2k`.

## What's new in 0.5

- **Trash batch actions**: select rows in the trash (select-all / restore selected / delete selected). Deleting selected keeps the two-step confirm and shows the impact via a dry run first (ADR 0002).
- **Password strength hint** when exporting an encrypted share file (weak / medium / strong, judged locally).
- The library view moved into the `lib/client.library.js` chunk (ADR 0030) — same behaviour, room for future UI.

## Compatibility

| Plugin            | Verified on DSH                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Notes                                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Source 2026-12-31 | 0.4.0-rc.2 · Unreleased private-storage hardening (0.6.1): `artifacts/` and an existing `artifacts-trash/` are `0700`, known plugin files are `0600`, known legacy data is migrated in place without changing contents, and unknown entries/hard links are untouched; all private read/write/publish/move/delete calls go through symlink-safe guards. Verified: **172 unit tests** (14 new), `pnpm verify` green, isolated web `pnpm smoke:artifacts` **18 PASS / 0 SKIP / 0 FAIL**; desktop read-only smoke was not run (it requires a running desktop CDP endpoint and would touch the live desktop). |
| 0.6.0             | 0.4.0-rc.2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | No plugin code change needed. Web smoke 18 PASS / 0 SKIP; isolated desktop read-only 4 PASS / 0 SKIP.         |
| 0.6.0             | 0.4.0-rc.1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | No plugin code change needed. Web smoke 18 PASS / 0 SKIP; isolated desktop read-only 4 PASS / 0 SKIP.         |
| 0.6.0             | 0.3.0-rc.5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | No plugin code change needed. Web smoke 18 PASS; desktop read-only 4 PASS.                                    |
| 0.6.0             | 0.3.0-rc.3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Published Markdown in Standard mode and opened a pre-upgrade artifact in Projects.                            |
| 0.6.0             | 0.3.0-rc.2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Opened a Markdown preview from Projects, checked initial focus on Close and pressed Esc to dismiss it.        |
| 0.6.0             | 0.3.0-rc.1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Verified the library, previews, annotations, version comparison, access checks and integration with Projects. |
| 0.0.0             | 0.2.2-rc.3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | preview/version mechanics                                                                                     |

| 0.6.0 | 0.2.2-rc.5 | Panel empty states (search-no-match vs no-artifacts, trash guidance) and **copy decryption fragment** for link-key shares; 0.5.1 unified byte/token formats across plugins (ADR 0032). Verified: **158 unit tests**, `smoke:artifacts` **18 PASS / 0 FAIL**, `gate:all` 8/8 (841s), and the published 0.6.0 in the desktop profile passes the read-only regression **4 PASS / 0 FAIL**. |
| 0.5.0 | 0.2.2-rc.5 | Panel polish: **trash batch actions** (select-all / restore selected / delete selected with the two-step dry-run confirm) and a **password strength hint** for encrypted shares; the library view moved into the `client.library.js` chunk (ADR 0030). Published-package check: installed from npm into a fresh profile → **0 activation failures**; live desktop probe shows `__dshClientChunks.artifactsLibrary = true` and the library renders from the chunk. Verified: 157 unit tests, `smoke:artifacts` **18 PASS**, `gate artifacts` 4/4. |
| 0.4.1 | 0.2.2-rc.5 | Patch: a restored tab that points at a **deleted** artifact now falls back to the library view (and forgets the stale id) instead of showing a `not found` error; explicit `params.id` tabs still surface the error. Verified: 156 unit tests, `smoke:artifacts` 16 PASS, `gate artifacts` 4/4. |
| 0.4.0 | 0.2.2-rc.5 | **Bilingual UI** (zh/en, 72 keys via host `locale`, falls back to Chinese when the locale service is absent). Published-package check: installed from npm into a fresh profile → **0 activation failures**; dictionaries + `locale.register` present, contract still `artifacts/3`. Verified: **155 unit tests**; `pnpm smoke:artifacts` **16 PASS**; `pnpm gate artifacts` green. |
| 0.3.0 | 0.2.2-rc.5 | v0.3: **version diff** (`artifacts/diff`), **annotations** (`artifacts/annotate` / `notes`), **encrypted sharing** (`artifacts/share`, self-contained AES-256-GCM HTML), plus a trash panel entry; contract **`artifacts/3`** (`list` default limit 200, `hasMore`). Published-package check: installed from npm into a fresh profile → **0 activation failures**; `/artifacts/<id>` 200, cover ETag + 304, anonymous 401. Verified: **151 unit tests**; `pnpm gate artifacts` green — web **16 PASS**, desktop **4 PASS**. |
| 0.2.4 | 0.2.2-rc.5 | localized metadata/icons; library empty state now explains what an artifact is and how to publish one. Verified: **101 unit tests**; `pnpm gate:all` green — web **12 PASS**, desktop **4 PASS**. |
| 0.2.5 | 0.2.2-rc.5 | Released-package verification: installed from npm into a fresh profile, **0 activation failures**; `/artifacts/<id>` 200, `/cover.svg` 200, anonymous 401. |
| 0.2.0 | 0.2.2-rc.5 | `pnpm smoke:artifacts` 10/10 (web, temporary `DSH_HOME`); `pnpm gate artifacts` green — desktop read-only regression **4 PASS** |
| 0.2.1 | 0.2.2-rc.5 | a11y-only patch: `pnpm smoke:artifacts` **11/11** (web, includes search/label + filter `aria-pressed` assertions); `pnpm gate artifacts` green — desktop read-only regression **4 PASS** |

## Uninstall

- Uninstalling the plugin removes code only. Artifacts live under `<DSH_HOME>/artifacts/` and the removal trash under `<DSH_HOME>/artifacts-trash/` (both may carry `0700`/`0600` permissions from the private-storage migration); both are left in place.
- Delete them manually if you no longer need the artifacts; nothing else references them. Exported/downloaded share files are outside these directories and are yours to keep or delete.

## License

MIT
