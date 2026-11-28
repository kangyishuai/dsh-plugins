# 跨包横切概念：唯一规格

> 这份文档是**跨包公共概念的唯一权威来源**（Single Source of Truth）。

每个插件包都是独立发布的 npm 包，运行时零第三方依赖，因此同一段基础设施必须在每个包里各留一份。
这本来最容易漂：同一概念被抄成 N 份，各自「修一下」，语义就分叉了
（实测：数据根解析曾有 **8 份实现、4 种语义**，其中两种会返回相对路径）。

解决办法是**规范化副本 + 机器锁**：

1. 概念的行为规格和实现文本只写在这份文档里；
2. 每个包留一份**逐字节相同**的副本，用标记圈起来；
3. `scripts/check-architecture.mjs` 把副本和本文档的代码块逐字节比对；
4. 不一致就让 `pnpm verify` 失败，并列出所有需要更新的文件。

要改某个概念：**先改本文档的代码块，再一次性更新所有副本**。
不要在单个包里直接改副本——那正是分叉的起点。

被机器锁定的概念列在 [README](README.md#3-机器可执行的架构规则) 的规则表里。往这份文档加新概念时：

- 代码块用 `<!-- canonical:start <id> -->` / `<!-- canonical:end <id> -->` 包住；
- 代码块必须**自包含**：只依赖 `node:` 内置模块，不 import 别的包内模块；
- 代码块里不放包名、不放插件专属路径——那属于包自己的代码，放在标记块外面。

---

## data-root：数据根解析

所有插件的数据目录都从同一个数据根推导，优先级固定：

1. 插件配置 `dataRoot`（字符串，trim 后非空）；
2. 环境变量 `DSH_HOME`（trim 后非空）；
3. `~/.dsh`（用 `os.homedir()`，它比 `process.env.HOME` 更能兜住 Windows / 无 HOME 的进程）。

不变量：

- **永远返回绝对路径**（`resolve()`）。配置或环境变量给相对路径时按进程 CWD 解析，绝不原样返回——
  原样返回会让上层 `join()` 写出相对路径，文件落到进程当前目录（服务进程里表现为「设置好像没保存」）。
- **不创建目录**。创建由调用方负责，解析函数保持纯、可直接单测。
- **不读插件配置以外的东西**：不读宿主的 profile、不推导插件名。需要「插件自己的目录」的包，
  在标记块**外面**写 `join(resolveDataRoot(config), "<包名>")`，那是包自己的布局，不在本概念的锁定范围。
- 三处输入都可注入（`env` / `home`），单测不许碰真实 HOME。

副本位置：每个包的 `lib/paths.js`。**包内其他文件不允许再出现 `DSH_HOME` 或 `.dsh` 字面量**
（宿主的 profile 文件路径如 `~/.dsh/cordis.patch.yml` 属于「宿主目录」概念，不是数据根，见下文宿主目录一节）。

副本所在文件（每个包的 `lib/paths.js`）必须有这两个 import，锁定块只依赖它们：

```js
import { homedir } from "node:os";
import { resolve } from "node:path";
```

锁定块本身（下一个代码块，逐字节比对）：

<!-- canonical:start data-root -->

```js
/**
 * 数据根：config.dataRoot → $DSH_HOME → ~/.dsh。永远返回绝对路径，不创建目录。
 * @param {{ dataRoot?: unknown } | Record<string, unknown> | undefined} [config] 插件配置。
 * @param {NodeJS.ProcessEnv} [env] 环境变量（测试可注入）。
 * @param {string} [home] 用户主目录（测试可注入）。
 * @returns {string} 绝对路径。
 */
export function resolveDataRoot(config, env = process.env, home = homedir()) {
  const configured =
    config && typeof config === "object" && "dataRoot" in config ? config.dataRoot : undefined;
  if (typeof configured === "string" && configured.trim() !== "") return resolve(configured.trim());
  const fromEnv = typeof env?.DSH_HOME === "string" ? env.DSH_HOME.trim() : "";
  if (fromEnv !== "") return resolve(fromEnv);
  return resolve(home, ".dsh");
}
```

<!-- canonical:end data-root -->

## host-profile-dir：宿主配置目录

读宿主自己的文件（例如 `cordis.patch.yml`）时用 `join(homedir(), ".dsh")` 推导，
**不要**经过 `resolveDataRoot`：数据根可被用户改到别处，而宿主配置永远在它自己的目录下。
这类读取必须容错（文件不存在 = 没有该配置，不是错误）。

## 待规范化（已知缺口）

2026-11-29 审计的结论（三个包 + rewind 的 trash/audit/原子写逐项对比）：

- **值得锁的原语**（纯函数、无状态，逐字节副本安全）：原子写、审计记录字段规格、设置 schema 与迁移。
- **不值得锁的状态机**：trash 的「回收单位 / 身份键 / 恢复目标 / 崩溃模型 / 保留策略」在三个包里
  语义确实不同（会话目录 vs 工件目录 vs 文件集合；journal+refs vs 无 vs manifest+rescue；
  无保留策略 vs 无 vs 20 op / 30 天 / 1 GiB）。统一状态机会过拟合，且与 ARCH001（包隔离）冲突。
  trash 只**对齐不变量**：命名、entry meta schema、目标已存在时拒绝覆盖、未知条目保留并告警、
  purge 必须给影响面 + `dryRun`。
- **已知的具体缺陷**（不是风格问题，会真丢数据）：固定 `.tmp` 名在并发写时互相踩
  （session-delete 的 journal / receipts / preferences，advisor 的 settings）；
  `trash.js` 写 meta 用裸 `writeFile`，崩溃会留下「有 data 无 meta」的条目；
  btw 的 `settingsPath` 绕过本包 `paths.js`。

| 概念       | 现状（已核实）                                                                                                                                                              | 要锁什么                                                                    | 顺序              |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------- |
| 原子写文件 | **8 份实现 / 4 种策略**：固定 `.tmp`（journal、receipts、preferences、advisor settings）、随机后缀（btw settings/history、artifacts store）、`O_EXCL` 版本抢占、rewind 自建 | 一份规格：唯一临时名 + rename + 失败清理 + 是否 fsync；先修固定 `.tmp` 撞名 | C-2               |
| 审计记录   | 3 种形状、3 种持久性（持久 JSONL / 仅 `ctx.logger` / 无上限无队列）。**先定「落盘还是 logger」**（产品决策 B-5）                                                            | 字段规格 + 脱敏 + 追加原子性                                                | C-4（阻塞于 B-5） |
| 回收站     | 3 套语义不同（见上）；共享的只有 rename、拒绝覆盖、未知条目保留                                                                                                             | 只锁不变量清单，不锁实现                                                    | C-3               |
| 设置持久化 | 4 份，两种交互形态（自动保存 vs 显式保存）、两种 schema 版本策略                                                                                                            | 文件名、`schemaVersion` 迁移、保存回执、写串行化                            | C-5               |
| 目录布局   | 数据根已锁；**插件子目录仍分散**：session-delete 的 journal/audit/receipts/prefs 各拼一处、artifacts 的目录在 store 内部拼、btw 的 settingsPath 绕过 paths.js               | 每包 `paths.js` 拥有全部子目录名（纯布局，不跨包锁）                        | C-6               |
