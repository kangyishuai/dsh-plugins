---
"@kangyishuai/dsh-next-step": patch
---

Tighten next-step private storage (POSIX): `<dataRoot>/next-step` is `0700`; the known events/report files and recognizable atomic-write temp leftovers, plus `<dataRoot>/next-step.settings.json` and its temp leftovers, are `0600`. Activation migration changes permissions only and skips unknown entries and hard-linked files; the public `dataRoot` is never chmod'ed. Event/report/settings reads, writes, rotation and report cleanup now go through guarded paths that reject symlinks and out-of-root targets fail-closed, with concurrency-safe directory creation.
