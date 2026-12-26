#!/usr/bin/env node
import { spawn } from "node:child_process";
// Translate the macOS Ego 0.6 heredoc API used by web smokes onto the
// Linux ego-browser port (wjb127/ego-lite-linux): expose taskSpace(name),
// per-tab page proxies, page.fetch/bringToFront/close, and dynamic node:fs.
import { readFileSync } from "node:fs";

const real = process.env.EGO_BROWSER_LINUX_REAL || `${process.env.HOME}/.local/bin/ego-browser`;
let code = readFileSync(0, "utf8");
code = code.replace(
  /^import\s+\{\s*appendFileSync as __appendProgressFile\s*\}\s+from\s+["']node:fs["'];?\s*$/mu,
  'const { appendFileSync: __appendProgressFile } = await import("node:fs");',
);
// Linux ego-browser evaluates the heredoc inside AsyncFunction and awaits its
// return value; an unawaited `(async () => { ... })();` would let the CLI exit
// before the smoke finishes. Return the IIFE promise so the CLI waits for it.
const trimmed = code.trim();
if (/^\(async \(\) => \{/u.test(trimmed) && /\}\)\(\);$/u.test(trimmed)) {
  code = `return await ${trimmed}`;
}
const prelude = `
// macOS Ego 0.6 compatibility for the Linux ego-browser port.
if (typeof page === "object" && page) {
  if (typeof page.fetch !== "function") {
    page.fetch = async (url, options = {}) => page.evaluate(async ({ url, options }) => {
      const response = await fetch(url, options);
      return { ok: response.ok, status: response.status, body: await response.text() };
    }, { url, options });
  }
  if (typeof page.bringToFront !== "function") page.bringToFront = async () => {};
  if (typeof page.close !== "function") page.close = async () => {
    try { await browser.closeTab(); } catch {}
  };
}
// The Linux port's keyboard.press installs a probe and may synthesize a second
// keydown when the trusted probe is missed, which moves the composer history
// two steps at once. Dispatch these discrete keys directly instead.
const __egoDirectKeys = {
  ArrowUp: { vk: 38, key: "ArrowUp", code: "ArrowUp", text: "" },
  ArrowDown: { vk: 40, key: "ArrowDown", code: "ArrowDown", text: "" },
  Enter: { vk: 13, key: "Enter", code: "Enter", text: "\\r" },
  Escape: { vk: 27, key: "Escape", code: "Escape", text: "" },
  Tab: { vk: 9, key: "Tab", code: "Tab", text: "\\t" },
};
if (page && page.keyboard && typeof page.keyboard.press === "function") {
  const __egoOriginalPress = page.keyboard.press.bind(page.keyboard);
  page.keyboard.press = async (keyCombo) => {
    const meta = __egoDirectKeys[keyCombo];
    if (meta) {
      await cdp("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: meta.key,
        code: meta.code,
        windowsVirtualKeyCode: meta.vk,
        nativeVirtualKeyCode: meta.vk,
        ...(meta.text ? { text: meta.text, unmodifiedText: meta.text } : {}),
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      await cdp("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: meta.key,
        code: meta.code,
        windowsVirtualKeyCode: meta.vk,
        nativeVirtualKeyCode: meta.vk,
      });
      return;
    }
    return __egoOriginalPress(keyCombo);
  };
}
let __egoActiveTarget = null;
const __egoUseTarget = async (targetId) => {
  if (targetId && targetId !== __egoActiveTarget) {
    await browser.switchTab(targetId);
    __egoActiveTarget = targetId;
  }
};
const __egoBindPage = (targetId) => new Proxy(page, {
  get(target, prop) {
    if (prop === "then") return undefined;
    const value = target[prop];
    if (typeof value === "function") return async (...args) => {
      await __egoUseTarget(targetId);
      return await value.apply(target, args);
    };
    if (value && typeof value === "object") return new Proxy(value, {
      get(obj, prop2) {
        const inner = obj[prop2];
        if (typeof inner !== "function") return inner;
        return async (...args) => {
          await __egoUseTarget(targetId);
          return await inner.apply(obj, args);
        };
      },
    });
    return value;
  },
});
const taskSpace = async (name) => {
  const space = await taskSpaces.useOrCreate(name);
  return {
    pages: async () => (await browser.listTabs({ includeChrome: false }).catch(() => []))
      .map((tab) => __egoBindPage(tab.targetId)),
    newPage: async () => {
      const tab = await browser.openOrReuseTab("about:blank", { wait: false });
      await __egoUseTarget(tab.targetId);
      __egoActiveTarget = tab.targetId;
      return __egoBindPage(tab.targetId);
    },
    finish: async (options = {}) => {
      const keep = Array.isArray(options.keep) ? options.keep.length > 0 : Boolean(options.keep);
      await taskSpaces.complete(space, { keep }).catch(() => {});
    },
  };
};
`;
const child = spawn(real, process.argv.slice(2), {
  stdio: ["pipe", "inherit", "inherit"],
  env: process.env,
});
child.on("error", (error) => {
  console.error(`ego-browser-linux-compat: ${error.message}`);
  process.exit(1);
});
child.on("close", (status) => process.exit(status ?? 1));
child.stdin.end(`${prelude}\n${code}`);
