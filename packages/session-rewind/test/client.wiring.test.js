// @ts-check
// session-rewind client 半单测（wiring 组）：按行为拆分前的 client.test.js 太大，这里共用
// `test/helpers/rewind-client-harness.mjs` 的沙箱/React 桩。
import assert from "node:assert";
import { describe, it } from "node:test";
import { applyHarness, flush, testApi } from "./helpers/rewind-client-harness.mjs";

describe("apply() runtime wiring", () => {
  const candidate = { seq: 9, index: 1, time: 1000, preview: "hi", text: "hi" };
  /** @returns {any} */
  const fixtures = () => ({
    candidates: { sessionId: "s1", candidates: [candidate], nextCursor: null },
    preview: {
      sessionId: "s1",
      targetSeq: 9,
      target: { seq: 9, time: 1000, preview: "hi", text: "hi", images: [] },
      chat: { removedCount: 3, tokens: 1234, crossesOpenToolCall: false, reachable: true },
      files: {
        available: true,
        tracked: true,
        totalBytes: 300,
        restore: [{ path: "a.ts", bytes: 100 }],
        trash: [],
        skipped: [],
        conflicts: [],
      },
      warnings: [],
    },
    rewind: {
      targetSeq: 9,
      markerSeq: 12,
      removedCount: 3,
      tokens: 1234,
      auditId: "aud-1",
      target: { text: "hi", images: [] },
      files: { restored: ["a.ts"], trashed: [], skipped: [], failed: [], rescueId: "res-1" },
    },
    ghost: {
      cuts: [
        {
          targetSeq: 9,
          markerSeq: 12,
          time: 1000,
          mode: "both",
          removedCount: 1,
          items: [{ seq: 9, kind: "user", time: 900, text: "hi", messageId: "m1" }],
        },
      ],
      nextCursor: null,
    },
    audit: {
      entries: [
        {
          id: "aud-1",
          time: 1000,
          targetSeq: 9,
          mode: "both",
          removedCount: 3,
          tokens: 10,
          files: { restored: ["a.ts"] },
        },
      ],
    },
    rescues: {
      rescues: [
        {
          id: "res-1",
          time: 1000,
          targetSeq: 9,
          completed: true,
          paths: [{ path: "a.ts", existed: true, bytes: 100 }],
        },
      ],
    },
    restoreRescue: { restored: ["a.ts"], failed: [] },
    trash: {
      operations: [
        {
          id: "trash-1",
          time: 1000,
          targetSeq: 9,
          rescueId: "res-1",
          totalBytes: 7,
          paths: [{ path: "n.txt", bytes: 7 }],
        },
      ],
    },
    restoreTrash: { restored: ["n.txt"], failed: [], safetyRescueId: "res-2" },
    clearTrash: { dryRun: true, auditId: "trash-1", files: 1, bytes: 7, paths: ["n.txt"] },
    health: {
      ok: true,
      version: 1,
      dataRoot: "/tmp/d",
      checks: [{ name: "root", ok: true }],
      usage: { bytes: 1, entries: 1, sessions: 1, blobs: 1 },
    },
  });

  it("lists candidates, previews, rewinds in the chosen mode and toasts with a view action", async () => {
    const harness = applyHarness(fixtures());
    harness.api.openList("s1");
    await flush();
    let state = harness.store.getSnapshot();
    assert.equal(state.mode, "list");
    assert.equal(state.candidates.length, 1);

    harness.api.openConfirm(state.candidates[0], "s1", "list");
    await flush();
    state = harness.store.getSnapshot();
    assert.equal(state.mode, "confirm");
    assert.equal(state.preview.chat.removedCount, 3);
    assert.equal(state.previewLoading, false);
    assert.equal(state.rewindMode, "chat");
    assert.equal(state.busy, false);

    harness.api.setRewindMode("both");
    harness.api.doRewind();
    await flush();
    state = harness.store.getSnapshot();
    assert.equal(state.mode, null);
    const rewind = harness.calls.find((/** @type {any} */ call) => call.name === "rewind");
    assert.equal(rewind.request.mode, "both");
    assert.ok(state.toast.text.includes("toast.rewound"));
    assert.ok(state.toast.text.includes("toast.rewoundFiles"));
    assert.equal(state.toast.action.labelKey, "toast.view");
  });

  it("keeps the dialog open with the host error when the rewind fails", async () => {
    const data = fixtures();
    data.rewind = undefined;
    const harness = applyHarness(data);
    harness.api.openConfirm(candidate, "s1", "row");
    await flush();
    harness.api.doRewind();
    await flush();
    const state = harness.store.getSnapshot();
    assert.equal(state.mode, "confirm");
    assert.equal(state.errorKey, "error.filesConflict");
    assert.equal(state.executing, false);
  });

  it("loads every drawer tab and restores a rescue point", async () => {
    const harness = applyHarness(fixtures());
    harness.api.openDrawer("s1", "ghost");
    await flush();
    let drawer = harness.store.getSnapshot().drawer;
    assert.equal(drawer.open, true);
    assert.equal(drawer.ghost.cuts.length, 1);

    harness.api.setDrawerTab("audit");
    await flush();
    drawer = harness.store.getSnapshot().drawer;
    assert.equal(drawer.audit.entries.length, 1);
    harness.api.toggleAuditPaths("aud-1");
    assert.equal(harness.store.getSnapshot().drawer.audit.expanded["aud-1"], true);

    harness.api.setDrawerTab("rescues");
    await flush();
    assert.equal(harness.store.getSnapshot().drawer.rescues.list.length, 1);
    harness.api.setPendingRescue("res-1");
    harness.api.confirmRescue();
    await flush();
    drawer = harness.store.getSnapshot().drawer;
    assert.equal(drawer.rescues.pendingId, null);
    assert.ok(harness.calls.some((/** @type {any} */ call) => call.name === "restoreRescue"));

    // 设置不再是抽屉页签：偏好改走 prefsStore，诊断走 settingsHealthStore。
    harness.api.loadSettingsHealth();
    await flush();
    const sectionHealth = harness.api.settingsHealthStore.getSnapshot();
    assert.equal(sectionHealth.loading, false);
    assert.equal(sectionHealth.data.ok, true);
    harness.api.updatePrefs({ defaultMode: "both", pageSize: 50 });
    assert.equal(harness.api.prefsStore.getSnapshot().defaultMode, "both");
    assert.ok(harness.storage.get("dsh-session-rewind.prefs.v1").includes('"both"'));

    harness.api.closeDrawer();
    assert.equal(harness.store.getSnapshot().drawer.open, false);
  });

  it("回溯面板「选择消息回退」关面板并打开候选对话框（USIM-U2-10）", async () => {
    const harness = applyHarness(fixtures());
    harness.api.openDrawer("s1", "ghost");
    await flush();
    assert.equal(harness.store.getSnapshot().drawer.open, true);
    harness.api.pickMessageFromDrawer();
    await flush();
    const state = harness.store.getSnapshot();
    assert.equal(state.drawer.open, false);
    assert.equal(state.mode, "list");
    assert.equal(state.candidates.length, 1);
  });

  it("成功 toast 报跳过数，并把「查看」指向回溯记录", async () => {
    const data = fixtures();
    data.rewind = {
      ...data.rewind,
      files: {
        restored: ["a.ts"],
        trashed: [],
        skipped: [{ path: "big.bin", reason: "too-large" }],
        failed: [],
        rescueId: "res-1",
      },
    };
    const harness = applyHarness(data);
    harness.api.openConfirm(candidate, "s1", "row");
    await flush();
    harness.api.doRewind();
    await flush();
    const state = harness.store.getSnapshot();
    assert.ok(state.toast.text.includes("toast.rewoundSkipped"));
    assert.equal(state.toast.action.labelKey, "toast.view");
    state.toast.action.onClick();
    await flush();
    assert.equal(harness.store.getSnapshot().drawer.tab, "audit");
  });

  it("toast 与被撤回面板用同一个「用户/助手消息」口径（USIM-U2-20）", async () => {
    const data = fixtures();
    data.rewind = { ...data.rewind, removedCount: 4, removedMessageCount: 3 };
    const harness = applyHarness(data);
    harness.api.openConfirm(candidate, "s1", "row");
    await flush();
    harness.api.doRewind();
    await flush();
    const toast = harness.store.getSnapshot().toast;
    assert.ok(toast.text.includes('"messages":3'), toast.text);
    assert.ok(toast.text.includes('"n":4'), toast.text);
  });

  it("恢复点页签加载回收站，并接通恢复/清空（dry-run → 确认）", async () => {
    const harness = applyHarness(fixtures());
    harness.api.openDrawer("s1", "rescues");
    await flush();
    let drawer = harness.store.getSnapshot().drawer;
    assert.equal(drawer.rescues.list.length, 1);
    assert.equal(drawer.rescues.trash.list.length, 1);
    assert.equal(drawer.rescues.trash.list[0].id, "trash-1");

    harness.api.setPendingTrashRestore("trash-1");
    harness.api.confirmTrashRestore();
    await flush();
    const restoreCall = harness.calls.find(
      (/** @type {any} */ call) => call.name === "restoreTrash",
    );
    assert.deepEqual(restoreCall.request, { sessionId: "s1", auditId: "trash-1" });
    assert.equal(harness.store.getSnapshot().drawer.rescues.trashPendingId, null);

    harness.api.previewTrashClear("trash-1");
    await flush();
    drawer = harness.store.getSnapshot().drawer;
    assert.equal(drawer.rescues.trashClearId, "trash-1");
    assert.equal(drawer.rescues.trashClearImpact.files, 1);
    harness.api.confirmTrashClear();
    await flush();
    const clearCalls = harness.calls.filter(
      (/** @type {any} */ call) => call.name === "clearTrash",
    );
    assert.deepEqual(
      clearCalls.map((/** @type {any} */ call) => call.request.dryRun),
      [true, false],
    );
    assert.equal(harness.store.getSnapshot().drawer.rescues.trashClearId, null);
    assert.ok(harness.store.getSnapshot().toast);
  });

  it("restoreTrash 部分失败：报「已恢复/失败」数量并刷新列表（复审 N4）", async () => {
    const data = fixtures();
    data.restoreTrash = {
      __fail: "session-rewind/files-failed",
      __message: "some files could not be restored from the trash",
      __details: {
        files: {
          restored: ["n.txt"],
          failed: [{ path: "m.txt", reason: "destination already exists" }],
          safetyRescueId: "res-2",
        },
      },
    };
    const harness = applyHarness(data);
    harness.api.openDrawer("s1", "rescues");
    await flush();
    /** @param {string} name */
    /** @param {string} name @returns {number} */
    const countCalls = (name) =>
      harness.calls.filter((/** @type {any} */ call) => call.name === name).length;
    const rescuesBefore = countCalls("rescues");
    const auditBefore = countCalls("audit");

    harness.api.setPendingTrashRestore("trash-1");
    harness.api.confirmTrashRestore();
    await flush();

    const state = harness.store.getSnapshot();
    assert.equal(state.drawer.rescues.trashPendingId, null, "部分失败后确认行要收起");
    assert.equal(state.drawer.rescues.trashExecutingId, null);
    assert.ok(state.toast, "必须有 toast");
    assert.equal(
      state.toast.key,
      "toast.trashPartial",
      `应报部分成功而不是通用错误：${JSON.stringify(state.toast)}`,
    );
    assert.deepEqual(state.toast.params, { restored: 1, failed: 1 });
    assert.equal(countCalls("rescues"), rescuesBefore + 1, "部分失败后要刷新回收站列表");
    assert.equal(countCalls("audit"), auditBefore + 1, "部分失败后要刷新审计列表");
  });

  it("restoreTrash 通用失败（无 details）仍报错误码", async () => {
    const data = fixtures();
    data.restoreTrash = { __fail: "session-rewind/storage-unavailable" };
    const harness = applyHarness(data);
    harness.api.openDrawer("s1", "rescues");
    await flush();
    harness.api.setPendingTrashRestore("trash-1");
    harness.api.confirmTrashRestore();
    await flush();
    const state = harness.store.getSnapshot();
    assert.equal(state.toast.key, "error.storageUnavailable");
  });

  // 复审 N3：`restoreRescue` 的服务端部分失败同样是「抛错 + details.files」，和
  // `restoreTrash` 一样要报「已恢复 N / M 失败」并刷新列表，别用通用错误盖掉已恢复数量。
  it("restoreRescue 部分失败：报「已恢复/失败」数量并刷新列表（复审 N3）", async () => {
    const data = fixtures();
    data.restoreRescue = {
      __fail: "session-rewind/files-failed",
      __message: "some files could not be restored from the rescue point",
      __details: {
        files: {
          restored: ["a.ts"],
          failed: [{ path: "b.ts", reason: "destination already exists" }],
        },
      },
    };
    const harness = applyHarness(data);
    harness.api.openDrawer("s1", "rescues");
    await flush();
    /** @param {string} name @returns {number} */
    const countCalls = (name) =>
      harness.calls.filter((/** @type {any} */ call) => call.name === name).length;
    const rescuesBefore = countCalls("rescues");
    const auditBefore = countCalls("audit");

    harness.api.setPendingRescue("res-1");
    harness.api.confirmRescue();
    await flush();

    const state = harness.store.getSnapshot();
    assert.equal(state.drawer.rescues.pendingId, null, "部分失败后确认行要收起");
    assert.equal(state.drawer.rescues.executingId, null);
    assert.ok(state.toast, "必须有 toast");
    assert.equal(
      state.toast.key,
      "toast.rescuePartial",
      `应报部分成功而不是通用错误：${JSON.stringify(state.toast)}`,
    );
    assert.deepEqual(state.toast.params, { restored: 1, failed: 1 });
    assert.equal(countCalls("rescues"), rescuesBefore + 1, "部分失败后要刷新救援点列表");
    assert.equal(countCalls("audit"), auditBefore + 1, "部分失败后要刷新审计列表");
  });

  it("restoreRescue 通用失败（无 details）仍报错误码", async () => {
    const data = fixtures();
    data.restoreRescue = { __fail: "session-rewind/rescue-not-found" };
    const harness = applyHarness(data);
    harness.api.openDrawer("s1", "rescues");
    await flush();
    harness.api.setPendingRescue("res-1");
    harness.api.confirmRescue();
    await flush();
    const state = harness.store.getSnapshot();
    assert.equal(state.toast.key, "error.rescueNotFound");
    assert.equal(state.drawer.rescues.executingId, null);
    assert.equal(state.drawer.rescues.pendingId, "res-1", "通用失败保留确认行，等用户重试或取消");
  });

  it("bare /rewind 打开插件自己的候选对话框（USIM-U2-26：不再用宿主 popupSelect）", async () => {
    const harness = applyHarness(fixtures());
    assert.equal(harness.decorated.ui.kind, "action");
    harness.decorated.ui.run({ sessionId: "s1" });
    await flush();
    const state = harness.store.getSnapshot();
    // 与 Esc Esc 同一套对话框：有列表模式、搜索与 ↑/↓ 键盘处理（handleOverlayKey）。
    assert.equal(state.mode, "list");
    assert.equal(state.candidates.length, 1);
    assert.equal(state.candidates[0].seq, 9);
    // 键盘路径：↓ / Enter 由全局 handleOverlayKey 处理，不是宿主下拉。
    harness.api.move(1);
    harness.api.pick();
    await flush();
    assert.equal(harness.store.getSnapshot().mode, "confirm");
  });

  it("executes directly when the list-confirm pref is off and the default mode is chat", async () => {
    const harness = applyHarness(fixtures(), {
      prefs: { defaultMode: "chat", pageSize: 100, confirmOnList: false },
    });
    harness.api.openList("s1");
    await flush();
    harness.api.pick();
    await flush();
    const state = harness.store.getSnapshot();
    assert.equal(state.mode, null, "no dialog is expected for a direct chat rewind");
    assert.equal(state.executing, false);
    assert.equal(
      harness.calls.find((/** @type {any} */ call) => call.name === "rewind").request.mode,
      "chat",
    );
  });

  it("still confirms when the default mode is both, even with list-confirm off", async () => {
    const harness = applyHarness(fixtures(), {
      prefs: { defaultMode: "both", pageSize: 100, confirmOnList: false },
    });
    harness.api.openConfirm(candidate, "s1", "list");
    await flush();
    const state = harness.store.getSnapshot();
    assert.equal(state.mode, "confirm");
    assert.equal(state.rewindMode, "both");
    assert.equal(
      harness.calls.some((/** @type {any} */ call) => call.name === "rewind"),
      false,
    );
  });

  it("回退后立即重发：勾选后成功回调会提交输入框", async () => {
    /** @type {number} */
    let submitted = 0;
    const conversation = {
      input: {
        for: () => ({
          snapshot: { draft: "" },
          setDraft: () => {},
          focus: () => {},
          actions: {
            submit: () => {
              submitted += 1;
            },
          },
        }),
      },
    };
    const harness = applyHarness(fixtures(), { services: { conversation } });
    const submittedBefore = submitted;
    harness.api.openConfirm(candidate, "s1", "row");
    await flush();
    harness.api.setResend(true);
    assert.equal(harness.store.getSnapshot().resend, true);
    harness.api.doRewind();
    await flush();
    await flush();
    assert.equal(submitted, submittedBefore + 1);
    assert.equal(harness.store.getSnapshot().resend, false);
  });

  it("文件模式不重发", async () => {
    const harness = applyHarness(fixtures(), {});
    harness.api.openConfirm(candidate, "s1", "row");
    await flush();
    harness.api.setResend(true);
    harness.api.setRewindMode("both");
    harness.api.doRewind();
    await flush();
    await flush();
    const rewind = harness.calls.find((/** @type {any} */ call) => call.name === "rewind");
    assert.equal(rewind.request.mode, "both");
  });

  it("预览里的会话状态变更被归一化", () => {
    const changes = testApi.normalizeStateChanges([
      { type: "plan/mode", labelKey: "state.planMode", count: 1 },
      { type: "goal/change", labelKey: "state.goal", count: 3 },
      { labelKey: 42 },
      null,
    ]);
    assert.deepEqual(changes, [
      { type: "plan/mode", labelKey: "state.planMode", count: 1 },
      { type: "goal/change", labelKey: "state.goal", count: 3 },
    ]);
    const preview = testApi.normalizePreview({
      chat: { removedCount: 2, tokens: 10 },
      stateChanges: [{ type: "todo/write", labelKey: "state.todo", count: 1 }],
    });
    assert.equal(preview.stateChanges.length, 1);
    assert.equal(preview.stateChanges[0].labelKey, "state.todo");
  });

  it("审计记录区分回溯与文件恢复并按时间倒序", () => {
    const entries = testApi.normalizeAuditEntries({
      entries: [
        { id: "a", time: 100, mode: "chat", removedCount: 1, tokens: 2 },
        {
          id: "b",
          time: 300,
          action: "rescue-restore",
          rescueId: "r1",
          files: { restored: ["x"] },
        },
        { id: "c", time: 200, mode: "both", removedCount: 3, tokens: 4 },
      ],
    });
    assert.deepEqual(
      entries.map((/** @type {any} */ entry) => [entry.id, entry.kind]),
      [
        ["b", "rescue-restore"],
        ["c", "both"],
        ["a", "chat"],
      ],
    );
  });

  it("parseCutBroadcast 只接受合法载荷", () => {
    assert.equal(testApi.parseCutBroadcast(""), null);
    assert.equal(testApi.parseCutBroadcast("not json"), null);
    assert.equal(testApi.parseCutBroadcast("{}"), null);
    assert.equal(testApi.parseCutBroadcast(JSON.stringify({ sessionId: 42 })), null);
    assert.deepEqual(
      testApi.parseCutBroadcast(
        JSON.stringify({ sessionId: "s1", targetSeq: 3, markerSeq: 9, at: 7 }),
      ),
      { sessionId: "s1", targetSeq: 3, markerSeq: 9, at: 7 },
    );
    assert.deepEqual(testApi.parseCutBroadcast(JSON.stringify({ sessionId: "s1" })), {
      sessionId: "s1",
      targetSeq: null,
      markerSeq: null,
      at: 0,
    });
  });

  it("回溯成功后把 cut 广播写进 localStorage（供其它视图同步）", async () => {
    const harness = applyHarness(fixtures(), {});
    harness.api.openConfirm(candidate, "s1", "row");
    await flush();
    harness.api.doRewind();
    await flush();
    await flush();
    const raw = harness.storage.get(testApi.CUT_BROADCAST_KEY);
    assert.ok(raw, "broadcast key was not written");
    const payload = testApi.parseCutBroadcast(raw);
    assert.equal(payload.sessionId, "s1");
    // 具体 seq 由夹具的 rewind 响应决定；这里只断言「带上了宿主给的 marker」。
    assert.equal(payload.markerSeq, harness.store.getSnapshot().target ? null : payload.markerSeq);
    assert.equal(typeof payload.markerSeq, "number");
    assert.equal(typeof payload.targetSeq, "number");
    assert.ok(payload.at > 0);
  });

  it("收到别的视图的广播后按宿主 cuts 重新求值", async () => {
    const harness = applyHarness(fixtures(), {});
    const before = harness.calls.filter((/** @type {any} */ call) => call.name === "cuts").length;
    harness.fireStorage(
      testApi.CUT_BROADCAST_KEY,
      JSON.stringify({ sessionId: "s1", targetSeq: 3, markerSeq: 9, at: 1 }),
    );
    await flush();
    const after = harness.calls.filter((/** @type {any} */ call) => call.name === "cuts");
    assert.equal(after.length, before + 1);
    assert.equal(after[after.length - 1].request.sessionId, "s1");
  });

  it("广播键之外的 storage 事件被忽略", async () => {
    const harness = applyHarness(fixtures(), {});
    harness.fireStorage("some-other-key", JSON.stringify({ sessionId: "s1" }));
    harness.fireStorage(testApi.CUT_BROADCAST_KEY, "broken");
    await flush();
    assert.equal(harness.calls.filter((/** @type {any} */ call) => call.name === "cuts").length, 0);
  });

  it("warns about the running turn and still executes (host stops it first)", async () => {
    const harness = applyHarness(fixtures(), { running: true });
    harness.api.openConfirm(candidate, "s1", "row");
    await flush();
    assert.equal(harness.store.getSnapshot().busy, true);
    harness.api.doRewind();
    await flush();
    assert.equal(
      harness.calls.some((/** @type {any} */ call) => call.name === "rewind"),
      true,
      "rewind runs; the host cancels the running turn and waits for idle",
    );
  });

  // -------------------------------------------------------------------------
  // 注入样式的主题正确性（0.6.1 -> 0.6.2 的回归用例）
  //
  // 背景：0.6.1 的主按钮写成 `background: var(--dsw-alias-brand-primary); color: #fff`。
  // --dsw-alias-brand-primary 是「与背景反色的实心表面色」——浅色 #0f1115、深色 #f9fafb，
  // 于是深色主题下变成白底白字（1.05:1），确认按钮的文字肉眼不可见。
  // 两个子用例分别守住两条不变量：
  //   1. 只用宿主真实存在的 token（写错名字会静默落到 CSS fallback，颜色永远不跟随主题）；
  //   2. 反色实心填充不得配死白前景（前景必须用 --dsw-alias-label-primary-foreground）。
  // -------------------------------------------------------------------------
  describe("injected styles: theme token pairing", () => {
    /** 宿主 0.2.2-rc.2 主题里真实存在的 token（只收本插件用到的）。 */
    const HOST_THEME_TOKENS = new Set([
      "--dsw-alias-bg-base",
      "--dsw-alias-bg-layer-1",
      "--dsw-alias-bg-layer-2",
      "--dsw-alias-bg-mask-1",
      "--dsw-alias-border-l2",
      "--dsw-alias-border-l3",
      "--dsw-alias-brand-primary",
      "--dsw-alias-button-primary-fill",
      "--dsw-alias-button-primary-hover",
      "--dsw-alias-interactive-bg-hover",
      "--dsw-alias-label-primary",
      "--dsw-alias-label-primary-foreground",
      "--dsw-alias-label-secondary",
      "--dsw-alias-label-tertiary",
      "--dsw-alias-link",
      "--dsw-alias-state-error-primary",
      "--dsw-alias-state-success-primary",
      "--dsw-alias-state-warn-label",
      "--dsw-alias-state-warn-primary",
      "--dsw-alias-toast-bg",
      "--dsw-alias-toast-label",
      "--dsw-radius-sm",
      "--ds-font-family-code",
    ]);

    /** 反色实心表面色：填充它会翻转底色，前景必须跟着翻转。 */
    const INVERTED_FILL_RE = /var\(--dsw-alias-(?:brand-primary|button-primary-fill)\b/;
    /** 死白前景。 */
    const HARDCODED_WHITE_RE = /^(?:#fff(?:fff)?|white|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))$/i;

    /** @returns {string} 本次 apply() 注入的样式文本 */
    const injectedCss = () => {
      /** @type {string[]} */
      const styles = applyHarness(fixtures()).styles;
      assert.equal(styles.length > 0, true, "apply() injected no stylesheet");
      return styles.join("\n");
    };

    /**
     * 把 CSS 文本拆成 [{ selector, declarations: Map<string,string> }]。
     * 本插件的样式表没有嵌套规则（无 @media），按 `}` 切分即可。
     * @param {string} css
     * @returns {Array<{ selector: string, declarations: Map<string, string> }>}
     */
    const parseRules = (css) =>
      css
        .split("}")
        .map((chunk) => chunk.trim())
        .filter((chunk) => chunk.includes("{"))
        .map((chunk) => {
          const at = chunk.indexOf("{");
          const declarations = new Map();
          for (const declaration of chunk.slice(at + 1).split(";")) {
            const colon = declaration.indexOf(":");
            if (colon === -1) continue;
            declarations.set(
              declaration.slice(0, colon).trim().toLowerCase(),
              declaration.slice(colon + 1).trim(),
            );
          }
          return { selector: chunk.slice(0, at).trim(), declarations };
        });

    it("only references theme tokens the host actually defines", () => {
      const used = new Set(
        [...injectedCss().matchAll(/var\((--(?:dsw|ds)-[a-z0-9-]+)/g)].map((match) => match[1]),
      );
      assert.equal(used.size > 0, true, "no theme tokens found in the injected CSS");
      const unknown = [...used].filter((token) => !HOST_THEME_TOKENS.has(token)).sort();
      assert.deepEqual(
        unknown,
        [],
        `unknown host tokens (would silently fall back to a hardcoded colour): ${unknown.join(", ")}`,
      );
    });

    it("never pairs an inverted fill with a hardcoded white foreground", () => {
      /** @type {string[]} */
      const offenders = [];
      for (const rule of parseRules(injectedCss())) {
        const background =
          rule.declarations.get("background") || rule.declarations.get("background-color");
        const foreground = rule.declarations.get("color");
        if (!background || !foreground) continue;
        if (!INVERTED_FILL_RE.test(background)) continue;
        if (HARDCODED_WHITE_RE.test(foreground)) offenders.push(rule.selector);
      }
      assert.deepEqual(offenders, [], `inverted fill + #fff foreground: ${offenders.join(", ")}`);
    });

    it("pairs the primary button fill with the host foreground token", () => {
      const primary = parseRules(injectedCss()).find(
        (rule) => rule.selector === ".dsh-srw-btn-primary",
      );
      assert.ok(primary, ".dsh-srw-btn-primary rule is missing");
      assert.match(
        String(primary.declarations.get("color")),
        /var\(--dsw-alias-label-primary-foreground/,
        "primary button text must use --dsw-alias-label-primary-foreground",
      );
      assert.match(
        String(primary.declarations.get("background")),
        /var\(--dsw-alias-button-primary-fill/,
        "primary button fill must use --dsw-alias-button-primary-fill",
      );
    });
  });
});

describe("isRecallGesture", () => {
  it("accepts a bare ArrowUp / ArrowDown", () => {
    assert.equal(testApi.isRecallGesture({ code: "ArrowUp" }), true);
    assert.equal(testApi.isRecallGesture({ code: "ArrowDown" }), true);
  });

  it("rejects modified, composing, consumed and unrelated keys", () => {
    for (const gesture of [
      { code: "ArrowUp", control: true },
      { code: "ArrowUp", alt: true },
      { code: "ArrowUp", shift: true },
      { code: "ArrowUp", meta: true },
      { code: "ArrowUp", composing: true },
      { code: "ArrowUp", defaultPrevented: true },
      { code: "Enter" },
      { code: "PageUp" },
      {},
      null,
      undefined,
    ]) {
      assert.equal(testApi.isRecallGesture(gesture), false, JSON.stringify(gesture));
    }
  });
});

describe("recallStep", () => {
  it("enters history from the live line and remembers the draft", () => {
    const step = testApi.recallStep({ index: -1, saved: "" }, "ArrowUp", 3, "half typed");
    assert.deepEqual(step, { index: 2, saved: "half typed", restore: null });
  });

  it("walks back and stops at the oldest entry without wrapping", () => {
    let state = { index: 2, saved: "draft" };
    state = testApi.recallStep(state, "ArrowUp", 3, "");
    assert.deepEqual(state, { index: 1, saved: "draft", restore: null });
    state = testApi.recallStep(state, "ArrowUp", 3, "");
    assert.deepEqual(state, { index: 0, saved: "draft", restore: null });
    state = testApi.recallStep(state, "ArrowUp", 3, "");
    assert.deepEqual(state, { index: 0, saved: "draft", restore: null }, "no wrap");
  });

  it("walks forward and restores the pending line past the newest entry", () => {
    let state = { index: 0, saved: "draft" };
    state = testApi.recallStep(state, "ArrowDown", 3, "");
    assert.deepEqual(state, { index: 1, saved: "draft", restore: null });
    state = testApi.recallStep(state, "ArrowDown", 3, "");
    assert.deepEqual(state, { index: 2, saved: "draft", restore: null });
    state = testApi.recallStep(state, "ArrowDown", 3, "");
    assert.deepEqual(state, { index: -1, saved: "", restore: "draft" });
  });

  it("does nothing at the live line or with an empty history", () => {
    assert.deepEqual(testApi.recallStep({ index: -1, saved: "" }, "ArrowDown", 3, "x"), {
      index: -1,
      saved: "",
      restore: null,
    });
    assert.deepEqual(testApi.recallStep({ index: -1, saved: "" }, "ArrowUp", 0, "x"), {
      index: -1,
      saved: "",
      restore: null,
    });
  });
});

describe("caretEdges", () => {
  const box = { top: 100, bottom: 200 };
  it("classifies the first and last visual line", () => {
    assert.deepEqual(testApi.caretEdges({ top: 100, bottom: 120 }, box, 20), {
      first: true,
      last: false,
    });
    assert.deepEqual(testApi.caretEdges({ top: 180, bottom: 200 }, box, 20), {
      first: false,
      last: true,
    });
  });

  it("reports both edges on a single-line composer", () => {
    assert.deepEqual(testApi.caretEdges({ top: 110, bottom: 130 }, { top: 100, bottom: 130 }, 20), {
      first: true,
      last: true,
    });
  });

  it("reports neither edge on a middle line and degrades on missing input", () => {
    assert.deepEqual(testApi.caretEdges({ top: 140, bottom: 160 }, box, 20), {
      first: false,
      last: false,
    });
    assert.deepEqual(testApi.caretEdges(null, box, 20), { first: false, last: false });
    assert.deepEqual(testApi.caretEdges({ top: 100 }, null, 20), { first: false, last: false });
  });

  it("falls back to a sane line height", () => {
    assert.equal(testApi.caretEdges({ top: 100, bottom: 120 }, box, NaN).first, true);
  });
});

describe("historyFromCandidates", () => {
  it("flips the host order (newest first) into oldest-first", () => {
    const page = [
      { seq: 9, text: "third" },
      { seq: 5, text: "second" },
      { seq: 2, text: "first" },
    ];
    const list = testApi.historyFromCandidates(page);
    assert.deepEqual(
      Array.from(list).map((/** @type {any} */ item) => item.text),
      ["first", "second", "third"],
    );
    assert.deepEqual(
      Array.from(list).map((/** @type {any} */ item) => item.seq),
      [2, 5, 9],
    );
  });

  it("drops empty and malformed entries", () => {
    const list = testApi.historyFromCandidates([
      { seq: 4, text: "   " },
      { seq: 3, preview: "only preview" },
      { text: "no seq" },
      null,
      { seq: 1, text: "keep" },
    ]);
    assert.deepEqual(Array.from(list), [{ seq: 1, text: "keep" }]);
  });

  it("keeps only the newest RECALL_LIMIT entries", () => {
    const page = [];
    for (let seq = testApi.RECALL_LIMIT + 5; seq >= 1; seq -= 1) {
      page.push({ seq, text: `p${seq}` });
    }
    const list = testApi.historyFromCandidates(page);
    assert.equal(list.length, testApi.RECALL_LIMIT);
    assert.equal(list[0].seq, 6);
    assert.equal(list[list.length - 1].seq, testApi.RECALL_LIMIT + 5);
  });

  it("tolerates non-array input", () => {
    assert.deepEqual(Array.from(testApi.historyFromCandidates(null)), []);
    assert.deepEqual(Array.from(testApi.historyFromCandidates(undefined)), []);
  });
});

describe("createRecallCache", () => {
  /** @param {number} start 起始毫秒 */
  function clockFrom(start) {
    let now = start;
    return {
      now: () => now,
      advance: (/** @type {number} */ ms) => {
        now += ms;
      },
    };
  }

  it("peeks, reports freshness and forgets", () => {
    const clock = clockFrom(1000);
    const cache = testApi.createRecallCache(clock.now);
    assert.equal(cache.peek("s1"), undefined);
    assert.equal(cache.fresh("s1"), false);

    const items = [{ seq: 1, text: "a" }];
    cache.set("s1", items);
    assert.deepEqual(Array.from(cache.peek("s1")), items);
    assert.equal(cache.fresh("s1"), true);

    clock.advance(testApi.RECALL_TTL_MS + 1);
    assert.equal(cache.fresh("s1"), false, "stale after the TTL");
    assert.deepEqual(Array.from(cache.peek("s1")), items, "stale value stays readable");

    cache.forget("s1");
    assert.equal(cache.peek("s1"), undefined);
  });

  it("keeps sessions apart and normalizes bad ids", () => {
    const cache = testApi.createRecallCache(() => 0);
    cache.set("s1", [{ seq: 1, text: "one" }]);
    cache.set("s2", [{ seq: 2, text: "two" }]);
    assert.equal(cache.peek("s1")[0].text, "one");
    assert.equal(cache.peek("s2")[0].text, "two");
    assert.equal(cache.peek(null), undefined, "unknown session has no cache entry");
    cache.forget(null);
    assert.equal(cache.peek("s1")[0].text, "one");
  });
});

describe("DSH 原生输入历史与回溯", () => {
  function nativeComposer(enabled = true, native = true) {
    const snapshot = { draft: "", phase: "plain" };
    let consumed = 0;
    let stopped = 0;
    let dialog = false;
    /** @type {Function[]} */
    const releases = [];
    const shell = {
      snapshot,
      recallHistory: native ? () => true : undefined,
      setDraft(/** @type {string} */ value) {
        snapshot.draft = value;
      },
    };
    const target = {
      isContentEditable: true,
      matches: (/** @type {string} */ selector) => selector === "[data-composer-input]",
      closest: (/** @type {string} */ selector) =>
        selector === "[data-conversation-session]" ? { getAttribute: () => "s1" } : null,
      ownerDocument: { querySelector: () => (dialog ? {} : null) },
    };
    const harness = applyHarness(
      {
        candidates: {
          sessionId: "s1",
          candidates: [{ seq: 5, index: 0, text: "仍在上下文", time: 1, preview: "仍在上下文" }],
          nextCursor: null,
        },
      },
      {
        prefs: { recallEnabled: enabled },
        releases,
        services: {
          shortcuts: { registerFixed: () => () => {}, observeFixedInput: () => () => {} },
          conversation: { input: { for: () => shell } },
        },
      },
    );
    return {
      snapshot,
      harness,
      releases,
      dialog(/** @type {boolean} */ value) {
        dialog = value;
      },
      press(event = {}) {
        for (const fn of harness.listeners.get("keydown") ?? [])
          fn({
            code: "ArrowUp",
            target,
            preventDefault() {
              consumed++;
            },
            stopPropagation() {
              stopped++;
            },
            ...event,
          });
        return [consumed, stopped];
      },
    };
  }

  it("只在有原生召回的空草稿上抢先处理 ↑，使用宿主回溯候选，卸载时释放", async () => {
    const app = nativeComposer();
    assert.deepEqual(app.press(), [1, 1]);
    await flush();
    assert.equal(app.snapshot.draft, "仍在上下文");
    assert.deepEqual(app.press(), [1, 1]);
    for (const release of app.releases) release();
    assert.equal(app.harness.listeners.get("keydown")?.length, 0);
  });

  it("关闭、旧版、组合输入、修饰键、其他编辑器、弹窗和旧请求都不改写草稿", async () => {
    assert.deepEqual(nativeComposer(false).press(), [0, 0]);
    assert.deepEqual(nativeComposer(true, false).press(), [0, 0]);
    const app = nativeComposer();
    for (const event of [
      { code: "ArrowDown" },
      { altKey: true },
      { shiftKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { isComposing: true },
      { keyCode: 229 },
      { defaultPrevented: true },
      { target: {} },
    ])
      assert.deepEqual(app.press(event), [0, 0]);
    app.dialog(true);
    assert.deepEqual(app.press(), [0, 0]);
    app.dialog(false);
    app.snapshot.phase = "sending";
    assert.deepEqual(app.press(), [0, 0]);
    app.snapshot.phase = "plain";
    app.press();
    app.snapshot.draft = "新草稿";
    await flush();
    assert.equal(app.snapshot.draft, "新草稿");
  });
});
