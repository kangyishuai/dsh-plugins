# @kangyishuai/dsh-session-delete

> Real session deletion for DeepSeek Harness: trash by default, a plan before you delete, an audit log, and a receipt for whatever is left behind.

[![npm](https://img.shields.io/npm/v/@kangyishuai/dsh-session-delete?color=cb3837&logo=npm)](https://www.npmjs.com/package/@kangyishuai/dsh-session-delete) [![DSH](https://img.shields.io/badge/verified%20on%20DSH-0.4.0--rc.2-4b6bfb)](#compatibility--degradation) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

[中文](./README.zh-CN.md)

Unofficial plugin for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). Not affiliated with DeepSeek.

> **Status: early.** Checked the host APIs, deletion and recovery in an isolated profile, and the desktop UI on the target DSH version. See [Compatibility](#compatibility--degradation) for the checks by version. Run `pnpm gate session-delete` for the release checks. Keep backups of anything you cannot lose.

![Delete confirmation: one line of impact, an opt-in cascade checkbox, and a Details disclosure](https://raw.githubusercontent.com/kangyishuai/dsh-plugins/main/packages/session-delete/docs/images/overview.png)

## What it does

DSH's built-in _archive_ only hides a session: the id goes into the workspace's archived set and the log files stay on disk forever. This plugin does the real deletion, with the guard rails that go with it.

- **Real deletion.** The session directory is moved out of `~/.dsh/sessions/`, and the bookkeeping that still points at it (archived set, pinned set, workspace membership, projection cache) is cleaned up — so the session doesn't come back and doesn't leave a ghost entry behind.
- **Trash by default.** The first click erases nothing: the session goes to `~/.dsh/session-trash/` and can be restored. Permanent deletion is a separate, explicit action.
- **Plan before you delete (dry-run).** The confirmation dialog is generated from a plan: on-disk size, whether the session is live, how many sub-sessions it has, and which references will be cleaned. Right before execution the plan is recomputed and compared with what you confirmed; a mismatch aborts the operation instead of deleting something you didn't see.
- **Audit log.** Every delete / restore / purge appends one JSON line to `~/.dsh/session-trash/audit.log`, readable from **Settings → Session trash**.
- **Receipt after delete.** After the move, the plugin checks the places a session can be referenced and reports anything left behind (deletion is one session at a time; the trash list supports batch restore / batch permanent delete).
- **Keyboard + workspace batch.** `⌘⌥⌫` (rebindable in Settings → General → Shortcuts) opens the same confirmation for the current session, and the workspace `…` menu gains **Delete all sessions in this workspace…**, which previews the whole group and deletes it session by session.
- **Quiet UI.** One dialog line tells you what will happen (size · sub-sessions · live), the technical detail hides under **Details**, the trash panel is a single page, and maintenance (health check, audit log, receipts) moved to its own settings section. Child-session handling remembers your last choice, stored host-side in `~/.dsh/session-trash/preferences.json`.

## Screenshots

| Delete confirmation                                                                                                                           | Workspace batch                                                                                                                            | Trash                                                                                                                        | Settings → Session trash                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| ![Delete confirmation](https://raw.githubusercontent.com/kangyishuai/dsh-plugins/main/packages/session-delete/docs/images/confirm-dialog.png) | ![Workspace batch](https://raw.githubusercontent.com/kangyishuai/dsh-plugins/main/packages/session-delete/docs/images/workspace-batch.png) | ![Trash](https://raw.githubusercontent.com/kangyishuai/dsh-plugins/main/packages/session-delete/docs/images/trash-panel.png) | ![Settings section](https://raw.githubusercontent.com/kangyishuai/dsh-plugins/main/packages/session-delete/docs/images/settings-section.png) |

<sub>Screenshots are captured from a live DSH desktop session with the demo data substituted in the DOM (workspace names, session titles, UUIDs and the local user path), so no real content is published. The UI language follows DSH (Chinese here).</sub>

## Install

```bash
dsh plugin --profile desktop add @kangyishuai/dsh-session-delete
```

To run the working tree instead of a published version, pack it first — `link:` installs do not work (the host's `@deepseek-ai/*` resolution only covers packages whose real path is inside the profile):

```bash
cd packages/session-delete
pnpm pack --pack-destination /tmp
dsh plugin --profile desktop add /tmp/kangyishuai-dsh-session-delete-*.tgz
```

Re-run `pnpm pack` + `add` after changing the code.

Restart the DSH desktop app afterwards. A fresh install adds a host half, so reloading the page is not enough.

## Usage

**Batch (in trash)**: the trash list has a sticky toolbar with select-all, batch restore and batch permanent delete. Batches run 20 entries at a time with a live `n/total` progress line and a Stop button, so a selection far larger than the host's single-request bound still completes; failures are summarised and stay selected for a retry.

**To delete a session through the model**, choose Standard mode in DSH 0.3.0-rc.5. Chat mode excludes `session_delete`. First, `action=plan` returns the impact summary and a single-use token valid for two minutes. Then `action=delete` requires that token. Changes to the target session invalidate the token. The tool refuses to delete the calling session. The UI works independently of this tool.

**Keyboard**: the delete confirmation opens with focus on **Move to trash**, so Enter deletes and Esc cancels; when deletion is blocked, focus falls back to **Cancel**. Tab moves between the checkbox, the Details disclosure and the buttons. `⌘/Ctrl + Alt + T` opens the trash. The remembered cascade checkbox means the trigger is one key press away from a batch delete — the dialog always spells out how many child sessions come along.

**Settings → Session trash**: deletion preferences (remember cascade, reset to default), a trash overview (entries, size, path), and maintenance — health check with a bookkeeping-only clean-up, operation receipts, and the audit log.

**Refresh**: the trash panel has no refresh button. It loads on open and re-syncs every 5 seconds, when the window becomes visible again, and after every restore or permanent delete.

**The view follows the session.** Deleting the session you are currently reading switches you to the next available session (or to a new-session page in the same workspace) and leaves a toast that says it went to the trash and can be restored from there — instead of leaving you on a deleted session with a disabled composer. Restoring a session (single entry or the undo toast) closes the panel, re-binds the main view to that session and opens it, even if you were reading a different one; a batch restore only refreshes the list and does not jump between sessions. If a DSH build does not expose the client navigation service, the plugin degrades to a list/projection refresh — you may still need to switch sessions by hand.

Everything starts from a session row in the sidebar:

1. Open the session's "…" menu and choose **删除会话…** (Delete session…).
2. The confirmation dialog shows:
   - how much disk space the session occupies;
   - whether the session is live (running turn, subagents, background jobs) — a live session is stopped first, not refused;
   - how many sub-sessions it has, with a checkbox to delete them together (off by default; each child goes to trash separately);
   - the references that will be cleaned: archived set, pinned set, workspace membership, projection cache.
3. Confirm. The session moves to the trash and disappears from the sidebar.
4. **回收站…** (Trash…) in the same menu opens the trash panel, where you can:
   - see each trashed entry (title, size, deletion time);
   - **restore** it to the sidebar;
   - **purge** it permanently;
   - read the audit log.

**Health check**: Settings → Session trash → Maintenance. It is **user-triggered** — opening the settings section no longer scans your library — and the last result is cached for the rest of the page session. The check reconciles the session store against the workspace bookkeeping and reports dangling references (archived/pinned ghosts, workspace membership, orphan session dirs, broken trash entries, unfinished operations that startup reconciliation could not settle, and unreadable or leftover operation-journal records). Cleaning removes **bookkeeping only** — session files are never touched.

## Side effects & risks

Files and directories it touches:

| Path                                     | Access                          | What happens                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `~/.dsh/sessions/<workspace>/<session>/` | read + move                     | Located through the host's persistence seam (`stat` / `locate`); the log filename is never hardcoded. On delete the whole session directory is moved into the trash, on restore it is moved back. Same-volume moves are a rename; across volumes it falls back to copy + verify + delete.                                      |
| `~/.dsh/storages/workspace.json`         | through host API only           | Archived / pinned sets and workspace membership change via `workspaceRegistry` methods (archive, unarchive, pin, unpin, detachSession). The file is never edited by hand.                                                                                                                                                      |
| `~/.dsh/storages/session_projcache/`     | through host API, file fallback | Projection-cache entries for the session are cleared so a deleted session can't resurface in search. Direct file access happens only in the "internal" capability tier.                                                                                                                                                        |
| `~/.dsh/session-trash/`                  | create + write                  | One entry per deleted session (with a `meta.json`), `audit.log` (JSONL, one line per operation) and `journal/` (two-phase-commit records; on the next start every unfinished record is compared against what is actually on disk and the operation is either completed or rolled back, with `recover` lines in the audit log). |

- **No network access, no telemetry.**
- **macOS window drag.** The self-drawn confirmation fallback declares `data-window-drag-exclude`, so the mask cannot drag the window when it covers the title bar.
- **Restorable by default.** Delete moves files; it does not erase them.
- **Purge is irreversible.** "Purge" (and emptying the trash) really deletes the bytes. There is no undo toast and no recovery.
- **Interrupted operations are reconciled on the next start.** Every destructive step writes a journal `intent` first; startup compares it with the disk and either finishes the bookkeeping or rolls the archive gate back. States that cannot be explained from disk are left untouched and reported for manual review — never guessed.
- **Partial results are reported, not rounded up.** If a session reached the trash but reference clean-up failed, the UI says so and the receipt is marked `partial`. A restore that brought the session back but could not restore every reference/workspace/pin is reported the same way, with per-reference results and post-restore checks in the receipt. Failed references are named one by one with the next action (for example "未挂回工作区：ws1；可在会话右键菜单「归属到项目…」里手动挂回"), the audit log records the same list, the receipt expands to show every reference and check in the settings section, and the failed references are retried once automatically on restore — with a **Retry the failed references** button for a second attempt.
- **Re-checking a restore replays the delete-time snapshot.** "Retry the failed references" re-attaches workspace membership, re-applies the pin and unarchives according to the snapshot stored in the receipt. It refuses to run when that snapshot is missing (receipt written by an older plugin version) or when the session directory is gone, instead of reporting a false "everything recovered".
- **Restore is not a full undo.** The log, workspace membership and the pin come back. Commands that need the host's workspace service are skipped, not faked, when a DSH build does not provide it — a skipped reference is reported as skipped, never as a failure. If sending a prompt right after a restore is rejected with `session/agent-busy`, the host still marks that session busy: restart DSH or continue in a new session (the plugin never kills host processes). The pin state is captured **before** the archive step — DSH clears a pin when it archives a session — stored in the trash entry and re-applied on restore. The archive flag does not come back: the plugin unarchives as the deletion gate and does not re-archive.
- **Archiving can remove a clean git worktree (DSH 0.2.2-rc.2 and later).** Moving a session to the trash archives it. Newer DSH releases record the worktrees a session created and may run `git worktree remove` on a clean one when its owning session is archived: branches and commits stay, ignored files do not. If a checkout must survive, `git worktree lock <path>` it or turn on the worktree row's `retainOnArchive` setting before deleting the session.
- **Uninstalling the plugin does not empty the trash.** `~/.dsh/session-trash/` is your recovery path and stays until you delete it yourself.
- **Data root.** Resolved as plugin config `dataRoot` → `DSH_HOME` → `~/.dsh`. If your DSH keeps its data somewhere else, point the plugin at it. If the root doesn't look like a DSH data directory, the plugin refuses instead of guessing.
- **Alpha software operating on your data.** It has passed GUI acceptance on the version in the table below, but it is still early software: back up anything you cannot lose.

## How this differs from the built-in archive

Archive is a bookmark, not a deletion: DSH adds the session id to the workspace's archived set and everything on disk stays where it was, still taking space and still indexed. This plugin moves the files out of the session tree, drops the references that pointed at them, keeps a recoverable copy in its own trash, and logs what it did. Archive keeps working exactly as before — this plugin adds a menu item, it doesn't replace anything.

## Compatibility & degradation

The package declares no `engines.dsh` range. Instead there are three layers of defense:

| Layer                    | When it runs         | What it does                                                              | What you see                                                   |
| ------------------------ | -------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------- |
| L1 version gate          | install / activation | `engines.dsh` version range. **Not declared**, so this layer is inactive. | nothing                                                        |
| L2 startup self-check    | plugin activation    | Probes every host capability it depends on.                               | a capability grade: `api` / `internal` / `minimal` / `unknown` |
| L3 per-operation refusal | every operation      | Each operation re-checks its own prerequisites; unknown always refuses.   | structured error code + reason, no half-deleted state          |

Capability grades:

- `api` / `internal` — full operation. `internal` means some steps rely on host contracts that are not in the public docs; they run and are reported.
- `minimal` — the host has no `workspaceRegistry` (for example the headless composition). Deletion works; the archive gate, pin/workspace bookkeeping and projection-cache steps are skipped and listed in the receipt.
- `unknown` — the persistence seam itself is missing: **read-only mode**. Plan, audit and trash listing keep working; delete/restore/purge are disabled.

The `0.6.6` and `0.6.7` rows use the 0.4 `session-stop` payload and are not drop-ins for 0.3.0-rc.5 (use the row below for that host).

Stop dispatch differs by host version. On DSH 0.4.0-rc.1 (detected by the workspace registry's `findByMainDirectory` capability), the plugin archives with `archiveSession(sessionId, { stopActivity: false })` and then awaits exactly one explicit `workspace/session-stop` (`{ sessionIds }`). The host's `archiveSession({ stopActivity: true })` calls `stopSessionActivity`, which logs and swallows listener failures; keeping the stop in the plugin makes a failing listener abort the delete and roll the archive back. If the session is still active, the host's archive without `stopActivity` rejects before writing; the plugin then stops it once explicitly (failure still aborts) and retries the archive. Other archive failures do not stop activity. On DSH 0.3.0-rc.5 (no `findByMainDirectory`), the explicit 0.4 payload is incompatible, so deletion still uses `archiveSession({ stopActivity: true })` once and lets the host dispatch its legacy `{ sessionId }` event; that path is trusted only when `stopSessionActivity` exists and `archivedSessionIds` is readable and does not already contain the session. Without an archive capability, with an unproven stop path or an unreadable archive set, or for an already-archived session whose host archive is a no-op, the plugin falls back to one explicit `{ sessionIds }` stop, which targets 0.4. The version rows above remain historical verification records.

| Plugin | Verified on DSH          | Notes                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------ | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.6.7  | 0.4.0-rc.2               | No plugin code change needed. Web smoke 34 PASS / 0 SKIP; isolated desktop read-only 19 PASS / 3 data-branch SKIP / 0 FAIL.                                                                                                                                                                                                                                                                                 |
| 0.6.7  | 0.4.0-rc.1               | On 0.4, archives with `archiveSession(..., { stopActivity: false })` then awaits one explicit `workspace/session-stop` `{ sessionIds }`; a stop failure aborts deletion and rolls back the archive. Active-session archive rejection stops once then retries; other archive failures stop nothing. Web smoke 34 PASS / 0 SKIP; isolated desktop read-only 19 PASS / 3 data-branch SKIP / 0 FAIL.            |
| 0.6.6  | 0.4.0-rc.1               | `workspace/session-stop` now sends `{ sessionIds }`. Web smoke 34 PASS / 0 SKIP; isolated desktop read-only 19 PASS / 3 data-branch SKIP / 0 FAIL.                                                                                                                                                                                                                                                          |
| 0.6.5  | 0.3.0-rc.5               | Sidebar footer follows the shared footer contract: 42px/12px label form, measured row capacity and 36×36 icon form when crowded. Web smoke 34 PASS / 0 SKIP on macOS; Linux Nightly 33 PASS / 2 SKIP (platform-specific default-shortcut checks) / 0 FAIL; desktop read-only 22 PASS.                                                                                                                       |
| 0.6.4  | 0.3.0-rc.5               | No plugin code change needed. Web smoke 34 PASS / 0 SKIP: it seeds a synthetic workspace, parent/child sessions and filler sessions as valid multi-frame zstd v4 logs in the temp home (no live session copy), then verifies the cascade checkbox. Desktop read-only 22 PASS.                                                                                                                               |
| 0.6.4  | 0.3.0-rc.3               | Verified the child-session checkbox, trash, restore and audit log. A simulated model completed the two-step delete.                                                                                                                                                                                                                                                                                         |
| 0.6.4  | 0.3.0-rc.2               | Verified trash and restore. With a simulated model, checked that the two-step deletion tool moved the session to the trash and wrote an audit record.                                                                                                                                                                                                                                                       |
| 0.6.4  | 0.3.0-rc.1               | Verified trash, restore and purge in an isolated profile. A local model fixture exercised the two-step tool and its audit trail.                                                                                                                                                                                                                                                                            |
| 0.5.0  | **0.2.2-rc.5** (desktop) | No code change needed for this DSH build. Verified: 86 unit tests + `pnpm probe:runtime` 72/72 + web `pnpm smoke:session-delete` **33/33** (throwaway DSH home) + desktop read-only regression **16 PASS + 2 SKIP** — with an empty recycle bin the two list-only assertions are data-dependent SKIPs (see [runtime rc.5 §6.1](../../docs/runtime/0.2.2-rc.5.md#61-session-delete-桌面回归空回收站会假红)). |

| 0.6.2 | **0.2.2-rc.5** (desktop) | localized metadata/icons, settings-save status, health check now reports corrupt journals/`.tmp` leftovers (label carries the count). Verified: **141 unit tests**; `pnpm gate:all` green — web **32 PASS / 1 SKIP**, desktop **20 PASS / 2 SKIP**. |
| 0.5.0 | **0.2.2-rc.3** (desktop) | No code change needed for this DSH build. Verified: 86 unit tests + `pnpm probe:runtime` 72/72 + web `pnpm smoke:session-delete` **33/33** (throwaway DSH home) + desktop read-only regression **18/18**. |
| 0.5.0 | **0.2.2-rc.2** (desktop) | UI rebuild: the confirmation dialog opens with focus on **Move to trash** (Enter deletes), the child-session choice is remembered, the trash panel became a single page with audit/health/receipts moved to Settings, and batch permanent deletion runs in chunks of 20. The session menu now uses the official `contextMenus` contribution with `⌘⌥⌫`, and the workspace menu gained **Delete all sessions in this workspace**. Release gate green on all four stages (verify / runtime probe 72 / web smoke 33 / desktop read-only 18), and the desktop pass was re-run against the **published 0.5.0 artifact**: 18/18. |
| 0.4.9 | **0.2.2-rc.2** (desktop) | Trash-count badge foreground now uses a paired token: the dark theme's `state-error` is a light red (`#f25a5a`), so hardcoded white sat at 3.29:1 while `label-primary-foreground` gives 5.75:1 (still 4.5:1 in the light theme). Adds `test/client.test.js`, which asserts every theme token really exists and that the badge fill and foreground stay paired. Desktop read-only regression 14/14, unit tests 53. |
| 0.4.8 | **0.2.2-rc.2** (desktop) | macOS window-drag fix: the self-drawn dialog fallback mask declares `data-window-drag-exclude`. Desktop read-only regression on the published build: 14/14; runtime probe 67/67. |
| 0.4.7 | **0.2.2-rc.2** (throwaway home) | `pnpm smoke:session-delete`: 24/24 on a throwaway DSH home, after fixing the smoke's row selection (it had counted the unsaved “new chat” row as a session — see [runtime 0.2.2-rc.2 §7](../../docs/runtime/0.2.2-rc.2.md)). Desktop read-only regression on the installed 0.4.6 (same code except one Biome template literal): 14/14. |
| 0.4.2 | **0.2.2-rc.1** (desktop) | `pnpm smoke:session-delete`: 24 assertions green; plugin active with no bundle error on the same host version. |
| 0.4.2 | 0.2.1-rc.5 (desktop) | `pnpm smoke:session-delete`: 24 assertions green; manual GUI pass on the same host version. |

After a DSH upgrade: restart, then open the plugin status (settings → plugins). If it reports read-only mode, the host API changed — upgrade the plugin or report the version pair; don't force it.

## Troubleshooting

| Symptom                                                    | Likely cause                                                                            | What to do                                                                                            |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| No 「删除会话…」 in the session menu                       | The client half didn't load: plugin inactive, or the menu slot was renamed              | Check the plugin status, make sure the plugin is enabled, restart the app after installing            |
| The menu item is there, clicking it reports read-only mode | The L2 probe can't find a host capability it needs (a DSH update changed an API)        | Upgrade the plugin; if it stays read-only, open an issue with the status output and your DSH version  |
| Delete succeeded but the row stays in the sidebar          | The client-side removal channel changed                                                 | Refresh the page; if the row survives, open an issue with your DSH version                            |
| A restored session lost its archive flag                   | DSH clears the pin when archiving; the plugin restores the pin but not the archive flag | Expected; file an issue if the log or workspace membership itself didn't come back                    |
| Purge left something behind                                | Residue that the post-delete receipt lists                                              | Read the receipt and the audit log, clean the listed path by hand, and open an issue with the receipt |
| The trash panel is empty after a delete                    | The plugin resolved a different data root than your DSH (`DSH_HOME` / config)           | Look at `~/.dsh/session-trash/` on disk and check the plugin's `dataRoot` config                      |

## License

MIT — see [LICENSE](./LICENSE). The repository's [NOTICE](https://github.com/kangyishuai/dsh-plugins/blob/main/NOTICE) credits the community projects whose _design_ informed this plugin; no code was copied from them.
