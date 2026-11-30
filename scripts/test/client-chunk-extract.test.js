// @ts-check
// **chunk 提取工具**的自测（ADR 0030 的工具化）。
//
// 这些用例全部来自真实踩过的坑：
//   ① 注释里的 `{ seq, time }`、字符串里的括号 → 括号计数失真，函数跨度算错；
//   ② 正则字面量里的引号 → 整份源码被当成字符串，函数一个都识别不出来；
//   ③ 抹注释时把换行也吃掉 → 行号映射整体偏移，span 全错；
//   ④ tsc 的同一句报错，出现在 chunk 与 client 里要往相反方向修。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildChunkSource,
  listTopLevelFunctions,
  planExtraction,
  removeFunctions,
  renderClientFacade,
  SIDE_EFFECT_MARKERS,
  splitTscDiagnostics,
  stripNonCode,
  takeFunctionBodies,
} from "../lib/client-chunk-extract.mjs";

test("stripNonCode：注释/字符串/模板串/正则里的括号不影响计数，且换行保留", () => {
  const source = [
    "function a() {",
    "  // 注释里有括号 { }",
    "  const s = 'string with } brace';",
    "  const t = `template { brace }`;",
    "  const r = /[{}]/u;",
    "  if (s) return 1;",
    "}",
    "function b() {",
    "  /* 块注释 { */",
    "  return 2;",
    "}",
  ].join("\n");
  const stripped = stripNonCode(source);
  // 换行必须与原文一致（行号映射的前提）
  assert.equal(stripped.split("\n").length, source.split("\n").length);
  // 只剩两个真实函数体，括号净差为 0
  const opens = (stripped.match(/\{/gu) ?? []).length;
  const closes = (stripped.match(/\}/gu) ?? []).length;
  assert.equal(opens, closes);
  assert.equal(opens, 2, "只应剩下两个真实函数体的花括号");
  assert.ok(!stripped.includes("string with"), "字符串内容应被抹掉");
});

test("listTopLevelFunctions：多行参数、嵌套块、注释干扰都能算对跨度", () => {
  const source = [
    "    function first(/** @type {any} */ a) {",
    "      return a;",
    "    }",
    "",
    "    /** 注释里的 { seq, time } 不该影响计数 */",
    "    function second(",
    "      /** @type {any} */ a,",
    "      /** @type {any} */ b,",
    "    ) {",
    "      if (a) {",
    "        return b;",
    "      }",
    "      return null;",
    "    }",
    "    function third() {",
    "      return 3;",
    "    }",
  ].join("\n");
  const functions = listTopLevelFunctions(source, 4);
  assert.deepEqual(
    functions.map((entry) => entry.name),
    ["first", "second", "third"],
  );
  const second = functions[1];
  // second 的行区间必须恰好覆盖它的签名与函数体（不含第三个函数）
  assert.equal(second.startLine, 6);
  assert.equal(second.endLine, 14);
  assert.equal(functions[2].startLine, 15);
});

test("listTopLevelFunctions：命中副作用关键词的函数会被标记", () => {
  const source = [
    "    function pure() {",
    "      return 1;",
    "    }",
    "    function withSlot(ctx) {",
    "      ctx.slots.register({}, pure);",
    "    }",
    "    function withListener() {",
    "      window.addEventListener('keydown', () => {});",
    "    }",
  ].join("\n");
  const functions = listTopLevelFunctions(source, 4);
  assert.deepEqual(
    functions.map((entry) => entry.sideEffects),
    [[], ["ctx.slots"], ["addEventListener"]],
  );
});

test("planExtraction：跳过副作用函数，并在区间给错时报错", () => {
  const source = [
    "    function a() {",
    "      return 1;",
    "    }",
    "    function b(ctx) {",
    "      ctx.effect(() => {});",
    "    }",
    "    function c() {",
    "      return 3;",
    "    }",
  ].join("\n");
  const plan = planExtraction({ source, indent: 4, from: "a", to: "c" });
  assert.equal(plan.error, null);
  assert.deepEqual(plan.move, [
    { name: "a", lines: 3 },
    { name: "c", lines: 3 },
  ]);
  assert.deepEqual(plan.skip, [{ name: "b", sideEffects: ["ctx.effect"] }]);
  assert.equal(plan.totalLines, 6);

  const bad = planExtraction({ source, indent: 4, from: "c", to: "a" });
  assert.match(String(bad.error), /区间无效/u);
});

test("removeFunctions / takeFunctionBodies：按名字精确切块与删除", () => {
  const source = [
    "    /** 文档 */",
    "    function a() {",
    "      return 1;",
    "    }",
    "    function b() {",
    "      return 2;",
    "    }",
  ].join("\n");
  const bodies = takeFunctionBodies(source, 4, ["a"]);
  assert.match(bodies[0], /文档/u);
  assert.match(bodies[0], /return 1/u);
  const remaining = removeFunctions(source, 4, ["a"]);
  assert.ok(!remaining.includes("function a"), "a 应被删掉");
  assert.ok(remaining.includes("function b"), "b 应保留");
});

test("renderClientFacade：产出运行时解析的函数表形状", () => {
  const facade = renderClientFacade(["alpha", "beta"], "ensureThing", 6);
  assert.match(facade, /const \{/u);
  assert.match(facade, /alpha,/u);
  assert.match(facade, /"alpha",/u);
  assert.match(facade, /deferredChunkTable\(/u);
  assert.match(facade, /ensureThing,/u);
  // 缩进 = 传入值（apply 内层传 6）
  assert.match(facade, /^ {6}const \{/mu);
});

test("buildChunkSource：自注册 id、factory 与返回表齐全", () => {
  const source = buildChunkSource({
    names: ["alpha"],
    bodies: ["      function alpha() {\n        return 1;\n      }"],
    ownerId: "@scope/pkg",
    fileName: "client.thing.js",
    factoryName: "createThing",
    depsDecls: ["var X = deps.X;"],
    comment: "说明",
  });
  assert.match(source, /id: "@scope\/pkg\/client\.thing\.js"/u);
  assert.match(source, /return function createThing\(\)/u);
  assert.match(source, /var X = deps\.X;/u);
  assert.match(source, /alpha,/u);
  assert.ok(source.includes("说明"));
});

test("buildChunkSource：生成的 chunk 必须是**可解析**的自注册脚本（回归：模板少一层花括号）", () => {
  // 这条用例是补漏来的：合并版模板在 `return build;` 之后写成 `});\n});`，
  // 生成物语法错误，但当时的用例只 grep 了 id/factory，没发现。真机上要到加载才炸。
  const source = buildChunkSource({
    names: ["alpha", "beta"],
    bodies: [
      "      function alpha() {\n        return 1;\n      }",
      "      function beta() {\n        return 2;\n      }",
    ],
    ownerId: "@scope/pkg",
    fileName: "client.thing.js",
    factoryName: "createThing",
    depsDecls: ["var X = deps.X;"],
  });
  assert.doesNotThrow(() => new Function(source), "生成的 chunk 必须能通过语法解析");
  /** @type {{ definition: any }} */
  const captured = { definition: null };
  new Function("window", source)({
    __ModuleLoader__: {
      /** @param {any} def */
      load: (def) => {
        captured.definition = def;
      },
    },
  });
  assert.equal(captured.definition.id, "@scope/pkg/client.thing.js");
  // factory() → createThing；createThing() → build；build(deps) → 函数表
  const build = captured.definition.factory()();
  const table = build({ X: 1 });
  assert.equal(typeof table.alpha, "function");
  assert.equal(table.alpha(), 1);
  assert.equal(table.beta(), 2);
});

test("splitTscDiagnostics：同一句报错按文件分流（chunk 缺 deps vs client 缺 facade）", () => {
  const output = [
    "packages/x/lib/client.thing.js(3,9): error TS2304: Cannot find name 'alpha'.",
    "packages/x/lib/client.js(9,7): error TS2304: Cannot find name 'beta'.",
    "packages/x/lib/client.thing.js(5,9): error TS6133: 'gamma' is declared but its value is never read.",
    "packages/x/lib/client.js(7,7): error TS6133: 'delta' is declared but its value is never read.",
    "scripts/foo.mjs(1,1): error TS1005: ';' expected.",
  ].join("\n");
  const split = splitTscDiagnostics(output, {
    clientFile: "packages/x/lib/client.js",
    chunkFile: "packages/x/lib/client.thing.js",
  });
  assert.deepEqual(split.chunkMissing, ["alpha"]);
  assert.deepEqual(split.clientMissing, ["beta"]);
  assert.deepEqual(split.chunkUnused, ["gamma"]);
  assert.deepEqual(split.clientUnused, ["delta"]);
});

test("副作用关键词清单包含 ADR 0030 第 9 条列出的全部形态", () => {
  for (const marker of ["ctx.effect", "ctx.slots", "ctx.inject", "ctx.on(", "decorate("]) {
    assert.ok(SIDE_EFFECT_MARKERS.includes(marker), `缺少标记：${marker}`);
  }
});
