# Contributing / 参与贡献

感谢关注！这是一个个人维护的 DSH 插件仓库，欢迎 issue 和 PR。下面是人类贡献者需要知道的部分；AI agent 的工作约定见 [AGENTS.md](AGENTS.md)。

## 环境

- Node：开发用 24（见 `.node-version`），最低支持 22.19
- pnpm 11，具体版本见 `package.json` 的 `packageManager`。
- 一个本地 DSH 桌面版，用来实际验证

```bash
pnpm install   # 同时会安装 git hooks（pre-commit 格式化，commit-msg 校验提交信息）
pnpm verify    # 检查代码、类型、插件、架构、文档和公开边界，并执行单元测试
```

## 目录结构

```
dsh-plugins/
├── packages/<name>/     # 一个插件 = 一个 npm 包（docs/images 放 README 截图，不进 npm 包）
├── templates/plugin/    # pnpm new 用的脚手架模板
├── scripts/             # 脚手架、规范检查、公开边界检查、冒烟测试
├── types/               # 手写的 DSH 宿主/client 类型声明（供 JSDoc 检查）
├── docs/                # 约定、运行时勘察、ADR、测试清单（索引见 docs/README.md）
├── .github/assets/      # 仓库 logo、横幅、社交预览图（SVG 为源文件，PNG 用 rsvg-convert 生成）
└── .changeset/          # 待发布的变更说明（Changesets）
```

## 本地试装插件

请从仓库根目录操作。把 `plugin` 设为要验证的包目录名。每次使用新目录打包，防止误装旧版本。`link:` 会绕过宿主的依赖注入，见[运行时记录](docs/runtime/0.2.1-rc.5.md)。

### 临时网页实例

```bash
plugin=session-delete
H="$(mktemp -d)" &&
  (cd "packages/$plugin" && pnpm pack --pack-destination "$H") &&
  DSH_HOME="$H" dsh plugin --profile web add "$H"/*.tgz &&
  DSH_HOME="$H" dsh --profile web --port 0 --no-open
```

终端会输出带一次性认证信息的本机地址，请勿分享。`$H` 是本轮独立的数据根。新实例没有测试会话。按插件清单准备合成数据或测试模型，完成后在终端按 Ctrl+C 停止本次实例。

### 桌面试装

以下命令会替换目标桌面配置里的插件。优先使用独立测试环境。使用共享配置前先确认允许更换插件，做好备份并保留恢复方式。

```bash
plugin=session-delete
D="$(mktemp -d)" &&
  (cd "packages/$plugin" && pnpm pack --pack-destination "$D") &&
  dsh plugin --profile desktop add "$D"/*.tgz
```

每次改动都要重新打包、安装。宿主代码变更后重启 DSH 桌面版。仅修改客户端入口或动态模块时也建议重启，再核对界面。宿主可能复用旧的客户端内容，刷新页面无法证明新代码已加载，见[桌面缓存实测](docs/runtime/0.2.2-rc.5.md#82-client-半的-bundle-在宿主进程内按-rev-缓存换文件后刷新页面可能仍跑旧字节)。

网页冒烟与桌面回归的环境不同。会话删除和回滚脚本从 `$HOME/.dsh` 复制配置、会话和工作区记录到临时目录。要使用合成数据，先将 `HOME` 指向准备好测试配置的隔离目录。只改 `DSH_HOME` 无法改变复制来源。详见[验证规则](docs/plugin-conventions.md#61-桌面端自动化测试是硬性要求)。

## 截图

README 里的截图必须用演示数据生成，不能直接截真实界面：

```bash
SMOKE_DEMO=1 pnpm smoke:session-delete   # 截图在系统临时目录的 dsh-smoke-shots/
```

演示模式会把工作区名、会话标题和 ID 都换成演示数据。挑图之后**逐张检查**，确认没有残留的真实信息，再放进 `packages/<name>/docs/images/`。README 里用 `raw.githubusercontent.com` 绝对地址引用，这样 npm 页面也能显示。

## 常用命令

| 命令                         | 作用                                 |
| ---------------------------- | ------------------------------------ |
| `pnpm new <name> [描述]`     | 从 `templates/plugin` 生成新插件     |
| `pnpm verify`                | 交付前运行完整检查与单元测试         |
| `pnpm check`                 | 检查插件规范、索引元数据和架构       |
| `pnpm check:docs`            | 核对兼容性记录、链接、锚点和脚本路径 |
| `pnpm probe:runtime:surface` | 复现 CI 使用的 npm 宿主检查          |
| `pnpm format`                | Biome 格式化并自动修复               |
| `pnpm changeset`             | 记录一次需要发版的改动               |
| `pnpm list-plugins`          | 列出所有插件与版本                   |

## 代码风格

- 纯 JavaScript（ESM）+ JSDoc 类型注释，文件头写 `// @ts-check`，由 `tsc` 只做检查、不产出文件
- 不引入打包器；client 半是手写的 classic script
- 格式与 lint 都交给 Biome，不需要手动对齐

## 工作流：Issue → 分支 → PR

### 分支

- `main` 永远可以发布。工作分支是短命的，合并后自动删除。
- 命名：`<type>/<plugin>-<主题>`。`type` 与提交类型一致，主题用 kebab-case。
  - 插件改动：`feat/session-delete-batch`、`fix/session-delete-ghost-entry`
  - 仓库级改动：`chore/repo-worktree`、`docs/repo-workflow`、`ci/repo-gitleaks`
- 一个分支只做一件事，只改一个插件。

### 直推还是走 PR

| 改动                                                    | 方式                                                            |
| ------------------------------------------------------- | --------------------------------------------------------------- |
| **插件代码**（`packages/<name>/lib`、`locale`、`test`） | **必须走 PR**：先看到 CI 结果和 changeset，再合并               |
| 仓库脚本、模板、CI 配置                                 | 建议走 PR                                                       |
| 纯文档、错别字、README 措辞                             | 可以直推 `main`                                                 |
| 发版（`chore(release): …`）                             | 本地 `pnpm version-packages` 后直推，或合并 Version Packages PR |

### PR

- 一个 PR 只改一个插件，共享文件（`docs/`、根配置）另开 PR。
- 合并方式：**squash**（已禁用 merge commit）。squash 后 PR 标题就是 `main` 上的提交信息，所以 **PR 标题也必须符合 Conventional Commits**，CI 的 `PR title` 检查会校验。
- 描述里写 `Closes #<issue>`，按 PR 模板勾选自查清单。
- `actions/labeler` 根据当前改动路径同步 `plugin:<name>`、`area:repo`、`area:ci` 和 `documentation`。推送新提交后，不再匹配的路径标签会移除，规则外的标签会保留。

普通同仓 PR 由 `pull_request` 直接打标。fork 和 Dependabot 的 PR 由默认分支上的 `PR labeler`
在收到 `CI` 的 `workflow_run.requested` 事件后处理。两条路径只使用 GitHub API，不检出 PR
代码。排查时先看对应来源的运行记录，另一路的 `label` 作业会跳过。请保留 GitHub 对
[`pull_request_target` 的默认限制](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target)。

`pnpm check` 会将 `.github/labeler.yml` 中的插件规则与 `pnpm new` 的模板逐项比对，确保 `changed-files` 覆盖
`packages/<name>/**`。仅写标签名或把路径条件放错层级都会报错。

**新增插件时会同时改到几个「共享文件」**：`package.json`（脚本）、`scripts/index-meta.json`、
`.github/labeler.yml`、`.github/ISSUE_TEMPLATE/bug_report.yml`、根目录两份 README 的插件清单表。
每次有新插件合并进 `main`，还没合并的插件 PR 就会在这几处冲突。对齐 `main` 的推荐做法是
「取 `main` 版本 + 精确注入自己的条目」，而不是手工拼冲突段（拼 `index-meta.json` 很容易把 JSON 弄坏）：

```bash
git rebase origin/main            # 或 git merge origin/main
git checkout --ours <file>        # rebase 时 --ours 是 main 侧
# 然后用脚本把自己的条目插入：JSON 用 json.load/setdefault，YAML 追加块，README 插一行后跑 pnpm format
python3 -c "import json;json.load(open('scripts/index-meta.json'))"   # 立刻校验
```

只含格式化的提交在对齐时常常变得多余，确认后 `git rebase --skip` 比解冲突省事。

**另一个容易忽略的冲突源：`docs/runtime/<版本>.md` 的章节编号。** 各插件都往同一个文件末尾
追加「## N. 某插件勘察」，而 N 是自己数的——并行开发时必然撞号（本项目就撞过：btw 与 projects
都写了 `## 10`）。撞号后要么把后来者整节改号（连内部 `§N.x` 引用一起改），要么把别人的章节挪走，
两种都很费事。约定：

- 追加章节前先 `grep -n "^## " docs/runtime/<版本>.md` 看当前最大号，**用最大号 + 1**；
- 章节内小节一律 `### <章号>.<序号>`，正文引用写 `§<章号>.<序号>`，便于整节搬迁；
- 提交前 rebase 一次 `main` 再确认号没被占（这一步比事后改号便宜得多）。

### 自动合并（automerge）分级

CI 绿是**必要条件，不是充分条件**。哪类 PR 可以在 CI 绿之后自动 squash 合并，按「改动面 + 是否机器生成 + 能否机检」分三档（决策见 [ADR 0014](docs/adr/0014-automerge-tiers.md)）：

| 档               | 适用改动（需**全部**满足）                                                                                                                                                                                                                        | 谁可以打 `automerge`            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **A 直接自动**   | 标题为 `chore(release): version packages`、来自 `changeset-release/main`，diff 只碰各包 `CHANGELOG.md` / `package.json`（版本号）/ `.changeset/**` / `pnpm-lock.yaml`                                                                             | 维护者、agent                   |
| **B 证据门自动** | 标题为 `docs:` / `docs(<plugin>):` / `test:` / `chore(repo):` 且 diff 全部落在 `docs/**`、`*.md`、`.changeset/**`；**或** diff 只碰一个 `packages/<name>/**` 与 `.changeset/**`、且 PR 描述附了证据（单测覆盖；有 client 半时附桌面只读回归结果） | 维护者、agent（描述里写清证据） |
| **C 只能人工**   | 其它全部。明确包含 `.github/**`、`scripts/**`、根 `package.json` 与依赖变更、`types/**`、`docs/adr/**`、`NOTICE`；任何 `feat(<plugin>)`、新增/删除插件、跨多个包；外部贡献者的 PR                                                                 | ——                              |

为什么这样分：

- **门禁不能由门禁自己批**。`scripts/`（gate / publish / check-*）与 `.github/`（CI、分支保护）改的是检查本身；自动合并它们等于让被检查者改考卷。
- **行为改动有 CI 覆盖不到的部分**（桌面真机上的真键盘、`setDraft → submit` 时序，见 [docs/testing](docs/testing/)）。这一档自动合并会把「发版前手工补真机回归」事实上废掉。
- **release 与纯文档 PR 没有信息量可评审**：diff 形态可机检，人工那一下只是延迟发布。

怎么武装（**只有一步**）：

```bash
gh pr edit <n> --add-label automerge
```

打上标签后由 `.github/workflows/automerge-guard.yml` 跑 `scripts/automerge-guard.mjs`：

| 判定   | guard 的动作                                                                         |
| ------ | ------------------------------------------------------------------------------------ |
| 合规   | 用 `RELEASE_TOKEN`（PAT）**替你武装** auto-merge（squash + 删分支），CI 绿后自动合并 |
| 不合规 | 摘掉 `automerge` 标签、关闭已武装的 auto-merge、留一条说明评论，该检查变红           |

机检对 A/B 档还会**再拦一次硬黑名单**：`.github/**`、`scripts/**`、`types/**`、`docs/adr/**` 里的文件即使标题是 `docs:` 也不放行。

> ⚠️ **仍然只打标签、不要手动 `gh pr merge --auto`。** 2026-11-14 的冒烟里，手动提前武装曾让一个越界 PR
> 在 guard 判红并摘标签之后仍然合进了 `main`（当时 guard 还不是必需检查）。现在 `guard` 已是
> `protect-main` 的必需检查，手动提前武装也会被它拦住；但武装仍交给 guard，因为只有它用 PAT 合并，
> 而用 `GITHUB_TOKEN` 发起的合并不触发 `push` 工作流、会吞掉 Release。
>
> 缺少 PAT 时，guard 会提示本次没有启用自动合并。请等待全部必需检查通过，再由维护者手动 squash 合并。
> 如果 GitHub 拒绝开启自动合并，guard 会失败，先查该次运行的日志。

- 打标签前也可以自己机检：`git diff --name-only main...HEAD`，越出白名单就别打。
- 仓库设置里必须打开 **Allow auto-merge**；没打开时退回「CI 绿后手动 squash 合并」，分级表照旧生效。
- `automerge` 与「已评审」是两条独立条件：有 `REQUEST_CHANGES` 时即使 CI 全绿也不合。

**必须摘掉 `automerge` 的情况**（任何有写权限的人直接摘，不需要解释）：

- 任一必需检查红，或检查因分支落后而失效（先 `gh pr update-branch <n>` 再说）
- 有人 `REQUEST_CHANGES`
- 打标签之后追加的提交越出白名单
- 需要人工核对真机行为（`needs-dsh-verify` 标签）

来自 fork 的外部 PR 永不自动合并：标签与 auto-merge 只对维护者/agent 自己的分支生效。

### 分支保护（main）

`main` 的规则集 `protect-main` 除了禁止删除和非快进之外，还要求这 5 个检查通过才能合并：

| 必需检查                      | 来自                                     |
| ----------------------------- | ---------------------------------------- |
| `verify (node 22.19)`         | `ci.yml` 的 `verify`（矩阵）             |
| `verify (node 24)`            | `ci.yml` 的 `verify`（矩阵）             |
| `runtime probe (DSH surface)` | `ci.yml` 的 `probe`                      |
| `gitleaks (full history)`     | `ci.yml` 的 `secrets`                    |
| `guard`                       | `automerge-guard.yml` 的 `guard`（见下） |

`guard` 是 [§自动合并分级](#自动合并automerge分级) 的机检。它被设为必需检查，因此**所有** PR（包括没打
`automerge` 标签的）都必须带着一个通过的 `guard` 才能合并——这也是它必须对每个 PR 都产出结果的原因
（无标签时直接成功退出，`guard` 由 `pull_request` 触发）。

`commitlint` 不在必需列表里：`ci.yml` 的 job 和 `pr-title.yml` 的 job 同名，两个工作流都产出叫 `commitlint` 的检查，按名字要求会不稳定。PR 标题仍由 `PR title` 工作流校验。

仓库所有者（admin）可以 bypass，只用于「检查根本不可能产生」的场景，例如 GitHub 侧故障。正常情况**不要**用 bypass 合并。

**Version Packages PR 缺少检查时**，先查看 [Release](.github/workflows/release.yml) 中创建 PR 的步骤。工作流优先使用 `RELEASE_TOKEN`，未配置时使用 `GITHUB_TOKEN`。凭据已配置但失效时，创建 PR 的步骤本身就可能失败。先恢复凭据，并确认 `changeset-release/main` 上有打开的 PR。

后续的 `Check CI on the Version Packages PR` 在未配置凭据或无法确认写权限时尝试补跑 CI。需要手动补跑时执行以下命令。

```bash
gh workflow run ci.yml --ref changeset-release/main
```

这条命令仅触发 CI。`guard` 来自单独的 PR 工作流。合并前仍要在同一提交上核对全部必需检查，不能用补跑代替缺失的检查。

### 叠式 PR（base 不是 `main`）

大改动可以拆成两个 PR 叠着提：第二个 PR 的 base 指向第一个分支。**第一个分支一旦有新提交，
第二个分支必须立刻 rebase 上去**，否则第二个分支与基分支分叉 → PR 变 `CONFLICTING` →
GitHub 造不出 `refs/pull/<n>/merge` 这个合并引用 → 它的 `pull_request` 工作流（CI、PR title、
gitleaks、runtime probe）会**静默地一次都不跑**，自动打标也会受影响。

先查当前提交有没有触发 CI。

```bash
gh run list --branch <分支> --event pull_request -L 5
gh api "repos/<owner>/<repo>/actions/runs?event=pull_request&head_sha=<sha>"
```

两个补救办法，任选其一：

1. `git rebase` 到基分支的最新提交后强推（`--force-with-lease`），PR 变回 `MERGEABLE` 之
   后再推一次，`pull_request` 工作流就会重新触发；
2. 或者按上面的兜底路径补跑一次：`gh workflow run ci.yml --ref <分支>`（`workflow_dispatch`
   的结果挂在同一个 head commit 上；`commitlint` / `PR title` 属于 `pull_request` 工作流，
   补跑不覆盖它们）。

合并顺序永远是「先基分支 PR，再叠在上面的 PR」；两个都合进 `main` 之后各自的检查都会在
`main` 的基线上重新跑一遍，所以别用 bypass 跳过。

### Issue 与标签

| 标签                                      | 含义                                                              |
| ----------------------------------------- | ----------------------------------------------------------------- |
| `bug` / `enhancement` / `question`        | 类型，由 issue 模板自动打                                         |
| `plugin:<name>`                           | 涉及哪个插件（PR 自动打；issue 手动补）                           |
| `area:repo` / `area:ci` / `documentation` | 仓库级改动                                                        |
| `needs-dsh-verify`                        | 需要在真实 DSH 上手动验证才能关                                   |
| `breaking`                                | 对用户的破坏性变更，发版要 bump minor 并在 changeset 里写迁移说明 |
| `dependencies` / `release`                | Dependabot、Version Packages PR                                   |

### 并行开发：一个分支一个 worktree

同时开发多个插件（或多个 AI agent 并行）时，**不要在同一个目录里来回切分支**，每个分支用独立的 worktree：

```bash
pnpm wt feat/session-delete-batch      # 建分支 + worktree，链接 notes/，pnpm install
pnpm wt list                           # 看所有 worktree
pnpm wt rm feat/session-delete-batch --delete-branch   # PR 合并后清理
```

- `pnpm wt` 创建的工作树放在主仓库旁的 `../dsh-plugins.worktrees/` 下。其他工具管理的工作树按各自的路径和生命周期处理。
- 工作树共用 Git hooks。主仓库已有 `notes/` 时，`pnpm wt` 通过符号链接复用它。
- `pnpm wt rm` 不会强删：有未提交改动时 git 会拒绝。squash 合并的分支 git 识别不出「已合并」，确认 PR 合并后用 `git branch -D` 删
- **并行时的冲突点**：
  - DSH 的 `desktop` profile 是共用的，两个 worktree 都装开发版会互相覆盖。并行时的 GUI 验证一律用 `pnpm smoke:<plugin>`（临时 DSH 目录），只在最后合并前装进 `desktop` 手测
  - changeset 文件名随机，不会冲突；`pnpm-lock.yaml` 可能冲突，rebase 后重新 `pnpm install` 即可
  - 同一个插件同时只在一个分支上开发

## 提交信息

遵循 [Conventional Commits](https://www.conventionalcommits.org/)，commit-msg hook 会自动校验：

```
<type>(<scope>): <subject>
```

- `type` 采用 Conventional Commits。分支名可用类型见 [worktree.mjs](scripts/worktree.mjs)，提交校验见 [commitlint.config.mjs](commitlint.config.mjs)。
- `scope`：插件目录名（如 `session-delete`），或仓库级的 `repo` `docs` `deps` `ci` `release` `scripts` `template` `types`
- 一次提交只改一个插件；共享文件（`docs/`、根配置）单独提交

## 发版

使用 [Changesets](https://github.com/changesets/changesets)，各插件**独立**版本号：

1. 改完代码运行 `pnpm changeset`，选择插件和 bump 类型，写一句面向用户的说明，和代码一起提交
2. 发版时二选一：
   - **本地出版本（维护者日常做法）**：`GITHUB_TOKEN=$(gh auth token) pnpm version-packages`，检查 `CHANGELOG.md` 和版本号，提交为 `chore(release): <plugin> <version>` 后推到 `main`
   - **走 PR**：直接把带 changeset 的提交推到 `main`，CI 会开一个「Version Packages」PR，合并它即可
3. `main` 上出现尚未发布的版本号时，Release 工作流会发布到 npm 并打 tag `@kangyishuai/dsh-<name>@<version>`，同时创建 GitHub Release

Version Packages PR 的凭据与补跑步骤见[分支保护](#分支保护main)。

发布由 [`scripts/publish.mjs`](scripts/publish.mjs) 完成。它用 `npm publish --provenance` 发布，npm 页面会显示「Built and signed on GitHub Actions」，用户能确认包来自本仓库的 CI。之所以不用 `changeset publish`，是因为它在 pnpm 仓库里调用 `pnpm publish`，而 pnpm 不支持 provenance。发布成功后脚本会运行 `changeset git-tag`，由工作流推送 tag、创建 GitHub Release。

当所有版本都已发布时，脚本会在 Action 指定的 `CHANGESETS_OUTPUT` 路径补建空文件，保留已有记录，不打 tag。若仍收到读取输出失败的警告，请检查发布脚本是否成功退出，以及输出路径能否读写。

不要在本地 `npm publish`，脚本在 CI 之外也会拒绝执行。想看会发布什么，用 `node scripts/publish.mjs --dry-run`。

发布成功后，GitHub Release 会触发 `.github/workflows/index.yml`：它从 npm 上重新枚举全部正式版本，重建插件索引源 `@kangyishuai/dsh-plugin-index`（走 jsDelivr），再 purge CDN 缓存。索引**不需要人工维护**；首次发布时 registry 与 CDN 各有几分钟可见延迟，工作流里的等待与重试就是按这个设计的。索引的排障与手工补发见 [docs/testing/index.md](docs/testing/index.md)。

0.x 阶段：破坏性改动 bump minor，其余 bump patch。

**发版前的真机全量门禁**：`pnpm gate:all --idle-session <侧栏里一个空闲会话的标题>`。
它把全部发布插件的 `pnpm gate` 合成一条，`verify` 和 `probe:runtime` 只跑一次，再逐插件串行
web 冒烟 + 桌面只读回归（桌面步骤永远带 `--require`；web 与桌面**都**按 `gateVerdict()` 拦「缺计数行 /
全 SKIP」的假绿）。发版前显式传入 `--idle-session`，选择空闲会话的唯一标题片段。脚本会在桌面步骤前尝试切换，结束后切回。找不到标题时会告警并沿用当前会话，需先核实会话确实空闲。顾问和下一步建议会在回合运行时拒绝交互。
从 DSH Agent 的 shell 运行时，按[验证规范](docs/plugin-conventions.md#61-桌面端自动化测试是硬性要求)清理继承的 `DSH_*` 环境变量，并让 `DSH_HOME` 指向隔离桌面实例的数据根。
只想复跑一个插件仍用 `pnpm gate <plugin>`；跳过部分步骤用 `--skip-verify` / `--skip-desktop`
（结束时会提示门禁不完整）。**幂等自检**用 `--repeat 2`：桌面回归连跑两次，任何一次 FAIL 都判红；
两次计数不同（数据相关 SKIP 分支）只打印提示、不判失败。

可选加深桌面 `--deep`（当前只对 session-rewind 追加文件模式 e2e）：`pnpm gate:all --deep --workspace <已注册的专用测试目录> --idle-session <空闲会话标题>`。白名单、工作区注册前置与 deep 的计数口径见 [docs/plugin-conventions §6.1](docs/plugin-conventions.md#61-桌面端自动化测试是硬性要求)。

本地跑 `pnpm version-packages` 需要 `GITHUB_TOKEN`，因为 changelog 由 `@changesets/changelog-github` 生成。

`.changeset/` 已在 `biome.json` 里排除格式化——否则 Biome 会把 frontmatter 改写成 Markdown 标题，导致 changesets 解析失败。

## 公开边界

这是公开仓库。不要提交 token 和密钥、真实会话内容，也不要提交带真实用户名的本机路径。调研草稿和竞品点评留在本地，只把核实过的结论写进 `docs/`。提交时 `pnpm check:public` 会自动拦截常见问题，详细规则见 [AGENTS.md](AGENTS.md#公开边界)。

## 引用第三方代码

参考或借用其他 DSH 插件的代码前，先确认对方的许可证允许。借用了就在仓库根目录的 `NOTICE` 里写明出处和许可证（文件不存在就新建）。

## 行为准则

见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。友善，就事论事。
