// @ts-check
// 契约：动作词表**只有一个权威**（`lib/actions.js`），子集必须真的是子集。
//
// 为什么：申请面（tools）与执行面（executor）此前各写一份「同一集合」；
// 子集（可预授权 / 文件夹闸门）又各自硬编码。漂移的表现是静默的：
// 「审批收下了执行器永远拒绝的动作」（点了没反应），或「执行器接受未经审批的动作」（更危险）。
import assert from "node:assert/strict";
import { test } from "node:test";

import { DANGEROUS_ACTIONS, FOLDER_GATED_ACTIONS, POLICY_GRANT_ACTIONS } from "../lib/actions.js";
import { DANGER_ACTIONS } from "../lib/executor.js";
import { REQUESTABLE_ACTIONS } from "../lib/tools.js";

test("申请面与执行面共享同一个动作集合（不是两份相等副本）", () => {
  assert.equal(REQUESTABLE_ACTIONS, DANGEROUS_ACTIONS);
  assert.equal(DANGER_ACTIONS, DANGEROUS_ACTIONS);
});

test("可预授权集合是真子集，且排除 merge / push-protected-branch", () => {
  for (const action of POLICY_GRANT_ACTIONS) {
    assert.ok(DANGEROUS_ACTIONS.includes(action), `${action} 不在危险动作全集里`);
  }
  assert.equal(
    POLICY_GRANT_ACTIONS.includes("merge"),
    false,
    "merge 只接受 approval-event，不能预授权",
  );
  assert.equal(
    POLICY_GRANT_ACTIONS.includes("push-protected-branch"),
    false,
    "受保护分支推送必须逐次审批，不能预授权",
  );
});

test("文件夹闸门集合是真子集", () => {
  assert.ok(FOLDER_GATED_ACTIONS.length > 0);
  for (const action of FOLDER_GATED_ACTIONS) {
    assert.ok(DANGEROUS_ACTIONS.includes(action), `${action} 不在危险动作全集里`);
  }
});
