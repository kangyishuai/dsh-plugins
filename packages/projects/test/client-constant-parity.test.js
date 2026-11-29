// @ts-check
// client 半（classic script）与 host 半的**手抄常量**对照测试。
//
// 为什么手抄：client 是 classic script，不能 import host 模块，所以「危险开关键 / PR 档位 /
// 可预授权动作」这三张表在两边各有一份。它们都是安全面（打开哪个开关、能预授权什么动作），
// 漂移的后果是「界面能选、宿主拒绝」或更糟——界面少列一个键，用户就永远打不开那个开关。
// 三张表此前只有一张（产物解析）有 parity 测试，这里补上其余。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { PR_TIERS } from "../lib/autopr.js";
import {
  DANGER_ACTIONS,
  DANGER_KEYS,
  POLICY_GRANT_ACTIONS,
  switchForAction,
} from "../lib/executor.js";

const CLIENT = readFileSync(
  join(fileURLToPath(new URL("../lib/", import.meta.url)), "client.js"),
  "utf8",
);

/**
 * 从 client.js 的源码里取一个 `var NAME = [ ... ];` 的字面量数组。
 * @param {string} name
 * @returns {string[]}
 */
function clientArray(name) {
  const match = new RegExp(`var ${name} = \\[([\\s\\S]*?)\\];`, "u").exec(CLIENT);
  assert.ok(match, `client.js 里找不到 ${name}`);
  return [...match[1].matchAll(/"([^"]+)"/gu)].map((item) => item[1]);
}

test("危险开关键：client 与 lib/executor.js 的 DANGER_KEYS 一致（安全面，不许漂移）", () => {
  assert.deepEqual(clientArray("DANGER_KEYS").sort(), [...DANGER_KEYS].sort());
});

test("PR 档位：client 与 lib/autopr.js 的 PR_TIERS 一致", () => {
  assert.deepEqual(clientArray("PR_TIERS"), [...PR_TIERS]);
});

test("可预授权动作：client 与 lib/executor.js 的 POLICY_GRANT_ACTIONS 一致", () => {
  assert.deepEqual(clientArray("PREAPPROVE_ACTIONS").sort(), [...POLICY_GRANT_ACTIONS].sort());
});

test("每个危险动作映射到的开关键都在 DANGER_KEYS 里（新增动作忘加键会被抓住）", () => {
  for (const action of DANGER_ACTIONS) {
    const key = switchForAction(action);
    assert.ok(key !== "", `${action} 没有映射到任何危险开关`);
    assert.ok(DANGER_KEYS.includes(key), `${action} 映射到未知开关 ${key}`);
  }
  // 映射是函数：六个键都应该至少被一个动作用到（否则是死开关）
  const used = new Set(DANGER_ACTIONS.map((action) => switchForAction(action)));
  for (const key of DANGER_KEYS) {
    assert.ok(used.has(key), `${key} 没有任何动作使用（死开关或映射漏了）`);
  }
});
