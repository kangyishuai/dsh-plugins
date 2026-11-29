// @ts-check
// 契约：**「每会话一张表」的内存结构必须有淘汰上限**。
//
// 为什么：宿主没有会话关闭事件可挂（本仓库全仓 grep 不到 session/close 类 seam），所以
// `this.<map>.set(sessionId, …)` 这类结构只会越来越大——每个长跑进程都会随会话数累积。
// 单个条目很小，但它会一直涨，且在崩溃现场表现为「内存缓慢上升、找不到原因」。
//
// 判定：源码里出现 `turnOf` / `impressionsSeen` 这类**已知的每会话表**时，必须同时看到
// 上限常量与淘汰（trim / while size > / delete oldest）。新增同类表时把名字加进 TRACKED。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/**
 * 已知的「每会话一张表」：文件 → 字段名 → **淘汰调用点**的正则。
 *
 * 第三个字段是关键：只检查「有 MAX_TRACKED_SESSIONS 常量」是不够的——写一个没人调的
 * trim 辅助函数同样能骗过检查（本轮负向验证就撞到了这个假绿）。必须匹配到**真正调用淘汰**
 * 的那一行。
 */
const TRACKED = [
  ["packages/advisor/lib/service.js", "turnOf", /trimTrackedSessions\(this\.turnOf\)/u],
  [
    "packages/next-step/lib/service.js",
    "impressionsSeen",
    /this\.impressionsSeen\.size > MAX_TRACKED_SESSIONS/u,
  ],
  ...["stats", "views", "lastMessages", "currentTools", "pendingArtifactCalls", "diffCache"].map(
    (field) => [
      "packages/projects/lib/service.js",
      field,
      new RegExp(`trimSessionTracked\\(this\\.${field}\\)`, "u"),
    ],
  ),
];

test("每会话表都有上限常量与淘汰逻辑", () => {
  for (const [rel, field, evictPattern] of TRACKED) {
    const source = readFileSync(join(root, rel), "utf8");
    assert.match(
      source,
      new RegExp(`this\\.${field} = new (?:Map|Set)\\(\\)`, "u"),
      `${rel} 里找不到 this.${field}（字段改名后请更新本测试）`,
    );
    assert.match(source, /MAX_TRACKED_SESSIONS/u, `${rel} 缺少 MAX_TRACKED_SESSIONS 上限`);
    assert.match(
      source,
      evictPattern,
      `${rel} 的 this.${field} 只增不减：没有在写入路径上调用淘汰`,
    );
  }
});

/**
 * **已知未收敛**的每会话表（只许变短）。
 *
 * `projects/lib/service.js` 有 7 张按 `sessionId` 增长的 Map（stats / views / lastMessages /
 * currentTools / pendingArtifactCalls / diffCache / sessionHandles）。加淘汰需要在该文件里新增
 * 常量 + 辅助 + 多处调用，而它是**超限文件**（>2,000 行）：ARCH006 规定只许变小，
 * ADR 0026 又明确「不为拆分/加固而放宽棘轮」→ 必须先找到等价删减才能加。
 *
 * 所以先把它登记在这里：新增同类表必须进这份名单，**修好一个就删一条**。
 */
const PENDING = [
  // 只有它还没做：`sessionHandles` 存的是**宿主活句柄**。淘汰一个仍在使用中的句柄会直接
  // 打断协调者流程（比内存增长严重得多），所以它需要的是「会话真正结束时清理」的 seam，
  // 而宿主目前没有这类事件。等 seam 出现或被明确放弃后再定。
  ["packages/projects/lib/service.js", "sessionHandles"],
];

test("待收敛的每会话表仍然存在（修好后请从 PENDING 删掉）", () => {
  for (const [rel, field] of PENDING) {
    const source = readFileSync(join(root, rel), "utf8");
    assert.match(
      source,
      new RegExp(`this\\.${field} = new Map\\(\\)`, "u"),
      `${rel} 里已经没有 this.${field}：请从 PENDING 删掉这条`,
    );
  }
});

test("PENDING 与 TRACKED 不重叠（同一个字段不能既已修又待修）", () => {
  const tracked = new Set(TRACKED.map(([rel, field]) => `${rel}:${field}`));
  for (const [rel, field] of PENDING) {
    assert.equal(tracked.has(`${rel}:${field}`), false, `${rel}:${field} 同时出现在两份名单里`);
  }
});
