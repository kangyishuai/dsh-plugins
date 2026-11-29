// @ts-check
// client 半的 t() 只认内嵌字典（classic script 不能 import JSON），而 locale/*.json 同时承担
// 「给人看的清单」和宿主侧文案。两处漂移的后果很具体：界面直接显示 `settings.preview.run`
// 这样的原始 key（真机踩过）。这里用文本扫描守住一致性，防止再犯。
//
// 另外守住「内嵌字典」与 `LOCALE_EXTRA` 的**键集不相交**（审计 AUD-ADV-14）：两份字典都定义
// 同一个 key 时，`Object.assign` 让后一份静默覆盖前一份，前一份变成永远不生效的死文本，
// 两处文案一改就漂移（曾经有 30 个 key 这样重复）。新增文案只放 LOCALE_EXTRA。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const CLIENT = join(ROOT, "lib", "client.js");

/** @param {"zh"|"en"} lang */
async function localeKeys(lang) {
  const raw = JSON.parse(await readFile(join(ROOT, "locale", `${lang}.json`), "utf8"));
  return new Set(Object.keys(raw.advisor ?? {}));
}

/**
 * 从源码里截出 `marker` 开头的一段平衡花括号块（跳过字符串里的花括号）。
 * @param {string} source
 * @param {string} marker
 * @returns {string|null}
 */
function sliceBlock(source, marker) {
  const start = source.indexOf(marker);
  if (start < 0) return null;
  const open = source.indexOf("{", start);
  if (open < 0) return null;
  let depth = 0;
  let quote = "";
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (quote !== "") {
      if (char === "\\") index += 1;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open, index + 1);
    }
  }
  return null;
}

/**
 * 收集一个对象字面量里出现的 key（`"key":` 与未加引号的 `key:` 两种写法都认）。
 * @param {string} block
 * @returns {Set<string>}
 */
function keysOf(block) {
  /** @type {Set<string>} */
  const keys = new Set();
  for (const match of block.matchAll(/(?:"([A-Za-z0-9_.]+)"|([A-Za-z][A-Za-z0-9_.]*))\s*:/gu)) {
    keys.add(match[1] ?? match[2]);
  }
  return keys;
}

/** @param {string} marker @returns {Promise<Set<string>>} */
async function dictKeys(marker) {
  const source = await readFile(CLIENT, "utf8");
  const block = sliceBlock(source, marker);
  assert.ok(block !== null, `client.js 找不到 ${marker}`);
  return keysOf(block);
}

/** @param {Set<string>} superset @param {Set<string>} subset @param {string} label */
function assertCovers(superset, subset, label) {
  const missing = [...subset].filter((key) => !superset.has(key));
  assert.deepEqual(missing, [], `${label} 缺少这些文案：${missing.join(", ")}`);
}

test("client 内嵌字典覆盖 locale/zh.json 的全部 key（否则界面显示原始 key）", async () => {
  assertCovers(await dictKeys("let zh = {"), await localeKeys("zh"), "client.js 的 zh 字典");
});

test("client 内嵌字典覆盖 locale/en.json 的全部 key", async () => {
  assertCovers(await dictKeys("let en = {"), await localeKeys("en"), "client.js 的 en 字典");
});

test("两个 locale 文件的 key 集完全一致", async () => {
  const zh = [...(await localeKeys("zh"))].sort();
  const en = [...(await localeKeys("en"))].sort();
  assert.deepEqual(zh, en);
});

test("内嵌字典里不许重复定义同一个 key（对象字面量重复键会被静默折叠）", async () => {
  // 历史教训（AUD-ADV-14）：以前文案分两处（内嵌字典 + LOCALE_EXTRA），靠 Object.assign 合并，
  // 同名键「后合并的会赢」，于是出现过「写的是更多设置、渲染成更多」的怪象。
  // 现在只有一份字典，风险变成「同一个键在字面量里写了两次」——按源码出现次数数一遍。
  const source = await readFile(CLIENT, "utf8");
  for (const marker of ["let zh = {", "let en = {"]) {
    const block = sliceBlock(source, marker);
    assert.ok(block !== null, `client.js 找不到 ${marker}`);
    /** @type {Map<string, number>} */
    const seen = new Map();
    // 行首锚定：英文文案里常有 "Price source: …" 这种冒号，不锚定会把值当成键。
    for (const match of block.matchAll(
      /^\s*(?:"([A-Za-z0-9_.]+)"|([A-Za-z][A-Za-z0-9_.]*))\s*:/gmu,
    )) {
      const key = match[1] ?? match[2];
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    const dup = [...seen.entries()].filter(([, count]) => count > 1).map(([key]) => key);
    assert.deepEqual(dup, [], `${marker} 里重复定义的 key：${dup.join(", ")}`);
  }
});
