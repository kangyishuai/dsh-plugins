# @kangyishuai/dsh-artifacts

> 给 DSH 会话加"本地工件页"：模型发布一个自包含 HTML 页面，时间线只留一行摘要，右栏面板原地刷新最新版本。

[English](./README.md)

非官方 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 插件，与 DeepSeek 官方无关。

> **当前状态：机制已验证，库能力已在 web + 桌面验证。** 预览与版本这些行为在临时 `DSH_HOME` 的真实 `dsh --profile web` 上实测过；库能力（项目归属、多类型、过滤、级联清理、跨插件契约）由单测、`pnpm smoke:artifacts`（web）与桌面只读回归（`pnpm gate artifacts`）共同覆盖。验证范围见兼容性表。

## 它做什么

在 DSH 0.3.0-rc.5 中，请用**标准模式**让模型调用 `artifact`。聊天模式不向模型提供这个工具。

- **一个工具、四个动词。** `artifact` 工具的 `action` 为 `publish`（新工件）、`append`（同一 id 追加版本）、`list`、`read`。正文走 `content`（HTML 也可以用旧参数 `html`），存在 DSH 数据根下，**不上传任何地方**。
- **五种类型、一个库。** `kind` = `html`（默认）/ `markdown` / `json` / `csv` / `image`。文本类型按 UTF-8 落盘、在面板里用 `<pre>` 预览；图片（PNG / JPEG / GIF / WebP / SVG）用 `data:` URL 或裸 base64 传入，按原始字节落盘，经只读路由用 `<img>` 预览。列表行都带 `kind`。
- **归属与来源可追溯。** 每个工件记录调用方给的 `projectId` / `threadId`，以及从工具上下文推导的 `sessionId` / `toolCallId`：`meta.json` 记首次产生它的那次调用，每个版本另记自己的来源，所以能回答"这一版是哪次线程跑出来的"。
- **查询与计量。** `artifacts/list` 支持按项目、会话、线程、类型、标题子串与时间窗过滤（条件 AND），并返回 `summary`：条数、字节、以及按项目的汇总。
- **时间线只放摘要行。** `publish` / `append` 调用渲染成 `Artifact <id> 类型 最新 vN [打开预览]`（`tool.call.toolview` keyed slot），正文不进会话日志；id 保留标题里的非 ASCII 字符（如 `q3-报告-2026`）。`list` / `read` 调用保留一行紧凑中性行（`Artifact 列表 · 3 项` / `Artifact 读取 · <id> [vN]`，失败时 `失败 · …`）：keyed `tool.call.toolview` 是**替换点**，返回空会让整张卡消失。中性行没有预览按钮，也不发 RPC。
- **库是列表，不再只有封面网格。** 没有选中工件时：每行一张生成的 SVG 封面（`GET /artifacts/<id>/cover.svg`）当缩略图，加标题 / 类型 / 版本 / 体积 / 项目 / 时间；顶部有 `n 条 · X KB` 汇总、标题搜索框与类型过滤（搜索无结果时给「清除搜索」按钮）。页面还接受 `projectId` 参数——别的插件可以打开"本项目的产物"而不是全局库。
- **右栏实时面板。** `artifact` 页签类型渲染最新版：html 用**完全沙箱**的 iframe（`sandbox=""`，不含 `allow-scripts` / `allow-same-origin`），文本用 `<pre>`，图片用 `<img>`；轮询宿主 Remote `artifacts/latest`，新版本只替换同一个 iframe 的 `srcDoc`，**不重建 iframe**。渲染前把文档级 CSP 注入到**文档最前面**（DOCTYPE 之后、任何产物字节之前）：`default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'`。因此产物脚本不能执行，自动请求/导航（图片、字体、fetch、表单、`<base>`、meta refresh）被拦；用户点 `<a href>` 仍会让预览 iframe 自导航，但它在不透明源里、碰不到宿主页面。内联样式与 `data:` 图片照常显示；HTTP 路由保持自己的 CSP。
- **旧行指向最新版。** 每一行都按 artifact id 打开面板，面板永远读最新版本——所以 v1 时创建的行，在页面更新到 v3 后打开就是 v3。
- **级联清理按 ADR 0002 来。** `artifacts/remove` 移进 `artifacts-trash/`（不是裸 `rm -rf`），`artifacts/restore` 能恢复，`artifacts/purge` 才是显式硬删；`artifacts/archive` 把工件标成只读（版本文件保留、拒绝追加）。每个破坏性调用都支持 `dryRun: true` 先报影响面（条数 / 字节 / ids）——这里的 `bytes` 是**实际会被移动/删除的所有版本之和**（行里的 `bytes` 仍是最新版口径，`totalBytes` 才是含历史的占用）。
- **只读 URL。** `GET /artifacts/<id>[?v=N][&download=1]` 在宿主连接鉴权之后返回某个版本，带 `Content-Security-Policy`、`nosniff`、`no-store`；`download=1` 变成附件下载。坏 URL 不会被猜着兜底：畸形百分号编码的 id、或不是**规范**正整数（有前导零 / 小数点 / 空白）的 `?v=` 一律 `400`；版本字节与 `meta.json` 声明不符时返回 `500 artifact version corrupted`，而不是把坏正文送出去。

## 给其它插件用的库接口

`artifacts` 同时是一个服务：别的插件通过**带版本的 Remote 契约**读产物，而不是去读本插件的存储目录。

- host 半：`ctx.get("artifacts")` → 返回 `undefined` 就是"没装"（降级并明示，别把空列表当成"没有产物"），然后调 `list` / `latest` / `version` 等；
- client 半：`ctx.connection.rpc.call("/api", "artifacts/list", { args: { request: { projectId } } })`；
- 先调用 `artifacts/version` 核对契约。当前版本为 `artifacts/3`。`list` 默认最多返回 200 条，`hasMore` 表示还有未返回的工件，`summary` 只统计本次返回的条目。

方法名、参数 schema、行形状、错误码与降级清单见 [docs/plugin-conventions.md §8](../../docs/plugin-conventions.md#8-跨插件调用契约remote-api)。

## 安装

```bash
dsh plugin --profile desktop add @kangyishuai/dsh-artifacts
```

装完重启 DSH 桌面版。web profile 用 `dsh plugin --profile web add @kangyishuai/dsh-artifacts`，然后刷新页面。

## 副作用与风险

- **会写文件。** 每个工件一个目录 `<数据根>/artifacts/<id>/`，内含 `meta.json` 与每个版本一个 `vN.html`。数据根依次取 `config.dataRoot` → `$DSH_HOME` → `~/.dsh`。删目录即删工件；id 带随机后缀，删掉的 id 不会被复用。
- **私有存储权限（0.6.1，POSIX）。** 激活时把 `<dataRoot>/artifacts/` 收紧为 `0700`（缺失则创建），已存在的 `<dataRoot>/artifacts-trash/` 收紧为 `0700`（激活时不主动创建）。顶层项只有在同时满足「安全单段名字 + 真实目录 + 目录内至少一个已知插件文件布局（`meta.json`、`notes.json`、`vN.<ext>` 或可识别的原子写临时残留；只看名字，不读内容/JSON）」时才视为已知 artifact/trash 条目。已知条目收紧为 `0700`，其中已知文件 `0600`；`<id>.<base36>` 回收站键同样覆盖。迁移只改权限、不改内容，可重复执行。未知顶层项——包括没有已知布局的非点目录、普通文件、符号链接与特殊文件——只告警/跳过、不触碰，绝不让初始化失败；因 `readdir` 返回 `EACCES`/`EPERM` 而无法判定布局的目录同样告警跳过（不 chmod、不递归；其它读取错误仍 fail-closed），未知子项与硬链接同样不触碰，未知目录不递归进入。已识别条目内，已知文件若是符号链接或非普通文件则 fail-closed（`initializePrivateStorage` warn 并返回 `false`，不阻断激活；安全前缀可能已被收紧）。公共 `dataRoot`（即使它是共享目录或符号链接路径、含其它插件/用户文件）及其父目录绝不 chmod，只守卫插件自己的 `artifacts/` 与 `artifacts-trash/` 两棵目录树。危险插件根（文件系统根、home、公共 DSH 根、`~/.dsh`，或直接位于根/home 下的目录）同时做词法与 canonical（最近存在祖先 realpath 后拼回剩余段）两套拒绝，因此 `dataRoot` 符号链接指向 home/根（或指向使 `<link>/artifacts` 撞上公共 DSH 根的父目录）时会在创建/收紧任何东西前被拒绝。每次私有读取/写入/原子写/版本独占发布/搬移/删除都会再次守卫：符号链接、非普通文件、越界路径与硬链接写目标一律 fail-closed（硬链接只读允许且不改 inode；删除/搬移不跟随链接，内部符号链接只 unlink 链接自身）。版本号仍保持 `O_EXCL`/`EEXIST` 抢占重试语义。POSIX 上强制并断言全套守卫（`O_NOFOLLOW` 打开、fd 复查、`fchmod`）与权限位；Windows 上不强制权限位，权限/符号链接行为测试整组跳过（源码守卫测试照常运行），预打开 lstat 检查跨平台照常运行，但缺少 POSIX 的 `O_NOFOLLOW`/fd 竞态保护，检查后被换入的最终组件符号链接仍可能被跟随。canonical 原子写临时文件按进程 umask 创建、`chmod 0600` 后才 rename，因此可能在 `0700` 插件目录内短暂可读。导出/下载的明文或加密 HTML 分享文件由客户端或用户动作产生，位于插件目录之外，本插件绝不 chmod。
- **错误映射与列表 fail-closed。** library 信封与 `artifact` 工具保留 `ArtifactError` 的契约 code/reason；其它所有失败（含 `EACCES`/`ENOSPC`/`EIO` 以及私有存储守卫的 symlink/硬链接/越界等错误）统一映射为 `artifacts/failed`，message 使用不含本机绝对路径或内部存储 code 的通用说明。没有 `.code` 的错误（包括原始字符串）使用固定文案 `artifact operation failed`，不返回原始文本；带 `.code` 的文件系统错误只保留该错误码。已知条目的 `meta.json`/`notes.json`（或其它被读取的已知文件）是符号链接或非普通文件时，`list`/`listTrash`/`read` 会以存储错误 fail-closed（library/工具返回 `artifacts/failed`），不再静默跳过或跟随；未知条目仍会告警跳过。这是有意的安全取舍。
- **写入抗崩溃、抗并发（限同一进程）。** 每个版本先写唯一临时文件，再用独占（`O_EXCL`）的 `vN.<ext>` 抢版本号——同一 id 的并发 `append` 各拿各的版本，不会互相覆盖；崩溃后列表会跳过没有版本的残骸工件。`read()` 会核对 meta 里记录的字节数与 SHA-256，损坏的版本直接报错（`artifacts/failed`，`reason: "corrupt-version"`），绝不把坏内容当正常版本返回。两个 DSH 进程共享同一数据根时，版本**字节**仍不会互相覆盖（独占抢占跨进程成立），但 `meta.json` 只在单进程内串行——最后写入者可能把另一个进程的版本记录从列表里挤掉。
- **注册一条 HTTP 路由。** 宿主 web server 上的 `/artifacts/`：拒绝未认证请求、只接受 `GET`/`HEAD`、不提供目录列表。
- **会渲染模型写的 markup。** 预览 iframe **完全沙箱**（`sandbox=""`，不含 `allow-scripts` / `allow-same-origin`），页面脚本**不会执行**：沙箱本身禁止执行，面板还在任何产物字节之前注入文档级 CSP，路由同样发 `default-src 'none'` 且只允许内联样式。工件内容按不可信数据处理，和模型的其它输出一样。
- **无外联、无遥测、无 install 脚本。**

## 共享与局域网

工件是**本地**的：URL 是 `http://127.0.0.1:<端口>/artifacts/<id>`，由持有数据的 DSH 宿主提供。本插件不提供"一键局域网共享"，在给出显式开关之前也不会提供——宿主无法只暴露单条路由：

- **桌面版不能绑定局域网地址。** 它的 host 子进程不接受 `--host`，`dsh-app://app/*` 只向 loopback 转发并附带 host cookie。0.2.2-rc.3 实测：`lib/main.js` 里完全没有 `--host` / `--trusted-host` 的处理。
- **`--host` 属于 web profile。** `dsh --profile web --host <局域网 IP>` 只绑定一个具体的本机接口，并且暴露的是**整个 GUI**——所有 `/api` 路由、所有插件路由，以及本插件的 `/artifacts/`。`--public-url` 只改对外广告的地址、不授予任何信任，通配地址会被拒绝。让别人访问之前请自行加 `--trusted-host`、反向代理与 `--tls-cert/--tls-key`，并把它当作你自己的安全决策。

需要给别人看时，优先走这三条：

1. **导出单文件**（默认、最安全）：自包含 HTML，任何渠道都能发。
2. **你自己的静态托管**（GitHub Pages、对象存储、内网 web 服务器）——访问控制与生命周期由你掌握。
3. **本机反向代理**：网络里已有反代时，转发这条 loopback URL。

不要把工件 URL 当作访问控制边界：路由鉴权的是浏览器会话，不是"某个人"。

## 限制

- 每个版本上限 2 MiB（按存储字节数计算）。HTML 页面**不会执行脚本**：只读路由与面板文档 CSP 都禁止（内联样式、`data:` 图片仍可显示；没有脚本时 `blob:` 不可达，opaque 源里的相对 URL 资源也取不到）。markdown / CSV 以 `text/plain` 送出，浏览器直接预览而不是下载。
- 工件的类型在创建时固定：`append` 必须同类型（不同类型会被拒绝，不会悄悄混格式）。
- 面板可见时每秒轮询一次；推送通道属于后续优化。
- 刷新后，若侧栏页签缺少导航参数，插件会尝试打开最近查看的工件。没有可用记录或工件已被删除时，显示工件库。

## 0.3 新增

- **版本比较** —— `artifacts/diff` 比较同一文本工件的两版，返回有界 hunks；面板头部有「比较」按钮。
- **批注** —— 给某一版留一句话（`artifacts/annotate` / `artifacts/notes`），按工件存在 `notes.json`；文件损坏时**不覆盖**。
- **加密分享** —— 把某一版导出成**自包含加密 HTML**（AES-256-GCM；口令模式 PBKDF2 600k，链接模式把 256 位密钥放在 URL fragment）。

> 加密分享是**传输层的信封，不是访问控制**：文件全程不联网，但把文件和钥匙一起给对方就等于没加密。没有撤销、没有按人授权、没有访问日志。

## 双语界面

面板支持中文和英文，跟随 DSH 的语言设置。宿主没有提供语言服务时，面板使用中文。`artifact` 工具描述和 API 字段名使用英文。

## 0.6 新增

- **空态说实话**：搜索没有结果时显示「没有匹配「…」的工件」并给「清除搜索」按钮，不再误报「还没有工件」（中英同步）。
- **回收站空态带引导**：说明删除的工件先放到这里，可恢复或彻底删除。
- **复制解密片段**：链接密钥模式导出后，`#k=…` 片段旁有「复制」按钮（剪贴板 API 不可用时退回选区复制）。
- 0.5.1（同一趟发版）：字节/token 显示格式在全部插件内统一（ADR 0032）——`1 MB` 而非 `1.0 MiB`、`1.2K` 而非 `1.2k`。

## 0.5 新增

- **回收站批量操作**：可全选 / 恢复选中 / 删除选中；删除仍走两步确认并先 dryRun 报影响面（ADR 0002）。
- **加密分享口令强度提示**（弱 / 中 / 强，纯本地判定）。
- 工件库视图拆进 `lib/client.library.js` chunk（ADR 0030）——行为不变，为后续 UI 腾出行数预算。

## 兼容性

| 插件            | 验证过的 DSH                                                                                                                                                                                                                                                                                                                                                                                                                | 说明                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 源码 2026-12-31 | 0.4.0-rc.2 · 未发版私有存储权限硬化（0.6.1）：`artifacts/` 与已存在的 `artifacts-trash/` 为 `0700`，已知插件文件为 `0600`，旧数据就地迁移只改权限不改内容，未知条目/硬链接不触碰；全部私有读写/发布/搬移/删除走符号链接安全守卫。验证：**175 项单测**（新增 17 项）、`pnpm verify` 通过、隔离网页 `pnpm smoke:artifacts` **18 PASS / 0 SKIP / 0 FAIL**；桌面只读冒烟未运行（需要运行中的桌面 CDP 端点，会触碰 live 桌面）。 |
| 0.6.0           | 0.4.0-rc.2                                                                                                                                                                                                                                                                                                                                                                                                                  | 无需改动插件代码。网页冒烟 18 项通过 / 0 项跳过；隔离桌面只读回归 4 项通过 / 0 项跳过。                                                                                                                                                                                                                                                                                                                                           |
| 0.6.0           | 0.4.0-rc.1                                                                                                                                                                                                                                                                                                                                                                                                                  | 无需改动插件代码。网页冒烟 18 项通过 / 0 项跳过；隔离桌面只读回归 4 项通过 / 0 项跳过。                                                                                                                                                                                                                                                                                                                                           |
| 0.6.0           | 0.3.0-rc.5                                                                                                                                                                                                                                                                                                                                                                                                                  | 无需改动插件代码。网页冒烟 18 项通过；桌面只读回归 4 项通过。                                                                                                                                                                                                                                                                                                                                                                     |
| 0.6.0           | 0.3.0-rc.3                                                                                                                                                                                                                                                                                                                                                                                                                  | 用标准模式发布 Markdown，升级后可从项目库打开原来的工件。                                                                                                                                                                                                                                                                                                                                                                         |
| 0.6.0           | 0.3.0-rc.2                                                                                                                                                                                                                                                                                                                                                                                                                  | 从项目页打开 Markdown 工件预览，确认初始焦点在关闭按钮上，按 Esc 可关闭预览。                                                                                                                                                                                                                                                                                                                                                     |
| 0.6.0           | 0.3.0-rc.1                                                                                                                                                                                                                                                                                                                                                                                                                  | 验证了工件库、预览、批注、版本比较、访问控制及项目页联动。                                                                                                                                                                                                                                                                                                                                                                        |
| 0.6.0           | 0.2.2-rc.5                                                                                                                                                                                                                                                                                                                                                                                                                  | 空态改真话（搜索无结果 vs 还没有工件；回收站引导）+ **分享片段一键复制**；0.5.1 统一字节/token 格式（ADR 0032）。验证：**158 单测**、`smoke:artifacts` **18 PASS / 0 FAIL**、`gate:all` 8/8（841s），桌面 profile 里已安装的 0.6.0 只读回归 **4 PASS / 0 FAIL**。                                                                                                                                                                 |
| 0.5.0           | 0.2.2-rc.5                                                                                                                                                                                                                                                                                                                                                                                                                  | 面板打磨：回收站**批量操作**（全选/恢复选中/删除选中，删除仍两步确认 + dryRun 影响面）+ 分享**口令强度提示**；工件库视图拆进 `client.library.js` chunk（ADR 0030）。发布包验证：npm 装进全新 profile → **0 激活失败**；桌面实测 `__dshClientChunks.artifactsLibrary = true` 且库视图由 chunk 渲染。验证：157 项单测、`smoke:artifacts` **18 PASS**、`gate artifacts` 4/4。                                                        |
| 0.4.1           | 0.2.2-rc.5                                                                                                                                                                                                                                                                                                                                                                                                                  | 补丁：恢复的页签若指向**已删除**工件，回落到库视图并清掉死 id（以前停在 `not found` 错误态）；显式带 `params.id` 的页签仍显示错误。验证：156 项单测、`smoke:artifacts` 16 PASS、`gate artifacts` 4/4。                                                                                                                                                                                                                            |
| 0.4.0           | 0.2.2-rc.5                                                                                                                                                                                                                                                                                                                                                                                                                  | **界面双语**（中/英，72 个键经宿主 `locale` 注册；没有 locale 服务时回退中文）。发布包验证：从 npm 装进全新 profile，**0 激活失败**；字典与 `locale.register` 都在，契约仍为 `artifacts/3`。验证：**155 项单测**；`pnpm smoke:artifacts` **16 PASS**；`pnpm gate artifacts` 全绿。                                                                                                                                                |
| 0.3.0           | 0.2.2-rc.5                                                                                                                                                                                                                                                                                                                                                                                                                  | v0.3：**版本比较**（`artifacts/diff`）、**批注**（`artifacts/annotate` / `notes`）、**加密分享**（`artifacts/share`，自包含 AES-256-GCM HTML），以及回收站面板入口；契约升级 **`artifacts/3`**（`list` 默认 200 条、带 `hasMore`）。发布包验证：从 npm 装进全新 profile，**0 激活失败**；`/artifacts/<id>` 200、封面 ETag + 304、匿名 401。验证：**151 项单测**；`pnpm gate artifacts` 全绿 —— web **16 PASS**、桌面 **4 PASS**。 |
| 0.2.4           | 0.2.2-rc.5                                                                                                                                                                                                                                                                                                                                                                                                                  | 本地化元数据/图标；工件库空态补解释（工件是什么、怎么发布）。验证：**101 项单测**；`pnpm gate:all` 全绿 —— web **12 PASS**、桌面 **4 PASS**。                                                                                                                                                                                                                                                                                     |
| 0.2.5           | 0.2.2-rc.5                                                                                                                                                                                                                                                                                                                                                                                                                  | 发布包验证：从 npm 装进全新 profile，**0 激活失败**；`/artifacts/<id>` 200、`/cover.svg` 200、匿名 401。                                                                                                                                                                                                                                                                                                                          |
| 0.0.0           | 0.2.2-rc.3                                                                                                                                                                                                                                                                                                                                                                                                                  | 预览/版本机制                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 0.2.0           | 0.2.2-rc.5                                                                                                                                                                                                                                                                                                                                                                                                                  | `pnpm smoke:artifacts` 10/10（web，临时 `DSH_HOME`）；`pnpm gate artifacts` 全绿——桌面只读回归 **4 PASS**                                                                                                                                                                                                                                                                                                                         |
| 0.2.1           | 0.2.2-rc.5                                                                                                                                                                                                                                                                                                                                                                                                                  | 仅 a11y 补丁：`pnpm smoke:artifacts` **11/11**（web，含搜索 label 与筛选 `aria-pressed` 断言）；`pnpm gate artifacts` 全绿——桌面只读回归 **4 PASS**                                                                                                                                                                                                                                                                               |

## 卸载后残留

- 卸载插件只移除代码；产物留在 `<DSH_HOME>/artifacts/`，删除的工件留在 `<DSH_HOME>/artifacts-trash/`（两者可能保留私有存储迁移设置的 `0700`/`0600` 权限），都会被保留。
- 不再需要时手动删除即可；其它插件不会引用这些文件。导出/下载的分享文件在这两个目录之外，由用户自行保留或删除。

## 许可证

MIT
