// @ts-check
// 契约：「是不是真人用户消息」这个判定，**host 半只有一份实现**（`plan.js` 的
// `isHumanUserMessageEvent`）。
//
// 为什么这条重要：surface 上的 `user/message` 并不都来自用户——runtime context、compaction
// checkpoint、工具结果回填都用同一个事件类型，只是 `source.kind` 不同。判定写错的地方会**静默**
// 把注入上下文当成回溯边界（用户点「回溯到这里」，结果落在一段系统提示上）。
// 历史上这个判定在 `plan.js` 里既有一份函数、又有两处内联写法。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { isHumanUserMessageEvent } from "../lib/plan.js";

const here = dirname(fileURLToPath(import.meta.url));
const libDir = join(here, "..", "lib");

test("isHumanUserMessageEvent 只认 source.kind === 'user'", () => {
  const human = { type: "user/message", data: { source: { kind: "user" }, message: {} } };
  const injected = { type: "user/message", data: { source: { kind: "runtime-context" } } };
  assert.equal(isHumanUserMessageEvent(human), true);
  assert.equal(isHumanUserMessageEvent(injected), false);
  assert.equal(isHumanUserMessageEvent({ type: "assistant/message", data: {} }), false);
  assert.equal(isHumanUserMessageEvent(null), false);
});

test("host 半没有第二处内联的 source.kind 判定（plan.js 之外）", () => {
  // file-tracking.js 是显式例外：它的文件头规定「刻意不 import 任何东西」（为了脱离宿主与
  // files.js 单测），所以保留一份等价判定，并由本测试的第三条保证两边语义一致。
  const ALLOW = new Set(["file-tracking.js"]);
  /** @type {string[]} */
  const offenders = [];
  for (const name of readdirSync(libDir)) {
    if (!name.endsWith(".js") || name === "plan.js" || name === "client.js") continue;
    if (ALLOW.has(name)) continue;
    const source = readFileSync(join(libDir, name), "utf8");
    if (/source\??\.kind\s*[!=]==\s*"user"/u.test(source)) offenders.push(name);
  }
  assert.deepEqual(offenders, [], `这些文件还在自己判「真人用户消息」：${offenders.join(", ")}`);
});

test("白名单里的副本与 plan.js 判定逐形状一致", async () => {
  const { latestHumanUserSeq } = await import("../lib/file-tracking.js");
  /** @type {Array<[string, any]>} */
  const cases = [
    ["真人消息", { type: "user/message", seq: 3, data: { source: { kind: "user" } } }],
    ["注入上下文", { type: "user/message", seq: 3, data: { source: { kind: "runtime-context" } } }],
    ["assistant", { type: "assistant/message", seq: 3, data: { source: { kind: "user" } } }],
    ["没有 source", { type: "user/message", seq: 3, data: {} }],
  ];
  for (const [label, event] of cases) {
    const session = { id: "s1", snapshotEvents: () => [event] };
    const expected = isHumanUserMessageEvent(event) ? event.seq : 0;
    assert.equal(latestHumanUserSeq(session), expected, `${label} 的分类与 plan.js 不一致`);
  }
});
