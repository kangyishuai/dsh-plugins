// @ts-check
// 门禁覆盖面契约：**每个已发布插件都必须被「门禁 + 冒烟 + 文档」三处同时覆盖**。
//
// 为什么需要：插件清单在四处各写一遍（`packages/*/package.json` 的 private 标记、
// `scripts/gate-all.mjs` 的 RELEASE_PLUGINS、`scripts/index-meta.json` 的 registry 名、
// 根 `package.json` 的 gate:/smoke: 脚本），再加两处文件（`scripts/smoke-<name>[-desktop].mjs`、
// `docs/testing/<name>.md`）。新插件漏一处时**不会有任何东西报错**——CI 依旧全绿，
// 只是那个插件从此没被门禁跑过。这条测试把「覆盖完整」变成可判定的。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** `packages/` 下所有非 private 的包目录名（= 已发布插件）。 */
function publishedPlugins() {
  return readdirSync(join(root, "packages"))
    .filter((dir) => {
      const path = join(root, "packages", dir, "package.json");
      if (!existsSync(path)) return false;
      return JSON.parse(readFileSync(path, "utf8")).private !== true;
    })
    .sort();
}

/** `scripts/gate-all.mjs` 里的 RELEASE_PLUGINS。 */
function gatePlugins() {
  const source = readFileSync(join(root, "scripts", "gate-all.mjs"), "utf8");
  const block = /RELEASE_PLUGINS = \[([\s\S]*?)\];/u.exec(source);
  assert.ok(block, "gate-all.mjs 里找不到 RELEASE_PLUGINS");
  return [...block[1].matchAll(/"([a-z-]+)"/gu)].map((m) => String(m[1])).sort();
}

/** `scripts/index-meta.json` 里登记的插件（去掉 scope 前缀）。 */
function indexMetaPlugins() {
  const meta = JSON.parse(readFileSync(join(root, "scripts", "index-meta.json"), "utf8"));
  return Object.keys(meta.plugins ?? {})
    .map((name) => name.replace(/^@[^/]+\/dsh-/u, ""))
    .sort();
}

test("三份插件清单一致（packages / gate-all / index-meta）", () => {
  const published = publishedPlugins();
  assert.ok(published.length > 0, "packages/ 下没有已发布插件？");
  assert.deepEqual(gatePlugins(), published, "gate-all.mjs 的 RELEASE_PLUGINS 与已发布插件不一致");
  assert.deepEqual(indexMetaPlugins(), published, "index-meta.json 与已发布插件不一致");
});

test("每个已发布插件都有 gate:/smoke:/smoke:-desktop 脚本", () => {
  const scripts = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts;
  for (const plugin of publishedPlugins()) {
    for (const name of [`gate:${plugin}`, `smoke:${plugin}`, `smoke:${plugin}-desktop`]) {
      assert.equal(
        typeof scripts[name],
        "string",
        `根 package.json 缺脚本 ${name}（新插件要接上，否则它永远不被门禁跑到）`,
      );
    }
  }
});

test("每个已发布插件都有 web 冒烟 / 桌面冒烟 / 测试文档三份文件", () => {
  for (const plugin of publishedPlugins()) {
    for (const rel of [
      join("scripts", `smoke-${plugin}.mjs`),
      join("scripts", `smoke-${plugin}-desktop.mjs`),
      join("docs", "testing", `${plugin}.md`),
    ]) {
      assert.ok(existsSync(join(root, rel)), `缺 ${rel}`);
    }
  }
});

test("每个桌面冒烟脚本都支持 --require，且默认只读（不自带写路径开关）", () => {
  // `docs/plugin-conventions.md §6.1`：桌面回归必须支持 `--require`（CI 里没有能人眼确认的窗口），
  // 且**默认只读**——写路径只在 `--deep` 之下。新插件漏掉任一条，那条桌面测试要么跑不到断言、
  // 要么在别人的真实 profile 里产生副作用。
  /** @type {string[]} */
  const problems = [];
  for (const plugin of publishedPlugins()) {
    const rel = join("scripts", `smoke-${plugin}-desktop.mjs`);
    if (!existsSync(join(root, rel))) {
      problems.push(`${plugin}: 缺少 ${rel}`);
      continue;
    }
    const source = readFileSync(join(root, rel), "utf8");
    if (!/--require(?![\w-])/u.test(source)) problems.push(`${rel}: 不支持 --require`);
    const deepCount = (source.match(/--deep/gu) ?? []).length;
    // `--deep` 要么完全不支持（0 处），要么必须同时有「默认只读」的说明/门控。
    if (deepCount > 0 && !/默认只读|默认.{0,6}不写|deep.{0,20}写/u.test(source)) {
      problems.push(`${rel}: 有 --deep 写路径，但没有「默认只读」的门控说明`);
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});
