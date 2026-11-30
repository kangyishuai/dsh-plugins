// @ts-check
// 卡片 ⌘/Ctrl+Enter 快捷键的回归测试（client 半）。
//
// 背景：卡片数据是**投影晚到**的——回合尾部先挂载、`status` 先变成 interactive，卡片随后才
// 从投影里进来。登记到键盘桥的 effect 如果只在 [sessionId, status] 变化时重跑，晚到的卡片就
// 永远登记不上：卡片看起来可点，⌘↵ 却静默失效（点击正常）。这条测试把那个时序钉住。
//
// 这里不引入 DOM/React 依赖：用一个够用的迷你 hooks 运行时（useState/useRef/useEffect/
// useLayoutEffect/useCallback）驱动真实组件源码，只观察「键盘观察者是否接管手势」。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
// 迷你 hooks 运行时与浏览器全局桩：统一在 scripts/lib/client-test-runtime.mjs。
import { createHooks, installBrowserGlobals } from "../../../scripts/lib/client-test-runtime.mjs";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "client.js");
const SESSION = "session-1";
const TURN = 1;

/**
 * 载入真实 client 源码 → 跑 apply() → 拿到决策卡组件与键盘观察者。
 * 迷你 hooks 运行时与浏览器全局桩统一在 `scripts/lib/client-test-runtime.mjs`。
 * @param {any} hooks
 */
function bootPlugin(hooks) {
  const browser = installBrowserGlobals();
  try {
    return bootPluginInto(browser, hooks);
  } catch (error) {
    browser.restore();
    throw error;
  }
}

/**
 * bootPlugin 的实体：拆出来是为了让**任何**断言失败都能恢复全局桩
 * （否则后面的用例会看到残留的 window / document，失败原因被掩盖）。
 * @param {ReturnType<typeof installBrowserGlobals>} browser
 * @param {any} hooks
 */
function bootPluginInto(browser, hooks) {
  new Function(readFileSync(CLIENT, "utf8"))();
  const definition = browser.definition();
  assert.ok(definition !== null, "client.js 没有向 window.__ModuleLoader__ 注册");
  assert.equal(definition.id, "@kangyishuai/dsh-next-step");
  /** @param {string} name */
  const requireBase = (name) => {
    if (name === "react") return hooks.React;
    throw new Error(`未预期的 require：${name}`);
  };
  // chunk 加载（ADR 0030）：读同包 chunk 文件、真执行、按 id 取 factory，返回同步 thenable。
  /** @param {string} spec @returns {any} */
  requireBase.async = (spec) => {
    const rel = String(spec).replace(/^\.\//u, "");
    const chunkPath = join(dirname(CLIENT), rel);
    new Function(readFileSync(chunkPath, "utf8"))();
    const chunkDefinition = /** @type {any} */ (
      browser.definitionOf(`@kangyishuai/dsh-next-step/${rel}`)
    );
    if (chunkDefinition === undefined) throw new Error(`chunk 未注册：${rel}`);
    const chunkExports = chunkDefinition.factory(requireBase);
    /** @type {any} */
    const thenable = {
      // biome-ignore lint/suspicious/noThenProperty: 测试桩，模拟同步 thenable（见上）
      then: (/** @type {any} */ onOk) => {
        if (typeof onOk === "function") onOk(chunkExports);
        return thenable;
      },
      catch: () => thenable,
    };
    return thenable;
  };
  const module = definition.factory(requireBase);

  /** @type {{path: string, method: string, payload: any}[]} */
  const calls = [];
  /** @type {((input: any) => void)[]} */
  const fixedListeners = [];
  /** @type {{descriptor: any, Component: any}[]} */
  const slots = [];
  const connection = {
    rpc: {
      /**
       * @param {string} path
       * @param {string} method
       * @param {any} payload
       */
      call(path, method, payload) {
        calls.push({ path, method, payload });
        if (method === "nextStep/act") return Promise.resolve({ value: { ok: true, text: "" } });
        return Promise.resolve(undefined);
      },
    },
  };

  const ctx = {
    /** @param {Function} fn */
    effect(fn) {
      fn();
      return () => {};
    },
    /** @param {string} name */
    get(name) {
      return name === "connection" ? connection : undefined;
    },
    locale: {
      register() {
        return () => {};
      },
      bind() {
        return (/** @type {string} */ key) => key;
      },
    },
    slots: {
      /**
       * @param {string} _name
       * @param {Function} cb
       */
      inject(_name, cb) {
        cb();
        return () => {};
      },
      /**
       * @param {any} descriptor
       * @param {any} Component
       */
      register(descriptor, Component) {
        slots.push({ descriptor, Component });
        return () => {};
      },
    },
    /**
     * @param {string[]} names
     * @param {(scope: any) => void} cb
     */
    inject(names, cb) {
      if (names.includes("shortcuts")) {
        cb({
          shortcuts: {
            /** @param {(input: any) => void} listener */
            observeFixedInput(listener) {
              fixedListeners.push(listener);
              return () => {};
            },
          },
          /** @param {Function} fn */
          effect(fn) {
            fn();
            return () => {};
          },
        });
      }
      return () => {};
    },
  };

  module.apply(ctx);
  const card = slots.find((entry) => entry.descriptor.name === "conversation.chat.turnTail");
  assert.ok(card !== undefined, "没有注册 conversation.chat.turnTail");
  assert.equal(card.descriptor.id, "next-step");
  assert.equal(fixedListeners.length, 1, "键盘观察者应当登记且只登记一次");
  return {
    card: card.Component,
    api: card.descriptor.inject().api,
    press: fixedListeners[0],
    calls,
    restore: browser.restore,
  };
}

/** 一张「可交互」的卡。 */
const CARD = {
  shown: true,
  summary: "改成百分比写法",
  question: "要继续吗？",
  options: [
    { label: "改成 %5", stance: "primary" },
    { label: "写 v1.3", stance: "secondary" },
  ],
  nextPrompt: "继续",
};

/** @param {any} overrides */
const view = (overrides = {}) => ({ cards: {}, decisions: {}, reveals: {}, ...overrides });

/**
 * @param {any} plugin
 * @param {any} projection
 * @param {any} [input]
 */
function propsOf(plugin, projection, input = {}) {
  const inputState = {
    draft: "",
    attachmentIds: [],
    occurrences: [],
    phase: "plain",
    claim: null,
    ...input,
  };
  return {
    api: plugin.api,
    t: (/** @type {string} */ key) => key,
    turn: {
      turn: TURN,
      end: { seq: 10 },
      data: {
        /** @param {string} key */
        get(key) {
          return key === "turn-tail" ? { closing: { finalNode: { seq: 10 } } } : undefined;
        },
      },
    },
    sessionId: SESSION,
    useProjection: () => projection,
    /** @param {Function} selector */
    useChat: (selector) => selector({ timeline: { turnOrder: [TURN] } }),
    /** @param {Function} selector */
    useInput: (selector) => selector(inputState),
    /** @param {Function} selector */
    useSession: (selector) => selector({ running: false, removed: false, subagent: false }),
    inputActions: undefined,
  };
}

/**
 * 按 ⌘↵（焦点在输入框里）。
 * @param {any} plugin
 * @returns {{consumed: boolean}}
 */
function pressPrimaryEnter(plugin, code = "Enter") {
  const state = { consumed: false };
  const occurrence = {
    getAttribute: (/** @type {string} */ name) =>
      name === "data-conversation-session" ? SESSION : null,
  };
  plugin.press({
    type: "keydown",
    gesture: {
      code: code,
      meta: true,
      control: false,
      alt: false,
      shift: false,
      repeat: false,
      composing: false,
      defaultPrevented: false,
    },
    context: {
      modal: null,
      region: "editable",
      target: {
        /** @param {string} selector */
        closest(selector) {
          return selector === "[data-conversation-session]" ? occurrence : null;
        },
      },
    },
    consume() {
      state.consumed = true;
    },
  });
  return state;
}

/** @param {any} plugin */
const actCalls = (plugin) =>
  plugin.calls.filter((/** @type {any} */ call) => call.method === "nextStep/act");

test("卡片晚到（先 interactive、后到投影）时 ⌘↵ 仍能接管", async () => {
  const hooks = createHooks();
  const plugin = bootPlugin(hooks);
  try {
    // 第一帧：回合刚结束，status 已是 interactive，但卡片还没从投影进来。
    const fiber = hooks.mount(plugin.card, propsOf(plugin, view()));
    assert.equal(actCalls(plugin).length, 0);
    assert.equal(pressPrimaryEnter(plugin).consumed, false, "没有卡片时不能吞掉手势");

    // 第二帧：卡片数据到了（同一个组件实例，只有投影变了）。
    hooks.update(fiber, propsOf(plugin, view({ cards: { [String(TURN)]: CARD } })));

    const press = pressPrimaryEnter(plugin);
    assert.equal(press.consumed, true, "卡片可交互时 ⌘↵ 应当被接管");
    const calls = actCalls(plugin);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].payload, {
      args: { request: { sessionId: SESSION, turn: TURN, index: 0 } },
    });
    hooks.flush();
    hooks.unmount(fiber);
  } finally {
    plugin.restore();
  }
});

test("只有一粒胶囊的卡片同样接管（与胶囊数量无关）", async () => {
  const hooks = createHooks();
  const plugin = bootPlugin(hooks);
  try {
    // 真机复现过「一粒能用、两粒失效」的错觉：实际是卡片到达时机不同，不是胶囊数量。
    const single = { ...CARD, options: [CARD.options[0]] };
    const fiber = hooks.mount(plugin.card, propsOf(plugin, view()));
    hooks.update(fiber, propsOf(plugin, view({ cards: { [String(TURN)]: single } })));

    assert.equal(pressPrimaryEnter(plugin).consumed, true);
    assert.equal(actCalls(plugin).length, 1);
    assert.deepEqual(actCalls(plugin)[0].payload.args.request.index, 0);
    hooks.flush();
    hooks.unmount(fiber);
  } finally {
    plugin.restore();
  }
});

test("小键盘回车（NumpadEnter）与主键盘回车同等对待", async () => {
  const hooks = createHooks();
  const plugin = bootPlugin(hooks);
  try {
    const fiber = hooks.mount(plugin.card, propsOf(plugin, view()));
    hooks.update(fiber, propsOf(plugin, view({ cards: { [String(TURN)]: CARD } })));

    // 外接键盘上小键盘回车的 code 是 NumpadEnter，语义与 Enter 相同。
    assert.equal(pressPrimaryEnter(plugin, "NumpadEnter").consumed, true);
    assert.equal(actCalls(plugin).length, 1);
    hooks.flush();
    hooks.unmount(fiber);
  } finally {
    plugin.restore();
  }
});

test("输入框有草稿时 ⌘↵ 透传（不抢宿主的 Queue/Steer）", async () => {
  const hooks = createHooks();
  const plugin = bootPlugin(hooks);
  try {
    const projection = view({ cards: { [String(TURN)]: CARD } });
    const fiber = hooks.mount(plugin.card, propsOf(plugin, projection, { draft: "我自己在写" }));
    const press = pressPrimaryEnter(plugin);
    assert.equal(press.consumed, false);
    assert.equal(actCalls(plugin).length, 0);
    hooks.unmount(fiber);
  } finally {
    plugin.restore();
  }
});

test("被抑制的候选揭示后才接管 ⌘↵", async () => {
  const hooks = createHooks();
  const plugin = bootPlugin(hooks);
  try {
    const hidden = { ...CARD, shown: false };
    const fiber = hooks.mount(
      plugin.card,
      propsOf(plugin, view({ cards: { [String(TURN)]: hidden } })),
    );
    assert.equal(pressPrimaryEnter(plugin).consumed, false, "候选没揭示时不能接管");

    hooks.update(
      fiber,
      propsOf(
        plugin,
        view({ cards: { [String(TURN)]: hidden }, reveals: { [String(TURN)]: true } }),
      ),
    );
    assert.equal(pressPrimaryEnter(plugin).consumed, true);
    assert.equal(actCalls(plugin).length, 1);
    hooks.flush();
    hooks.unmount(fiber);
  } finally {
    plugin.restore();
  }
});

test("已决策的卡不再接管 ⌘↵", async () => {
  const hooks = createHooks();
  const plugin = bootPlugin(hooks);
  try {
    const projection = view({
      cards: { [String(TURN)]: CARD },
      decisions: { [String(TURN)]: { index: 0, phase: "sent" } },
    });
    const fiber = hooks.mount(plugin.card, propsOf(plugin, projection));
    assert.equal(pressPrimaryEnter(plugin).consumed, false);
    assert.equal(actCalls(plugin).length, 0);
    hooks.unmount(fiber);
  } finally {
    plugin.restore();
  }
});
