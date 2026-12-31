# @kangyishuai/dsh-artifacts

## 0.6.1

### Patch Changes

- [#609](https://github.com/kangyishuai/dsh-plugins/pull/609) [`16336da`](https://github.com/kangyishuai/dsh-plugins/commit/16336dad877ea8f08918c9e95aa80f691ed91978) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Harden artifacts private storage on POSIX: `<dataRoot>/artifacts` and an existing `<dataRoot>/artifacts-trash` are tightened to `0700`, and plugin-owned files (`meta.json`, `notes.json`, `vN.<ext>`, plus recognizable atomic-write temp leftovers) to `0600` for entries recognized by a safe single-segment name, a real directory, and at least one known plugin file layout. Activation migration is permission-only and idempotent; unknown top-level entries (including non-dot directories without a known layout, regular files, symlinks, and special files), directories whose layout cannot be read (`readdir` `EACCES`/`EPERM`), unknown children and hard-linked files are warned about/skipped or left untouched (other read errors still fail closed), while a known file that is a symlink or non-regular inside a recognized entry fails closed (warning + `false`, without blocking activation; a safe prefix may already have been tightened). The shared `dataRoot` (which may be a symlink path holding other plugins' files) and its parents are never chmod'ed, and dangerous plugin roots are rejected both lexically and after canonicalizing the nearest existing ancestor, so a `dataRoot` symlink pointing at home/root or colliding with the public DSH root cannot create or tighten those directories. Every private read/write/atomic write/exclusive publish/move/delete now goes through symlink-safe guards that refuse symlinks, non-regular files, hard-linked write targets, and out-of-root paths while preserving version `O_EXCL` claims and trash/restore semantics; final-component reads/stats are also lstat-checked before open cross-platform (POSIX additionally uses `O_NOFOLLOW`/fd checks). Library envelopes and the `artifact` tool map every non-`ArtifactError` failure (including `EACCES`/`ENOSPC`/`EIO` and storage guard errors) to `artifacts/failed` with a generic message containing no local absolute path or internal storage code (errors without `.code`, including raw strings, use the fixed `artifact operation failed` fallback); known entries whose `meta.json`/`notes.json` or other read file is a symlink/non-regular now make `list`/`listTrash`/`read` fail closed instead of being silently skipped or followed. Exported/downloaded share files stay outside the plugin directories and are never chmod'ed.

## 0.6.0

### Minor Changes

- [#506](https://github.com/kangyishuai/dsh-plugins/pull/506) [`5230692`](https://github.com/kangyishuai/dsh-plugins/commit/523069263ef4cb74ae32a9e5e2d07f7b427f13e0) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 界面小改进：
  - **搜索无结果不再说「还没有工件」**：区分「没有匹配「{query}」的工件」并给「清除搜索」按钮；
  - **回收站空态加引导**：说明删除的工件会先放这里（可恢复 / 可彻底删除）；
  - **分享结果可一键复制解密片段**（`#k=…`，剪贴板不可用时退回选区复制），复制结果有提示。
  无契约变化。

## 0.5.1

### Patch Changes

- [#501](https://github.com/kangyishuai/dsh-plugins/pull/501) [`b46f6fb`](https://github.com/kangyishuai/dsh-plugins/commit/b46f6fb337618d370f5dd2056cd441e5364ea228) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 统一字节数 / token 数的显示格式（B-8，ADR 0032）：按 1024/1000 进档，缩放后 <阈值保留一位小数并去掉 `.0`（如 `1 MB` 而不是 `1.0 MiB`）、≥阈值取整，`999.5` 进位，非法值统一为 `0 B` / `0`。此前各包单位名（KB vs KiB）与精度不一致。

## 0.5.0

### Minor Changes

- [`93b512d`](https://github.com/kangyishuai/dsh-plugins/commit/93b512d4e027dfdedb5dd690bc1eb8f9eec6f7ad) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 面板打磨：回收站支持**批量选择**（全选/恢复选中/删除选中，删除仍是两步确认 + dryRun 影响面）；加密分享的**口令强度提示**（弱/中/强，纯本地判定）。同时把工件库视图拆进 `lib/client.library.js` chunk（ADR 0030），client.js 从 1999 行降到 ~1600，为后续 UI 腾出行数预算。

## 0.4.1

### Patch Changes

- [#479](https://github.com/kangyishuai/dsh-plugins/pull/479) [`5e61d4d`](https://github.com/kangyishuai/dsh-plugins/commit/5e61d4d44c882f89b382f309b4a5b3012ccc0ba4) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 恢复的页签指向**已删除**的工件时，回落到库视图并清掉 localStorage 里的死 id（以前会停在"not found"错误态，且每次都重复尝试）。显式带 `params.id` 打开的页签仍然显示错误，不会被静默切走。

## 0.4.0

### Minor Changes

- [#475](https://github.com/kangyishuai/dsh-plugins/pull/475) [`036db6d`](https://github.com/kangyishuai/dsh-plugins/commit/036db6d63731b4d5bd83836eb6bf8784f52e00b5) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 界面双语（中/英）：库视图、面板头部、版本比较 / 批注 / 加密分享三个浮层、回收站与行摘要的文案全部走 `ctx.locale` 字典（72 个键，zh/en 键集一致）。宿主没注入 locale 时回退中文，旧宿主行为不变。新增两条守卫：组件区禁止硬编码中文、zh/en 键集 parity。

## 0.3.0

### Minor Changes

- [#471](https://github.com/kangyishuai/dsh-plugins/pull/471) [`d8297f6`](https://github.com/kangyishuai/dsh-plugins/commit/d8297f6307adbb7d772bffdcf709079ab48b3267) Thanks [@kangyishuai](https://github.com/kangyishuai)! - v0.3 第一步：新增 `artifacts/diff` —— 比较同一工件的两版文本，返回**有界**差异（`hunks` 带上下文行、`added`/`removed` 为全文口径、超限显式 `truncated`）。只支持文本类型，二进制给 `artifacts/unsupported`；契约方法表（§8.3）与单测同步。
  
  同批还有 `artifacts/annotate`（v0.3 批注）：给某一版留一句话，单条 ≤500 字、单工件 ≤100 条，存 `notes.json`（与 meta 分离，损坏不覆盖）；`artifacts/latest` 附带 `notes` 摘要。
  
  以及 `artifacts/share`（v0.3 加密分享）：把某一版导出成**自包含加密 HTML**（AES-256-GCM；口令模式 PBKDF2 600k 次、链接模式密钥放 URL fragment），失败统一报「无法解密」不给预言机。README 须写明它是「传输层信封」而非访问控制。
  
  顺带把两条 backlog 收掉：`latest` 在 `since === 最新版` 时只读 meta（不再读整版正文）；封面响应带 `ETag`，`If-None-Match` 命中回 304。
  
  **契约升级 `artifacts/3`**：`list` 默认只回前 200 条（上限 1000），响应新增 `limit` / `hasMore`；库视图在还有更多时给出提示。加可选字段本可不动契约号，但默认语义变了，所以显式 +1 让调用方能探测。

## 0.2.5

### Patch Changes

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：摘掉**未使用的 locale 注入** —— 客户端 `exports.inject` 与 `package.json` 的
  `dsh.client.inject` 里都声明了对 `@deepseek-ai/dsh-client-locale` 的依赖，但客户端一次都没用过
  （界面文案目前全内联）。声明虚假依赖会让加载图与「这个插件需要什么」的判断失真。
  界面双语的迁移（108 处文案）记为待决策项 B-6。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：工件元数据的**纯函数层**（类型/扩展名/MIME 判定、meta 规整、字节统计、
  归属、筛选、写入载荷解码，共 19 个函数）从 `store.js` 搬进 `lib/artifact-meta.js`，
  只依赖零依赖内核 `artifact-types.js`。`store.js` 1,068 → 647 行，只留有状态部分（写队列、版本抢占、
  原子发布、回收站）；对外导出面不变，调用方零改动。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（纯增量，无行为变化）：`meta.json` 写入时带上结构版本 `schema: 1`（`META_SCHEMA`）。
  meta 是持久格式——没有版本号时「以后改字段语义」无法安全迁移，旧条目会被新代码按新语义读错。
  读侧 `normalizeMeta` 忽略不认识的字段，所以旧文件照样能读；下一次写入自然升级。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：目录布局收归 `paths.js` —— 新增 `PLUGIN_DIR`、`artifactsDir()`、
  `artifactsTrashDir()`，`store.js` 不再手拼 `artifacts/` 与 `artifacts-trash/`。
  目录名写两处时，改布局漏改一处不会报错，只会让「读 A 目录、写 B 目录」。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：新增 `lib/artifact-types.js` **共享内核**——`ArtifactError`、全部结构 typedef
  与类型常量（`ARTIFACT_KINDS` / `KIND_INFO` / `IMAGE_EXT` / `MAX_BYTES`）搬进一个零依赖模块。
  `store.js` 从内核 import 并保留 re-export，调用方零改动；依赖方向变成
  `artifact-types.js ← store.js`（此前这三样住在 store 里，导致纯函数层无法单独拆出）。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 原子写收敛为跨包统一实现（`lib/fs-atomic.js`，`pnpm check` 逐字节校验），修掉五处并发写互相踩的缺陷：
  
  - **固定临时文件名的并发写会互相截断/覆盖**：session-delete 的 journal / receipts / 偏好、
    next-step 设置、projects 的 store、advisor 的设置文件都改成唯一临时名（pid + 进程内序号 + 随机后缀）。
  - **回收站条目 meta 之前是裸写**：崩溃会留下「有数据但没 meta」的条目，只能进 unknown；改为原子写。
  - **删掉 `<trash>/.history`**：只写不读（恢复动作本身已进 audit 日志），升级前的旧文件不受影响。
  - 落盘 JSON 统一为「两空格缩进 + 结尾换行」；`projects` 的元数据仍是紧凑 JSON（体积/耗时考虑），
    只是换成了原子写原语。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 数据根解析收敛为跨包统一实现（`lib/paths.js`，逐字节副本由 `pnpm check` 校验），修正三处行为：
  
  - **永远返回绝对路径**：配置或 `$DSH_HOME` 为相对路径、或 `HOME` 缺失时，此前会返回相对路径或 `.dsh`，上层 `join()` 把数据写到进程当前目录；现在统一按进程 CWD 解析成绝对路径，`HOME` 缺失时用 `os.homedir()` 兜底。
  - **session-rewind 包内两处解析合一**：`service.js` 与文件引擎此前一个 `resolve` 一个不 `resolve`，同一份配置可能指向两个位置。
  - **casefile 探测 REA 版本**：两个候选路径（`$DSH_HOME`、`~/.dsh`）本来就是同一个概念，收成「数据根下的 `cordis.patch.yml`」一处。
  
  `config.dataRoot` 的既有语义保持不变（projects / casefile 里它仍然指插件自己的数据目录，README 已承诺）。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：收窄没有调用方的导出（advisor 7 个、artifacts 2 个），并新增
  `scripts/test/export-surface.test.js` 守住「`lib/` 的导出必须真的有人用」。
  `export` 会掩盖死代码（TS 的 `noUnusedLocals` 对导出符号不生效）——本轮收尾后全仓此类导出为 0。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 设置/偏好的「读 → 合并 → 写」改为进程内按文件串行（`serializeByPath`，随原子写规范副本一起分发）：
  
  - 此前同一个设置文件被两处并发保存时（设置页 + 命令、两个面板同时改），后写的会把先写的字段吞掉。
    受影响：advisor 设置、btw 设置、next-step 设置、session-delete 界面偏好。
  - 单纯整份替换不需要排队（原子写本身是原子的），只有读-改-写需要。

## 0.2.4

### Patch Changes

- [#403](https://github.com/kangyishuai/dsh-plugins/pull/403) [`c90356f`](https://github.com/kangyishuai/dsh-plugins/commit/c90356f038cd00ba3f263e5605647f1c368be4fa) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 复审 P3 backlog 收尾（三条低风险、可验证项）：
  
  - **artifacts**：右栏工件库空态不再只报「还没有工件。」，补一行解释「工件是什么、怎么让 AI 用 `artifact` 工具发布一个」（`data-dsh-artifact-empty-hint`；项目范围同理）。对应 USIM-U1-20 的「空态不解释」部分；入口发现性（右上角图标）归宿主 backlog，页签英文名由本插件 `client.js` 注册、归本插件 i18n 批次。
  - **session-delete**：体检（设置 → 会话回收站 → 维护）新增一条 finding，列出操作日志里**读不出来**（截断/形状不对的 `<id>.json`）与 `writeAtomic` 崩溃残留（`<id>.json.tmp`）的记录；只报告、不自动删除，坏文件仍在原处。此前这些记录连体检都看不见（复审 F4）。
  - **casefile**：「最近打开」与 `session-pointers.json` 落盘改为尽力而为——数据根只读或磁盘写满时只告警，`case_project get` 这类纯读动作不再跟着失败（复审 F6）；指针文件版本高于本插件（降级场景）时按「无指针」处理，不再让所有省略 `projectId` 的工具调用整片失败（复审 F7）。

## 0.2.3

### Patch Changes

- [#380](https://github.com/kangyishuai/dsh-plugins/pull/380) [`483e815`](https://github.com/kangyishuai/dsh-plugins/commit/483e8151a7867aff613bfa967b5cba0fa2787f8d) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 插件身份（U1-01/U1-19）：8 个包在 `locale/en.json`、`locale/zh.json` 根对象新增 `meta.title` / `meta.description`（英文短描述 + `scripts/index-meta.json` 的中文描述），并用 `"./locale/*.json": "./locale/*.json"` 通配把 locale 目录加进 `exports`（宿主经 Node 解析器读 locale，通配能覆盖未来新增语言，漏文件会让整套 meta/icon 丢失），让「插件 → 已安装」不再只显示 npm 包名 + 英文长描述；每个包新增自绘 `icon.svg`（36×36、透明背景、无文字），在 `package.json` 顶层 `icon` 声明并加入 `files`，8 个插件的图标互不相同。`scripts/check-plugins.mjs` 新增对应机械检查（exports 通配/覆盖、locale 身份与索引源一致、icon 存在/白名单/体积/文件头）。已在 DSH 0.2.2-rc.5 隔离桌面实例实测（暗色主题、中文界面），并用真实 `readPluginMeta()` 复核 8/8 无 error。

## 0.2.2

### Patch Changes

- [#360](https://github.com/kangyishuai/dsh-plugins/pull/360) [`897c3c7`](https://github.com/kangyishuai/dsh-plugins/commit/897c3c734ee72c85001b7dfb16797b1ceafebb90) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 修复 artifacts 审计修复批次（P1 并发完整性 + P2 时间线 + P3 安全/路由硬化），契约方法集与错误码不变。
  
  - **并发写不再静默损坏（AUD-ARTIFACTS-02，P1）**：版本文件改为唯一临时名 + 用 `O_EXCL` 独占创建 `vN.<ext>` 抢占版本号，同一 id 的写路径（append/archive/remove/restore/purge）在**同一进程内**串行化；同一 id 的并发 `append` 各拿各的版本，不再互相覆盖或用同一个 `.tmp` 写坏内容。`read()` 现在核对 `meta.json` 记录的 `bytes` / `sha256`：不一致（含版本文件缺失）时报 `artifacts/failed` + 可选细分原因 `reason: "corrupt-version"`，HTTP 路由回 `500 artifact version corrupted`，绝不把坏内容当最新版送出。旧 meta 没有可核对摘要时按只读处理，不误判。跨进程只保证字节不被覆盖，`meta.json` 仍是最后写者赢（已知边界，见 README）。
  - **时间线行支持中文 id（AUD-ARTIFACTS-01，P2）**：id 解析从 ASCII 正则改为「行首 `artifact ` 到 ` · `」切片 + 与 id 生成同源的边界校验，`q3-报告-2026` 这类保留中文的 id 能正确显示并打开（修复前显示「（未识别 id）」、按钮打开的是工件库）。`list` / `read` 调用保留一行紧凑中性行（`Artifact 列表 · 3 项` / `Artifact 读取 · <id> [vN]`，失败时 `失败 · …`），不再返回空：宿主 `tool.call.toolview` 是 keyed 替换点，返回空会让整张工具卡（含失败信封）在时间线消失。中性行没有预览按钮，也不发 RPC。
  - **面板预览硬化（AUD-ARTIFACTS-03，P3）**：html iframe 改为**完全沙箱**（`sandbox=""`，去掉 `allow-scripts`），并在**任何产物字节之前**（DOCTYPE 之后或文档开头）注入文档级 CSP：`default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'`。脚本不可能执行；即使产物在注释/属性/脚本字符串里伪造 `<head` 也无法让 CSP 失效。内联样式与 `data:` 图片照常显示（无脚本时 `blob:` 不可达）。HTTP 路由的 CSP 保持不变。
  - **路由错误语义（AUD-ARTIFACTS-04 / 05，P3）**：畸形百分号编码的 id → `400`（修复前是 `500` 且把内部错误文本写进响应体）；`?v=` 存在但不是**规范**正整数（前导零 / 小数点 / 空白也算）→ `400`（修复前静默回落最新版）；其它内部错误 500 只回通用文案。
  - **崩溃残骸行（AUD-ARTIFACTS-07，P3）**：`create()` 改为先落 v1 再写 meta；`scan()` / `list()` 跳过 `latest === 0` 且没有版本的残骸目录并告警，旧数据里已经产生的残骸也不再出现在列表里。
  - **破坏性操作的影响面体积（AUD-ARTIFACTS-08，P3）**：`archive` / `remove` / `restore` / `purge` 返回的 `bytes` 改为**所有版本体积之和**（即"实际会移动/删除的字节"，与 `totalBytes` 同口径），不再只算最新版；行与 `summary` 的 `bytes` 仍是最新版口径。这是一处语义修正（0.2.x 补丁级），原本按"最新版"理解 `remove.bytes` 的调用方请改用行/`summary` 的 `bytes`。
  - **复审 F6 / F7 / F12 / F13 顺带修复**：`latest.versionSource` 改为按版本号查记录（跳号时不再静默丢来源）；`purge` 与 `restore` 共用同一把回收站条目锁（并发"恢复 + 清空"不会双成功或撞 ENOENT）；`scripts/smoke-artifacts.mjs` 补一条"srcDoc 含 CSP、sandbox 无 allow-scripts"断言（本批未运行，冒烟计数 11 → 12）；`exports.__test` 注明只测试用、生产无副作用。
  - **接口新增可选字段**：失败信封里的 `reason`（目前只有 `"corrupt-version"`），属于 §8.6 允许的可选附加字段，按 `code` 降级的既有调用方无需改动。

- [#376](https://github.com/kangyishuai/dsh-plugins/pull/376) [`7445d66`](https://github.com/kangyishuai/dsh-plugins/commit/7445d665a7d050eb744c31f79247afdad355b521) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 工件库的类型筛选行允许换行（`flexWrap`）：窄窗口/窄右栏（如 1280 宽桌面窗口）下「全部/html/markdown/json/csv/image」不再被推出视口，刷新/搜索仍可用（USIM-U3-12）。

## 0.2.1

### Patch Changes

- [#331](https://github.com/kangyishuai/dsh-plugins/pull/331) [`6031d9a`](https://github.com/kangyishuai/dsh-plugins/commit/6031d9a645b1dee05208aa6c61bee276dc834683) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 产物面板补可访问性：搜索框 `aria-label`、类型筛选按钮 `aria-pressed`（选中态现在可被读屏读出）。

## 0.2.0

### Minor Changes

- [#319](https://github.com/kangyishuai/dsh-plugins/pull/319) [`d194ed4`](https://github.com/kangyishuai/dsh-plugins/commit/d194ed4cedb27987517e23bbbbb638394b248132) Thanks [@kangyishuai](https://github.com/kangyishuai)! - feat(artifacts): library 0.2 — attribution + provenance, five kinds, filtering/metering, cascade cleanup, cross-plugin contract
  
  - **Attribution & provenance.** `meta.json` gains optional `projectId` / `sessionId` / `threadId` and a `source` block (`sessionId` + `toolCallId`); the `artifact` tool derives `sessionId` / `toolCallId` from the tool-call context and writes the creator on the artifact plus each version's own source. Older `meta.json` files without these fields keep working unchanged (read as HTML, no owner).
  - **`artifacts/list` filters.** `{ projectId, sessionId, threadId, kind, title, since, until, includeArchived, onlyArchived, limit }`, conditions AND-ed; no arguments still means "everything". It also returns `summary: { count, bytes, byProject[] }` for storage metering.
  - **Five kinds.** `html` (default) plus `markdown` / `json` / `csv` / `image`, stored as `vN.<ext>`; images are accepted as a `data:` URL or bare base64, stored as raw bytes, and served with the matching MIME type (no UTF-8 round-trip). The 2 MiB limit and tmp+rename write are unchanged; `latest` / list rows / covers all carry `kind`.
  - **Cascade cleanup following ADR 0002.** New Remotes `archive`, `remove`, `restore`, `trash`, `purge`: `remove` moves artifacts to `artifacts-trash/` instead of deleting them, every call supports `dryRun: true` to report count/bytes/ids first, and archived artifacts stay readable but refuse new versions.
  - **Stable cross-plugin contract.** New `artifacts/version` probe and `artifacts/2` contract documented in `docs/plugin-conventions.md` §8 (method names, parameter schemas, row shape, error codes, `ctx.get("artifacts")` / `rpc.call("/api", "artifacts/list", …)` entry points, degradation checklist). Other plugins must not read this plugin's storage directory.
  - **Sidebar library.** The `artifact` tab now renders a list view (thumbnail, title, kind, version, size, project, time) with a count/size summary, title search and kind filters; it accepts a `projectId` parameter so a project page can open "this project's artifacts" instead of the global grid.

## 0.1.0

### Minor Changes

- [#147](https://github.com/kangyishuai/dsh-plugins/pull/147) [`d4a3e95`](https://github.com/kangyishuai/dsh-plugins/commit/d4a3e9570d6ccd244fd653f9466c93915e7302fa) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Initial release: local artifact pages for DSH sessions. One `artifact` tool publishes a self-contained HTML page (publish / append / list / read), the timeline keeps a compact summary row, and the latest version refreshes in place inside a sandboxed right-sidebar panel. Every save is a version file under the DSH data root; a generated SVG cover grid lists them. Nothing is uploaded, and `/artifacts/<id>` serves one version behind the host connection check.
