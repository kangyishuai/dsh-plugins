// @ts-check
// 契约：宿主适配层（`session-view.js`）**不碰 ctx、不 import 宿主包**，能力由调用方注入。
//
// 为什么：这三个方法（取会话 / 模型路由 / 界面语言）原来长在 service 类上，跟着 ctx 走。
// 现在它们只接收 `services` 与 `config`，于是可以脱离宿主实例单测——这也是「深模块」的样子：
// 接口小（入参就是它要的能力），复杂部分（回退顺序）封在里面。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { localeName, routeFor } from "../lib/session-view.js";

const root = join(import.meta.dirname, "..");

test("routeFor：设置优先，其次会话当前模型，最后宿主默认", () => {
  const session = { id: "s1" };
  // 1) 设置里显式指定
  assert.deepEqual(routeFor({}, session, { provider: "p", model: "m" }), {
    provider: "p",
    model: "m",
  });
  // 2) 会话当前模型
  const agents = { get: () => ({ model: { current: () => ({ provider: "p2", model: "m2" }) } }) };
  assert.deepEqual(routeFor({ agents }, session, { provider: "", model: "" }), {
    provider: "p2",
    model: "m2",
  });
  // 3) 宿主默认模型
  const agentDefaultModel = { currentSelection: () => ({ provider: "p3", model: "m3" }) };
  assert.deepEqual(
    routeFor({ agents: { get: () => undefined }, agentDefaultModel }, session, {
      provider: "",
      model: "",
    }),
    { provider: "p3", model: "m3" },
  );
  // 4) 都没有 → 抛错（调用方按失败处理）。注意 settings 必须显式给空串：缺字段时 `undefined !== ""`
  //    会把「没配置」误判成「配置了」，这也是这个函数的一个隐含前提。
  assert.throws(
    () => routeFor({ agents: { get: () => undefined } }, session, { provider: "", model: "" }),
    /no model route/u,
  );
});

test("localeName：配置为空时回 auto", () => {
  assert.equal(localeName({}), "auto");
  assert.equal(localeName({ locale: "zh" }), "zh");
});

test("适配层不 import 任何模块（能力全靠注入，因此可脱离宿主单测）", () => {
  const source = readFileSync(join(root, "lib", "session-view.js"), "utf8");
  const imports = [...source.matchAll(/^import .*$/gmu)].map((match) => match[0]);
  assert.deepEqual(
    imports,
    [],
    `session-view 不该 import 任何东西（实际：${imports.join(" / ")}）`,
  );
});
