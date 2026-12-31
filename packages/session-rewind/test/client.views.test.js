// @ts-check
// session-rewind client 半单测（views 组）：按行为拆分前的 client.test.js 太大，这里共用
// `test/helpers/rewind-client-harness.mjs` 的沙箱/React 桩。
import assert from "node:assert";
import { describe, it } from "node:test";
import { remoteFailureOf } from "../lib/operations.js";
import {
  applyHarness,
  confirmState,
  elementsOf,
  elementText,
  flush,
  noopApi,
  previewFixture,
  testApi,
  tr,
} from "./helpers/rewind-client-harness.mjs";
import { fixturesForSeed } from "./seed-cuts-fixture.js";

describe("confirm dialog helpers (AUD-REW-06/07/16)", () => {
  it("recoverableHintKeys: 文件模式且追踪到文件时额外说明救援点/回收站", () => {
    assert.deepEqual(testApi.recoverableHintKeys(previewFixture(), "chat"), [
      "confirm.recoverable",
    ]);
    assert.deepEqual(testApi.recoverableHintKeys(previewFixture(), "both"), [
      "confirm.recoverable",
      "confirm.recoverableFiles",
    ]);
    const untracked = previewFixture();
    untracked.files.tracked = false;
    assert.deepEqual(testApi.recoverableHintKeys(untracked, "both"), ["confirm.recoverable"]);
    assert.deepEqual(testApi.recoverableHintKeys(null, "both"), ["confirm.recoverable"]);
  });

  it("skippedReasonSummary: 按原因分组计数并映射 locale 键", () => {
    const summary = testApi.skippedReasonSummary(previewFixture().files);
    assert.deepEqual(summary, [
      { reason: "too-large", key: "skip.reason.too-large", count: 2 },
      { reason: "excluded", key: "skip.reason.excluded", count: 1 },
      { reason: "outside-cwd", key: "skip.reason.outside-cwd", count: 1 },
      { reason: "symlink", key: "skip.reason.symlink", count: 1 },
    ]);
    assert.deepEqual(testApi.skippedReasonSummary({ skipped: [{ reason: "weird" }] }), [
      { reason: "weird", key: "skip.reason.other", count: 1 },
    ]);
    assert.deepEqual(testApi.skippedReasonSummary(null), []);
    assert.equal(testApi.skipReasonKey("binary"), "skip.reason.binary");
    assert.equal(testApi.skipReasonKey(undefined), "skip.reason.other");
  });

  it("focusWrapIndex: Tab 在浮层里环绕（AUD-REW-07）", () => {
    assert.equal(testApi.focusWrapIndex(3, 2, false), 0);
    assert.equal(testApi.focusWrapIndex(3, 0, true), 2);
    assert.equal(testApi.focusWrapIndex(3, 1, false), null);
    assert.equal(testApi.focusWrapIndex(3, 1, true), null);
    assert.equal(testApi.focusWrapIndex(3, -1, false), 0);
    assert.equal(testApi.focusWrapIndex(3, -1, true), 2);
    assert.equal(testApi.focusWrapIndex(0, 0, false), null);
    assert.equal(testApi.focusWrapIndex(1, 0, false), 0);
  });

  it("pickOverlayFocusTarget: 内联清空确认优先于抽屉页签（N3）", () => {
    // 抽屉页签也带 data-modal-autofocus；内联确认出现时必须先命中确认行里的主按钮。
    /** @param {Record<string, any>} found */
    const hostFor = (found) => {
      /** @type {string[]} */
      const queried = [];
      return {
        queried,
        querySelector(/** @type {string} */ selector) {
          queried.push(selector);
          return Object.hasOwn(found, selector) ? found[selector] : null;
        },
      };
    };
    const inline = hostFor({
      [testApi.INLINE_CONFIRM_FOCUS_SELECTOR]: "inline-primary",
      "[data-modal-autofocus]": "tab",
    });
    assert.equal(testApi.pickOverlayFocusTarget(inline), "inline-primary");
    assert.equal(inline.queried[0], testApi.INLINE_CONFIRM_FOCUS_SELECTOR);

    const drawerOnly = hostFor({
      "[data-modal-autofocus]": "tab",
      [testApi.FOCUSABLE_SELECTOR]: "x",
    });
    assert.equal(testApi.pickOverlayFocusTarget(drawerOnly), "tab");

    const empty = hostFor({});
    assert.equal(testApi.pickOverlayFocusTarget(empty), null);
    assert.equal(testApi.pickOverlayFocusTarget(null), null);
  });

  it("ConfirmBody: 渲染可恢复性一行、按原因报跳过、过滤 host 英文 warning", () => {
    const tree = testApi.ConfirmBody({ state: confirmState(), api: noopApi(), t: tr });
    const elements = elementsOf(tree);
    const recoverable = elements.filter(
      (element) => element.props["data-rewind-recoverable"] !== undefined,
    );
    assert.equal(recoverable.length, 1);
    const recoverableText = elementText(recoverable[0]);
    assert.ok(recoverableText.includes("confirm.recoverable"));
    assert.ok(recoverableText.includes("confirm.recoverableFiles"));
    const skipped = elements.filter((element) => element.props["data-srw-skipped"] !== undefined);
    assert.equal(skipped.length, 1);
    const skippedText = elementText(skipped[0]);
    assert.ok(skippedText.includes("confirm.skipped"));
    assert.equal(skipped[0].props["data-srw-skipped"], "5");
    const reasons = elements
      .filter((element) => element.props["data-reason"] !== undefined)
      .map((element) => element.props["data-reason"]);
    assert.deepEqual(reasons.sort(), ["excluded", "outside-cwd", "symlink", "too-large"]);
    assert.ok(skippedText.includes("skip.reason.too-large"));
    const trackingScope = elements.filter(
      (element) => element.props["data-srw-tracking-scope"] !== undefined,
    );
    assert.equal(trackingScope.length, 1);
    assert.ok(elementText(trackingScope[0]).includes("confirm.trackingScope"));
    const fullText = elementText(tree);
    assert.ok(fullText.includes("keep this warning"));
    assert.equal(fullText.includes("host english skip warning"), false);
  });

  it("ConfirmBody: 纯 skipped 预览也展示原因与数量（N2 / AUD-REW-04）", () => {
    const skippedOnly = previewFixture();
    skippedOnly.files.restore = [];
    skippedOnly.files.trash = [];
    const tree = testApi.ConfirmBody({
      state: confirmState({ preview: skippedOnly, rewindMode: "chat" }),
      api: noopApi(),
      t: tr,
    });
    const elements = elementsOf(tree);
    const skipped = elements.filter((element) => element.props["data-srw-skipped"] !== undefined);
    assert.equal(skipped.length, 1, "skipped-only preview must still render FileSummary");
    assert.equal(skipped[0].props["data-srw-skipped"], "5");
    assert.ok(elementText(skipped[0]).includes("confirm.skipped"));
    const reasons = elements
      .filter((element) => element.props["data-reason"] !== undefined)
      .map((element) => element.props["data-reason"]);
    assert.deepEqual(reasons.sort(), ["excluded", "outside-cwd", "symlink", "too-large"]);
  });

  it("ConfirmBody: chat 模式不出现文件可恢复性那一段", () => {
    const tree = testApi.ConfirmBody({
      state: confirmState({ rewindMode: "chat" }),
      api: noopApi(),
      t: tr,
    });
    const recoverable = elementsOf(tree).filter(
      (element) => element.props["data-rewind-recoverable"] !== undefined,
    );
    assert.equal(recoverable.length, 1);
    const text = elementText(recoverable[0]);
    assert.ok(text.includes("confirm.recoverable"));
    assert.equal(text.includes("confirm.recoverableFiles"), false);
  });

  it("RewindDialog: 主按钮默认聚焦，不可执行时回落到取消；列表模式聚焦搜索框", () => {
    const tree = testApi.RewindDialog({ state: confirmState(), api: noopApi(), t: tr });
    const buttons = elementsOf(tree).filter((element) => element.type === "button");
    const primary = buttons.find((button) =>
      String(button.props.className || "").includes("dsh-srw-btn-primary"),
    );
    assert.ok(primary, "primary button not found");
    assert.equal(primary.props["data-modal-autofocus"], "");
    const cancel = buttons.find((button) => elementText(button).includes("dialog.cancel"));
    assert.ok(cancel, "cancel button not found");
    assert.equal(cancel.props["data-modal-autofocus"], undefined);

    const disabledTree = testApi.RewindDialog({
      state: confirmState({ executing: true }),
      api: noopApi(),
      t: tr,
    });
    const disabledButtons = elementsOf(disabledTree).filter((element) => element.type === "button");
    const disabledCancel = disabledButtons.find((button) =>
      elementText(button).includes("dialog.cancel"),
    );
    assert.ok(disabledCancel);
    assert.equal(disabledCancel.props["data-modal-autofocus"], "");

    const listTree = testApi.RewindDialog({
      state: {
        mode: "list",
        candidates: [{ seq: 9, index: 1, time: 1000, preview: "hi", text: "hi", hasFiles: false }],
        selected: 0,
        listLoading: false,
        listLoadingOlder: false,
        listCursor: null,
        listSearch: "",
        listErrorKey: null,
        listErrorParams: null,
      },
      api: noopApi(),
      t: tr,
    });
    const search = elementsOf(listTree).find(
      (element) => element.type === "input" && element.props.type === "search",
    );
    assert.ok(search, "search input not found");
    assert.equal(search.props["data-modal-autofocus"], "");
  });
});

describe("recovery points / trash tab (AUD-REW-08)", () => {
  /** @returns {any} */
  const trashData = () => ({
    loading: false,
    errorKey: null,
    errorParams: null,
    list: [],
    pendingId: null,
    executingId: null,
    trash: {
      loading: false,
      errorKey: null,
      errorParams: null,
      list: [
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
    trashPendingId: null,
    trashExecutingId: null,
    trashClearId: null,
    trashClearImpact: null,
    trashClearExecuting: false,
  });

  it("RescuesTab: 回收站并入救援点页签，按操作列出并可恢复/清空", () => {
    const tree = testApi.RescuesTab({ data: trashData(), api: noopApi(), t: tr });
    const elements = elementsOf(tree);
    assert.equal(
      elements.filter((element) => element.props["data-srw-trash"] !== undefined).length,
      1,
    );
    assert.ok(elementText(tree).includes("trash.title"));
    assert.ok(elementText(tree).includes("rescues.empty"));
    const ops = elements.filter((element) => element.props["data-srw-trash-op"] !== undefined);
    assert.equal(ops.length, 1);
    const text = elementText(ops[0]);
    assert.ok(text.includes("trash.restore"));
    assert.ok(text.includes("trash.clear"));
    assert.ok(text.includes("trash.meta"));
  });

  it("RescuesTab: 清空需要先看影响面（ADR 0002）", () => {
    const data = trashData();
    data.trashClearId = "trash-1";
    data.trashClearImpact = { dryRun: true, files: 2, bytes: 2048, paths: ["n.txt", "m.txt"] };
    const tree = testApi.RescuesTab({ data, api: noopApi(), t: tr });
    const confirmRows = elementsOf(tree).filter(
      (element) => element.props["data-srw-trash-clear"] !== undefined,
    );
    assert.equal(confirmRows.length, 1);
    const text = elementText(confirmRows[0]);
    assert.ok(text.includes("trash.clearConfirm"));
    assert.ok(text.includes('"n":2'), text);
    assert.ok(text.includes("trash.clearConfirmAction"));

    // N3：不可恢复操作默认聚焦主按钮（ADR 0002 / §7.4.2），「取消」不抢焦点。
    const buttons = elementsOf(confirmRows[0]).filter((element) => element.type === "button");
    const primary = buttons.filter((element) =>
      String(element.props.className).includes("dsh-srw-btn-primary"),
    );
    assert.equal(primary.length, 1);
    assert.equal(
      primary[0].props["data-modal-autofocus"],
      "",
      "内联「确认永久删除」必须带 data-modal-autofocus",
    );
    const cancel = buttons.filter(
      (element) => !String(element.props.className).includes("primary"),
    );
    assert.equal(cancel.length, 1);
    assert.equal(cancel[0].props["data-modal-autofocus"], undefined, "空闲态焦点不应在「取消」上");

    // 执行中主按钮 disabled：焦点回落「取消」。
    data.trashClearExecuting = true;
    const executingTree = testApi.RescuesTab({ data, api: noopApi(), t: tr });
    const executingRow = elementsOf(executingTree).filter(
      (element) => element.props["data-srw-trash-clear"] !== undefined,
    )[0];
    const executingButtons = elementsOf(executingRow).filter(
      (element) => element.type === "button",
    );
    const executingPrimary = executingButtons.filter((element) =>
      String(element.props.className).includes("dsh-srw-btn-primary"),
    )[0];
    const executingCancel = executingButtons.filter(
      (element) => !String(element.props.className).includes("primary"),
    )[0];
    assert.equal(executingPrimary.props.disabled, true);
    assert.equal(executingPrimary.props["data-modal-autofocus"], undefined);
    assert.equal(executingCancel.props["data-modal-autofocus"], "", "执行中焦点应回落「取消」");
  });

  it("normalizeTrash*: RPC 形状退化时不炸", () => {
    const ops = testApi.normalizeTrashOps({
      operations: [
        { id: "t1", totalBytes: 9, paths: [{ path: "a", bytes: 9 }] },
        { id: 2, paths: ["b"] },
        { nope: true },
      ],
    });
    assert.equal(ops.length, 2);
    assert.deepEqual(ops[0].paths, [{ path: "a", bytes: 9 }]);
    assert.equal(ops[0].totalBytes, 9);
    assert.deepEqual(ops[1].paths, [{ path: "b", bytes: 0 }]);
    assert.deepEqual(testApi.normalizeTrashResult(undefined), {
      restored: [],
      failed: [],
      safetyRescueId: null,
    });
    assert.deepEqual(testApi.normalizeTrashImpact({ dryRun: true, files: 1, bytes: 2 }), {
      dryRun: true,
      auditId: "",
      files: 1,
      bytes: 2,
      paths: [],
    });
  });
});

describe("B1 契约：service → gateway → client 的 details 形状", () => {
  /** 宿主 0.2.2-rc.5 `dsh-typert-protocol` 的 RemoteError 构造签名：(code, message, details, options)。 */
  class HostRemoteError extends Error {
    /**
     * @param {string} code @param {string} message @param {any} details
     */
    constructor(code, message, details) {
      super(message);
      this.code = code;
      this.details = details;
      this.isDSHRemoteError = true;
    }
  }

  /** 宿主 gateway `rpcFailure()` 的原文形状：details 原样透传。 @param {any} remote */
  function gatewayRpcFailure(remote) {
    return {
      ok: false,
      error: { code: remote.code, message: remote.message, details: remote.details },
    };
  }

  /** 客户端 `call()` 把 error 分支抄成 Error（client.js 的 call 映射）。 @param {any} wire */
  function clientErrorOf(wire) {
    const error = /** @type {any} */ (new Error(wire.error.message));
    error.code = wire.error.code;
    error.details = wire.error.details;
    return error;
  }

  /** 模拟 service：内部错误 → remoteFailureOf → 宿主 RemoteError → gateway。 @param {any} internal */
  function wireOf(internal) {
    const failure = remoteFailureOf(internal);
    return gatewayRpcFailure(new HostRemoteError(failure.code, failure.message, failure.details));
  }

  it("部分恢复失败（restoreTrash）：客户端 trashPartialOf 拿到 restored/failed 数量", () => {
    const files = {
      restored: ["n.txt"],
      failed: [{ path: "m.txt", reason: "destination already exists" }],
      safetyRescueId: "res-2",
    };
    const internal = /** @type {any} */ (
      new Error("some files could not be restored from the trash")
    );
    internal.code = "session-rewind/files-failed";
    internal.details = { files };
    const wire = wireOf(internal);
    assert.deepEqual(wire.error, {
      code: "session-rewind/files-failed",
      message: "some files could not be restored from the trash",
      details: { files },
    });
    const clientError = clientErrorOf(wire);
    assert.deepEqual(testApi.trashPartialOf(clientError), { restored: 1, failed: 1 });
    // 同源收益：失败路径列表也能读到（此前同样被 {details} 包死）。
    assert.deepEqual(testApi.failedPathsOf(clientError.details), ["m.txt"]);
    // 反例：若 service 又包一层 {details}，客户端必须读不到（防止回归）。
    assert.equal(testApi.trashPartialOf({ details: { details: { files } } }), null);
  });

  it("文件冲突（rewind both）：客户端 conflictPathsOf 拿到冲突路径", () => {
    const conflicts = [{ path: "a.ts" }, { path: "b.ts" }];
    const internal = /** @type {any} */ (new Error("files differ from the expected state"));
    internal.code = "session-rewind/files-conflict";
    internal.details = { conflicts };
    const wire = wireOf(internal);
    const clientError = clientErrorOf(wire);
    assert.deepEqual(testApi.conflictPathsOf(clientError.details), ["a.ts", "b.ts"]);
    assert.deepEqual(testApi.conflictPathsOf({ details: { conflicts } }), []);
  });

  it("无 details 的 files-failed 仍走通用错误（不伪造部分结果）", () => {
    const internal = /** @type {any} */ (new Error("partial failure without payload"));
    internal.code = "session-rewind/files-failed";
    const wire = wireOf(internal);
    assert.equal(wire.error.details, null);
    assert.equal(testApi.trashPartialOf(clientErrorOf(wire)), null);
  });
});

describe("回溯记录 tab：新旧审计行口径（N11）", () => {
  /** @param {any[]} entries */
  const auditData = (entries) => ({
    loading: false,
    errorKey: null,
    errorParams: null,
    entries,
    expanded: {},
  });

  it("历史 audit 行（0.7.0 及以前）没有 removedMessageCount 时用中性「上下文记录」", () => {
    const legacy = testApi.normalizeAuditEntries({
      entries: [{ id: "old", time: 100, mode: "chat", removedCount: 9, tokens: 12 }],
    })[0];
    assert.equal(legacy.removedMessageCountKnown, false);
    const tree = testApi.AuditTab({ data: auditData([legacy]), api: noopApi(), t: tr });
    const text = elementText(tree);
    assert.ok(text.includes("audit.metaLegacy"), `历史行要用中性口径：${text}`);
    assert.ok(text.includes('"n":9'), `历史行应显示节点数 9：${text}`);
    assert.doesNotMatch(text, /audit\.meta\|/u, `历史行不能标成「用户/助手消息」：${text}`);
  });

  it("新 audit 行（有 removedMessageCount）仍用「用户/助手消息」并显示新口径", () => {
    const fresh = testApi.normalizeAuditEntries({
      entries: [
        { id: "new", time: 100, mode: "chat", removedCount: 9, removedMessageCount: 4, tokens: 12 },
      ],
    })[0];
    assert.equal(fresh.removedMessageCountKnown, true);
    const tree = testApi.AuditTab({ data: auditData([fresh]), api: noopApi(), t: tr });
    const text = elementText(tree);
    assert.ok(text.includes("audit.meta|"), `新行仍用 audit.meta：${text}`);
    assert.ok(text.includes('"n":4'), `新行应显示用户/助手消息数 4：${text}`);
    assert.doesNotMatch(text, /audit\.metaLegacy/u, text);
  });
});

describe("回溯记录 tab：文件动作审计行口径（N1）", () => {
  /** @param {any[]} entries */
  const auditData = (entries) => ({
    loading: false,
    errorKey: null,
    errorParams: null,
    entries,
    expanded: {},
  });

  /** 按 `data-kind` 找时间线节点的渲染树。 @param {any} tree @param {string} kind */
  const nodeOf = (tree, kind) =>
    elementsOf(tree).find(
      (element) =>
        String(element.props.className || "").includes("dsh-srw-tl-node") &&
        element.props["data-kind"] === kind,
    );

  it("trash-restore / trash-clear 行按动作显示徽章与文件口径，不再标成「对话」", () => {
    const entries = testApi.normalizeAuditEntries({
      entries: [
        {
          id: "restore",
          time: 300,
          action: "trash-restore",
          mode: "files",
          trashId: "tc-1",
          removedCount: null,
          files: {
            restored: ["a.txt"],
            trashed: [],
            skipped: [],
            failed: [{ path: "b.txt", reason: "destination already exists" }],
            rescueId: "res-2",
          },
        },
        {
          id: "clear",
          time: 200,
          action: "trash-clear",
          mode: "files",
          trashId: "tc-2",
          removedCount: null,
          files: { restored: [], trashed: [], skipped: [], failed: [], cleared: 2 },
          bytes: 2048,
          paths: ["m.txt", "n.txt"],
        },
        { id: "chat", time: 100, mode: "chat", removedCount: 9, tokens: 12 },
      ],
    });
    assert.deepEqual(
      entries.map((/** @type {any} */ entry) => [entry.id, entry.kind]),
      [
        ["restore", "trash-restore"],
        ["clear", "trash-clear"],
        ["chat", "chat"],
      ],
      "文件动作不能被归一化成 chat",
    );
    const clear = entries.find((/** @type {any} */ entry) => entry.id === "clear");
    assert.equal(clear.files.cleared, 2, "清空行的文件回执要保留 cleared 数");
    assert.equal(clear.bytes, 2048);
    assert.deepEqual(clear.paths, ["m.txt", "n.txt"]);

    const tree = testApi.AuditTab({ data: auditData(entries), api: noopApi(), t: tr });
    const restoreText = elementText(nodeOf(tree, "trash-restore"));
    assert.ok(
      restoreText.includes("timeline.kindTrashRestore"),
      `恢复行徽章要用「回收站恢复」：${restoreText}`,
    );
    assert.ok(
      restoreText.includes("timeline.trashRestoreMeta"),
      `恢复行要用文件动作口径：${restoreText}`,
    );
    assert.ok(restoreText.includes('"restored":1'), `恢复行应显示真实恢复数：${restoreText}`);
    assert.doesNotMatch(
      restoreText,
      /ghost\.mode\.chat/u,
      `恢复行不能标成「对话」：${restoreText}`,
    );
    assert.doesNotMatch(
      restoreText,
      /audit\.meta/u,
      `恢复行不能显示对话的撤回条数：${restoreText}`,
    );

    const clearText = elementText(nodeOf(tree, "trash-clear"));
    assert.ok(
      clearText.includes("timeline.kindTrashClear"),
      `清空行徽章要用「清空回收站」：${clearText}`,
    );
    assert.ok(
      clearText.includes("timeline.trashClearMeta"),
      `清空行要用「永久删除 N 个文件 · 字节」口径：${clearText}`,
    );
    assert.ok(clearText.includes('"cleared":2'), clearText);
    assert.ok(clearText.includes('"bytes":"2 KB"'), clearText);
    // 清空行的 restored/trashed 恒为 0，渲染「文件：还原 0、回收站 0…」只会误导；用 meta 表达。
    assert.doesNotMatch(clearText, /audit\.files/u, `清空行不渲染文件四态零值：${clearText}`);
    // 清空行可展开看被永久删除的路径（新行已有顶层 paths）。
    assert.ok(clearText.includes("audit.paths"), `清空行应能展开路径：${clearText}`);

    // 回归：普通对话行仍然是「对话」+ 中性节点口径。
    const chatText = elementText(nodeOf(tree, "chat"));
    assert.ok(chatText.includes("ghost.mode.chat"), chatText);
    assert.ok(chatText.includes("audit.metaLegacy"), chatText);
  });

  it("缺文件回执的旧文件动作行仍按动作显示徽章，不炸也不回落对话口径", () => {
    const entry = testApi.normalizeAuditEntries({
      entries: [{ id: "legacy-clear", time: 100, action: "trash-clear", mode: "files" }],
    })[0];
    assert.equal(entry.kind, "trash-clear");
    assert.equal(entry.files, null, "没有文件回执时保持 null（渲染层要能兜住）");
    const tree = testApi.AuditTab({ data: auditData([entry]), api: noopApi(), t: tr });
    const text = elementText(nodeOf(tree, "trash-clear"));
    assert.ok(text.includes("timeline.kindTrashClear"), text);
    assert.ok(text.includes("timeline.trashClearMeta"), text);
    assert.ok(text.includes('"cleared":0'), text);
    assert.doesNotMatch(text, /ghost\.mode\.chat/u, text);
    assert.doesNotMatch(text, /audit\.meta/u, text);
  });
});

describe("settings section (AUD-REW-16/17)", () => {
  it("SettingsTab: 低频设置与诊断收进默认收起的「更多设置」", () => {
    const prefs = {
      defaultMode: "chat",
      pageSize: 100,
      confirmOnList: true,
      recallEnabled: true,
    };
    const health = {
      loading: false,
      errorKey: null,
      errorParams: null,
      data: {
        ok: true,
        version: 1,
        pluginVersion: "0.8.8",
        usageAvailable: true,
        dataRoot: "/tmp/d",
        usage: { bytes: 1, entries: 2, sessions: 3, blobs: 4 },
        checks: [
          {
            name: "data root",
            nameKey: "health.dataRoot",
            ok: true,
            detail: "/tmp/d",
            detailKey: "",
            detailParams: {},
          },
          {
            name: "file storage",
            nameKey: "health.storage",
            ok: true,
            detail: "raw english",
            detailKey: "health.storageLine",
            detailParams: { bytes: 1, entries: 2, sessions: 3 },
          },
        ],
      },
    };
    const tree = testApi.SettingsTab({
      prefs,
      health,
      api: { updatePrefs: () => {}, loadHealth: () => {} },
      t: tr,
      onRefreshHealth: () => {},
    });
    const elements = elementsOf(tree);
    const details = elements.filter((element) => element.type === "details");
    assert.equal(details.length, 1);
    assert.equal(details[0].props["data-srw-more-settings"], "");
    assert.equal(details[0].props.open, undefined, "默认必须收起");
    assert.ok(elementText(details[0]).includes("settings.more"));
    const text = elementText(tree);
    // 诊断项标题走 nameKey、detail 走 detailKey（英文界面不再混中文/中文界面不再混英文）。
    assert.ok(text.includes("health.dataRoot"));
    assert.ok(text.includes("health.storageLine"));
    assert.ok(text.includes('settings.pluginVersion|{"version":"0.8.8"}'));
    assert.ok(text.includes('settings.schemaVersion|{"version":1}'));
    assert.ok(text.includes("settings.usage|"), "健康时仍显示占用");
    assert.equal(text.includes("settings.version"), false, "不再把 schema 版本标成 Version");
    assert.equal(text.includes("raw english"), false);
    // 首屏保留常用偏好。
    assert.ok(text.includes("settings.defaultMode"));
    assert.ok(text.includes("settings.recall"));
  });

  it("SettingsTab: 诊断显示真实插件版本与数据格式版本（中英文/旧 host 回退）", () => {
    const prefs = {
      defaultMode: "chat",
      pageSize: 100,
      confirmOnList: true,
      recallEnabled: true,
    };
    /** @param {"zh" | "en"} lang */
    const localizedT =
      (lang) =>
      (/** @type {string} */ key, /** @type {Record<string, any>} */ params = {}) => {
        const template = testApi.dictionaries[lang][key];
        if (typeof template !== "string") return key;
        return template.replace(/\{(\w+)\}/gu, (_match, name) => String(params[name] ?? ""));
      };
    const healthWith = (/** @type {Record<string, any>} */ data) => ({
      loading: false,
      errorKey: null,
      errorParams: null,
      data,
    });
    const data = {
      ok: true,
      version: 1,
      pluginVersion: "0.8.8",
      dataRoot: "/tmp/d",
      usage: { bytes: 1, entries: 2, sessions: 3, blobs: 4 },
      checks: [],
    };
    const props = {
      prefs,
      api: { updatePrefs: () => {}, loadHealth: () => {} },
      onRefreshHealth: () => {},
    };

    const zhText = elementText(
      testApi.SettingsTab({ ...props, health: healthWith(data), t: localizedT("zh") }),
    );
    assert.ok(zhText.includes("插件版本 0.8.8"), zhText);
    assert.ok(zhText.includes("数据格式 v1"), zhText);

    const enText = elementText(
      testApi.SettingsTab({ ...props, health: healthWith(data), t: localizedT("en") }),
    );
    assert.ok(enText.includes("Plugin version 0.8.8"), enText);
    assert.ok(enText.includes("Data format v1"), enText);

    // 旧 host 没有 pluginVersion：只显示数据格式版本，不显示假插件版本。
    const legacyText = elementText(
      testApi.SettingsTab({
        ...props,
        health: healthWith({ ...data, pluginVersion: undefined }),
        t: localizedT("zh"),
      }),
    );
    assert.equal(legacyText.includes("插件版本"), false, legacyText);
    assert.ok(legacyText.includes("数据格式 v1"), legacyText);
  });

  it("SettingsTab: usage 不可用时显示不可用提示，而不是全 0 占用", () => {
    const prefs = {
      defaultMode: "chat",
      pageSize: 100,
      confirmOnList: true,
      recallEnabled: true,
    };
    const health = {
      loading: false,
      errorKey: null,
      errorParams: null,
      data: {
        ok: false,
        version: 1,
        pluginVersion: "0.8.8",
        usageAvailable: false,
        dataRoot: "/tmp/d",
        usage: { bytes: 0, entries: 0, sessions: 0, blobs: 0 },
        checks: [
          {
            name: "private storage",
            nameKey: "health.storageInit",
            ok: false,
            detail: "refusing symlinked private storage directory",
            detailKey: "health.storageInitFailed",
            detailParams: { message: "refusing symlinked private storage directory" },
          },
        ],
      },
    };
    const tree = testApi.SettingsTab({
      prefs,
      health,
      api: { updatePrefs: () => {}, loadHealth: () => {} },
      t: tr,
      onRefreshHealth: () => {},
    });
    const text = elementText(tree);
    assert.ok(text.includes("settings.usageUnavailable"), text);
    assert.equal(text.includes("settings.usage|"), false, text);
    assert.ok(text.includes('settings.pluginVersion|{"version":"0.8.8"}'));
    assert.ok(text.includes("health.storageInitFailed"));
  });

  it("healthCheckLabel/Detail: 缺键时退回 host 的 name/detail", () => {
    const fallback = { name: "legacy check", detail: "legacy detail" };
    assert.equal(testApi.healthCheckLabel(fallback, tr), "legacy check");
    assert.equal(testApi.healthCheckDetail(fallback, tr), "legacy detail");
    assert.equal(testApi.healthCheckLabel(null, tr), "");
    assert.equal(testApi.healthCheckDetail(null, tr), "");
  });

  it("normalizeHealth: 保留 nameKey/detailKey/detailParams", () => {
    const view = testApi.normalizeHealth({
      ok: true,
      checks: [
        {
          name: "data root",
          nameKey: "health.dataRoot",
          ok: true,
          detail: "/tmp/d",
          detailKey: "health.storageLine",
          detailParams: { bytes: 1, entries: 2, sessions: 3 },
        },
      ],
      usage: {},
    });
    assert.equal(view.checks[0].nameKey, "health.dataRoot");
    assert.equal(view.checks[0].detailKey, "health.storageLine");
    assert.deepEqual(view.checks[0].detailParams, { bytes: 1, entries: 2, sessions: 3 });
    // 旧 host（只有 name/detail）也要能渲染。
    const legacy = testApi.normalizeHealth({ ok: true, checks: [{ name: "old", ok: true }] });
    assert.equal(legacy.checks[0].nameKey, "");
    assert.equal(legacy.checks[0].detailKey, "");
  });
});

describe("cold-start visibility (USIM-U3-01)", () => {
  /** 一条假的 inner chat builder，只记录最近一次 replace/apply 的 payload。 @returns {any} */
  function makeInnerBuilder() {
    return {
      empty: undefined,
      lastReplace: null,
      lastApply: null,
      replace(/** @type {any} */ payload) {
        this.lastReplace = payload;
        return payload;
      },
      apply(/** @type {any} */ payload) {
        this.lastApply = payload;
        return payload;
      },
      groupInput: () => undefined,
      publish: () => {},
    };
  }

  /** 宿主 chat 节点形状：shadowed 节点仍在（宿主 transcript 用原始事件），但没有 marker 节点。 */
  function makeNodes() {
    return [
      {
        key: "u:9",
        kind: "user",
        data: { seq: 9, source: { kind: "user" } },
        visibility: "visible",
      },
      {
        key: "a:17",
        kind: "assistant",
        data: { seq: 17 },
        visibility: "visible",
      },
      {
        key: "u:27",
        kind: "user",
        data: { seq: 27, source: { kind: "user" } },
        visibility: "visible",
      },
    ];
  }

  /** @param {any[]} nodes */
  function visibilityOf(nodes) {
    /** @type {Record<string, string>} */
    const out = {};
    for (const node of nodes) out[node.key] = node.visibility ?? "visible";
    return out;
  }

  it("cutsForSession: rebuild 时的 activeSession 优先于创建/记住的 sessionId", () => {
    const cutsRef = {
      get: (/** @type {any} */ id) => (id === "s1" ? [{ targetSeq: 9, markerSeq: 21 }] : []),
    };
    assert.equal(testApi.resolveCutSession(null, "s1", "s0"), "s1");
    assert.equal(testApi.resolveCutSession("s0", null, "s2"), "s0");
    assert.equal(testApi.resolveCutSession(null, null, "s2"), "s2");
    assert.equal(testApi.resolveCutSession(null, null, null), null);
    assert.deepEqual(testApi.cutsForSession(null, "s1", null, cutsRef), [
      { targetSeq: 9, markerSeq: 21 },
    ]);
    assert.deepEqual(testApi.cutsForSession("s0", null, null, cutsRef), []);
    assert.deepEqual(testApi.cutsForSession(null, null, null, cutsRef), []);
    assert.deepEqual(testApi.cutsForSession("s1", null, null, cutsRef), [
      { targetSeq: 9, markerSeq: 21 },
    ]);
  });

  it("冷启动：builder 先以 null 会话创建，宿主 cuts 到达后（rebuild）隐藏 shadowed 行", () => {
    const cutStore = testApi.createCutStore();
    const inner = makeInnerBuilder();
    const wrapper = new testApi.RewindVisibilityBuilder(inner, cutStore, null);
    const nodes = makeNodes();

    // ① 冷启动第一次渲染：宿主会话还没 resume、cuts 还没拉到 —— 什么都不知道。
    wrapper.replace({ nodes, timeline: {} });
    assert.deepEqual(visibilityOf(inner.lastReplace.nodes), {
      "u:9": "visible",
      "a:17": "visible",
      "u:27": "visible",
    });

    // ② seedCuts 成功：宿主 cuts 进 store，随后 rebuild 期间 activeSession = 会话 id。
    cutStore.set("s1", [{ targetSeq: 9, markerSeq: 21 }]);
    testApi.withActiveSession("s1", () => wrapper.replace({ nodes, timeline: {} }));
    assert.deepEqual(visibilityOf(inner.lastReplace.nodes), {
      "u:9": "hidden",
      "a:17": "hidden",
      "u:27": "visible",
    });

    // ③ rebuild 之后的流式 apply（activeSession 已复位）仍要记住会话 id，
    //    否则 hidden 会被全量替换回 visible。
    wrapper.apply({ upserts: nodes, timeline: {} });
    assert.deepEqual(visibilityOf(inner.lastApply.upserts), {
      "u:9": "hidden",
      "a:17": "hidden",
      "u:27": "visible",
    });
  });

  it("宿主说没有 cuts 时不隐藏任何行（不误伤）", () => {
    const cutStore = testApi.createCutStore();
    const inner = makeInnerBuilder();
    const wrapper = new testApi.RewindVisibilityBuilder(inner, cutStore, "s1");
    wrapper.replace({ nodes: makeNodes(), timeline: {} });
    assert.deepEqual(visibilityOf(inner.lastReplace.nodes), {
      "u:9": "visible",
      "a:17": "visible",
      "u:27": "visible",
    });
  });

  it("seedCuts: 冷启动第一次 RPC 失败后会重试，成功后再重建", async () => {
    const data = fixturesForSeed();
    const harness = applyHarness(data);
    harness.api.seedCuts("s1");
    await flush();
    // 不能断言「恰好一次」：并行跑测试时 `await flush()` 期间 300ms 退避可能已到，第二次也发出了。
    assert.ok(harness.calls.some((/** @type {any} */ call) => call.name === "cuts"));
    // 等退避重试（300ms 起步）。用轮询而不是固定 sleep：`pnpm -r` 并行跑测试时定时器可能被
    // 拖后，固定 700ms 会偶发假红（2026-11-29 实测）。
    const deadline = Date.now() + 5000;
    while (
      harness.calls.filter((/** @type {any} */ call) => call.name === "cuts").length < 2 &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const cutCalls = harness.calls.filter((/** @type {any} */ call) => call.name === "cuts");
    assert.ok(cutCalls.length >= 2, `expected a retry, got ${cutCalls.length}`);
    for (const call of cutCalls) assert.deepEqual(call.request, { sessionId: "s1" });
  });
});
