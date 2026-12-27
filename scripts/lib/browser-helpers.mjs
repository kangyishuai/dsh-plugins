// @ts-check
// 浏览器侧（ego-browser nodejs 里执行）的共享源码片段。
//
// 这些字符串会被插值进各冒烟脚本的 browserScript 模板里执行；之所以不做成普通模块，是因为
// ego 的脚本是**一整段源码**（没有 import），共享只能靠拼源码。
//
// 2026-11-20：首启「预览版说明」会比第一次点击晚一拍出现，一次性点击会漏关；弹窗盖住输入框/
// 设置入口后，整段断言空转（索引冒烟、advisor 冒烟、session-* 都踩过）。这段轮询逻辑原先在
// 6 个脚本里各抄一份，收成一处，避免第 7 份出现时再次漂移。

/**
 * 在 ego-browser 脚本里定义：
 * - `noticeDialogOn(target)`：返回当前「预览版说明」弹窗的文本（没有则空串）；
 * - `dismissNoticesOn(target, { settleMs })`：轮询点击关闭按钮直到弹窗真正消失，返回是否已关闭；
 *   `settleMs` 在首个弹窗尚未出现时继续观察一段宽限时间，用来覆盖「比第一次点击晚一拍」；
 * - `dismissNotice()`：等价于 `dismissNoticesOn(page)`，供既有调用点少改。
 *
 * 用 `String.raw` 保留正则里的反斜杠（插值进模板字面量时不会被转义吞掉）。
 */
export const NOTICE_DISMISS_SOURCE = `
const noticeDialogOn = (target) => target.evaluate(() => {
  const dialogs = [...document.querySelectorAll('[role="dialog"],[aria-modal="true"]')];
  const dialog = dialogs.find((d) => /预览版说明|Preview notes|Preview Notice|开始使用|Get started/i.test(d.textContent || ""));
  return dialog ? (dialog.textContent || "").slice(0, 120) : "";
});
const dismissNoticesOn = async (target, options = {}) => {
  const settleMs = Number(options.settleMs || 0);
  const startedAt = Date.now();
  let sawNotice = false;
  for (
    let attempt = 0;
    attempt < 10 || (!sawNotice && Date.now() - startedAt < settleMs);
    attempt += 1
  ) {
    if ((await noticeDialogOn(target).catch(() => "")) === "") {
      if (!sawNotice && Date.now() - startedAt < settleMs) {
        await target.waitForTimeout(250);
        continue;
      }
      return true;
    }
    sawNotice = true;
    await target.evaluate(() => {
      const dialogs = [...document.querySelectorAll('[role="dialog"],[aria-modal="true"]')];
      const dialog = dialogs.find((d) => /预览版说明|Preview notes|Preview Notice|开始使用|Get started/i.test(d.textContent || ""));
      if (!dialog) return false;
      const buttons = [...dialog.querySelectorAll("button,[role=button]")];
      const label = (b) => ((b.getAttribute("aria-label") || "") + " " + (b.textContent || "")).trim();
      const button = buttons.find((b) => /^(继续|开始使用|跳过|关闭|Continue|Get started|Skip|Close)$/.test(label(b)))
        || buttons.find((b) => (b.textContent || "").trim() === "");
      if (!button) return false;
      button.click();
      return true;
    }).catch(() => false);
    await target.waitForTimeout(400);
  }
  return (await noticeDialogOn(target).catch(() => "")) === "";
};
const dismissNotice = () => dismissNoticesOn(page);
`;

/**
 * 带 token 的导航（注入到浏览器脚本里执行，依赖脚本作用域里的 `page`）。
 *
 * 为什么需要：`/?token=…` 会 303 到 `/` 并下发 `dsh-auth-*` cookie。某些 Chromium/ego 版本把
 * 这次 303 直接判成 `net::ERR_HTTP_RESPONSE_CODE_FAILURE`，而且**cookie 不一定已经生效**——
 * 只做 `goto(base)` 会落到 `dsh web authentication required` 页面（整份冒烟因此全红）。
 * 这里先用 Node 侧 `fetch(..., {redirect:"manual"})` 拿到 `set-cookie`，用 CDP 直接种进页面，再导航。
 *
 * 历史：以前用的是 `PURGE_LOOPBACK_COOKIES_SOURCE`（先 `Storage.getCookies` 列出来再逐个删）。
 * ego 新版本**禁止 CDP 读取 cookie**（直接报 `Reading cookies is not allowed`），那条路径已删。
 */
export const AUTH_BOOTSTRAP_SOURCE = `
const gotoWithAuthCookie = async (url, options = {}) => {
  const timeout = Number(options.timeout ?? 120000);
  const cut = url.indexOf("?");
  const base = cut > 0 ? url.slice(0, cut) : url;
  // 1) 先按 origin 清掉这个临时宿主遗留的 dsh-auth-* cookie。
  //    ego 新版本禁止用 CDP **读取** cookie（Network.getCookies / Storage.getCookies 会被拒），
  //    但允许按 origin 清除（只影响该 origin，不碰用户其它站点）。不清会怎样：
  //    历史上每跑一次冒烟就多一枚 dsh-auth-*，请求头超限后 Chromium 报
  //    net::ERR_HTTP_RESPONSE_CODE_FAILURE（真实原因是 HTTP 431），整份冒烟全红。
  try {
    await page.cdp("Storage.clearDataForOrigin", {
      origin: new URL(base).origin,
      storageTypes: "cookies",
    });
  } catch (error) {
    // 清不掉也继续：下面的 goto 会给出真实错误。
  }
  // 2) 正常路径：token URL 303 到根路径，cookie 由响应种下。
  try {
    await page.goto(url, { ...options, timeout });
    return { via: "token" };
  } catch (error) {
    // 303 被 Chromium 判成失败：手工取 set-cookie 再种进去。
  }
  // 3) 兜底：Node 侧手动跟随一次（不自动跳转），拿到 set-cookie 后用 CDP 种 cookie，再走根路径。
  try {
    const response = await fetch(url, { redirect: "manual" });
    const raw = String(response.headers.get("set-cookie") || "");
    const match = /^([^=]+)=([^;]+)/u.exec(raw.trim());
    if (match !== null) {
      await page.cdp("Network.enable");
      await page.cdp("Network.setCookie", {
        name: match[1],
        value: match[2],
        domain: "127.0.0.1",
        path: "/",
      });
    }
  } catch (error) {
    // 拿不到 cookie 也继续：下面的 goto 会给出真实错误
  }
  await page.goto(base, { ...options, timeout });
  return { via: "cookie" };
};
`;
