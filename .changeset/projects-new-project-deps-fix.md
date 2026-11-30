---
"@kangyishuai/dsh-projects": patch
---

**修复（真机发现）**：新建项目弹窗 chunk 缺少 5 项注入依赖，导致「新建项目 / 主面板」整片崩到宿主 slot 层
（`data-slot-error`，面板白屏）。根因是 Stage 2 搬弹窗时 `client.new-project.js` 需要 11 个 `deps.*`
而创建点只注入了 6 个（缺 `uiIcon` / `baseName` / `isSafeDirPath` / `isImeConfirmKey` / `MAX_CONTEXT_DIRS`）。
弹窗被面板渲染到树上，读 `uiIcon` 即抛 → 异常冲出组件边界。

同时新增**依赖完整性守卫** `test/chunks-deps.test.js`：逐 chunk 解析 `deps.*` 需求，与 `client.js`
创建点的对象字面量 key 对账，缺一项就红（已验证修复前失败、修复后通过）。

验证方式：CDP 把分支构建装进桌面版 profile，在真实宿主 + 真实数据上点验（主面板 / 新建项目弹窗 /
线程行 / 库视图 / 例程视图 / 项目设置卡 全部 ✓，8 片 chunk 全 true，`data-slot-error` = 0），验完原样还原。
