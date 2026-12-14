// @ts-check
// 根 README 的徽章链接到运行时记录。插件的可选徽章链接到各自的兼容表。
// shields.io 用双连字符编码版本号，扫描正文里的普通版本号会漏掉这些徽章。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { listPluginDirs, REPO_ROOT } from "../lib/repo.mjs";
import { readTargetVersion } from "../prepare-dsh-surface.mjs";

/**
 * shields.io 的 badge URL 形如 `<label>-<message>-<color>`：版本号在 message 里，
 * 且 `-` 被转义成 `--`；颜色是末尾 6 位十六进制。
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
    const source = readFileSync(join(REPO_ROOT, file), "utf8");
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

test("插件 README 的 DSH 徽章与 CI 目标版本一致，且兼容表有对应记录", async () => {
  const target = await readTargetVersion();
  /** @type {string[]} */
  const problems = [];
  for (const plugin of listPluginDirs(REPO_ROOT)) {
    for (const name of ["README.md", "README.zh-CN.md"]) {
      const file = `packages/${plugin}/${name}`;
      const source = readFileSync(join(REPO_ROOT, file), "utf8");
      for (const [, badge] of source.matchAll(/badge\/verified%20on%20DSH-([\w.-]+)/gu)) {
        const shown = badgeVersionOf(badge);
        if (shown !== target) {
          problems.push(`${file}: 徽章写 ${shown}，但 CI 验证的是 ${target}`);
        }
        const section = source
          .split(/^## /mu)
          .find((part) => /^(?:Compatibility|兼容性)/u.test(part));
        const rows = section?.match(/^\|.*$/gmu) ?? [];
        if (!rows.some((row) => row.match(/\d+\.\d+\.\d+-rc\.\d+/gu)?.includes(shown))) {
          problems.push(`${file}: 兼容表缺少徽章对应的 DSH ${shown} 验证记录`);
        }
      }
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});
