// @ts-check
// 工具动作表的契约测试：**tools.js 用到的每个 handler 名字都必须在这张表里**。
//
// 这张表以前是 50 条一一手写，加动作时容易只加 action 不加表项，表现是「模型调用工具报
// unknown handler」。现在 41 条纯转发由名单生成，本测试对照 tools.js 源码里的
// `handlers.<name>` 逐个检查；另有一条检查名单里的每个动作在 actions 上真的存在。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { buildToolHandlers, FORWARDED_TOOL_ACTIONS } from "../lib/tool-handlers.js";

const here = dirname(fileURLToPath(import.meta.url));
const toolsSource = readFileSync(join(here, "..", "lib", "tools.js"), "utf8");

/** 一个「任何方法都存在」的假 actions：用于检查表项齐全。 */
function fakeActions() {
  /** @type {Record<string, any>} */
  const calls = {};
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined;
        return (/** @type {any[]} */ ...args) => {
          calls[prop] = args;
          return { ok: true, method: prop, args };
        };
      },
    },
  );
}

/** @param {Record<string, any>} [storeOver] */
function build(storeOver = {}) {
  return buildToolHandlers({
    actions: fakeActions(),
    store: {
      lastOpenedProjectId: () => "p1",
      listBuilderSessions: () => new Set(["s-builder"]),
      ...storeOver,
    },
    accessState: () => ({ waiting: false }),
    provenance: () => ({ source: "ui" }),
  });
}

test("tools.js 里用到的每个 handler 都存在（漏加会在这里红）", () => {
  const handlers = build();
  const used = new Set([...toolsSource.matchAll(/handlers\.([a-zA-Z0-9_]+)/gu)].map((m) => m[1]));
  assert.ok(used.size > 10, "tools.js 的 handler 引用数量异常");
  for (const name of used) {
    assert.equal(typeof handlers[name], "function", `handler 表缺 ${name}`);
  }
});

test("纯转发名单：每个动作在 actions 上都存在（名单与实现不漂移）", () => {
  const actions = /** @type {Record<string, any>} */ (fakeActions());
  for (const name of FORWARDED_TOOL_ACTIONS) {
    assert.equal(typeof actions[name], "function");
  }
  // 名单内的名字转发时参数与返回值原样透传
  const handlers = build();
  const addEvidence = /** @type {any} */ (handlers.addEvidence);
  assert.deepEqual(addEvidence("p1", { text: "x" }), {
    ok: true,
    method: "addEvidence",
    args: ["p1", { text: "x" }],
  });
});

test("特殊项：改名的、走 store 的都按约定工作", () => {
  const handlers = build();
  assert.equal(handlers.getProject("p1").method, "detail", "getProject 映射到 actions.detail");
  assert.equal(handlers.rememberProject("exec", "p1").method, "remember");
  assert.equal(handlers.lastOpenedProjectId(), "p1");
  assert.equal(handlers.isBuilderSession("s-builder"), true);
  assert.equal(handlers.isBuilderSession("other"), false);
  assert.deepEqual(handlers.accessState(), { waiting: false });
  assert.deepEqual(handlers.provenanceInfo(), { source: "ui" });
});
