// @ts-check
// 契约：**宿主命令回执的格式与 client 卡片的去回显逻辑是同一份约定**。
//
// 背景：`lib/command-text.js` 的 `commandReply` 保证「第一行永远是原始命令行」，
// client 的 `commandCardView` 据此把这一行从正文里去掉（卡片标头已经显示同一行）。
// 但既有 client 测试用的是**手写的回执文本**——宿主渲染格式一改（不再回显、或改成 `/advisor: …`），
// 样例仍然「合理」，卡片却会把命令行重复显示一遍，或正文被整段吞掉。
//
// 这条测试拿**真实的** `commandReply` 输出喂给**真实的** client 解析函数。
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { loadClientModule } from "../../../scripts/lib/client-test-runtime.mjs";
import { commandReply } from "../lib/command-text.js";

const CLIENT = join(import.meta.dirname, "..", "lib", "client.js");

/** 载入 client 的 `__test` 纯函数面。 @returns {any} */
function clientApi() {
  const hooks = {
    React: {
      createElement: (
        /** @type {any} */ type,
        /** @type {any} */ props,
        /** @type {any[]} */ ...children
      ) => ({
        type,
        props: { ...(props ?? {}), children },
      }),
      useState: (/** @type {any} */ initial) => [initial, () => {}],
      useRef: (/** @type {any} */ initial) => ({ current: initial }),
      useEffect: () => {},
      useMemo: (/** @type {any} */ factory) => factory(),
      useCallback: (/** @type {any} */ fn) => fn,
      useSyncExternalStore: () => ({}),
      Fragment: Symbol("Fragment"),
    },
  };
  return /** @type {any} */ (loadClientModule(CLIENT, hooks).api);
}

test("宿主回执的第一行回显，被卡片正文正确剥掉", () => {
  const api = clientApi();
  const body = "模式：off\n顾问：未配置";
  const text = commandReply(" status", body);
  const view = api.commandCardView({
    name: "advisor",
    args: " status",
    outcome: { kind: "success", text },
  });
  assert.equal(view.hasEcho, true, `宿主必须回显命令行（回执为：${text}）`);
  assert.equal(view.body, body, "去掉回显后正文应与宿主正文一致");
  assert.equal(view.line, "/advisor status", "卡片标头仍显示完整命令行");
});

test("多行正文里的后续行不会被误当成回显", () => {
  const api = clientApi();
  const body = "/advisor 出现在正文第二行时不该被当成回显\n模式：shadow";
  const text = commandReply(" doctor", body);
  const view = api.commandCardView({
    name: "advisor",
    args: " doctor",
    outcome: { kind: "success", text },
  });
  assert.equal(view.hasEcho, true);
  assert.equal(view.body, body, "只剥第一行，其余原样保留");
});
