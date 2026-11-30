// @ts-check
// 契约（`docs/plugin-conventions.md §7.4.2` + ADR 0002）：**有破坏性操作界面的插件必须有确认框，
// 且主按钮带宿主的 `data-modal-autofocus`（回车即执行，不可执行时焦点回落「取消」）**。
//
// 为什么：确认框的意义在于「拦住误触」。没有自动聚焦时，用户按回车可能落到「取消」以外的位置，
// 或者根本没有确认动作；而缺这个属性**不会有任何测试失败**——只有真机上误删才会发现。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/**
 * 破坏性动作只在 **agent 工具**侧暴露、client 半是只读视图的插件（不需要确认框）。
 * 每条都要写明理由，新增条目同样需要。
 */
const NO_DESTRUCTIVE_UI = {
  artifacts: "client 半只读（库视图 + 预览）；trash/remove/purge 走 agent 工具，界面不提供入口",
};

/** service 声明的 Remote 里有没有破坏性动作。 */
function hasDestructiveRemote(plugin) {
  const rel = join(root, "packages", plugin, "lib", "service.js");
  if (!existsSync(rel)) return false;
  const source = readFileSync(rel, "utf8");
  const names = [...source.matchAll(/declareRemote\(\w+,\s*"([\w$]+)"\)/gu)].map((match) =>
    String(match[1]),
  );
  if (names.length === 0) {
    // artifacts 用遍历方法集声明：从方法集里取名字。
    const libRel = join(root, "packages", plugin, "lib", "library.js");
    if (!existsSync(libRel)) return false;
    const lib = readFileSync(libRel, "utf8");
    const block = /LIBRARY_METHODS = Object\.freeze\(\[([\s\S]*?)\]\)/u.exec(lib);
    if (block) {
      for (const match of block[1].matchAll(/"([a-zA-Z]+)"/gu)) names.push(String(match[1]));
    }
  }
  return names.some((name) => /remove|purge|trash|delete/i.test(name));
}

/**
 * 焦点契约的两种合规实现（§7.4.2）：
 * 1. 用宿主 modal 的主按钮 + `data-modal-autofocus`（回车即执行）；
 * 2. 自己做焦点管理（`ref.focus()` + 注释里引用 §7.4.2）——casefile 是这种，且**故意把焦点给
 *    「取消」**（安全项优先），比「回车即删」更保守。
 * 两条都不满足 = 确认框没有焦点契约，键盘/屏读用户按回车时焦点可能停在 body 上。
 */
function hasFocusContract(client) {
  if (client.includes("data-modal-autofocus")) return true;
  const focusCalls = (client.match(/\.focus\(\)/gu) ?? []).length;
  return focusCalls >= 2 && client.includes("7.4.2");
}

test("有破坏性 Remote 的插件，其 client 半必须有焦点契约", () => {
  /** @type {string[]} */
  const problems = [];
  for (const plugin of readdirSync(join(root, "packages"))) {
    const clientRel = join(root, "packages", plugin, "lib", "client.js");
    if (!existsSync(clientRel)) continue;
    if (NO_DESTRUCTIVE_UI[/** @type {keyof typeof NO_DESTRUCTIVE_UI} */ (plugin)] !== undefined)
      continue;
    if (!hasDestructiveRemote(plugin)) continue;
    // chunk 拆分后（ADR 0030），焦点管理可能住在 `client.<x>.js` 里：读 client 半全部源码。
    const clientDir = join(root, "packages", plugin, "lib");
    const client = [
      readFileSync(clientRel, "utf8"),
      ...readdirSync(clientDir)
        .filter((name) => /^client\.[A-Za-z0-9._-]+\.js$/u.test(name))
        .map((name) => readFileSync(join(clientDir, name), "utf8")),
    ].join("\n");
    if (!hasFocusContract(client)) {
      problems.push(
        `${plugin}: 有破坏性 Remote，但 client 半既没有 data-modal-autofocus 也没有显式焦点管理`,
      );
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("NO_DESTRUCTIVE_UI 的条目仍然成立（允许清单不许腐烂）", () => {
  for (const [plugin, reason] of Object.entries(NO_DESTRUCTIVE_UI)) {
    const clientRel = join(root, "packages", plugin, "lib", "client.js");
    assert.ok(existsSync(clientRel), `${plugin}: 没有 client 半，请从清单删掉`);
    assert.ok(reason.length > 10, `${plugin}: 允许理由太短`);
    // 一旦它开始出现确认/删除类界面，这条允许就过期了。
    // chunk 拆分后（ADR 0030），焦点管理可能住在 `client.<x>.js` 里：读 client 半全部源码。
    const clientDir = join(root, "packages", plugin, "lib");
    const client = [
      readFileSync(clientRel, "utf8"),
      ...readdirSync(clientDir)
        .filter((name) => /^client\.[A-Za-z0-9._-]+\.js$/u.test(name))
        .map((name) => readFileSync(join(clientDir, name), "utf8")),
    ].join("\n");
    assert.equal(
      /data-modal-autofocus|确认删除|确认清空/u.test(client),
      false,
      `${plugin}: client 半已经出现破坏性 UI，请从 NO_DESTRUCTIVE_UI 删掉`,
    );
  }
});
