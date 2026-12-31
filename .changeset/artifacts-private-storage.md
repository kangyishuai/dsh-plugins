---
"@kangyishuai/dsh-artifacts": patch
---

Harden artifacts private storage on POSIX: `<dataRoot>/artifacts` and an existing `<dataRoot>/artifacts-trash` are tightened to `0700`, and plugin-owned files (`meta.json`, `notes.json`, `vN.<ext>`, plus recognizable atomic-write temp leftovers) to `0600` for known single-segment artifact/trash entries. Activation migration is permission-only and idempotent; unknown entries/symlinks and hard-linked files are left untouched, known symlink or non-regular paths fail closed, and the shared `dataRoot` (which may be a symlink path holding other plugins' files) is never chmod'ed. Every private read/write/atomic write/exclusive publish/move/delete now goes through symlink-safe guards that refuse symlinks, non-regular files, hard-linked write targets, and out-of-root paths while preserving version `O_EXCL` claims and trash/restore semantics. Exported/downloaded share files stay outside the plugin directories and are never chmod'ed.
