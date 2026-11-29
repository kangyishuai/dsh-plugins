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
