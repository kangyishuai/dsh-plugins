// @ts-check
// 发版后真机复审 O1 / O3 / O4 的 client 回归。
//
// 这三条都是「用户看得见」的缺陷：
//   O1 列表页删除项目后，回收站区块还显示「空的」，整页刷新才对；
//   O3 Routine 删除没有确认框（会撤掉宿主定时任务并丢历史，ADR 0002 要求的破坏性确认缺失）；
//   O4 Routine 创建成功后表单不清空，用户很容易再点一次建出重复任务。
//
// 做法：用迷你 hooks 运行时驱动**真实 client.js** 里导出的组件/纯函数，
// 不复制实现、不 mock 业务逻辑；渲染树直接断言 data-* 锚点与回调用途。
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createHooks, loadClientModule } from "../../../scripts/lib/client-test-runtime.mjs";
import { readClientHalfSource } from "./lib-client-half-source.mjs";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "client.js");
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------------ */
/* 迷你 hooks 运行时与「真执行 client 源码」的装载器：统一在 scripts/lib/client-test-runtime.mjs，
 * 不要在测试里再抄一份（原来 6 个测试文件各有一份、已经漂了）。 */
/** 载入真实 client 源码，拿到 exports.__test。 @param {any} hooks */
function loadClient(hooks) {
  return loadClientModule(CLIENT, hooks);
}

/**
 * 用真实中文词典做 t()，只做 {name} 插值（与宿主 locale.register 行为一致）。
 * @param {any} api
 */
function makeT(api) {
  /** @type {Record<string, string>} */
  const dict = api.zh;
  return (/** @type {string} */ key, /** @type {Record<string, unknown>} */ values) => {
    let value = dict[key] ?? key;
    if (values === undefined) return value;
    value = value.replace(
      /\{(\w+)\}/gu,
      (/** @type {string} */ _whole, /** @type {string} */ name) =>
        Object.hasOwn(values, name) ? String(values[name]) : _whole,
    );
    return value;
  };
}

/* ------------------------------------------------------------------ */
/* O3：Routine 删除确认框                                              */
/* ------------------------------------------------------------------ */

test("O3：删除影响面一行包含名字/频率/宿主任务/投递状态/不可恢复性", () => {
  const hooks = createHooks();
  const { api, browser } = loadClient(hooks);
  try {
    const t = makeT(api);
    const active = api.routineDeleteImpact(
      {
        id: "r1",
        name: "每日巡检",
        frequency: "daily",
        scheduleId: "sched-1",
        status: { status: "active" },
      },
      t,
    );
    assert.equal(
      active,
      "每日巡检 · 每天 · 宿主任务 sched-1 · 正在自动投递 · 删除后不可恢复（宿主任务与历史一起移除，审计保留）",
    );
    // 暂停 / 手动档：不能声称「正在自动投递」。
    const paused = api.routineDeleteImpact(
      {
        id: "r2",
        name: "周报",
        frequency: "weekly",
        scheduleId: "sched-2",
        status: { status: "paused" },
      },
      t,
    );
    assert.match(paused, /每周/u);
    assert.match(paused, /不会自动投递/u);
    assert.doesNotMatch(paused, /正在自动投递/u);
    const manual = api.routineDeleteImpact(
      { id: "r3", frequency: "manual", scheduleId: "", hostStatus: "manual" },
      t,
    );
    // 没有名字时回退 id（不会渲染 "undefined"）
    assert.match(manual, /r3/u);
    assert.match(manual, /手动档（无宿主定时任务）/u);
    assert.match(manual, /不会自动投递/u);
    // 手动档没有宿主任务：措辞不能写「宿主任务与历史一起移除」。
    assert.match(manual, /本地记录与历史一起移除/u);
    assert.doesNotMatch(manual, /宿主任务与历史一起移除/u);
  } finally {
    browser.restore();
  }
});

test("O3：确认框结构、默认聚焦标记与取消/确认回传", () => {
  const hooks = createHooks();
  const { api, browser } = loadClient(hooks);
  try {
    const t = makeT(api);
    /** @type {string[]} */
    const events = [];
    const routine = {
      id: "r1",
      name: "每日巡检",
      frequency: "daily",
      scheduleId: "sched-1",
      status: { status: "active" },
    };
    const tree = api.RoutineDeleteDialog({
      t,
      routine,
      busy: false,
      error: "",
      onCancel: () => events.push("cancel"),
      onConfirm: () => events.push("confirm"),
    });
    const found = collect(tree);
    const dialog = found.find(
      (node) => node.props["data-projects-routine-delete-dialog"] !== undefined,
    );
    assert.ok(dialog, "缺少 [data-projects-routine-delete-dialog] 锚点");
    assert.equal(dialog.props.role, "alertdialog");
    assert.equal(dialog.props["aria-modal"], "true");
    const impact = found.find(
      (node) => node.props["data-projects-routine-delete-impact"] !== undefined,
    );
    assert.ok(impact, "缺少一行影响面");
    assert.equal(String(impact.props.children[0]), api.routineDeleteImpact(routine, t));
    const cancel = found.find(
      (node) => node.props["data-projects-routine-delete-cancel"] !== undefined,
    );
    const confirm = found.find(
      (node) => node.props["data-projects-routine-delete-confirm"] !== undefined,
    );
    assert.ok(cancel, "缺少取消按钮");
    assert.ok(confirm, "缺少确认按钮");
    // ADR 0002 §破坏性确认：主按钮默认聚焦（data-modal-autofocus 由 useModalLayer 读取）
    assert.ok(
      confirm.props["data-modal-autofocus"] !== undefined,
      "确认按钮必须带 data-modal-autofocus",
    );
    assert.equal(confirm.props.disabled, false);
    cancel.props.onClick();
    confirm.props.onClick();
    assert.deepEqual(events, ["cancel", "confirm"]);

    // 忙碌态：两个按钮都禁用，主按钮显示「正在删除…」；失败原因就地显示，不吞掉。
    const busyTree = api.RoutineDeleteDialog({
      t,
      routine,
      busy: true,
      error: "schedule/delete-failed",
      onCancel: () => {},
      onConfirm: () => {},
    });
    const busyFound = collect(busyTree);
    const busyConfirm = busyFound.find(
      (node) => node.props["data-projects-routine-delete-confirm"] !== undefined,
    );
    assert.equal(busyConfirm.props.disabled, true);
    assert.equal(String(busyConfirm.props.children[0]), "正在删除…");
    assert.ok(
      busyFound.some((node) => node.props["data-projects-routine-delete-error"] !== undefined),
      "失败原因必须显示在确认框里",
    );
  } finally {
    browser.restore();
  }
});

/**
 * 把 createElement 树拍平成元素列表（用于锚点断言）。
 * @param {any} node
 * @param {any[]} [out]
 * @returns {any[]}
 */
function collect(node, out = []) {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) collect(child, out);
    return out;
  }
  if (!("props" in node)) return out;
  out.push(node);
  if (Array.isArray(node.props.children)) collect(node.props.children, out);
  else if (node.props.children !== undefined) collect(node.props.children, out);
  return out;
}

/* ------------------------------------------------------------------ */
/* O1：列表页删除项目后回收站即时重载                                   */
/* ------------------------------------------------------------------ */

test("O1：回收站区块在 reloadToken 变化时复用 load 路径重新拉取", async () => {
  const hooks = createHooks();
  const { api, browser } = loadClient(hooks);
  try {
    const t = makeT(api);
    /** @type {any[]} */
    const rpcCalls = [];
    const fakeApi = {
      ctx: {
        connection: {
          rpc: {
            /** @param {string} _channel @param {string} method */
            call: (_channel, method) => {
              rpcCalls.push(method);
              return Promise.resolve({
                ok: true,
                value: { entries: [{ entryId: "e1" }, { entryId: "e2" }] },
              });
            },
          },
        },
      },
    };
    const fiber = hooks.mount(api.PanelTrash, {
      api: fakeApi,
      t,
      onChanged: () => {},
      reloadToken: 0,
    });
    await sleep(10);
    hooks.flush();
    assert.equal(rpcCalls.length, 1, "挂载时应加载一次回收站");
    const rendered = collect(fiber.element);
    const rowCount = rendered.filter(
      (node) => node.props["data-projects-trash-row"] !== undefined,
    ).length;
    assert.equal(rowCount, 2, "应渲染两条回收站条目");

    // 删除项目后父级 bump epoch：回收站必须重拉，而不是继续显示旧快照。
    hooks.update(fiber, { ...fiber.props, reloadToken: 1 });
    await sleep(10);
    hooks.flush();
    assert.equal(rpcCalls.length, 2, "reloadToken 变化后应再次调用 listTrash");
  } finally {
    browser.restore();
  }
});

test("O1：删除项目成功后 bump trash epoch（源码接线守卫）", () => {
  const source = readClientHalfSource();
  // 列表行删除成功分支必须 bump epoch —— 只刷新项目列表不会更新回收站。
  const rowDelete = source.slice(
    source.indexOf("var confirmRowDelete = useCallback"),
    source.indexOf("var submitCreate = useCallback"),
  );
  assert.match(rowDelete, /setTrashEpoch\(/u, "confirmRowDelete 成功后必须 bump trash epoch");
  // 回收站组件从父级拿到 reloadToken，并把它放进 effect 依赖。
  assert.match(source, /reloadToken: trashEpoch/u, "PanelTrash 必须收到 reloadToken");
  // PanelTrash 可能住在 client.js 或某个 chunk 里（ADR 0030）：直接在**合成源码**里找它的
  // effect 依赖，不再用「两个函数名之间切片」——那种写法在组件搬家后会静默切出错的范围。
  const trashAt = source.indexOf("function PanelTrash");
  assert.ok(trashAt >= 0, "找不到 PanelTrash");
  assert.match(
    source.slice(trashAt, trashAt + 4000),
    /\[load, reloadToken\]/u,
    "PanelTrash 的加载 effect 必须依赖 reloadToken",
  );
});

/* ------------------------------------------------------------------ */
/* O4：创建成功后清空表单，失败保留输入                                 */
/* ------------------------------------------------------------------ */

test("O4：默认草稿 + 成功清空 / 失败保留", () => {
  const hooks = createHooks();
  const { api, browser } = loadClient(hooks);
  try {
    const fresh = api.defaultRoutineDraft();
    assert.equal(fresh.name, "");
    assert.equal(fresh.instructions, "");
    assert.equal(fresh.frequency, "daily");
    assert.equal(fresh.time, "09:00");
    const filled = {
      ...fresh,
      name: "每日巡检",
      instructions: "检查昨天的构建",
      frequency: "weekly",
      time: "10:30",
      weekday: 3,
      dayOfMonth: 9,
    };
    // 成功：名字/指令清空，频率/时间回默认值。
    assert.deepEqual(api.routineDraftAfterCreate(filled, { ok: true }), fresh);
    // 失败：原样保留，用户不用重填。
    assert.equal(api.routineDraftAfterCreate(filled, { ok: false }).name, "每日巡检");
    assert.equal(api.routineDraftAfterCreate(filled, { ok: false }).frequency, "weekly");
    // 无结果（null/undefined）：注释承诺「失败 / 无结果保留输入」，实现必须一致。
    assert.equal(api.routineDraftAfterCreate(filled, null).name, "每日巡检");
    assert.equal(api.routineDraftAfterCreate(filled, undefined).instructions, "检查昨天的构建");
    assert.equal(api.routineDraftAfterCreate(filled, undefined).frequency, "weekly");
  } finally {
    browser.restore();
  }
});

test("O4：创建 handler 在成功后应用重置（源码接线守卫）", () => {
  const source = readClientHalfSource();
  const createHandler = source.slice(
    source.indexOf('"data-projects-routine-create"'),
    source.indexOf('"data-projects-routine-message"'),
  );
  assert.match(createHandler, /createRoutine/u);
  assert.match(createHandler, /routineDraftAfterCreate\(/u, "创建成功路径必须重置草稿");
  // 删除按钮只开确认框，不再直接调 RPC。
  const deleteButton = source.slice(
    source.indexOf('"data-projects-routine-delete": routine.id'),
    source.indexOf('"data-projects-routine-delete": routine.id') + 400,
  );
  assert.match(deleteButton, /setDeleteTarget\(/u);
  assert.doesNotMatch(deleteButton, /deleteRoutine\(/u, "删除按钮不能直接删，必须先确认");
});

/* ------------------------------------------------------------------ */
/* B1（复审阻塞）：创建 Routine 期间按钮必须显示「正在创建…」            */
/* ------------------------------------------------------------------ */

test("B1：创建 routine 时按钮文案是「正在创建…」（busy 用稳定 key，显示与判等分离）", async () => {
  const hooks = createHooks();
  const { api, browser } = loadClient(hooks);
  /** @type {any} */
  let fiber = null;
  try {
    const t = makeT(api);
    // createRoutine 一直 pending：把「创建中」这一帧钉住，便于断言文案。
    const pending = new Promise(() => {});
    const fakeApi = {
      ctx: {
        connection: {
          rpc: {
            /** @param {string} _channel @param {string} method */
            call: (_channel, method) => {
              if (method === "projects/routinesView") {
                return Promise.resolve({
                  ok: true,
                  value: {
                    available: true,
                    routines: [],
                    costHint: "",
                    timeZone: "Asia/Shanghai",
                    projectDir: "/tmp/p1",
                  },
                });
              }
              if (method === "projects/createRoutine") return pending;
              return Promise.resolve({ ok: true, value: null });
            },
          },
        },
      },
    };
    fiber = hooks.mount(api.RoutinesView, {
      api: fakeApi,
      t,
      project: { id: "p1" },
    });
    await sleep(10);
    hooks.flush();
    /** @returns {any} */
    const createButton = () =>
      collect(fiber.element).find(
        (node) => node.props && node.props["data-projects-routine-create"] !== undefined,
      );
    const idle = createButton();
    assert.ok(idle, "找不到创建按钮");
    assert.equal(String(idle.props.children), "创建");
    assert.equal(idle.props.disabled, false);

    idle.props.onClick();
    await sleep(10);
    hooks.flush();
    const busy = createButton();
    assert.ok(busy, "点击后创建按钮消失");
    // B1 回归点：以前 busy 里塞本地化文本、判等仍用 "create"，这里会一直是「创建」。
    assert.equal(
      String(busy.props.children),
      "正在创建…",
      "创建期间按钮文案必须是 routines.creating（不是一直「创建」）",
    );
    assert.equal(busy.props.disabled, true, "创建期间按钮必须 disabled");
  } finally {
    // 断言失败也要清 interval，否则 test runner 会挂着等定时器。
    if (fiber !== null) hooks.unmount(fiber);
    browser.restore();
  }
});

/* ------------------------------------------------------------------ */
/* O3 复审补充：busy 时忽略 Esc（框不能关着但删除继续）                  */
/* ------------------------------------------------------------------ */

test("O3：busy 时不允许关闭确认框（Esc 与取消按钮行为一致）", () => {
  const hooks = createHooks();
  const { api, browser } = loadClient(hooks);
  try {
    assert.equal(api.routineDeleteCloseAllowed(null), true);
    assert.equal(api.routineDeleteCloseAllowed({ busy: false }), true);
    assert.equal(api.routineDeleteCloseAllowed({ busy: true }), false);
    // 接线：onClose 经过这个守卫（源码守卫；真实 Esc 由 useModalLayer 统一接管）。
    const source = readClientHalfSource();
    const layer = source.slice(
      source.indexOf('selector: "[data-projects-routine-delete-dialog]"'),
      source.indexOf('selector: "[data-projects-routine-delete-dialog]"') + 400,
    );
    assert.match(layer, /routineDeleteCloseAllowed\(deleteTarget\)/u);
  } finally {
    browser.restore();
  }
});
