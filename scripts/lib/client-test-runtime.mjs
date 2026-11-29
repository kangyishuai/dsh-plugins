import { readFileSync } from "node:fs";

// client 半的**迷你 React 运行时**（仅测试用，不进任何发布包）。
//
// 为什么集中一份：client 半是 classic script、不能 import，所以只能「真执行源码 + 假 React」来驱动
// 真实组件。这段运行时原来在 6 个测试文件里各抄一份（3020–3849 字符不等，已经漂了），
// 修一个 hook 语义要改六处 —— 而且它们各自的漂移只会在某个包的测试里显形。
//
// 支持：useState / useRef / useEffect / useLayoutEffect / useCallback / useMemo / createElement / Fragment。
// 不支持的（context、reducer、并发特性）会在用到时直接报错，而不是静默给出错误结果。

/**
 * 建一套 hooks 运行时。
 * @returns {any} 含 `React` / `mount` / `update` / `unmount` / `flush`。
 */
export function createHooks() {
  /** @type {any} */
  let current = null;
  let index = 0;
  /** @type {(() => void)[]} */
  let queued = [];
  /** @type {Set<any>} */
  const dirty = new Set();

  /** @param {any} a @param {any} b */
  const sameDeps = (a, b) =>
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((value, at) => Object.is(value, b[at]));

  /** @param {any} fiber */
  function render(fiber) {
    current = fiber;
    index = 0;
    queued = [];
    fiber.element = fiber.Component(fiber.props);
    const effects = queued;
    queued = [];
    for (const run of effects) run();
  }

  function flush() {
    let guard = 0;
    while (dirty.size > 0 && guard < 100) {
      guard += 1;
      const list = [...dirty];
      dirty.clear();
      for (const fiber of list) if (fiber.mounted) render(fiber);
    }
  }

  /** @param {Function} fn @param {any[] | undefined} deps */
  function scheduleEffect(fn, deps) {
    const fiber = current;
    const slot = index++;
    const previous = fiber.hooks[slot];
    if (previous !== undefined && previous.kind === "effect" && sameDeps(previous.deps, deps))
      return;
    queued.push(() => {
      if (
        previous !== undefined &&
        previous.kind === "effect" &&
        typeof previous.cleanup === "function"
      ) {
        previous.cleanup();
      }
      const cleanup = fn();
      fiber.hooks[slot] = {
        kind: "effect",
        deps: deps === undefined ? undefined : [...deps],
        cleanup: typeof cleanup === "function" ? cleanup : undefined,
      };
    });
  }

  const React = {
    /** @param {any} type @param {any} props @param {...any} children */
    createElement(type, props, ...children) {
      return { type, props: { ...(props || {}), children } };
    },
    Fragment: "Fragment",
    /** @param {any} initial */
    useState(initial) {
      const fiber = current;
      const slot = index++;
      if (!(slot in fiber.hooks)) {
        /** @type {any} */
        const hook = { kind: "state", value: typeof initial === "function" ? initial() : initial };
        // set 必须跨渲染稳定（React 保证）：否则 useCallback([..., setState]) 每次重渲染都变，
        // effect 依赖跟着变，会把「只挂载一次」的加载又跑一遍（测试自己制造假 bug）。
        hook.set = (/** @type {any} */ next) => {
          const value = typeof next === "function" ? next(hook.value) : next;
          if (Object.is(value, hook.value)) return;
          hook.value = value;
          dirty.add(fiber);
        };
        fiber.hooks[slot] = hook;
      }
      const hook = fiber.hooks[slot];
      return [hook.value, hook.set];
    },
    /** @param {any} value */
    useRef(value) {
      const fiber = current;
      const slot = index++;
      if (!(slot in fiber.hooks)) fiber.hooks[slot] = { kind: "ref", ref: { current: value } };
      return fiber.hooks[slot].ref;
    },
    /** @param {Function} fn @param {any[]} [deps] */
    useEffect(fn, deps) {
      scheduleEffect(fn, deps);
    },
    /** @param {Function} fn @param {any[]} [deps] */
    useLayoutEffect(fn, deps) {
      scheduleEffect(fn, deps);
    },
    /** @param {Function} fn @param {any[]} [deps] */
    useCallback(fn, deps) {
      const fiber = current;
      const slot = index++;
      const previous = fiber.hooks[slot];
      if (previous === undefined || !sameDeps(previous.deps, deps)) {
        fiber.hooks[slot] = { kind: "callback", deps: deps ? [...deps] : undefined, fn };
      }
      return fiber.hooks[slot].fn;
    },
    /** @param {Function} fn @param {any[]} [deps] */
    useMemo(fn, deps) {
      const fiber = current;
      const slot = index++;
      const previous = fiber.hooks[slot];
      if (previous === undefined || (deps !== undefined && !sameDeps(previous.deps, deps))) {
        fiber.hooks[slot] = { kind: "memo", deps: deps ? [...deps] : undefined, value: fn() };
      }
      return fiber.hooks[slot].value;
    },
  };

  return {
    React,
    /** @param {Function} Component @param {any} props */
    mount(Component, props) {
      const fiber = { Component, props, hooks: [], mounted: true, element: null };
      render(fiber);
      flush();
      return fiber;
    },
    /** 外部换 props 并同步渲染一次（模拟父组件重渲染）。 @param {any} fiber @param {any} props */
    update(fiber, props) {
      fiber.props = props;
      dirty.add(fiber);
      flush();
    },
    /** 卸载：跑所有 effect cleanup（清 interval / listener），避免测试漏定时器。 @param {any} fiber */
    unmount(fiber) {
      fiber.mounted = false;
      dirty.delete(fiber);
      for (const hook of fiber.hooks) {
        if (hook && hook.kind === "effect" && typeof hook.cleanup === "function") {
          try {
            hook.cleanup();
          } catch {
            /* 清理失败不影响断言 */
          }
        }
      }
    },
    flush,
  };
}

/**
 * 装一套极简浏览器全局（组件渲染期不读真实 DOM）。
 * @param {Record<string, any>} [overrides] 额外/覆盖的 window 字段（如 location.search）
 * @returns {{ definition: () => any, restore: () => void }}
 */
export function installBrowserGlobals(overrides = {}) {
  /** @type {any} */
  let loaded = null;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      __ModuleLoader__: {
        /** @param {any} definition */
        load(definition) {
          loaded = definition;
        },
      },
      addEventListener() {},
      removeEventListener() {},
      setTimeout,
      clearTimeout,
      location: { search: "" },
      localStorage: { getItem: () => null, setItem: () => {} },
      ...overrides,
    },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    writable: true,
    value: {
      documentElement: { dataset: {} },
      visibilityState: "visible",
      head: { appendChild() {} },
      addEventListener() {},
      removeEventListener() {},
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
      createElement() {
        return { dataset: {}, textContent: "", remove() {} };
      },
    },
  });
  return {
    definition: () => loaded,
    restore() {
      Reflect.deleteProperty(globalThis, "window");
      Reflect.deleteProperty(globalThis, "document");
    },
  };
}

/**
 * 真执行一个 client.js（classic script），返回 `exports.__test`。
 * @param {string} clientPath
 * @param {any} hooks `createHooks()` 的返回值
 * @param {{ source?: string, windowOverrides?: Record<string, any>, requires?: Record<string, any> }} [options]
 *   `requires`：除 `react` 之外，client 源码可能 require 的宿主模块桩（对象）。
 * @returns {{ api: any, module: any, browser: { definition: () => any, restore: () => void } }}
 */
export function loadClientModule(clientPath, hooks, options = {}) {
  const browser = installBrowserGlobals(options.windowOverrides);
  try {
    const code = options.source ?? readFileSync(clientPath, "utf8");
    // 本仓库源码是 classic script（不能 import），这里真实执行后取 window.__ModuleLoader__。
    new Function(code)();
    const definition = browser.definition();
    if (definition === null) throw new Error("client.js 没有向 window.__ModuleLoader__ 注册");
    const stubs = options.requires ?? {};
    const module = definition.factory((/** @type {string} */ name) => {
      if (name === "react") return hooks.React;
      if (Object.hasOwn(stubs, name)) return stubs[name];
      throw new Error(`未预期的 require：${name}`);
    });
    return { api: module.__test, module, browser };
  } catch (error) {
    browser.restore();
    throw error;
  }
}

/**
 * 把 `createElement` 产出的元素树拍成可断言/可快照的结构。
 *
 * 为什么需要：P7 要拆 client 里的大组件（`ProjectDetail` 里最大一块 1,603 行 JSX）。
 * 拆之前先把「当前渲染结果」拍成快照，拆完再拍一次 —— 两次快照相同才说明拆分没改行为。
 * 这个运行时只挂载组件、不做树序列化，所以补这一层。
 *
 * 规则：函数型 children 丢弃（React 里它们不是内容）；`props` 里函数值与 `children` 不进快照
 * （回调是新闭包、每次渲染都不同，放进去快照永远不等）。
 * @param {any} element
 * @returns {any} `{ type, props, children }`，`type` 为字符串或组件的函数名。
 */
export function serializeElement(element) {
  if (element === null || element === undefined || element === false || element === true) {
    return null;
  }
  if (typeof element === "string" || typeof element === "number") return String(element);
  if (Array.isArray(element))
    return element.map((child) => serializeElement(child)).filter(Boolean);
  if (typeof element !== "object") return null;

  /** @type {Record<string, any>} */
  const props = {};
  for (const [key, value] of Object.entries(element.props ?? {})) {
    if (key === "children") continue;
    if (typeof value === "function") continue;
    if (key === "style" && value && typeof value === "object") {
      props.style = { ...value };
      continue;
    }
    props[key] = value && typeof value === "object" && !Array.isArray(value) ? "{object}" : value;
  }
  const type =
    typeof element.type === "string" ? element.type : `[${element.type?.name || "Component"}]`;
  /** @type {any[]} */
  const flat = (element.props?.children ?? []).flat(Infinity);
  const children = flat
    .map((/** @type {any} */ child) => serializeElement(child))
    .filter((/** @type {any} */ child) => child !== null);
  return { type, props, children };
}
