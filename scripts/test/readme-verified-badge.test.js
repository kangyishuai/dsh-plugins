// @ts-check
// 契约：根 README 的「verified on DSH」徽章里**写的版本**必须与它**链接到的 runtime 文档**一致。
//
// 为什么：这是仓库对用户的第一句承诺（首屏徽章）。徽章文字与链接分处同一行但由人工编辑——
// 升级目标版本时改了一处、忘了另一处，就会出现「徽章说 rc.5、点进去是 rc.6 的勘察记录」。
// `check:docs` 只校验链接是否有效，不校验「文字说的是不是那个版本」。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/**
 * shields.io 的 badge URL 形如 `<label>-<message>-<color>`：版本号在 message 里，
 * 且 `.` 被转义成 `--`；颜色是末尾 6 位十六进制。
 * @param {string} url 徽章 URL 的尾部片段（已去掉 `badge/verified%20on%20DSH-` 前缀）
 * @returns {string}
 */
function badgeVersionOf(url) {
  return url.replace(/-[0-9a-f]{6}$/u, "").replace(/--/gu, "-");
}

test("两个根 README 的 verified 徽章：文字版本 == 链接文档版本", () => {
  /** @type {string[]} */
  const problems = [];
  for (const file of ["README.md", "README.zh-CN.md"]) {
    const source = readFileSync(join(root, file), "utf8");
    const badges = [
      ...source.matchAll(
        /href="(docs\/runtime\/[^"]+\.md)"[\s\S]{0,200}?badge\/verified%20on%20DSH-([\w.-]+)/gu,
      ),
    ];
    if (badges.length === 0) {
      problems.push(`${file}: 找不到 verified 徽章（首屏承诺不该丢）`);
      continue;
    }
    for (const [, href, badgeVersion] of badges) {
      const linked = href.replace("docs/runtime/", "").replace(".md", "");
      const shown = badgeVersionOf(String(badgeVersion));
      if (linked !== shown) {
        problems.push(`${file}: 徽章写 ${shown}，但链接指向 ${linked}`);
      }
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});
