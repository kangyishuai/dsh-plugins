// @ts-check
// 契约：征询流程的可变状态**只住在 `this.adviceState` 一个容器里**。
//
// 为什么：`runAdvisor`（557 行）要读写 7 个可变字段，其中 `lastResult` / `seen` 会被整体重新赋值。
// 收成一个容器后，这段流程才能整体搬进 host-free 模块（只拿到一个引用），
// 而不需要 7 个 getter/setter 桥。如果这些字段又变回 service 的独立属性，那次抽取就没法做了。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const serviceSource = readFileSync(join(import.meta.dirname, "..", "lib", "service.js"), "utf8");

/** 必须住在 adviceState 里的字段。 */
const STATE_FIELDS = [
  "counters",
  "delivered",
  "inflight",
  "lastDeliveryTurn",
  "lastResult",
  "lastSkip",
  "seen",
];

test("状态字段不许再变回 service 的独立属性", () => {
  const offenders = STATE_FIELDS.filter((field) =>
    new RegExp(`^    this\\.${field} = `, "mu").test(serviceSource),
  );
  assert.deepEqual(offenders, [], "这些字段属于 adviceState 容器，不要在构造函数里另开一份");
});

test("容器本身还在构造函数里初始化，且含全部字段", () => {
  const block = /this\.adviceState = \{([\s\S]*?)\n {4}\};/u.exec(serviceSource);
  assert.ok(block, "构造函数里找不到 adviceState 初始化");
  for (const field of STATE_FIELDS) {
    assert.match(block[1], new RegExp(`\\b${field}:`, "u"), `adviceState 缺字段 ${field}`);
  }
});

test("会话记录读写必须来自同一宿主模块，旧版不尝试加载新版存储包", async () => {
  const source = /^async function resolveSessionRecords\(.*?^\}/msu.exec(serviceSource)?.[0];
  assert.ok(source);
  const resolveApi = runInNewContext(`${source}\nresolveSessionRecords`);
  const store = { appendPluginRecord() {}, pluginRecordOf() {} };
  const legacy = { appendPluginRecord() {}, pluginRecordOf() {} };
  assert.equal(await resolveApi(legacy, () => assert.fail("旧宿主不含 dsh-session-store")), legacy);
  for (const api of [
    {},
    { appendPluginRecord: legacy.appendPluginRecord },
    { pluginRecordOf: legacy.pluginRecordOf },
  ])
    assert.equal(await resolveApi(api, async () => store), store);
  await assert.rejects(
    resolveApi({}, async () => ({})),
    /session record API unavailable/u,
  );
  await assert.rejects(
    resolveApi({}, async () => {
      throw new Error("load failed");
    }),
    /load failed/u,
  );
});
