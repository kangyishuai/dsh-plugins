---
"@kangyishuai/dsh-projects": patch
---

Support long and custom project IDs (up to the store's 120 UTF-16-unit limit, including Unicode, emoji and spaces) through the full project trash flow. Entry names whose encoded form would exceed 200 characters now use a fixed-length `h~<sha256(projectId)>-<ISO timestamp>` name with the real `project.id` stored in `manifest.json`, so delete, list, restore, permanent deletion and retention purge work without filesystem `ENAMETOOLONG`; regular IDs keep their previous filenames, legacy entries up to 255 bytes remain usable, and project-filtered purge reads hash-entry manifests through the same symlink/bad-JSON guards.
