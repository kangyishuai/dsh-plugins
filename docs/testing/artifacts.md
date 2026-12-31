# artifacts 测试清单

> 目的：证明「工件确实落盘、面板确实原地刷新、旧行确实指向最新版、刷新后确实恢复、路由确实鉴权」，
> 以及 0.2 新增的「归属/来源可追溯、按项目查询、多类型、体积汇总、搜索过滤、删除/归档级联、跨插件契约」。
> 三层：**纯函数/单元测试 → 端到端冒烟 → 界面手测**。前两层每次提交跑；第三层发版与 DSH 升级后必跑。
> 取舍依据：[ADR 0035](../adr/0035-artifacts-local-first.md)、[ADR 0017](../adr/0017-artifacts-update-mechanism.md)、[ADR 0002](../adr/0002-destructive-operations.md)。

## 0. 测试环境（一律临时 `DSH_HOME`）

按[临时网页实例](../../CONTRIBUTING.md#临时网页实例)启动，设置 `plugin=artifacts`。在该实例中创建测试工件，随后核对下列文件。

数据落在 `$H/artifacts/<id>/`：`meta.json` + `v1.<ext> … vN.<ext>`（`html` / `md` / `json` / `csv` / 图片）；
删除的工件落在 `$H/artifacts-trash/<id>/`（ADR 0002），`artifacts/purge` 才真正硬删。

## 1. 自动化

| 命令                                            | 覆盖什么                                                                                                                                                                                                             | 前置                                    |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `pnpm --filter @kangyishuai/dsh-artifacts test` | 存储 9、store-integrity 5、封面 10、工具 14、路由 16、契约层 29、契约对账 6、审计 6、client 6（共 **101** 条）                                                                                                       | 无                                      |
| `pnpm verify`                                   | 上面全部 + lint/typecheck/check/check:docs/check:public                                                                                                                                                              | 无                                      |
| `pnpm smoke:artifacts`                          | 临时 home + 真实宿主 + 浏览器：库 → 面板 → 追加两版 → 原地刷新 → 刷新恢复 → **按 projectId 过滤的库视图** → **markdown/图片预览** → 路由 200/401/404/**400**/封面/**面板 iframe 的 CSP+sandbox 硬化**（**12 PASS**） | 本机 `dsh`、`ego-browser`               |
| `pnpm smoke:artifacts-desktop --require`        | 真实桌面版只读回归：插件已加载、页签类型存在、库能打开且不崩                                                                                                                                                         | 桌面版 + `--remote-debugging-port=9222` |

> 发版前在本地运行网页冒烟和桌面只读回归。PR 的 CI 只检查门禁计划与宿主接口。按[桌面试装](../../CONTRIBUTING.md#桌面试装)安装 `artifacts`，使用本机调试端口重启测试实例，再执行 `pnpm smoke:artifacts-desktop --require`。验证结束后恢复原来的插件配置。

> `pnpm smoke:artifacts` 的浏览器脚本仍按 `data-dsh-artifact-card` / `data-dsh-artifact-cover`（`naturalWidth=320`）等锚点断言，
> 0.2 把封面网格改成"列表 + 缩略图"后这些锚点保持不变；**改名等于拆冒烟**。

### 1.1 artifacts 0.2 九条需求 → 对应测试

| #   | 需求                            | 测试（`test/`）                                                                                                                                     |
| --- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 归属元数据 + 旧 meta 兼容       | `library.test.js`「来源可追溯」「旧 meta 兼容：缺 kind / ext / 归属字段照样能读」；`tool.test.js`「归属：sessionId/toolCallId 从 exec 推导」        |
| 2   | `artifacts/list({ projectId })` | `library.test.js`「按 projectId 过滤」「组合过滤」                                                                                                  |
| 3   | 产物来源可追溯                  | `library.test.js`「来源可追溯」（meta.source + `versions[].source` + `latest.versionSource`）                                                       |
| 4   | 多类型（列 + 预览 + kind）      | `library.test.js`「多类型」「图片 PNG 往返」「图片超限/空/未知格式」；`route.test.js` 多类型 Content-Type 与图片原始字节；`tool.test.js` 多类型     |
| 5   | 体积/条数汇总                   | `library.test.js`「汇总口径」「多项目汇总」                                                                                                         |
| 6   | 搜索/过滤组合                   | `library.test.js`「组合过滤 projectId + kind + title + 时间窗 + limit」「kind 支持数组」「sessionId/threadId」                                      |
| 7   | 删除/归档级联（保留只读）       | `library.test.js`「归档：默认隐藏…只读可取消」「级联清理 dry-run」「级联清理只删本项目」「恢复与清空回收站」；`route.test.js` 归档仍可读            |
| 8   | 稳定跨插件契约写进 conventions  | `remote-declarations.test.js`（service 方法集 == declareRemote == 契约表 == [conventions §8](../plugin-conventions.md#8-跨插件调用契约remote-api)） |
| 9   | 面板按 projectId 过滤的列表视图 | `client.js` 的 `ArtifactLibrary`（`data-dsh-artifact-library-scope`）；桌面/冒烟手测（见 §2.6），Node 层无法覆盖 DOM                                |

### 1.3 调试接口（默认关闭）

`client.js` 有一个**默认不挂**的窗口函数，用来从页面上下文"带 params 打开页签"——这是冒烟断言
"按 projectId 过滤的库视图"与多类型预览的唯一入口（正常 UI 没有带 params 的入口）：

- 打开方式（二选一）：`localStorage["dsh-artifacts:debug"] = "1"` 后刷新，或页面 URL 带 `?debug=1`；
- 只有 `window.__dshArtifactsOpenTab`，参数 `{ id? , projectId? }`：

```js
window.__dshArtifactsOpenTab({ id }); // 打开某个工件
window.__dshArtifactsOpenTab({ projectId }); // 打开该项目的库视图
```

它只转发页签导航（`openTab`），**不暴露数据、不暴露服务**；发布包默认没有任何 `window.__dsh*` 全局，
生产 UI 不依赖它。`scripts/smoke-artifacts.mjs` 开头会写 `localStorage` 并重载一次来打开门禁，
两条新断言用它；面板 params 的正式约定见 `docs/plugin-conventions.md` §8.5。

### 1.2 不启宿主、跑一遍跨插件契约（可复制）

```bash
cd packages/artifacts
node --input-type=module -e '
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createArtifactStore } from "./lib/store.js";
import { createArtifactLibrary } from "./lib/library.js";
const root = await mkdtemp(join(tmpdir(), "artifacts-probe-"));
const store = createArtifactStore({ root });
const lib = createArtifactLibrary({ store });
const meta = await store.create({
  title: "probe", kind: "markdown", content: "# hi", projectId: "p1", sessionId: "s1",
  source: { sessionId: "s1", toolCallId: "call-1", via: "tool" },
});
console.log("version:", JSON.stringify(await lib.version()));
console.log("list:", JSON.stringify(await lib.list({ projectId: "p1" })));
console.log("dry-run:", JSON.stringify(await lib.remove({ projectId: "p1", dryRun: true })));
console.log("live:", JSON.stringify((await lib.list()).artifacts.length));
console.log("trash:", JSON.stringify((await lib.trash()).artifacts.length), meta.id);
'
```

预期：`version.contract === "artifacts/3"`；`list` 只返回 `p1` 且 `summary.byProject[0].projectId === "p1"`；
`dry-run` 的 `count === 1` 且磁盘没动：`live` 仍是 1、`trash` 是 0。

## 2. 界面手测（发版 / 升级后）

1. **发布**：在新会话里对模型说「用 artifact 工具发布一个标题为 X 的页面，内容 `<h1>v1</h1>`」→ 时间线出现一行 `Artifact <id> html 最新 v1 [打开预览]`，不出现大段 HTML。
2. **追加**：让模型再 append 两次 → 行数增加（每次调用一行），每行都显示「最新 v3」。
3. **面板**：点任意一行的「打开预览」→ 右栏出现面板，header 显示标题 / `html` / `v3` / 字节数；iframe 渲染 `<h1>v3</h1>`；**旧行与最新行打开的是同一个最新版**。
4. **原地刷新**：面板打开时再 append 一版 → 版本号变化、iframe 不闪不重建（同一元素）。
5. **刷新恢复**：刷新页面 → 之前打开的页签仍在，显示最新版；若页签被恢复但参数丢失，应回退到"上次打开的工件"，不得出现空白错误态。
6. **库（0.2 起是列表视图）**：右栏页签的添加入口 → 「Artifacts」→ 列表：每行有缩略图（`naturalWidth=320`）、标题、类型、`vN`、字节、项目 id、更新时间；顶部有 `n 条 · X KB` 汇总；搜索框按标题过滤，类型按钮按 `html/markdown/json/csv/image` 过滤；点行打开面板，`‹` 返回库。
7. **多类型预览**：让模型用 `kind: "markdown"` / `"json"` / `"csv"` 各发布一个 → 面板显示 `<pre>` 文本；用 `kind: "image"` + data URL 发布 → 面板显示图片；三者都能在库里列出并显示类型。
8. **空态（USIM-U1-20）**：右栏「Artifacts」在没有任何工件时显示「还没有工件。」，下面一行解释工件是什么、怎么让 AI 用 `artifact` 工具发布一个（`data-dsh-artifact-empty-hint`）；项目范围显示「这个项目还没有产物。」+ 对应提示。
9. **项目过滤视图（需求 9）**：在页面 console 执行 `window.__dshArtifactsOpenTab({ projectId: "<id>" })`（见 §1.3）→ 右栏 `artifact` 页签变成库视图，`data-dsh-artifact-library-scope` 等于项目 id，行只含该项目产物；没有产物时显示「这个项目还没有产物。」。正式入口是 projects 0.10.x 项目页的 Library / 「打开产物库」，它用同一组 params 打开。
10. **路由**：浏览器打开 `http://127.0.0.1:<port>/artifacts/<id>` → 有内容；未登录/无 token 访问应为 401；未知 id 404；`?v=1` 返回第一版；`?download=1` 变成附件下载；图片 URL 返回 `image/png`。
11. **级联清理**：调用 `artifacts/remove`（先 `dryRun: true`）→ 只移走该项目的产物，别的项目原样；`artifacts-trash/` 里能看到；`artifacts/restore` 能恢复；`artifacts/purge` 之后目录消失。
12. **降级**：在 `headless` profile 里装同一包 → 能启动、无报错、工具可用（`url` 省略）。

### 2.1 v0.3 三个新入口（面板头部）

1. **版本比较**：同一工件至少两版 → 面板头部「比较」→ 浮层显示 `v<from> → v<to> · +N / −M`，逐行 `+`/`-`/上下文；两版相同时显示「两版内容相同」；超限显示「（已截断）」。图片工件点入口应给出 `artifacts/unsupported` 的失败文案（不是白屏）。
2. **批注**：点「批注」→ 列表（空态「还没有批注」）→ 输入一句话 →「添加批注」→ 列表出现该条（带 `vN`）；点「删除」移除。重启 DSH 后仍在（`notes.json` 落盘）。
3. **加密分享**：
   - 链接模式：点「分享」→ 选「链接密钥」→「生成并下载加密文件」→ 下载到 `<slug>-vN.encrypted.html`；浮层提示 `#k=...`。用浏览器打开文件并把 `#k=<key>` 拼在地址后面 → 自动解密出正文。
   - 口令模式：选「口令」→ 输入 ≥8 字符 → 下载；打开文件输入口令 → 解密；输错 → 统一提示「无法解密（口令错误或文件已损坏）」。
   - 文件断网也能打开（不引用任何外部 URL）。

### 2.2 i18n（v0.4）

1. 把 DSH 语言切成英文 → 右栏「Artifacts」库视图与面板头部应是英文（`All artifacts` / `Compare` / `Notes` / `Share` / `Back to library` 等），回收站文案也是英文；
2. 切回中文 → 全部回到中文；`hasMore` 提示同样会随语言变化；
3. 单测里有一条守卫：组件区不允许再出现中文字面量（新文案必须走字典），另有一条 zh/en 键集一致性断言。

### 2.3 面板打磨（0.5）

1. **回收站批量**：库视图 →「回收站」，勾选 1 条以上 → 计数显示「已选 N 项」，「恢复选中」「删除选中」变可用；
   点「删除选中」→ 先出影响面（dryRun）→ 再点一次才真删（ADR 0002 两步确认）；「全选」勾/取消全部。
2. **口令强度**：面板头部「分享」→ 切口令模式 → 输入 `abc` 显示「弱」、`Abcdefgh12` 显示「中」、
   ≥16 位且含大小写/数字/符号显示「强」；提示带 `data-dsh-artifact-share-strength` 锚点。
3. **焦点契约**（plugin-conventions §7.4.2）：打开分享/批注/比较或回收站浮层后，焦点应落在「关闭」按钮上，
   回车不会误触敏感操作。

### 2.4 空态与分享复制（0.6）

| 步骤                         | 期望                                                                                     |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| 库视图搜索一个不存在的标题   | 空态显示「没有匹配「…」的工件」+「清除搜索」按钮；点按钮清空搜索并回到全量列表           |
| 打开回收站（无条目）         | 除「回收站是空的」外还有一行引导：删除的工件先放这里、可恢复 / 可彻底删除                |
| 分享（链接密钥模式）生成一次 | 下载后出现 `#k=…` 片段与「复制解密片段」按钮；点击提示已复制（剪贴板被拒时提示手动选中） |

## 3. 每次提交的最小集

```bash
pnpm --filter @kangyishuai/dsh-artifacts test
pnpm verify
```

## 3.1 已知缺口 / backlog（本批不做）

| 项                   | 说明                                                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| i18n                 | 插件 UI 文案（含 0.1.0 旧文案）目前是硬编码中文，`locale/` 只放插件标题；**本批明确不做 i18n**，需要整批搬进 `ctx.locale.register` 词典                |
| `latest` 全量读      | ✅ 已优化（v0.3）：`since === 最新版` 时只读 meta，不再读整版正文                                                                                      |
| 封面 ETag            | ✅ 已做（v0.3）：封面响应带 `ETag`，`If-None-Match` 命中回 304（且不重算 SVG）                                                                         |
| 列表分页默认 limit   | ✅ 已做（v0.3，契约 `artifacts/3`）：默认 200 条、上限 1000、响应带 `limit`/`hasMore`，库视图提示"还有更多"                                            |
| 回收站 UI            | ✅ 已做（v0.3）：库视图「回收站」入口 → 列表 + 单项恢复 + 两步确认清空（先 dryRun 报影响面）                                                           |
| 契约对账**反向**校验 | ✅ 已做（v0.3）：`packages/artifacts/test/contract-fields-reverse.test.js` 运行时驱动所有方法，把成功响应的顶层字段与 §8.3 逐 token 对账（负向验证过） |

## 4. DSH 升级后额外检查

- `pnpm probe:runtime` 是否仍 PASS（宿主包/API/slot）。
- 同时安装 projects。在独立项目准备 201 个工件，核对 `artifacts/list` 默认返回 200 条、`hasMore` 为真。核对 `projects/libraryView` 返回同一组工件，数量和字节数只包含已列出的条目。将 `limit` 调至 201 后再次核对总量。见 [rc.3 实测](../runtime/0.3.0-rc.3.md)。0.3.0-rc.5 复跑网页冒烟 18 项和桌面只读 4 项，见 [rc.5 实测](../runtime/0.3.0-rc.5.md)。
- 右栏页签注册、`tool.call.toolview` keyed 行、`ctx.inject` 取服务的写法是否仍成立。
- 工具上下文里的 `exec.agent.id` / `exec.callId` 是否仍按当前字段名提供（归属与来源靠它们）。
- `window.__dshArtifactsOpenTab` 仍在（冒烟 §1.3 依赖它）。
- 主题 token 快照（`pnpm tokens:host:check`）——面板用的是内联中性色，暂不依赖 token，但封面/iframe 主题后续会用到。

## 设置保存状态（USIM-U1-10，2026-11-28）：N/A

本插件**没有 `settings.section`**（只注册右栏工具页签 `sidebar.right.pane.tab` 与工具行
`tool.call.toolview`），也没有用户可保存的设置：唯一的持久化是「最近打开过的工件 id」
（`localStorage`，用于刷新后恢复页签），不是设置项。所以本轮「统一保存状态」不改 artifacts，
也不发版；盘点表里记为 N/A。

## 私有存储硬化回归（0.6.1，2026-12-31）

对应 `packages/artifacts/lib/private-storage.js`（异步守卫 + 激活迁移）、
`lib/artifact-storage-io.js`（store 的受守卫存储适配层）、`lib/store.js`（全部私有读写入接入守卫）、
`lib/library.js` / `lib/tool.js`（共用安全错误映射）、`lib/service.js`（构造器设置
`privateStorageReady = initializePrivateStorage(...)`）与
`test/private-storage-permissions.test.js`（17 项）。全部场景在 `mkdtemp` 临时目录里用真实模块执行，
不读不写真实 `~/.dsh`。

### 覆盖范围

- **迁移（只改权限，内容与 mtime 不变，幂等）**：`<dataRoot>/artifacts/` 缺失时创建并 `0700`，已存在时收紧 `0700`；
  `<dataRoot>/artifacts-trash/` **仅在已存在时**收紧 `0700`（激活不主动创建）；顶层项只有在同时满足
  「安全单段名字 + 真实目录 + 目录内至少一个已知插件文件布局」时才视为已知 artifact/trash 条目
  （`meta.json`、`notes.json`、`vN.<ext>` 或可识别原子写临时残留；只看目录项名，不读内容/JSON；
  回收站 `<id>.<base36>` 后缀兼容）并收紧 `0700`；其内 `meta.json`、`notes.json`、
  `vN.<ext>`（`/^v\d+\.[a-z0-9]{1,8}$/u`）与可识别 `isTempSibling` 残留 `0600`。
  未知顶层——包括无已知布局的非点目录（如 `My Exports` / `unknown-notes`）、普通文件（如 `README.txt`）、
  未知符号链接与特殊文件——只告警/跳过、不触碰、不递归、不跟随，且**不使初始化失败**（返回 `true`）；
  未知项与真实条目混排时顺序无关，所有真实条目仍被收紧。未知子项/未知符号链接不触碰；硬链接跳过
  （两个目录项与外部 inode 的 mode/nlink 不变）。已识别条目内的已知文件若是 symlink/非普通文件则
  fail-closed（warn + 返回 `false`，不改目标；安全前缀可能已收紧）。
  因 `readdir` 返回 `EACCES`/`EPERM` 而无法判定布局的未知顶层目录（`0000` 回归，非 root/POSIX）
  同样告警跳过、不 chmod、不递归、不中断后续真实条目（`initializePrivateStorage` 返回 `true`）；
  其它严重 `readdir` 错误仍 fail-closed（文档明确保留该取舍）。
  `dataRoot` 是共享目录或符号链接路径时只收紧其 `artifacts/` 子目录，公共根/父目录/其它插件/用户文件不变；
  公共父链缺失时按默认权限（umask 022 下 `0755`）创建、绝不 `0700`。logger 同步抛错、异步 reject 都被吞掉，
  不产生未处理 rejection；失败不阻断 `ArtifactsService` 注册，每次读写仍逐次走守卫。
  危险根防线同时做词法与 canonical（对最近存在祖先 realpath 后拼回剩余段）两套检查，拒绝文件系统根、
  用户 home、公共 DSH 根、`~/.dsh` 以及直接挂在根/home 下的插件目录作为私有根；隔离临时符号链接指向真实
  home、`/` 或使 `<link>/artifacts` 撞上公共 DSH 根的父目录时，纯函数拒绝且初始化返回 `false`、不创建/不改公共目录。
- **守卫**：只作用于 `<dataRoot>/artifacts` 与 `<dataRoot>/artifacts-trash`；逐段 `lstat`，缺失段 `0700` 创建，
  `mkdir` 遇 `EEXIST` 重新 `lstat` 复核真实目录；越界（相对/绝对）与符号链接/非普通文件 fail-closed
  （不读、不写、不 chmod、不删外部目标）。读取缺失保持 `null`/`[]`/`false`，目录缺失读 `[]`；
  硬链接读取允许且不改 inode（mode/nlink 不变），写入/原子写/独占发布都拒绝硬链接且外部 inode 不变。
  原子写用 canonical `writeFileAtomic`/`writeJsonAtomic` 的 `mode: 0o600`（父目录先收紧 `0700`）；
  独占发布用 `O_CREAT|O_EXCL|O_NOFOLLOW` 占位 + fd 复核 + `fchmod 0600`，再用 canonical 唯一临时文件
  （`chmod 0600` 后 rename）覆盖占位；目标已存在保留真实 `EEXIST`，符号链接/非普通/硬链接在打开前拒绝。
  `move`/`remove` 只在两个插件区域内：源必须是真实目录，目标必须不存在（symlink/已存在都 fail-closed），
  目标/源父目录非 symlink；删除目录内部符号链接只 `unlink` 链接自身，绝不进入目标。
  读/stat 在打开前跨平台先用 `inspectFileTarget` 校验最终组件（lstat，拒绝 symlink/非普通文件）；
  POSIX 另外用 `O_NOFOLLOW` 打开并按 fd 复查，Windows 没有这层竞态保护。
- **真实 store**：`create` / `append` / `archive` / `read` / `readNotes` / `writeNotes` 全部走守卫，
  私有根与 artifact 目录 `0700`、`meta.json`/`notes.json`/`vN.<ext>` `0600`，无临时残留；
  旧 `0755`/`0644` 目录/文件经 store 写入后收紧。`remove` / `listTrash` / `restore` / `purge` 正常回收站路径保留
  `0700`/`0600`，同名 `trashKey` 已存在（含 symlink）时选择后续 `.base36` 键而不覆盖/不跟随。
  `artifacts` 根、artifact 目录、`meta.json`、`notes.json`、版本文件、回收站根、trash 条目、trash `meta.json`、
  remove 源目录、restore 目标目录为 symlink 时 fail-closed，不读/不改/不删外部目标；restore 不覆盖活工件
  （已有 meta 返回 `false`，已有无 meta 目标目录拒绝覆盖），trash 条目内 symlink 在 purge 时只 unlink 自身。
  未知/隐藏/无 meta/符号链接条目在 `listTrash` 与 `scan/list` 中跳过并告警、保留原状；root symlink 让
  `store.list` 抛稳定存储错误、`library.list/latest/trash` 等返回 `artifacts/failed` 信封（不泄漏外部正文）。
  **已知条目的 `meta.json`/`notes.json` 或其它被读取的已知文件是 symlink/非普通文件时，`list`/`listTrash`/`read`
  fail-closed 抛存储错误（library/工具信封为 `artifacts/failed`），不再静默跳过或跟随——有意的安全取舍。**
  越界 id 仍是 `artifacts/invalid`。library 与 `artifact` 工具共用安全错误映射：`ArtifactError` 保留契约
  code/reason；`ArtifactsStorageError`、真实文件系统错误（`EACCES`/`ENOSPC`/`EIO`）与其它非 `ArtifactError`
  一律映射 `artifacts/failed`，message/error 不含本机绝对路径或内部存储 code（EACCES 回归用含绝对路径的
  伪造 fs 错误验证，storage symlink 回归用真实 symlink root 验证；无 `.code` 且 message 含路径的 Error
  与原始字符串都回落到固定文案 `artifact operation failed`，不返回原 message；工具自身的校验错误
  （图片 base64、分享弱口令）改为 `ArtifactError` 以保留既有契约文案）。
  导出/分享（明文/加密 HTML）只读取私有数据并由客户端产生外部文件，
  现有 `share`/`encrypted-share` 测试在本套件内通过，插件不 chmod 导出物。
- **并发**：并发 `initializePrivateStorage`、`ensurePrivateAreaDir` 与多个首次写（不同 id）全部成功且不丢数据，
  目录 `0700`/文件 `0600`；同一目标并发独占发布一个成功、一个拿到真实 `EEXIST`，最终字节是赢家的完整内容。
- **源码守卫（POSIX/Windows 都跑，不 skip）**：`ArtifactsService` 构造器在 `this.dataRoot = resolveDataRoot(...)`
  之后、创建 store 之前设置 `this.privateStorageReady = initializePrivateStorage(this.dataRoot, this.logger)`；
  `store.js` 与 `artifact-storage-io.js` 不直接 import `node:fs`；`artifact-storage-io.js` 经
  `private-storage.js` 的守卫方法读写/发布/搬移/删除；守卫用 canonical `writeFileAtomic`/`writeJsonAtomic`
  的 `mode` 并含 `O_CREAT|O_EXCL|O_NOFOLLOW`；读/stat 的预打开 `inspectFileTarget`、布局识别
  `hasKnownArtifactLayout`、canonical 根检查 `canonicalPath` 以及 library/tool 共用 `describeArtifactFailure`
  均在源码守卫中核对；危险根行为回归只在临时 fake HOME 上调用初始化（真实 home 只做纯函数拒绝断言，
  不创建/不改真实 home）；`lib/` 非 `fs-atomic.js` 文件不出现 `.tmp` 字面量（ARCH010）。

### 实跑结果（2026-12-31）

- `node --test packages/artifacts/test/private-storage-permissions.test.js`：**17 pass / 0 fail**。
- `node --test packages/artifacts/test/*.test.js`：**175 pass / 0 fail**（原 158 + 17 新回归）。
- `pnpm verify`：**通过**（EXIT=0；lint / typecheck / check / check:docs / check:public / 全量单测；artifacts 包自动发现 175 pass / 0 fail）。
- `node scripts/check-architecture.mjs`：**731 个源文件，0 error**。
- `node scripts/test-counts-report.mjs`：**352 文件 / 3,147 用例**（artifacts：21 文件 / 175 用例）。
- `node --test scripts/test/audit-numbers-freshness.test.js scripts/test/docs-module-inventory.test.js`：**5 pass / 0 fail**。
- `pnpm smoke:artifacts`：**18 PASS / 0 SKIP / 0 FAIL**（临时 `DSH_HOME` + 真实宿主 + ego-browser；未触碰 live profile）。
- `pnpm smoke:artifacts-desktop` **未运行**：需要运行中的桌面 CDP 端点，按任务要求不触碰 live 桌面/profile。

### 边界与已知限制

- POSIX 上强制并断言全套守卫/权限位；Windows 上权限位不强制，权限/符号链接行为测试整组跳过，源码守卫不 skip。
  预打开 lstat 检查跨平台生效，但 Windows 缺少 POSIX `O_NOFOLLOW`/fd 竞态保护，检查后被换入的最终组件
  符号链接仍可能被跟随（已知限制）。
- 迁移只覆盖可识别条目：根、安全单段名字 + 真实目录 + 至少一个已知插件文件布局的条目、其中
  `meta.json`/`notes.json`/`vN.<ext>` 及可识别临时残留；无已知布局的顶层目录、普通文件、未知 symlink/特殊文件、
  不可读目录（`EACCES`/`EPERM`）、未知嵌套条目与硬链接不改权限且不使初始化失败（其它 `readdir` 严重错误
  仍 fail-closed）。已识别条目内的已知路径不安全时迁移会 `warn` 并返回 `false`
  （安全前缀可能已收紧、后续满足布局的条目可能尚未处理；不阻断服务注册，后续读写守卫仍 fail-closed）。
- 原子写沿用 canonical `fs-atomic.js`（临时文件按进程 umask 创建、`chmod 0600` 后 `rename`），
  不修改 canonical 块；临时文件在极短窗口内可能按 umask 可读（由插件根 `0700` 保护）。
- 路径级守卫防预先放置/非并发 symlink；不防同一用户进程并发替换父目录/文件
  （`lstat`→`open`/`unlink`/`rename`/`readdir` 之间），`0700` 根目录是防其他用户的边界。
- `list`/`listTrash`/`read` 对已知条目的 symlink/非普通文件 fail-closed 是有意取舍（不再当未知跳过）；
  未知条目（含无 meta 的真实目录、隐藏项、顶层 symlink）仍告警跳过并保留原状。
- `dataRoot` 允许为共享目录或符号链接路径（只守卫其 `artifacts/` 与 `artifacts-trash/`，绝不 chmod 公共根/父目录）；
  危险根同时做词法与 canonical 检查；导出/下载的分享文件位于插件目录外，不由本插件设置权限。
- 本轮未对真实 live `~/.dsh/artifacts` 跑迁移演练（任务要求不触碰真实数据）；迁移逻辑只在临时目录回归中验证。
