// @ts-check
// 线程行渲染的**结构级回归网**（ADR 0030 Stage 4a）。
//
// 为什么需要：`threadRowView`（1,599 行）从 `ProjectDetail` 搬进了 `lib/client.thread-row.js`，
// 现在只吃 `(row, focused, ctx)` —— 于是可以直接单测，不必再靠真机点一遍。
// 这里锁三件事：
//   ① 行的锚点与状态映射（`data-projects-thread-row` / `-state`）；
//   ② 各状态下渲染出的 `data-projects-*` 锚点集合（结构快照，抗重构）；
//   ③ 文案走 `t()` 键名（不硬编码中文）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  createHooks,
  installBrowserGlobals,
  serializeElement,
} from "../../../scripts/lib/client-test-runtime.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHUNK = join(HERE, "..", "lib", "client.thread-row.js");
const CHUNK_ID = "@kangyishuai/dsh-projects/client.thread-row.js";

/** ctx 里需要是函数的名字（其余一律给 no-op）。 */
const FN_NAMES = new Set(["cleanThreadTitle", "glyph", "durationLabel", "uiIcon"]);

/**
 * 加载 chunk 并返回 `threadRowView`。
 * @returns {{ render: (row: any, focused: boolean, ctx: Record<string, any>) => any, restore: () => void }}
 */
function loadThreadRow() {
  const hooks = createHooks();
  const browser = installBrowserGlobals();
  new Function(readFileSync(CHUNK, "utf8"))();
  const definition = /** @type {any} */ (browser.definitionOf(CHUNK_ID));
  assert.ok(definition, "chunk 必须向 __ModuleLoader__ 注册");

  const h = hooks.React.createElement;
  const styles = new Proxy({}, { get: () => ({}) });
  const T = new Proxy({}, { get: () => "#000" });
  const text = (/** @type {any} */ _t, /** @type {string} */ key, /** @type {any} */ params) =>
    params ? `${key}(${Object.keys(params).join(",")})` : key;
  // 同步 thenable（client 半的调用风格是 `call(...).then(ok, err)`）；这里只需要不抛错。
  const call = () => {
    /** @type {any} */
    const thenable = {
      // biome-ignore lint/suspicious/noThenProperty: 测试桩，模拟同步 thenable（见上）
      then: (/** @type {any} */ ok) => {
        if (typeof ok === "function") ok({ ok: true });
        return thenable;
      },
      catch: () => thenable,
    };
    return thenable;
  };
  const mod = definition.factory();
  const render = mod({ h, styles, T, text, call });
  return { render, restore: () => browser.restore() };
}

/** 渲染用的 ctx：60 个依赖里除少数会改变输出形态的，其余都给 no-op。 */
function makeCtx(/** @type {any} */ row, /** @type {Record<string, any>} */ overrides = {}) {
  /** @type {Record<string, any>} */
  const ctx = {
    t: (/** @type {string} */ key) => key,
    api: { ctx: { connection: { rpc: { call: async () => ({}) } } } },
    data: { threads: {}, progress: null, liveProject: null },
    project: { id: "prj_1", dirs: ["/tmp/proj"], policy: {} },
    props: {},
    row,
    load: () => {},
    ensureMisc: () => null,
    EmptyComponent: () => null,
    stepRing: () => null,
    popover: null,
  };
  for (const name of [
    "api",
    "applyModel",
    "artifactCardFor",
    "autofixFor",
    "busyAction",
    "chipButton",
    "cleanThreadTitle",
    "colorScheme",
    "createPrFor",
    "data",
    "durationLabel",
    "EmptyComponent",
    "ensureMisc",
    "expandedThread",
    "glyph",
    "inlineCenter",
    "inlineRowGap4",
    "isImeConfirmKey",
    "load",
    "markUnread",
    "menuItemProps",
    "menuItemStyle",
    "mergeArm",
    "minWidthStack",
    "modelEffortPick",
    "modelOptions",
    "modelPick",
    "modelSelection",
    "Popover",
    "prBarClosed",
    "prInfo",
    "project",
    "props",
    "reclaimDir",
    "removeThread",
    "resolveRow",
    "rowGap6",
    "rowGap8",
    "setArtifactViewer",
    "setExpandedThread",
    "setMergeArm",
    "setModelEffortPick",
    "setModelPick",
    "setPrBarClosed",
    "setSteerDraft",
    "setStepsHoverId",
    "setThreadAction",
    "setThreadHover",
    "setThreadMenu",
    "setThreadOk",
    "steerDraft",
    "steerThreadNow",
    "stepRing",
    "stepsHoverId",
    "t",
    "threadAction",
    "threadHover",
    "threadMenu",
    "uiIcon",
  ]) {
    ctx[name] = FN_NAMES.has(name) ? (/** @type {any} */ value) => String(value ?? "") : () => null;
  }
  return { ...ctx, ...overrides };
}

/** 一条「工作中」的线程行夹具。 */
function workingRow(/** @type {Record<string, any>} */ overrides = {}) {
  return {
    sessionId: "sess-1",
    title: "修复登录",
    view: { state: "working" },
    subtitleKind: "",
    subtitle: "",
    subtitleDetail: "",
    currentTool: "",
    commits: 0,
    prNumber: 0,
    ...overrides,
  };
}

/**
 * 把渲染树压成「结构快照」：元素类型序列 + `data-projects-*` 锚点集合。
 * 不比对样式与文案（那些由其它用例/真机覆盖），只锁结构，避免改个颜色就红。
 * @param {any} node
 */
function shapeOf(node) {
  /** @type {string[]} */
  const types = [];
  /** @type {string[]} */
  const anchors = [];
  /** @param {any} current */
  const walk = (current) => {
    if (current === null || current === undefined) return;
    if (Array.isArray(current)) {
      for (const child of current) walk(child);
      return;
    }
    if (typeof current !== "object") return;
    if (typeof current.type === "string") types.push(current.type);
    for (const key of Object.keys(current.props ?? {})) {
      if (key.startsWith("data-projects-") || key === "data-modal-autofocus") anchors.push(key);
    }
    walk(current.children ?? current.props?.children);
  };
  walk(serializeElement(node));
  return { types: [...new Set(types)].sort(), anchors: [...new Set(anchors)].sort() };
}

test("线程行：锚点带 sessionId 与状态（working）", () => {
  const { render, restore } = loadThreadRow();
  try {
    const row = workingRow();
    const tree = render(row, false, makeCtx(row));
    const ser = serializeElement(tree);
    assert.equal(ser.type, "div");
    assert.equal(ser.props["data-projects-thread-row"], "sess-1");
    assert.equal(ser.props["data-projects-thread-state"], "working");
  } finally {
    restore();
  }
});

test("线程行：状态映射（failed / waiting-user / idle / resolved）", () => {
  const { render, restore } = loadThreadRow();
  try {
    for (const state of ["failed", "waiting-user", "idle", "resolved"]) {
      const row = workingRow({ view: { state } });
      const ser = serializeElement(render(row, false, makeCtx(row)));
      assert.equal(
        ser.props["data-projects-thread-state"],
        state,
        `状态 ${state} 必须原样落到锚点上`,
      );
    }
  } finally {
    restore();
  }
});

test("线程行：文案全部走 t() 键名（不硬编码中文）", () => {
  const { render, restore } = loadThreadRow();
  try {
    const row = workingRow({ currentTool: "Read" });
    const text = JSON.stringify(serializeElement(render(row, false, makeCtx(row))));
    assert.match(text, /detail\./, "渲染结果里应出现 locale 键名（t 桩返回 key）");
    // 行里出现的中文只应来自**夹具数据**（标题/工具名），不该有硬编码文案
    const hardcoded = text.match(/[\u4e00-\u9fa5]+/gu) ?? [];
    const allowed = new Set(["修复登录"]);
    const unexpected = hardcoded.filter((piece) => !allowed.has(piece));
    assert.deepEqual(unexpected, [], `渲染代码里出现了硬编码中文：${unexpected.join(", ")}`);
  } finally {
    restore();
  }
});

test("线程行：结构快照（元素类型 + data-* 锚点集合）", () => {
  const { render, restore } = loadThreadRow();
  try {
    const row = workingRow();
    assert.deepEqual(shapeOf(render(row, false, makeCtx(row))), {
      types: ["[Component]", "button", "div", "span"],
      anchors: [
        "data-projects-row-artifact-count",
        "data-projects-thread-dot",
        "data-projects-thread-expand",
        "data-projects-thread-expanded",
        "data-projects-thread-focused",
        "data-projects-thread-host-menu",
        "data-projects-thread-meta",
        "data-projects-thread-pill",
        "data-projects-thread-resolved-at",
        "data-projects-thread-row",
        "data-projects-thread-state",
        "data-projects-thread-steps",
        "data-projects-thread-steps-hover",
        "data-projects-thread-steps-state",
        "data-projects-thread-subtitle",
        "data-projects-thread-title",
        "data-projects-thread-unread",
      ],
    });
  } finally {
    restore();
  }
});
