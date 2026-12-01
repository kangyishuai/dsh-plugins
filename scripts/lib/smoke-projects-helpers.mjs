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

  const createViaModal = async (value, mode) => {
    await page.evaluate(() => document.querySelector("[data-projects-new]")?.click());
    await page.waitForTimeout(350);
    await page.evaluate((which) => {
      const sel = which === "folder" ? "[data-projects-new-folder]" : "[data-projects-new-scratch]";
      document.querySelector(sel)?.click();
    }, mode || "scratch");
    await page.waitForTimeout(250);
    const ok = await page.evaluate((text) => {
      const input = document.querySelector("[data-projects-create-input]");
      const button = document.querySelector("[data-projects-create]");
      if (!input || !button) return false;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }, value);
    await page.waitForTimeout(250);
    await page.evaluate(() => document.querySelector("[data-projects-create]")?.click());
    for (let i = 0; i < 24; i += 1) {
      const done = await page.evaluate(
        (text) =>
          [...document.querySelectorAll("[data-projects-row]")].some((row) =>
            (row.innerText || "").includes(text),
          ) && document.querySelector("[data-projects-new-modal]")?.getAttribute("data-projects-new-modal") === "closed",
        value,
      );
      if (done) return ok === true;
      await page.waitForTimeout(500);
    }
    return false;
  };

  const toggleContext = async () => {
    await page.evaluate(() => {
      const node = [...document.querySelectorAll("[data-projects-rail-toggle]")].find(
        (item) => item.getAttribute("data-projects-rail-toggle") === "context",
      );
      if (node) node.click();
    });
  };
  const railSummaryFor = (id) =>
    page.evaluate(
      (target) =>
        [...document.querySelectorAll("[data-projects-rail-summary]")].some(
          (node) => node.getAttribute("data-projects-rail-summary") === target,
        ),
      id,
    );
  const expandedAttr = () =>
    page.evaluate(() => {
      const node = [...document.querySelectorAll("[data-projects-rail-toggle]")].find(
        (item) => item.getAttribute("data-projects-rail-toggle") === "context",
      );
      return node ? node.getAttribute("aria-expanded") : null;
    });

  const openDetailMenu = async () => {
    const clicked = await page.evaluate(() => {
      const button = document.querySelector("[data-projects-row-menu]");
      if (!button) return false;
      button.click();
      return true;
    });
    await page.waitForTimeout(400);
    return clicked;
  };

// 详情页右栏的「设置抽屉 → 分区」：B3 卡片按分区隐藏（display:none），
// 若在隐藏分区里对 select/按钮赋值再点击，handler 不会产生任何回执——
// 表现就是"保存了但读不到"。这里先把抽屉打开并切到 general，再等卡片真正可见。
const openGeneralPane = async (timeout = 15000) => {
  // 抽屉关着时卡片仍挂载（aside 是 display:none），所以「页签存在」不等于「卡片可见」：
  // 必须按 data-panel-settings-drawer 的状态先把抽屉打开。
  const isDrawerOpen = () =>
    page.evaluate(
      () =>
        document
          .querySelector("[data-panel-settings-drawer]")
          ?.getAttribute("data-panel-settings-drawer") === "open",
    );
  if (!(await isDrawerOpen())) {
    await page.evaluate(() => document.querySelector("[data-panel-settings-open]")?.click());
    await waitUntil(isDrawerOpen, 4000, 150);
  }
  await page.evaluate(() =>
    document.querySelector('[data-panel-settings-pane="general"]')?.click(),
  );
  const visible = await waitUntil(
    async () =>
      (await page.evaluate(() => {
        const node = document.querySelector("[data-projects-thread-defaults-save]");
        return node !== null && node.offsetParent !== null;
      })) === true,
    timeout,
    200,
  );
  const facts = await page.evaluate(() => ({
    hasOpen: document.querySelector("[data-panel-settings-open]") !== null,
    hasPaneTab: document.querySelector('[data-panel-settings-pane="general"]') !== null,
    saveExists: document.querySelector("[data-projects-thread-defaults-save]") !== null,
    saveVisible:
      document.querySelector("[data-projects-thread-defaults-save]")?.offsetParent !== null,
    // 第一个把它藏起来的祖先（display:none / visibility:hidden），修法取决于它是谁
    hiddenAncestor: (() => {
      let node = document.querySelector("[data-projects-thread-defaults-save]");
      while (node && node !== document.body) {
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden") {
          return (
            (node.getAttribute("data-projects-rail-body") !== null ? "rail-body " : "") +
            node.tagName +
            "." +
            String(node.className || "").split(" ")[0]
          );
        }
        node = node.parentElement;
      }
      return "none";
    })(),
  }));
  return { visible: visible === true, ...facts };
};
`;
