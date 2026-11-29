// @ts-check
// **单插件门禁的步骤推导**（纯逻辑）：给定插件名、脚本表与选项，算出要跑哪几步。
//
// 为什么单独一个模块：`scripts/gate.mjs` 原先在 main 里**内联**推步骤（约 50 行分支），
// 于是「有 client 半但缺桌面脚本要判 MISS」「`--skip-desktop` 只跳过桌面步」「`--deep` 没给
// `--workspace` 也要跑」这些规则只能靠人读 main 才知道，且**完全没有测试**（`gate-all` 有
// `gate-all.test.js`，`gate` 没有）。规则抽出来之后可以逐条钉住。
//
// 这里只做「推导」，不读文件、不跑命令：读 `package.json` 与 `dsh.client` 由调用方负责。

/**
 * @typedef {object} Stage
 * @property {string} title
 * @property {string[]} args
 * @property {"basic" | "web" | "desktop"} kind 步骤类别（**结构检查只看它**，不看标题/参数）
 * @property {boolean} [optional] 没有对应脚本时跳过而不是失败
 * @property {boolean} [missing] 本应有脚本却缺失（跳过也算失败）
 */

/**
 * @typedef {object} PlanInput
 * @property {string} plugin
 * @property {Record<string, string>} scripts 根 `package.json` 的 scripts
 * @property {boolean} skipDesktop
 * @property {boolean} deep
 * @property {string | null} workspace
 * @property {boolean} hasClientHalf
 */

/**
 * 推导一个插件的门禁步骤。
 * @param {PlanInput} input
 * @returns {Stage[]}
 */
export function buildStages({ plugin, scripts, skipDesktop, deep, workspace, hasClientHalf }) {
  const webSmoke = `smoke:${plugin}`;
  const desktopSmoke = `smoke:${plugin}-desktop`;
  /** @type {Stage[]} */
  const stages = [
    { title: "单测 + lint + 类型 + 规范（pnpm verify）", args: ["verify"], kind: "basic" },
    { title: "宿主能力体检（pnpm probe:runtime）", args: ["probe:runtime"], kind: "basic" },
  ];
  if (scripts[webSmoke] !== undefined) {
    stages.push({ title: `web 端到端冒烟（pnpm ${webSmoke}）`, args: [webSmoke], kind: "web" });
  } else {
    // web 冒烟缺失**不算失败**：有的插件没有 web 半（见 §6.1 的适用面）。
    stages.push({
      title: `web 端到端冒烟（pnpm ${webSmoke}）—— 未定义，跳过`,
      args: [],
      kind: "web",
      optional: true,
    });
  }
  if (skipDesktop) return stages;
  const hasDesktop = scripts[desktopSmoke] !== undefined;
  if (hasDesktop) {
    stages.push({
      title: "桌面只读回归（需要调试端口）",
      args: [desktopSmoke, "--require"],
      kind: "desktop",
    });
    if (deep) {
      /** @type {string[]} */
      const extra = [desktopSmoke, "--require", "--deep"];
      if (typeof workspace === "string") extra.push("--workspace", workspace);
      stages.push({ title: "桌面 --deep 端到端", args: extra, kind: "desktop" });
    }
  } else if (hasClientHalf) {
    // 有 client 半却没有桌面脚本 → 结构不合格（`MISS`，见 docs/plugin-conventions.md §6）。
    stages.push({
      title: `桌面回归（pnpm ${desktopSmoke}）—— 有 client 半但脚本缺失`,
      args: [],
      kind: "desktop",
      optional: true,
      missing: true,
    });
  } else {
    stages.push({
      title: `桌面回归（pnpm ${desktopSmoke}）—— 无 client 半，跳过`,
      args: [],
      kind: "desktop",
      optional: true,
    });
  }
  return stages;
}

/**
 * 结构检查（`--dry-run` 用的判据）：必需步骤没有对应脚本就算不合格。
 *
 * 桌面步对「有 client 半」的插件是**必需**的；对没有 client 半的插件是 `n/a`（不算失败）。
 * @param {Stage[]} stages
 * @param {{ hasClientHalf: boolean }} options
 * @returns {{ missing: number, rows: Array<{ mark: "ok" | "n/a" | "MISS", title: string }> }}
 */
export function inspectStructure(stages, { hasClientHalf }) {
  let missing = 0;
  const rows = stages.map((stage) => {
    const hasScript = stage.args.length > 0;
    // 判「这条缺失该不该算不合格」只按 kind，**不从 args 反推**：
    // 原先 `args[0].endsWith("-desktop")` 在「无 client 半 + 无桌面脚本」时 args 为空、
    // 反推不到 desktop，于是把不需要桌面端的插件判成 MISS（真实缺陷，抽模块时才暴露）。
    const notApplicable = stage.kind === "desktop" && !hasClientHalf;
    const mark = hasScript ? "ok" : notApplicable ? "n/a" : "MISS";
    if (mark === "MISS") missing += 1;
    return { mark, title: stage.title };
  });
  // @ts-expect-error 收窄 mark 字面量
  return { missing, rows };
}
