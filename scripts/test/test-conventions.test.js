// @ts-check
// 测试书写约定的机器检查（目前两条，都来自踩过的坑）：
//
// 1. **计时器断言不能靠固定 sleep**：`saved` 状态会自行回落到 `clean`，写「睡 360ms 刚好够」
//    在 CI 满载时会偶发红（2026-11-29 第 31 轮统一改成轮询）。这里禁止 settings 测试里出现
//    ≥100ms 的固定 sleep。
// 2. **7 个包的 settings 测试必须都在**：它们是同一条界面约定的 7 份实现，
//    对照表见 docs/testing/settings-save-status.md；少一份就没人守那条约定。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** settings 测试所在的包（对照表见 docs/testing/settings-save-status.md）。 */
const PACKAGES_WITH_SETTINGS_TEST = [
  "advisor",
  "btw",
  "casefile",
  "next-step",
  "projects",
  "session-delete",
  "session-rewind",
];

test("每个包的 settings-save-status 测试都在（同一条约定的 7 份实现）", () => {
  for (const pkg of PACKAGES_WITH_SETTINGS_TEST) {
    const rel = join("packages", pkg, "test", "settings-save-status.test.js");
    assert.equal(existsSync(join(root, rel)), true, `缺 ${rel}`);
  }
});

test("settings 测试里不许出现 ≥100ms 的固定 sleep（计时器要轮询）", () => {
  for (const pkg of PACKAGES_WITH_SETTINGS_TEST) {
    const source = readFileSync(
      join(root, "packages", pkg, "test", "settings-save-status.test.js"),
      "utf8",
    );
    for (const match of source.matchAll(/sleep\((\d+)\)/gu)) {
      assert.ok(
        Number(match[1]) < 100,
        `${pkg} 的 settings 测试用了固定 sleep(${match[1]})：改用 waitUntil 轮询`,
      );
    }
  }
});

test("冒烟脚本的失败报告只保留一份实现（scripts/lib/smoke-report.mjs）", () => {
  const dir = join(root, "scripts");
  const offenders = readdirSync(dir)
    .filter((name) => name.startsWith("smoke-") && name.endsWith(".mjs"))
    .filter((name) => /^function fail\(/mu.test(readFileSync(join(dir, name), "utf8")));
  assert.deepEqual(offenders, [], "冒烟脚本不该再定义本地 fail：从 ./lib/smoke-report.mjs 引入");
});
