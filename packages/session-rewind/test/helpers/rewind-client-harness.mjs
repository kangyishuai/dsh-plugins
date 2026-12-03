// @ts-check
// node:vm 单测：用假的 window.__ModuleLoader__.load + 假的 require 加载 client.js，
// 捕获 module.exports，然后只测 exports.__test 暴露的纯函数。
// 注意：用非 strict 的 assert —— vm 沙箱里创建的对象/数组其原型属于另一个 realm，
// deepStrictEqual 会因为原型不同而误报；deepEqual 只做结构化比较。
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { remoteFailureOf } from "../../lib/operations.js";

/** @typedef {{ name: string, request: any }} RpcCall */

/** lib/client.js 的绝对路径（本文件在 test/helpers/ 下）。 */
const clientPath = fileURLToPath(new URL("../../lib/client.js", import.meta.url));

/**
 * 在 vm 沙箱里执行 client.js（classic script），返回 factory 产出的 module.exports。
 * @returns {any}
 */
function loadClient() {
  const code = fs.readFileSync(clientPath, "utf8");
  /** @type {any} */
  let captured = null;

  // 保留 props/children：纯函数单测仍用不到，但组件渲染断言（AUD-REW-06/07/08/16/17）需要
  // 从返回的元素树里找 data-* 锚点与文案。
  /**
   * @param {any} type
   * @param {any} props
   * @param {...any} children
   * @returns {any}
   */
  const stubCreateElement = (type, props, ...children) => ({ type, props: props || {}, children });
  const reactStub = {
    createElement: stubCreateElement,
    Fragment: "Fragment",
    cloneElement: (/** @type {any} */ element, /** @type {any} */ extra) => ({
      ...element,
      props: { ...(element.props || {}), ...extra },
    }),
    isValidElement: (/** @type {any} */ value) =>
      !!value && typeof value === "object" && "type" in value,
    useSyncExternalStore: () => undefined,
    useState: (/** @type {any} */ initial) => [initial, () => {}],
    useEffect: () => {},
    useCallback: (/** @type {any} */ fn) => fn,
    useRef: () => ({ current: null }),
    memo: (/** @type {any} */ component) => component,
  };

  /** @type {any} */
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load: (/** @type {any} */ options) => {
          captured = options;
        },
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: () => 0,
      clearTimeout: () => {},
    },
    document: {
      createElement: () => ({ dataset: {}, style: {}, remove: () => {} }),
      head: { appendChild: () => {} },
      querySelector: () => null,
      getSelection: () => null,
      createRange: () => ({}),
      execCommand: () => false,
    },
    console,
    performance: { now: () => 0 },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (/** @type {any} */ fn) => fn,
    cancelAnimationFrame: () => {},
    require: (/** @type {any} */ name) => {
      if (name === "react") return reactStub;
      if (name.includes("ui-primitives")) return {};
      throw new Error(`unexpected require: ${name}`);
    },
  };
  // chunk 加载（ADR 0030）：client 半用 `require.async("./client.x.js")` 取 chunk。
  // 这里按宿主语义实现：读文件 → 在该 sandbox 里执行 → 取 `__ModuleLoader__.load` 的 factory 结果，
  // 并返回**同步 thenable**（测试是同步断言，等不了真 Promise）。
  /** @param {string} spec @returns {any} */
  sandbox.require.async = (spec) => {
    const rel = String(spec).replace(/^\.\//u, "");
    const file = path.join(path.dirname(clientPath), rel);
    const chunkCode = fs.readFileSync(file, "utf8");
    /** @type {any} */
    let capturedChunk = null;
    const previousLoad = sandbox.window.__ModuleLoader__.load;
    sandbox.window.__ModuleLoader__.load = (/** @type {any} */ options) => {
      capturedChunk = options;
    };
    try {
      vm.runInContext(chunkCode, sandbox, { filename: file });
    } finally {
      sandbox.window.__ModuleLoader__.load = previousLoad;
    }
    if (!capturedChunk) throw new Error(`chunk 未注册：${rel}`);
    const moduleExports = capturedChunk.factory();
    /** @type {any} */
    const thenable = {
      // biome-ignore lint/suspicious/noThenProperty: 测试桩，模拟同步 thenable（见上）
      then: (/** @type {any} */ onFulfilled) => {
        if (typeof onFulfilled === "function") onFulfilled(moduleExports);
        return thenable;
      },
      catch: () => thenable,
    };
    return thenable;
  };
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: clientPath });
  assert.ok(captured, "window.__ModuleLoader__.load was not called");
  assert.equal(captured.id, "@kangyishuai/dsh-session-rewind");
  const exported = captured.factory(sandbox.require);
  assert.ok(exported?.__test, "module.exports.__test is missing");
  return exported;
}

const client = loadClient();
const testApi = client.__test;

/** React 的最小替身：createElement 只保留 {type, props}，hook 全部降级。 */
function makeReactStub() {
  /**
   * @param {any} type
   * @param {any} props
   * @param {...any} children
   * @returns {any}
   */
  function h(type, props, ...children) {
    return { type, props: props || {}, children };
  }
  /**
   * @param {any} element
   * @param {any} extra
   * @returns {any}
   */
  function cloneElement(element, extra) {
    return { ...element, props: { ...(element.props || {}), ...extra } };
  }
  /** @param {any} value */
  const isValidElement = (value) => !!value && typeof value === "object" && "type" in value;
  /**
   * @param {any} _subscribe
   * @param {any} getSnapshot
   * @returns {any}
   */
  const useSyncExternalStore = (_subscribe, getSnapshot) => getSnapshot();
  /** @param {any} initial @returns {any[]} */
  const useState = (initial) => [initial, () => {}];
  const useEffect = () => {};
  /** @param {any} fn @returns {any} */
  const useCallback = (fn) => fn;
  /** @returns {any} */
  const useRef = () => ({ current: null });
  /** @param {any} component @returns {any} */
  const memo = (component) => component;
  return {
    createElement: h,
    Fragment: "Fragment",
    cloneElement,
    isValidElement,
    useSyncExternalStore,
    useState,
    useEffect,
    useCallback,
    useRef,
    memo,
  };
}

/** 构造一套能跑 apply() 的假宿主。 */
/**
 * @param {Record<string, any>} fixtures 每个 RPC 方法名 → 返回值
 * @param {any} [options] { running?: boolean }
 * @returns {any}
 */
function applyHarness(fixtures, options = {}) {
  const reactStub = makeReactStub();
  /** @type {Map<string, string>} */
  const storage = new Map();
  if (options.prefs) storage.set("dsh-session-rewind.prefs.v1", JSON.stringify(options.prefs));
  /** @type {any} */
  let captured = null;
  /** @type {RpcCall[]} */
  const calls = [];
  /** @type {any[]} */
  const registrations = [];
  /** @type {any} */
  let decorated = null;
  /** @type {Map<string, any[]>} */
  const listeners = new Map();
  /** 注入到宿主的样式表文本（apply() 里 ctx.effect 注册的那份）。 @type {string[]} */
  const styles = [];

  /**
   * @param {any} key
   * @param {any} [params]
   * @returns {string}
   */
  const t = (key, params) => (params ? `${key}|${JSON.stringify(params)}` : key);
  /** @type {any} */
  const sandbox = {
    window: {
      /** @param {any} definition */
      __ModuleLoader__: {
        load: (/** @type {any} */ definition) => {
          captured = definition;
        },
      },
      /** @param {string} type @param {any} handler */
      addEventListener: (type, handler) => {
        const list = listeners.get(type) || [];
        list.push(handler);
        listeners.set(type, list);
      },
      /** @param {string} type @param {any} handler */
      removeEventListener: (type, handler) => {
        const list = listeners.get(type) || [];
        listeners.set(
          type,
          list.filter((item) => item !== handler),
        );
      },
      /** @param {any} fn */
      setTimeout: (fn) => setTimeout(fn, 0),
      /** @param {any} id */
      clearTimeout: (id) => clearTimeout(id),
      localStorage: {
        /** @param {string} key */
        getItem: (key) => (storage.has(key) ? String(storage.get(key)) : null),
        /** @param {string} key @param {string} value */
        setItem: (key, value) => storage.set(key, value),
      },
      navigator: { clipboard: { writeText: async () => {} } },
    },
    document: {
      createElement: () => ({
        dataset: {},
        style: {},
        remove: () => {},
        /** 记下注入的样式文本，供「主题 token 配对」用例断言。 @param {string} value */
        set textContent(value) {
          styles.push(value);
        },
        get textContent() {
          return "";
        },
      }),
      head: { appendChild: () => {} },
      querySelector: () => null,
      getSelection: () => null,
      createRange: () => ({}),
      execCommand: () => false,
    },
    console,
    performance: { now: () => 0 },
    setTimeout,
    clearTimeout,
    /** @param {any} fn */
    requestAnimationFrame: (fn) => fn,
    cancelAnimationFrame: () => {},
    /** @param {string} name */
    require: (name) => (name === "react" ? reactStub : {}),
  };
  sandbox.globalThis = sandbox;

  // chunk 加载（ADR 0030）：apply 路径也要能取 chunk，否则模型层的转发包装全是 undefined。
  /** @param {string} spec @returns {any} */
  sandbox.require.async = (spec) => {
    const rel = String(spec).replace(/^\.\//u, "");
    const file = path.join(path.dirname(clientPath), rel);
    const chunkCode = fs.readFileSync(file, "utf8");
    /** @type {any} */
    let capturedChunk = null;
    const previousLoad = sandbox.window.__ModuleLoader__.load;
    /** @param {any} options */
    sandbox.window.__ModuleLoader__.load = (options) => {
      capturedChunk = options;
    };
    try {
      vm.runInContext(chunkCode, sandbox, { filename: file });
    } finally {
      sandbox.window.__ModuleLoader__.load = previousLoad;
    }
    if (capturedChunk === null) throw new Error(`chunk 未注册：${rel}`);
    const moduleExports = capturedChunk.factory(sandbox.require);
    /** @type {any} */
    const thenable = {
      // biome-ignore lint/suspicious/noThenProperty: 测试桩，模拟同步 thenable（见上）
      then: (/** @type {any} */ onFulfilled) => {
        if (typeof onFulfilled === "function") onFulfilled(moduleExports);
        return thenable;
      },
      catch: () => thenable,
    };
    return thenable;
  };

  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(clientPath, "utf8"), sandbox, { filename: clientPath });
  const exported = captured.factory(sandbox.require);

  /** @type {any} */
  const ctx = {
    /** @param {any} fn @returns {any} */
    effect: (fn) => {
      const out = fn();
      return typeof out === "function" ? out : () => {};
    },
    locale: { register: () => () => {}, bind: () => t },
    slots: {
      /** @param {any} entry @param {any} component */
      register: (entry, component) => {
        registrations.push({ entry, component });
        return () => {};
      },
      /** @param {any} _name @param {any} factory */
      inject: (_name, factory) => {
        factory();
        return () => {};
      },
      entries: () => [],
      subscribe: () => () => {},
    },
    sessions: {
      binding: () => ({
        session: {
          getSnapshot: () => ({
            running: options.running === true,
            subagent: null,
            removed: false,
          }),
        },
      }),
      list: { getSnapshot: () => ({ ids: [], byId: {} }) },
      scope: () => ({}),
    },
    connection: {
      rpc: {
        /** @param {string} _channel @param {string} method @param {any} payload */
        call: async (_channel, method, payload) => {
          const name = method.split("/")[1];
          const request = payload?.args?.request;
          calls.push({ name, request });
          let value = fixtures[name];
          // 数组夹具 = 按调用顺序消费（用于「第一次失败、重试成功」这类断言）。
          if (Array.isArray(value)) {
            if (!options.queues) options.queues = new Map();
            const queue = options.queues;
            if (!queue.has(name)) queue.set(name, value.slice());
            const entries = queue.get(name);
            value = entries.length > 1 ? entries.shift() : entries[0];
          }
          if (value === undefined) {
            return {
              ok: false,
              error: { code: "session-rewind/files-conflict", message: "conflict" },
            };
          }
          if (value && typeof value === "object" && typeof value.__fail === "string") {
            // 与生产 service.js 用同一条映射：remoteFailureOf 的 {code,message,details}
            // 就是 gateway 透传后的线缆形状（复审 B1：不再手写「已拆包」的 details）。
            return {
              ok: false,
              error: remoteFailureOf({
                code: value.__fail,
                message: String(value.__message ?? "failed"),
                details: value.__details,
              }),
            };
          }
          return { ok: true, value };
        },
      },
    },
    /** @param {any} _deps @param {any} cb */
    inject: (_deps, cb) => {
      cb({ get: () => undefined, /** @param {any} fn */ effect: (/** @type {any} */ fn) => fn() });
    },
    /** @param {any} name */
    get: (name) =>
      name === "commandUi"
        ? {
            /** @param {any} spec */
            decorate: (spec) => {
              decorated = spec;
              return () => {};
            },
          }
        : options.services && options.services[name] !== undefined
          ? options.services[name]
          : undefined,
  };

  exported.apply(ctx);
  assert.ok(
    registrations.some((registration) => registration.entry.name === "shell.overlay"),
    "shell.overlay was not registered",
  );
  assert.ok(
    registrations.some(
      (registration) => registration.entry.name === "conversation.session.header.actions",
    ),
    "header actions slot was not registered",
  );
  assert.equal(decorated?.ui?.kind, "action", "commandUi.decorate(action) was not called");
  const overlay = registrations.find((registration) => registration.entry.name === "shell.overlay");
  const element = overlay.component({ t });
  /**
   * 模拟同源其它视图的 localStorage 写入触发本窗口的 storage 事件。
   * @param {string} key
   * @param {string} value
   */
  const fireStorage = (key, value) => {
    for (const handler of listeners.get("storage") || []) handler({ key, newValue: value });
  };
  return {
    api: element.props.api,
    store: element.props.store,
    calls,
    decorated,
    storage,
    fireStorage,
    listeners,
    styles,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * 展开假 React 元素树：函数组件不会被 vm 里的 createElement 调用，这里手动调用一次，
 * 才能看到 Btn / ModePicker / FileSummary 等内部结构。
 * @param {any} node
 * @param {number} [depth]
 * @returns {any[]}
 */
function expandElements(node, depth = 0) {
  /** @type {any[]} */
  const out = [];
  if (node === null || node === undefined || typeof node !== "object" || depth > 60) return out;
  if (Array.isArray(node)) {
    for (const item of node) out.push(...expandElements(item, depth));
    return out;
  }
  if (typeof node.type === "function") {
    // React 把 h(Comp, props, child) 的子节点放在 props.children；我们的 createElement 替身
    // 把它们放在 element.children，展开组件时要合并回去。
    const children =
      node.children.length === 0
        ? undefined
        : node.children.length === 1
          ? node.children[0]
          : node.children;
    out.push(...expandElements(node.type({ ...node.props, children }), depth + 1));
    return out;
  }
  out.push(node);
  out.push(...expandElements(node.children, depth + 1));
  return out;
}

/**
 * 深度遍历假 React 元素树（loadClient 的 createElement 返回 {type, props, children}）。
 * @param {any} node
 * @param {(element: any) => void} visit
 * @returns {void}
 */
function walkElements(node, visit) {
  for (const element of expandElements(node)) visit(element);
}

/**
 * @param {any} node
 * @returns {any[]}
 */
function elementsOf(node) {
  /** @type {any[]} */
  const out = [];
  walkElements(node, (element) => out.push(element));
  return out;
}

/** 元素树的纯文本（含字符串/number 子节点与嵌套数组；函数组件先展开）。 */
/**
 * @param {any} node
 * @returns {string}
 */
function elementText(node) {
  if (node === null || node === undefined) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map((item) => elementText(item)).join("");
  if (typeof node !== "object") return "";
  if (typeof node.type === "function") {
    const children =
      node.children.length === 0
        ? undefined
        : node.children.length === 1
          ? node.children[0]
          : node.children;
    return elementText(node.type({ ...node.props, children }));
  }
  return elementText(node.children);
}

/** 与 applyHarness 一致的最简 t：保留了 key 与参数，便于断言「用了哪个键」。 */
const tr = (/** @type {any} */ key, /** @type {any} */ params) =>
  params ? `${key}|${JSON.stringify(params)}` : key;

/** 一个不会执行任何动作的 api 替身。 */
const noopApi = () => ({
  setRewindMode: () => {},
  togglePathList: () => {},
  setResend: () => {},
  doRewind: () => {},
  cancelDialog: () => {},
  setPendingRescue: () => {},
  cancelRescue: () => {},
  confirmRescue: () => {},
  setPendingTrashRestore: () => {},
  cancelTrashRestore: () => {},
  confirmTrashRestore: () => {},
  previewTrashClear: () => {},
  cancelTrashClear: () => {},
  confirmTrashClear: () => {},
});

/** 归一化后的 preview 夹具。 */
function previewFixture() {
  return {
    target: { seq: 9, time: 1000, preview: "hi", text: "hi", images: [] },
    chat: { removedCount: 3, tokens: 1234, crossesOpenToolCall: false, reachable: true },
    stateChanges: [],
    files: {
      available: true,
      tracked: true,
      totalBytes: 300,
      restore: [{ path: "a.ts", bytes: 100, deleted: false, reason: "" }],
      trash: [],
      skipped: [
        { path: ".git/config", bytes: 10, reason: "excluded" },
        { path: "link.txt", bytes: 5, reason: "symlink" },
        { path: "../outside.txt", bytes: 7, reason: "outside-cwd" },
        { path: "big.bin", bytes: 9, reason: "too-large" },
        { path: "big2.bin", bytes: 9, reason: "too-large" },
      ],
      conflicts: [],
    },
    warnings: [
      { code: "files-skipped", message: "host english skip warning" },
      { code: "cwd-missing", message: "keep this warning" },
    ],
  };
}

/** 确认框状态夹具。 */
function confirmState(/** @type {any} */ overrides = {}) {
  return {
    mode: "confirm",
    origin: "row",
    sessionId: "s1",
    target: { seq: 9, time: 1000, preview: "hi", text: "hi" },
    preview: previewFixture(),
    previewLoading: false,
    previewErrorKey: null,
    previewErrorParams: null,
    rewindMode: "both",
    showAllPaths: false,
    resend: false,
    busy: false,
    executing: false,
    loading: false,
    errorKey: null,
    errorParams: null,
    errorPaths: [],
    ...overrides,
  };
}

export {
  applyHarness,
  client,
  clientPath,
  confirmState,
  elementsOf,
  elementText,
  expandElements,
  flush,
  loadClient,
  makeReactStub,
  noopApi,
  previewFixture,
  testApi,
  tr,
  walkElements,
};
