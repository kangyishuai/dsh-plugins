// @ts-check
// 契约：**宿主渲染的工具行与客户端解析的格式是同一份约定**。
//
// 背景：client 半从工具结果文本里认领 artifact id，格式由 `lib/tool.js` 的 `renderToolOutput` 生成。
// 客户端解析逻辑有充分单测，但那些用例用的是**手写的样例文本**——宿主渲染格式一改（分隔符、字段顺序、
// 值的形状），样例仍然「合理」，客户端却会解析失败，表现是时间线行不再高亮/不再指向正确产物。
//
// 这条测试把两半接起来：拿**真实的** renderToolOutput 输出喂给**真实的** client 解析函数。
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { loadClientModule } from "../../../scripts/lib/client-test-runtime.mjs";
import { renderToolOutput } from "../lib/tool.js";

const CLIENT = join(import.meta.dirname, "..", "lib", "client.js");

/** 取宿主渲染结果里的第一段纯文本。 @param {any} value @returns {string} */
function renderedText(value) {
  const blocks = renderToolOutput(undefined, value);
  const first = Array.isArray(blocks) ? blocks[0] : undefined;
  return typeof first?.text === "string" ? first.text : "";
}

/**
 * 载入 client 的纯函数导出（`exports.__test`）。
 * @returns {{ pickIdFromText: (text: string) => string | undefined }}
 */
function clientHelpers() {
  const loaded = loadClientModule(CLIENT, {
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
  });
  return /** @type {any} */ (loaded.module).__test;
}

test("宿主渲染的 artifact 行，客户端能认出同一个 id", () => {
  const { pickIdFromText } = clientHelpers();
  const id = "q3-报告-2026";
  const text = renderedText({
    ok: true,
    action: "publish",
    id,
    title: "Q3 报告",
    kind: "html",
    version: 2,
    bytes: 42,
  });
  assert.notEqual(text, "", "宿主必须渲染出非空文本");
  assert.equal(pickIdFromText(text), id, `客户端要从真实渲染结果里认出 id（渲染为：${text}）`);
});

test("标题里含分隔符也不截错 id（两端对同一个约定负责）", () => {
  const { pickIdFromText } = clientHelpers();
  const id = "weekly-report-81a3cf";
  const text = renderedText({
    ok: true,
    action: "publish",
    id,
    title: "周报 · 2026 Q4",
    kind: "markdown",
    version: 3,
    bytes: 100,
  });
  assert.equal(pickIdFromText(text), id);
});

test("list 结果与失败结果不劫持 id 认领（负向）", () => {
  const { pickIdFromText } = clientHelpers();
  const listText = renderedText({
    ok: true,
    action: "list",
    artifacts: [{ id: "a-1", title: "t", kind: "html", latest: 1, bytes: 10 }],
    summary: { count: 1, bytes: 10 },
  });
  assert.equal(
    pickIdFromText(listText),
    undefined,
    `list 行不该被当成 publish 行（渲染为：${listText}）`,
  );
  const failedText = renderedText({ ok: false, error: "boom" });
  assert.equal(pickIdFromText(failedText), undefined);
});

test("失败行与列表行：客户端 infoRow 也能认（两端同一个格式约定）", () => {
  const { infoRowOf } = /** @type {any} */ (clientHelpers());
  // 失败：宿主渲染 `artifact failed: <原因>`；客户端要把它认成错误行并取到原因。
  const failed = renderedText({ ok: false, error: "disk full" });
  const row = infoRowOf({ block: { content: [{ type: "text", text: failed }] } }, "publish");
  assert.equal(row.error.startsWith("失败"), true, `失败行要显示错误（渲染为：${failed}）`);
  assert.match(row.error, /disk full/u, "原因要原样带出来");

  // 列表：宿主渲染 `<N> artifact(s)...` / `No artifacts yet.`；客户端据此显示条数。
  const listText = renderedText({
    ok: true,
    action: "list",
    artifacts: [{ id: "a-1", title: "t", kind: "html", latest: 1, bytes: 10 }],
    summary: { count: 1, bytes: 10 },
  });
  const listRow = infoRowOf({ block: { content: [{ type: "text", text: listText }] } }, "list");
  assert.match(listRow.detail, /1 项/u, `列表行要显示条数（渲染为：${listText}）`);

  const emptyText = renderedText({ ok: true, action: "list", artifacts: [], summary: undefined });
  const emptyRow = infoRowOf({ block: { content: [{ type: "text", text: emptyText }] } }, "list");
  assert.match(emptyRow.detail, /0 项/u, `空列表要显示 0 项（渲染为：${emptyText}）`);
});
