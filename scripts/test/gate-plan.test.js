// @ts-check
// 契约：单插件门禁的**步骤推导规则**（原先内联在 `gate.mjs` 的 main 里，无测试）。
//
// 为什么值得钉住：门禁的全部价值在于「不能没跑还说通过」。规则错一处的后果分别是：
//   - `--skip-desktop` 没跳过 → 无调试端口时必然失败；
//   - 有 client 半却缺桌面脚本时不判 MISS → 缺门禁的插件被当成合格；
//   - 无 web 半时报失败 → 没有 web 半的插件永远过不了；
//   - `--deep` 没带 `--workspace` 时少跑一步 → 写文件类 e2e 静默缺失。
import assert from "node:assert/strict";
import { test } from "node:test";

import { buildStages, inspectStructure } from "../lib/gate-plan.mjs";

/** @param {Partial<Parameters<typeof buildStages>[0]>} overrides */
function plan(overrides = {}) {
  return buildStages({
    plugin: "demo",
    scripts: { "smoke:demo": "node x", "smoke:demo-desktop": "node y" },
    skipDesktop: false,
    deep: false,
    workspace: null,
    hasClientHalf: true,
    ...overrides,
  });
}

test("常规插件：verify → probe → web 冒烟 → 桌面只读", () => {
  const stages = plan();
  assert.deepEqual(
    stages.map((stage) => stage.args[0]),
    ["verify", "probe:runtime", "smoke:demo", "smoke:demo-desktop"],
  );
  assert.deepEqual(stages[3].args, ["smoke:demo-desktop", "--require"], "桌面步必须带 --require");
});

test("--skip-desktop 只砍掉桌面步，web 冒烟照跑", () => {
  const stages = plan({ skipDesktop: true });
  assert.deepEqual(
    stages.map((stage) => stage.args[0]),
    ["verify", "probe:runtime", "smoke:demo"],
  );
});

test("--deep 追加 --deep 步；给 --workspace 就带上，不给就用调用方默认", () => {
  const withWorkspace = plan({ deep: true, workspace: "/tmp/w" });
  assert.deepEqual(withWorkspace.at(-1)?.args, [
    "smoke:demo-desktop",
    "--require",
    "--deep",
    "--workspace",
    "/tmp/w",
  ]);
  const withoutWorkspace = plan({ deep: true });
  assert.deepEqual(withoutWorkspace.at(-1)?.args, ["smoke:demo-desktop", "--require", "--deep"]);
});

test("缺 web 冒烟脚本：结构不合格（T7 已统一口径：必需步骤缺脚本就是 MISS）", () => {
  const stages = plan({ scripts: { "smoke:demo-desktop": "node y" } });
  const web = stages.find((stage) => stage.kind === "web");
  assert.equal(web?.required, true, "web 冒烟是必需步骤（§6.1 的门禁链路依赖它）");
  const { missing, rows } = inspectStructure(stages, { hasClientHalf: true });
  assert.equal(missing, 1, "必需步骤缺脚本 → 结构不合格");
  assert.equal(rows.find((row) => row.title.includes("web 端到端"))?.mark, "MISS");
});

test("有 client 半但缺桌面脚本：结构不合格（MISS）", () => {
  const stages = plan({ scripts: { "smoke:demo": "node x" } });
  const { missing, rows } = inspectStructure(stages, { hasClientHalf: true });
  assert.equal(missing, 1);
  assert.equal(rows.at(-1)?.mark, "MISS");
});

test("无 client 半且无桌面脚本：桌面步判 n/a（required=false），整体仍合格", () => {
  const stages = plan({ scripts: { "smoke:demo": "node x" }, hasClientHalf: false });
  const desktop = stages.at(-1);
  assert.equal(desktop?.kind, "desktop");
  assert.equal(desktop?.required, false, "无 client 半时桌面步不适用：由推导侧标 required=false");
  const { missing, rows } = inspectStructure(stages, { hasClientHalf: false });
  assert.equal(missing, 0);
  assert.equal(rows.at(-1)?.mark, "n/a");
});

test("判定只读 required：同一份步骤表换个 hasClientHalf 也不改结论", () => {
  const stages = plan({ scripts: { "smoke:demo": "node x" }, hasClientHalf: false });
  // 推导侧已经把「无 client 半 → 桌面步 required=false」定好；判定侧不该再解释一遍。
  assert.deepEqual(
    inspectStructure(stages, { hasClientHalf: false }),
    inspectStructure(stages, { hasClientHalf: true }),
  );
});
