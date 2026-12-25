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
const __egoBindPage = (targetId) => new Proxy(page, {
  get(target, prop) {
    if (prop === "then") return undefined;
    const value = target[prop];
    if (typeof value === "function") return async (...args) => {
      if (targetId) await browser.switchTab(targetId);
      return await value.apply(target, args);
    };
    if (value && typeof value === "object") return new Proxy(value, {
      get(obj, prop2) {
        const inner = obj[prop2];
        if (typeof inner !== "function") return inner;
        return async (...args) => {
          if (targetId) await browser.switchTab(targetId);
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
      await browser.switchTab(tab.targetId).catch(() => {});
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
