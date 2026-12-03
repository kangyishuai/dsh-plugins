// @ts-check
// **chunk 依赖完整性守卫**（真实事故防回归）。
//
// 事故：Stage 2 把新建项目弹窗搬进 chunk 时，`client.new-project.js` 需要 11 个 `deps.*`，
// 但 `client.js` 的创建点只注入了 6 个。单测没打开过弹窗、probe 只证明 chunk 加载成功，
// 于是缺口一路合进 main —— 真机上点开「项目」面板直接 `TypeError: uiIcon is not a function`，
// 崩到 slot 层（`data-slot-error`），整个面板空白。
//
// 这条守卫把「chunk 需要什么」和「创建点给了什么」逐项对账：缺一项就红。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, "..", "lib");

/** chunk 文件名 ↔ `client.js` 里创建它的模块变量名（约定：`client.<x>.js` → `<x>Module`）。 */
function moduleVarOf(/** @type {string} */ fileName) {
  const stem = fileName.replace(/^client\./u, "").replace(/\.js$/u, "");
  // `new-project` → `newProject`，其余保持 camelCase 首字母小写
  const camel = stem.replace(/-([a-z])/gu, (/** @type {string} */ _, /** @type {string} */ ch) =>
    ch.toUpperCase(),
  );
  return `${camel}Module`;
}

/** 从 `{` 起做括号匹配，收集对象字面量的顶层 key。 */
function objectKeys(/** @type {string} */ text, /** @type {number} */ start) {
  let depth = 0;
  let end = text.length;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const inner = text.slice(start + 1, end);
  /** @type {Set<string>} */
  const keys = new Set();
  let depth2 = 0;
  let token = "";
  for (const ch of inner) {
    if (ch === "{" || ch === "(" || ch === "[") depth2 += 1;
    else if (ch === "}" || ch === ")" || ch === "]") depth2 -= 1;
    if (depth2 === 0 && ch === ",") {
      const key = token.trim().split(":")[0]?.trim();
      if (key) keys.add(key);
      token = "";
    } else {
      token += ch;
    }
  }
  const key = token.trim().split(":")[0]?.trim();
  if (key) keys.add(key);
  return keys;
}

test("chunk 装载协议单一实现：client.js 只允许一处 require.async（loadClientChunk）", () => {
  // 事故前科（ADR 0030）：19 片 chunk 各自抄了一份 20 行的 try / catch / 诊断记录，失败语义
  // 已经漂移（多数合并写、interaction 整份覆盖）。现在协议只在 loadClientChunk 一处：
  // 新增 chunk 若绕过它自己写 require.async，本用例直接红。
  const clientSource = readFileSync(join(LIB, "client.js"), "utf8");
  const chunkFiles = readdirSync(LIB).filter((name) => /^client\.[A-Za-z0-9._-]+\.js$/u.test(name));
  const asyncCalls = clientSource.match(/require\.async\(/gu) ?? [];
  assert.equal(
    asyncCalls.length,
    1,
    "client.js 里只许有一处 require.async（在 loadClientChunk 内）",
  );
  assert.match(
    clientSource,
    /function loadClientChunk\(/u,
    "装载协议函数 loadClientChunk 必须存在",
  );

  for (const file of chunkFiles) {
    assert.ok(clientSource.includes(`"./${file}"`), `chunk ${file} 没有被 loadClientChunk 声明`);
  }
});

test("chunk 装载清单：每片 chunk 恰有一条 loadClientChunk 声明，key = 文件名的 camelCase", () => {
  const clientSource = readFileSync(join(LIB, "client.js"), "utf8");
  const chunkFiles = readdirSync(LIB).filter((name) => /^client\.[A-Za-z0-9._-]+\.js$/u.test(name));
  const declarations = [
    ...clientSource.matchAll(
      /loadClientChunk\("([A-Za-z0-9]+)", "\.\/(client\.[A-Za-z0-9._-]+\.js)"/gu,
    ),
  ].map((match) => ({ key: match[1], file: match[2] }));
  assert.equal(
    declarations.length,
    chunkFiles.length,
    `声明数 ${declarations.length} != chunk 数 ${chunkFiles.length}`,
  );
  const keys = new Set();
  const files = new Set();
  /** @type {string[]} */
  const problems = [];
  for (const { key, file } of declarations) {
    if (keys.has(key)) problems.push(`key 重复：${key}`);
    keys.add(key);
    if (files.has(file)) problems.push(`chunk 重复声明：${file}`);
    files.add(file);
    if (!chunkFiles.includes(file)) problems.push(`声明了不存在的 chunk：${file}`);
    const camel = file
      .replace(/^client\./u, "")
      .replace(/\.js$/u, "")
      .replace(/-([a-z])/gu, (_, ch) => ch.toUpperCase());
    if (key !== camel) problems.push(`${file}: key 应为 ${camel}，实际 ${key}`);
  }
  for (const file of chunkFiles) {
    if (!files.has(file)) problems.push(`chunk 没有 loadClientChunk 声明：${file}`);
  }
  assert.deepEqual(problems, [], `chunk 装载清单不完整：\n${problems.join("\n")}`);
});

test("chunk 依赖完整性：每个 chunk 需要的 deps.* 都必须在创建点注入", () => {
  // 创建点可能在 client.js，也可能在**别的 chunk**里（右栏 chunk 就负责创建设置卡与记忆面板：
  // chunk 之间不能 import，只能由宿主 chunk 的 ctx 把工厂传进来再就地创建）。所以这里搜索
  // 「client 半的全部源码」，而不只是 client.js。
  const clientSource = readFileSync(join(LIB, "client.js"), "utf8");
  const chunkFiles = readdirSync(LIB).filter((name) => /^client\.[A-Za-z0-9._-]+\.js$/u.test(name));
  const halfSources = [
    clientSource,
    ...chunkFiles.map((name) => readFileSync(join(LIB, name), "utf8")),
  ];
  const half = halfSources.join("\n");
  assert.ok(chunkFiles.length >= 7, `应有至少 7 片 chunk，实际 ${chunkFiles.length}`);

  /** @type {string[]} */
  const problems = [];
  for (const file of chunkFiles) {
    const chunkSource = readFileSync(join(LIB, file), "utf8");
    const needed = new Set(
      [...chunkSource.matchAll(/deps\.([A-Za-z_$][A-Za-z0-9_$]*)/gu)].map((match) => match[1]),
    );
    if (needed.size === 0) continue; // 纯函数 chunk（interaction）不注入依赖

    const moduleVar = moduleVarOf(file);
    const callPattern = new RegExp(`${moduleVar}\\(\\{`, "u");
    const call = callPattern.exec(half);
    if (!call) {
      problems.push(`${file}: 在 client.js 里找不到创建点（应为 ${moduleVar}({{…}})`);
      continue;
    }
    const injected = objectKeys(half, call.index + moduleVar.length + 1);
    const missing = [...needed].filter((name) => !injected.has(name));
    if (missing.length > 0) {
      problems.push(`${file}: 创建点 ${moduleVar} 缺少 ${missing.join(" / ")}`);
    }
  }
  assert.deepEqual(problems, [], `chunk 依赖不全：\n${problems.join("\n")}`);
});
