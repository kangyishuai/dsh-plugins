// @ts-check
// 契约：每条审计记录都必须带**信封字段** `action` / `id` / `sessionId` / `time`。
//
// 为什么需要：审计是取证面，客户端按 `action` 给时间线分类、按 `id` 去重、按 `time` 排序。
// 少一个字段不会让写入失败（append-only，不校验），只会让**那一条记录在界面上消失或错分类**——
// 历史上 `rewind-flow` 与 `apply` 两处就漏了 `action`，于是「被取消的回溯」在时间线上看起来
// 像一次普通对话回溯。审计模块本身不该强校验（写失败不能挡业务），所以用这条测试守源码。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const libDir = join(here, "..", "lib");
const ENVELOPE = ["action", "id", "sessionId", "time"];

/** 每个 `appendAudit({ … })` / `store.appendAudit({ … })` 调用点的字段集合。 */
function auditCallSites() {
  /** @type {Array<{ file: string, line: number, fields: Set<string> }>} */
  const sites = [];
  for (const name of readdirSync(libDir)) {
    if (!name.endsWith(".js")) continue;
    const source = readFileSync(join(libDir, name), "utf8");
    for (const match of source.matchAll(/appendAudit\(\{([\s\S]*?)\n\s*\}\);/gu)) {
      /** @type {Set<string>} */
      const fields = new Set();
      // 同时认 `key: value` 与 ES6 简写 `key,`（两种写法都在代码里，只认冒号会漏判）。
      // 注意不要尾随 `\s*`：它会吃掉换行与下一行的缩进，而 `^` 要求行首，导致下一行被跳过。
      for (const field of match[1].matchAll(/^\s+([a-zA-Z][a-zA-Z0-9]*)\s*[:,]/gmu)) {
        fields.add(String(field[1]));
      }
      const line = source.slice(0, match.index).split("\n").length;
      sites.push({ file: name, line, fields });
    }
  }
  return sites;
}

test("每个审计调用点都写了完整信封（action / id / sessionId / time）", () => {
  const sites = auditCallSites();
  assert.ok(sites.length >= 6, `审计调用点只找到 ${sites.length} 个，提取逻辑可能失效`);
  /** @type {string[]} */
  const offenders = [];
  for (const site of sites) {
    const missing = ENVELOPE.filter((field) => !site.fields.has(field));
    if (missing.length > 0) offenders.push(`${site.file}:${site.line} 缺 ${missing.join("/")}`);
  }
  assert.deepEqual(offenders, [], "审计信封缺字段（客户端会分类失败）");
});

test("action 取值都在已知清单里（新动作要显式加）", () => {
  const KNOWN = new Set([
    "rewind",
    "cleanup-orphans-plan",
    "cleanup-orphans",
    "gc-blobs",
    "rescue-restore",
    "trash-restore",
    "trash-clear",
  ]);
  /** @type {Set<string>} */
  const used = new Set();
  for (const name of readdirSync(libDir)) {
    if (!name.endsWith(".js")) continue;
    const source = readFileSync(join(libDir, name), "utf8");
    for (const match of source.matchAll(/action: "([a-z-]+)"/gu)) used.add(String(match[1]));
  }
  const unknown = [...used].filter((action) => !KNOWN.has(action));
  assert.deepEqual(unknown, [], `这些 action 还没登记（客户端不会认得）：${unknown.join(", ")}`);
});
