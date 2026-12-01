// @ts-check
// 项目 web 冒烟（scripts/smoke-projects.mjs）的**浏览器侧公共 harness**。
//
// 为什么单独成文件：那个冒烟脚本已经顶到 ARCH006 的体积上限（超限文件只许变小，
// 累计增量 ≤200 行，见 docs/architecture/tasks.md §4-T2）。把不改行为的通用件搬出来，
// 既给后续断言腾出额度，也让「入口定位 / 等待语义」这类容易踩坑的写法只有一份。
//
// 这里的字符串会被原样插进冒烟的浏览器脚本，位置在 `page` 声明之后（依赖 page 与 result）。

/** 浏览器脚本公共件：轮询等待 + 项目面板入口（断言收集仍在冒烟脚本里，保持 result 归属清晰）。 */
export const PROJECTS_BROWSER_HELPERS = `
// 轮询等待：固定的 waitForTimeout 在慢机器/首次编译时会偶发不足（同 commit 两次跑结果不同）。
const waitUntil = async (fn, timeout = 12000, step = 200) => {
  const startedAt = Date.now();
  for (;;) {
    let value = null;
    try {
      value = await fn();
    } catch (error) {
      value = null;
    }
    if (value) return value;
    if (Date.now() - startedAt >= timeout) return null;
    await new Promise((resolve) => setTimeout(resolve, step));
  }
};
// 项目面板入口：用客户端自己给的稳定锚点 data-projects-nav-icon，而不是本地化 aria-label
// （'项目' / 'Projects' 会随语言与文案漂移，点空或点错都会让 [data-projects-panel] 等不到，
// 表现为「面板打不开、行数为 0」这类难查的偶发红）。
const openProjectsPanel = async (timeout = 20000) => {
  const clicked = await page.evaluate(() => {
    const byLabel =
      document.querySelector("button[aria-label='项目']") ||
      document.querySelector("button[aria-label='Projects']");
    if (byLabel !== null) {
      byLabel.click();
      return "label";
    }
    const icon = document.querySelector("[data-projects-nav-icon]");
    if (icon !== null) {
      (icon.closest("button, [role=button], a") || icon).click();
      return "icon";
    }
    return "no-entry";
  });
  const opened = await waitUntil(
    async () =>
      (await page.evaluate(
        () => Boolean(document.querySelector("[data-projects-panel]")),
      )) === true,
    timeout,
    300,
  );
  const rows = await page.evaluate(() => document.querySelectorAll("[data-projects-row]").length);
  return { clicked, opened: opened === true, rows };
};
`;
