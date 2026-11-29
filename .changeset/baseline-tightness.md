---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化）：ARCH006 基线收紧（`projects/service.js` 4,617 → 4,545、`smoke-projects.mjs`
6,476 → 6,466）。新增守卫 `scripts/test/baseline-tightness.test.js`——基线余量超过 25 行即红，
防止「文件变小但基线没同步」积累未使用额度、让棘轮名存实亡。
