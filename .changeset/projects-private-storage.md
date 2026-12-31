---
"@kangyishuai/dsh-projects": patch
---

Harden projects private storage on POSIX: the plugin data root and known subdirectories are `0700`, plugin-owned files (`projects.json`, instructions, memory, trash manifests) are `0600`, and known legacy data is tightened in place without changing contents or touching unknown entries, user workspace files, or hard links. All private reads/writes/deletes/moves now go through symlink-safe guards that fail closed on out-of-root paths, symlinks, non-regular files, and hard-linked write targets. Saved view IDs now use crypto randomness so several views created in the same millisecond cannot collide and silently bypass the per-project view limit.
