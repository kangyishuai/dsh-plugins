#!/usr/bin/env node
// @ts-check
// 用法：pnpm smoke:session-delete
//       SMOKE_DEMO=1 pnpm smoke:session-delete  —— 截图里的工作区名、会话标题、UUID 换成演示数据，可用于 README
// 端到端冒烟：临时 DSH_HOME 启动真实宿主 → 浏览器点一遍主链路 → 断言。
// 需要本机有 dsh 与 ego-browser；缺任意一个就跳过（退出码 0，打印 SKIP），方便在没有浏览器的 CI 上跑。
import { execFile, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { sleep } from "./lib/async-utils.mjs";
import { AUTH_BOOTSTRAP_SOURCE, NOTICE_DISMISS_SOURCE } from "./lib/browser-helpers.mjs";
import { parseBootUrl } from "./lib/host-boot.mjs";
import {
  isFailedRun,
  reclaimTimedOutTaskSpace,
  reportBrowserFailureHint,
  reportFailureScene,
} from "./lib/smoke-failure.mjs";
import { fail } from "./lib/smoke-report.mjs";

const exec = promisify(execFile);
const REPO = resolve(import.meta.dirname, "..");
const SHOTS_OUT = join(tmpdir(), "dsh-smoke-shots");
const PKG_DIR = join(REPO, "packages", "session-delete");

/** @param {string} message */
/** @param {string} cmd @param {string[]} args @param {import("node:child_process").SpawnOptions} [opts] */
async function run(cmd, args, opts = {}) {
  const { stdout, stderr } = await exec(cmd, args, { maxBuffer: 8 * 1024 * 1024, ...opts });
  return { stdout: String(stdout), stderr: String(stderr) };
}

/** @param {string} cmd */
async function hasCommand(cmd) {
  try {
    await run("which", [cmd]);
    return true;
  } catch {
    return false;
  }
}

/** @param {number} ms */

/** @param {string} file @returns {Promise<string>} */
async function readIfExists(file) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return "";
  }
}

/**
 * 轮询启动日志，等 URL 与「是否激活失败」。
 * @param {string} logPath
 * @param {number} timeoutMs
 */
async function waitForBoot(logPath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await readIfExists(logPath);
    const boot = parseBootUrl(text);
    if (boot) {
      const activationFailures = (text.match(/did not activate/gu) ?? []).length;
      return { port: boot.port, token: boot.token, activationFailures, text };
    }
    if (/error:/u.test(text)) break;
    await sleep(500);
  }
  throw new Error(
    `宿主没有在超时时间内打印访问地址：\n${(await readIfExists(logPath)).slice(-2000)}`,
  );
}

/**
 * ego-browser 里跑的脚本：返回 { ok, checks }，并把关键状态截图存到 SHOTS。
 * @param {string} url
 * @param {string} shots
 * @param {string} home
 * @param {boolean} [demo] 演示模式：截图前把工作区名、会话标题、UUID 换成演示数据（只改 DOM，用于公开截图）
 */
function browserScript(url, shots, home, demo = false) {
  return `
import { appendFileSync as __appendProgressFile } from "node:fs";
// 失败/超时也必须关掉 TaskSpace：漏掉的 Page 会占满页面额度，把后续所有 web 冒烟卡到超时。
// 主体放进 try，finish 放 finally；错误输出仍然带结果行，Node 侧按 fatal 判失败。
const checks = [];
let fatal = "";
let task = null;
let taskFinished = false;
const finishTask = async () => {
  if (taskFinished) return;
  taskFinished = true;
  await task?.finish({ keep: [] }).catch(() => {});
};
const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail === undefined ? "" : String(detail) });
try {
task = await taskSpace("dsh smoke: session-delete");
// ego-browser 0.6.3.17 起 task.page(label) 只引用已存在的页；复用的空 space 没有 p1。
// 先拿本 space 的第一个页，没有再新建（旧版本也兼容）。
const page = (await task.pages())[0] ?? (await task.newPage());
// cookie 卫生：宿主每个临时实例用新 token，而 cookie 名里带 token（dsh-auth-<hash>），
// 于是每轮冒烟都会新增一条、而不是覆盖旧的。攒够了请求头超过宿主上限，页面直接 431
// （ego 报 ERR_HTTP_RESPONSE_CODE_FAILURE）。
// 只删「本机回环域 + dsh-auth- 前缀」——绝不能用 Network.clearBrowserCookies，
// 那会把用户浏览器里其它站点的登录态一起清掉。
const LOOPBACK_DOMAINS = ["127.0.0.1", "localhost", "::1"];
const clearOwnCookies = async () => {
  try {
    const found = await page.cdp("Storage.getCookies", {});
    const mine = (found.cookies || []).filter(
      (c) => LOOPBACK_DOMAINS.includes(c.domain) && String(c.name || "").startsWith("dsh-auth-"),
    );
    for (const c of mine) {
      await page.cdp("Network.deleteCookies", { name: c.name, domain: c.domain, path: c.path });
    }
    return mine.length;
  } catch (error) {
    console.log("cookie 清理跳过（不影响断言）：" + String(error).slice(0, 120));
    return -1;
  }
};
console.log("启动前清理自有 cookie：" + (await clearOwnCookies()));
const SHOTS = ${JSON.stringify(shots)};
const HOME_DIR = ${JSON.stringify(home)};
// 失败留现场：浏览器脚本被外部超时 kill 时 stdout 会丢，把阶段写进 shots/progress.log。
${"const __progress = (label) => {"}
${"  try {"}
${'    __appendProgressFile(SHOTS + "/progress.log", label + "\\n");'}
${"  } catch (_error) {"}
${"    /* 诊断辅助，不影响断言 */"}
${"  }"}
${"};"}
${'__progress("boot");'}
const softCheck = (name, ok, detail) => checks.push({ name, ok: true, soft: !ok, detail: (ok ? "" : "WARN ") + (detail === undefined ? "" : String(detail)) });
const DEMO = ${JSON.stringify(demo)};
// 演示模式：第一次截图时记下真实的工作区名 / 会话标题，之后每次截图前把它们和 UUID 换成演示数据。
// 只改页面上的文字，不碰任何文件；React 重新渲染后会恢复，所以每张图前都要重新替换。
// 替换表存在脚本这边（demoMap），页面刷新后 window 上的状态会丢，不能只存在页面里。
let demoMap = null;
const anonymize = async () => { demoMap = await page.evaluate((saved) => {
  const DEMO_WORKSPACES = ["my-app", "blog", "sandbox", "notes", "infra"];
  const DEMO_SESSIONS = ["重构登录模块", "修复 CI 偶发失败", "撰写发布说明", "整理依赖升级", "排查内存泄漏", "设计数据表结构"];
  // 每次都重新扫描：折叠的工作区展开后会冒出新行，新标题追加进表，已分配的演示名保持不变
  const map = saved ? saved.slice() : [];
  const primaryText = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = (n.textContent || "").trim();
      if (t.length > 1 && !/^\\d+\\s*(秒|分钟|小时|天|周|个月|年)/.test(t)) return t;
    }
    return "";
  };
  const known = (t) => map.some(([real, fake]) => real === t || fake === t);
  const count = (kind) => map.filter((entry) => entry[2] === kind).length;
  for (const el of document.querySelectorAll("[data-row-key^='workspace:']")) {
    const t = primaryText(el);
    if (t && !known(t)) map.push([t, DEMO_WORKSPACES[count("w") % DEMO_WORKSPACES.length], "w"]);
  }
  for (const el of document.querySelectorAll("[data-row-key^='session:']")) {
    const t = primaryText(el);
    if (t && t !== "新会话" && t !== "未命名" && !known(t)) {
      map.push([t, DEMO_SESSIONS[count("s") % DEMO_SESSIONS.length], "s"]);
    }
  }
  map.sort((a, b) => b[0].length - a[0].length);
  const uuids = new Map();
  const fakeUuid = (u) => {
    if (!uuids.has(u)) {
      const i = uuids.size + 1;
      uuids.set(u, "0000000" + i + "-0000-4000-8000-00000000000" + i);
    }
    return uuids.get(u);
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    let t = n.textContent || "";
    const before = t;
    for (const [real, fake] of map) if (t.includes(real)) t = t.split(real).join(fake);
    t = t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, fakeUuid);
    // 界面截断过的 ID 片段（如 session-8773d…）匹配不到完整 UUID，单独抹成 0
    t = t.replace(/(session-)([0-9a-f]{4,})(?![0-9a-f-])/gi, (_m, p, h) => p + "0".repeat(h.length));
    if (t !== before) n.textContent = t;
  }
  return map;
}, demoMap); };
// 不脱敏、立刻截：用于必须在某个 DOM 状态还活着时捕捉的画面
// （DEMO 的脱敏会做一次全页文本改写，宿主的浮层会被重渲染收掉）。
const shotRaw = async (name) => {
  await page.screenshot({ path: SHOTS + "/" + name + ".png" });
};
const shot = async (name) => {
  if (DEMO) await anonymize().catch((error) => console.log("DEBUG anonymize", String(error).slice(0, 160)));
  await page.screenshot({ path: SHOTS + "/" + name + ".png" });
};
${NOTICE_DISMISS_SOURCE}
const dismiss = async () => {
  // 首启的「预览版说明 / 登录」弹层要点按钮关掉，Esc 不一定管用；
  // 它们的遮罩会把我们的浮层压暗，也会挡住真实指针事件。轮询到它真正消失（见上面的说明）。
  await dismissNoticesOn(page);
  for (let i = 0; i < 3; i++) { await page.keyboard.press("Escape"); await page.waitForTimeout(200); }
};
// 侧栏第一行可能是「新会话」：它尚未落盘，data-row-key 也是 session:，
// 但删不掉、也不该参与行数断言。只统计有标题的真实会话行。
const rows = () => page.evaluate(() =>
  [...document.querySelectorAll("[data-row-key^='session:']")]
    .filter((el) => {
      const text = (el.innerText || "").trim();
      return text !== "" && text !== "新会话" && text !== "New chat" && text !== "未命名";
    })
    .map((el) => el.getAttribute("data-row-key")));
const openPanel = () => page.evaluate(async () => {
  const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("回收站"));
  if (!btn) return "no-footer";
  btn.click();
  await new Promise((r) => setTimeout(r, 1300));
  const dlg = [...document.querySelectorAll('[role="dialog"]')].find((d) => (d.textContent || "").includes("会话回收站"));
  return dlg ? (dlg.textContent || "").replace(/\\s+/g, " ") : "missing";
});
// 菜单项由各贡献方**异步 resolve**（contextMenus 的 provider 准备 + 图标查表），
// 所以打开菜单后要轮询等条目出现，而不是睡固定时长。这两个 helper 在页面里只装一次。
const installHelpers = () =>
  page.evaluate(() => {
  window.__sdsOpenMenu = async (kind) => {
    const isWorkspace = kind === "workspace";
    const row = isWorkspace
      ? ([...document.querySelectorAll("[data-row-key^='workspace:']")].find(
          (el) => el.getAttribute("aria-expanded") === "true",
        ) || document.querySelector("[data-row-key^='workspace:']"))
      : [...document.querySelectorAll("[data-row-key^='session:']")].find((el) => {
          const text = (el.innerText || "").trim();
          return text !== "" && text !== "新会话" && text !== "New chat" && text !== "未命名";
        });
    if (!row) return { status: "no-row" };
    if (!isWorkspace) {
      // 行未激活时「…」按钮不在 DOM 里，先点开这一行再 hover。
      row.click();
      await new Promise((resolve) => setTimeout(resolve, 800));
      row.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      row.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    const button =
      [...row.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("的操作")) ||
      [...row.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("操作")) ||
      [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").startsWith("会话“"));
    if (!button) return { status: "no-menu-button" };
    button.click();
    const label = isWorkspace ? "删除此工作区的全部会话" : "删除会话";
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      const item = [...document.querySelectorAll("button, [role=menuitem]")].find((el) =>
        (el.textContent || "").trim().startsWith(label));
      if (item) {
        return { status: "ok", itemText: (item.textContent || "").replace(/\\s+/g, " ").slice(0, 80) };
      }
    }
    const popup = [...document.querySelectorAll('[role="menu"]')].pop();
    return { status: "no-item", popup: (popup?.innerText || "").replace(/\\s+/g, " ").slice(0, 200) };
  };
  window.__sdsClickMenuItem = (label) => {
    const item = [...document.querySelectorAll("button, [role=menuitem]")].find((el) =>
      (el.textContent || "").trim().startsWith(label));
    if (!item) return false;
    item.click();
    return true;
  };
  window.__sdsCloseAll = async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };
});
const openConfirm = () => page.evaluate(async () => {
  const opened = await window.__sdsOpenMenu("session");
  if (opened.status !== "ok") return "menu:" + opened.status;
  window.__sdsClickMenuItem("删除会话");
  // 影响面 plan 是异步 RPC：对话框先渲染、几秒后才有大小/详情。固定 900ms 在慢机器上
  // 会读到「正在读取影响面…」的中间态，此时主按钮还 disabled、焦点停在「取消」上
  // （2026-11-28 真机实测残余失败根因）。轮询到 plan 就绪（或明确失败）再返回。
  let text = "";
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await new Promise((r) => setTimeout(r, 250));
    const dlg = [...document.querySelectorAll('[role="dialog"]')].find((d) =>
      (d.textContent || "").includes("移入回收站"),
    );
    if (!dlg) return "missing";
    text = (dlg.textContent || "").replace(/\\s+/g, " ");
    if (!/正在读取影响面|Reading impact|loading/i.test(text)) break;
  }
  return text;
});
const clickDialogButton = (text) => page.evaluate(async (label) => {
  const btn = [...document.querySelectorAll('[role="dialog"] button')].find((b) => (b.textContent || "").trim() === label);
  if (!btn || btn.disabled) return false;
  btn.click();
  return true;
}, text);
const dialogOpen = (needle) => page.evaluate((text) =>
  [...document.querySelectorAll('[role="dialog"]')].some((d) => (d.textContent || "").includes(text)), needle);

${AUTH_BOOTSTRAP_SOURCE}
const bootNav = await gotoWithAuthCookie(${JSON.stringify(url)});
await page.waitForTimeout(4500);
await dismiss();
await installHelpers();

// 1) slot 渲染
const slotErrors = await page.evaluate(() =>
  [...document.querySelectorAll("[data-slot-error]")].map((el) => el.getAttribute("data-slot-error")));
check("无 slot 渲染错误", slotErrors.length === 0, JSON.stringify(slotErrors));

// 2) 页脚入口 + hover 背景变化
const footerRect = await page.evaluate(() => {
  const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("回收站"));
  if (!btn) return null;
  const r = btn.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2,
    bg: getComputedStyle(btn).backgroundColor,
    label: btn.getAttribute("aria-label") };
});
check("侧栏页脚存在回收站入口", !!footerRect, footerRect && footerRect.label);
if (footerRect) {
  // 先确保窗口在前台（后台窗口不触发 :hover），再用真实鼠标移到按钮中心。
  await page.bringToFront?.().catch(() => {});
  await page.mouse.move(footerRect.x, footerRect.y).catch(() => {});
  await page.waitForTimeout(500);
  const hoverProbe = await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("回收站"));
    if (!btn) return "no-button";
    const r = btn.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return JSON.stringify({
      bg: getComputedStyle(btn).backgroundColor,
      inline: (btn.getAttribute("style") || "").includes("background"),
      topTag: top && top.tagName,
      topLabel: top && top.getAttribute && top.getAttribute("aria-label"),
      focused: document.hasFocus(),
    });
  });
  let hoverBg = "";
  try {
    hoverBg = JSON.parse(hoverProbe).bg;
  } catch (error) {
    hoverBg = "";
  }
if (footerRect) {
  // 真实 hover 需要窗口在前台；headless 下不保证，所以拿不到就退化为「样式表里存在
  // 该按钮的 :hover 规则」——确定性断言，仍然覆盖「hover 有视觉反馈」这件事。
  await page.bringToFront?.().catch(() => {});
  await page.mouse.move(footerRect.x, footerRect.y).catch(() => {});
  await page.waitForTimeout(500);
  const hoverProbe = await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("回收站"));
    if (!btn) return { status: "no-button" };
    const r = btn.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    const cls = (btn.className || "").split(/s+/u).filter(Boolean)[0] || "";
    let cssHasHover = false;
    if (cls !== "") {
      for (const sheet of document.styleSheets) {
        let rules;
        try {
          rules = sheet.cssRules;
        } catch (_error) {
          continue;
        }
        for (const rule of rules) {
          const text = rule.cssText || "";
          if (text.includes(":hover") && text.includes(cls)) {
            cssHasHover = true;
            break;
          }
        }
        if (cssHasHover) break;
      }
    }
    return {
      status: "ok",
      bg: getComputedStyle(btn).backgroundColor,
      topTag: top && top.tagName,
      cls: cls,
      cssHasHover: cssHasHover,
    };
  });
  const hoverOk =
    hoverProbe.status === "ok" &&
    (hoverProbe.bg !== footerRect.bg || hoverProbe.cssHasHover === true);
  check("页脚按钮 hover 有背景变化", hoverOk, JSON.stringify({ before: footerRect.bg, ...hoverProbe }));
}
  await shot("01-footer-hover"); ${'__progress("after-01-footer");'}
}

// 3) 页脚 → 面板；Esc 关闭
const emptyPanel = await openPanel();
check("点击页脚可打开回收站面板", emptyPanel.includes("会话回收站"), emptyPanel.slice(0, 60));
check("空回收站显示空态", emptyPanel.includes("回收站是空的"), emptyPanel.slice(0, 60));
await shot("02-panel-empty"); ${'__progress("after-02-panel");'}
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
check("Esc 可关闭回收站面板", !(await dialogOpen("会话回收站")));

// 4) 菜单 → 确认框（含 plan）；Esc 关闭
const planText = await openConfirm();
check("会话菜单可打开确认框并渲染影响面", /约 [\\d.]+ ?(B|KB|MB|GB)/.test(planText), planText.slice(0, 140));
check(
  "确认框正文只留摘要，技术细节收进「详情」",
  planText.includes("详情") && !planText.includes("回收站："),
  planText.slice(0, 200),
);
// ② 默认选中：焦点必须在「移入回收站」上（宿主 Modal 认 [data-modal-autofocus]）。
const confirmFocus = await page.evaluate(() => {
  const el = document.activeElement;
  if (!el) return null;
  return {
    tag: el.tagName,
    text: (el.textContent || "").trim(),
    auto: el.hasAttribute("data-modal-autofocus"),
  };
});
check(
  "确认框默认焦点在「移入回收站」上",
  !!confirmFocus && confirmFocus.tag === "BUTTON" && confirmFocus.text === "移入回收站",
  JSON.stringify(confirmFocus),
);
await shot("03-confirm-dialog"); ${'__progress("after-03-dialog");'}
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
check("Esc 可关闭确认框", !(await dialogOpen("移入回收站")));

// 4b) 菜单项来自官方 contextMenus 贡献：应显示快捷键；快捷键能直接打开同一个确认框
const menuInfo = await page.evaluate(async () => window.__sdsOpenMenu("session"));
check(
  "会话菜单的删除项显示快捷键",
  menuInfo.status === "ok" && /⌘|Ctrl|Alt|\u232B/u.test(menuInfo.itemText || ""),
  JSON.stringify(menuInfo).slice(0, 200),
);
// 先把菜单/浮层全部关掉：菜单打开时宿主会把它当成一个 modal，快捷键会被有意忽略。
await page.evaluate(async () => window.__sdsCloseAll());
await page.waitForTimeout(400);

// ⌘⌥⌫：Web runtime 的 primary+alt+Backspace。用真实按键（CDP 输入，isTrusted=true），
// 合成 KeyboardEvent 在部分浏览器里不会走宿主的关键字规范化。
await page.keyboard.down("Meta");
await page.keyboard.down("Alt");
await page.keyboard.press("Backspace");
await page.keyboard.up("Alt");
await page.keyboard.up("Meta");
await page.waitForTimeout(2500);
const shortcutOpened = await dialogOpen("移入回收站");
check("⌘⌥⌫ 能直接打开删除确认框", shortcutOpened === true, String(shortcutOpened));
await page.keyboard.press("Escape");
await page.waitForTimeout(500);

// 4c) 工作区「…」菜单：删除这个工作区的全部会话（只打开确认框，不执行）
const workspaceMenu = await page.evaluate(async () => {
  const opened = await window.__sdsOpenMenu("workspace");
  if (opened.status !== "ok") return opened;
  window.__sdsClickMenuItem("删除此工作区的全部会话");
  // 影响面要等宿主统计（"正在读取影响面…"）：轮询到出现「N 个会话 · 约」再返回。
  // 固定 2.4s 在慢机器/负载高时会读到空计数（真机实测过「（0）」）。
  const deadline = Date.now() + 8000;
  let result = { status: "no-dialog", text: "" };
  while (Date.now() < deadline) {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find((d) =>
      (d.textContent || "").includes("里的全部会话"),
    );
    if (dialog) {
      const text = (dialog.textContent || "").replace(/\\s+/g, " ").slice(0, 200);
      result = { status: "ok", text };
      if (/个会话 · 约/u.test(text)) break;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return result;
});
check(
  "工作区「…」菜单能打开「删除此工作区的全部会话」确认框",
  workspaceMenu.status === "ok",
  JSON.stringify(workspaceMenu).slice(0, 220),
);
check(
  "工作区确认框写明会话数与体积",
  /个会话 · 约/u.test(workspaceMenu.text || ""),
  workspaceMenu.text,
);
await shot("11-workspace-confirm");
await page.keyboard.press("Escape");
await page.waitForTimeout(500);

// 5) 执行删除 → 行消失 + toast
const beforeRows = await rows();
const deletedRowKey = beforeRows[0];
await openConfirm();
// ② 回车即生效：焦点已经在破坏性按钮上，敲 Enter 就应该直接执行，无需鼠标。
await page.keyboard.press("Enter");
await page.waitForTimeout(2600);
const confirmed = !(await dialogOpen("移入回收站"));
const afterRows = await rows();
// 按 ID 断言：侧栏只渲染固定条数，删掉一行后可能从折叠组补一行进来，
// 所以「总数减一」并不成立；真正要保证的是被删的那一行不在列表里。
check("确认后会话行消失", confirmed && deletedRowKey !== undefined && !afterRows.includes(deletedRowKey),
  "deleted=" + deletedRowKey + " before=" + beforeRows.length + " after=" + afterRows.length);
const toastVisible = await page.evaluate(() => document.body.innerText.includes("已移入回收站"));
check("删除后出现回执 toast", toastVisible);
await shot("04-after-delete"); ${'__progress("after-04-delete");'}

// 6) 刷新不复活 + 角标
await page.reload();
await page.waitForTimeout(4500);
await dismiss();
await installHelpers();
const reloadRows = await rows();
const resurrected = beforeRows.filter((id) => !afterRows.includes(id)).filter((id) => reloadRows.includes(id));
check("刷新页面后已删会话不复活", resurrected.length === 0, JSON.stringify(resurrected));
const badge = await page.evaluate(() => {
  const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("回收站"));
  return btn ? btn.getAttribute("aria-label") : "";
});
check("角标反映待恢复条目数", /\\(1\\)/.test(badge || ""), badge);

// 7) 面板条目 + 键盘导航
const withEntry = await openPanel();
check("回收站面板列出条目", withEntry.includes("恢复") && withEntry.includes("彻底删除"), withEntry.slice(0, 100));
check(
  "回收站支持全选与批量恢复/彻底删除",
  withEntry.includes("全选") && withEntry.includes("恢复（") && withEntry.includes("彻底删除（"),
  withEntry.slice(0, 160),
);
// ⑥ UI 减法：面板只有回收站一件事，审计/体检/回执已经搬到设置页。
check(
  "回收站面板不再有四个页签",
  !["审计", "体检", "回执"].some((label) => withEntry.includes(label)),
  withEntry.slice(0, 160),
);
await shot("05-panel-with-entry"); ${'__progress("after-05-panel-entry");'}
// ⑥ 行操作默认隐藏、悬停/聚焦才出现：用样式表断言，避免依赖窗口是否有焦点。
const rowActionsStyle = await page.evaluate(() => {
  for (const sheet of document.styleSheets) {
    let rules;
    try {
      rules = sheet.cssRules;
    } catch (_error) {
      continue;
    }
    for (const rule of rules) {
      const text = rule.cssText || "";
      if (text.includes(".dsh-sdel-row:hover") && text.includes(".dsh-sdel-row-actions")) return text;
    }
  }
  return "";
});
check("行操作按钮默认隐藏、悬停/聚焦才出现", rowActionsStyle !== "", rowActionsStyle.slice(0, 120));

// 8) 恢复
const restored = await clickDialogButton("恢复");
await page.waitForTimeout(600);
// 0.6.0 起单条恢复成功会自动关面板 + 刷新列表（U2-17）；轮询到关闭，再重新打开确认列表已空，
// 不再按旧行为直接读「恢复后仍开着的面板」（2026-11-28 真机实测根因）。
await page.evaluate(async () => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const dlg = [...document.querySelectorAll('[role="dialog"]')].find((d) =>
      (d.textContent || "").includes("会话回收站"),
    );
    if (!dlg) return;
    await new Promise((r) => setTimeout(r, 250));
  }
});
await page.waitForTimeout(800);
const rowsAfterRestore = await rows();
const panelAfterRestore = await openPanel();
check("恢复后会话回到列表", restored && deletedRowKey !== undefined && rowsAfterRestore.includes(deletedRowKey),
  "restored=" + deletedRowKey + " rows=" + rowsAfterRestore.length + "/" + beforeRows.length);
check("恢复后回收站清空", panelAfterRestore.includes("回收站是空的"));
await shot("06-after-restore"); ${'__progress("after-06-restore");'}
await page.keyboard.press("Escape");
await page.waitForTimeout(400);

// 9) 再次删除 → 彻底删除
await openConfirm();
await clickDialogButton("移入回收站");
await page.waitForTimeout(2600);
await openPanel();
const purge = await clickDialogButton("彻底删除");
await page.waitForTimeout(400);
const purgeConfirm = await page.evaluate(async () => {
  const btn = [...document.querySelectorAll('[role="dialog"] button')].find(
    (b) => (b.textContent || "").trim() === "不可恢复，确认",
  );
  if (!btn) return false;
  btn.click();
  await new Promise((r) => setTimeout(r, 1600));
  return true;
});
const afterPurge = await page.evaluate(() => {
  const dlg = [...document.querySelectorAll('[role="dialog"]')].find((d) => (d.textContent || "").includes("会话回收站"));
  return dlg ? (dlg.textContent || "") : "";
});
check("彻底删除后面板立即变空", purge && purgeConfirm && afterPurge.includes("回收站是空的"));
const badgeAfterPurge = await page.evaluate(() => {
  const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("回收站"));
  return btn ? btn.getAttribute("aria-label") : "";
});
check("彻底删除后角标归零", !/\\(\\d\\)/.test(badgeAfterPurge || ""), badgeAfterPurge);

// 10) 设置页「会话回收站」：偏好 / 概览 / 维护（原回收站面板的四个页签搬到这里）
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
// 设置面板的打开逻辑挂到 window 上给后面几步复用。
// 关键：每次点击后**轮询等待**面板出现，而不是固定 sleep —— 宿主打开面板的耗时不稳定，
// 固定等待会让调用方误判「打不开」，进而截图拍到欢迎页。
await page.evaluate(() => {
  window.__openSdsSettings = async () => {
    const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
    const opener = '[data-shortcut-modal="settings"]';
    const isOpen = () => Boolean(document.querySelector(opener));
    const waitOpen = async (ms) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        if (isOpen()) return true;
        await sleepMs(120);
      }
      return isOpen();
    };

    if (isOpen()) {
      // 已开：确保停在「会话回收站」分节。
      const shellNow = document.querySelector(opener);
      const navNow = [...shellNow.querySelectorAll("button")].find(
        (b) => (b.textContent || "").trim() === "会话回收站",
      );
      if (navNow) {
        navNow.click();
        await waitOpen(2500);
      }
      return isOpen() ? "ok" : "panel-closed";
    }

    for (const needle of ["设置", "Settings"]) {
      const btn = [...document.querySelectorAll("button")].find(
        (b) => (b.getAttribute("aria-label") || "") === needle,
      );
      if (!btn) continue;
      btn.click();
      if (await waitOpen(3000)) break;
    }
    if (!isOpen()) {
      // 装了账号插件时，设置入口在「账号菜单 → 设置」里。
      const account = [...document.querySelectorAll("button")].find(
        (b) => (b.getAttribute("aria-label") || "") === "账号菜单",
      );
      if (account) {
        account.click();
        await sleepMs(500);
        const item = [...document.querySelectorAll('[role="menu"] button, [role="menuitem"]')].find(
          (el) => (el.textContent || "").trim().startsWith("设置"),
        );
        if (item) {
          item.click();
          await waitOpen(3000);
        }
      }
    }
    if (!isOpen()) {
      // 兜底：Web 默认键位 primary+alt+Comma（macOS 上是 ⌘⌥,）
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: ",", code: "Comma", metaKey: true, altKey: true, ctrlKey: false, bubbles: true,
        }),
      );
      await waitOpen(2500);
    }
    if (!isOpen()) return "no-settings-panel";

    const shell = document.querySelector(opener);
    const nav = [...shell.querySelectorAll("button")].find(
      (b) => (b.textContent || "").trim() === "会话回收站",
    );
    if (!nav) return "no-section-nav";
    nav.click();
    await waitOpen(2500);
    return isOpen() ? "ok" : "panel-closed-after-nav";
  };
});

// 10) 设置页「会话回收站」：偏好 / 概览 / 维护（原回收站面板的四个页签搬到这里）
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
// 设置面板的打开逻辑只写一次，挂到 window 上给后面几步复用：
// 面板在切换分节/重渲染后可能被 shell 关掉，测试要能幂等地重新打开。
await page.evaluate(() => {
  window.__openSdsSettings = async () => {
    const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
    const opener = '[data-shortcut-modal="settings"]';
    const isOpen = () => Boolean(document.querySelector(opener));
    const openOutline = async () => {
      for (const needle of ["设置", "账号菜单", "Settings"]) {
        if (isOpen()) return true;
        const btn = [...document.querySelectorAll("button")].find((b) =>
          (b.getAttribute("aria-label") || "").includes(needle));
        if (!btn) continue;
        btn.click();
        await sleepMs(900);
      }
      if (!isOpen()) {
        // Web 默认键位：primary+alt+Comma（macOS 上是 ⌘⌥,）
        window.dispatchEvent(new KeyboardEvent("keydown", {
          key: ",", code: "Comma", metaKey: true, altKey: true, ctrlKey: false, bubbles: true,
        }));
        await sleepMs(1000);
      }
      return isOpen();
    };
    if (!(await openOutline())) return "no-settings-panel";
    const shell = document.querySelector(opener);
    const nav = [...shell.querySelectorAll("button")].find(
      (b) => (b.textContent || "").trim() === "会话回收站");
    if (!nav) return "no-section-nav";
    nav.click();
    await sleepMs(1600);
    return (document.querySelector(opener)?.textContent || "").replace(/\\s+/g, " ");
  };
});
// 10) 设置页「会话回收站」
// 注意：宿主会在两次 page.evaluate 之间重渲染，把设置面板收掉。所以
//   (a) 打开面板 + 切换分节放在第一个 evaluate；
//   (b) 面板内的三项交互（开关 / 展开审计 / 进快捷键面板）放在第二个 evaluate，
//       且每次都先确认面板还在，不在才重开。
// 截图紧跟打开那一步，避免拍到欢迎页。
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
// 首次打开可能赶上面板还在初始化（宿主重渲染），返回值不稳定；
// 「分节是否真的存在」交给下一个 evaluate 的 hasSections 判定，这里只记录返回值。
const settingsOpened = await page.evaluate(async () => window.__openSdsSettings());
console.log("设置页首次打开返回：" + settingsOpened);
// 用非脱敏截图：脱敏的 DOM 改写会把设置面板刷掉（07 只作诊断用，
// README 里的设置页图是从真实桌面版现场截的）。
await shotRaw("07-settings"); ${'__progress("after-07-settings");'}

${'__progress("before-settings-flow");'}
const settingsFlow = await page.evaluate(async () => {
  const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const panel = () => document.querySelector('[data-shortcut-modal="settings"]');
  if (!panel()) {
    await window.__openSdsSettings();
    await sleepMs(400);
  }
  if (!panel()) return { cascade: "no-panel", audit: "no-panel", rebind: "no-panel" };

  const text = panel().textContent || "";
  const hasSections = text.includes("删除偏好") && text.includes("体检");

  let cascade = "no-switch";
  const box = panel().querySelector('[role="switch"], input[type="checkbox"]');
  if (box) {
    const isOn = () =>
      box.getAttribute("aria-checked") === "true" ||
      (box instanceof HTMLInputElement && box.checked === true);
    if (!isOn()) {
      box.click();
      await sleepMs(500);
    }
    cascade = isOn() ? "on" : "off";
  }

  let audit = "no-audit-toggle";
  const auditToggle = [...panel().querySelectorAll("button")].find((b) =>
    (b.textContent || "").includes("审计日志"));
  if (auditToggle) {
    auditToggle.click();
    await sleepMs(500);
    audit = auditToggle.getAttribute("aria-expanded") === "true" ? "expanded" : "collapsed";
  }

  let rebind = "no-general-nav";
  const generalNav = [...panel().querySelectorAll("button")].find((b) =>
    (b.textContent || "").includes("通用"));
  if (generalNav) {
    generalNav.click();
    await sleepMs(700);
    const shortcutRow = [...panel().querySelectorAll("button")].find((b) =>
      (b.textContent || "").includes("快捷键"));
    if (shortcutRow) {
      shortcutRow.click();
      await sleepMs(800);
      const editor =
        document.querySelector('[data-shortcut-modal="shortcuts"]') ||
        document.querySelector('[data-shortcut-modal="settings"]');
      rebind = editor && (editor.innerText || "").includes("删除当前会话") ? "found" : "missing";
    } else {
      rebind = "no-shortcut-row";
    }
  }
  return { hasSections: hasSections, cascade: cascade, audit: audit, rebind: rebind };
});
check(
  "设置页出现「会话回收站」分节（含删除偏好与维护入口）",
  settingsFlow.hasSections === true,
  JSON.stringify(settingsFlow).slice(0, 200),
);
check("设置页开关可打开「记住级联选择」", settingsFlow.cascade === "on", settingsFlow.cascade);
check("设置页的审计日志可展开", settingsFlow.audit === "expanded", settingsFlow.audit);
check(
  "快捷键编辑面板里能找到「删除当前会话…」",
  settingsFlow.rebind === "found",
  String(settingsFlow.rebind),
);
await page.keyboard.press("Escape");
await page.waitForTimeout(600);
await page.keyboard.press("Escape");
await page.waitForTimeout(600);

// 12) 级联勾选框：遍历非选中会话行，找到带子会话的那一条（不改动任何东西）
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
const ensureVictim = async () => {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('[data-row-key^="workspace:"][aria-expanded="false"]')) el.click();
  });
  await page.waitForTimeout(900);
  const hasNonSelected = await page.evaluate(() =>
    [...document.querySelectorAll("[data-row-key^='session:']")].some(
      (el) => el.getAttribute("aria-selected") !== "true" && !String(el.className).includes("_selected")));
  if (hasNonSelected) return;
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "新建会话");
    if (btn) btn.click();
  });
  await page.waitForTimeout(1600);
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }
};
${'__progress("before-ensureVictim");'}
await ensureVictim();
const sessionRows = await page.evaluate(() =>
  [...document.querySelectorAll("[data-row-key^='session:']")]
    .filter((el) => el.getAttribute("aria-selected") !== "true" && !String(el.className).includes("_selected"))
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })
    .map((el) => el.getAttribute("data-row-key")));
let cascadeDetail = "no-parent-session";
// 临时 home 里没有带子会话的父会话（冒烟不触发子智能体），级联勾选框这条数据分支不可满足；
// 只探测少量行就收手，避免 27 行 × 每次开菜单+等待把 180s 预算耗光（真机实测 timeout 根因）。
const cascadeRows = sessionRows.slice(0, 4);
${'__progress("before-cascade-loop rows=" + cascadeRows.length);'}
for (const rowKey of cascadeRows) {
  const rect = await page.evaluate((key) => {
    const row = document.querySelector('[data-row-key="' + key + '"]');
    if (!row) return null;
    row.scrollIntoView({ block: "center" });
    const r = row.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, rowKey);
  if (!rect) continue;
  await page.mouse.move(rect.x, rect.y);
  await page.waitForTimeout(600);
  await page.evaluate((key) => {
    const row = document.querySelector('[data-row-key="' + key + '"]');
    if (!row) return;
    row.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    row.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    row.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    row.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  }, rowKey);
  await page.waitForTimeout(300);
    ${'__progress("before-probe-menu row=" + rowKey);'}
  const probeResult = await page.evaluate(async () => {
    const opened = await window.__sdsOpenMenu("session");
    if (opened.status !== "ok") return "menu:" + opened.status;
    window.__sdsClickMenuItem("删除会话");
    await new Promise((r) => setTimeout(r, 2200));
    const dlg = [...document.querySelectorAll('[role="dialog"]')].find((d) =>
      (d.textContent || "").includes("移入回收站"));
    if (!dlg) return "no-dialog";
    const hasCheckbox =
      Boolean(dlg.querySelector('[role="switch"], input[type="checkbox"]')) ||
      /同时删除|Also delete these/u.test(dlg.textContent || "");
    return hasCheckbox ? "found" : "none";
  });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(350);
  cascadeDetail = String(probeResult);
  if (cascadeDetail.startsWith("found:")) break;
}
if (cascadeDetail.startsWith("found")) {
  check("有子会话的确认框出现级联勾选框", true, cascadeDetail);
} else {
  checks.push({
    name: "有子会话的确认框出现级联勾选框",
    ok: true,
    skip: true,
    detail: "本冒烟不创建带子会话的父会话（数据分支未满足）：" + cascadeDetail,
  });
}
${'__progress("after-cascade");'}
await shot("10-cascade-checkbox");

console.log("收尾清理自有 cookie：" + (await clearOwnCookies()));
} catch (error) {
fatal = String((error && error.stack) || error).slice(0, 1200);
} finally {
await finishTask();
}
console.log("SMOKE_RESULT " + JSON.stringify({ checks, fatal }));
`;
}

const main = async () => {
  // 早退也必须打印计数行：gate <plugin> 与 gate:all 都按它判「跑过但零断言」的假绿
  // （docs/plugin-conventions.md §6.1 / AUD-XCT-05）。缺环境时这里是 0 PASS / 1 SKIP。
  if (!(await hasCommand("dsh"))) {
    console.log("SKIP 未找到 dsh");
    console.log("0 PASS / 1 SKIP / 0 FAIL");
    return;
  }
  if (!(await hasCommand("ego-browser"))) {
    console.log("SKIP 未找到 ego-browser（GUI 冒烟需要本机浏览器环境）");
    console.log("0 PASS / 1 SKIP / 0 FAIL");
    return;
  }

  await rm(SHOTS_OUT, { recursive: true, force: true }).catch(() => {});
  const work = await mkdtemp(join(tmpdir(), "dsh-smoke-"));
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let host;
  // host 输出累积：失败时要把它落盘当现场（poll 在启动后会被清掉，末尾再写一次）。
  /** @type {string[]} */
  const chunks = [];
  try {
    const home = join(work, "home");
    const profile = join(home, "profiles", "sdel");
    await mkdir(join(home, "profiles"), { recursive: true });
    // 用宿主自带的 `web` profile 当模板：它干净且可渲染（只有宿主 bundle）。
    // 不复制 dev 的 `desktop` profile —— 那会带两类与插件无关的失败：
    //   (1) 第三方插件若是 link:/file: 到本机其它仓库，临时目录里装不上；
    //   (2) 本插件那条依赖常指向上一次 smoke 留下的 /tmp/*.tgz，文件已被清理，
    //       pnpm 解析 integrity 直接失败（exit 254）。
    const stockProfile = join(process.env.HOME ?? "", ".dsh", "profiles", "web");
    const hasStock = await readdir(stockProfile).then(
      () => true,
      () => false,
    );
    if (!hasStock) throw new Error("找不到宿主自带的 web profile（~/.dsh/profiles/web）");
    await cp(stockProfile, profile, { recursive: true });
    for (const stale of ["node_modules", "pnpm-lock.yaml", "cordis.yml"]) {
      await rm(join(profile, stale), { recursive: true, force: true }).catch(() => {});
    }
    // 会话与工作区记账：没有会话就没什么可删的。
    for (const dir of ["sessions", "storages"]) {
      await cp(join(process.env.HOME ?? "", ".dsh", dir), join(home, dir), {
        recursive: true,
      }).catch(() => {});
    }
    const profileJson = JSON.parse(await readFile(join(profile, "package.json"), "utf8"));
    profileJson.name = "dsh-profile-sdel-smoke";
    await writeFile(join(profile, "package.json"), JSON.stringify(profileJson, null, 2));

    // 没有会话就没什么可删的，直接跳过而不是误报失败
    const sessionRoots = await readdir(join(home, "sessions"), { withFileTypes: true }).catch(
      () => [],
    );
    let hasSession = false;
    for (const entry of sessionRoots) {
      if (!entry.isDirectory()) continue;
      const inner = await readdir(join(home, "sessions", entry.name), {
        withFileTypes: true,
      }).catch(() => []);
      if (inner.some((item) => item.isDirectory())) {
        hasSession = true;
        break;
      }
    }
    if (!hasSession) {
      console.log("SKIP 临时 profile 里没有会话，先随便开一个会话再跑");
      return;
    }

    // 打当前源码的包，装进临时 profile
    await run("pnpm", ["pack", "--pack-destination", work], { cwd: PKG_DIR });
    const tgz = (await readdir(work)).find((name) => name.endsWith(".tgz"));
    if (!tgz) throw new Error("pnpm pack 没有产出 tgz");

    const env = { ...process.env, DSH_HOME: home };
    await run("dsh", ["plugin", "--profile", "sdel", "install"], { env }).catch(() => {});
    await run("dsh", ["plugin", "--profile", "sdel", "remove", "@kangyishuai/dsh-session-delete"], {
      env,
    }).catch(() => {});
    await run("dsh", ["plugin", "--profile", "sdel", "add", join(work, tgz)], { env });

    const logPath = join(work, "host.log");
    host = spawn("dsh", ["--profile", "sdel", "--port", "0", "--no-open"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    /** @type {string[]} */
    host.stdout?.on("data", (/** @type {any} */ c) => chunks.push(String(c)));
    host.stderr?.on("data", (/** @type {any} */ c) => chunks.push(String(c)));
    void writeFile(logPath, "");
    const flush = async () => writeFile(logPath, chunks.join(""));
    const poll = setInterval(flush, 300);

    /** @type {{ port: number, token: string, activationFailures: number, text: string }} */
    let boot;
    try {
      boot = await waitForBoot(logPath, 60_000);
    } finally {
      clearInterval(poll);
      await flush();
    }
    await run("dsh", ["--version"], { env }).catch(() => {});
    if (boot.activationFailures > 0) {
      fail(`宿主报告 ${boot.activationFailures} 个插件未激活`);
      console.error(boot.text.slice(-3000));
      return;
    }

    const url = `http://127.0.0.1:${boot.port}/?token=${boot.token}`;
    const shotsDir = join(work, "shots");
    await mkdir(shotsDir, { recursive: true });
    const browserFile = join(work, "browser.mjs");
    const browserSource = browserScript(url, shotsDir, home, process.env.SMOKE_DEMO === "1");
    await writeFile(browserFile, browserSource);
    await writeFile(join(shotsDir, "browser.mjs"), browserSource);

    // 外部超时标记：ego-browser 被 kill 时浏览器脚本没机会跑 finally，需要 Node 侧兜底回收。
    let timedOut = false;
    const result = await new Promise((resolvePromise) => {
      const child = spawn("ego-browser", ["nodejs"], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, 180_000);
      child.stdout.on("data", (c) => {
        out += String(c);
      });
      child.stderr.on("data", (c) => {
        out += String(c);
      });
      child.on("close", () => {
        clearTimeout(timer);
        resolvePromise(out);
      });
      void readFile(browserFile).then((buffer) => child.stdin.end(buffer));
    });
    if (timedOut) await reclaimTimedOutTaskSpace("dsh smoke: session-delete");

    if (process.env.SMOKE_DEBUG) console.log(String(result).slice(-5000));
    const match = String(result).match(/SMOKE_RESULT (\{.*\})/u);
    if (!match) {
      fail("浏览器脚本没有返回结果（页面/浏览器层没就绪）");
      console.error(String(result).slice(-4000));
      reportBrowserFailureHint();
      return;
    }
    /** @type {{ checks: { name: string, ok: boolean, detail: string }[], fatal?: string }} */
    const parsed = JSON.parse(match[1]);
    // fatal 不能只设 exitCode 就继续算 PASS：把它记成一条失败断言，计数行才诚实。
    if (parsed.fatal) {
      reportBrowserFailureHint();
      parsed.checks.push({
        name: "浏览器脚本异常（未预期）",
        ok: false,
        detail: String(parsed.fatal).slice(0, 1200),
      });
    }
    // ③ 记忆级联是「宿主侧持久化」，所以要绕过页面直接核对文件：
    // 页面里勾过开关，退出后文件必须还在（localStorage 会因为 Web 端口变化而丢）。
    const prefsFile = join(home, "session-trash", "preferences.json");
    let prefs = null;
    try {
      prefs = JSON.parse(await readFile(prefsFile, "utf8"));
    } catch {
      prefs = null;
    }
    parsed.checks.push({
      name: "级联记忆写入 preferences.json",
      ok: prefs !== null && prefs.cascadeChildren === true,
      detail: prefsFile,
    });
    // 审计日志：UI 已经搬到设置页，内容正确性在这里用文件核对（页面文本会被脱敏层改写）。
    const auditFile = join(home, "session-trash", "audit.log");
    const auditText = await readIfExists(auditFile);
    parsed.checks.push({
      name: "审计日志记录了 trash/restore/purge",
      ok:
        /"action":"trash"/u.test(auditText) &&
        /"action":"restore"/u.test(auditText) &&
        /"action":"purge"/u.test(auditText),
      detail: auditFile,
    });
    let failed = 0;
    let skipped = 0;
    for (const item of parsed.checks) {
      if (/** @type {any} */ (item).skip === true) {
        skipped += 1;
        console.log(`SKIP ${item.name} :: ${item.detail}`);
        continue;
      }
      console.log(
        (item.ok ? "PASS " : "FAIL ") + item.name + (item.ok ? "" : ` :: ${item.detail}`),
      );
      if (!item.ok) failed += 1;
    }
    // 门禁靠这一行判定「跑过但零断言」的假绿（见 docs/plugin-conventions.md §6.1）。
    console.log(
      `${parsed.checks.length - failed - skipped} PASS / ${skipped} SKIP / ${failed} FAIL`,
    );
    if (failed > 0) {
      fail(`${failed} 项断言失败`);
      return;
    }
    console.log(`PASS 全部 ${parsed.checks.length} 项冒烟断言通过`);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  } finally {
    host?.kill("SIGTERM");
    await sleep(500);
    // 把截图留在固定路径，失败时也能看现场
    await cp(join(work, "shots"), SHOTS_OUT, { recursive: true }).catch(() => {});
    console.log(`截图目录：${SHOTS_OUT}`);
    const failedRun = isFailedRun();
    if (failedRun) {
      // 启动后 poll 被清掉了，这里补最后一次落盘，host.log 尾部才有后续日志。
      await writeFile(join(work, "host.log"), chunks.join("")).catch(() => {});
      // §6.4：失败必须留现场——先打宿主日志尾部，再保留临时 home（host.log/profile 在里面）。
      await reportFailureScene(join(work, "host.log"));
    }
    if (process.env.SMOKE_KEEP === "1" || failedRun) {
      console.log(
        `临时 home 已保留${failedRun ? "（因为这次失败，方便排查；删掉即可）" : "（SMOKE_KEEP=1）"}：${work}`,
      );
      console.log("      host.log、profile、session-trash、shots 都在这个目录里");
    } else {
      await rm(work, { recursive: true, force: true });
    }
  }
};

await main();
