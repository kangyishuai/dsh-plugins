import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import vm from "node:vm";

// client 半的**迷你 React 运行时**（仅测试用，不进任何发布包）。
//
// 为什么集中一份：client 半是 classic script、不能 import，所以只能「真执行源码 + 假 React」来驱动
// 真实组件。这段运行时原来在 6 个测试文件里各抄一份（3020–3849 字符不等，已经漂了），
// 修一个 hook 语义要改六处 —— 而且它们各自的漂移只会在某个包的测试里显形。
//
// 支持：useState / useRef / useEffect / useLayoutEffect / useCallback / useMemo / createElement / Fragment。
// 不支持的（context、reducer、并发特性）会在用到时直接报错，而不是静默给出错误结果。

/**
 * 把「无 hooks 的子组件」就地展开成元素树，方便断言嵌套结构。
 *
 * 为什么需要：不少 client 的页面拆成了「外层组件 + 一堆纯渲染子组件」，断言往往要看子组件渲染出的
 * 锚点。真实 React 会继续渲染它们，而这个迷你运行时不会——所以要显式展开。只展开 `function`
 * 类型的 type（宿主标签字符串保持原样），并用深度上限兜底（组件互相引用时不至于栈溢出）。
 * @param {any} element
 * @param {number} [depth]
 * @returns {any}
 */
function expandTree(element, depth = 0) {
  if (depth > 8 || element === null || element === undefined) return element;
  if (Array.isArray(element)) return element.map((child) => expandTree(child, depth));
  if (typeof element !== "object") return element;
  if (typeof element.type === "function") return expandTree(element.type(element.props), depth + 1);
  const children = element.props?.children;
  if (children === undefined) return element;
  return { ...element, props: { ...element.props, children: expandTree(children, depth) } };
}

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
    const rendered = fiber.Component(fiber.props);
    fiber.element = fiber.expand === false ? rendered : expandTree(rendered);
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
    /**
     * 订阅一个外部 store（client 半用它读插件 store）。
     *
     * 语义对齐 React：挂载时订阅、变更时把值写进 hook 并标脏等待重渲染、卸载时退订。
     * 只比较快照的引用（`Object.is`），与 React 一致 —— 返回新对象就会重渲染，这是调用方要负责的。
     * @param {(onChange: () => void) => (() => void)} subscribe
     * @param {() => any} getSnapshot
     */
    useSyncExternalStore(subscribe, getSnapshot) {
      const fiber = current;
      const slot = index++;
      // 每次渲染都重新读快照：测试里 props 变化会带来新的 store 视图，缓存住会读到旧值。
      const snapshot = getSnapshot();
      if (!(slot in fiber.hooks)) {
        /** @type {any} */
        const hook = { kind: "external", value: getSnapshot(), deps: undefined };
        fiber.hooks[slot] = hook;
        // 不占 index（订阅不是 hook 槽位）：直接排进本次渲染后的 effect 队列。
        queued.push(() => {
          const onChange = () => {
            const next = getSnapshot();
            if (Object.is(next, hook.value)) return;
            hook.value = next;
            dirty.add(fiber);
          };
          const unsubscribe = subscribe(onChange);
          hook.deps = typeof unsubscribe === "function" ? unsubscribe : undefined;
        });
      }
      fiber.hooks[slot].value = snapshot;
      return snapshot;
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
    /** @param {Function} Component @param {any} props @param {{ expand?: boolean }} [options] */
    mount(Component, props, options = {}) {
      const fiber = {
        Component,
        props,
        hooks: [],
        mounted: true,
        element: null,
        expand: options.expand !== false,
      };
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
        if (hook && hook.kind === "external" && typeof hook.deps === "function") {
          try {
            hook.deps();
          } catch {
            /* 退订失败不影响断言 */
          }
        }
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
 * @returns {{ definition: () => any, definitionOf: (id: string) => any, storage: { get: (key: string) => string | undefined }, storageState: { fail: boolean }, restore: () => void }}
 */
export function installBrowserGlobals(overrides = {}) {
  /** @type {any} */
  let loaded = null;
  /** @type {Map<string, any>} */
  const definitions = new Map();
  /** localStorage 的内存实现（`storageState.fail = true` 可模拟隐私模式 / 配额满）。 */
  const values = new Map();
  const storageState = { fail: false };
  const localStorage = {
    /** @param {string} key */
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    /** @param {string} key @param {unknown} value */
    setItem(key, value) {
      if (storageState.fail) throw new Error("QuotaExceededError");
      values.set(key, String(value));
    },
    /** @param {string} key */
    removeItem(key) {
      values.delete(key);
    },
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      __ModuleLoader__: {
        /** @param {any} definition */
        load(definition) {
          if (loaded === null) loaded = definition;
          if (definition && typeof definition.id === "string")
            definitions.set(definition.id, definition);
        },
      },
      addEventListener() {},
      removeEventListener() {},
      setTimeout,
      clearTimeout,
      location: { search: "" },
      getComputedStyle() {
        return null;
      },
      localStorage,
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
      body: { appendChild() {}, removeChild() {} },
      addEventListener() {},
      removeEventListener() {},
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
      /** 创建元素桩：client 会 setAttribute / appendChild / 读 sheet（样式注入路径）。 */
      createElement() {
        return {
          dataset: {},
          textContent: "",
          style: {},
          sheet: null,
          setAttribute() {},
          appendChild() {},
          remove() {},
        };
      },
    },
  });
  return {
    definition: () => loaded,
    /** 按 id 取已注册的 definition（chunk 测试用）。 */
    definitionOf: (/** @type {string} */ id) => definitions.get(id),
    /** localStorage 落盘内容的只读视图（断言「真的写进去了」）。 */
    storage: { get: (/** @type {string} */ key) => values.get(key) },
    /** localStorage 的失败开关（`fail = true` 让 setItem 抛错）。 */
    storageState,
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
 * @returns {{ api: any, module: any, browser: { definition: () => any, definitionOf: (id: string) => any, storage: { get: (key: string) => string | undefined }, storageState: { fail: boolean }, restore: () => void } }}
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
    /** chunk 的注册 id 形如 `<pkg>/client.x.js`；主 client 半的 id 是包名。 */
    const ownerId = String(definition.id ?? "");
    /** @param {string} name */
    const baseRequire = (name) => {
      if (name === "react") return hooks.React;
      if (Object.hasOwn(stubs, name)) return stubs[name];
      throw new Error(`未预期的 require：${name}`);
    };
    /**
     * 真加载同包 chunk（ADR 0030）：读文件、真执行、按 id 取 factory。
     *
     * 返回**同步 thenable**（`then` 立刻回调）：client 半在工厂顶部就 `require.async(...)`
     * 并把结果存起来，若返回真 Promise，所有 vm 测试都会看到「chunk 还没到」的降级分支。
     * 测试里等价于「chunk 已在首帧前就绪」，与真机行为一致（页面加载期间即可用）。
     * @param {string} spec
     */
    const asyncRequire = makeChunkAsyncRequire({
      clientPath,
      requireFn: baseRequire,
      // loadClientModule 的浏览器桩按 <ownerId>/<rel> 登记 chunk 定义。
      definitionOf: (chunkPath, rel) => {
        // 真执行 chunk 源码（classic script），再由全局桩按 id 取注册定义。
        new Function(readFileSync(chunkPath, "utf8"))();
        return browser.definitionOf(`${ownerId}/${rel}`);
      },
    });
    Object.assign(baseRequire, { async: asyncRequire });
    const module = definition.factory(/** @type {any} */ (baseRequire));
    return { api: module.__test, module, browser };
  } catch (error) {
    browser.restore();
    throw error;
  }
}

/**
 * 取元素树里的纯文本（迷你 hooks 运行时渲染出的 React 元素树，断言文案时用）。
 * null / undefined / 非文本节点 → 空串；数组逐项拼接；对象只看 `props.children`。
 * @param {any} element
 * @returns {string}
 */
export function textOf(element) {
  if (element === null || element === undefined) return "";
  if (typeof element === "string") return element;
  if (typeof element === "number") return String(element);
  if (Array.isArray(element)) return element.map(textOf).join("");
  if (typeof element !== "object") return "";
  const children = element.props?.children;
  return textOf(Array.isArray(children) ? children : [children]);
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

/**
 * 在元素树里找第一个满足 `predicate` 的节点（深度优先，找不到返回 undefined）。
 *
 * 9 个 client 测试各抄了一份（逐字节相同）。它是 `serializeElement` / `expandTree` 的天然搭档：
 * 断言「某个锚点/按钮在不在」时都靠它。
 * @param {any} element
 * @param {(element: any) => boolean} predicate
 * @returns {any}
 */
export function findElement(element, predicate) {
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

/**
 * 轮询到 `predicate()` 为真（**测试**用的时间推进器，不是冒烟脚本那个）。
 *
 * 与 `scripts/lib/async-utils.mjs` 的 `waitUntil` 是**两件事**，故意不合并：
 * 冒烟那个等的是真实外部效果（默认 12s / 200ms 步长、返回探针值）；
 * 测试这个等的是「假渲染下一次 flush 后状态变了」（默认 3s / 20ms 步长、返回 boolean、
 * 每步先跑 `onTick` 让 hooks 运行时 flush）。
 * @param {() => boolean} predicate
 * @param {{ timeoutMs?: number, stepMs?: number, onTick?: () => void }} [options]
 * @returns {Promise<boolean>}
 */
export async function waitUntilForTest(predicate, options = {}) {
  const timeoutMs = options.timeoutMs ?? 3000;
  const stepMs = options.stepMs ?? 20;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    options.onTick?.();
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  options.onTick?.();
  return predicate();
}

/**
 * 构造同步版 `require.async`（ADR 0030）：读同包 chunk → 交给 `definitionOf` 取注册定义 →
 * `factory(requireFn)` → 返回**同步 thenable**（`then` 立刻回调）。
 *
 * 为什么必须是 thenable 而不是真 Promise：client 半在工厂顶部就 `require.async(...)` 并立刻
 * 使用结果；测试里若返回真 Promise，所有 vm 测试都会看到「chunk 还没到」的降级分支。
 * 同步 thenable 等价于「chunk 已在首帧前就绪」，与真机一致（页面加载期间即可用）。
 *
 * @param {{
 *   clientPath: string,
 *   requireFn?: (name: string) => any,
 *   definitionOf: (chunkPath: string, rel: string) => any,
 * }} options
 *   `clientPath` 用于定位同目录 chunk；`definitionOf` 负责执行 chunk 并返回它注册的定义
 *   （vm 沙箱用 `makeVmChunkDefinitionOf`，`loadClientModule` 用浏览器全局桩的 id 表）。
 * @returns {(spec: string) => any}
 */
export function makeChunkAsyncRequire({ clientPath, requireFn, definitionOf }) {
  return (spec) => {
    const rel = String(spec).replace(/^\.\//u, "");
    const chunkPath = join(dirname(clientPath), rel);
    const definition = definitionOf(chunkPath, rel);
    if (definition === undefined || definition === null) {
      throw new Error(`chunk ${rel} 没有向 window.__ModuleLoader__ 注册`);
    }
    const chunkExports = definition.factory(requireFn);
    /** @type {any} */
    const thenable = {
      // biome-ignore lint/suspicious/noThenProperty: 故意做成同步 thenable（见上）
      then: (/** @type {(value: any) => void} */ onOk) => {
        const value = onOk(chunkExports);
        // biome-ignore lint/suspicious/noThenProperty: 同上
        return { catch: () => value, then: (/** @type {any} */ next) => next?.(value) };
      },
    };
    return thenable;
  };
}

/**
 * 给「自己手搓 vm 沙箱」的测试桩提供 `definitionOf`：在给定 vm context 里执行 chunk 源码，
 * 临时替换 `window.__ModuleLoader__.load` 捕获它注册的 `{ id, factory }`。
 *
 * @param {{ context: any, windowObject: any }} options
 *   `context` 是 `vm.createContext()` 的沙箱；`windowObject` 上有 `__ModuleLoader__.load`。
 * @returns {(chunkPath: string, rel: string) => any}
 */
export function makeVmChunkDefinitionOf({ context, windowObject }) {
  return (chunkPath) => {
    const loader = windowObject?.__ModuleLoader__;
    if (!loader || typeof loader.load !== "function") {
      throw new Error("vm 沙箱缺少 window.__ModuleLoader__.load");
    }
    /** @type {any} */
    let captured = null;
    const previous = loader.load;
    loader.load = (/** @type {any} */ definition) => {
      captured = definition;
    };
    try {
      vm.runInContext(readFileSync(chunkPath, "utf8"), context, { filename: chunkPath });
    } finally {
      loader.load = previous;
    }
    return captured ?? undefined;
  };
}
