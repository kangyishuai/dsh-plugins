// @ts-check
// 根 README 的徽章链接到运行时记录。插件的可选徽章链接到各自的兼容表。
// shields.io 用双连字符编码版本号，扫描正文里的普通版本号会漏掉这些徽章。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  compatibilityDshVersions,
  decodeShieldsBadgeVersion,
  verifiedBadgeVersions,
} from "../lib/dsh-version.mjs";
import { listPluginDirs, REPO_ROOT } from "../lib/repo.mjs";
import { readTargetVersion } from "../prepare-dsh-surface.mjs";

/**
 * 兼容表（Compatibility / 兼容性）DSH 列里作为单元格起始值出现过的 DSH 版本号。
 * 按表头识别 DSH 列并排除 Plugin/插件 列；不把正文或状态说明里顺口提到的版本
 * 当成验证记录，也不把与目标同号的插件版本误当成命中。
 * @param {string} source
 * @returns {Set<string>}
 */
function compatibilityVersionsOf(source) {
  const section = source.split(/^## /mu).find((part) => /^(?:Compatibility|兼容性)/u.test(part));
  return compatibilityDshVersions(section ?? "");
}

/**
 * 模板 README 的示例兼容行是否写了某个 DSH 版本。
 * @param {string} source
 * @param {string} version
 * @returns {boolean}
 */
function templateRowHasVersion(source, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`^\\|[^\\n]*\\|\\s*${escaped}\\s*\\|`, "mu").test(source);
}

test("两个根 README 的 verified 徽章：文字版本 == 链接文档版本", () => {
  /** @type {string[]} */
  const problems = [];
  for (const file of ["README.md", "README.zh-CN.md"]) {
    const source = readFileSync(join(REPO_ROOT, file), "utf8");
    const badges = [
      ...source.matchAll(
        /href="(docs\/runtime\/[^"]+\.md)"[\s\S]{0,200}?badge\/verified%20on%20DSH-([^"'\s)?#]+)/gu,
      ),
    ];
    if (badges.length === 0) {
      problems.push(`${file}: 找不到 verified 徽章（首屏承诺不该丢）`);
      continue;
    }
    for (const [, href, badgeVersion] of badges) {
      const linked = href.replace("docs/runtime/", "").replace(".md", "");
      const shown = decodeShieldsBadgeVersion(String(badgeVersion));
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
      for (const shown of verifiedBadgeVersions(source)) {
        if (shown !== target) {
          problems.push(`${file}: 徽章写 ${shown}，但 CI 验证的是 ${target}`);
        }
        if (!compatibilityVersionsOf(source).has(shown)) {
          problems.push(`${file}: 兼容表缺少徽章对应的 DSH ${shown} 验证记录`);
        }
      }
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("8 个插件的双语兼容表都列出当前目标版本（无论有没有 DSH 徽章）", async () => {
  const target = await readTargetVersion();
  /** @type {string[]} */
  const problems = [];
  for (const plugin of listPluginDirs(REPO_ROOT)) {
    for (const name of ["README.md", "README.zh-CN.md"]) {
      const file = `packages/${plugin}/${name}`;
      const source = readFileSync(join(REPO_ROOT, file), "utf8");
      if (!compatibilityVersionsOf(source).has(target)) {
        problems.push(`${file}: 兼容表缺少当前目标版本 ${target} 的验证行`);
      }
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("兼容表版本守卫的负向 fixture：旧版本行不算命中当前目标", () => {
  const oldTable = "## Compatibility\n\n| DSH | Status |\n|---|---|\n| 0.4.0-rc.1 | old |\n";
  const mentionOnly =
    "## Compatibility\n\n| DSH | Status |\n|---|---|\n| 0.4.0-rc.1 | planned for 0.4.0-rc.2 |\n";
  const currentTable = "## 兼容性\n\n| DSH | 状态 |\n|---|---|\n| 0.4.0-rc.2 | current |\n";
  assert.equal(compatibilityVersionsOf(oldTable).has("0.4.0-rc.2"), false);
  assert.equal(compatibilityVersionsOf(mentionOnly).has("0.4.0-rc.2"), false);
  assert.equal(compatibilityVersionsOf("## Notes\n0.4.0-rc.2\n").has("0.4.0-rc.2"), false);
  assert.equal(compatibilityVersionsOf(currentTable).has("0.4.0-rc.2"), true);
});

test("兼容表版本守卫：稳定版与一般预发布版都能识别且精确匹配", () => {
  const stable = "## Compatibility\n\n| DSH | Status |\n|---|---|\n| 0.5.0 | current |\n";
  const alpha = "## Compatibility\n\n| DSH | Status |\n|---|---|\n| 0.5.0-alpha.1 | current |\n";
  const beta = "## 兼容性\n\n| DSH | 状态 |\n|---|---|\n| 0.5.0-beta.2 | current |\n";
  assert.equal(compatibilityVersionsOf(stable).has("0.5.0"), true);
  assert.equal(compatibilityVersionsOf(stable).has("0.5.0-rc.1"), false);
  assert.equal(compatibilityVersionsOf(alpha).has("0.5.0-alpha.1"), true);
  assert.equal(compatibilityVersionsOf(alpha).has("0.5.0"), false);
  assert.equal(compatibilityVersionsOf(beta).has("0.5.0-beta.2"), true);
  assert.equal(compatibilityVersionsOf(beta).has("0.5.0-beta.1"), false);
});

test("兼容表版本守卫：只认 DSH 列，插件列与目标同号不算命中", () => {
  const pluginFirst =
    "## Compatibility\n\n| Plugin | Verified on DSH |\n|---|---|\n| 0.5.0 | 0.4.0 |\n";
  assert.equal(compatibilityVersionsOf(pluginFirst).has("0.4.0"), true);
  assert.equal(compatibilityVersionsOf(pluginFirst).has("0.5.0"), false);
  const pluginCollides =
    "## 兼容性\n\n| 插件版本 | 已验证的 DSH 版本 |\n|---|---|\n| 0.4.0 | 0.3.0 |\n";
  assert.equal(compatibilityVersionsOf(pluginCollides).has("0.4.0"), false);
  assert.equal(compatibilityVersionsOf(pluginCollides).has("0.3.0"), true);
});

test("模板与宿主类型依据同步当前目标版本", async () => {
  const target = await readTargetVersion();
  /** @type {string[]} */
  const problems = [];
  for (const file of ["templates/plugin/README.md", "templates/plugin/README.zh-CN.md"]) {
    const source = readFileSync(join(REPO_ROOT, file), "utf8");
    if (!templateRowHasVersion(source, target)) {
      problems.push(`${file}: 示例兼容行没有写当前目标版本 ${target}`);
    }
  }
  for (const file of ["types/dsh-host.d.ts", "types/dsh-client.d.ts"]) {
    const source = readFileSync(join(REPO_ROOT, file), "utf8");
    if (!source.includes(`DSH 桌面版 ${target}`) || !source.includes(`docs/runtime/${target}.md`)) {
      problems.push(`${file}: 依据注释没有同步当前目标版本 ${target}`);
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("模板版本指针守卫的负向 fixture：旧版本行不算命中当前目标", () => {
  assert.equal(templateRowHasVersion("| 0.0.0 | 0.4.0-rc.1 |\n", "0.4.0-rc.2"), false);
  assert.equal(templateRowHasVersion("| 0.0.0 | 0.4.0-rc.2 |\n", "0.4.0-rc.2"), true);
});
