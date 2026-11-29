// @ts-check
// `scripts/lib/client-test-runtime.mjs` 的自测：它是 10 个 client 测试文件共用的渲染基线，
// 自己坏了会让那些测试同时失真（或更糟：静默给出错误渲染结果）。
import assert from "node:assert/strict";
import { test } from "node:test";

import { createHooks, serializeElement } from "../lib/client-test-runtime.mjs";

test("serializeElement：字符串/数字/null/数组", () => {
  assert.equal(serializeElement("hi"), "hi");
  assert.equal(serializeElement(3), "3");
  assert.equal(serializeElement(null), null);
  assert.deepEqual(serializeElement(["a", null, "b"]), ["a", "b"]);
});

test("serializeElement：元素树结构 + 丢弃函数 props 与函数 children", () => {
  const hooks = createHooks();
  const tree = hooks.React.createElement(
    "div",
    { className: "row", onClick: () => {}, "data-x": 1 },
    hooks.React.createElement("span", null, "文本"),
    () => null,
    "尾巴",
  );
  assert.deepEqual(serializeElement(tree), {
    type: "div",
    props: { className: "row", "data-x": 1 },
    children: [{ type: "span", props: {}, children: ["文本"] }, "尾巴"],
  });
});

test("serializeElement：组件元素标成 [名字]（快照里能看出是哪个组件）", () => {
  const hooks = createHooks();
  function Widget() {
    return null;
  }
  const tree = hooks.React.createElement(Widget, { title: "t" }, "x");
  assert.deepEqual(serializeElement(tree), {
    type: "[Widget]",
    props: { title: "t" },
    children: ["x"],
  });
});

test("createHooks：状态更新触发同步重渲染；useMemo 按 deps 缓存", () => {
  const hooks = createHooks();
  let renders = 0;
  let memoCalls = 0;
  let setter = (/** @type {number} */ _next) => {};
  function Counter() {
    renders += 1;
    const [value, set] = hooks.React.useState(0);
    setter = set;
    const doubled = hooks.React.useMemo(() => {
      memoCalls += 1;
      return value * 2;
    }, [value]);
    return hooks.React.createElement("span", { "data-value": value }, String(doubled));
  }
  const fiber = hooks.mount(Counter, {});
  assert.equal(renders, 1);
  assert.equal(fiber.element.props.children[0], "0");
  setter(2);
  hooks.flush();
  assert.equal(renders, 2);
  assert.equal(fiber.element.props.children[0], "4");
  assert.equal(memoCalls, 2, "deps 变了才重算");
});

test("createHooks：umount 跑 effect cleanup", () => {
  const hooks = createHooks();
  let cleaned = 0;
  function Ticker() {
    hooks.React.useEffect(
      () => () => {
        cleaned += 1;
      },
      [],
    );
    return null;
  }
  const fiber = hooks.mount(Ticker, {});
  hooks.unmount(fiber);
  assert.equal(cleaned, 1);
});

test("findElement 深度优先找回锚点，找不到返回 undefined", async () => {
  const { findElement } = await import("../lib/client-test-runtime.mjs");
  const hooks = createHooks();
  const tree = hooks.React.createElement(
    "div",
    { "data-projects-root": "" },
    hooks.React.createElement("span", { "data-projects-row": "a" }, "A"),
    hooks.React.createElement("span", { "data-projects-row": "b" }, "B"),
  );
  const row = findElement(tree, (node) => node?.props?.["data-projects-row"] === "b");
  assert.equal(row.props.children[0], "B");
  assert.equal(
    findElement(tree, () => false),
    undefined,
  );
});
