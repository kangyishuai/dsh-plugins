# 轮次记录

> 每轮一行结论 + 证据。**验证**一列必须是能复跑的命令，不写「看起来没问题」。

## 第 1 轮（2026-11-29）

**目标**：先把「治理本身」立起来——地图、机器规则、任务池；然后落地第一个跨包概念，
用它证明「规范副本 + 机器锁」这条路线可行。

### 做了什么

1. **架构地图与规则**（[README.md](README.md)）：组成地图、host/client 两半边界、包内依赖方向、
   10 条机器可执行规则（ARCH001–011）、棘轮政策、给并行 agent 的写入范围切分。
2. **架构检查**（`scripts/check-architecture.mjs`，接进 `pnpm check` → `pnpm verify` → CI）：
   - 包隔离、依赖白名单、host/client 半分割、入口叶子、接线层唯一、client 半纯净；
   - 文件行数棘轮（新文件 ≤ 2000 行；已超限的登记在 `scripts/architecture-baseline.json`，只许变小）；
   - 跨包规范副本逐字节锁（ARCH008）；数据根单一位置棘轮（ARCH009）。
   - 自测：`scripts/test/check-architecture.test.js` 14 个用例，含「真实仓库必须零 error」。
3. **data-root 概念归一**（[cross-cutting.md](cross-cutting.md)）：把 8 份实现、4 种语义收敛成
   一份规格 + 8 份逐字节副本。
   - 行为修正：(a) 永远返回绝对路径（此前 5 个包在 `HOME` 为空或配置为相对路径时会返回相对路径，
     上层 `join()` 把数据写到进程 CWD）；(b) `os.homedir()` 兜底（此前 `$HOME` 为空直接返回 `.dsh`）；
     (c) session-rewind 包内**两处**解析合一（此前一处 `resolve`、一处不 `resolve`）。
   - 契约保留：projects / casefile 的 `config.dataRoot` 仍然是「插件目录」语义（README 已承诺），
     由包自己的 `projectsRoot` / `casefileRoot` 承担，数据根解析只负责基础链。
   - casefile 的 `detectReaVersion` 从「两个候选路径」收成「数据根 + cordis.patch.yml」一处。
4. **ADR 0025**：决定「包之间不共享运行时依赖，横切概念用规范副本 + 逐字节机器锁」，
   把「是否引入共享包」记为待确认并写明重新评估的触发条件（任务池 B-1）。

### 验证

```bash
node scripts/check-architecture.mjs          # 架构检查通过：459 个源文件
node --test scripts/test/check-architecture.test.js   # 14 pass
pnpm typecheck && pnpm lint && pnpm check && pnpm check:docs && pnpm check:public && pnpm test
```

单测计数（本轮迁移后）：btw 125 / session-delete 140 / advisor 243 / artifacts 101 /
next-step 279 / casefile 285 / session-rewind 300 / projects 838，全绿。

### 学到的 / 坑

- 词法扫 import 会把**字符串里的示例代码**当成真引用（测试 fixture 里就有）；
  已改成「跳过以引号开头的行」并在单测里固定这个行为。
- 「数据根」在不同包里有两层含义（数据根 / 插件目录），直接统一会破坏 README 已承诺的配置契约。
  这属于产品决策，进任务池 B-2，不在本轮强行统一。
- 规范副本必须**彻底自包含**：块里带 `// @ts-check` 或 import 语句会让「放在文件中部」失败，
  所以锁定块只有函数本体，import 在前言、由文档正文约束。

### 下一步

- 取审计结果回填任务池 §3（包内模块边界）。
- C-2 原子写：先统计 5 份实现的语义差异，再决定规格。
