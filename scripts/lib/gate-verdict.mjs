// @ts-check
// 门禁判定原语：从冒烟输出解析计数行、判「假绿」、给阶段放行结论。
//
// 为什么在 lib/ 而不是留在 gate.mjs：`gate.mjs` 与 `gate-all.mjs` 都要用这套判定，
// 而「CLI 脚本互相 import」会把两个入口焊死在一起（改一个的加载顺序都会影响另一个）。
// 判定是纯函数，放 lib/ 之后两个入口都只依赖 lib。

/**
 * 从冒烟输出里取最后一条 `N PASS / M SKIP / K FAIL` 计数行。
 * 冒烟脚本的约定输出格式见各 `scripts/smoke-*.mjs` 的收尾行。
 * @param {string} output
 * @returns {{ pass: number, skip: number, fail: number } | undefined}
 */
export function parseCounts(output) {
  // 用 String.fromCharCode(27) 构造 ESC，避免在正则字面量里出现控制字符
  // （biome 的 noControlCharactersInRegex 会拦）。
  const esc = String.fromCharCode(27);
  const plain = String(output ?? "")
    .split(`${esc}[`)
    .reduce((acc, part, at) => {
      if (at === 0) return part;
      // 去掉 `[0;32m` 这类 ANSI 参数与结尾的 m
      return acc + part.replace(/^[0-9;]*m/u, "");
    }, "");
  /** @type {{ pass: number, skip: number, fail: number } | undefined} */
  let last;
  for (const match of plain.matchAll(/(\d+)\s+PASS\s*\/\s*(\d+)\s+SKIP\s*\/\s*(\d+)\s+FAIL/gu)) {
    last = { pass: Number(match[1]), skip: Number(match[2]), fail: Number(match[3]) };
  }
  return last;
}

/**
 * 桌面端阶段是否「跑过但什么都没断言」——用于识别假绿。
 * @param {{ pass: number, skip: number, fail: number } | undefined} counts
 * @returns {boolean}
 */
export function isVacuousPass(counts) {
  return counts !== undefined && counts.pass === 0 && counts.fail === 0;
}

/**
 * 桌面阶段的放行判定（2026-11-20 起）。
 *
 * - `missing-counts`：脚本没打印 `N PASS / M SKIP / K FAIL`。没有计数行就无法区分
 *   「全绿」与「一条断言都没跑」——按假绿处理，判失败并提示补计数行。
 * - `vacuous`：有计数行，但 0 PASS / 0 FAIL（全 SKIP 或根本没断言），同样是假绿。
 * - `ok`：确实执行过断言。
 * @param {{ pass: number, skip: number, fail: number } | undefined} counts
 * @returns {"ok" | "missing-counts" | "vacuous"}
 */
export function desktopGateVerdict(counts) {
  if (counts === undefined) return "missing-counts";
  return isVacuousPass(counts) ? "vacuous" : "ok";
}

/**
 * web 与桌面阶段共用的放行判定（2026-11-20 起 web 冒烟也要打印计数行）。
 * @param {{ pass: number, skip: number, fail: number } | undefined} counts
 * @returns {"ok" | "missing-counts" | "vacuous"}
 */
export const gateVerdict = desktopGateVerdict;

/**
 * 需要计数的阶段（web 冒烟 / 桌面回归）的判定；其它阶段（verify/probe）只认退出码。
 *
 * 2026-11-28 之前只有桌面阶段走 `desktopGateVerdict()`，web 阶段只看退出码——于是
 * 「缺 dsh / ego-browser 时打印 SKIP 就 return」的早退路径被显示成 ✓（AUD-XCT-05）。
 * 现在 web 冒烟早退也打印 `0 PASS / N SKIP / 0 FAIL`，这里把它接进同一套判定。
 * @param {string | undefined} scriptName pnpm 脚本名（`smoke:<plugin>` / `smoke:<plugin>-desktop`）
 * @param {{ pass: number, skip: number, fail: number } | undefined} counts
 * @returns {"ok" | "missing-counts" | "vacuous"}
 */
export function countedStageVerdict(scriptName, counts) {
  if (typeof scriptName !== "string" || !scriptName.startsWith("smoke:")) return "ok";
  return gateVerdict(counts);
}
