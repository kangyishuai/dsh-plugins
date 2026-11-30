---
"@kangyishuai/dsh-advisor": patch
"@kangyishuai/dsh-projects": patch
"@kangyishuai/dsh-session-rewind": patch
---

修（真机 web 冒烟抓到）：chunk 异步到达后，**惰性包装不会自己重渲染**，设置分节会一直停在 null。

三个插件的 client 半各加一个极小的「chunk 就绪版本」订阅：
`markChunkReady()`（装载成功时调用）+ `useChunkReady()`（包装组件里
`useSyncExternalStore` 订阅），chunk 到货即触发一次重渲染。
`AdvisorSettingsLazy` / `ProjectsSettings` / `RewindSettingsSection` 已接入。

同时**回滚了两处越界拆分**（见下），因为它们在 `apply()` 里执行副作用，不能放进异步 chunk：

- Revert "refactor(advisor): 命令面板与建议加载层搬进 chunk（Stage 6d）"
  —— 把 `settings.section` 注册一起搬走了 → 设置页「顾问」页签直接消失（真机冒烟 3 项红）。
- Revert "refactor(session-rewind): 抽屉数据层搬进 chunk（Stage 6c）"
  —— 同一类风险（`apply` 期副作用进异步 chunk）。

验证：`pnpm smoke:advisor` 16/16 PASS；三包单测 264 / 884 / 335 全绿；`pnpm verify` V=0。
