# @kangyishuai/dsh-btw

> **Read-only side questions that do not interrupt the main task.**

[中文](./README.zh-CN.md)

Unofficial plugin for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). Not affiliated with DeepSeek.

## What it does

`/btw <question>` asks a side question about the current work **without interrupting the main task and without adding to the conversation history**.

- **Available while the agent is working.** The command dispatches immediately instead of queueing behind the running turn (measured: 215 ms, no user message created).
- **Immediate acknowledgement.** A toast at the top of the frame confirms the question was dispatched and updates when the answer is ready (if the panel is already showing the answer, the notice simply goes away). In a **blank/first session** — where DSH renders no command card at all for a slash command ([runtime rc.5 §5.2](../../docs/runtime/0.2.2-rc.5.md#52-命令卡片只在非空白会话里渲染2026-11-20-实测)) — the side-question panel is opened automatically so the streaming answer has a visible place. It opens in the right-side tab when the host's right rail accepts it; if `openTab` throws or no panel is rendered after 700 ms, it falls back to an overlay drawer instead (so the receipt never ends in a toast with nowhere to look).
- **Read-only by default.** A side question can see tool definitions. A guard blocks calls unless you grant access through `allowedTools`. It always blocks `send_message`.
- **Cheap.** The fork reuses the parent conversation's prompt prefix, so the provider serves most of it from cache (measured: 57% on the first fork, 94% on a repeat). Cache writes are not billed.
- **Kept.** Answers are written to a per-session JSONL history so you can reopen the last one with a bare `/btw`.
- **Threads.** Follow up on a side question without losing the earlier exchange; the thread's history is replayed to the model each turn. The panel's follow-up input sends on **Enter** and inserts a newline on **Shift+Enter** (⌘/Ctrl+Enter also sends).
- **Streaming.** The drawer renders the answer as it is generated instead of waiting for the whole reply (the host buffers the child's text deltas; the panel reads them through `btw/live`).
- **Markdown.** Headings, lists, tables, quotes, fenced code and inline styles render properly. The promote draft keeps its Markdown source, so it renders correctly once you send it.
- **Readable numbers.** The cost badge adapts tokens to `K/M/B/T` and duration to `ms/s/m/h` (for example `new 12.3K · cached 988K · 32.5s`).
- **Promote to draft.** Turn the **whole thread** into a four-section Markdown draft (first question / latest conclusion / key details / still unresolved) and **insert it into the composer — never send it**. You decide whether to send. The draft does not repeat itself: the latest answer appears once as the conclusion, and the key-details section lists the follow-up questions (plus any earlier answers that differ from the conclusion).
- **Native right sidebar.** The「旁问」button opens a tab in the DSH right sidebar: the conversation becomes narrower but is **never covered**.the sidebar's own collapse button (⌥⌘B) collapses the column and clicking the「旁问」button expands it again. Hosts without the sidebar service fall back to a right-edge overlay drawer.
- **Chat order.** Threads list oldest first with every turn expanded, the newest answer at the bottom, and the view follows the latest content.
- **Honest scope badge.** The drawer states how many side questions exist and reminds you that **the model can see the whole conversation**; a scope choice only narrows the instruction, it does not cut context.

## How it works

A third-party DSH plugin cannot reach a provider adapter through `ctx.llm` (every access path resolves to an instance without adapters). The supported path is a **forked subagent**:

1. `ctx.subagents.startActivation({ provider: 'fork', parent: agent, … })` — the parent `Agent` comes from the command invocation.
2. A `tools.guard(...)` is armed **on the child's own context** (`ctx.agents.get(childId).ctx.tools`) so the side question stays read-only. The host registers a guard in the calling scope and checks `[global, ...agent scope chain]`, so a guard armed through the child only constrains that side question (agent scopes have no parent link, so the chain is just that agent's own layer — nothing else inherits it). The plugin never arms one through its own unscoped context: that would land in the host's **global** layer and deny tool calls for **every** agent in the process while the side question runs. If the child context cannot be resolved, no guard is armed at all — the internal run result records `guardScope: "none"` (no RPC field or UI shows it) — and the prompt still forbids tool use.
3. The child's answer is read from the activation result, the child session is archived so it does not clutter the session list, and the Q&A is appended to history.

Follow-ups re-fork each turn and replay the thread's own Q&A into the prompt — a fork is single-turn, so keeping one child alive would degenerate into a full side session with its own lifecycle.

Live text never leaves the host process as raw history: an `llm/stream` observer keyed by the child session keeps at most 12k characters in memory, the panel polls `btw/live`, and the buffer is dropped when the run ends. The panel deliberately does not subscribe to the child session from the client: a forked child is seeded with the parent's current transcript (which may include an unfinished turn and queued input), so retaining it would download that whole history into the browser just to read the tail. Markdown is parsed on the host into a JSON block tree and the client only maps it to React elements — no HTML injection, no bundler, and no import of host UI packages.

Promote only **returns text** from the host and inserts it with the composer's `setDraft`; `submit` is never called. If the composer already has content the action is refused instead of overwriting what you were typing.

Scope is deliberately **advisory**: a fork inherits the parent's current transcript (including events before the first completed turn and queued input), and a plugin cannot inherit a subset. The badge says so instead of pretending the context was trimmed.

## Install

```bash
dsh plugin --profile desktop add @kangyishuai/dsh-btw
```

Restart the DSH desktop app afterwards.

## Usage

```
/btw what was the name of that config file again?
/btw                      # reopen the last answer
/btw --thread <threadId>  # continue an existing thread
/btw --scope recent <q>   # hint the answer to focus (session | recent | selection)
```

The panel opens from the「旁问」button left of the composer as a tab in the **native DSH right sidebar**:
the conversation becomes narrower but the panel never covers it. Use the sidebar's own collapse button (⌥⌘B) to collapse the column (the tab is
kept), and the「旁问」button to expand it again; close the tab with its own × or the panel's「关闭」button.
Hosts that do not load the sidebar service fall back to a right-edge overlay drawer that collapses to a
thin edge rail.

Threads are listed oldest first with every turn expanded, and the newest answer is at the bottom —
the view scrolls to the latest content when you open the drawer or when new content arrives. Each
answer renders Markdown; a long answer is clamped with「Show all」. The composer at the bottom starts
a new side question, while「Follow up」inside a thread opens that thread's own input; both inputs send
on **Enter** and break the line on **Shift+Enter** (the hint under each input says so). The follow-up
button is labelled「Send」so it is not confused with the thread's「Follow up」/「Cancel follow-up」
toggle.

A toast at the top of the frame reports the state of every `/btw` run (dispatched → finished, or the
failure reason). In a blank/first session the side-question panel also opens automatically on dispatch,
because that is the only place the answer can appear there; in a materialized session the command card
shows the result and the panel is left closed unless you open it.

## Configuration

Plugin config (set when adding the plugin to a profile):

| Key            | Default                | Meaning                                                                                             |
| -------------- | ---------------------- | --------------------------------------------------------------------------------------------------- |
| `allowedTools` | `[]`                   | Tool names the side question may use. Empty means fully read-only. `send_message` is never allowed. |
| `language`     | `auto`                 | `en` / `zh`; `auto` follows the system locale.                                                      |
| `dataRoot`     | `$DSH_HOME` → `~/.dsh` | Where history and settings live (`<dataRoot>/btw/`).                                                |

Runtime settings (editable in **Settings → Side questions**, stored in `<dataRoot>/btw/settings.json`):

| Key              | Default | Meaning                                                                                                                                                                                             |
| ---------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowedTools`   | `[]`    | Overrides the plugin config above when non-empty.                                                                                                                                                   |
| `historyLimit`   | `50`    | Records kept per session (1–200). The plugin reads this value on every history read and write: lowering it hides older records immediately and physically trims the file on the next side question. |
| `echoAnswer`     | `true`  | Also show the full answer in the conversation; off = panel only.                                                                                                                                    |
| `boundedContext` | `false` | Above 400K tokens of session context, use a spawn child with the last 12 messages instead of forking the whole session. Opt-in; answers may miss older context.                                     |

The settings file is re-read on every use, so edits take effect without restarting the host.

Promotion inserts an **unsent draft** only; it never sends. The draft is fitted to the current composer width and capped at six lines: a short thread keeps the four-section Markdown source, a long thread becomes a question-plus-conclusion summary that ends with a pointer to the side-question panel (the full answer stays there). The latest answer is never written twice: it is the conclusion, and the key-details section only carries the follow-up questions plus earlier answers that differ from it.

Panel details: the bottom「New question」input hides while a thread follow-up is open (no two similar inputs); the follow-up button reads「Follow up」/「Cancel follow-up」. `Esc` closes the panel unless the settings dialog owns focus; the input is focused when the panel opens; long answers can be expanded and collapsed without losing the reading position. The panel footer has an「Answer only in this panel」toggle (same as `echoAnswer`, no need to open Settings).

## Side effects & risks

- **Spends one model call** per side question (a fork of the current conversation).
- **Polls an in-memory receipt while a conversation is open.** The client calls `btw/notice` about every 1.5 s to obtain the state of the latest `/btw` run (that is what drives the toast and the automatic panel open). The host keeps that receipt in memory only — it reads no files, writes nothing and never triggers a model call — and polling stops when the conversation view is left.
- **Creates a child session**, then archives it. If archiving is unavailable the child stays visible in the session list — the answer itself is unaffected.
- **Writes** `<dataRoot>/btw/<parentSessionId>.jsonl` (up to `historyLimit` records per session; default 50, configurable 1–200; atomically replaced). Two side questions in the same session cannot lose each other's record: appends are serialized per file inside the host process. It never copies the main conversation to disk.
- **Private storage is owner-only on POSIX.** On activation the plugin creates or tightens `<dataRoot>/btw/` to mode `0700`, and tightens existing known private files (settings and history) to `0600` without changing their content; only known plugin files are migrated, while unrelated files and hard-linked files are left untouched. New or replaced `settings.json` and `<parentSessionId>.jsonl` files are written as `0600`; older `0755` directories and `0644` files are migrated on activation, and any older file that is not rewritten is still protected by the `0700` directory. Symlinked private storage paths — the plugin directory, a subdirectory, or a settings/history file — are refused (fail-closed): the plugin neither follows the link nor chmods its target. If startup hardening fails (for example because a private path is a symlink), the plugin logs a warning and keeps running; writes to the unsafe path fail instead. The public `<dataRoot>` and other user directories are never tightened. There are no export files, and public behavior is unchanged.
- **The tool guard applies only to the side question.** On the DSH 0.3.0-rc.3 web host, it rejected a simulated model’s `cua_run_code` request before execution. If the host does not expose the child context, the plugin logs a warning and only the prompt asks the model to stay read-only.
- **Cost warning on very large sessions**: above a 250K-token parent context (the host's context pressure), the panel shows one warning line with the projected 0.75–1.2× range and the last actual side-question prompt size; `/btw` appends the same line to its result. It never blocks the question.
- **Optional bounded mode (`boundedContext`)**: above 400K tokens, a side question can run on a `spawn` child that only sees the last 12 user/assistant messages (700 chars each, 4000 total) plus the question. Cost is bounded by the digest plus the host's fixed subagent overhead (tens of thousands of tokens; ~119K on a heavily loaded profile, vs 762K for a full fork on the same session, measured before the schema-trimming optimization described next), but older context is dropped and answers are marked `bounded`. Off by default; fork cache reuse is lost in this mode. The parent transcript is read only when the mode triggers (previously every side question materialized it, even with the mode off). If the digest ends up with no messages, the run logs a warning and falls back to a full fork — and that fallback costs the usual fork amount. On DSH 0.4.0-rc.1, when no `allowedTools` are configured, the plugin also trims inherited tool schemas before the child's first request from the serial `agent/created` hook via `tools.restrict({ allow: [] })`. In an isolated probe with one global sentinel tool, the first request dropped from 46 tools / 47,754 bytes of schema to 1 tool / 4,654 bytes; the remaining tool is the child-scope `cua_run_code`, which `restrict()` cannot remove (the read-only guard still blocks it). Hosts without this path keep the previous behavior.

## Uninstall & leftovers

Removing the plugin removes **code only**; it never deletes data it wrote:

- `<dataRoot>/btw/<parentSessionId>.jsonl` — side-question history, one file per parent session;
- `<dataRoot>/btw/settings.json` — the settings saved from **Settings → Side questions**.

`<dataRoot>` defaults to `~/.dsh` (configurable with the `dataRoot` plugin config). To clean up completely after uninstalling, delete `<dataRoot>/btw/`. Side questions also leave **archived child sessions** in the host's own session store — that data belongs to DSH, not to this plugin, and is managed with the host's session list.

## Compatibility

| Plugin            | Verified on DSH                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Source 2026-12-31 | DSH 0.4.0-rc.2 · Unreleased private-storage hardening: `<dataRoot>/btw` and subdirectories are created or tightened to `0700` on activation; existing private files are tightened to `0600` without changing content, and new/replaced settings and side-question history files are `0600`. Symlinked private storage paths are refused (no chmod on the target, no follow). POSIX permission/symlink regression tests pass; `pnpm smoke:btw` 24 PASS / 0 SKIP / 0 FAIL; `pnpm verify` is green. |
| 0.6.8             | 0.4.0-rc.2 · No plugin code change needed. Default web smoke 24 PASS / 0 SKIP; isolated desktop read-only 21 PASS / 1 data-branch SKIP / 0 FAIL.                                                                                                                                                                                                                                                                                                                                                 |
| 0.6.8             | 0.4.0-rc.1 · Bounded spawn trims inherited tool schemas before the first request via the serial `agent/created` hook + `tools.restrict({ allow: [] })`; the child-scope `cua_run_code` remains and is still blocked by the read-only guard. Published `--npm` web smoke 24 PASS / 0 SKIP; `--npm --deep` 41 PASS / 0 SKIP; isolated desktop read-only 21 PASS / 1 data-branch SKIP / 0 FAIL.                                                                                                     |
| 0.6.7             | 0.4.0-rc.1 · No runtime change; fork scope note updated for 0.4.0 transcript inheritance. Default web smoke 24 PASS / 0 SKIP; isolated desktop read-only 21 PASS / 1 data-branch SKIP / 0 FAIL.                                                                                                                                                                                                                                                                                                  |
| 0.6.7             | 0.3.0-rc.5 · No plugin code change needed. Default web smoke 24 PASS / 0 SKIP (submission checks only run with --deep); web --deep (real model calls) 41 PASS / 0 SKIP. Desktop read-only with a side-question record 29 PASS; desktop --deep 35 PASS / 0 SKIP.                                                                                                                                                                                                                                  |
| 0.6.7             | 0.3.0-rc.3 · Used `/btw` in an existing Chat session. Verified follow-ups, history and draft promotion with simulated replies.                                                                                                                                                                                                                                                                                                                                                                   |
| 0.6.7             | 0.3.0-rc.2 · With simulated replies, verified side questions, follow-ups, saved history and promotion to the main draft.                                                                                                                                                                                                                                                                                                                                                                         |
| 0.6.7             | 0.3.0-rc.1 · Verified web and desktop panels. Local model fixtures also exercised side questions, follow-ups and promotion to the main draft.                                                                                                                                                                                                                                                                                                                                                    |
| 0.6.0             | 0.2.2-rc.3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 0.6.5             | 0.2.2-rc.5（2026-11-29 `pnpm gate:all` 绿：web **24 PASS / 3 SKIP**、desktop **16 PASS / 2 SKIP**；单测 **125**）                                                                                                                                                                                                                                                                                                                                                                                |
| 0.6.0             | 0.2.2-rc.5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 0.6.1             | 0.2.2-rc.5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 0.6.2             | 0.2.2-rc.5（发布后 `--npm` web 复验 + 线上索引 13/13 + live 桌面重启后复验）                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 0.6.3             | 0.2.2-rc.5（发布后 `--npm` web 复验 + 线上索引 13/13 + 临时宿主 bounded e2e + live 桌面重启后手测）                                                                                                                                                                                                                                                                                                                                                                                              |

The underlying host seams (command dispatch while busy, fork cache reuse, `tools.guard`, `workspaceRegistry.archiveSession`) were verified on DSH 0.2.2-rc.3 and re-checked unchanged on 0.2.2-rc.5 ([runtime rc.5](../../docs/runtime/0.2.2-rc.5.md): a 43-package diff found no change in any seam this plugin uses).

End-to-end status: for the published 0.6.0, the web smoke passes **15 PASS / 3 SKIP / 0 FAIL** and the deep smoke (real model calls) passes **30 PASS / 1 SKIP / 0 FAIL**; on DSH 0.2.2-rc.5 both were re-run (15/3/0 and **30 PASS / 1 SKIP / 0 FAIL**, the deep run leaving a `status=done` history record), plus the live desktop regression **18 PASS / 1 SKIP** (and **22 PASS / 1 SKIP** with `--deep`, which writes a real `~/.dsh/btw` record). The remaining deep SKIP is a data-dependent branch (the thread-card assertion runs before the first submit). The deep smoke warms the session up with one ordinary message first, because a slash command renders no conversation card in a **blank** session ([runtime rc.5 §5.2](../../docs/runtime/0.2.2-rc.5.md#52-命令卡片只在非空白会话里渲染2026-11-20-实测)). The desktop regression against the **installed 0.6.0** (real desktop profile, after restart) passes **25 PASS / 0 SKIP / 0 FAIL**, and `pnpm gate btw` passes the full 4-step gate.

**0.6.1** fixes two 0.6.0 leftovers: promotion no longer blows up the main composer (a long thread used to insert a 1262-character draft that rendered ~62 lines; it is now fitted to at most six lines at the measured composer width, with the full answer left in the panel), and the host half now actually reads its Chinese/English locale files (0.6.0 kept showing the English `FALLBACK` for `/btw` command results because the nested locale table never matched the flat keys). On DSH 0.2.2-rc.5: web **15 PASS / 3 SKIP / 0 FAIL**, web `--deep` **30 PASS / 1 SKIP / 0 FAIL**, desktop **25 PASS / 0 SKIP / 0 FAIL**, desktop `--deep` **23 PASS / 1 SKIP / 0 FAIL** (the extra assertion is the composer-height threshold). DSH has **no host-side locale service** and passes command text through verbatim ([runtime rc.5 §8.1](../../docs/runtime/0.2.2-rc.5.md)), so a plugin must localize itself; and replacing `client.js` in a live desktop may keep serving the previously cached bundle until the app restarts ([runtime rc.5 §8.2](../../docs/runtime/0.2.2-rc.5.md)). The **published 0.6.3** was verified from npm: web `--npm` **15 PASS / 3 SKIP / 0 FAIL**, `--npm --deep` **30 PASS / 1 SKIP / 0 FAIL**, online index **13/13**, and a bounded e2e on a real 668K-token session produced a `mode="bounded"` record with **21,503** total tokens (vs 762,526 for a full fork) and `· bounded` in the command result. The live desktop was restarted and re-checked: the bounded checkbox in settings persists to `settings.json`, and a 668K-token session produced a `mode="bounded"` record with **118,730** total tokens (vs 762,526 for a full fork on the same session) whose result carries `· bounded` and no fork-cost warning ([runtime rc.5 §8.2](../../docs/runtime/0.2.2-rc.5.md)). The **published 0.6.2** was verified from npm: web `--npm` **15 PASS / 3 SKIP / 0 FAIL**, `--npm --deep` **30 PASS / 1 SKIP / 0 FAIL**, online index **13/13** (lists 0.6.2); its panel warning was e2e-checked on a real 668K-token session in a temporary host. The live desktop was restarted and re-checked: the panel warning renders on a real 668K-token session (`[data-btw-cost-hint="warn"]`), and desktop `--deep` passes **30 PASS / 0 SKIP / 0 FAIL** ([runtime rc.5 §8.2](../../docs/runtime/0.2.2-rc.5.md)). The **published 0.6.1** was re-verified from npm: web smoke **15 PASS / 3 SKIP / 0 FAIL**, web `--deep` **30 PASS / 1 SKIP / 0 FAIL**, desktop regression **23 PASS / 1 SKIP** (blank session), and the online plugin index lists 0.6.1 (index smoke **13/13**).

## License

MIT
