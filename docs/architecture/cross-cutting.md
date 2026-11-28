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

这些概念目前仍是每个包自己一份、语义尚未统一。已在 [tasks.md](tasks.md) 里挂账，
规范化顺序按「同一概念的实现份数」从多到少：

| 概念                        | 现状                                                             | 目标                                                     |
| --------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------- |
| 原子写文件（temp + rename） | 5 个包各写一份                                                   | 一份规范副本，`fsync` 与 `rename` 顺序固定               |
| 回收站（trash）             | session-delete / projects / session-rewind 三套不同语义          | 一份「可恢复删除」规格：命名、manifest、恢复、清理、上限 |
| 审计日志（audit）           | session-delete / projects / casefile / artifacts 各自的记录形状  | 一份审计记录规格（字段、脱敏、追加原子性）               |
| 插件设置持久化              | advisor / btw / next-step / projects 各一份，schema 版本策略不同 | 一份设置规格：文件名、schemaVersion 迁移、保存回执       |
