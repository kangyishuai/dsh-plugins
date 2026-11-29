// @ts-check
// 契约：一次回溯的「聊天影响面」四个数字**只由 `plan.js` 的 `chatImpact` 算**。
//
// 为什么：`removedCount` / `removedMessageCount` / `tokens` 曾经在「执行响应」「审计记录」
// 「预览回执」三处各算一遍（`plan.shadowedSeqs.length` 出现 4 次）。三处漂移时不会报错，
// 只会让**用户看到的回执与落盘的审计不一致**——而它俩本该描述同一件事。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { chatImpact } from "../lib/plan.js";

const here = dirname(fileURLToPath(import.meta.url));
const libDir = join(here, "..", "lib");

test("chatImpact 产出四个数字且口径一致", () => {
  const events = [
    { seq: 0, type: "user/message", data: { source: { kind: "user" } } },
    {
      seq: 1,
      type: "assistant/message",
      data: { message: { content: [{ type: "text", text: "hi" }] } },
    },
  ];
  const plan = { targetSeq: 1, shadowedSeqs: [1] };
  const impact = chatImpact(events, plan, { estimateTokens: (_e, seqs) => seqs.length * 10 });
  assert.deepEqual(impact, {
    // seq 1 是被遮蔽的 assistant 消息（content 非空）→ 计 1 条可见消息
    removedCount: 1,
    removedMessageCount: 1,
    tokens: 10,
    crossesOpenToolCall: false,
  });
});

test("其它模块不许再自己算这四个数字（除 plan.js）", () => {
  /** @type {string[]} */
  const offenders = [];
  for (const name of readdirSync(libDir)) {
    if (!name.endsWith(".js") || name === "plan.js" || name === "client.js") continue;
    const source = readFileSync(join(libDir, name), "utf8");
    if (/plan\.shadowedSeqs\.length/u.test(source))
      offenders.push(`${name}: plan.shadowedSeqs.length`);
    if (/countVisibleMessages\(/u.test(source)) offenders.push(`${name}: countVisibleMessages(`);
  }
  assert.deepEqual(offenders, [], `这些文件又自己算影响面了：${offenders.join(", ")}`);
});
