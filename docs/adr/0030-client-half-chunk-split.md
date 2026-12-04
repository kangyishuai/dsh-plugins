# 0030. client 半拆分：用宿主支持的「包内动态 chunk」，但**首帧之外**的东西才搬

- 状态：已接受
- 日期：2026-11-30
- 相关：[ADR 0016](0016-btw-fork-subagent.md)（不在其列）、[ADR 0026](0026-oversize-file-ratchet-vs-decomposition.md)、
  [runtime §24](../runtime/0.2.2-rc.5.md)、`scripts/client-chunk-probe.mjs`

## 背景

`packages/*/lib/client.js` 是**单个 classic script**（宿主只加载 `exports["./client"]`，见 ADR 0001 无构建），
行数 2k–19k，而 ARCH006 只许变小。ADR 0026 因此把「文件内拆分」判为冻结——但那是在
**「宿主只能加载一个文件」**这个前提下的结论。

2026-11-30 读目标运行时安装包（`@deepseek-ai/dsh-client-modules`）发现前提不成立：宿主的 client 模块系统
支持**包内动态 chunk**——`require.async("./client.<name>.js")` 会按需取同包的 chunk 文件，
chunk 自己 `window.__ModuleLoader__.load({ id: "<ownerId>/<fileName>", factory })` 注册。
真机验证（btw 与 projects 各一次，见 runtime §24）确认：`pnpm pack` 会带上 `lib/client.*.js`，
宿主服务它、页面加载它、chunk 内也能拿到 `require`。

## 决策

**client 半允许拆成多个文件，但有三条硬约束。**

### 约束 1：文件名与归属（宿主强制）

- 文件名必须匹配 `^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$`（`client.settings.js` ✅ / `chunk.js` ❌）；
- chunk 只能来自**同一个包**（宿主用请求方 ownerId 算 URL）；
- chunk **不会自动加载**：`lib/client.js` 里必须用 `loadClientChunk("<key>", "./client.<name>.js", onLoad)` 显式声明。
  装载协议是跨包规范副本（[cross-cutting.md](../architecture/cross-cutting.md#client-chunk-loaderclient-半的可选-chunk-装载)，ARCH008 锁）：
  每个 `client.js` 只有一处 `require.async(`，失败合并写 `__dshClientChunks` 诊断。

### 约束 2：首帧不动 —— chunk 到达前不能有「必须已经可用」的东西

chunk 是异步的。因此：

- **可以搬**：用户交互后才用到的代码（面板打开后的子视图、弹窗、设置分节、PR/工件卡的渲染辅助）；
- **不要搬**：模块初始化期就要用的东西（locale 字典、常量表、样式对象、`__ModuleLoader__.load` 之后
  立即求值的部分）。搬了就必须给 UI 加 loading 态，得不偿失。

### 约束 3：依赖必须显式注入，不许靠闭包

chunk 是**独立作用域**，拿不到 `client.js` 里的 `h` / `styles` / `t` / `api` / `data`。所以拖出去的模块
用工厂形态：

```js
// lib/client.settings.js
window.__ModuleLoader__.load({
  id: "<pkg>/client.settings.js",
  factory(require) {
    return {
      createSettingsSection(deps) {
        /* deps = { React, h, styles, text, call, ... } */
      },
    };
  },
});
```

`client.js` 侧只留一行挂载 + 一行 `loadClientChunk`，用 `deps` 把依赖显式交出去。**不许**为了省事把
`window` 上挂共享变量当依赖通道。

## 验证方式（不许凭「看起来对」）

`pnpm probe:client-chunk --plugin <包名>`：临时 DSH_HOME 里装打包产物、起真实宿主、用浏览器读
`window.__dshChunkProbe`。

- 已有 chunk：直接验它们真的能加载；
- `--inject`：临时注入一个探针 chunk 验链路（**不改仓库源码**）；
- 首帧/时序类改动仍须跑该插件的桌面只读回归（`pnpm smoke:<name>-desktop`）。

## 后果

- **正面**：`projects/lib/client.js`（18.6k 行）不再只能靠「等价删减」缩小；后续新 UI 也可以直接落在 chunk 里，
  不再顶 ARCH006。
- **负面**：多了一层「异步模块」的认知与加载失败的可能性——所以每个 chunk 都要有加载失败时的降级路径
  （渲染空态 / 报错文案），且 `PROBE` 通过只是必要条件，不是充分条件。
- **未验证**：Electron 桌面版的「换文件 + 刷新仍跑旧 bundle」（runtime §8.2）对 chunk 缓存的影响——
  拆真实代码前先在桌面版上手工刷新一次确认。

## Stage 1 落地（2026-11-30）

第一个真实拆分：`projects` 的两块「用户交互之后才用到」的代码搬进 `lib/client.interaction.js`：

| 搬走的                | 原来在哪                     | 为什么安全                                                                     |
| --------------------- | ---------------------------- | ------------------------------------------------------------------------------ |
| `modalFocusables`     | `client.js` 的弹层焦点陷阱   | 只在该弹层打开（用户点击）时才调用；chunk 未到就不装陷阱（弹层本身照常可用）   |
| `routineDeleteImpact` | `client.js` 的删除例程确认框 | 只在确认框渲染时调用；`text` 作为参数传入（不搬 locale）；未到则影响面文案留空 |

`client.js` 只留装载与降级守卫（约 23 行），净减 **19 行**（18,620 → 18,601）。
`ARCH006` 的有效上限按「基线 + 已登记增量」计算：基线 18,580 + 增量 21（B-1b UI 净增量）= 18,601。

验证：`pnpm probe:client-chunk --plugin projects` → `PASS projects: chunks {"interaction":true}`
（真机装包、真宿主、真页面）。**但 Stage 1 的 UI 只读回归仍需在桌面版上手跑一次**——probe 只证明
「chunk 到了」，不证明「焦点陷阱与影响面文案真的按原样工作」（那两条由 `client-ui.test.js` 的
vm 测试覆盖，chunk 也参与该测试：test runtime 现在会真加载同包 chunk）。

### 一条测试基础设施的改动（必要）

`scripts/lib/client-test-runtime.mjs` 与 `client-ui.test.js` 的 loader 现在支持 chunk：

- `require.async` 在测试里返回**同步 thenable**（立刻回调），使 vm 测试看到「chunk 已在首帧前就绪」——
  与真机一致，避免所有测试都走降级分支；
- 按 id 记录所有 `__ModuleLoader__.load`（主 client 半 + chunk），测试能取到 chunk 的导出。

## Stage 2 落地（2026-11-30）

第二块、也是第一块**整组件**搬迁：`NewProjectModal`（新建项目弹窗，461 行）搬进
`lib/client.new-project.js`，`client.js` **18,601 → 18,173（净 −428 行）**。

与 Stage 1 的区别是这次搬的是**带 hooks 的组件**，所以用「工厂 + 依赖注入」：

```js
// chunk
return function createNewProjectModal(deps) {
  const { h, useRef, useEffect, text, styles, T,
          MAX_CONTEXT_DIRS, isSafeDirPath, baseName, uiIcon, isImeConfirmKey } = deps;
  /** @param {any} props */ function NewProjectModal(props) { … }
  return NewProjectModal;
};
```

`client.js` 侧只留 12 行接线：chunk 到货时**只存模块**，首次渲染才用**当时的** `styles`/`T` 惰性创建组件
（避免与常量定义顺序耦合——chunk 在工厂顶部就开始加载，那时 `styles` 还没赋值）。

### 三个必须一起处理的连带问题（都在本次改了）

1. **依赖不是「看起来几个」而是「编译期数出来的」**：初版只注入了 7 项，`pnpm typecheck` 一次报出
   `isSafeDirPath` / `baseName` / `uiIcon` / `isImeConfirmKey` / `MAX_CONTEXT_DIRS` 五个漏项——
   靠 `tsc` 把闭包依赖「数」出来，比人肉 grep 可靠。
2. **源码级守卫要跟着扩域**：`client-ui.test.js` 的「8 个输入框都接了 IME 守卫」只扫 `client.js`，
   搬走三个锚点后立刻红。改成扫「`client.js` + 同目录 `client.*.js`」，守卫才不失真。
3. **`__test` 导出与测试 loader**：Stage 1 已让 loader 支持 chunk，本阶段无需再改。

验证：`pnpm probe:client-chunk --plugin projects` → `chunks {"interaction":true,"newProject":true}`（真机）。
ARCH006 基线同时**收紧**到 18,173，B-1b 的 +21 增量登记随之清零（已被这次搬迁吸收）。

## Stage 3a 落地（2026-11-30）

第三块：**从 `ProjectDetail`（7,239 行单函数）里拆出第一段视图** —— 记忆面板。

- `MemoryFragments`（204 行，碎片列表：新增 / 预览 / 逐条忘掉）与 `memoryPane`
  （107 行，指令编辑 + 追加 + 索引）→ `lib/client.memory.js`，`createMemoryViews(deps)` 一次构造两个组件；
- `client.js` **18,173 → 17,910（净 −263）**；ARCH006 基线同步收紧；
- 真机：`probe:client-chunk --plugin projects` → `chunks {"interaction":true,"memory":true,"newProject":true}`。

### 这一阶段的三个实操教训

1. **删块要连「外层调用的收尾」一起对**：把 `h("div", {…}, memoryPane,)` 里的 `memoryPane,`
   换成 IIFE 时，我顺手把外层 `),` 也删了 —— `node --check` 报「missing ) after argument list」，
   定位花了几步。**替换「作为一个参数的表达式」时，要保住兄弟行的括号**。
2. **chunk 里不能用 client.js 的样式常量**：`...rowGap6` 直接编译失败（chunk 独立作用域）——
   改成等价内联属性（ADR 0030 约束 3 的延伸：常量也属于「依赖」，要么注入要么内联）。
3. **ARCH012 也漏了 chunk**：Remote「有人调」的判定只扫 `client.js`，搬走 `addMemoryFragment`
   的调用点后立刻误报死端点 —— 与 Stage 2 的四处同类修复一样，**凡是「扫 client 半」的规则都要扫 chunk**。

## Stage 3b 落地（2026-11-30）

第四块、也是**最大的顶层组件**：`ProjectsPanel`（侧栏主面板，1,154 行）→ `lib/client.panel.js`。
`client.js` **17,910 → 16,828（净 −1,082 行）**。

与 Stage 3a 相比多了两类新情况：

### 1) 兄弟组件也要注入（chunk 之间不能互相 import）

面板会渲染 `ProjectDetailSafe` / `PanelTrash` / `Popover` / `ToastStack` / `FirstRunGuide`，
还有**另一个 chunk 的产物**（新建项目弹窗）。做法：全部走 deps，弹窗那类"异步工厂"再包一层
`ensureNewProjectModal()` —— 由 `client.js` 实现（chunk 到货后创建一次、身份稳定），chunk 只调用它。

### 2) 样式常量属于依赖（Stage 3a 教训的延续）

`menuItemStyle` / `menuItemProps` / `rowGap8` 这几个模块级常量被面板直接引用 → 一并注入；
`filterProjects` / `sortProjects` 只被该面板使用，仍留在 `client.js`（单测在用），同样注入。

### 3) 源码级守卫终于收敛成一个入口

Stage 2/3a 里「只扫 client.js」的守卫被逐个补成扫 chunk，一共踩了 6 次。这次加
`packages/projects/test/lib-client-half-source.mjs` 的 `readClientHalfSource()`：
`client-nits` / `client-ui` / `service-wiring-guards` 改用它，**从此新增守卫直接调这个函数**，
不要再自己 `readFileSync(client.js)`。

`ARCH012`（Remote「有人调」）也已在 Stage 3a 改为扫 chunk，本阶段无新增误报。

验证：`probe:client-chunk --plugin projects` → `chunks {"interaction":true,"memory":true,"newProject":true,"panel":true}`。

## Stage 3c 落地（2026-11-30）

第五块：`B3ContextCard`（项目设置卡，902 行）→ `lib/client.settings-card.js`。
`client.js` **16,828 → 15,968（净 −860 行）**。

这张卡是「三区混装」：通用 / 记忆 / 环境按 `activePane` 隐藏而不是卸载，所以它同时引用
`MemoryFragments` 之外的一整套行组件与 locale 键 —— 搬法仍是「工厂 + deps 注入」，
`client.js` 侧只留「未就绪留空 + 就绪后惰性创建一次」。

本阶段没有新的坑：`rowGap6` / `rowGap8` / `stackColumn6` / `baseName` 这几个模块级依赖照例注入；
被搬走的 `F55/U20` 说明注释跟着代码一起进 chunk（否则 `client.js` 会留一段孤立 JSDoc → ARCH015）。

验证：`probe:client-chunk --plugin projects` →
`chunks {"interaction":true,"memory":true,"newProject":true,"panel":true,"settingsCard":true}`。

## Stage 3d 落地（2026-11-30）

第六块：`LibraryView`（库视图，449 行）+ `RoutinesView`（例程视图，708 行）合并成一个 chunk
`lib/client.views.js`（1,215 行），`createViews(deps)` 一次构造两个组件。
`client.js` **15,968 → 14,890（净 −1,078 行）**。

两个组件依赖同构（props + 少量模块级工具），合在一个文件省掉一层跳转；拆开也只是两个工厂函数。

### 本阶段踩到的四个小坑（都是"搬家时的连带")

1. **`__test` 里被删掉的组件**：`RoutinesView` 还在单测里被直接调用，从 `__test` 移除后单测红。
   做法：保留惰性包装 `RoutinesView: (props) => ensureViews().RoutinesView(props)` —— 单测里
   chunk 同步就绪，等价于"已加载"。
2. **硬编码 CJK 字面量**：包装函数里写了中文错误信息，被 `client-i18n-guard` 抓住（渲染代码不许有 CJK）
   → 改成 ASCII（它只出现在测试路径）。
3. **局部变量被搬空**：`const views = data.progress.views` 被"视图"页签用着，我误以为它是被搬走的
   `LibraryView` 的局部量而删掉 → `tsc` 立刻报错。**删除任何"看起来只给搬走代码用"的变量前，
   先 `grep` 全文件确认**。
4. **注释也要搬**：`LibraryView` 的说明注释留在原地 → ARCH015 报"堆叠 JSDoc"；
   而 `ensureViews` 插到 `ensureNewProjectModal` 的文档与函数之间 → 又一次 ARCH015。

验证：`probe:client-chunk --plugin projects` → 6 片 chunk 全 `true`。

## Stage 3e 落地（2026-11-30）

第七块、也是「中等组件收尾」：五个零散视图/浮层一次性搬进 `lib/client.misc.js`（970 行）。

| 组件               | 行数 | 谁在用                                   |
| ------------------ | ---- | ---------------------------------------- |
| `ArtifactViewer`   | 121  | 库视图（已在 `client.views.js`）         |
| `PanelTrash`       | 174  | 主面板（已在 `client.panel.js`）         |
| `RemindersPanel`   | 354  | 例程视图（已在 `client.views.js`）       |
| `ProjectsNotifier` | 196  | 宿主 overlay slot（由 `client.js` 注册） |
| `ThreadRename`     | 72   | 详情页（`client.js`）                    |

`client.js` **14,890 → 14,042（净 −848）**。

### 本阶段的核心收获：**chunk 之间用 getter，不用组件引用**

前四个阶段搬的都是「被 `client.js` 自己渲染」的组件，直接注入即可。这一批不同：三个组件被
**别的 chunk** 渲染，而 chunk 之间不能互相 import、加载顺序也不确定。做法：

```js
// client.js 传给 views/panel chunk 的不是组件，而是 getter
getPanelTrash: () => ensureMisc()?.PanelTrash ?? null;
getArtifactViewer: () => ensureMisc()?.ArtifactViewer ?? null;
// views/panel chunk 里
h(getPanelTrash() ?? (() => null), props);
```

**getter 在渲染时求值**，所以谁先加载完都不影响；未就绪时渲染空组件（不炸、不闪）。

### 又两个搬家连带

1. **`exports.inject = [...]` 被误当成组件的一部分搬走** —— 它是模块级初始化，不是组件内的语句；
   搬到 chunk 后报 `exports is not defined`（chunk 作用域没有 `exports`）。已归位。
2. **按函数名切片的源码守卫会静默失效**：`source.slice(indexOf("function PanelTrash"),
   indexOf("function ArtifactViewer"))` 在两者搬家、顺序颠倒后切出错范围。已改成
   「从函数起点取固定窗口」。

验证：`probe:client-chunk --plugin projects` → **7 片 chunk 全 `true`**。

## Stage 4a 落地（2026-11-30）—— 拆分路线最后一块硬骨头

`threadRowView`（线程行渲染，1,599 行）从 `ProjectDetail` 里搬进
`lib/client.thread-row.js`（1,696 行）。`client.js` **14,042 → 12,553（净 −1,489 行）**。

它是整条路线上依赖最重的一块：闭包引用 **60 个名字**（局部状态、12 个 setter、十几个本地回调、
若干样式常量）。直接把这 60 个塞进 chunk 的 `deps` 会立刻过期（`data` / `project` 每帧都在变），
所以这里把依赖**按生命周期切成两半**：

| 类别                       | 什么时候给 | 装什么                                                 |
| -------------------------- | ---------- | ------------------------------------------------------ |
| `deps`（chunk 创建时一次） | 稳定       | `h` / `styles` / `T` / `text` / `call`                 |
| `ctx`（**每次渲染新建**）  | 每帧       | 60 个局部量与回调，由 `ProjectDetail` 组装成对象字面量 |

chunk 侧只在函数顶部解构一次（`var api = ctx.api; …`），**函数体逐字未改**；
`client.js` 侧的 `threadRowView(row, focused)` 变成「取 chunk → 传 ctx」的薄包装。

### 为什么这样切而不是继续聚合 setter

原本的计划是「先把 12 个 setter 聚成 `actions`、派生值聚成 `view`，再整体注入」。实际做下来发现：
**`ctx` 就是那个聚合体**——它已经是一次性的、按帧的、结构清晰的入口，而且不需要改写 1,599 行函数体。
把 setter 再单独分一层，只会多一层间接。ADR 0026 的 Deletion Test：多一层 `actions` 并不减少任何复杂度。

### 一个副作用值得记

`ctx` 里 60 个名字是 `tsc` **报错报出来的**（先什么都不声明，让它一个个报「Cannot find name」），
不是我人肉数的 —— 这也是前面几个阶段验证过的做法。以后再有「大函数搬 chunk」，
照这个流程：**先搬空壳 → 让 tsc 列出依赖 → 生成解构 → 补 client 侧 ctx**。

验证：`probe:client-chunk --plugin projects` → **8 片 chunk 全 `true`**。

## Stage 4a 真机验证（2026-11-30，CDP 驱动桌面版）

用 CDP 把分支构建装进桌面版 profile（备份→覆盖 `lib/client*.js`→刷新页面），在**真实宿主 + 真实数据**上
逐块点验，然后原样还原。这一步抓到了一个**单测与 probe 都没覆盖到的真 bug**：

### 抓到的 bug：新建项目弹窗缺 5 项依赖，整片面板崩到 slot 层

- 现象：点开「项目」面板一片空白，DOM 里只剩 `<div data-slot-error="main"></div>`；
  控制台是 `TypeError: uiIcon is not a function at NewProjectModal (client.new-project.js:278)`。
- 根因：Stage 2 把弹窗搬进 chunk 时，`client.new-project.js` 需要 **11** 个 `deps.*`，
  而 `client.js` 的创建点只注入了 **6** 个（缺 `uiIcon` / `baseName` / `isSafeDirPath` /
  `isImeConfirmKey` / `MAX_CONTEXT_DIRS`）。弹窗被面板渲染到树上，一读 `uiIcon` 就抛，
  异常跳出组件边界 → 宿主把整片 slot 标红。
- 为什么之前没抓到：单测只测纯逻辑、`chunks-render` 用例是我**后来**才补的（当时用的是直接注入正确
  deps 的方式），`probe:client-chunk` 只证明「chunk 文件能加载」，都不检查「创建点给的依赖是否够用」。
- 修复：创建点补齐 5 项；新增**依赖完整性守卫** `test/chunks-deps.test.js` ——
  逐 chunk 解析 `deps.*` 需求，与 `client.js` 创建点的对象字面量 key 对账，缺一项就红。
  已验证：这条守卫在修复前会失败、修复后通过（不是"写完就算"）。

### 真机确认过的部分（分支构建跑在桌面版里）

| 区域                                 | 结果                                                            |
| ------------------------------------ | --------------------------------------------------------------- |
| 主面板（`client.panel`）             | 项目头、统计、搜索、新建按钮、项目行、回收站提示 ✓              |
| 新建项目弹窗（`client.new-project`） | 两个入口 + 自动聚焦 ✓（**修复前这里直接白屏**）                 |
| 线程行（`client.thread-row`）        | 状态点 / 标题 / 副标题 / 分组 / 计数 / 筛选条 ✓                 |
| 库视图（`client.views` LibraryView） | 产物库计量、文件面、搜索、空态说明 ✓                            |
| 例程视图（RoutinesView）             | 新建定时任务表单、提醒区（含 `client.misc` 的 RemindersPanel）✓ |
| 项目设置卡（`client.settings-card`） | 协调者 compaction 说明、PR 轮询行、CI/PR 监听项 ✓               |

8 片 chunk 全部 `true`，`data-slot-error` 计数为 0。

### 方法沉淀

`probe:client-chunk` 只能证明**chunk 能加载**；「创建点注入的依赖是否够用」必须另有守卫。
凡是「工厂 + 依赖注入」的写法，都要有 **需求方（chunk 的 `deps.*`）与供给方（创建点对象字面量）的对账测试**。

## Stage 4b 落地（2026-11-30）

第八块：`ProjectDetail` 里第二大的块 —— **详情页 tab 内容分发**（`body` IIFE，530 行）搬进
`lib/client.project-body.js`（599 行）。`client.js` **12,567 → 12,123（净 −444）**。

沿用 Stage 4a 的切法（`deps` 稳定 + `ctx` 每帧），但要处理一个新的结构问题：
**这段代码是"分发器"** —— 它按 `tab` 决定渲染线程列表、库、例程、视图，其中三个页签还要
**委托给 `client.views` chunk**（chunk 之间不能 import）。做法：仍然是 deps 注入 `ensureViews`，
ctx 里带上 `tab`，由 `bodyCtx` 每帧组装。

### 守卫补强

`chunks-render` 新增 `client.project-body` 用例，锁的是**分发关系**而不是像素：

- 线程页签渲染列表/空态，且**不应**去请求 views chunk；
- 库 / 例程两个页签**必须**发起委托（用 spy 数 `ensureViews` 调用次数）；
- 视图页签自己渲染（不借 chunk）且确实渲染出内容。

这一条比"渲染不抛错"更有价值：分发错位（把库页签画成线程列表）是这类搬迁最容易犯的错，
而它现在会被用例直接抓住。

## Stage 4c 落地（2026-11-30）

第九块，也是**第一块"状态与回调"**：`ProjectDetail` 里 524 行的 state / 回调（协调者发送、重启、
steer 线程、模型选择、Create PR、自动修复、目录提交、线程菜单悬停…共 94 个绑定）
→ `lib/client.detail-coordinator.js`（658 行）。`client.js` **12,123 → 11,742（净 −381）**。

### 与前两个阶段不同的难点：**hooks 顺序**

前面搬的都是纯渲染（`deps` + `ctx`，随便调用）。这一块是 `useState` / `useCallback` ——
搬走之后它在 chunk 里成了「自定义 hook」，而 **React 要求同一组件实例的 hook 调用次数与顺序稳定**。
如果"chunk 未到时跳过、到货后补上"，hook 数量在中途变化，组件会直接崩。

解法：**在 `ProjectDetailSafe` 门口加就绪门禁** —— chunk 未到货时先渲染占位，到货后第一次真实渲染
一次性跑完那批 hook，此后顺序不变。代价是详情页首次出现会等一个 chunk（毫秒级），这与主面板
`ProjectsPanelSafe` 的占位是同一套语义。

### 契约

```js
// chunk
createDetailCoordinator(deps) → useDetailCoordinator(ctx) → { ...94 个绑定 }
// client.js
const { /* 56 个外部用得到的 */ } = useDetailCoordinator({ api, data, project, t, props, ... });
```

`chunks-deps` 守卫自动覆盖它（`client.detail-coordinator.js` → `detailCoordinatorModule` 命名约定一致）。

## Stage 4d 落地（2026-11-30）

第十块：`ProjectDetail` 里第二段「状态与回调」—— **Overview 交互状态**（504 行、75 个绑定：
药丸过滤 / 分组折叠 / 组内轮播 / 视图可见性 / 命令面板 / 右栏抽屉，F25–F31）
→ `lib/client.detail-overview.js`（616 行），`useDetailOverview(ctx)`。
`client.js` **11,742 → 11,359（净 −383）**。

与 Stage 4c 完全同款：自定义 hook + `ProjectDetailSafe` 就绪门禁（现在门禁要求**两个** hook chunk
都到货才渲染详情，之后 hooks 顺序固定）。

### 一次被 heredoc 咬到的教训（已写进流程）

生成 chunk 时用了**未加引号的 heredoc**（`<<PY`），bash 先把 `$` 展开了，导致正则
`[A-Za-z_$]` 变成 `[A-Za-z_]` —— 抓出 122 个「名字」、`groupLabel` 重复声明。
沙箱里写带 `$`/反引号的正则脚本，**一律用 `<<'PY'`（引号版 heredoc）**。

## Stage 4e 落地（2026-11-30）

第十一块：**右栏渲染区**（指令 / 记忆 / 上下文三段，816 行）→ `lib/client.project-rail.js`（855 行）。
`client.js` **11,359 → 10,658（净 −701）**。

### 切分方法（这次终于找到可靠手段）

之前按括号计数切 JSX 区段，被模板字符串 `${…}` 打乱过；本阶段改用**可解析性判定**：

```python
block = lines[start:end+1] 去掉末尾的兄弟分隔逗号
src = "function f() { const x = " + block + "; }"
node --check  → 通过 = 这就是完整的「一个表达式」
```

第一次试就定下了边界（816 行）。**结论：切 JSX 区段先证明它是表达式，再动刀。**

### 新情况：chunk 之间互相创组件

右栏自己要创建设置卡与记忆面板（`settingsCardModule(...)` / `memoryViews(...)`），
于是 `chunks-deps` 守卫在 `client.js` 里找不到这两个创建点了。修法是把守卫的搜索范围从
`client.js` 扩到 **client 半的全部源码** —— 这条守卫的本意是「创建点的 deps 够不够」，
而不该假设创建点住在哪个文件。

## Stage 4f 落地（2026-11-30）

第十二块：**详情页覆盖层**（右栏值行编辑器 + 删除/清空确认，324 行）
→ `lib/client.project-overlays.js`（363 行）。`client.js` **10,658 → 10,414（净 −244）**。

### 新形态：chunk 返回**数组**

前面搬的都是「一个元素」。这批是 `ProjectDetail` 渲染参数列表里**连续的多个兄弟元素**，做法：
把它当作「参数列表的一段」切出来（同样用 `node --check` 验证可解析），chunk 返回**数组**，
client 侧在参数位写 `...overlayElements` 摊平。这样既不破坏参数结构，也不必给每个覆盖层写一次接线。

### 又一条「扫 client.js」的历史守卫

`A3：目录超限 toast` 原先只读 `client.js`，断言 `detail.dirLimit` 有 2 处调用 —— 其中一处随编辑器
搬进 chunk 后立刻变 1。修法同前：改用统一的 `readClientHalfSource()`。
**这已经是第 8 次同类修复**，结论很明确：**任何对 client 半做源码断言的守卫都必须读「client 半全部」**。

## Stage 4g 落地（2026-11-30）

第十三块：**详情页头部区**（返回 / 标题 / 收藏 / ⋯ 菜单 / 下一步 / 协调者区，329 行）
→ `lib/client.project-header.js`（368 行）。`client.js` **10,414 → 10,167（净 −247）**。

同 Stage 4f 的「返回数组 + 摊平」形态。这次切分边界靠 `node --check` 试了 5 次才对上：
候选区间的末行是 `          : null,`（一个三元表达式兄弟元素），不是括号收尾行 ——
**判定依据是「整段能被解析」，不是「末行长得像收尾」**。

## Stage 4h 落地（2026-11-30）—— 里程碑：`client.js` 跌破 9,000 行

第十四块：**详情页主内容容器**（页签条 + tabpanel + 窄窗切换 + composer + 右栏挂载位，**1,677 行**）
→ `lib/client.project-main.js`（1,714 行）。`client.js` **10,167 → 8,627（净 −1,540）**。

这是单阶段最大的一块，也第一次出现**chunk 依赖上游 chunk 产物**的情况：
主内容容器要渲染 `body`（`client.project-body`）与 `rail`（`client.project-rail`），
两者都是别的 chunk 返回的元素 —— 通过 ctx 传入即可，无需特殊机制。

### 一个真实的坑：声明顺序（TDZ）

`mainCtx` 里引用 `body`，但 `body` 的 `const` 声明在它之后 →
`error TS2448: Block-scoped variable 'body' used before its declaration`。
修法是把 `mainCtx` / `mainPane` 整块**移到 `body` 声明之后**。
教训：ctx 组装块必须**在所有它引用的声明之后**（这类错误 tsc 会直接指出来）。

### 再一条「只扫 client.js」的守卫（第 9 次）

`AUD-01 composer composition 事件` 守卫只读 `client.js`，composer 随主容器搬走后立刻假红。
同样改用 `readClientHalfSource()`。**这 9 次全是同一个根因**：拆分初期规则直接 `readFileSync(client.js)`。

## Stage 4i 落地（2026-11-30）

第十五块：`ProjectDetail` 里最后一大块 `useState`/`useCallback`（**721 行、92 个绑定**：页签 /
数据加载 / 草稿 / 路线 / 删除 / 授权 / 清理 / 回收站 / 目录编辑）→ `lib/client.detail-core.js`（857 行），
`useDetailCore(ctx)`。`client.js` **8,627 → 8,030（净 −597）**。

### 三个 detail hook 的顺序约束

现在详情页有三个自定义 hook chunk，运行顺序有硬约束：

```
useDetailCore  →  useDetailCoordinator  →  useDetailOverview
（产出 data/load/）   （读 data/load/…）      （读 data/…）
```

门禁也相应变成「三个都到货才渲染详情」。**顺序错了 tsc 不会报**（都是 any），只能靠这里写清楚 ——
ADR 里明确记下这条。

### 一个新坑：双向推断（TS7022）

最初把 `api` / `t` / `project` 也从 hook 返回值里解构，同时又把它们作为参数传给同一个 hook →
`error TS7022: 'api' implicitly has type 'any' because it is referenced directly or indirectly in its
own initializer`。修法：**先把 `api/t/project` 从 props 取出来**，hook 只返回它自己产出的状态；
并把 hook 调用的结果显式标注成 `Record<string, any>` 再二次解构，彻底切断推断环。

## 收口（2026-11-30）：路线完成

**`packages/projects/lib/client.js` 18,765 → 8,530 行（−54.5%）**，拆出 **16 片 chunk**，
全部经真机 `probe:client-chunk` 验证，每片都有对应的结构回归网。
（本节是 Stage 4 收口**当时**的数字；Stage 6b 又搬了设置分节，最终数字见文末「收口（最终）」一节。）

### chunk 清单（新增 chunk 时把这张表一起更新）

| chunk                          | 行数  | 工厂 / 形态                                          |
| ------------------------------ | ----- | ---------------------------------------------------- |
| `client.interaction.js`        | 67    | 纯函数（焦点查询 / 删除例程影响面）                  |
| `client.memory.js`             | 361   | `createMemoryViews(deps)` → 两个组件                 |
| `client.new-project.js`        | 512   | `createNewProjectModal(deps)` → 组件                 |
| `client.thread-row.js`         | 1,697 | `createThreadRowView(deps)` → `(row, focused, ctx)`  |
| `client.project-body.js`       | 600   | `createProjectBody(deps)` → `(ctx)`                  |
| `client.project-rail.js`       | 905   | `createProjectRail(deps)` → `(ctx)`                  |
| `client.project-overlays.js`   | 396   | `createProjectOverlays(deps)` → `(ctx)` 返回**数组** |
| `client.project-header.js`     | 396   | `createProjectHeader(deps)` → `(ctx)` 返回**数组**   |
| `client.project-main.js`       | 1,796 | `createProjectMain(deps)` → `(ctx)`                  |
| `client.detail-core.js`        | 870   | `createDetailCore(deps)` → **自定义 hook** `(ctx)`   |
| `client.detail-coordinator.js` | 668   | `createDetailCoordinator(deps)` → **自定义 hook**    |
| `client.detail-overview.js`    | 646   | `createDetailOverview(deps)` → **自定义 hook**       |
| `client.settings-card.js`      | 950   | `createB3ContextCard(deps)` → 组件                   |
| `client.library.js`            | 643   | `createLibraryView(deps)` → `ArtifactLibrary` 组件   |
| `client.panel.js`              | 1,212 | `createProjectsPanel(deps)` → 组件                   |
| `client.views.js`              | 1,223 | `createViews(deps)` → 两个组件                       |
| `client.misc.js`               | 987   | `createMisc(deps)` → 五个组件                        |
| `client.artifact-view.js`      | 502   | `createArtifactView(deps)` → 四个纯渲染函数          |
| `client.b3-views.js`           | 570   | `createB3Views(deps)` → 组件 + 纯函数表              |

### 新增一个 chunk 的标准动作（照做即可，别再踩之前的坑）

1. **证明它是表达式**：把候选块包成 `function f() { const x = <block>; }` 交 `node --check`；
   JSX 区段不要用括号计数（模板字符串会打乱）。
2. **生成 chunk**：`window.__ModuleLoader__.load({ id, factory() { return function createX(deps) {…} } })`，
   id 必须是 `<包名>/<文件名>`。
3. **让 tsc 列依赖**：先不声明，编译错误里的 `Cannot find name` 就是 ctx 清单
   （顺带补 `shorthand property` 那一类）。
4. **client 侧接线**：`var xModule/xImpl` → `require.async("./client.x.js")` →
   `ensureX()` 惰性工厂 → 在渲染前组装 `ctx` 并产出元素。
5. **同步三处登记**：`docs/architecture/README.md` §2.1 模块清单、本 ADR 的清单表、
   `pnpm probe:client-chunk` 的 key（`window.__dshClientChunks` 里加一项）。
6. **补一条结构回归网**：`chunks-render.test.js` 加用例跑挂载；
   如果搬的是 hooks，注意**顺序约束**与门禁（先于后续 hook 运行）。

### 这 16 片留下的三条铁律（Stage 5+ 继续沿用）

1. **源码断言一律读「client 半全部」**（`readClientHalfSource()`）——全程修了 10 次同类守卫。
2. **`ctx` 组装块必须在它引用的所有声明之后**（TS2448 TDZ 真实咬过一次）。
3. **`deps` 稳定、`ctx` 每帧**；hooks 走门禁；chunk 只做渲染或状态，不持有外部句柄。

## Stage 5a 落地（2026-11-30）：跨插件推广（advisor）

projects 走通后，把同一套方法用到其它有 client 半的插件 —— 首个对象是棘轮里最大的非 projects 文件：
`packages/advisor/lib/client.js`（5,267 行）。

`AdvisorSettings`（设置分节：模型 / 路由 / 预算 / 追踪 / 范围，**2,054 行**，占原文件 39%）
→ `lib/client.advisor-settings.js`（2,134 行），`createAdvisorSettings(deps)`。
`client.js` **5,267 → 3,303（净 −1,964）**。

### 与 projects 的差异

1. 这里的 client 半是 `factory(require)` 形态、`module.exports` 风格 —— chunk 仍用
   `window.__ModuleLoader__.load({ id, factory })` 自注册，机制不变。
2. 设置分节是 **slot 注册的组件**（`ctx.slots.register(..., AdvisorSettings)`），
   不能换成异步值，所以用 `AdvisorSettingsLazy` 包装：组件身份稳定，内部按需取 chunk，
   未就绪时渲染 null（组件仍由宿主挂载，hooks 归属不变）。
3. 依赖只有 **35 项模块级常量/纯函数**，一次注入即可，不需要 `ctx` 分层。

### 中间态说明

新 chunk 2,134 行 > 新文件上限 2,000 —— 按 ARCH006 的规矩「拆开，或先在基线登记并说明理由」，
这里**登记**了（搬迁中间态），下一阶段（5b）继续拆它。

## Stage 5b 落地（2026-11-30）：advisor 设置分节再拆（两片都在限内）

Stage 5a 把设置分节搬成了 2,134 行的 chunk（超过新文件 2,000 行上限，登记为中间态）。
本阶段把其中 **493 行的「字段原语」** 再拆一片：

| 文件                         | 行数  | 说明                                                                   |
| ---------------------------- | ----- | ---------------------------------------------------------------------- |
| `client.advisor-settings.js` | 1,707 | 设置分节的组件本体（状态 / 加载保存 / 渲染装配）                       |
| `client.advisor-fields.js`   | 565   | 字段原语：`group`/`subgroup`/`fieldShell`/数字/开关/下拉/模型/强度控件 |
| `client.js`                  | 3,334 | 主文件（+31 行：多一片 chunk 的装载与注入，已登记增量）                |

**两片都在 2,000 以下**，之前 2,134 行的中间态登记随之删除。

### 切分方法：`env` 每帧注入（Stage 4 同款）

字段原语原是 `AdvisorSettings` 的闭包内函数（共 23 个闭包引用）。做法：

```js
// chunk: createAdvisorFields(deps) → buildAdvisorFields(env) → { group, subgroup, fieldShell, … }
// settings: const fieldsEnv = { draft, snap, texts, t, … }; const { group, … } = buildAdvisorFields(fieldsEnv);
```

调用点**一个都没改**（解构后名字不变），这是这套方法最省事的地方。

### 一个真实教训：切"函数区段"别把**语句**一起带走

第一次提取时我把 838–1330 行整段搬走 —— 但那一段的末尾藏着一段**早返回守卫**：

```js
// 初次加载 / 重载：还没有可用快照时只渲染标题与加载态
if (snap === null || draft === null) { … return h(…) }
```

它不是函数，是组件主体的语句。搬走后组件首帧直接 `snap.totals` → 3 条设置保存态用例全红。
修法：把守卫原样搬回组件本体（`node --check` 没报错是因为语法合法，**语义缺失**）。
**教训：提取「函数区段」时要确认起止点之间没有混入语句块。**

## Stage 5c 落地（2026-11-30）：session-rewind 的 UI 组件搬进 chunk

按棘轮顺序推进到最大的一个：`packages/session-rewind/lib/client.js`（6,394 行）。

**回溯 UI 组件**（确认浮层 / 候选列表 / 对话框 / toast / 抽屉四个页签 / 设置分节 / 会话头部入口，
1,704 行）→ `lib/client.rewind-views.js`（1,792 行），`createRewindViews(deps)`。
`client.js` **6,394 → 4,862**（+32 行是 19 个转发包装与装载，按 `oversizeAdjustments` 登记）。

### 与 projects/advisor 的差异：组件是「具名导出」

测试直接调 `api.ConfirmBody(props)` / `api.RewindOverlay(props)` 做元素树断言，所以不能只留
"惰性挂载"——client 侧为每个组件保留**同名的转发包装**（chunk 未就绪渲染 null，就绪后转发），
`__test` 里的名字与签名完全不变，测试一行没改（只给两个 vm 测试桩补了 `require.async`）。

### 一个跨模块的坑：设置分节的依赖是「运行时赋值」

`RewindSettingsSection` 读模块级 `settingsSectionDeps`，而它是在 `apply()` 里才被赋值的 ——
搬到 chunk 后那个变量不在 client 里了。做法：chunk 内部持有 + 暴露 `setSettingsSectionDeps()`，
client 侧用 `rewindSettingsDeps` 暂存、在 apply 赋值后与 chunk 到货后各推送一次
（组件本身有兜底：依赖缺失时渲染空壳而不是崩）。

### 测试桩要跟上

session-rewind 的两个 vm 测试桩原本只有假 `require`，没有 `require.async` → chunk 加载被 try/catch
吞掉、组件渲染 null。给两个桩补了「读文件 → 同 sandbox 执行 → 取 factory 结果 → 同步 thenable」
的 20 行实现（与 `client-test-runtime.mjs` 同语义）。

## Stage 5d 落地（2026-11-30）：session-delete 的删除/回收站 UI 搬进 chunk

第五个推广对象：`packages/session-delete/lib/client.js`（3,443 行）。

**删除/回收站 UI**（删除确认框 / 回收站面板 / 回执行 / 设置分节 / toast，1,541 行）
→ `lib/client.sd-views.js`（1,609 行），`createSdViews(deps)`。
`client.js` **3,443 → 2,007**。

### 两个新情况

1. **`data-*` 锚点守卫**：`client.test.js` 有一条「稳定锚点必须存在」的源码扫描，锚点随组件搬走后
   立刻假红。改成读「client 半全部源码」（这是第 11 次同类修复，已集中到各包的测试里）。
2. **注入键名要对齐**：chunk 里声明的是 `var SETTINGS_SAVE_TIMING = deps.SETTINGS_SAVE_TIMING`，
   而 client 侧 loader 还写着 `settingsSaveTiming: SETTINGS_SAVE_TIMING` → 值 undefined →
   设置自动保存的 3 条用例全红（`Cannot read properties of undefined (reading 'resetMs')`）。
   **教训：deps 的键名是契约，改名要两边一起改。**

## Stage 5e 落地（2026-11-30）：next-step 的决策卡/幽灵卡/设置分节搬进 chunk

第六个推广对象：`packages/next-step/lib/client.js`（2,692 行）。

**下一步 UI**（决策卡 `NextStepTail` / 幽灵卡 `NextStepGhost` / 设置分节 `NextStepSettings` /
诊断文本，1,574 行）→ `lib/client.ns-views.js`（1,643 行），`createNsViews(deps)`。
`client.js` **2,692 → 1,234**（首次低于 2,000 上限）。

### 一个跨包的测试基建缺口

next-step 有 **3 个测试文件**自己手搓 vm 沙箱（不走 `loadClientModule`），它们的 require 桩没有
`require.async` → chunk 加载被 try/catch 吞掉 → 卡片渲染 null → **9 条用例假红**（都是「⌘↵ 接管」类）。
这轮建立公共辅助（后于 2026-12 拆成 `makeChunkAsyncRequire` + `makeVmChunkDefinitionOf`：前者负责同步 thenable，后者负责在 vm 沙箱里执行 chunk 并捕获注册定义），并在各测试里按需接上。

**观察**：这套「测试桩跟不上 chunk」的问题在 advisor（0 次）、session-rewind（2 个桩）、
session-delete（2 个桩）、next-step（3 个桩）反复出现 —— 说明**手搓 vm 沙箱本身就是熵**。
但把它们全部迁到 `loadClientModule` 是另一件事（各包桩的 DOM/React 桩差异大），先记录在案。

## Stage 5f 落地（2026-11-30）：btw 的旁白面板主体搬进 chunk

第七个推广对象：`packages/btw/lib/client.js`（2,623 行）。

**旁白面板主体 `BtwBody`**（答案渲染 / 草稿同步 / 工具栏 / 折叠，850 行）
→ `lib/client.btw-body.js`（911 行），`createBtwBody(deps)` → `buildBtwBody(env)`。
`client.js` **2,623 → 1,842**（低于 2,000）。

### 真机 smoke 抓到的真回归：`apply()` 里一次性构建 = 永久 null

第一版把 `btwBody` 在 `apply()` 里一次性建好（`btwBodyModule === null ? null : mod(...)(env)`）。
单测（同步 thenable）全绿，但 **web 冒烟**立刻红：点「旁问」打不开 tab、面板锚点全缺。

原因：真机上 chunk 是**异步**到货的，`apply()` 跑的时候 `btwBodyModule` 还是 null →
`btwBody` 被固化成 null，之后永远不重建。修法：**惰性构建**（在 `BtwBody` 里首次渲染时再建），
与 projects 的 `ensureX()` 同款。

教训：**「apply 里算一次」与「chunk 异步」天生冲突** —— 凡是依赖 chunk 产物的值，都必须在
**渲染期**而不是 `apply` 期求值。这也是为什么 projects 全程用 `ensureX()` 惰性工厂。

### 与前面几个的差异：这一块在 `apply()` 的闭包里

`BtwBody` 不是模块级组件，而是 `apply(ctx)` 内部的闭包组件 —— 它引用 `t` / `store` /
`callRemote` / `sendText` / 各种格式化函数。用的是 Stage 4 的 **env 每次注入**：
chunk 里 `var X = env.X;`（25 项），client 在 apply 里组装 `btwBodyEnv` 一次传入。

### 三条守卫要跟着走（第 12–14 次同类修复）

1. `client.test.js` 的 4 处「源码里有锚点」断言 → 改为读 client 半全部；
2. `index.test.js` 的「promote 必须用 fitDraftToLines」源码断言 → 同上；
3. `paths-single-source.test.js` 的「其它 lib 文件不许拼插件目录名」**误报 new chunk**：
   chunk 里 `line = "/btw"` 是**命令文本**不是目录 → 守卫排除 client 半文件（`client*.js`）。

## Stage 5g 落地（2026-11-30）：casefile 的案卷面板搬进 chunk

第八个（最后一个）推广对象：`packages/casefile/lib/client.js`（2,191 行）。

**案卷面板 `CasefilePanel`**（证据 / 义务 / 自主性三区，1,030 行）
→ `lib/client.cf-panel.js`（1,074 行），`createCasefilePanel(deps)` 返回
`{ CasefilePanel, CasefileIcon }`；client 侧惰性构建（吸取 Stage 5f 的教训）。
`client.js` **2,191 → 1,233**（低于 2,000）。

### 新情况：被搬的块里**顺带带走了别人用的组件**

`CasefileIcon`（18 行）原本定义在面板块内部，但 client 里还有别处引用它。做法：chunk 把它一起导出，
client 侧留一个同名转发包装（惰性构建）—— 与 Stage 5c 的「具名导出 + 转发包装」同款。

### 又一个手搓沙箱

`client-ux.test.js` 自己建 vm sandbox + 假 React shim，require 桩无 `require.async` →
14 条渲染用例假红。按前几轮模式补上（读 chunk → 同 sandbox 执行 → 同步 thenable）。

## Stage 6a 落地（2026-11-30）：session-rewind 第二轮 —— 模型层

第一轮（Stage 5c）把**视图层**搬走了（`client.rewind-views.js`），client 仍有 3,378 行。
这一轮搬**模型层**：状态 store、cut 解析、草稿召回、各类归一化与影响面判定、格式化，
69 个纯函数 + 2 个 store hook（1,490 行）→ `lib/client.rewind-model.js`（1,417 行）。

`session-rewind/lib/client.js` **4,862 → 3,931**（累计 −2,463）。

### 这一层是「模块级纯函数」——与前几轮的差别在**包装成本**

前面几轮搬的是组件：client 里通常只留 **1–19 个**转发包装。这次被搬的是 **69 个模块级函数**，
client 侧仍有 67 处引用 → **67 个转发包装**（每个 3 行，共 ~200 行），再加上：

- **共享声明回迁**：`activeSession` / `DoubleEscape` / `useStore` / 若干常量**两边都要用**，
  定义留在 client、chunk 通过 deps 取（12 项）；
- **装载器**：模型 chunk 的 deps 袋约 20 行。

净收益 1,490 → 931 行。**结论：纯函数层的「搬走/包装」比 ≈ 2.5 : 1，而组件层 ≈ 8 : 1。**
下一轮如果要继续压 session-rewind，应该切 **`apply()` 里的成套 UI 逻辑**（内层函数多但 client
侧引用少），而不是再找纯函数。

### 又一次被测试桩绊住

`applyHarness`（`client.test.js` 里的第二套 vm 沙箱）也没有 `require.async` → 模型层包装全返回
undefined → **19 条 apply 走查用例红**。这是第 4 个需要补的桩（累计 6 个）。

## Stage 6b 落地（2026-11-30）：projects 第二轮 —— 设置分节

projects 第一轮（Stage 1–4）把 client.js 从 18,765 拆到 8,047（16 片）。这一轮搬**最大的一块组件**：

**设置分节 `ProjectsSettings`**（设置页「项目」分节的字段与危险操作开关，1,575 行）
→ `lib/client.projects-settings.js`（1,647 行），`createProjectsSettings(deps)`。
`client.js` **8,047 → 6,542**（两轮累计 −12,223，−65%）。

### 试过但不该拆的：**装配层**

第一版尝试把 `ProjectDetail`（详情页装配，1,573 行）也拆出去 —— 立刻暴露出 **51 项依赖**，
且其中大半是 `ensureThreadRow` / `projectBodyImpl` / `panelComponent` 这类**client 侧惰性构建的
chunk 产物**。要拆就得把「惰性 ensure」链也复制进 chunk，等于把接线总览再写一遍。

**结论（重要）**：`ProjectDetail` 是**接线hub**，它的价值恰恰是「一眼看清谁装谁」。
拆它不减少复杂度，只把耦合藏起来。8,047 → 6,542 之后剩下的主文件也主要是装配 ——
**projects 的拆分到此该停了**，再拆是负收益。

### 教训补充：切组件要看「尾」

第一次切 `ProjectsSettings` 时把文件尾的 `exports.__test = { … }`（450 行）一起切进了 chunk
（因为按「到 EOF」取块）。正确做法是**按括号配对找组件的真实结尾**，而不是假设它到文件尾。

## 分阶段计划

1. **Stage 1（低风险）**：搬「只在用户交互后才用」的纯渲染辅助（弹窗影响面、diff 关注点、设置分节）；
2. **Stage 2**：搬整块子视图（协调者区 / 抢救点页签），依赖通过 `deps` 注入；
3. **Stage 3**：`ProjectDetail`（7,239 行单函数）按上述规则切开——它是最难的一块，也是受益最大的一块。

每阶段都必须：`pnpm probe:client-chunk` 通过 + 桌面只读回归通过 + ARCH006 基线收紧。

## 铁律补充（2026-11-30，来自 gate:all 验收）：chunk 只能装纯函数与组件

`gate:all` 抓到一次真实事故，值得单独成节：

### 事故

Stage 6d 把 advisor 的 `buildOptions … loadAdvice`（`apply()` 闭包内的一段）搬进 chunk 时，
**区间里夹着 `ctx.effect(() => ctx.slots.inject("settings.section", …))`** —— 结果是
`apply()` 里那段注册永远不执行，**设置页「顾问」页签从 UI 上消失**（真机冒烟 3 项红）。

### 规则（第 9 条铁律）

**chunk 里只放纯函数与组件。**`apply()` 里的副作用必须留在 client：

| 不能搬                      | 例子                             |
| --------------------------- | -------------------------------- |
| `ctx.effect(...)` 注册      | slot 注册、locale 注册、样式注入 |
| `ctx.slots.register/inject` | 设置分节、面板、toast overlay    |
| `ctx.on(...)` / 事件订阅    | storage 广播、命令回执           |
| 服务装饰                    | `commandUi.decorate(...)`        |

搬之前**先 grep 区间**：`ctx.effect|ctx.slots|ctx.inject|ctx.on|decorate`，命中就别整段搬。

### 连带修复：惰性包装必须主动重渲染

chunk 异步到达，`XxxLazy` / `Xxx` 包装首帧返回 null 后**没有任何东西会再触发渲染**。
统一加：

```js
let chunkReadyVersion = 0;
const chunkReadyListeners = new Set();
function markChunkReady() {
  chunkReadyVersion += 1;
  for (const l of chunkReadyListeners) l();
}
function useChunkReady() {
  React.useSyncExternalStore(subscribe, () => chunkReadyVersion);
}
```

装载成功处 `markChunkReady()`；包装组件第一行 `useChunkReady()`。

## 收尾（2026-11-30）：session-rewind 拆分到此为止

第 6h 轮想把 session-rewind `apply()` 里的纯逻辑层再搬一片（工具已能给出计划：51 个函数、
913 行），**试到 tsc 闭环时停下并全部回滚**。原因是一条新的、比「成本比」更硬的边界：

### `apply()` 内层 + 可变外层状态 = 拆不动

| 障碍                          | 具体                                                                                                                                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **写外层 `let` 的函数不能搬** | `setListSearch` / `searchGhost` / `markPrefsSaveResult` / `updatePrefs` 会写 `listSearchTimer` / `ghostSearchTimer` / `settingsSaveTimer` / `lastPrefsPatch`；env 是**按值传参**，写入丢失（工具已能识别并排除这 4 个） |
| **env 装配时序（TDZ）**       | 剩下 47 个函数引用 **49 个 env 名**，env 必须在 `apply()` **末尾**组装才不会 `used before declaration`；而 `apply()` 末尾依赖前面注册的状态机 —— 装配顺序一旦错，就是静默失效                                           |
| **自动化会「修反方向」**      | 迭代修 tsc 时，同一句 `Cannot find name` 在 chunk 里该补 deps、在 client 里该补 facade；把 env 条目当成冗余项删掉过一次（会静默失效），靠人工复核才发现                                                                 |

**结论**：`session-rewind` 的 `client.js` 停在 **3,955 行**（原 6,394，−38%，两片 chunk）。
真要继续减行，应该做**设计级重构**（把 `store` + `patch` + 各 handler 抽成独立状态机模块，
配新 ADR），而不是继续按 chunk 切。

### 全量门禁结论（同一天）

`pnpm gate:all` 复跑：**6/8 通过**。失败的两个是 `projects` 与 `session-rewind` 的 **web 冒烟**，
已在**引入相关拆分之前的 commit**（`c44fe33e`）上复现出**逐字相同**的失败：

- `projects`：模型落到 `local / mlx-community/Qwen3.8-27B`、回合跑不起来 → 线程六态/计数/副标题级联全红，
  日志里 `projects: session controller unavailable` 同因；
- `session-rewind`：冒烟需要「≥2 条用户消息的会话」做夹具，本机当时没有 → `SMOKE_STATE 缺失`。

→ **环境/模型可用性问题，不是拆分回归。**

> 装配层的「再拆」判定已在 [ADR 0033](0033-projects-assembly-layer-freeze.md) 用**量化依据**重新确认（261 个自由标识符 / 净收益 150–200 行 / 200 键依赖面），并给出复核条件。

## Stage 6g 落地（2026-11-30）：advisor 数据模型层（按第 9 条铁律的正确切法）

上一轮（Stage 6d）失败后，按第 9 条铁律重做：**先分类副作用，再只搬纯逻辑**。

**数据模型层**（RPC 返回值归一化与解释 / 设置草稿比较合并 / 金额与计数格式化 / 路由与回执解析，
**49 个纯函数**，1,196 行）→ `lib/client.advisor-model.js`（1,186 行）。
`advisor/lib/client.js` **3,358 → 2,455**（−903）。

### 三个关键做法

1. **分类先行**：脚本扫描每个函数的函数体，命中 `ctx.` / `React.useEffect` / `addEventListener`
   就排除。这次命中 0 个（整段都是纯函数），所以可以整段搬。
2. **常量留在 client**：`SETTINGS_DEFAULTS` / `SETTINGS_LIMITS` / `ADVICE_SEVERITIES` 等 13 个常量
   被设置分节 chunk 也要用 → **定义留在 client**，chunk 通过 deps 取（其中 7 个 chunk 自己要用）。
3. **运行时解析的函数表**（`deferredChunkTable`）：client 侧 49 个名字是「调用时才解析」的薄函数，
   避免「apply 时 destructure 把 stub 固化」的坑（Stage 6c/6d 的教训）。

### 验证顺序（这次先验真机再合并）

`pnpm smoke:advisor` → **16 PASS / 0 FAIL**，然后才提交。上一轮的教训：单测全绿不代表真机可用。

## 收口（最终，2026-11-30）：跨插件推广完成

ADR 0030 的分阶段路线（Stage 1 → 6g）全部落地，中途两次越界拆分（Stage 6c / 6d）已回滚并记入第 9 条铁律。
**8 个有 client 半的插件里，7 个的目标组件已搬进 chunk**：

| 插件             | client.js 之前 | 现在       | 净减                    | chunk 数  |
| ---------------- | -------------- | ---------- | ----------------------- | --------- |
| `projects`       | 18,765         | **6,581**  | −12,184（−65%）         | 17        |
| `advisor`        | 5,267          | **2,455**  | −2,812（−53%）          | 3         |
| `session-rewind` | 6,394          | **3,955**  | −2,439（−38%）          | 2         |
| `session-delete` | 3,443          | **1,912**  | −1,531（−44%）          | 1         |
| `next-step`      | 2,692          | **1,234**  | −1,458（−54%）          | 1         |
| `btw`            | 2,623          | **1,842**  | −781（−30%）            | 1         |
| `casefile`       | 2,191          | **1,233**  | −958（−44%）            | 1         |
| `artifacts`      | 1,128          | 1,128      | 0（无 client 组件可拆） | 0         |
| **合计**         | **42,503**     | **20,340** | **−22,163（−52%）**     | **26 片** |

（数字同步于 2026-12-01；权威读数：`pnpm report:client-halves` 与 `pnpm probe:client-chunk`。）

（`artifacts` 的 client 半只有 1,128 行且是纯工具，不拆。）

### 新增一个 chunk 的标准动作（**最终版，照做即可**）

1. **先判断该不该拆**（成本表见下「四条成本结论」）——组件级值得，纯函数层勉强，
   **接线 hub 千万别拆**。
2. **证明它是表达式**：把候选块包成 `function f() { const x = <block>; }` 交 `node --check`。
   注意**括号配对找真实结尾**，不要假设「到 EOF」（会把 `exports.__test` 一起切走）。
3. **生成 chunk**：`window.__ModuleLoader__.load({ id, factory() { return function createX(deps) {…} } })`，
   id 必须是 `<包名>/<文件名>`；`factory()` **无参**，返回「接受 deps 的工厂」。
4. **让 tsc 列依赖**：先不声明，`Cannot find name` 就是 deps 清单（含 `shorthand property` 那一类）。
   内有同名声明（常量/类）要从 deps 里去掉；**两边都要用的声明留在 client、chunk 通过 deps 取**。
5. **client 侧接线**：`loadClientChunk("<key>", "./client.x.js", onLoad)` → **惰性构建**（渲染期再建，见铁律 1）
   → 需要时保留**同名转发包装**（组件/纯函数；未就绪返回 `null` / `undefined`）。有就绪机制的包在
   `onLoad` 末尾调 `markChunkReady()`（规范块约定：数据先就绪、再触发重渲染）。
6. **同步登记**：`docs/architecture/README.md` §2.1、本 ADR 的清单表、`window.__dshClientChunks` 的 key
   （key 由 `scripts/test/chunk-inventory.test.js` 对照文件名；历史命名例外要显式登记）。
7. **跑三件套**：`pnpm probe:client-chunk --plugin <包>`、包内单测、`pnpm gate:<plugin>`；
   搬的是组件就跑一次**真机**（CDP 看 chunk 装载 + `data-slot-error` 为 0）。

### 八条铁律（每条都真实咬过一次）

1. **惰性构建**：依赖 chunk 产物的值必须**在渲染期**求值，不能在 `apply()` 里算一次
   —— chunk 是异步到货的，`apply` 期固化 = 永久 null（btw 冒烟红过一次）。
2. **`deps` 的键名是契约**：chunk 读 `deps.X`，client 就得传 `X`（写错名字 = undefined，
   session-delete 设置保存态 3 条用例红过）。
3. **提取函数区段时要确认区间内没混入语句块**（advisor 把一个早返回守卫一起搬走，首帧崩溃）。
4. **源码断言一律读「client 半全部」**（`readClientHalfSource()` / 各包等价实现）—— 全程修了 **15 次**。
5. **手搓 vm 沙箱要补 `require.async`**（同步 thenable）—— 累计修了 **6 个桩**。
   这是重复度最高的基建债：新写沙箱时直接用 `makeChunkAsyncRequire` + `makeVmChunkDefinitionOf`
   （`client-hook-runtime-single-source.test.js` 禁止再手写 `require.async` 桩）。
6. **`ctx` 组装块必须在它引用的所有声明之后**（TS2448 TDZ 真实咬过一次）。
7. **`deps` 稳定、`ctx` 每帧**；hooks 走门禁（顺序固定）；chunk 只做渲染或状态，不持有外部句柄。
8. **新文件 ≤ 2,000 行**；中间态（如 advisor 2,134）必须在 `oversizeAdjustments` 登记理由，
   且**累计登记增量 ≤ 200 行**（守卫会拒）。

### 四条成本结论（决定「下一个该拆谁」）

| 被搬的东西                        | 搬走/接线比                           | 例子                                               |
| --------------------------------- | ------------------------------------- | -------------------------------------------------- |
| **组件级**（1–19 处引用）         | ≈ **8 : 1**                           | 设置分节、面板、视图、详情 hook                    |
| **`apply()` 闭包里的成套 UI**     | ≈ **4–6 : 1**（env 注入，无转发包装） | btw `BtwBody`（25 项 env）                         |
| **模块级纯函数层**（几十处引用）  | ≈ **2.5 : 1**（67 个包装）            | session-rewind 模型层                              |
| **接线 hub**（装配层）            | **负收益**                            | projects `ProjectDetail`（51 项依赖，试拆即弃）    |
| **`apply()` 内层 + 可变外层状态** | **负收益**（env 传值写不回去）        | session-rewind 的 `updatePrefs` / `searchGhost` 等 |

### 剩下的已知未拆（都有明确理由）

| 位置                           | 行数  | 为什么先不拆                                                   |
| ------------------------------ | ----- | -------------------------------------------------------------- |
| `projects/lib/client.js`       | 6,581 | 余下主要是**装配**（接线总览 + 各 chunk 装载），拆它是负收益   |
| `session-rewind/lib/client.js` | 3,955 | 余下在 `apply()` 内层且**读写 apply 作用域的可变状态**，见下节 |
| `advisor/lib/client.js`        | 2,455 | 余下是 apply 装配与装载器（组件/纯函数层已搬完）               |
