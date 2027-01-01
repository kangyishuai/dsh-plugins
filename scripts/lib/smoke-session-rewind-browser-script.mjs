// @ts-check
// session-rewind 冒烟的 browser.mjs **模板**（约 1.9k 行字符串）：从 smoke-session-rewind.mjs 迁出，
// 让冒烟主体保持可读规模，离 ARCH006 的 2,000 行上限更远（任务池 R-11 的同一手法）。
//
// 纯字符串构造：不碰宿主、不发请求；语法由 scripts/test/smoke-browser-scripts.test.js 渲染后
// `node --check` 守护（模板里正则少一层转义就会红）。
//
// 2027-01-01：大段静态浏览器脚本保存在模块级 String.raw 模板里，只在渲染时替换少量占位符，
// 这样 renderSessionRewindBrowserScript 保持很小，不触碰函数行数棘轮（ARCH018）。
import { AUTH_BOOTSTRAP_SOURCE, NOTICE_DISMISS_SOURCE } from "./browser-helpers.mjs";

const BROWSER_TEMPLATE = String.raw`(async () => {
// 失败/超时也必须关掉 TaskSpace：漏掉的 Page 会占满页面额度，把后续所有 web 冒烟卡到超时。
const checks = [];
let task = null;
let taskFinished = false;
const finishTask = async () => {
  if (taskFinished) return;
  taskFinished = true;
  await task?.finish({ keep: [] }).catch(() => {});
};
try {
task = await taskSpace("dsh smoke: session-rewind");
// ego 的 TaskSpace 有页面额度（8）。历史失败运行可能留下没关的页面，
// 攒满后所有断言都会以 "Page budget reached" 失败 —— 开跑前先清场。
for (const stale of await task.pages().catch(() => [])) {
  await stale.close().catch(() => {});
}
// task.page() 只能引用已存在的页面；本次运行自己新建一个，跑完关掉。
const page = await task.newPage();
const SHOTS = @@SHOTS_JSON@@;
const HOME = @@HOME_JSON@@;
// 期望文本从会话日志读：ego-browser 的 nodejs 运行时是完整 Node，可以直接 fs。
const { readFile, readdir } = await import("node:fs/promises");
const { join } = await import("node:path");
const { zstdDecompressSync, gunzipSync } = await import("node:zlib");
const decodeZstdFrames = @@DECODE_ZSTD@@;
const readSessionDigest = @@READ_DIGEST@@;
const digestDeps = {
  readFile: readFile,
  readdir: readdir,
  join: join,
  gunzipSync: gunzipSync,
  decodeZstdFrames: decodeZstdFrames,
};
const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail === undefined ? "" : String(detail) });
const shot = (name) => page.screenshot({ path: SHOTS + "/" + name + ".png" });
// ego 的浏览器 profile 会跨任务累积每个**临时宿主**的 dsh-auth cookie；请求头超限会返回 HTTP 431。
// 但绝不能清空整个浏览器：那是用户真实的浏览器 profile（.github.com / .claude.ai 等都在里面）。
// 只删 host 是 loopback 的 cookie（127.0.0.1 / localhost），也就是本脚本自己攒下来的那些。
const LABELS = {
  rewind: ["回退到此处", "Rewind to here"],
  dialogList: ["回溯", "Rewind"],
  dialogConfirm: ["回退到此处", "Rewind to here"],
  cancel: ["取消", "Cancel"],
  confirm: ["开始回退", "Start rewind"],
};
const matches = (text, list) => list.some((item) => String(text || "").trim() === item);
@@NOTICE_DISMISS_SOURCE@@
const dismiss = async () => {
  await dismissNoticesOn(page);
  for (let i = 0; i < 3; i++) { await page.keyboard.press("Escape"); await page.waitForTimeout(150); }
};
const expandWorkspaces = () => page.evaluate(() => {
  for (const el of document.querySelectorAll('[data-row-key^="workspace:"][aria-expanded="false"]')) el.click();
});
const sessionRows = () => page.evaluate(() =>
  [...document.querySelectorAll("[data-row-key^='session:']")].map((el) => el.getAttribute("data-row-key")));
// 条件轮询：负载高时固定 sleep 会读到 loading / 半渲染状态（2027-01-01 整批 gate 偶发失败的根因）。
// 所有「等待异步 UI」都走这里：既能等够，又在条件满足时立即继续。
const waitForValue = async (target, probe, accept, timeoutMs, intervalMs) => {
  const limit = typeof timeoutMs === "number" ? timeoutMs : 8000;
  const interval = typeof intervalMs === "number" ? intervalMs : 150;
  const deadline = Date.now() + limit;
  let value = await probe();
  while (!accept(value) && Date.now() < deadline) {
    await target.waitForTimeout(interval);
    value = await probe();
  }
  return value;
};
const waitForShell = (target, timeoutMs) => waitForValue(
  target,
  () => target.evaluate(() => ({
    workspaces: document.querySelectorAll('[data-row-key^="workspace:"]').length,
    sessions: document.querySelectorAll('[data-row-key^="session:"]').length,
  })),
  (value) => value.workspaces > 0,
  timeoutMs || 15000,
  200,
);
const openSession = async (rowKey) => {
  const expected = String(rowKey).startsWith("session:") ? String(rowKey).slice(8) : "";
  const ok = await page.evaluate((key) => {
    const row = document.querySelector('[data-row-key="' + key + '"]');
    if (!row) return false;
    row.scrollIntoView({ block: "center" });
    row.click();
    return true;
  }, rowKey);
  if (!ok || expected === "") return false;
  const state = await waitForValue(
    page,
    () => page.evaluate((id) => {
      const root = document.querySelector("[data-conversation-session]");
      return {
        session: root ? root.getAttribute("data-conversation-session") : null,
        composer: !!document.querySelector("[data-composer-input]"),
      };
    }, expected),
    (value) => value.session === expected && value.composer,
    8000,
    150,
  );
  return state.session === expected && state.composer;
};
const userBubbles = () => page.evaluate(() =>
  [...document.querySelectorAll('[data-chat-flow-kind="user"]')].map((row) => {
    const content = row.querySelector('[data-slot="conversation.chat.user.content"]');
    const buttons = [...row.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") || "").filter(Boolean);
    return { text: ((content || row).textContent || "").trim(), buttons };
  }));
const rewindButtons = () => page.evaluate((labels) => {
  const rows = [...document.querySelectorAll('[data-chat-flow-kind="user"]')];
  return rows.map((row) => [...row.querySelectorAll("button")].some((b) => labels.includes((b.getAttribute("aria-label") || "").trim())));
}, LABELS.rewind);
const clickRewindOn = (index) => page.evaluate(({ labels, target }) => {
  const rows = [...document.querySelectorAll('[data-chat-flow-kind="user"]')];
  const row = rows[target];
  if (!row) return false;
  const btn = [...row.querySelectorAll("button")].find((b) => labels.includes((b.getAttribute("aria-label") || "").trim()));
  if (!btn) return false;
  btn.click();
  return true;
}, { labels: LABELS.rewind, target: index });
const dialogInfo = () => page.evaluate(() => {
  const dlg = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find((d) => (d.className || "").includes("dsh-srw"));
  if (!dlg) return null;
  const rows = [...dlg.querySelectorAll(".dsh-srw-row")];
  const footerButtons = [...dlg.querySelectorAll("button")].map((b) => (b.textContent || "").trim()).filter(Boolean);
  const errorEl = dlg.querySelector(".dsh-srw-error");
  const searchEl = dlg.querySelector('input[type="search"]');
  const confirmBtn = [...dlg.querySelectorAll("button")].find((b) => {
    const label = (b.textContent || "").trim();
    return label === "开始回退" || label === "Start rewind";
  });
  const error = errorEl ? (errorEl.textContent || "").trim() : "";
  const listReady = dlg.querySelector(".dsh-srw-list") !== null;
  return {
    title: dlg.getAttribute("aria-label") || "",
    text: (dlg.textContent || "").replace(/\s+/g, " "),
    rows: rows.map((row) => (row.textContent || "").trim()),
    preview: (() => { const el = dlg.querySelector(".dsh-srw-preview"); return el ? (el.textContent || "").trim() : ""; })(),
    buttons: footerButtons,
    error: error,
    searchValue: searchEl ? String(searchEl.value || "") : null,
    listReady: listReady,
    listSettled: listReady || error !== "",
    confirmReady: !!confirmBtn && !confirmBtn.disabled,
  };
});
const waitForListDialog = (timeoutMs) => waitForValue(
  page,
  dialogInfo,
  (dialog) => dialog !== null &&
    matches(dialog.title, LABELS.dialogList) &&
    dialog.listSettled === true,
  timeoutMs || 12000,
  150,
);
const waitForConfirmDialog = (timeoutMs) => waitForValue(
  page,
  dialogInfo,
  (dialog) => dialog !== null &&
    matches(dialog.title, LABELS.dialogConfirm) &&
    (dialog.confirmReady === true || dialog.error !== ""),
  timeoutMs || 12000,
  150,
);
// 重载后宿主 shortcuts 服务与插件观察者的挂载晚于侧栏/会话 DOM；在它就绪前，
// 插件连 Esc Esc 都收不到，↑ 也不会触发召回。用一次真实的 Esc Esc → 取消作为
// 「快捷键接线已生效」的就绪探针，再测召回，避免把初始化窗口误判成召回回归。
const waitForRewindShortcutsReady = async (timeoutMs) => {
  const startedAt = Date.now();
  const deadline = startedAt + (typeof timeoutMs === "number" ? timeoutMs : 20000);
  let attempts = 0;
  let lastDialog = null;
  while (Date.now() < deadline) {
    attempts += 1;
    await page.evaluate(() => {
      const el = document.querySelector("[data-composer-input]");
      if (el && typeof el.focus === "function") el.focus();
    });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(120);
    await page.keyboard.press("Escape");
    const dialog = await waitForListDialog(700);
    lastDialog = dialog;
    if (dialog !== null) {
      await clickDialogButton(LABELS.cancel);
      await waitForValue(page, dialogInfo, (value) => value === null, 3000, 150);
      return {
        ready: true,
        attempts,
        ms: Date.now() - startedAt,
        rows: dialog.rows.length,
        error: dialog.error,
      };
    }
    await page.waitForTimeout(250);
  }
  return {
    ready: false,
    attempts,
    ms: Date.now() - startedAt,
    title: lastDialog ? lastDialog.title : null,
    error: lastDialog ? lastDialog.error : null,
  };
};
const clickDialogButton = (labels) => page.evaluate((list) => {
  const dlg = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find((d) => (d.className || "").includes("dsh-srw"));
  if (!dlg) return false;
  const btn = [...dlg.querySelectorAll("button")].find((b) => list.includes((b.textContent || "").trim()) && !b.disabled);
  if (!btn) return false;
  btn.click();
  return true;
}, labels);
const clickDialogRow = (index) => page.evaluate((target) => {
  const dlg = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find((d) => (d.className || "").includes("dsh-srw"));
  if (!dlg) return false;
  const rows = [...dlg.querySelectorAll(".dsh-srw-row")];
  if (!rows[target]) return false;
  rows[target].click();
  return true;
}, index);
const composerText = () => page.evaluate(() => {
  const el = document.querySelector("[data-composer-input]");
  return el ? (el.textContent || "") : "";
});
// —— 输入框召回断言用的浏览器侧辅助（↑/↓ 历史召回，非破坏性）——
// 统一用 textContent 判文本：Lexical 的空草稿渲染成空段落，innerText 只有一个换行，textContent 是空串。
const composerDetail = () => page.evaluate(() => {
  const el = document.querySelector("[data-composer-input]");
  if (!el) return { present: false, text: "", innerText: "", active: false, sessionAttr: null, caret: null, box: null, lineHeight: null };
  const selection = document.getSelection();
  let caret = null;
  const box = el.getBoundingClientRect();
  if (selection && selection.rangeCount > 0) {
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    caret = { top: rect.top, bottom: rect.bottom, height: rect.height };
  }
  const occurrence = el.closest ? el.closest("[data-conversation-session]") : null;
  const style = getComputedStyle(el);
  return {
    present: true,
    text: el.textContent || "",
    innerText: el.innerText || "",
    active: document.activeElement === el,
    collapsed: selection ? selection.isCollapsed : null,
    sessionAttr: occurrence ? occurrence.getAttribute("data-conversation-session") : null,
    caret: caret,
    box: { top: box.top, bottom: box.bottom, height: box.height },
    lineHeight: style.lineHeight,
  };
});
const selectRecallComposerContents = () => page.evaluate(() => {
  const el = document.querySelector("[data-composer-input]");
  if (!el) return false;
  el.focus();
  const selection = document.getSelection();
  if (!selection) return false;
  const range = document.createRange();
  range.selectNodeContents(el);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
});
// 清空草稿必须走真实按键：document.execCommand("delete") 只改 DOM、不改 Lexical 编辑器状态，
// 下一次宿主重渲染会把旧草稿“还”回来（实测会让后面「回溯回填」的既有断言失败）。
const clearRecallDraft = async () => {
  let state = await composerDetail();
  if (state.text.trim() === "") return { ok: true, text: state.text, attempts: 0 };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const selected = await selectRecallComposerContents();
    if (!selected) return { ok: false, text: state.text, attempts: attempt };
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(220);
    state = await composerDetail();
    if (state.text.trim() === "") return { ok: true, text: state.text, attempts: attempt + 1 };
  }
  return { ok: false, text: state.text, attempts: 3 };
};
const focusRecallComposer = async () => {
  await page.evaluate(() => {
    const el = document.querySelector("[data-composer-input]");
    if (!el) return false;
    el.focus();
    const selection = document.getSelection();
    if (!selection) return false;
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  });
  await page.waitForTimeout(200);
};
const putRecallCaretOnFirstLine = () => page.evaluate(() => {
  const el = document.querySelector("[data-composer-input]");
  if (!el) return false;
  el.focus();
  const selection = document.getSelection();
  if (!selection) return false;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const first = walker.nextNode();
  const range = document.createRange();
  if (first) range.setStart(first, 0);
  else range.selectNodeContents(el);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
});
const collapseRecallText = (value) => String(value === null || value === undefined ? "" : value).replace(/\s+/gu, " ").trim();
const sameRecallText = (left, right) => {
  const a = collapseRecallText(left);
  const b = collapseRecallText(right);
  return a.length > 0 && a === b;
};
const waitForRecallDraft = async (expected, timeoutMs) => {
  const deadline = Date.now() + (typeof timeoutMs === "number" ? timeoutMs : 3000);
  let state = await composerDetail();
  while (Date.now() < deadline) {
    if (sameRecallText(state.text, expected)) return state;
    await page.waitForTimeout(120);
    state = await composerDetail();
  }
  return state;
};
// 冷缓存召回在重载/切会话后依赖宿主 façade 与插件观察者就绪。极少数时机下第一次 ↑
// 落在初始化窗口里会被编辑器吞掉且不产生草稿；只在草稿仍为空时重发，最多等到总超时。
// 一旦有文本（无论是期望值还是宿主原生召回的错误值）就立刻停止，避免把错误结果掩盖成重试成功。
const pressRecallUpForDraft = async (expected, timeoutMs) => {
  const deadline = Date.now() + (typeof timeoutMs === "number" ? timeoutMs : 8000);
  let attempts = 0;
  let lastAttemptAt = 0;
  let state = null;
  while (Date.now() < deadline) {
    if (attempts === 0 || Date.now() - lastAttemptAt >= 800) {
      await page.keyboard.press("ArrowUp");
      attempts += 1;
      lastAttemptAt = Date.now();
    }
    await page.waitForTimeout(120);
    state = await composerDetail();
    if (sameRecallText(state.text, expected) || state.text.trim() !== "") break;
  }
  return { state: state === null ? await composerDetail() : state, attempts };
};
const recallDetail = (expected, state) => JSON.stringify({
  expected: collapseRecallText(expected).slice(0, 60),
  got: collapseRecallText(state && state.text).slice(0, 60),
  gotLen: String((state && state.text) || "").length,
  expectedLen: String(expected || "").length,
  active: state ? state.active : null,
  caret: state ? state.caret : null,
  box: state ? state.box : null,
  lineHeight: state ? state.lineHeight : null,
});
// 观察 ↑/↓ 在各阶段是否被 consume：element/document 冒泡（宿主 composer 内部）→ window-late
// （宿主 fixed input 派发之后，也就是插件观察者跑过之后）。用来断言「关掉设置后不再吞键」。
const installRecallKeyProbe = () => page.evaluate(() => {
  window.__recallStages = [];
  const record = (stage) => (event) => {
    if (event.code !== "ArrowUp" && event.code !== "ArrowDown") return;
    window.__recallStages.push({ stage: stage, code: event.code, prevented: event.defaultPrevented });
  };
  const el = document.querySelector("[data-composer-input]");
  if (!el) return false;
  if (window.__recallKeyProbeBound !== true) {
    window.__recallKeyProbeBound = true;
    el.addEventListener("keydown", record("element"));
    document.addEventListener("keydown", record("document"));
    window.addEventListener("keydown", record("window-late"));
  }
  return true;
});
const readRecallStages = () => page.evaluate(() => (window.__recallStages || []).slice());
const lastRecallStage = (stages, code, stage) => {
  const hits = (stages || []).filter((item) => item.code === code && item.stage === stage);
  return hits.length > 0 ? hits[hits.length - 1].prevented : null;
};

@@AUTH_BOOTSTRAP_SOURCE@@
const bootNav = await gotoWithAuthCookie(@@URL_JSON@@);
await waitForShell(page, 15000);
await dismiss();
await expandWorkspaces();
await waitForValue(page, sessionRows, (keys) => keys.length > 0, 8000, 200);
await shot("01-home");

// 找一个至少有两条用户消息、且带 ↶ 按钮的会话
const rows = await sessionRows();
let picked = null;
let probe = "no-session";
for (const rowKey of rows) {
  if (!(await openSession(rowKey))) continue;
  const bubbles = await waitForValue(page, userBubbles, (items) => items.length > 0, 3000, 150);
  const hasButton = (await rewindButtons()).some(Boolean);
  probe = rowKey + ":" + bubbles.length + ":" + hasButton;
  if (bubbles.length >= 2 && hasButton) {
    // 只接受「候选列表里至少有 2 条可达消息」的会话：最后一条作为按钮流程目标，
    // 剩余候选留给 Esc 流程，避免选中已被 compaction 遮蔽的目标。
    await page.evaluate(() => {
      const el = document.querySelector("[data-composer-input]");
      if (el && typeof el.focus === "function") el.focus();
    });
    await page.waitForTimeout(150);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(120);
    await page.keyboard.press("Escape");
    const candidateDialog = await waitForListDialog(10000);
    const candidates = candidateDialog ? candidateDialog.rows.length : 0;
    if (candidates > 0) await clickDialogButton(LABELS.cancel);
    if (candidates > 0) await waitForValue(page, dialogInfo, (dialog) => dialog === null, 3000, 150);
    probe += ":" + candidates;
    if (candidates >= 2) {
      picked = { rowKey, bubbles };
      break;
    }
  }
}
check("找到可回溯的会话（≥2 条用户消息且出现 ↶ 按钮）", picked !== null, probe);
if (picked === null) {
  await shot("02-no-candidate");
  await finishTask();
  console.log("SMOKE_RESULT " + JSON.stringify({ checks }));
  return;
}
await shot("02-session-open");

// 0) 输入框 ↑/↓ 召回历史输入（非破坏性）：必须放在任何回溯之前，会话历史才完整。
//    期望文本从**会话日志**里读（不硬编码句子），并剔除已被既有 cuts 遮蔽的消息。
//    注意：上面选中的 picked 会话可能整段已经被回溯过（用户消息都被 cuts 遮蔽），召回历史为空；
//    所以这里单独挑一个「≥2 条未回滚用户消息」的会话，测完再切回 picked，不干扰后续流程。
const recallDigestOf = (sessionId) => readSessionDigest({ home: HOME, sessionId: sessionId }, digestDeps);
const recallCandidates = [picked.rowKey].concat(rows.filter((key) => key !== picked.rowKey));
let recallPickRow = null;
let recallDigestBefore = null;
for (let i = 0; i < recallCandidates.length; i += 1) {
  let candidateDigest = null;
  try {
    candidateDigest = await recallDigestOf(recallCandidates[i].replace("session:", ""));
  } catch (_error) {
    candidateDigest = null;
  }
  if (candidateDigest && Array.isArray(candidateDigest.visibleTexts) && candidateDigest.visibleTexts.length >= 2) {
    recallPickRow = recallCandidates[i];
    recallDigestBefore = candidateDigest;
    break;
  }
}
check(
  "召回：找到含 ≥2 条未回滚用户消息的会话",
  recallPickRow !== null && recallDigestBefore !== null,
  recallDigestBefore ? "visible=" + recallDigestBefore.visibleTexts.length : "临时 profile 里没有可召回的会话",
);
const recallPrompts = recallDigestBefore && Array.isArray(recallDigestBefore.visibleTexts) ? recallDigestBefore.visibleTexts : [];
const recallNewest = recallPrompts.length > 0 ? recallPrompts[recallPrompts.length - 1] : "";
const recallPrevious = recallPrompts.length > 1 ? recallPrompts[recallPrompts.length - 2] : "";
const recallSessionId = recallPickRow === null ? "" : recallPickRow.replace("session:", "");
const recallSameSession = recallPickRow === picked.rowKey;
if (recallPickRow !== null && !recallSameSession) {
  await openSession(recallPickRow);
  await page.waitForTimeout(1400);
}
if (recallPickRow !== null) {
  const recallBubblesBefore = await userBubbles();
  // A1：空草稿按 ↑ → 最新一条用户输入
  const clearedForA1 = await clearRecallDraft();
  await focusRecallComposer();
  const composerReady = await composerDetail();
  check(
    "召回前提：输入框已聚焦、草稿为空、能定位当前会话",
    clearedForA1.ok === true &&
      composerReady.present === true &&
      composerReady.active === true &&
      composerReady.text.trim() === "" &&
      composerReady.sessionAttr === recallSessionId,
    JSON.stringify({
      cleared: clearedForA1.ok,
      active: composerReady.active,
      sessionAttr: composerReady.sessionAttr,
      expectedSession: recallSessionId,
      draft: composerReady.text.slice(0, 40),
    }),
  );
  await installRecallKeyProbe();
  const a1Recall = await pressRecallUpForDraft(recallNewest, 10000);
  const afterA1 = a1Recall.state;
  const stagesA1 = await readRecallStages();
  check(
    "空草稿按 ↑ 召回最新一条用户输入",
    sameRecallText(afterA1.text, recallNewest),
    recallDetail(recallNewest, afterA1) + " attempts=" + a1Recall.attempts + " stages=" + JSON.stringify(stagesA1),
  );
  // A2：再按 ↑ → 上一条
  await page.keyboard.press("ArrowUp");
  const afterA2 = await waitForRecallDraft(recallPrevious, 3000);
  check(
    "再按 ↑ 往前走一条用户输入",
    sameRecallText(afterA2.text, recallPrevious),
    recallDetail(recallPrevious, afterA2),
  );
  // A3：↓ → 最新一条；再 ↓ → 还原原来的空草稿
  await page.keyboard.press("ArrowDown");
  const afterA3a = await waitForRecallDraft(recallNewest, 3000);
  await page.keyboard.press("ArrowDown");
  const afterA3b = await waitForRecallDraft("", 3000);
  check(
    "按 ↓ 回到最新一条、再按 ↓ 还原原来的空草稿",
    sameRecallText(afterA3a.text, recallNewest) && afterA3b.text.trim() === "",
    JSON.stringify({
      forward: recallDetail(recallNewest, afterA3a),
      restoredText: afterA3b.text.slice(0, 20),
      restoredInnerText: afterA3b.innerText.slice(0, 20),
    }),
  );
  // A4：非空草稿 + 光标在第一行 → ↑ 召回；一路 ↓ 到底原样还回草稿
  const ownDraft = "召回草稿 keep-me " + Date.now();
  const clearedForA4 = await clearRecallDraft();
  await page.keyboard.insertText(ownDraft);
  await page.waitForTimeout(300);
  await putRecallCaretOnFirstLine();
  await page.waitForTimeout(200);
  const beforeA4 = await composerDetail();
  await page.keyboard.press("ArrowUp");
  const afterA4recall = await waitForRecallDraft(recallNewest, 3000);
  let afterA4restore = await composerDetail();
  for (let i = 0; i <= recallPrompts.length + 1; i += 1) {
    if (afterA4restore.text.trim() === ownDraft) break;
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(200);
    afterA4restore = await composerDetail();
    if (afterA4restore.text.trim() === ownDraft) break;
  }
  check(
    "非空草稿（光标在第一行）按 ↑ 也能召回",
    clearedForA4.ok === true && beforeA4.text.trim() === ownDraft && sameRecallText(afterA4recall.text, recallNewest),
    recallDetail(recallNewest, afterA4recall) + " draft=" + JSON.stringify(beforeA4.text.slice(0, 40)),
  );
  check(
    "按 ↓ 到底原样还回用户自己的草稿（stash/restore）",
    afterA4restore.text.trim() === ownDraft,
    JSON.stringify({ expected: ownDraft, restored: afterA4restore.text.slice(0, 60), caret: afterA4restore.caret }),
  );
  // A5：非破坏性——没有新增 user/message、没有回溯标记、对话行数不变
  const clearedAfterA4 = await clearRecallDraft();
  await page.waitForTimeout(1200);
  let digestAfterRecall = await recallDigestOf(recallSessionId);
  await page.waitForTimeout(900);
  const digestAfterRecallLate = await recallDigestOf(recallSessionId);
  const sameSeqList = (left, right) => JSON.stringify(left || []) === JSON.stringify(right || []);
  const bubblesAfterRecall = await userBubbles();
  const dialogAfterRecall = await dialogInfo();
  const toastAfterRecall = await page.evaluate(() => {
    const el = document.querySelector(".dsh-srw-toast");
    return el ? (el.textContent || "").trim() : "";
  });
  const nonDestructive =
    clearedAfterA4.ok === true &&
    digestAfterRecall !== null &&
    digestAfterRecallLate !== null &&
    sameSeqList(digestAfterRecall.userMessageSeqs, recallDigestBefore.userMessageSeqs) &&
    sameSeqList(digestAfterRecallLate.userMessageSeqs, recallDigestBefore.userMessageSeqs) &&
    sameSeqList(digestAfterRecallLate.humanSeqs, recallDigestBefore.humanSeqs) &&
    digestAfterRecall.markerCount === recallDigestBefore.markerCount &&
    digestAfterRecallLate.markerCount === recallDigestBefore.markerCount &&
    bubblesAfterRecall.length === recallBubblesBefore.length &&
    dialogAfterRecall === null &&
    toastAfterRecall === "";
  check(
    "召回全程非破坏：无新 user/message、无回溯标记、对话行数不变",
    nonDestructive,
    JSON.stringify({
      userMessagesBefore: (recallDigestBefore.userMessageSeqs || []).length,
      userMessagesAfter: digestAfterRecall ? (digestAfterRecall.userMessageSeqs || []).length : null,
      humanBefore: (recallDigestBefore.humanSeqs || []).length,
      humanAfterLate: digestAfterRecallLate ? (digestAfterRecallLate.humanSeqs || []).length : null,
      maxSeqBefore: recallDigestBefore.maxSeq,
      maxSeqAfter: digestAfterRecall ? digestAfterRecall.maxSeq : null,
      markersBefore: recallDigestBefore.markerCount,
      markersAfter: digestAfterRecall ? digestAfterRecall.markerCount : null,
      bubblesBefore: recallBubblesBefore.length,
      bubblesAfter: bubblesAfterRecall.length,
      dialogOpen: dialogAfterRecall !== null,
      toast: toastAfterRecall,
    }),
  );
  // A6：关掉设置里的召回开关后，↑ 既不吞键也不填草稿（降级为纯光标移动）
// 打开 设置 → 会话回溯 分节（偏好与诊断都在这里；抽屉里已不再有「设置」页签）。
const openRewindSettings = () =>
  page.evaluate(async () => {
    const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const waitUntil = async (probe, timeoutMs) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (probe()) return true;
        await sleepMs(150);
      }
      return probe();
    };
    const opener = '[data-shortcut-modal="settings"]';
    const isOpen = () => Boolean(document.querySelector(opener));
    if (!isOpen()) {
      const account = [...document.querySelectorAll("button")].find(
        (b) => (b.getAttribute("aria-label") || "") === "账号菜单",
      );
      if (account) {
        account.click();
        await waitUntil(() => Boolean([...document.querySelectorAll('[role="menu"] button, [role="menuitem"]')].find(
          (el) => (el.textContent || "").trim().startsWith("设置"),
        )), 4000);
        const item = [...document.querySelectorAll('[role="menu"] button, [role="menuitem"]')].find(
          (el) => (el.textContent || "").trim().startsWith("设置"),
        );
        if (item) {
          item.click();
          await waitUntil(isOpen, 5000);
        }
      }
    }
    if (!isOpen()) return "no-settings-panel";
    const shell = document.querySelector(opener);
    let nav = null;
    const navDeadline = Date.now() + 4000;
    while (!nav && Date.now() < navDeadline) {
      nav = [...shell.querySelectorAll("button")].find(
        (b) => (b.textContent || "").trim() === "会话回溯",
      );
      if (!nav) await sleepMs(150);
    }
    if (!nav) return "no-section-nav";
    nav.click();
    const ready = await waitUntil(() => Boolean(document.querySelector("[data-srw-settings]")), 8000);
    return ready ? "ok" : "no-section";
  });

const closeRewindSettings = () =>
  page.evaluate(async () => {
    const panel = document.querySelector('[data-shortcut-modal="settings"]');
    if (!panel) return;
    const close = [...panel.querySelectorAll("button")].find(
      (b) => (b.textContent || "").trim() === "关闭",
    );
    if (close) close.click();
    const deadline = Date.now() + 3000;
    while (document.querySelector('[data-shortcut-modal="settings"]') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  });


  const drawerOpenedForRecall = await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("回溯面板"));
    if (!btn) return false;
    btn.click();
    return true;
  });
  const settingsOpenedForRecall = await openRewindSettings();
  const recallToggleOff = await page.evaluate(() => {
    const panel = document.querySelector("[data-srw-settings]");
    if (!panel) return "no-section";
    const label = [...panel.querySelectorAll("label")].find((el) => /召回|recalls earlier/iu.test(el.textContent || ""));
    const box = label ? label.querySelector('input[type="checkbox"]') : null;
    if (!box) return "no-checkbox";
    if (box.checked) box.click();
    return box.checked ? "still-checked" : "unchecked";
  });
  await page.waitForTimeout(500);
  await closeRewindSettings();
  const recallPrefsOff = await page.evaluate(() => localStorage.getItem("dsh-session-rewind.prefs.v1"));
  const clearedForA6 = await clearRecallDraft();
  await focusRecallComposer();
  await installRecallKeyProbe();
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(1200);
  const afterA6 = await composerDetail();
  const stagesA6 = await readRecallStages();
  const consumedA6 = lastRecallStage(stagesA6, "ArrowUp", "window-late");
  // 0.3.0 的编辑器先于 window 固定快捷键处理空草稿。必须在元素阶段已消费且填的是最新输入；
  // 旧版没有原生召回，仍要求空草稿、未消费。两种情况下插件都不能吃掉键。
  const editorConsumed = lastRecallStage(stagesA6, "ArrowUp", "element");
  check(
    "关掉插件召回后空草稿 ↑ 只保留编辑器原有行为",
    drawerOpenedForRecall === true &&
      recallToggleOff === "unchecked" &&
      /"recallEnabled":false/u.test(recallPrefsOff || "") &&
      clearedForA6.ok === true &&
      editorConsumed !== null && consumedA6 === editorConsumed &&
      (editorConsumed ? sameRecallText(afterA6.text, recallNewest) : afterA6.text.trim() === ""),
    JSON.stringify({
      drawerOpened: drawerOpenedForRecall,
      toggle: recallToggleOff,
      prefs: (recallPrefsOff || "").slice(0, 120),
      draft: afterA6.text.slice(0, 40),
      consumedAtWindow: consumedA6,
      stages: stagesA6,
    }),
  );
  // 非空草稿是插件独有的接管条件。复用 A4 的同一输入，确认关闭后不改草稿也不吞键。
  await clearRecallDraft();
  await focusRecallComposer();
  await page.keyboard.insertText(ownDraft);
  await waitForRecallDraft(ownDraft, 3000);
  await putRecallCaretOnFirstLine();
  await installRecallKeyProbe();
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(500);
  const untouched = await composerDetail();
  const ownStages = await readRecallStages();
  check(
    "关掉插件召回后非空草稿 ↑ 不改写、不吞键",
    untouched.text.trim() === ownDraft && lastRecallStage(ownStages, "ArrowUp", "window-late") === false,
    JSON.stringify({ stages: ownStages, text: untouched.text.slice(0, 40) }),
  );
  // 恢复开关，免得污染后面的既有断言（设置页偏好恢复那段）
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("回溯面板"));
    if (btn) btn.click();
  });
  await openRewindSettings();
  const recallToggleOn = await page.evaluate(() => {
    const panel = document.querySelector("[data-srw-settings]");
    if (!panel) return "no-section";
    const label = [...panel.querySelectorAll("label")].find((el) => /召回|recalls earlier/iu.test(el.textContent || ""));
    const box = label ? label.querySelector('input[type="checkbox"]') : null;
    if (!box) return "no-checkbox";
    if (!box.checked) box.click();
    return box.checked ? "checked" : "still-unchecked";
  });
  await page.waitForTimeout(500);
  const recallPrefsOn = await page.evaluate(() => localStorage.getItem("dsh-session-rewind.prefs.v1"));
  check(
    "召回设置可以恢复为开启",
    recallToggleOn === "checked" && /"recallEnabled":true/u.test(recallPrefsOn || ""),
    JSON.stringify({ toggle: recallToggleOn, prefs: (recallPrefsOn || "").slice(0, 120) }),
  );
  await closeRewindSettings();
  await clearRecallDraft();
  // 关掉设置面板后焦点不一定回到输入框（原来关的是抽屉，焦点会还回去）。
  await focusRecallComposer();
  const leftoverRecallDraft = await composerDetail();
  check(
    "召回测试后草稿清空（不残留影响后续回溯回填）",
    leftoverRecallDraft.text.trim() === "" && leftoverRecallDraft.active === true,
    JSON.stringify({ draft: leftoverRecallDraft.text.slice(0, 40), active: leftoverRecallDraft.active }),
  );

  await shot("02b-composer-recall");
}
if (recallPickRow !== null && !recallSameSession) {
  await openSession(picked.rowKey);
  await waitForValue(page, userBubbles, (items) => items.length === picked.bubbles.length, 6000, 150);
}

// 多视图一致性：在**另一个真实标签页**里打开同一个会话（它会在挂载时 seed 一次宿主 cuts），
// 然后在主标签页回溯，检查它不用刷新也会把这些行隐藏掉。
let page2 = null;
let tab2Before = -1;
try {
  page2 = await task.newPage();
  // 偶发 0 行（真机跑 gate:all 时出现过）：第二页刚起来时侧栏/会话还没渲染完，
  // 单次点击会落空。重试「展开 + 点行 + 量行数」，最多 3 轮（每轮重新导航，避免停在半加载态）。
  const page2Session = String(picked.rowKey).replace("session:", "");
  for (let attempt = 0; attempt < 3 && tab2Before <= 0; attempt += 1) {
    await page2.goto(@@URL_JSON@@);
    await waitForShell(page2, 15000);
    await dismissNoticesOn(page2);
    await page2.evaluate(() => {
      for (const el of document.querySelectorAll('[data-row-key^="workspace:"][aria-expanded="false"]')) el.click();
    });
    const rowReady = await waitForValue(
      page2,
      () => page2.evaluate((key) => !!document.querySelector('[data-row-key="' + key + '"]'), picked.rowKey),
      (ready) => ready === true,
      8000,
      200,
    );
    if (!rowReady) continue;
    await page2.evaluate((key) => {
      const row = document.querySelector('[data-row-key="' + key + '"]');
      if (row) { row.scrollIntoView({ block: "center" }); row.click(); }
    }, picked.rowKey);
    const synced = await waitForValue(
      page2,
      () => page2.evaluate((id) => {
        const root = document.querySelector("[data-conversation-session]");
        return {
          session: root ? root.getAttribute("data-conversation-session") : null,
          bubbles: document.querySelectorAll('[data-chat-flow-kind="user"]').length,
        };
      }, page2Session),
      (value) => value.session === page2Session && value.bubbles > 0,
      10000,
      200,
    );
    tab2Before = synced.bubbles;
  }
} catch (_error) {
  page2 = null;
}
check("第二个标签页打开了同一个会话", tab2Before > 0, String(tab2Before));

// 1) ↶ 按钮 → 确认框 → 回退到倒数第二条用户消息
const composerBefore = await composerText();
const clicked = await clickRewindOn(picked.bubbles.length - 1);
const confirmDialog = await waitForConfirmDialog(12000);
check("点击 ↶ 打开确认框", clicked && confirmDialog !== null && matches(confirmDialog.title, LABELS.dialogConfirm), JSON.stringify(confirmDialog && { title: confirmDialog.title, ready: confirmDialog.confirmReady, error: confirmDialog.error }));
check("确认框写明影响面", confirmDialog !== null && /移除|Remove/u.test(confirmDialog.text), confirmDialog && confirmDialog.text.slice(0, 120));
// B1：新文案是「将截断 N 条上下文记录（撤回 M 条用户/助手消息）」；同时接受旧口径。
check(
  "确认框展示预览（截断上下文记录 / 撤回用户或助手消息）",
  confirmDialog !== null && /将截断|将撤回|truncates|withdraws/iu.test(confirmDialog.text),
  confirmDialog && confirmDialog.text.slice(0, 160),
);
const modeInfo = await page.evaluate(() => {
  const dialog = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find((d) => (d.className || "").includes("dsh-srw"));
  if (!dialog) return null;
  const radios = [...dialog.querySelectorAll('input[type="radio"]')].map((r) => ({ value: r.value, disabled: r.disabled, checked: r.checked }));
  return { radios, text: (dialog.textContent || "").replace(/\s+/g, " ") };
});
check("确认框有仅对话/对话+文件两个范围", modeInfo !== null && modeInfo.radios.length === 2, JSON.stringify(modeInfo && modeInfo.radios));
// B1：新文案是「本轮没有可追踪的文件改动」；同时接受旧口径。
check(
  "没有可追踪的文件改动时文件模式被禁用",
  modeInfo !== null &&
    modeInfo.radios.some((r) => r.value === "both" && r.disabled) &&
    /没有可追踪|No trackable|无文件变更|No file changes/iu.test(modeInfo.text),
  JSON.stringify(modeInfo && modeInfo.radios),
);
const recoveryInfo = await page.evaluate(() => {
  const dialog = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find((d) => (d.className || "").includes("dsh-srw"));
  if (!dialog) return null;
  const recoverable = dialog.querySelector("[data-rewind-recoverable]");
  const primary = dialog.querySelector(".dsh-srw-btn-primary");
  const autofocus = dialog.querySelector("[data-modal-autofocus]");
  return {
    recoverable: recoverable ? (recoverable.textContent || "").trim() : "",
    primaryPresent: !!primary,
    autofocusPresent: !!autofocus,
    autofocusIsPrimary: !!autofocus && autofocus === primary,
    focusInDialog: dialog.contains(document.activeElement),
    focusOnAutofocus: autofocus === document.activeElement,
  };
});
// B1：默认 chat 模式只有「撤回不可撤销、内容留在已撤回页签」这一行；只有 both（且该会话
// 有 tracked 文件）才追加「救援点/回收站」那一行。断言按当前选中的模式分档。
const recoverableHasFileLine = recoveryInfo !== null && /救援点|rescue|回收站|trash/iu.test(recoveryInfo.recoverable);
const bothSelected = modeInfo !== null && modeInfo.radios.some((r) => r.value === "both" && r.checked === true);
check(
  "确认框写明「撤回不可撤销、内容留在已撤回页签」（可恢复性基础行）",
  recoveryInfo !== null && /撤回|withdrawn/iu.test(recoveryInfo.recoverable),
  JSON.stringify(recoveryInfo),
);
check(
  "可恢复性文案按模式分档（chat 不出现文件救援点 / both 必含）",
  bothSelected ? recoverableHasFileLine : !recoverableHasFileLine,
  JSON.stringify({ bothSelected, recoverable: recoveryInfo && recoveryInfo.recoverable }),
);
const trackingScope = await page.evaluate(() => {
  const dialog = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find((d) => (d.className || "").includes("dsh-srw"));
  if (!dialog) return null;
  const el = dialog.querySelector("[data-srw-tracking-scope]");
  return {
    present: !!el,
    text: el ? (el.textContent || "").replace(/\s+/g, " ").trim() : "",
  };
});
check(
  "确认框写明文件追踪范围（write/edit/apply_patch；bash/子代理不追踪，USIM-U2-03/U3-08）",
  trackingScope !== null &&
    trackingScope.present === true &&
    /write/iu.test(trackingScope.text) &&
    /apply_patch|编辑|edit/iu.test(trackingScope.text),
  JSON.stringify(trackingScope).slice(0, 240),
);
check(
  "确认框默认聚焦主按钮（data-modal-autofocus，AUD-REW-07）",
  recoveryInfo !== null && recoveryInfo.autofocusIsPrimary === true && recoveryInfo.focusOnAutofocus === true,
  JSON.stringify(recoveryInfo),
);
const tabTrap = await page.evaluate(() => {
  const dialog = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find((d) => (d.className || "").includes("dsh-srw"));
  if (!dialog) return null;
  const nodes = [...dialog.querySelectorAll('button:not([disabled]), input:not([disabled])')];
  const last = nodes[nodes.length - 1];
  if (!last) return null;
  last.focus();
  last.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  return {
    inside: dialog.contains(document.activeElement),
    active: (document.activeElement && document.activeElement.textContent || "").trim(),
  };
});
check("确认框 Tab 不穿透（焦点在框内环绕，AUD-REW-07）", tabTrap?.inside === true, JSON.stringify(tabTrap));
const resendBox = await page.evaluate(() => {
  const box = document.querySelector('.dsh-srw-dialog input[data-rewind-resend="true"]');
  return box ? { present: true, checked: box.checked } : { present: false, checked: false };
});
check(
  "确认框提供「回退后立即重发」且默认不勾选",
  resendBox.present === true && resendBox.checked === false,
  JSON.stringify(resendBox),
);
const targetHead = confirmDialog && confirmDialog.preview ? confirmDialog.preview.slice(0, 6) : "";
await shot("03-confirm-dialog");
const confirmed = await clickDialogButton(LABELS.confirm);
const firstRewindResult = await waitForValue(
  page,
  async () => ({
    dialog: await dialogInfo(),
    bubbles: await userBubbles(),
    composer: await composerText(),
    toast: await page.evaluate(() => {
      const el = document.querySelector(".dsh-srw-toast");
      return el ? (el.textContent || "").trim() : "";
    }),
  }),
  (state) => state.dialog === null && state.bubbles.length === picked.bubbles.length - 1,
  15000,
  200,
);
const after = firstRewindResult.bubbles;
const composerAfter = targetHead.length >= 1
  ? await waitForValue(page, composerText, (text) => text.includes(targetHead), 3000, 150)
  : firstRewindResult.composer;
const toastAfter = firstRewindResult.toast;
check(
  "确认后对话被截断（目标行消失）",
  confirmed === true && after.length === picked.bubbles.length - 1,
  after.length + "/" + (picked.bubbles.length - 1) + (firstRewindResult.dialog ? " dialog=" + firstRewindResult.dialog.title + " err=" + firstRewindResult.dialog.error : ""),
);
check(
  "确认后输入框回填目标消息文本",
  targetHead.length >= 1 && composerAfter.includes(targetHead),
  JSON.stringify({ targetHead, composerBefore, composerAfter: composerAfter.slice(0, 80), toast: toastAfter }),
);
check("标记占位行没有出现在对话里", !after.some((item) => (item.text || "").includes("(empty message)")), "");

// 多视图一致性：回溯成功后要往 localStorage 写广播，其它标签页据此重新拉宿主 cuts。
const broadcast = await page.evaluate(() => {
  const raw = window.localStorage.getItem("dsh-session-rewind.cut-broadcast.v1");
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (_error) {
    return { broken: true };
  }
});
check(
  "回溯成功后写入跨视图广播（localStorage）",
  broadcast !== null && typeof broadcast.sessionId === "string" && broadcast.sessionId.length > 0,
  JSON.stringify(broadcast),
);
// 模拟另一个标签页收到 storage 事件：不应报错，且被撤回的行仍然隐藏。
const afterBroadcast = await page.evaluate(async (raw) => {
  try {
    window.dispatchEvent(new StorageEvent("storage", { key: "dsh-session-rewind.cut-broadcast.v1", newValue: raw }));
    await new Promise((resolve) => setTimeout(resolve, 900));
    return { ok: true, users: document.querySelectorAll('[data-chat-flow-kind="user"]').length };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}, JSON.stringify(broadcast));
// 断言的是「重新求值没有坏、且不会再显示更多行」，不是「行数等于广播前的快照」——
// 收到的广播会让客户端按**宿主** cuts 重算，宿主可能知道比本地更多的折叠区间（例如这个临时
// 会话本身就是从已有回溯的真实会话复制来的），此时多隐藏几行才是正确的。
check(
  "收到其它视图广播后按宿主 cuts 重新求值且不报错",
  afterBroadcast?.ok === true && afterBroadcast.users <= after.length,
  JSON.stringify({ after: after.length, ...afterBroadcast }),
);
// 真两标签页：第二个标签页没刷新，也应靠广播 + 宿主 cuts 自动同步。
// 判据是「两个视图看到的一致」，而不是「等于某个快照」。
let tab2After = -1;
let tab1After = -1;
if (page2 !== null) {
  const syncedTabs = await waitForValue(
    page,
    async () => ({
      tab2: await page2.evaluate(() => document.querySelectorAll('[data-chat-flow-kind="user"]').length),
      tab1: await page.evaluate(() => document.querySelectorAll('[data-chat-flow-kind="user"]').length),
    }),
    (state) => state.tab2 === state.tab1,
    8000,
    200,
  );
  tab2After = syncedTabs.tab2;
  tab1After = syncedTabs.tab1;
  await page2.screenshot({ path: SHOTS + "/05-second-tab-synced.png" }).catch(() => {});
}
check(
  "另一个标签页无需刷新即同步（真两标签页，两视图一致）",
  page2 !== null && tab2Before > 0 && tab2After === tab1After,
  JSON.stringify({ tab2Before, tab2After, tab1After }),
);
await shot("04-after-button-rewind");
// 关掉第二个标签页：ego 的 TaskSpace 有页面额度（8），不关会随每轮冒烟累积，
// 最终 "Page budget reached" 让后面的断言全部失败（本次排查就是这样踩到的）。
if (page2) {
  await page2.close().catch(() => {});
  page2 = null;
}

// 1b) 回溯面板：已撤回 / 回溯记录 / 救援点 / 设置
const drawerOpened = await page.evaluate(() => {
  const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("回溯面板"));
  if (!btn) return false;
  btn.click();
  return true;
});
const drawer = await waitForValue(
  page,
  () => page.evaluate(() => {
    const root = document.querySelector(".dsh-srw-drawer");
    if (!root) return null;
    return {
      text: (root.textContent || "").replace(/\s+/g, " "),
      tabs: [...root.querySelectorAll(".dsh-srw-tab")].map((t) => (t.textContent || "").trim()),
    };
  }),
  (value) => value !== null && value.tabs.length >= 3,
  6000,
  150,
);
check("会话头部图标打开回溯面板", drawerOpened && drawer !== null, JSON.stringify(drawer && drawer.tabs));
check("回溯面板包含三个页签（设置已迁出）", drawer !== null && ["已撤回", "回溯记录", "救援点"].every((tab) => drawer.tabs.includes(tab)) && !drawer.tabs.includes("设置"), JSON.stringify(drawer && drawer.tabs));
const auditTab = await page.evaluate(() => {
  const tab = [...document.querySelectorAll(".dsh-srw-tab")].find((t) => (t.textContent || "").trim() === "回溯记录");
  if (!tab) return false;
  tab.click();
  return true;
});
const auditText = await waitForValue(
  page,
  () => page.evaluate(() => {
    const root = document.querySelector(".dsh-srw-drawer");
    return root ? (root.textContent || "").replace(/\s+/g, " ") : "";
  }),
  (text) => (/仅对话|Conversation/u.test(text) && /条|message/u.test(text)),
  6000,
  150,
);
check("回溯记录页签出现本次回执", auditTab && /仅对话|Conversation/u.test(auditText) && /条|message/u.test(auditText), auditText.slice(0, 160));
const rescuesTab = await page.evaluate(() => {
  const tab = [...document.querySelectorAll(".dsh-srw-tab")].find((t) => (t.textContent || "").trim() === "救援点");
  if (!tab) return { clicked: false };
  tab.click();
  return { clicked: true };
});
const trashSection = await waitForValue(
  page,
  () => page.evaluate(() => {
    const root = document.querySelector(".dsh-srw-drawer");
    const section = root ? root.querySelector("[data-srw-trash]") : null;
    return {
      present: !!section,
      text: section ? (section.textContent || "").replace(/\s+/g, " ") : "",
    };
  }),
  (section) => section.present === true && (/回收站|Trash/iu.test(section.text)),
  6000,
  150,
);
check(
  "救援点页签里能看到回收站入口（可恢复/可清空，AUD-REW-08）",
  rescuesTab.clicked === true && trashSection.present === true && /回收站|Trash/iu.test(trashSection.text),
  JSON.stringify(trashSection).slice(0, 200),
);
// 时间线只在「回溯记录」页签渲染；前面切到「救援点」后要切回来再读。
await page.evaluate(() => {
  const tab = [...document.querySelectorAll(".dsh-srw-tab")].find(
    (t) => (t.textContent || "").trim() === "回溯记录",
  );
  if (tab) tab.click();
});
const timeline = await waitForValue(
  page,
  () => page.evaluate(() => {
    const root = document.querySelector(".dsh-srw-timeline");
    if (!root) return null;
    return {
      nodes: root.querySelectorAll(".dsh-srw-tl-node").length,
      kinds: [...root.querySelectorAll(".dsh-srw-tl-node")].map((n) => n.getAttribute("data-kind")),
      dots: root.querySelectorAll(".dsh-srw-tl-dot").length,
    };
  }),
  (value) => value !== null && value.nodes >= 1 && value.dots === value.nodes,
  6000,
  150,
);
check(
  "回溯记录以时间线渲染（节点 + 圆点）",
  timeline !== null && timeline.nodes >= 1 && timeline.dots === timeline.nodes,
  JSON.stringify(timeline),
);
await page.evaluate(() => {
  const btn = [...document.querySelectorAll(".dsh-srw-drawer button")].find((b) => (b.getAttribute("aria-label") || "").includes("关闭") || (b.textContent || "").trim() === "关闭");
  if (btn) btn.click();
});
await waitForValue(
  page,
  () => page.evaluate(() => document.querySelector(".dsh-srw-drawer") !== null),
  (open) => open === false,
  3000,
  150,
);

// 2) Esc Esc → 候选对话框 → 选一条 → 回退
await page.evaluate(() => {
  const el = document.querySelector("[data-composer-input]");
  if (el && typeof el.focus === "function") el.focus();
});
await page.waitForTimeout(200);
await page.keyboard.press("Escape");
await page.waitForTimeout(120);
await page.keyboard.press("Escape");
const listDialog = await waitForListDialog(12000);
check("Esc Esc 打开回溯对话框", listDialog !== null && matches(listDialog.title, LABELS.dialogList), JSON.stringify(listDialog && { title: listDialog.title, listReady: listDialog.listReady, error: listDialog.error }));
check("候选列表列出可回溯消息", listDialog !== null && listDialog.listReady === true && listDialog.rows.length >= 1, JSON.stringify({ rows: listDialog ? listDialog.rows.length : null, listReady: listDialog ? listDialog.listReady : null, error: listDialog ? listDialog.error : null }));
await shot("05-esc-dialog");
const searchNeedle = listDialog !== null && listDialog.rows.length > 0 ? listDialog.rows[0].slice(0, 2) : "";
const searched = await page.evaluate((value) => {
  const input = document.querySelector('.dsh-srw-dialog input[type="search"]');
  if (!input) return false;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setValue.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}, searchNeedle);
const filtered = await waitForValue(
  page,
  dialogInfo,
  (dialog) => dialog !== null &&
    dialog.listReady === true &&
    dialog.searchValue === searchNeedle &&
    dialog.rows.length >= 1 &&
    dialog.rows.every((row) => row.includes(searchNeedle)),
  10000,
  150,
);
check(
  "候选列表可以搜索",
  searched && searchNeedle.length > 0 && filtered !== null && filtered.rows.length >= 1 && filtered.rows.every((row) => row.includes(searchNeedle)),
  JSON.stringify({ needle: searchNeedle, rows: filtered && filtered.rows.length, searchValue: filtered && filtered.searchValue, error: filtered && filtered.error }),
);
let loadOlder = { available: false, reason: "no-ready-list" };
if (listDialog !== null && listDialog.listReady === true) {
  await page.evaluate(() => {
    const input = document.querySelector('.dsh-srw-dialog input[type="search"]');
    if (!input) return;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setValue.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const restored = await waitForValue(
    page,
    dialogInfo,
    (dialog) => dialog !== null &&
      dialog.listReady === true &&
      dialog.searchValue === "" &&
      dialog.rows.length === listDialog.rows.length &&
      dialog.rows.every((row, index) => row === listDialog.rows[index]),
    10000,
    150,
  );
  if (restored !== null && restored.listReady === true && restored.rows.length === listDialog.rows.length) {
    loadOlder = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const btn = document.querySelector(".dsh-srw-load-older button");
      if (!btn) return { available: false };
      const before = document.querySelectorAll(".dsh-srw-row").length;
      btn.click();
      const deadline = Date.now() + 6000;
      let after = before;
      let error = "";
      while (Date.now() < deadline) {
        await sleep(150);
        after = document.querySelectorAll(".dsh-srw-row").length;
        const errorEl = document.querySelector(".dsh-srw-dialog .dsh-srw-error");
        if (errorEl) {
          error = (errorEl.textContent || "").trim();
          break;
        }
        if (after > before) break;
      }
      return { available: true, before, after, error };
    });
  } else {
    loadOlder = { available: true, error: "search reset did not settle", before: listDialog.rows.length, after: restored ? restored.rows.length : -1 };
  }
}
check("候选列表可以加载更早（无更多候选时记为通过）", loadOlder.available === false || loadOlder.after > loadOlder.before, JSON.stringify(loadOlder));
const selected = await clickDialogRow(0);
const escConfirm = selected ? await waitForConfirmDialog(12000) : await dialogInfo();
check("选择候选后进入确认框", selected && escConfirm !== null && matches(escConfirm.title, LABELS.dialogConfirm), JSON.stringify(escConfirm && { title: escConfirm.title, ready: escConfirm.confirmReady, error: escConfirm.error }));
const escConfirmed = await clickDialogButton(LABELS.confirm);
const escResult = escConfirmed
  ? await waitForValue(
      page,
      async () => ({
        dialog: await dialogInfo(),
        bubbles: await userBubbles(),
        composer: await composerText(),
      }),
      (state) => state.dialog === null && state.bubbles.length < Math.max(after.length, 1),
      15000,
      200,
    )
  : { dialog: await dialogInfo(), bubbles: await userBubbles(), composer: await composerText() };
const afterEsc = escResult.bubbles;
const composerEsc = escConfirmed
  ? await waitForValue(page, composerText, (text) => text.trim() !== "", 3000, 150)
  : escResult.composer;
check(
  "Esc 流程确认后对话继续截断",
  escConfirmed && afterEsc.length < Math.max(after.length, 1),
  afterEsc.length + "/" + after.length + (escResult.dialog ? " dialog=" + escResult.dialog.title + " err=" + escResult.dialog.error : ""),
);
check("Esc 流程回填输入框", composerEsc.trim() !== "", composerEsc.slice(0, 60));
await shot("06-after-esc-rewind");

// 3) 页面重载后隐藏仍然生效（cuts 兜底路径）
await page.reload();
await waitForShell(page, 15000);
await dismiss();
await expandWorkspaces();
await waitForValue(page, sessionRows, (keys) => keys.includes(picked.rowKey), 8000, 200);
await openSession(picked.rowKey);
const expected = afterEsc.length;
const afterReload = await waitForValue(page, userBubbles, (items) => items.length === expected, 8000, 150);
check("重载后仍隐藏被撤回的行", afterReload.length === expected, afterReload.length + "/" + expected);
await shot("07-after-reload");

// 0.3.0 原生输入历史可包含已撤回的消息。用落盘的 cut 独立复算应该召回的文本。
const cutDigest = await recallDigestOf(picked.rowKey.replace("session:", ""));
const lastVisible = cutDigest?.visibleTexts.at(-1) ?? "";
const shortcutGate = await waitForRewindShortcutsReady(20000);
const clearedAfterCut = await clearRecallDraft();
await focusRecallComposer();
const recallAfterCutStartedAt = Date.now();
let recalledAfterCut;
let recallAfterCutAttempts = 0;
if (lastVisible === "") {
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(900);
  recalledAfterCut = await composerDetail();
  recallAfterCutAttempts = 1;
} else {
  const recallAfterCut = await pressRecallUpForDraft(lastVisible, 12000);
  recalledAfterCut = recallAfterCut.state;
  recallAfterCutAttempts = recallAfterCut.attempts;
}
const afterCutUi = await page.evaluate(() => {
  const composer = document.querySelector("[data-composer-input]");
  return {
    composerCount: document.querySelectorAll("[data-composer-input]").length,
    active: composer !== null && composer === document.activeElement,
    activeTag: document.activeElement ? document.activeElement.tagName : null,
    pluginHeader: [...document.querySelectorAll("button")].some((b) =>
      (b.getAttribute("aria-label") || "").includes("回溯面板"),
    ),
  };
});
check(
  "回溯后重载，↑ 只召回仍在上下文的输入",
  shortcutGate.ready === true && clearedAfterCut.ok && cutDigest?.cutCount > 0 && sameRecallText(recalledAfterCut.text, lastVisible),
  recallDetail(lastVisible, recalledAfterCut) + " attempts=" + recallAfterCutAttempts + " ms=" + (Date.now() - recallAfterCutStartedAt) + " shortcut=" + JSON.stringify(shortcutGate) + " ui=" + JSON.stringify(afterCutUi),
);
await clearRecallDraft();

// 切到别的会话再切回来：每个会话挂载时都会重新 seed 一次 host cuts
const otherRows = (await sessionRows()).filter((key) => key !== picked.rowKey);
if (otherRows.length === 0) {
  check("切走再切回后仍隐藏被撤回的行", false, "临时 profile 里没有第二个会话");
} else {
  await openSession(otherRows[0]);
  await openSession(picked.rowKey);
  const afterSwitch = await waitForValue(page, userBubbles, (items) => items.length === expected, 8000, 150);
  check("切走再切回后仍隐藏被撤回的行", afterSwitch.length === expected, afterSwitch.length + "/" + expected);
}
await shot("08-after-switch");

// 4) /rewind 命令 + 候选搜索 + 设置偏好（放在最后，避免影响主链路）
const candidateRows = [picked.rowKey, ...(await sessionRows()).filter((key) => key !== picked.rowKey)];
let commandSession = null;
// 不假设「前 6 个会话里一定有空草稿」：临时 home 是从真实 profile 复制的，会话数量和草稿
// 状态都会随使用变化。这里遍历全部会话，必要时先把草稿清空再按 Esc。
for (const rowKey of candidateRows) {
  if (!(await openSession(rowKey))) continue;
  const composer = await composerText();
  if (composer.trim() !== "") {
    const cleared = await page.evaluate(() => {
      const el = document.querySelector("[data-composer-input]");
      if (!el) return false;
      el.focus();
      const sel = document.getSelection();
      if (!sel) return false;
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      return document.execCommand("delete", false) === true;
    });
    if (!cleared) continue;
    await page.waitForTimeout(200);
  }
  await page.evaluate(() => {
    const el = document.querySelector("[data-composer-input]");
    if (el && typeof el.focus === "function") el.focus();
  });
  await page.waitForTimeout(150);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(120);
  await page.keyboard.press("Escape");
  const list = await waitForListDialog(8000);
  const rows = list ? list.rows.length : 0;
  if (rows > 0) {
    await clickDialogButton(LABELS.cancel);
    await waitForValue(page, dialogInfo, (dialog) => dialog === null, 3000, 150);
    commandSession = rowKey;
    break;
  }
  await clickDialogButton(LABELS.cancel).catch(() => {});
  if (list !== null) await waitForValue(page, dialogInfo, (dialog) => dialog === null, 3000, 150);
}
if (commandSession === null) {
  check("/rewind 命令打开候选", false, "没有空闲草稿且候选可达的会话");
} else {
  await page.evaluate(() => {
    const el = document.querySelector("[data-composer-input]");
    if (el && typeof el.focus === "function") el.focus();
  });
  await page.keyboard.insertText("/rewind");
  await page.waitForTimeout(300);
  const filled = await page.evaluate(() => {
    const el = document.querySelector("[data-composer-input]");
    const text = el ? (el.textContent || "").trim() : "";
    return { filled: text === "/rewind", text };
  });
  await page.waitForTimeout(200);
  await page.keyboard.press("Enter");
  // USIM-U2-26：裸 /rewind 现在直接打开本插件自己的候选对话框（不再用宿主 popupSelect，
  // 它的 ↑/↓/Enter 在本插件这条路径上实测失效）。
  const commandListDialog = await waitForListDialog(12000);
  check(
    "/rewind 命令打开插件候选对话框（只列会话消息）",
    filled.filled &&
      commandListDialog !== null &&
      matches(commandListDialog.title, LABELS.dialogList) &&
      commandListDialog.rows.length > 0,
    JSON.stringify({ filled, dialog: commandListDialog && { title: commandListDialog.title, rows: commandListDialog.rows.length, ready: commandListDialog.listReady, error: commandListDialog.error } }),
  );
  if (commandListDialog !== null && commandListDialog.rows.length > 0) {
    // 键盘路径：↑/↓ 移动选中、Enter 打开确认框（与 Esc Esc 完全同一套交互）。
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(150);
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(150);
    await page.keyboard.press("Enter");
    const commandConfirm = await waitForConfirmDialog(12000);
    check(
      "/rewind 候选可用 ↑/↓ 选择 + Enter 进入确认框",
      commandConfirm !== null && matches(commandConfirm.title, LABELS.dialogConfirm),
      JSON.stringify(commandConfirm && { title: commandConfirm.title, ready: commandConfirm.confirmReady, error: commandConfirm.error }),
    );
    await clickDialogButton(LABELS.cancel);
    await waitForValue(page, dialogInfo, (dialog) => dialog === null, 3000, 150);
  }
}

// /rewind @<seq> both 必须显式 confirm（AUD-REW-09）：无 confirm 时只回执影响面，绝不写文件。
// 注意：本段代码在浏览器侧模板字符串里，避免反斜杠/模板插值（见脚本头部转义约定）。
if (commandSession !== null) {
  // 先清掉上一步（/rewind 候选键盘测试）可能遗留的弹层：弹层在时输入框拿不到焦点，
  // 命令不会提交，body.innerText 会把弹层误当回执（2026-11-28 残余失败的根因）。
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.evaluate(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
    });
    await page.waitForTimeout(250);
    const open = await page.evaluate(() => document.querySelector(".dsh-srw-dialog") !== null);
    if (!open) break;
  }
  const leftoverDialog = await page.evaluate(() => document.querySelector(".dsh-srw-dialog") !== null);
  if (leftoverDialog) {
    await page.evaluate(() => {
      const dlg = document.querySelector(".dsh-srw-dialog");
      const cancel = [...dlg.querySelectorAll("button")].find((b) => /取消|Cancel/u.test((b.textContent || "").trim()));
      if (cancel) cancel.click();
    });
    await page.waitForTimeout(400);
  }
  const bothSessionId = String(commandSession).replace("session:", "");
  let beforeBoth = null;
  try {
    beforeBoth = await readSessionDigest({ home: HOME, sessionId: bothSessionId }, digestDeps);
  } catch (_error) {
    beforeBoth = null;
  }
  const bothTarget =
    beforeBoth && Array.isArray(beforeBoth.visibleHumanSeqs) && beforeBoth.visibleHumanSeqs.length > 0
      ? beforeBoth.visibleHumanSeqs[0]
      : null;
  await page.evaluate(() => {
    const el = document.querySelector("[data-composer-input]");
    if (!el) return;
    el.focus();
    const sel = document.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand("delete", false);
  });
  await page.waitForTimeout(200);
  let receiptText = "";
  if (bothTarget !== null) {
    await page.evaluate(() => {
      const el = document.querySelector("[data-composer-input]");
      if (el && el.focus) el.focus();
    });
    await page.keyboard.insertText("/rewind @" + bothTarget + " both");
    await page.waitForTimeout(300);
    await page.keyboard.press("Enter");
    receiptText = await waitForValue(
      page,
      () => page.evaluate(() => document.body.innerText || ""),
      (text) => (/Nothing has been written yet|nothing was written|还没有写入任何东西|尚未写入|没有写入/iu.test(text)),
      6000,
      200,
    );
  }
  let afterBoth = null;
  try {
    afterBoth = await readSessionDigest({ home: HOME, sessionId: bothSessionId }, digestDeps);
  } catch (_error) {
    afterBoth = null;
  }
  const receiptLike =
    /Nothing has been written yet|nothing was written|还没有写入任何东西|尚未写入|没有写入/iu.test(receiptText) ||
    (/Nothing has been written yet|nothing was written|还没有写入任何东西|尚未写入|没有写入/iu.test(
      (afterBoth && afterBoth.rawText) || "",
    ));
  check(
    "/rewind @<seq> both 无 confirm 时只回执影响面、不写文件（AUD-REW-09）",
    bothTarget !== null &&
      beforeBoth !== null &&
      afterBoth !== null &&
      afterBoth.markerCount === beforeBoth.markerCount &&
      receiptLike,
    JSON.stringify({
      bothTarget: bothTarget,
      before: beforeBoth && beforeBoth.markerCount,
      after: afterBoth && afterBoth.markerCount,
      receipt: receiptText.slice(-240),
    }),
  );
}

// 抽屉页签：设置已迁到独立设置分节，抽屉里应当只剩 3 个会话级页签
await page.evaluate(() => {
  const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("回溯面板"));
  if (btn) btn.click();
});
const drawerTabs = await waitForValue(
  page,
  () => page.evaluate(() =>
    [...document.querySelectorAll(".dsh-srw-tab")].map((t) => (t.textContent || "").trim()),
  ),
  (tabs) => tabs.length === 3,
  6000,
  150,
);
check(
  "回溯抽屉只剩 3 个会话级页签（设置已迁出）",
  drawerTabs.length === 3 && drawerTabs.includes("已撤回") && drawerTabs.includes("回溯记录") && drawerTabs.includes("救援点"),
  JSON.stringify(drawerTabs),
);
const drawerHint = await page.evaluate(() => {
  const root = document.querySelector(".dsh-srw-drawer");
  if (!root) return null;
  const hint = root.querySelector(".dsh-srw-drawer-hint");
  const buttons = [...root.querySelectorAll("button")].map((b) => (b.textContent || "").trim());
  return {
    present: !!hint,
    text: hint ? (hint.textContent || "").replace(/\s+/g, " ").trim() : "",
    hasPick: buttons.some((text) => /选择消息回退|Pick a message/iu.test(text)),
  };
});
check(
  "回溯面板提供「选择消息回退」入口（不再必须先关面板，USIM-U2-10）",
  drawerHint !== null && drawerHint.present === true && drawerHint.hasPick === true,
  JSON.stringify(drawerHint).slice(0, 240),
);
const pickOpened = await page.evaluate(() => {
  const root = document.querySelector(".dsh-srw-drawer");
  const btn = root ? [...root.querySelectorAll("button")].find((b) => /选择消息回退|Pick a message/iu.test((b.textContent || "").trim())) : null;
  if (!btn) return false;
  btn.click();
  return true;
});
const pickDialog = await waitForListDialog(10000);
check(
  "「选择消息回退」会关闭面板并打开候选对话框",
  pickOpened === true && pickDialog !== null && matches(pickDialog.title, LABELS.dialogList),
  pickDialog && JSON.stringify({ title: pickDialog.title, rows: pickDialog.rows.length, ready: pickDialog.listReady, error: pickDialog.error }),
);
await clickDialogButton(LABELS.cancel);
await waitForValue(page, dialogInfo, (dialog) => dialog === null, 3000, 150);
check("抽屉里不再有「设置」页签", !drawerTabs.includes("设置"), JSON.stringify(drawerTabs));

// 关抽屉，改到 设置 → 会话回溯 里验证偏好与诊断
await page.evaluate(() => {
  const btn = [...document.querySelectorAll(".dsh-srw-drawer button")].find((b) => (b.textContent || "").trim() === "关闭");
  if (btn) btn.click();
});
await waitForValue(
  page,
  () => page.evaluate(() => document.querySelector(".dsh-srw-drawer") !== null),
  (open) => open === false,
  3000,
  150,
);

const openRewindSettings = () =>
  page.evaluate(async () => {
    const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const opener = '[data-shortcut-modal="settings"]';
    const isOpen = () => Boolean(document.querySelector(opener));
    if (!isOpen()) {
      const account = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "") === "账号菜单");
      if (account) {
        account.click();
        await sleepMs(700);
        const item = [...document.querySelectorAll('[role="menu"] button, [role="menuitem"]')].find((el) => (el.textContent || "").trim().startsWith("设置"));
        if (item) {
          item.click();
          await sleepMs(900);
        }
      }
    }
    if (!isOpen()) return "no-settings-panel";
    const shell = document.querySelector(opener);
    const nav = [...shell.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "会话回溯");
    if (!nav) return "no-section-nav";
    nav.click();
    await sleepMs(1500);
    return "ok";
  });

const settingsOpened = await openRewindSettings();
const settingsReady = settingsOpened === "ok"
  ? await waitForValue(
      page,
      () => page.evaluate(() => !!document.querySelector("[data-srw-settings]")),
      (ready) => ready === true,
      8000,
      200,
    )
  : false;
check("设置里出现「会话回溯」分节", settingsOpened === "ok" && settingsReady === true, JSON.stringify({ settingsOpened, settingsReady }));

const moreSettings = await page.evaluate(() => {
  const details = document.querySelector("[data-srw-settings] details[data-srw-more-settings]");
  if (!details) return null;
  return {
    open: details.open === true,
    summary: (details.querySelector("summary")?.textContent || "").trim(),
  };
});
check(
  "低频设置与诊断收进「更多设置」且默认收起（AUD-REW-17）",
  moreSettings !== null && moreSettings.open === false && /更多设置|More settings/iu.test(moreSettings.summary),
  JSON.stringify(moreSettings),
);
// 展开后再改偏好 / 读诊断（后续断言依赖这些输入）。
await page.evaluate(() => {
  const details = document.querySelector("[data-srw-settings] details[data-srw-more-settings]");
  if (details) details.open = true;
});

await page.evaluate(() => {
  const panel = document.querySelector('[data-srw-settings]');
  if (!panel) return;
  const refresh = [...panel.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "刷新");
  if (refresh) refresh.click();
});
const sectionHealth = await waitForValue(
  page,
  () => page.evaluate(() => {
    const panel = document.querySelector('[data-srw-settings]');
    if (!panel) return { ok: false, reason: "no-section", text: "" };
    return { ok: true, text: (panel.textContent || "").replace(/\s+/g, " ") };
  }),
  (value) => value.ok === true && /只读工具/u.test(value.text || "") && /条记录|record\(s\)/u.test(value.text || ""),
  8000,
  200,
);
check(
  "设置分节的诊断报告只读工具已注册",
  sectionHealth.ok === true && /只读工具/u.test(sectionHealth.text || "") && /已启用|已关闭|enabled|disabled/u.test(sectionHealth.text || ""),
  String(sectionHealth.text || "").slice(0, 400),
);
const auditCountMatch = String(sectionHealth.text || "").match(/可读\s*(\d+)\s*条记录|(\d+)\s*record\(s\) readable/u);
const auditCount = auditCountMatch ? Number(auditCountMatch[1] || auditCountMatch[2]) : null;
check(
  "诊断的审计条数按真实行数统计（不是恒为 1，USIM-U3-06）",
  auditCount !== null && auditCount >= 2,
  JSON.stringify({ auditCount, text: String(sectionHealth.text || "").slice(0, 240) }),
);

const changed = await page.evaluate(() => {
  const panel = document.querySelector('[data-srw-settings]');
  if (!panel) return "no-section";
  const radios = [...panel.querySelectorAll('input[type="radio"]')];
  const both = radios.find((r) => (r.parentElement && (r.parentElement.textContent || "").includes("回退对话和文件"))) || radios[radios.length - 1];
  if (!both) return "no-radio";
  both.click();
  const number = panel.querySelector('input[type="number"]');
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setValue.call(number, "20");
  number.dispatchEvent(new Event("input", { bubbles: true }));
  // 设置项顺序会随布局调整变化：按文案找「从候选列表选择时先确认」的 checkbox（confirmOnList），
  // 不要盲取第一个（新布局第一个是「↑/↓ 召回历史输入」，会误关另一个开关）。
  const pickCheckbox = () => {
    const boxes = [...panel.querySelectorAll('input[type="checkbox"]')];
    return (
      boxes.find((b) =>
        /先确认|confirm/i.test((b.closest("label") || b.parentElement || {}).textContent || ""),
      ) || boxes[0]
    );
  };
  const checkbox = pickCheckbox();
  if (checkbox && checkbox.checked) checkbox.click();
  return "changed";
});
const savedPrefs = await waitForValue(
  page,
  () => page.evaluate(() => localStorage.getItem("dsh-session-rewind.prefs.v1") || ""),
  (value) => value.includes('"defaultMode":"both"') && value.includes('"pageSize":20') && value.includes('"confirmOnList":false'),
  5000,
  150,
);
check(
  "设置分节修改默认范围/每页数量/列表确认并持久化",
  changed === "changed" && /"defaultMode":"both"/u.test(savedPrefs || "") && /"pageSize":20/u.test(savedPrefs || "") && /"confirmOnList":false/u.test(savedPrefs || ""),
  savedPrefs || "",
);

await page.evaluate(() => {
  const panel = document.querySelector('[data-srw-settings]');
  if (!panel) return;
  const radios = [...panel.querySelectorAll('input[type="radio"]')];
  const chat = radios.find((r) => (r.parentElement && (r.parentElement.textContent || "").includes("仅回退对话"))) || radios[0];
  if (chat) chat.click();
  const number = panel.querySelector('input[type="number"]');
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setValue.call(number, "100");
  number.dispatchEvent(new Event("input", { bubbles: true }));
  const boxes = [...panel.querySelectorAll('input[type="checkbox"]')];
  const checkbox =
    boxes.find((b) =>
      /先确认|confirm/i.test((b.closest("label") || b.parentElement || {}).textContent || ""),
    ) || boxes[0];
  if (checkbox && !checkbox.checked) checkbox.click();
});
const restoredPrefs = await waitForValue(
  page,
  () => page.evaluate(() => localStorage.getItem("dsh-session-rewind.prefs.v1") || ""),
  (value) => value.includes('"defaultMode":"chat"') && value.includes('"pageSize":100'),
  5000,
  150,
);
check(
  "设置分节可以恢复默认偏好",
  /"defaultMode":"chat"/u.test(restoredPrefs || "") && /"pageSize":100/u.test(restoredPrefs || ""),
  restoredPrefs || "",
);

await page.evaluate(() => {
  const btn = [...document.querySelectorAll(".dsh-srw-drawer button")].find((b) => (b.textContent || "").trim() === "关闭");
  if (btn) btn.click();
});

await page.close().catch(() => {});
await finishTask();
console.log("SMOKE_STATE " + JSON.stringify({ sessionId: picked.rowKey.replace("session:", ""), userCountBefore: picked.bubbles.length }));
console.log("SMOKE_RESULT " + JSON.stringify({ checks }));
} catch (error) {
console.log("SMOKE_RESULT " + JSON.stringify({ checks, fatal: String((error && error.stack) || error).slice(0, 1200) }));
} finally {
await finishTask();
}
})();
`;

/**
 * 渲染 session-rewind 冒烟的 browser.mjs。
 * @param {{
 *   url: string,
 *   shots: string,
 *   home: string,
 *   decodeZstdFrames: (buffer: Buffer) => string,
 *   readSessionDigest: (args: any, deps: any) => Promise<any>,
 * }} options
 * @returns {string}
 */
export function renderSessionRewindBrowserScript({
  url,
  shots,
  home,
  decodeZstdFrames,
  readSessionDigest,
}) {
  return BROWSER_TEMPLATE.split("@@SHOTS_JSON@@")
    .join(JSON.stringify(shots))
    .split("@@HOME_JSON@@")
    .join(JSON.stringify(home))
    .split("@@URL_JSON@@")
    .join(JSON.stringify(url))
    .split("@@DECODE_ZSTD@@")
    .join(decodeZstdFrames.toString())
    .split("@@READ_DIGEST@@")
    .join(readSessionDigest.toString())
    .split("@@NOTICE_DISMISS_SOURCE@@")
    .join(NOTICE_DISMISS_SOURCE)
    .split("@@AUTH_BOOTSTRAP_SOURCE@@")
    .join(AUTH_BOOTSTRAP_SOURCE);
}
