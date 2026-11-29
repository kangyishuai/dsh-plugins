// @ts-check
// USIM-U1-10（P2）：设置分节的保存状态必须可见。
//
// casefile 的设置分节是**只读诊断**（项目数 / 数据根 / REA 连接），没有任何可保存项。
// 本文件用迷你 hooks 运行时驱动真实 `apply()` 注册的 CasefileSettings，断言
// `data-casefile-settings-status="readonly"` 明确告诉用户「没有可保存的设置」，
// 而不是让用户找不到保存按钮、怀疑改动没生效（也不伪造「已保存」）。
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createHooks, loadClientModule } from "../../../scripts/lib/client-test-runtime.mjs";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "client.js");
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 迷你 hooks 运行时（useState/useEffect/useCallback/useRef/useMemo）。 */
/** 极简浏览器全局。 */
/** 载入真实 client 源码 → 跑 apply() → 拿到 settings.section 组件。 @param {any} hooks */
function bootSettings(hooks) {
  const { module, browser } = loadClientModule(CLIENT, hooks);
  try {
    /** @type {{descriptor: any, Component: any}[]} */
    const slots = [];
    const ctx = {
      /** @param {Function} fn */
      effect(fn) {
        const out = fn();
        return typeof out === "function" ? out : () => {};
      },
      get() {
        return undefined;
      },
      logger: { warn() {}, error() {} },
      locale: { register: () => () => {}, bind: () => (/** @type {string} */ key) => key },
      connection: {
        rpc: {
          /** @param {string} _channel @param {string} method */
          call: (_channel, method) => {
            const name = String(method).split("/")[1];
            if (name === "listProjects") {
              return Promise.resolve({ ok: true, value: [{ id: "c1", title: "Case 1" }] });
            }
            if (name === "diagnose") {
              return Promise.resolve({
                ok: true,
                value: {
                  dataRoot: "/tmp/casefile",
                  grade: { ok: true, level: "connected" },
                  rea: { availableTools: 3 },
                },
              });
            }
            return Promise.resolve({ ok: true, value: undefined });
          },
        },
      },
      slots: {
        /** @param {string} _name @param {Function} callback */
        inject(_name, callback) {
          callback();
          return () => {};
        },
        /** @param {any} descriptor @param {any} Component */
        register(descriptor, Component) {
          slots.push({ descriptor, Component });
          return () => {};
        },
      },
      /** @param {string[]} _names @param {Function} callback */
      inject(_names, callback) {
        callback({ get: () => undefined });
        return () => {};
      },
    };
    module.apply(ctx);
    const section = slots.find((entry) => entry.descriptor.name === "settings.section");
    assert.ok(section !== undefined, "没有注册 settings.section");
    assert.equal(section.descriptor.id, "casefile");
    return { Component: section.Component, inject: section.descriptor.inject(), browser };
  } catch (error) {
    browser.restore();
    throw error;
  }
}

/** @param {any} element @param {(element: any) => boolean} predicate @returns {any} */
function findElement(element, predicate) {
  if (element === null || element === undefined) return undefined;
  if (Array.isArray(element)) {
    for (const child of element) {
      const found = findElement(child, predicate);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (typeof element !== "object") return undefined;
  if (predicate(element)) return element;
  const children = element.props?.children;
  return findElement(Array.isArray(children) ? children : [children], predicate);
}

/** @param {any} element @returns {string} */
function textOf(element) {
  if (element === null || element === undefined) return "";
  if (typeof element === "string") return element;
  if (typeof element === "number") return String(element);
  if (Array.isArray(element)) return element.map(textOf).join("");
  if (typeof element !== "object") return "";
  const children = element.props?.children;
  return textOf(Array.isArray(children) ? children : [children]);
}

/** @param {any} hooks @param {number} [times] */
async function pump(hooks, times = 3) {
  for (let i = 0; i < times; i += 1) {
    await sleep(4);
    hooks.flush();
  }
}

test("casefile 设置：只读分节明确显示「无可保存设置」，不伪造已保存", async () => {
  const hooks = createHooks();
  const booted = bootSettings(hooks);
  try {
    const fiber = hooks.mount(booted.Component, Object.assign({}, booted.inject));
    await pump(hooks);
    const status = findElement(
      fiber.element,
      (element) => element?.props?.["data-casefile-settings-status"] !== undefined,
    );
    assert.ok(status, "缺少 data-casefile-settings-status 锚点");
    assert.equal(status.props["data-state"], "readonly");
    assert.equal(status.props.role, "status");
    assert.match(textOf(status), /settings\.readOnlyStatus/u);
    // 只读分节里不能有保存按钮（没有可保存的设置）。
    const save = findElement(
      fiber.element,
      (element) => element?.props?.["data-casefile-settings-save"] !== undefined,
    );
    assert.equal(save, undefined);
  } finally {
    booted.browser.restore();
  }
});
