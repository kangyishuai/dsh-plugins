// @ts-check
// 契约：GitHub Actions 的第三方 action 必须钉在**登记过的版本**，且全仓同一 action 只有一个版本。
//
// 为什么：`uses: org/action@vN` 是供应链入口，也是升级面——7 个工作流里同一个 action
// 出现 8 次时，一次安全升级很容易漏掉一两处，留下「一半 v7 一半 v6」的漂移。
// 这里把「允许的版本」收成一张表：新增 action / 升版本都必须显式改本文件（一处决策）。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKFLOWS = join(root, ".github", "workflows");

/** 允许的 action 版本（新增 action 或升级版本时改这里，并说明原因）。 */
const ALLOWED_PINS = new Map([
  ["actions/checkout", "v7"],
  ["actions/setup-node", "v7"],
  ["actions/cache", "v6"],
  ["actions/upload-artifact", "v4"],
  ["actions/labeler", "v7"],
  ["pnpm/action-setup", "v6"],
  ["changesets/action", "v2"],
  ["gitleaks/gitleaks-action", "v3"],
]);

/** 收集工作流里的第三方 `uses: org/action@ref`。 @returns {{ file: string, action: string, ref: string }[]} */
function pinnedActions() {
  const out = [];
  for (const name of readdirSync(WORKFLOWS).filter(
    (file) => file.endsWith(".yml") || file.endsWith(".yaml"),
  )) {
    const source = readFileSync(join(WORKFLOWS, name), "utf8");
    for (const match of source.matchAll(/^\s*(?:-\s*)?uses:\s*([^\s#]+)/gmu)) {
      const spec = String(match[1]);
      if (spec.startsWith("./")) continue; // 本仓库的复合 action / 可复用工作流
      const at = spec.lastIndexOf("@");
      if (at <= 0) continue;
      out.push({ file: name, action: spec.slice(0, at), ref: spec.slice(at + 1) });
    }
  }
  return out;
}

test("第三方 action 都钉在登记过的版本上", () => {
  const offenders = [];
  for (const { file, action, ref } of pinnedActions()) {
    const allowed = ALLOWED_PINS.get(action);
    if (allowed === undefined) offenders.push(`${file}: ${action}@${ref}（未登记）`);
    else if (allowed !== ref) offenders.push(`${file}: ${action}@${ref}（应为 @${allowed}）`);
  }
  assert.deepEqual(offenders, [], `这些 action 版本未登记或漂移：\n${offenders.join("\n")}`);
});

test("同一个 action 在全仓只有一个版本", () => {
  /** @type {Map<string, Set<string>>} */
  const versions = new Map();
  for (const { action, ref } of pinnedActions()) {
    const set = versions.get(action) ?? new Set();
    set.add(ref);
    versions.set(action, set);
  }
  const drifted = [...versions]
    .filter(([, refs]) => refs.size > 1)
    .map(([action, refs]) => `${action}: ${[...refs].join(", ")}`);
  assert.deepEqual(drifted, [], `同一 action 出现多个版本：\n${drifted.join("\n")}`);
});
