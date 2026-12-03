// @ts-check
// client 半纯函数回归（AUD-ARTIFACTS-01 / 03 / A-伪-5）。
//
// client.js 是宿主用 classic script 原样下发的（`window.__ModuleLoader__.load({ factory })`），
// 不能 import、也不能被 Node 直接 import。这里用 `node:vm` 造一个假 `window.__ModuleLoader__`
// 执行**真实源码**，从 factory 返回的 `exports.__test` 上取纯函数与行组件来断言——
// 不复制一份逻辑，避免单测与线上实现漂移。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const CLIENT_URL = new URL("../lib/client.js", import.meta.url);
const PACKAGE_ID = "@kangyishuai/dsh-artifacts";

/** 最小 React 桩：组件定义/调用只需要 createElement 与 hooks 的形状。 */
function reactStub() {
  return {
    /** @param {any} type @param {any} props @param {...any} children */
    createElement(type, props, ...children) {
      return {
        type,
        props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children },
      };
    },
    /** @param {any} initial */
    useState(initial) {
      return [typeof initial === "function" ? initial() : initial, () => {}];
    },
    /** @param {any} _effect */
    useEffect(_effect) {
      // 行组件的 effect 只用来拉列表数据；纯函数/首帧断言的测试里不执行。
    },
    /** @param {any} callback */
    useCallback(callback) {
      return callback;
    },
    /** @param {any} initial */
    useRef(initial) {
      return { current: initial };
    },
  };
}

/** @returns {any} 节点树里的全部文本 */
function textOf(/** @type {any} */ node) {
  if (node === null || node === undefined) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node?.props?.children);
}

/** 执行真实 client.js，拿 `exports.__test`（以及 `inject`/`apply` 做形状断言）。 @returns {Promise<any>} */
async function loadClient() {
  const source = await readFile(CLIENT_URL, "utf8");
  /** @type {any} */
  let definition;
  const window = {
    __ModuleLoader__: {
      /** @param {any} input */
      load(input) {
        definition = input;
      },
    },
    location: { search: "" },
    localStorage: { getItem: () => null, setItem: () => {} },
  };
  const context = vm.createContext({ window, console });
  vm.runInContext(source, context, { filename: "client.js" });
  assert.ok(definition, "client.js must call window.__ModuleLoader__.load");
  assert.equal(definition.id, PACKAGE_ID);
  /** @type {any} */
  const require = (/** @type {string} */ id) => {
    assert.equal(id, "react", "client.js should only require react");
    return reactStub();
  };
  // ADR 0030 铁律 5：手搓 vm 沙箱必须补 `require.async`（同步 thenable），否则 chunk 永远不到货。
  /** @param {string} spec @returns {any} */
  require.async = (spec) => {
    const rel = String(spec).replace(/^\.\//u, "");
    const file = new URL(`../lib/${rel}`, import.meta.url);
    /** @type {any} */
    let captured = null;
    const previous = window.__ModuleLoader__.load;
    window.__ModuleLoader__.load = (/** @type {any} */ input) => {
      captured = input;
    };
    try {
      const code = readFileSync(file, "utf8");
      vm.runInContext(code, context, { filename: rel });
    } finally {
      window.__ModuleLoader__.load = previous;
    }
    assert.ok(captured, `chunk must self-register: ${rel}`);
    const chunkExports = captured.factory(require);
    /** @type {any} */
    const thenable = {
      // biome-ignore lint/suspicious/noThenProperty: 测试桩，模拟同步 thenable
      then: (/** @type {any} */ onFulfilled) => {
        if (typeof onFulfilled === "function") onFulfilled(chunkExports);
        return thenable;
      },
      catch: () => thenable,
    };
    return thenable;
  };
  const exports = definition.factory(require);
  assert.ok(exports, "factory must return module.exports");
  assert.ok(Array.isArray(exports.inject));
  return exports;
}

test("AUD-ARTIFACTS-01：中文/Unicode id 的时间线行能被解析（不再只认 ASCII）", async () => {
  const client = await loadClient();
  const helpers = client.__test;
  assert.ok(helpers, "client.js should expose __test helpers for unit tests");
  const { pickId, pickIdFromText } = helpers;

  // 真实产物形态：slugify 保留中文（test/index.test.js 断言 q3-报告-2026）。
  assert.equal(
    pickIdFromText("artifact q3-报告-2026 · Q3 报告 · v2 · 42 B · html"),
    "q3-报告-2026",
  );
  assert.equal(
    pickIdFromText("artifact 走查产物-c654b0 · 走查产物 · v1 · 10 B · html"),
    "走查产物-c654b0",
  );
  assert.equal(
    pickIdFromText("artifact 报告.v2_最终-abc123 · 标题 · v3 · 1 B · html"),
    "报告.v2_最终-abc123",
  );

  // 分隔符是 ` · `：标题里再出现 ` · ` 也不能截错 id。
  assert.equal(
    pickIdFromText("artifact weekly-report-81a3cf · 周报 · 2026 Q4 · v3 · 100 B · html"),
    "weekly-report-81a3cf",
  );
  // 从 props.block 的文本块里认领（含嵌套的 text content block 形态）。
  assert.equal(
    pickId({
      block: {
        kind: "tool-result",
        content: [{ type: "text", text: "artifact 时间验收-390da5 · 时间验收 · v1 · 12 B · html" }],
      },
    }),
    "时间验收-390da5",
  );
  // 认不出 / 不安全 id → undefined（绝不把 `../etc` 当成 id 去打开页签）。
  assert.equal(pickIdFromText("no artifact line"), undefined);
  assert.equal(pickIdFromText("artifact ../etc · evil"), undefined);
  assert.equal(pickIdFromText("artifact .hidden · x"), undefined);
  assert.equal(pickIdFromText("artifact · empty"), undefined);
});

test("AUD-ARTIFACTS-01：行组件用 Unicode id 渲染，按钮可打开该 id", async () => {
  const client = await loadClient();
  const line = "artifact q3-报告-2026 · Q3 报告 · v4 · 42 B · html";
  const /** @type {any[]} */ opened = [];
  const row = client.__test.ArtifactRow({
    block: { content: [{ type: "text", text: line }] },
    rpc: async () => ({ ok: true, artifacts: [] }),
    open: (/** @type {string} */ id) => opened.push(id),
  });
  assert.equal(row?.props?.["data-dsh-artifact-row"], "q3-报告-2026");
  assert.match(textOf(row), /q3-报告-2026/u);
  assert.match(textOf(row), /打开预览/u);
  // 按钮的 onClick 真的带 id（修复前是 open(undefined) → 打开工件库）。
  const button = row?.props?.children?.find?.(
    (/** @type {any} */ child) => child?.props?.["data-dsh-artifact-open"] !== undefined,
  );
  assert.equal(button?.props?.["data-dsh-artifact-open"], "q3-报告-2026");
  button?.props?.onClick?.();
  assert.deepEqual(opened, ["q3-报告-2026"]);
});

/** 节点树里有没有"打开预览"按钮（info 行不该有）。 @param {any} node @returns {any} */
function findOpenButton(node) {
  if (node === null || node === undefined) return undefined;
  if (typeof node !== "object") return undefined;
  if (node?.props?.["data-dsh-artifact-open"] !== undefined) return node;
  const children = node?.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const hit = findOpenButton(child);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

test("B2：list/read 渲染紧凑中性行（整卡不消失、无预览按钮、不认领 id）", async () => {
  const client = await loadClient();
  const base = {
    rpc: async () => ({ ok: true, artifacts: [] }),
    open: () => {
      throw new Error("list/read rows must not open the preview panel");
    },
  };
  // read：显示 id + 请求的版本；没有预览按钮；不能挂成写摘要行（data-dsh-artifact-row 只属于写 action）。
  const readRow = client.__test.ArtifactRow({
    ...base,
    block: {
      phase: "result",
      kind: "tool-result",
      call: {
        name: "artifact",
        argsRaw: JSON.stringify({ action: "read", id: "q3-报告-2026", version: 2 }),
      },
      content: [{ type: "text", text: "<h1>artifact body</h1>" }],
    },
  });
  assert.equal(readRow?.props?.["data-dsh-artifact-row-info"], "read");
  assert.equal(readRow?.props?.["data-dsh-artifact-row-info-state"], "ok");
  assert.match(textOf(readRow), /Artifact/u);
  assert.match(textOf(readRow), /读取/u);
  assert.match(textOf(readRow), /q3-报告-2026 v2/u);
  assert.equal(findOpenButton(readRow), undefined, "info row must not have a preview button");
  assert.equal(readRow?.props?.["data-dsh-artifact-row"], undefined);

  // list：解析结果首行的条数，给「N 项」。
  const listRow = client.__test.ArtifactRow({
    ...base,
    block: {
      phase: "result",
      kind: "tool-result",
      call: { name: "artifact", argsRaw: JSON.stringify({ action: "list" }) },
      content: [{ type: "text", text: "3 artifact(s), 42 B total:\n- a · t · html · v1 · 1 B" }],
    },
  });
  assert.equal(listRow?.props?.["data-dsh-artifact-row-info"], "list");
  assert.match(textOf(listRow), /列表/u);
  assert.match(textOf(listRow), /3 项/u);
  assert.equal(findOpenButton(listRow), undefined);

  // 空库也有中性行（不是整卡消失）。
  const emptyRow = client.__test.ArtifactRow({
    ...base,
    block: {
      phase: "result",
      kind: "tool-result",
      call: { name: "artifact", argsRaw: JSON.stringify({ action: "list" }) },
      content: [{ type: "text", text: "No artifacts yet." }],
    },
  });
  assert.match(textOf(emptyRow), /0 项/u);

  // start 阶段只有 argsRaw：也要可见（宿主 start→result 会重渲染同一行）。
  const started = client.__test.ArtifactRow({
    ...base,
    block: { phase: "start", argsRaw: JSON.stringify({ action: "list" }) },
  });
  assert.equal(started?.props?.["data-dsh-artifact-row-info"], "list");

  // 失败信封：中性行 + 错误态（不是 null → 整卡空白）；`isError` 形态在这里覆盖。
  for (const action of ["list", "read"]) {
    const failed = client.__test.ArtifactRow({
      ...base,
      block: {
        phase: "result",
        kind: "tool-result",
        call: { name: "artifact", argsRaw: JSON.stringify({ action, id: "gone-000000" }) },
        content: [
          { type: "text", text: "artifact failed: unknown artifact or version: gone-000000" },
        ],
        isError: true,
      },
    });
    assert.equal(failed?.props?.["data-dsh-artifact-row-info"], action);
    assert.equal(failed?.props?.["data-dsh-artifact-row-info-state"], "error");
    assert.match(textOf(failed), /失败/u);
    assert.match(textOf(failed), /unknown artifact/u);
    assert.equal(findOpenButton(failed), undefined);
  }

  // 写 action 仍是原来的摘要行（有按钮）。
  const publish = client.__test.ArtifactRow({
    ...base,
    block: {
      phase: "result",
      kind: "tool-result",
      call: { name: "artifact", argsRaw: JSON.stringify({ action: "publish" }) },
      content: [{ type: "text", text: "artifact ok-abc123 · title · v1 · 3 B · html" }],
    },
  });
  assert.equal(publish?.props?.["data-dsh-artifact-row"], "ok-abc123");
  assert.ok(findOpenButton(publish), "publish/append keep their preview button");
});

test("B2（复审 M8）：失败信封不依赖 isError——正文 `artifact failed:` 前缀也能识别", async () => {
  // 真实工具失败走 `{ ok:false }` 正常结果，宿主不一定置 `isError`；这一路必须被独立钉住，
  // 否则 mutation「只认 isError」仍会全绿（复审 M8）。
  const client = await loadClient();
  for (const action of ["list", "read"]) {
    const failed = client.__test.ArtifactRow({
      rpc: async () => ({ ok: true, artifacts: [] }),
      open: () => {
        throw new Error("failure rows must not open the preview panel");
      },
      block: {
        phase: "result",
        kind: "tool-result",
        call: { name: "artifact", argsRaw: JSON.stringify({ action, id: "gone-000000" }) },
        content: [
          { type: "text", text: "artifact failed: unknown artifact or version: gone-000000" },
        ],
        // 注意：故意不设 isError。
      },
    });
    assert.equal(failed?.props?.["data-dsh-artifact-row-info"], action, `${action} row must stay`);
    assert.equal(failed?.props?.["data-dsh-artifact-row-info-state"], "error");
    assert.match(textOf(failed), /失败/u);
    assert.match(textOf(failed), /unknown artifact/u);
    assert.equal(findOpenButton(failed), undefined);
  }
});

test("B1：CSP meta 注入在任何不可信字节之前；sandbox 去掉 allow-scripts（含绕过对抗用例）", async () => {
  const client = await loadClient();
  const { withPanelCsp, htmlFrameProps } = client.__test;
  const META = '<meta http-equiv="Content-Security-Policy"';
  const CSP_MARK = "Content-Security-Policy";

  // 正常文档：DOCTYPE 之后、`<html>`/`<head>` 之前；样式与图片标记不被破坏。
  const page =
    '<!DOCTYPE html>\n<html><head><style>body{color:red}</style></head><body><img src="data:image/png;base64,AA"></body></html>';
  const injected = withPanelCsp(page);
  assert.ok(injected.startsWith(`<!DOCTYPE html>${META}`), injected.slice(0, 120));
  assert.ok(injected.indexOf(CSP_MARK) < injected.indexOf("<html>"));
  for (const directive of [
    "default-src 'none'",
    "script-src 'none'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    // base-uri 不在 default-src 回落范围里：必须显式写，否则产物可用 <base href> 改导航目标。
    "base-uri 'none'",
    "form-action 'none'",
  ]) {
    assert.ok(injected.includes(directive), `panel CSP must include ${directive}`);
  }
  assert.ok(injected.includes("<style>body{color:red}</style>"));
  assert.ok(injected.includes('src="data:image/png;base64,AA"'));

  // 没有 DOCTYPE 的片段：meta 在文档最前（BOM 之后）。
  assert.ok(withPanelCsp("<p>hi</p>").startsWith(META));
  assert.ok(withPanelCsp("\uFEFF<p>hi</p>").startsWith(`\uFEFF${META}`));

  // 对抗用例：产物在注释 / 属性值 / 脚本字符串里先写一个 `<head`，注入点也不能被带走。
  const bypasses = [
    "<!-- <head> --><html><body>x</body></html>",
    '<html><body><div title="<head>">x</div></body></html>',
    '<script>var s="<head>";</script><p>x</p>',
    "<style>/* <head> */</style><p>x</p>",
    '<!DOCTYPE html><!-- <head> --><html><body data-x="<head>">x</body></html>',
  ];
  for (const payload of bypasses) {
    const hardened = withPanelCsp(payload);
    const metaAt = hardened.indexOf(CSP_MARK);
    assert.ok(metaAt >= 0, `CSP meta missing for ${payload}`);
    // meta 必须出现在所有不可信字节之前：要么紧跟 DOCTYPE，要么就是文档开头（BOM 除外）。
    assert.ok(
      hardened.startsWith(`<!DOCTYPE html>${META}`) ||
        hardened.startsWith(`\uFEFF${META}`) ||
        hardened.startsWith(META),
      `CSP meta must be before any untrusted byte: ${hardened.slice(0, 120)}`,
    );
    assert.ok(metaAt < hardened.indexOf("<head"), `payload must not preempt the meta: ${payload}`);
  }

  // 作者自己写了 CSP 也照样注入（多份策略取交集），且我们的 meta 在最前。
  const authored =
    '<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src *"></head></html>';
  const guarded = withPanelCsp(authored);
  assert.ok(guarded.startsWith(`<!DOCTYPE html>${META}`), guarded.slice(0, 120));
  assert.ok(guarded.includes('content="default-src *"'), "author CSP is preserved");

  // 面板真正用的 iframe：sandbox 完全沙箱（脚本不可能执行，CSP 只是第二道闸）。
  const frame = htmlFrameProps("q3-报告-2026", "Q3 报告", page);
  assert.equal(frame["data-dsh-artifact-frame"], "q3-报告-2026");
  assert.equal(frame.sandbox, "");
  assert.equal(/allow-scripts/u.test(String(frame.sandbox)), false);
  assert.equal(/allow-same-origin/u.test(String(frame.sandbox)), false);
  assert.match(frame.srcDoc, /Content-Security-Policy/u);
  assert.ok(frame.srcDoc.includes("<style>body{color:red}</style>"));
});

/** 在节点树里按锚点找节点（空态提示行）。 @param {any} node @param {string} anchor @returns {any} */
function findAnchor(node, anchor) {
  if (node === null || node === undefined || typeof node !== "object") return undefined;
  if (node?.props?.[anchor] !== undefined) return node;
  const children = node?.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const hit = findAnchor(child, anchor);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

test("U1-20：工件库空态解释「工件是什么、怎么发布」", async () => {
  const client = await loadClient();
  const Library = client.__test.ArtifactLibrary;
  assert.equal(typeof Library, "function", "ArtifactLibrary must be testable from __test");
  const rpc = async () => ({ ok: true, artifacts: [], summary: { count: 0, bytes: 0 } });
  const open = () => {};

  // 全部工件：既有空态文案保留，并多一行「工件是什么 + 怎么发布」的解释。
  const all = Library({ rpc, open, projectId: "" });
  assert.ok(findAnchor(all, "data-dsh-artifact-empty"), "既有空态锚点不能删");
  assert.match(textOf(all), /还没有工件/u);
  const allHint = findAnchor(all, "data-dsh-artifact-empty-hint");
  assert.ok(allHint, "空态要有解释下一步的提示行");
  assert.match(textOf(allHint), /artifact/u);
  assert.match(textOf(allHint), /发布一个/u);

  // 项目范围：提示同一件事，但落点是「这个项目」。
  const scoped = Library({ rpc, open, projectId: "demo" });
  assert.match(textOf(scoped), /这个项目还没有产物/u);
  const scopedHint = findAnchor(scoped, "data-dsh-artifact-empty-hint");
  assert.ok(scopedHint, "项目范围的空态也要解释");
  assert.match(textOf(scopedHint), /这个项目/u);
  assert.match(textOf(scopedHint), /artifact/u);
});

test("PanelHeader：v0.3 三个入口（比较/批注/分享）存在且各自触发回调", async () => {
  const client = await loadClient();
  /** @type {string[]} */
  const fired = [];
  const header = client.__test.PanelHeader({
    state: { title: "T", kind: "html", version: 3, bytes: 12, previewUrl: "/artifacts/x" },
    id: "artifact-x",
    open: () => fired.push("open"),
    projectId: "",
    onDiff: () => fired.push("diff"),
    onNotes: () => fired.push("notes"),
    onShare: () => fired.push("share"),
  });
  const buttons = flatten(header).filter((node) => node?.type === "button");
  const anchors = buttons.map((node) =>
    Object.keys(node.props ?? {}).find((key) => key.startsWith("data-dsh-artifact-")),
  );
  assert.deepEqual(anchors, [
    "data-dsh-artifact-back",
    "data-dsh-artifact-diff-open",
    "data-dsh-artifact-notes-open",
    "data-dsh-artifact-share-open",
  ]);
  // 只点 v0.3 的三个：返回按钮会调 open("")，不在本用例关注范围。
  for (const node of buttons.slice(1)) node.props.onClick();
  assert.deepEqual(fired, ["diff", "notes", "share"]);
});

/**
 * 把 createElement 树摊平成节点数组。
 * @param {any} node
 * @returns {any[]}
 */
function flatten(node) {
  if (node === null || node === undefined) return [];
  if (Array.isArray(node)) return node.flatMap((item) => flatten(item));
  if (typeof node !== "object") return [];
  return [node, ...flatten(node.props?.children)];
}

test("分享口令强度：空/弱/中/强四档（不引第三方库）", async () => {
  const client = await loadClient();
  const { passwordStrength } = client.__test;
  assert.equal(passwordStrength(""), "empty");
  assert.equal(passwordStrength("abc"), "weak", "太短一律弱");
  assert.equal(passwordStrength("abcdefgh"), "weak", "8 位纯小写仍偏弱");
  assert.equal(passwordStrength("Abcdefgh12"), "ok", "8 位含三类 → 中");
  assert.equal(passwordStrength("Abcdefgh12345678"), "strong", "≥16 位且 ≥3 类 → 强");
  assert.equal(passwordStrength("Abcdefgh!12345678"), "strong", "≥16 位 + 符号也算一类");
});

test("i18n 字典：zh/en 键集完全一致（缺翻译会在这里红）", async () => {
  const client = await loadClient();
  const { ZH, EN } = client.__test;
  const zhKeys = Object.keys(ZH).sort();
  const enKeys = Object.keys(EN).sort();
  assert.deepEqual(enKeys, zhKeys, "zh/en 键集必须一一对应");
  for (const key of zhKeys) {
    assert.equal(typeof ZH[key], "string");
    assert.equal(typeof EN[key], "string");
    assert.notEqual(ZH[key].trim(), "", `zh 空文案：${key}`);
    assert.notEqual(EN[key].trim(), "", `en 空文案：${key}`);
  }
});

test("i18n 取词器：注入 t 用注入的，未注入回退中文并支持 {name} 占位", async () => {
  const client = await loadClient();
  const { tOf, formatTemplate } = client.__test;
  const en = tOf({ t: (/** @type {string} */ key) => `EN:${key}` });
  assert.equal(en("row.open"), "EN:row.open");

  const zh = tOf({});
  assert.equal(zh("row.open"), "打开预览");
  assert.equal(formatTemplate("v{from} → v{to}", { from: 1, to: 2 }), "v1 → v2");
  assert.equal(formatTemplate("keep {unknown}", {}), "keep {unknown}");
});

test("i18n：行组件在英文 locale 下输出英文文案", async () => {
  const client = await loadClient();
  const t = (/** @type {string} */ key, /** @type {any} */ params) =>
    client.__test.formatTemplate(client.__test.EN[key] ?? key, params);
  const row = client.__test.ArtifactRow({
    block: {
      call: { argsRaw: '{"action":"publish"}' },
      content: [{ text: "artifact demo-abc · T · v1 · 1 B · html" }],
    },
    t,
  });
  const rendered = JSON.stringify(row);
  assert.ok(rendered.includes("Artifact"), `缺少英文行标签：${rendered.slice(0, 300)}`);
  assert.ok(rendered.includes("Open preview"), `缺少英文按钮：${rendered.slice(0, 300)}`);
});

test("i18n 守卫：组件区不允许再出现中文字面量（必须走字典）", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(CLIENT_URL, "utf8");
  const lines = source.split("\n");
  const start = lines.findIndex((line) => line.includes("function ArtifactLibrary"));
  assert.ok(start > 0, "找不到组件区起点");
  const hanLiteral = /(["'])(?:\\.|(?!\1)[^\\])*[\u4e00-\u9fff]/u;
  const offenders = [];
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trimStart().startsWith("//") || line.trimStart().startsWith("*")) continue;
    if (hanLiteral.test(line)) offenders.push(`${index + 1}: ${line.trim().slice(0, 80)}`);
  }
  assert.deepEqual(offenders, [], "组件区还有硬编码中文，应改用 t(…)");
});

test("恢复页签指向已删除工件：回落到库视图（纯函数判定 + 负向）", async () => {
  const client = await loadClient();
  const { shouldFallbackToLibrary } = client.__test;
  // 恢复的页签 + not-found → 回落到库
  assert.equal(
    shouldFallbackToLibrary({ ok: false, code: "artifacts/not-found" }, "", "gone-000000"),
    true,
  );
  // 显式 params.id 打开的页签 → 保持错误态（用户就是点了这一条）
  assert.equal(
    shouldFallbackToLibrary({ ok: false, code: "artifacts/not-found" }, "gone-000000", ""),
    false,
  );
  // 没有可恢复的 id（本来就该是库视图）→ 不触发
  assert.equal(shouldFallbackToLibrary({ ok: false, code: "artifacts/not-found" }, "", ""), false);
  // 其它错误（比如内部失败）→ 不静默切走
  assert.equal(shouldFallbackToLibrary({ ok: false, code: "artifacts/failed" }, "", "x"), false);
  // 成功响应 → 不触发
  assert.equal(shouldFallbackToLibrary({ ok: true }, "", "x"), false);
});

test("库空态区分「搜索无结果」与「还没有工件」（U1-20 的后续）", async () => {
  const client = await loadClient();
  const { libraryEmptyState } = client.__test;

  const empty = libraryEmptyState("", "");
  assert.equal(empty.clear, false, "没有搜索词时不出现「清除搜索」");
  assert.match(empty.title, /还没有工件/u);
  assert.match(empty.hint, /artifact/u);

  const scoped = libraryEmptyState("", "demo");
  assert.equal(scoped.clear, false);
  assert.match(scoped.title, /这个项目还没有产物/u);

  const noMatch = libraryEmptyState("weekly", "");
  assert.equal(noMatch.clear, true, "搜索没结果时才给「清除搜索」");
  assert.match(noMatch.title, /weekly/u, "无结果文案要回显搜索词");
  assert.match(noMatch.hint, /清除搜索/u);
});
