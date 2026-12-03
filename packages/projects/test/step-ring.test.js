// @ts-check
// `stepRing` 的快照测试 —— P7 的第一个试点（已随 M4 搬进 client.artifact-view.js chunk）。
//
// 它是 `ProjectDetail`（7,189 行）里唯一「无闭包依赖」的渲染块，被提到文件作用域后可以
// 用共享渲染运行时拍成稳定结构。以后拆更大的块（`threadRowView` 1,603 行）都走同一条路：
// **提出去 → 用序列化快照证明结构没变 → 才继续**。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { serializeElement } from "../../../scripts/lib/client-test-runtime.mjs";

const chunkPath = join(
  dirname(new URL(import.meta.url).pathname),
  "..",
  "lib",
  "client.artifact-view.js",
);

/** 从源码里取出文件作用域的 `stepRing` 并求值（client 是 classic script，不能 import）。 */
function loadStepRing() {
  const source = readFileSync(chunkPath, "utf8");
  const match = /(function stepRing\(done, total\) \{[\s\S]*?\n {6}\})/u.exec(source);
  assert.ok(match, "client.artifact-view.js 里找不到 stepRing");
  // 它依赖模块级的 `h` 与主题 `T`；两者用最小桩即可（本测试只关心结构，不关心颜色值）。
  const sandbox = {
    h: (/** @type {any} */ type, /** @type {any} */ props, /** @type {any[]} */ ...children) => ({
      type,
      props: { ...(props || {}), children },
    }),
    T: { border: "border", accentText: "accent" },
  };
  vm.createContext(sandbox);
  vm.runInContext(`${match[1]}\nthis.stepRing = stepRing;`, sandbox);
  return /** @type {any} */ (sandbox).stepRing;
}

const stepRing = loadStepRing();

test("stepRing 结构快照：外层 svg + 两个圆（底环 + 进度环）", () => {
  const tree = serializeElement(stepRing(2, 4));
  assert.equal(tree.type, "svg");
  assert.equal(tree.props["data-projects-step-ring"], "2/4");
  assert.equal(tree.props["aria-hidden"], "true");
  assert.equal(tree.props.width, 18);
  assert.equal(tree.children.length, 2);
  assert.equal(tree.children[0].type, "circle");
  assert.equal(tree.children[1].type, "circle");
  // 进度环的 dasharray 是「已完成弧长 总周长」两段
  const dash = String(tree.children[1].props.strokeDasharray);
  assert.equal(dash.split(" ").length, 2);
});

test("stepRing 边界：total 为 0 时不画进度弧（比率为 0），data 锚点如实反映", () => {
  const tree = serializeElement(stepRing(0, 0));
  assert.equal(tree.props["data-projects-step-ring"], "0/0");
  const dash = String(tree.children[1].props.strokeDasharray);
  assert.match(dash, /^0\.00 /u, "没有 todo 时不画弧");
});

test("stepRing 边界：done 超过 total 时封顶到 100%", () => {
  const capped = String(serializeElement(stepRing(9, 3)).children[1].props.strokeDasharray);
  const full = String(serializeElement(stepRing(3, 3)).children[1].props.strokeDasharray);
  assert.equal(capped, full, "超额完成与全部完成画出同样的弧");
});
