// @ts-check
// DSH 桌面版（Electron）CDP 连接的唯一实现：8 个桌面冒烟脚本原先各抄一份 connect(port)
//（约 50 行/份），外加 ensureReady / pressKey / pressEnter / pressEscape 的副本。
//
// 不变量：
// - 页面目标取 /json/list 里第一个 type === page 的目标；连不上就是基础设施失败，不吞。
// - JSON-RPC 按 id 一一对应；未知 id 的消息直接忽略（CDP 会推事件帧）。
// - evaluate 默认 awaitPromise: true；exceptionDetails 必须抛错并带页面异常描述。
// - screenshot 写 PNG 到调用方给的路径；close 只关 WebSocket，不改桌面端状态。
import { writeFile } from "node:fs/promises";

/**
 * 连接桌面版的 CDP 页面目标。
 * @param {number} port
 * @param {{ awaitPromise?: boolean, userGesture?: boolean }} [defaults]
 *   evaluate 的默认选项（个别脚本需要 userGesture / 同步求值）。
 * @returns {Promise<{
 *   ws: WebSocket,
 *   send: (method: string, params?: Record<string, any>) => Promise<any>,
 *   evaluate: (expression: string, options?: boolean | { awaitPromise?: boolean, userGesture?: boolean }) => Promise<any>,
 *   screenshot: (file: string) => Promise<void>,
 *   close: () => void,
 * }>}
 */
export async function connectDesktopCdp(port, defaults = {}) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((/** @type {any} */ item) => item.type === "page");
  if (!page) throw new Error(`no page target on 127.0.0.1:${port}`);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let seq = 0;
  /** @type {Map<number, { resolve: (value: any) => void, reject: (error: Error) => void }>} */
  const pending = new Map();
  ws.onmessage = (/** @type {any} */ event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id === undefined) return;
    const record = pending.get(msg.id);
    if (record === undefined) return;
    pending.delete(msg.id);
    if (msg.error) record.reject(new Error(JSON.stringify(msg.error)));
    else record.resolve(msg.result);
  };
  /** @param {string} method @param {Record<string, any>} [params] */
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  /**
   * 页面里求值。
   * @param {string} expression
   * @param {boolean | { awaitPromise?: boolean, userGesture?: boolean }} [options]
   */
  const evaluate = async (expression, options = {}) => {
    const override = typeof options === "boolean" ? { awaitPromise: options } : options;
    const {
      awaitPromise = defaults.awaitPromise ?? true,
      userGesture = defaults.userGesture ?? false,
    } = override;
    const result = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise,
      userGesture,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text ||
          "evaluate failed",
      );
    }
    return result.result?.value;
  };
  /** @param {string} file */
  const screenshot = async (file) => {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(file, Buffer.from(data, "base64"));
  };
  return { ws, send, evaluate, screenshot, close: () => ws.close() };
}

/**
 * 等页面可交互：document.readyState complete 且根节点有内容，最多等 ~15s。
 * @param {{ evaluate: (expression: string, options?: any) => Promise<any> }} cdp
 * @param {{ timeoutMs?: number, settleMs?: number, pollMs?: number }} [options]
 */
export async function ensureReady(cdp, options = {}) {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const settleMs = options.settleMs ?? 600;
  const pollMs = options.pollMs ?? 400;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await cdp
      .evaluate(
        `(() => document.readyState === "complete" && document.body && document.body.innerText.trim().length > 20)()`,
      )
      .catch(() => false);
    if (ready === true) {
      await new Promise((resolve) => setTimeout(resolve, settleMs));
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/**
 * 派发一次真实按键（keyDown + keyUp）。macOS Electron 用 nativeVirtualKeyCode 更稳。
 * @param {any} cdp
 * @param {string} key
 * @param {string} code
 * @param {number} windowsVirtualKeyCode
 * @param {number} nativeVirtualKeyCode
 */
export async function pressKey(cdp, key, code, windowsVirtualKeyCode, nativeVirtualKeyCode) {
  for (const type of ["keyDown", "keyUp"]) {
    await cdp.send("Input.dispatchKeyEvent", {
      type,
      key,
      code,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode,
    });
  }
}

/** @param {any} cdp */
export const pressEnter = (cdp) => pressKey(cdp, "Enter", "Enter", 13, 36);

/** @param {any} cdp */
export const pressEscape = (cdp) => pressKey(cdp, "Escape", "Escape", 27, 53);

/**
 * 等一轮模型回合结束：`isRunning` 为假后再等一拍复核，避免「还没开始渲染」被当成结束。
 * @param {any} cdp
 * @param {{ timeoutMs?: number, isRunning: (cdp: any) => Promise<boolean> }} options
 * @returns {Promise<boolean>}
 */
export async function waitForTurnEnd(cdp, options) {
  const timeoutMs = options.timeoutMs ?? 0;
  const isRunning = options.isRunning;
  const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isRunning(cdp))) {
      await sleep(1200);
      if (!(await isRunning(cdp))) return true;
    }
    await sleep(1000);
  }
  return false;
}
