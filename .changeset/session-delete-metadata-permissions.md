---
"@kangyishuai/dsh-session-delete": patch
---

Harden session-trash private metadata on POSIX: `<dataRoot>/session-trash` and its known metadata directories are `0700`; known metadata (`meta.json`, receipts, preferences, journal records, `audit.log`/`.1`, legacy `.history` JSON and recognizable atomic-write temp leftovers) is `0600`. Startup migration changes permissions only and never descends into trash entry `data/` subtrees, so moved original session files keep their modes, contents and mtimes; unknown entries/symlinks/hard-linked files are untouched, and the shared `dataRoot`/`sessions/`/`storages/` are never chmod'ed. All metadata reads/writes/appends/atomic writes/renames/deletes and audit-log rotation go through symlink-safe guards that fail closed on out-of-root paths, symlinks, non-regular files and hard-linked write targets; unsafe roots are refused, while startup hardening failure only warns and keeps the service running.
