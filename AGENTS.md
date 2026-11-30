# AGENTS.md — 在本仓库开发 DSH 插件的工作约定

本文件由 DSH 自动加载（Claude Code 通过 `CLAUDE.md` 引用本文件）。**先读这里，再读 [docs/plugin-conventions.md](docs/plugin-conventions.md)，再读 [docs/architecture/](docs/architecture/README.md)（组成地图 + 机器规则 + 任务池），再读目标版本的 [docs/runtime/](docs/runtime/) 勘察记录。**

## 仓库性质

这是个人开发 DeepSeek Harness (DSH) 插件的**单仓多包**仓库，计划开源。每个 `packages/<name>/` 是一个独立的 npm 包，可以单独 `npm publish`、单独安装进任意 DSH profile。

- 目标运行时：**DSH 桌面版 0.2.2-rc.5**（Electron，profile 目录 `~/.dsh/profiles/desktop`）；旧版本的勘察记录保留在 `docs/runtime/`
- Node：开发用 24（`.node-version`），最低支持 22.19；pnpm >= 11
- 包名统一用 `@kangyishuai/dsh-<name>`

## 常用命令

| 命令                        | 作用                                                                                                                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm new <name> [描述]`    | 从 `templates/plugin` 生成新插件（**不要手抄文件**）                                                                                                             |
| `pnpm verify`               | lint + typecheck + 规范检查 + 测试，**交付前必须通过**                                                                                                           |
| `pnpm check`                | 插件规范 + 索引 meta 一致性 + **架构规则**（`check-plugins.mjs`、`build-index.mjs --check`、`check-architecture.mjs`）                                           |
| `pnpm check:arch`           | 只跑架构检查（包隔离 / 依赖白名单 / 半分割 / 规范副本锁 / 文件体积棘轮）                                                                                         |
| `pnpm chunk:plan`           | 规划 client 半的 chunk 提取（`--plugin <包> [--from fn --to fn] [--names a,b]`；只读，不改文件）                                                                 |
| `pnpm probe:client-chunk`   | 真机验证 client 半的 chunk 能加载（`--plugin <包>`；装临时 profile 起宿主并读 `__dshClientChunks`）                                                              |
| `pnpm tokens:host`          | DSH 升级后重抽宿主主题 token 快照（`--check` 只比对）                                                                                                            |
| `pnpm check:public`         | 公开边界检查（见「公开边界」一节）                                                                                                                               |
| `pnpm wt <branch>`          | 新建分支 + worktree（并行开发用，见下文）                                                                                                                        |
| `pnpm format`               | Biome 格式化并自动修复                                                                                                                                           |
| `pnpm changeset`            | 为需要发版的改动写变更说明                                                                                                                                       |
| `pnpm probe:runtime`        | 体检：宿主包/API/slot + 插件依赖的私有 seam 是否还在                                                                                                             |
| `pnpm gate <plugin>`        | 一键发版门禁（verify→体检→web→桌面，通用）；`--deep --workspace <dir>` 加深桌面写文件 e2e                                                                        |
| `pnpm gate:<plugin>`        | 同上，固定插件名的等价写法                                                                                                                                       |
| `pnpm gate:all`             | 八个发布插件的门禁一次跑完：verify/体检只跑一次，桌面步骤前自动切空闲会话；`--repeat 2` 幂等自检；`--deep --workspace <dir>` 加深白名单插件的桌面 e2e（见 §6.1） |
| `pnpm smoke:session-delete` | 端到端 GUI 冒烟（临时 DSH_HOME，33 项断言）                                                                                                                      |
| `pnpm smoke:advisor`        | web 端到端冒烟（临时 DSH_HOME，16 项断言，不花 token）                                                                                                           |
| `pnpm index`                | 从 npm registry 重建插件索引源（`build/index.json`，不入库）                                                                                                     |
| `pnpm check:index`          | 只校验索引 meta 一致性与已有输出结构（离线）                                                                                                                     |
| `pnpm smoke:index`          | 索引源真机冒烟（临时 DSH_HOME，13 项断言，含坏索引拒收；`SMOKE_INDEX_URL` 验线上源）                                                                             |
| `pnpm smoke:<name>-desktop` | **桌面版只读回归（有 client 半的插件必须有）**                                                                                                                   |
| `pnpm smoke:agent-tool`     | agent 工具真机冒烟（需要模型凭据，否则 SKIP）                                                                                                                    |

## 开发流程

1. 新插件：`pnpm new <name>`，然后 `pnpm install`
2. 安装到本地验证：先打包再装——`cd packages/<name> && pnpm pack --pack-destination /tmp`，然后 `dsh plugin --profile desktop add /tmp/<tgz>`。**不要用 `link:`**：真实路径在 profile 外面，宿主注入的 `@deepseek-ai/*` 解析覆盖不到，插件会激活失败（见 [runtime](docs/runtime/0.2.1-rc.5.md) §6.9，该节在 0.2.2 仍然成立）
3. host 半（`lib/index.js`）改动 → **重启 DSH 桌面版**；client 半（`lib/client.js`）改动 → 先刷新页面，但 DSH 0.2.2-rc.5 实测「换文件 + 刷新」可能仍跑宿主缓存的旧 bundle（`rev` 不是内容哈希），**改完 client 半最稳的是直接重启桌面版**（[runtime §8.2](docs/runtime/0.2.2-rc.5.md)）
   - 有的插件把 client 半拆成了 chunk（`lib/client.*.js`）：改 `client.js` 前先看有没有 chunk，**两边要一起改**；新增/搬动 chunk 按 [ADR 0030](docs/adr/0030-client-half-chunk-split.md) 的 7 步动作，先用 `pnpm chunk:plan` 出计划，再用 `pnpm probe:client-chunk` 真机验证
4. 验证完必须能在侧栏或设置里看到真实效果，不能只靠单元测试；有 client 半的插件**还必须**有桌面端自动化测试（见硬性约定 11）
5. 需要发版的改动跑 `pnpm changeset`
6. 新增插件时同步更新根目录两份 README 的插件清单，并在 `scripts/index-meta.json` 里登记分类、中英标题与中文描述（漏了 `pnpm check` 会拦）；`pnpm new` 已自动登记 `.github/labeler.yml` 和 bug 报告下拉，按它的提示在 GitHub 上建 `plugin:<name>` 标签

## 公开边界

本仓库是**公开**的。写任何文件之前，先判断它属于哪一类：

| 类别           | 放哪里                   | 例子                                                                                                            |
| -------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| **公开**       | 本仓库                   | 插件代码与测试；`docs/runtime/`（已验证的宿主事实）；ADR；`docs/testing/` 测试清单；`NOTICE`；CHANGELOG；README |
| **私有**       | `notes/`（独立私有仓库） | 竞品调研与点评；本机环境盘点（装了哪些插件、profile 内容）；未验证的猜测；产品路线与待办；投稿、推广计划        |
| **哪里都不放** | 不进任何 git             | token、密钥、`.env`；真实会话内容和日志；含真实数据的截图；带真实用户名的本机绝对路径                           |

拿不准就先放 `notes/`。确认能公开、并改写成「事实 + 结论」之后，再搬进公开仓库。

### 私有笔记：`notes/`

调研笔记放在独立的私有仓库 `kangyishuai/dsh-plugins-notes`，本地克隆到仓库根目录的 `notes/`（已被 `.gitignore` 忽略）：

```bash
git clone https://github.com/kangyishuai/dsh-plugins-notes.git notes
```

- 新插件开工前的调研写到 `notes/<plugin>/`，`README.md` 是索引；跨插件的生态调研放 `notes/ecosystem/`；待办写在 `notes/TODO.md`
- `notes/` 有自己的 git，在里面单独提交、推送
- 公开仓库里的文件**不能链接到 `notes/`**（公开后是死链）。调研结论要沉淀回公开仓库：已验证的宿主事实 → `docs/runtime/<版本>.md`；决策 → `docs/adr/`；借鉴来源 → `NOTICE`；测试步骤 → `docs/testing/<plugin>.md`
- 笔记里指向公开仓库的链接，用 GitHub 绝对地址

### 自动检查

- `pnpm check:public`（`scripts/check-public.mjs`）在 pre-commit 和 CI 中都会运行，拦截以下内容：
  - 被 git 跟踪的 `notes/` 文件
  - 指向 `notes/` 的链接
  - 带真实用户名的本机绝对路径
  - 常见的 token 和私钥格式
- 示例里需要写路径时，用占位用户名：`me`、`you`、`user`、`<name>` 等
- 确属误报时，在同一行加注释 `check-public: allow`，并说明原因
- CI 另外运行 gitleaks，扫描全部提交历史里的密钥

## 硬性约定

1. **不写死 DSH 内部实现**。会话文件格式带版本号（如 `session.v4.jsonl.zstd`），目录布局也会变。一律按「扫描 + 匹配已知模式」实现，遇到不认识的条目保留并告警，不要 `rm -rf` 整个上层目录。
2. **破坏性操作遵循 [ADR 0002](docs/adr/0002-destructive-operations.md)**：默认移入回收站，必须有确认框并明示影响面（数量、大小、是否 live、能否恢复），支持 dry-run，写审计日志。
3. **版本约束先留空**。DSH 还在预发布阶段，semver 范围匹配很不可靠（`^0.2.0-rc.2` 严格匹配不到 `0.2.1-rc.5`）。除非已经验证，不要声明 `engines.dsh` 或 `peerDependencies` 里的 `@deepseek-ai/dsh-*` 范围。用 README 的「兼容性」表格代替。
4. **优先复用宿主服务**（`ctx.workspaceRegistry`、`ctx.sessionPersistence`、`ctx.sessions` 等），只有在没有接口时才直接操作文件系统，并在代码注释里写明原因。
5. **不引入打包器和构建步骤**（[ADR 0001](docs/adr/0001-plain-js-with-jsdoc.md)）。源码是 ESM JS + JSDoc，文件头写 `// @ts-check`。client 半手写 classic script，确实需要 JSX 时用 `React.createElement`。
6. 每个插件必须有 `README.md`（英文）和 `README.zh-CN.md`（中文），写清楚做什么、怎么装、有什么副作用和风险、在哪个 DSH 版本上验证过。
7. **数据根目录必须可注入**，不能在模块顶层写死 `~/.dsh`；文件系统相关逻辑在 `mkdtemp` 临时目录里测试。
8. 宿主类型声明（`types/*.d.ts`）只写已验证的成员。新发现的 API、slot、坑记到 `docs/runtime/<版本>.md`，不要写进 `plugin-conventions.md`。
9. 重要的取舍写成 ADR（`docs/adr/`）；跨包的横切概念（数据根解析等）的唯一规格在 `docs/architecture/cross-cutting.md`，各包只留逐字节副本（`pnpm check:arch` 校验）。
10. **界面遵循 [plugin-conventions §7](docs/plugin-conventions.md#7-界面ui约定)**：设置进 `settings.section` 独立分节（首屏 ≤3 行）、面板单页优先（页签 ≤3）、破坏性操作一行影响面 + 默认聚焦 + 分批、列表行文本块 `min-width: 0`、关键节点给 `data-*` 锚点。视觉形态不强制统一。
11. **有 client 半的插件必须做 DSH 桌面版的自动化测试**（`pnpm smoke:<name>-desktop`，走 CDP、
    支持 `--require`、默认只读）。`pnpm check` / `pnpm gate` / CI `--dry-run` 都会拦这条，
    细则见 [plugin-conventions §6.1](docs/plugin-conventions.md#61-桌面端自动化测试是硬性要求)。

## 分支、PR 与并行开发

完整规则见 [CONTRIBUTING.md](CONTRIBUTING.md#工作流issue--分支--pr)。agent 必须遵守的部分：

- 分支名：`<type>/<plugin>-<主题>`（如 `feat/session-delete-batch`），`pnpm wt` 会校验
- **改插件代码不能直推 `main`**，开分支、提 PR；PR 标题符合 Conventional Commits（squash 后就是提交信息）
- 并行任务（多个插件、多个 agent）**各用一个 worktree**：`pnpm wt <branch>`。不在别人的 worktree 里改文件；同一个插件同一时间只在一个分支上开发
- 并行时的 GUI 验证用 `pnpm smoke:<plugin>`（临时 DSH 目录），不要往共用的 `desktop` profile 里装开发版
- `main` 受分支保护：`verify (node 22.19)`、`verify (node 24)`、`runtime probe (DSH surface)`、`gitleaks (full history)`、`guard`（automerge 机检）五个检查绿了才能合并。检查没跑完不要催合并，也不要用 admin bypass 绕过
- 合并分级见 [CONTRIBUTING.md §自动合并分级](CONTRIBUTING.md#自动合并automerge分级)：release PR、纯文档 PR、单插件内且描述附了证据的 `fix`/`test` 可以打 `automerge` 标签；改 `.github/`、`scripts/`、根依赖、`types/`、`docs/adr/`、`NOTICE`，以及 `feat(<plugin>)`、跨包改动**只能人工合并**。打标签后 `automerge guard`（`scripts/automerge-guard.mjs`）机检白名单：合规就替你武装 auto-merge，越界则摘标签 + 关闭 auto-merge；**不要**手动 `gh pr merge --auto`（武装交给 guard：只有它用 PAT 合并，`GITHUB_TOKEN` 的合并不触发 `push` 工作流、会吞掉 Release）
- Version Packages PR（`changeset-release/main`）由 `RELEASE_TOKEN`（fine-grained PAT）创建，所以自带常规 CI；secret 缺失或 PAT 过期时 `release.yml` 会自动退回 `workflow_dispatch` 补跑。手工补跑：`gh workflow run ci.yml --ref changeset-release/main`。**不要**为了让它能合并而改 `GITHUB_TOKEN`/删分支保护
- 收尾：PR 合并后 `pnpm wt rm <branch> --delete-branch`

## 提交约定

- Conventional Commits，由 commit-msg hook 校验：`feat(<plugin>): ...` / `fix(<plugin>): ...` / `docs: ...` / `chore(repo): ...`
- scope 只能是插件目录名，或 `repo` `docs` `deps` `ci` `release` `scripts` `template` `types`
- 一次提交只改一个插件的目录；改共享文件（根配置、`docs/`、`templates/`、`scripts/`）单独提交
- 不要用 `--no-verify` 跳过 hook

## 不要做的事

- 不要提交 `node_modules`、构建产物、`.DS_Store`
- 不要把 DSH 自带的包（`@deepseek-ai/*`）加成本仓库的依赖，运行时由宿主提供（`pnpm check` 会拦）
- 不要在插件里修改 `~/.dsh/profiles/*/cordis.patch.yml`（`dsh.bundle.patch` 会自动接线）
- 不要在没确认许可证的情况下复制其他社区插件的代码；借用了就写进根目录的 `NOTICE`
- 不要在本地手动 `npm publish`，发版走 Changesets + CI
- 不要手工维护插件索引：`build/index.json` 不入库，npm 上的 `@kangyishuai/dsh-plugin-index` 也不手改。发版后 `.github/workflows/index.yml` 会从 registry 现场重建并发布，内容以 `scripts/index-meta.json` 与 npm 上的版本为准
