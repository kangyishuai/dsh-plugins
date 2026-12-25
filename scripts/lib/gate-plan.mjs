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
 * @property {"basic" | "web" | "desktop"} kind 步骤类别（**结构检查只看它**，不看标题/参数/标题文字）
 * @property {boolean} required 缺脚本时**是否算结构不合格**（由推导侧一次定好，判定侧不再猜）
 */

/**
 * 每个插件额外的确定性 web 冒烟。它们和主 smoke 一样属于必需 web 阶段：
 * - casefile-ui：临时 home 里从空态到项目详情/危险操作 dry-run 的浏览器级联；
 * - projects-artifacts：同时装 projects + artifacts，播种真实项目/工件验证查看器。
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const EXTRA_WEB_SMOKES = Object.freeze({
  casefile: ["smoke:casefile-ui"],
  projects: ["smoke:projects-artifacts"],
});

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
    {
      title: "单测 + lint + 类型 + 规范（pnpm verify）",
      args: ["verify"],
      kind: "basic",
      required: true,
    },
    {
      title: "宿主能力体检（pnpm probe:runtime）",
      args: ["probe:runtime"],
      kind: "basic",
      required: true,
    },
  ];
  if (scripts[webSmoke] !== undefined) {
    // web 冒烟是**必需**的（§6.1 的门禁链路依赖它）；缺脚本就是结构不合格。
    stages.push({
      title: `web 端到端冒烟（pnpm ${webSmoke}）`,
      args: [webSmoke],
      kind: "web",
      required: true,
    });
  } else {
    stages.push({
      title: `web 端到端冒烟（pnpm ${webSmoke}）—— 未定义（结构不合格）`,
      args: [],
      kind: "web",
      required: true,
    });
  }
  for (const extraWebSmoke of EXTRA_WEB_SMOKES[plugin] ?? []) {
    if (scripts[extraWebSmoke] !== undefined) {
      stages.push({
        title: `联动 web 冒烟（pnpm ${extraWebSmoke}）`,
        args: [extraWebSmoke],
        kind: "web",
        required: true,
      });
    } else {
      stages.push({
        title: `联动 web 冒烟（pnpm ${extraWebSmoke}）—— 未定义（结构不合格）`,
        args: [],
        kind: "web",
        required: true,
      });
    }
  }
  if (skipDesktop) return stages;
  const hasDesktop = scripts[desktopSmoke] !== undefined;
  if (hasDesktop) {
    stages.push({
      title: "桌面只读回归（需要调试端口）",
      args: [desktopSmoke, "--require"],
      kind: "desktop",
      required: true,
    });
    if (deep) {
      /** @type {string[]} */
      const extra = [desktopSmoke, "--require", "--deep"];
      if (typeof workspace === "string") extra.push("--workspace", workspace);
      stages.push({ title: "桌面 --deep 端到端", args: extra, kind: "desktop", required: true });
    }
  } else if (hasClientHalf) {
    // 有 client 半却没有桌面脚本 → 结构不合格（`MISS`，见 docs/plugin-conventions.md §6）。
    stages.push({
      title: `桌面回归（pnpm ${desktopSmoke}）—— 有 client 半但脚本缺失`,
      args: [],
      kind: "desktop",
      required: true,
    });
  } else {
    stages.push({
      title: `桌面回归（pnpm ${desktopSmoke}）—— 无 client 半，不适用`,
      args: [],
      kind: "desktop",
      required: false,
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
  void hasClientHalf; // 判定只读步骤表里的 required：推导侧已经决定了「缺了算不算不合格」
  let missing = 0;
  const rows = stages.map((stage) => {
    const hasScript = stage.args.length > 0;
    // **只看 required**：不从 args 反推步骤类型（那会在「无 client 半 + 无桌面脚本」时误判 MISS），
    // 也不在这里重新解释「有没有 client 半」——同一个判断只做一次。
    const mark = hasScript ? "ok" : stage.required ? "MISS" : "n/a";
    if (mark === "MISS") missing += 1;
    return { mark, title: stage.title };
  });
  // @ts-expect-error 收窄 mark 字面量
  return { missing, rows };
}
