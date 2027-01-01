# @kangyishuai/dsh-session-rewind

> In-place conversation rewind for DeepSeek Harness: send the conversation back to before any user message, withdraw everything after it from the model context and the transcript, optionally restore the workspace files those turns changed, and put the message back into the composer.

[![npm](https://img.shields.io/npm/v/@kangyishuai/dsh-session-rewind?color=cb3837&logo=npm)](https://www.npmjs.com/package/@kangyishuai/dsh-session-rewind) [![DSH](https://img.shields.io/badge/verified%20on%20DSH-0.4.0--rc.2-4b6bfb)](#compatibility) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

[中文](./README.zh-CN.md)

Unofficial plugin for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). Not affiliated with DeepSeek.

> **Status: early.** End to end verified against the current target DSH version — the [Compatibility](#compatibility) table records exactly what was run (unit tests, throwaway-home GUI suite, real-desktop read-only and `--recall` suites) and when. `pnpm gate:session-rewind` runs the whole release gate in one command. Young software — keep backups of anything you cannot lose.

## What it does

Long conversations drift. A few turns later you wish you had answered a prompt differently, but starting a new session loses everything before it, and continuing keeps the unwanted turns in the context window forever. This plugin rewinds **in place**:

- **Two entries.** Press `Esc` `Esc` to open the rewind dialog, or click the ↶ button in any user message's action row (next to Copy).
- **Running turns are not a dead end.** Confirming a rewind while a turn is running cancels that turn (keeping the queue), waits for it to go idle, then re-plans against the settled history.
- **State-change warnings.** If the withdrawn range changed session state that lives outside the transcript — plan mode, goal, todo list, model selection, permission/sandbox presets, agent preset, scheduled tasks, working directory — the dialog lists it and says that rewinding does not roll that state back.
- **Two scopes, chosen per rewind.** The confirmation dialog offers **Rewind conversation only** (default) and **Rewind conversation and files**. The dialog first shows a dry-run preview: how many messages and roughly how many tokens will be withdrawn, which files will be restored or moved to the trash (including how many deleted files will be recreated), conflicts, and skipped files grouped by reason. The dialog also spells out what is recoverable and focuses the primary button by default (the cancel button when the action cannot run); Tab stays inside it and focus returns to the trigger on close.
- **Conversation.** The target message and everything after it are withdrawn from the model-visible context and from the transcript. The session id, title and earlier history are untouched. Nothing is deleted from the log — one marker event is appended.
- **Files (optional).** Files changed by `write` / `edit` / `apply_patch` in the withdrawn turns are restored to their pre-change content, including files the agent deleted (they are recreated, parent directories included). Files created after the target are moved to the plugin's trash instead of deleted. A rescue point of the current files is created before anything is written; failures roll back from it. Rewinds can be repeated: each one is judged against the intended target state, so rewinding again to an earlier message is not blocked by the state an earlier rewind created.
- **Composer.** The target message's text (and images) is put back into the composer, ready to edit and send again. An existing draft is never overwritten. Tick **Send this message again right after rewinding** in the confirmation dialog to retry the turn in one click (conversation-only rewinds).
- **Prompt recall without rewinding.** In the composer, bare `↑` on an empty draft (or with the caret on the first line) recalls the last prompt you sent in this session — `↑` again walks further back, `↓` walks forward and restores the draft you had before browsing. It only replaces the draft text: nothing is withdrawn from the context, sent or rewritten. Toggle it in **Settings**.
- **Every view stays in sync.** Rewind in one tab or window and other open views of the same session hide the withdrawn rows immediately, without a reload (the notice travels through `localStorage`; the host's cuts remain the only source of truth).
- **Rewind panel.** A new header action opens a panel with three tabs: **Withdrawn** (every message each rewind removed, searchable, copy or put back in the composer), **History** (a timeline of each rewind and each rescue-point file restore, newest first: scope, message count, tokens, file results), and **Rescue points** (restore files from an earlier rescue).
- **Settings → Session rewind.** Default scope and the composer recall toggle on the first screen; page size, confirm-on-list and diagnostics live under **More settings** (collapsed by default). Diagnostics are localized (the host only returns keys/values) and report whether the read-only tool registered, plus data root and usage. They show the real plugin version read from the installed package alongside the data-format (schema) version, and check that private storage initialized successfully.

## Read-only agent tool

In DSH 0.3.0-rc.5, choose **Standard mode** to let the model check which messages you can rewind to and what would change. Chat mode excludes the read-only `session_rewind_candidates` tool.

| Call                                       | Result                                                                                                                                         |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `session_rewind_candidates {}`             | Newest-first list of messages this conversation can be rewound to (`query` filters, `limit` caps at 50).                                       |
| `session_rewind_candidates { target_seq }` | Impact preview for one message: how many messages would be withdrawn, whether an unfinished tool call would be truncated, and the target text. |

The tool never rewinds, never edits files and never appends to the session log — the rewind itself stays a user action (that is the point of the ADR 0006 design). Set `readOnlyTool: false` to unregister it; **Settings → Diagnostics** reports whether it registered.

## What it looks like

![The rewind confirmation dialog: target message, how many messages and tokens will be withdrawn, conversation-only vs conversation-and-files, and the resend option](https://raw.githubusercontent.com/kangyishuai/dsh-plugins/main/packages/session-rewind/assets/session-rewind-confirm.png)

![The rewind panel: withdrawn messages, history timeline, rescue points and settings](https://raw.githubusercontent.com/kangyishuai/dsh-plugins/main/packages/session-rewind/assets/session-rewind-panel.png)

Both screenshots come from a throwaway DSH home containing only a synthetic workspace and session (`pnpm shots:session-rewind` regenerates them), cropped to the dialog and the panel.

> Image links are absolute (`raw.githubusercontent.com`) on purpose: npm does not ship `assets/` in the tarball, so a relative path would render as a broken image on npmjs.com.

## Install

```bash
dsh plugin --profile desktop add @kangyishuai/dsh-session-rewind
```

To run the working tree instead of a published version, pack it first — `link:` installs do not work (the host's `@deepseek-ai/*` resolution only covers packages whose real path is inside the profile):

```bash
cd packages/session-rewind
pnpm pack --pack-destination /tmp
dsh plugin --profile desktop add /tmp/kangyishuai-dsh-session-rewind-*.tgz
```

After editing the code, run `pnpm pack` again, install the new package and restart DSH Desktop. Check that the UI reflects your changes.

## Usage

**Keyboard — `Esc` `Esc`.** In an idle conversation, press Escape twice quickly. The rewind dialog lists user messages, newest first; search, page to older messages with ↑/↓, Enter or click to choose. Then the preview opens; pick a scope and confirm. While a turn is running, `Esc` `Esc` keeps its native meaning (stop the turn); press it again when idle.

**Message action — ↶.** Every user message has a ↶ button next to Copy. It opens the same preview/confirmation dialog. Nothing is rewound until you confirm.

**Commands.** Bare `/rewind` opens the plugin's own candidate dialog (the same one as `Esc` `Esc`: arrow keys move, Enter opens the confirmation, Esc closes, search filters). It lists only this session's rewindable messages — nothing is mixed in from composer history. `/rewind @<seq> [chat]` executes directly (conversation only). `/rewind @<seq> both` only prints the file impact first: it needs an explicit `confirm` token (`/rewind @<seq> both confirm`) before writing, and it refuses while the session is running — use the UI dialog in that case, since it stops the turn for you and shows the impact. `/rewind` is decorated by the client; the bare form never sends text to the model.

**Composer history — `↑` / `↓`.** Focus the composer and press `↑`: the newest prompt you sent in this session fills the draft; `↑` again walks further back, `↓` walks forward, and one more `↓` past the newest entry restores the draft you were typing. It works with an empty draft or when the caret sits on the first line — inside a multi-line draft on a later line the arrows keep moving the caret. Recall never rewinds, never sends and never writes to the session log. History covers the messages still in the model-visible surface (100 newest, older ones dropped) and excludes what an earlier rewind withdrew — those live in the panel's **Withdrawn** tab. If you disable plugin recall, DSH’s own arrow-key history may still bring back withdrawn prompts.

**After a rewind** the target text returns to the composer (images are re-attached best-effort) and the composer is focused. If the composer already held a draft, the draft is kept and a notice says so.

**What is refused**

| Situation                                                                                              | What happens                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The session has a running turn                                                                         | It is cancelled first (queued steering messages are dropped), then the rewind runs. Set `cancelRunning: false` to refuse instead (`session-rewind/busy`).                                                                                      |
| The session is a subagent child                                                                        | No ↶ button and no `Esc` `Esc` dialog: the Harness refuses generic session RPCs there.                                                                                                                                                         |
| The target message was shadowed by compaction                                                          | Refused; the rewind boundary must still be in the model context.                                                                                                                                                                               |
| A file was changed or deleted outside the agent since the last recorded state                          | File mode is refused with a conflict list; no file is touched. Only files the agent itself deleted (or that an earlier rewind moved to the trash) are recreated. Content that matches a state this session recorded is not an external change. |
| A file is larger than 8 MiB, a symlink, a path outside the workspace, or under `.git` / `node_modules` | That file is recorded as skipped with its reason; the preview groups skipped files by reason and the success toast reports the count. Other files still proceed.                                                                               |
| A rewind is already running on this session                                                            | Refused; one at a time.                                                                                                                                                                                                                        |

## File restore scope & safety

- **File rewind tracks `write`, `edit` and `apply_patch` inside the session’s working directory.** Changes made through Computer Use (CUA), `bash`, scripts, external programs and subagents fall outside the default scope. Check the file list in the preview before rewinding.
- **Before every write.** The engine records the content before the tool runs, deduplicated by SHA-256 under `<DSH_HOME>/session-rewind/blobs/`. Before restoring, it compares the current state with the intended target state: files already at their pre-change content are left alone, files the agent deleted (or that an earlier rewind moved to the trash) are recreated, and anything else aborts the whole file operation with a conflict list — including a file the agent changed but something else deleted afterwards (`missing`).
- **Rescue before mutation.** All current affected files are copied to a rescue point first. If that fails, nothing is written. A failed restore rolls back applied files from the rescue point; failed rollbacks are reported. The five latest rescue points per session can be restored from the Rewind panel (a new rescue is created first).
- **Destructive operations go to trash.** Files created after the rewind target are moved to `<DSH_HOME>/session-rewind/trash/<session>/<auditId>/`, never `rm`'d. The Rewind panel's **Rescue points** tab lists the trash as well: a trash operation can be restored (a fail-closed safety rescue of the current files is created first — if it cannot be created, nothing is written) or permanently removed after an impact preview (file count/bytes, ADR 0002), with a `trash-clear` audit record. Note that this safety rescue only captures files that **exist at that moment**; recreating a file that was absent during the restore is not undone by restoring the safety rescue (that would require a reverse-trash step). (Restoring a file that an earlier rewind moved to the trash relies on that trash record still existing; trash entries are pruned by the retention policy below, after which such a file is reported as a `missing` conflict instead.) Files larger than 8 MiB, symlinks, paths outside the workspace and excluded trees are left alone, recorded as skipped with a reason, and counted in the preview and toast (the preview shows a skipped-only summary even when there is no restorable file).
- **Private storage permissions.** On POSIX the plugin directory and every subdirectory are `0700`, and new plugin-owned metadata, indexes, blobs, audit lines and trash/rescue manifests are `0600`. Restored workspace files still use the mode captured when they were changed (for example `0644`, `0640` or `0600`); trash/rescue copies of user files also keep their source mode.
- **Empty parent directories are reclaimed (disclosed side effect).** After a newly created file is moved to the trash, the plugin removes parent directories that became empty (bottom-up, `rmdir` only, never recursively, never the workspace root; it stops at the first non-empty directory). A pre-existing empty directory that received the created file is therefore also removed. `files.removedDirs` is recorded in the audit row; only directories, never data, are affected.
- **Write targets are canonicalized.** Restore, rescue-point restore, trash restore and rollback re-run the same path check as capture before each write: the parent directory is resolved with `realpath` and must stay inside the session working directory, and the target itself must not be a symlink. This closes the long windows (plan/preview → apply, panel restore days later). A directory swapped concurrently between the check and the write itself is outside the plugin's protection — this is defense in depth, not a sandbox.
- **Rewinds survive a restart.** The marker is a durable surface replacement, so the model context stays truncated after the DSH host restarts. The panel re-seeds the host's rewind history whenever a session opens (with bounded retries while the host resumes it), so withdrawn rows stay hidden in the transcript too. Verified against real logs with the host's surface fold; the live desktop-restart check is listed in `docs/testing/session-rewind.md` §2.7.
- **No undo.** This plugin deliberately does not implement conversation undo/redo (it would require patching DSH internals). The withdrawn content stays in the session log and the Rewind panel; file-level recovery is available through rescue points and the trash, both in the panel's **Rescue points** tab.
- **Order.** Preview and conflict checks run before anything is written; then the rescue point; then the conversation marker; then file writes. Once the marker is appended the conversation rewind stands even if file writes fail (they are reported and audited).

## Data & retention

All plugin data lives under `<DSH_HOME>/session-rewind/` (`DSH_HOME` defaults to `~/.dsh`):

| Path                            | Contents                                             |
| ------------------------------- | ---------------------------------------------------- |
| `blobs/`                        | content-addressed file contents (SHA-256)            |
| `sessions/<id>/entries.jsonl`   | per-session file change records (newest shown first) |
| `trash/<session>/<auditId>/`    | files created after a rewind target                  |
| `rescues/<session>/<rescueId>/` | rescue points (current files before a restore)       |
| `audit.jsonl`                   | one line per rewind (append-only)                    |

On POSIX, `<DSH_HOME>/session-rewind/` and all of its subdirectories are created or tightened to mode `0700` on plugin activation — before any rewind or write — so existing directories are also tightened after a restart; a symlinked plugin directory, fixed subdirectory, or private parent directory is refused (fail-closed) instead of followed. If startup initialization fails (for example a symlinked path or an unreadable directory), the failure is logged as a warning and that startup pass skips both orphan cleanup and blob GC; the plugin still loads. Diagnostics retry initialization after a failed startup and report the failure; once initialization has succeeded they reuse the already-initialized store. When initialization or the usage read fails, the diagnostics view shows usage as unavailable instead of a misleading zero-byte/zero-entry total. Plugin-owned files — root and session `meta.json`, `entries.jsonl`, `audit.jsonl`, blobs, and trash/rescue manifests — are written with mode `0600`. Files inside `trash/` and `rescues/` that are copies of workspace files keep the source file's mode, and restored workspace files use the captured mode; the `0700` directories protect older plugin files whose mode predates this hardening.

After private storage initializes, startup also removes data for sessions that no longer exist (they were deleted; the audit log is kept) and collects blobs that no entry or manifest references any more (`gc-blobs` audit record; set `gcOnStartup: false` to skip). Cleanup only runs when the live sessions can be enumerated safely: the dry-run plan is written to the audit log first, and the plugin skips cleanup with a logged warning when enumeration finds no live session at all, when the session store does not look like `sessions/<workspace>/<session-id>/` (unknown layout — including a partial/mixed layout where a workspace has no recognizable session directory, or mixes in one that does not look like a session directory), or when any workspace is unreadable. It never treats "unknown" as "every record is an orphan", and plugin records it does not recognize are kept and logged (and counted in diagnostics). Blob GC fails closed as well: if any session's file entries cannot be read, that pass deletes no blobs at all and logs a warning listing the affected session ids; the blobs stay until those entries are fixed. Retention: the 20 latest message anchors per session, the 5 latest rescue points, the 20 latest trash operations (30 days), and a 1 GiB soft cap across blobs/trash/rescues. When the cap is exceeded, old trash → old rescues → unreferenced blobs → oldest anchors are cleaned in that order; if still over the cap, new captures stop and diagnostics report it (no referenced data is deleted). Uninstalling keeps the data. The data root can be overridden with the plugin's `dataRoot` config. Restore-side reads are capped by the same 8 MiB single-file limit as capture: a tracked file grown past it is reported as `too-large` instead of being read into memory.

## Side effects & risks

- **Appends one marker event per rewind** to the current session log; nothing is deleted or rewritten.
- **Writes and deletes workspace files only in file mode**, after confirmation, with the safety described above.
- **The marker is visible to the model** as a short `(empty message)` user message where the withdrawn turns used to be. It is not shown in the transcript.
- **No network, no telemetry.** Everything is local; file snapshots may contain sensitive content, so treat `<DSH_HOME>/session-rewind/` like your workspace.
- **Private storage is owner-only; workspace files keep their modes.** On POSIX `<DSH_HOME>/session-rewind/` and every subdirectory are kept at `0700` and tightened when the plugin activates (after a restart too, without waiting for a rewind), and new plugin-owned metadata, indexes, blobs, audit lines and trash/rescue manifests are written at `0600`. Restored workspace files use the mode captured when they were changed; trash/rescue copies keep the source file's mode. Older plugin files may retain an old mode but are protected by the `0700` directories.
- **Private client seams.** Hiding rows and injecting the ↶ button rely on DSH's internal view/slot registries. They are shape-checked at install and degrade to “context rewound, transcript not hidden” or “button missing” rather than breaking a session.
- **Recall is a draft edit.** It fills the composer through the host facade, so `Ctrl+Z` steps back through recalls like any other draft change; it never appends to the session or the model context.
- **POSIX/macOS paths only** in this version; Windows separators and permission bits are not verified.
- **macOS overlays don't drag the window.** The drawer, its mask and the confirm dialog declare `data-window-drag-exclude`, so dragging over them while they cover the title bar behaves normally (verified with a real mouse drag on DSH 0.2.2-rc.2; earlier builds could drag the whole window).

## Compatibility

| DSH version       | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source 2026-12-31 | DSH 0.4.0-rc.2 · **0.8.8** · Startup/diagnostics fix: private storage initializes on plugin activation (existing directories are tightened to `0700` after a restart without any rewind), initialization failures are logged and skip startup cleanup/GC (fail-closed), diagnostics retry and report initialization failures (showing usage as unavailable instead of zeros), and the health view shows the real plugin version from `package.json` alongside the data-format (schema) version. Service/startup/wiring/health/client/views tests added; `pnpm verify` is green; Web smoke 65 PASS / 0 SKIP / 0 FAIL. |
| 0.4.0-rc.2        | **0.8.7** · Private-storage hardening: the plugin directory tree is `0700` (symlinked storage paths are refused), new metadata/index/blob/audit/manifest files are `0600`; restored workspace files and trash/rescue copies keep their captured source mode. POSIX permission regression tests plus the existing `0644`/`0600` restore tests pass; Web smoke 65 PASS / 0 SKIP / 0 FAIL; `pnpm verify` is green.                                                                                                                                                                                                      |
| 0.4.0-rc.2        | **0.8.6** · No runtime change; the host now creates POSIX text files as 0644 under umask 022, and rewind captures and restores that mode (three permission regression tests added: existing 0644 restore, new 0644 trash round-trip, legacy 0600 restore). Web smoke 65 PASS; isolated desktop read-only 35 PASS / 0 SKIP.                                                                                                                                                                                                                                                                                           |
| 0.4.0-rc.1        | **0.8.6** · No runtime change; the commandUi probe now checks the new host package. Web smoke 65 PASS; isolated desktop read-only 35 PASS / 0 SKIP.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 0.3.0-rc.5        | **0.8.6** · No plugin code change needed. Web smoke 65 PASS using two synthetic 3-turn sessions seeded into the temp home (no live session copy); desktop read-only 35 PASS; desktop --deep file rollback 62 PASS.                                                                                                                                                                                                                                                                                                                                                                                                   |
| 0.3.0-rc.3        | **0.8.6** · Verified pre-upgrade rewind candidates, prompt recall, recovery of overwritten and deleted files, and protection of external edits.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 0.3.0-rc.2        | **0.8.6** · Verified prompt recall and recovery of overwritten and deleted files. Rewind preserved external edits when it detected a conflict.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 0.3.0-rc.1        | Uses the session root exports and skips withdrawn prompts on recall. Verified tool delivery, overwrite recovery, deleted file recovery and conflict protection.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 0.2.2-rc.5        | **0.7.0** (2026-11-19): no code change needed for this DSH build. Verified: 208 unit tests + `pnpm probe:runtime` 72/72 + web `pnpm smoke:session-rewind` **52/52** (throwaway DSH home) + desktop read-only regression **25/25** (real Electron, this build). The host's client bundles and session format are byte-identical to rc.3 ([runtime rc.5](../../docs/runtime/0.2.2-rc.5.md)).                                                                                                                                                                                                                           |

| 0.2.2-rc.5 | **0.8.3** (2026-11-29): file-action audit rows, GC diagnostics with session ids, rescue partial toast, overlay-focus tests from the real render tree; settings-save status. Verified: **300 unit tests**; `pnpm gate:all` green — web **63 PASS**, desktop **35 PASS**; first live `gate:all --deep` **59 PASS / 3 SKIP / 0 FAIL**. |
| 0.2.2-rc.3 | **0.7.0** (2026-11-14): no code change needed for this DSH build. Verified: 208 unit tests + `pnpm probe:runtime` 72/72 + web `pnpm smoke:session-rewind` **52/52** (throwaway DSH home) + desktop read-only regression **25/25** (real Electron, this build). |
| 0.2.2-rc.2 | **0.7.0** (2026-11-14): settings moved to their own "Settings → Session rewind" section, drawer slimmed from 4 tabs to 3. Verified: 208 unit tests + `pnpm probe:runtime` 72/72 + web `smoke:session-rewind` **52/52** (throwaway DSH home) + desktop read-only regression **25/25** (real Electron, this build). |
| 0.2.2-rc.1 | Verified 2026-11-09: 205 unit tests + web `smoke:session-rewind` 49/49 (temp DSH home) + desktop `smoke:session-rewind-desktop` 23/23 read-only, 30/30 with `--recall`, and 39/39 with `--deep` (file mode end to end, real Electron renderer over CDP); the full `--recall --deep` combination is 46/46. |

The plugin declares no `engines.dsh` and no `@deepseek-ai/*` peer range: DSH is pre-release and semver ranges over prereleases are unreliable (see [ADR 0005](../../docs/adr/0005-dsh-version-compatibility.md)). Treat the table as the compatibility statement. After a DSH upgrade run `pnpm probe:runtime`, `pnpm smoke:session-rewind`, and check the plugin's diagnostics tab; if a private seam changed, the plugin degrades instead of breaking the session.

## Development

```bash
pnpm test                     # unit tests (host engine, host RPC, client helpers)
pnpm verify                   # repo-wide gates
pnpm smoke:session-rewind           # temp DSH home + real GUI end-to-end (needs dsh & ego-browser)
pnpm smoke:session-rewind-desktop   # desktop (Electron) read-only check (35); --recall adds 7 composer-recall checks; --deep --workspace <dir> adds 27 file-mode checks (62 total; 69 with --recall)
```

Design notes: [ADR 0006](../../docs/adr/0006-session-rewind-architecture.md) and [ADR 0007](../../docs/adr/0007-session-rewind-file-restore.md) (Chinese; the repository docs are written in Chinese).

## License

MIT
