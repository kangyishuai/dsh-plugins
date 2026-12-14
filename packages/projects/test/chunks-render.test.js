// @ts-check
// client 半各 chunk 的**渲染结构回归网**（ADR 0030）。
//
// 为什么需要：`client.js` 拆成 8 片 chunk 后，组件都变成了「工厂 + deps 注入」的形态，
// 于是可以脱离宿主直接挂载 —— 这给了我们一层过去没有的保障：**改依赖接线不会悄悄毁掉渲染**。
// 每个 chunk 一条用例，锁「渲染不抛错 + `data-projects-*` 锚点集合」；
// 不比对样式与文案（那些由 `client-ui.test.js`、locale 守卫与真机覆盖）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  createHooks,
  installBrowserGlobals,
  serializeElement,
} from "../../../scripts/lib/client-test-runtime.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, "..", "lib");

/** 一次性装好「浏览器 + hooks + 通用桩」，供每个 chunk 复用。 */
function makeHarness() {
  const hooks = createHooks();
  const browser = installBrowserGlobals();
  const h = hooks.React.createElement;
  /** 任何 `styles.x` 都返回空对象；任何 `T.x` 都返回颜色串。 */
  const styles = new Proxy({}, { get: () => ({}) });
  const T = new Proxy({}, { get: () => "#000" });
  /** `t()` 返回键名（便于断言「文案走 locale」，也避免中文混进快照）。 */
  const text = (/** @type {any} */ _t, /** @type {string} */ key, /** @type {any} */ params) =>
    params ? `${key}(${Object.keys(params).join(",")})` : key;
  /** 同步 thenable：client 的调用风格是 `call(...).then(ok, err)`，这里只需要不抛错。 */
  const thenable = (/** @type {any} */ value) => {
    /** @type {any} */
    const t = {
      // biome-ignore lint/suspicious/noThenProperty: 测试桩，模拟同步 thenable（见上）
      then: (/** @type {any} */ ok) => {
        if (typeof ok === "function") ok(value);
        return t;
      },
      catch: () => t,
    };
    return t;
  };
  const call = () => thenable({ ok: true });
  const base = {
    h,
    React: hooks.React,
    useState: hooks.React.useState,
    useEffect: hooks.React.useEffect,
    useCallback: hooks.React.useCallback,
    useRef: hooks.React.useRef,
    text,
    call,
    styles,
    T,
  };

  /**
   * 加载一个 chunk，并返回它的工厂产物（组件或组件表）。
   * @param {string} file 例如 `client.misc.js`
   * @param {string} id chunk 的注册 id
   * @param {Record<string, any>} deps 该 chunk 额外需要的依赖
   */
  function loadChunk(file, id, deps) {
    new Function(readFileSync(join(LIB, file), "utf8"))();
    const definition = /** @type {any} */ (browser.definitionOf(id));
    assert.ok(definition, `chunk ${file} 必须向 __ModuleLoader__ 注册`);
    return definition.factory()({ ...base, ...deps });
  }

  /** 收集渲染树里所有 `data-projects-*` 锚点（不含 `data-modal-autofocus` 等通用锚点）。 */
  function anchorsOf(/** @type {any} */ node) {
    /** @type {Set<string>} */
    const anchors = new Set();
    /** @param {any} current */
    const walk = (current) => {
      if (current === null || current === undefined) return;
      if (Array.isArray(current)) {
        for (const child of current) walk(child);
        return;
      }
      if (typeof current !== "object") return;
      for (const key of Object.keys(current.props ?? {})) {
        if (key.startsWith("data-projects-")) anchors.add(key);
      }
      walk(current.children ?? current.props?.children);
    };
    walk(serializeElement(node));
    return [...anchors].sort();
  }

  /** 挂载组件，返回它渲染出的锚点集合。 */
  function mountAnchors(/** @type {any} */ component, /** @type {any} */ props) {
    const fiber = hooks.mount(component, props);
    hooks.flush();
    const anchors = anchorsOf(fiber.element ?? fiber);
    hooks.unmount(fiber);
    return anchors;
  }

  return { hooks, loadChunk, mountAnchors, restore: () => browser.restore() };
}

test("chunk 渲染：client.settings-card（项目设置卡）", () => {
  const harness = makeHarness();
  try {
    const B3ContextCard = harness.loadChunk(
      "client.settings-card.js",
      "@kangyishuai/dsh-projects/client.settings-card.js",
      { rowGap6: {}, rowGap8: {}, stackColumn6: {}, baseName: () => "dir" },
    );
    const anchors = harness.mountAnchors(B3ContextCard, {
      api: { ctx: {} },
      t: (/** @type {string} */ key) => key,
      activePane: "",
      project: { id: "p", dirs: [] },
      onAddDir: () => {},
      fragments: [],
      entries: [],
      onChanged: () => {},
    });
    assert.equal(anchors.length > 10, true, "设置卡应渲染出多个锚点");
    for (const anchor of ["data-projects-b3-card", "data-projects-folder-auth"]) {
      assert.ok(anchors.includes(anchor), `缺少锚点 ${anchor}`);
    }
  } finally {
    harness.restore();
  }
});

test("chunk 渲染：client.memory（记忆面板 / 碎片列表）", () => {
  const harness = makeHarness();
  try {
    const { MemoryFragments, MemoryPane } = harness.loadChunk(
      "client.memory.js",
      "@kangyishuai/dsh-projects/client.memory.js",
      { isImeConfirmKey: () => false },
    );
    const pane = harness.mountAnchors(MemoryPane, {
      api: { ctx: {} },
      t: (/** @type {string} */ key) => key,
      projectId: "p",
      content: {},
      mem: {},
      setMem: () => {},
      load: () => {},
      saveInstructions: () => {},
      appendMemoryLine: () => {},
    });
    for (const anchor of ["data-projects-memory", "data-projects-memory-index"]) {
      assert.ok(pane.includes(anchor), `MemoryPane 缺少锚点 ${anchor}`);
    }
    const fragments = harness.mountAnchors(MemoryFragments, {
      api: { ctx: {} },
      t: (/** @type {string} */ key) => key,
      projectId: "p",
      content: {},
      onChanged: () => {},
    });
    assert.ok(
      fragments.includes("data-projects-fragments"),
      "MemoryFragments 缺少 data-projects-fragments",
    );
  } finally {
    harness.restore();
  }
});

test("chunk 渲染：client.misc（产物查看器 / 回收站 / 提醒 / 重命名 / 通知）", () => {
  const harness = makeHarness();
  try {
    const misc = harness.loadChunk("client.misc.js", "@kangyishuai/dsh-projects/client.misc.js", {
      Z: {},
      menuItemProps: {},
      parseArtifactBlocks: () => [],
      renderArtifactBlocks: () => null,
      smallButton: {},
      stackColumn6: {},
      summarize: () => ({}),
      useModalLayer: () => {},
      diffAttention: () => [],
    });
    const base = { api: { ctx: {} }, t: (/** @type {string} */ key) => key };
    assert.deepEqual(
      harness.mountAnchors(misc.PanelTrash, { ...base, reloadToken: 0, onChanged: () => {} }),
      ["data-projects-trash"],
    );
    assert.deepEqual(
      harness.mountAnchors(misc.ArtifactViewer, {
        ...base,
        artifact: { id: "a1", kind: "text" },
        onClose: () => {},
      }),
      [
        "data-projects-artifact-dialog",
        "data-projects-artifact-viewer",
        "data-projects-artifact-viewer-close",
      ],
    );
    assert.deepEqual(
      harness.mountAnchors(misc.ThreadRename, {
        ...base,
        row: { sessionId: "s" },
        onDone: () => {},
      }),
      ["data-projects-thread-rename", "data-projects-thread-rename-row"],
    );
    assert.deepEqual(harness.mountAnchors(misc.ProjectsNotifier, base), ["data-projects-notifier"]);
    const reminders = harness.mountAnchors(misc.RemindersPanel, { ...base, project: { id: "p" } });
    assert.ok(
      reminders.includes("data-projects-reminders"),
      "RemindersPanel 缺少 data-projects-reminders",
    );
  } finally {
    harness.restore();
  }
});

test("chunk 渲染：client.panel（侧栏主面板）", () => {
  const harness = makeHarness();
  try {
    const ProjectsPanel = harness.loadChunk(
      "client.panel.js",
      "@kangyishuai/dsh-projects/client.panel.js",
      {
        useModalLayer: () => {},
        baseName: () => "dir",
        isSafeDirPath: () => true,
        MAX_CONTEXT_DIRS: 10,
        relativeLabel: () => "now",
        menuItemStyle: {},
        menuItemProps: {},
        rowGap8: {},
        uiIcon: () => null,
        filterProjects: (/** @type {any[]} */ list) => list,
        sortProjects: (/** @type {any[]} */ list) => list,
        ensureNewProjectModal: () => null,
        getPanelTrash: () => null,
        ProjectDetailSafe: () => null,
        Popover: () => null,
        ToastStack: () => null,
        FirstRunGuide: () => null,
      },
    );
    const anchors = harness.mountAnchors(ProjectsPanel, {
      api: { ctx: {} },
      t: (/** @type {string} */ key) => key,
    });
    for (const anchor of ["data-projects-panel", "data-projects-list", "data-projects-search"]) {
      assert.ok(anchors.includes(anchor), `主面板缺少锚点 ${anchor}`);
    }
  } finally {
    harness.restore();
  }
});

test("chunk 渲染：client.views（库视图 / 例程视图）", () => {
  const harness = makeHarness();
  try {
    const views = harness.loadChunk(
      "client.views.js",
      "@kangyishuai/dsh-projects/client.views.js",
      {
        getArtifactViewer: () => null,
        getRemindersPanel: () => null,
        baseName: () => "dir",
        defaultRoutineDraft: () => ({}),
        formatBytes: () => "0 B",
        formatWhen: () => "now",
        isImeConfirmKey: () => false,
        libraryFilesPartialNote: () => "",
        routineDeleteCloseAllowed: () => true,
        RoutineDeleteDialog: () => null,
        routineDraftAfterCreate: () => ({}),
        smallButton: {},
        stackColumn6: {},
        useModalLayer: () => {},
        artifactCardFor: () => null,
      },
    );
    const base = {
      api: { ctx: {} },
      t: (/** @type {string} */ key) => key,
      project: { id: "p" },
      onChanged: () => {},
    };
    const library = harness.mountAnchors(views.LibraryView, { ...base, library: {} });
    for (const anchor of ["data-projects-library", "data-projects-library-search"]) {
      assert.ok(library.includes(anchor), `库视图缺少锚点 ${anchor}`);
    }
    const routines = harness.mountAnchors(views.RoutinesView, base);
    for (const anchor of ["data-projects-routines", "data-projects-routine-name"]) {
      assert.ok(routines.includes(anchor), `例程视图缺少锚点 ${anchor}`);
    }
  } finally {
    harness.restore();
  }
});

test("chunk 渲染：client.project-body（详情页 tab 内容）", () => {
  const harness = makeHarness();
  try {
    const projectBody = harness.loadChunk(
      "client.project-body.js",
      "@kangyishuai/dsh-projects/client.project-body.js",
      {},
    );
    // 这一块依赖几乎全是「这一帧的局部量」，最值得锁的是**它按 tab 分发是否正确**：
    // 同一个 ctx 只换 `tab`，渲染出的锚点必须跟着变（这也是 Stage 4b 搬迁时最容易错的地方）。
    /** @type {Record<string, any>} */
    const baseCtx = {
      api: { ctx: {} },
      data: { loading: false, error: "", progress: null, content: {}, threads: {}, library: {} },
      project: { id: "p", dirs: [], policy: {} },
      t: (/** @type {string} */ key) => key,
      colorScheme: {},
      text: (/** @type {any} */ _t, /** @type {string} */ key) => key,
      threadRowView: () => null,
      ensureViews: () => null, // 下面会被 spy 覆盖
      ensureMisc: () => null,
    };
    for (const name of [
      "carousel",
      "chipButton",
      "cleanThreadTitle",
      "collapseAllGroups",
      "collapsedGroups",
      "deleteView",
      "filter",
      "groupHover",
      "groupLabel",
      "groupMenu",
      "load",
      "menuItemProps",
      "moveCarousel",
      "panelQuery",
      "Popover",
      "rowGap8",
      "saveView",
      "setFilter",
      "setGroupCollapsed",
      "setGroupHover",
      "setGroupMenu",
      "setPanelQuery",
      "setTab",
      "setViewName",
      "toggleVisibleView",
      "uiIcon",
      "viewName",
      "views",
      "visibleTabs",
    ]) {
      baseCtx[name] = () => null;
    }
    baseCtx.panelQuery = "";
    baseCtx.viewName = "";
    /** 每次渲染时记录「是否请求了 views chunk 的委托」。 */
    const renderTab = (/** @type {string} */ tab) => {
      let viewRequests = 0;
      const ctx = {
        ...baseCtx,
        tab,
        ensureViews: () => {
          viewRequests += 1;
          return null;
        },
      };
      const anchors = harness.mountAnchors(() => projectBody(ctx), {});
      return { anchors, viewRequests };
    };

    const threads = renderTab("threads");
    assert.ok(
      threads.anchors.includes("data-projects-threads") ||
        threads.anchors.includes("data-projects-threads-empty"),
      `线程页签应渲染线程列表或空态，实际：${JSON.stringify(threads.anchors)}`,
    );
    assert.equal(threads.viewRequests, 0, "线程页签不应该去请求库/例程 chunk");

    // 库 / 例程 / 视图三个页签都是**委托**给 `client.views` chunk 的：桩环境里没有那些组件，
    // 所以断言「确实发起了委托」，而不是「渲染出了锚点」——前者才是这段分发逻辑的职责。
    // 库 / 例程两个页签委托给 `client.views` chunk；`views` 页签自己渲染（不借 chunk）。
    for (const tab of ["library", "routines"]) {
      const { viewRequests } = renderTab(tab);
      assert.ok(viewRequests > 0, `页签 ${tab} 应委托给 views chunk`);
    }
    const viewsTab = renderTab("views");
    assert.equal(viewsTab.viewRequests, 0, "视图页签由本 chunk 自己渲染");
    assert.ok(
      viewsTab.anchors.length > 0,
      `视图页签应渲染出内容，实际：${JSON.stringify(viewsTab.anchors)}`,
    );
  } finally {
    harness.restore();
  }
});

test("chunk 渲染：client.artifact-view（块解析 / 块渲染 / 缩略卡 / 进度环）", () => {
  const harness = makeHarness();
  try {
    const view = harness.loadChunk(
      "client.artifact-view.js",
      "@kangyishuai/dsh-projects/client.artifact-view.js",
      {
        T: {
          text: "text",
          border: "border",
          borderSoft: "borderSoft",
          dim: "dim",
          bg: "bg",
          accentText: "accent",
        },
        styles: { meta: { color: "meta" }, error: { color: "error" } },
        formatWhen: () => "刚刚",
        text: (/** @type {any} */ _t, /** @type {any} */ key) => key,
        inlineRowGap4: {},
        uiIcon: () => null,
      },
    );
    const blocks = view.parseArtifactBlocks("# 标题\n\n正文");
    assert.ok(blocks.length >= 2, "Markdown 块应至少解析出标题与正文");
    const rendered = view.renderArtifactBlocks(blocks);
    assert.ok(rendered !== null, "块渲染应返回元素树");
    const ring = view.stepRing(2, 4);
    assert.ok(ring !== null && ring.props["data-projects-step-ring"] === "2/4", "进度环结构不变");
    const card = view.artifactCardFor(
      (/** @type {any} */ _key, /** @type {any} */ name) => name,
      { id: "a1", title: "示例", kind: "html", versions: 2, updatedAt: Date.now() },
      true,
      "card",
      () => {},
    );
    assert.ok(card !== null, "缩略卡应可渲染");
  } finally {
    harness.restore();
  }
});

test("chunk 渲染：client.b3-views（归属菜单 / 例程删除 / 权限卡 / 危险开关）", () => {
  const harness = makeHarness();
  try {
    const b3 = harness.loadChunk(
      "client.b3-views.js",
      "@kangyishuai/dsh-projects/client.b3-views.js",
      {
        DANGER_KEYS: ["forcePushOwnBranch", "autoMerge"],
        smallButton: {},
        getInteraction: () => ({ routineDeleteImpact: () => "影响面" }),
        isInteractionReady: () => true,
      },
    );
    assert.equal(b3.summarize([]).failed, 0);
    const summary = b3.summarize([
      { kind: "failed" },
      { kind: "waiting-user" },
      { kind: "completed" },
    ]);
    assert.deepEqual(summary, { failed: 1, waiting: 1, completed: 1 });
    const draft = b3.defaultRoutineDraft();
    assert.equal(draft.frequency, "daily");
    assert.equal(b3.routineDraftAfterCreate(draft, { ok: false }), draft);
    assert.deepEqual(b3.routineDraftAfterCreate(draft, { ok: true }), b3.defaultRoutineDraft());
    assert.equal(b3.routineDeleteCloseAllowed(null), true);
    assert.equal(b3.routineDeleteCloseAllowed({ busy: true }), false);

    const dialogAnchors = harness.mountAnchors(b3.RoutineDeleteDialog, {
      t: (/** @type {string} */ key) => key,
      routine: { name: "nightly", frequency: "daily" },
      busy: false,
      error: "",
      onCancel: () => {},
      onConfirm: () => {},
    });
    assert.ok(
      dialogAnchors.includes("data-projects-routine-delete-dialog"),
      dialogAnchors.join(","),
    );

    const dangerAnchors = harness.mountAnchors(b3.DangerSwitches, {
      t: (/** @type {string} */ key) => key,
      policy: { danger: {} },
      onChange: () => {},
    });
    assert.ok(dangerAnchors.includes("data-projects-policy-danger"), dangerAnchors.join(","));
  } finally {
    harness.restore();
  }
});

test("Overview 收到宿主折叠偏好时初始化一次，刷新不覆盖用户刚做的选择", () => {
  const { hooks, loadChunk, restore } = makeHarness();
  try {
    const render = loadChunk(
      "client.detail-overview.js",
      "@kangyishuai/dsh-projects/client.detail-overview.js",
      {
        call: async () => ({}),
      },
    );
    const input = {
      project: { id: "p1" },
      props: { project: {} },
      api: { ctx: {} },
      data: {},
      content: {},
      draft: "",
      gridRef: { current: null },
      useModalLayer: () => {},
      t: (/** @type {string} */ key) => key,
      setPinnedLocal: () => {},
      setMenuOpen: () => {},
      setThreadAction: () => {},
    };
    const loaded = { ...input, data: { ui: { collapsedGroups: { working: true } } } };
    const fiber = hooks.mount(render, input, { expand: false });
    try {
      hooks.update(fiber, loaded);
      assert.deepEqual(fiber.element.collapsedGroups, { working: true });
      fiber.element.setGroupCollapsed("working", false);
      hooks.update(fiber, { ...loaded, data: { ui: { collapsedGroups: { working: true } } } });
      assert.deepEqual(fiber.element.collapsedGroups, {});
    } finally {
      hooks.unmount(fiber);
    }
  } finally {
    restore();
  }
});
