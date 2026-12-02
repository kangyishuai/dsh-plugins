// @ts-check
// client 半：classic script，以 window.__ModuleLoader__.load 注册 factory，不能使用 import。
// 功能：
// 功能：①可见性层 ②↶按钮 ③Esc-Esc 对话框 ④overlay 候选/确认/toast ⑤回填刷新 ⑥回溯抽屉+头部入口 ⑦/rewind 装饰与偏好。
// 宿主调用走 ctx.connection.rpc.call("/api", ...) —— 无构建插件没有 typert 客户端产物，
// 不能用 ctx.reflect.get("remote.xxx")（见 docs/runtime/0.2.2-rc.1.md §7）。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-session-rewind",
  factory(require) {
    let module = { exports: /** @type {any} */ ({}) };
    let exports = module.exports;

    /** @type {any} */
    let React = require("react");
    // chunk 就绪版本：惰性包装必须主动重渲染（真机实测：否则设置分节永远停在 null）。
    let chunkReadyVersion = 0;
    /** @type {Set<() => void>} */
    const chunkReadyListeners = new Set();

    function markChunkReady() {
      chunkReadyVersion += 1;
      for (const listener of chunkReadyListeners) listener();
    }

    /** 包装组件订阅「chunk 已就绪」，到达后重渲染一次。 */
    function useChunkReady() {
      React.useSyncExternalStore(
        (/** @type {() => void} */ onChange) => {
          chunkReadyListeners.add(onChange);
          return () => chunkReadyListeners.delete(onChange);
        },
        () => chunkReadyVersion,
      );
    }

    // ADR 0030 Stage 5c：回溯 UI 组件住在 chunk 里（`lib/client.rewind-views.js`）。
    /** @type {any} */
    let rewindViewsModule = null;
    /** @type {any} */
    let rewindViews = null;

    /** 设置分节的数据依赖：apply() 里组装，chunk 到货后推给它（组件自带兜底）。 */
    /** @type {any} */
    let rewindSettingsDeps = null;

    function pushRewindSettingsDeps() {
      if (rewindViews !== null && rewindSettingsDeps !== null) {
        rewindViews.setSettingsSectionDeps(rewindSettingsDeps);
      }
    }

    let h = React.createElement;
    let Fragment = React.Fragment;
    let cloneElement = React.cloneElement;
    let isValidElement = React.isValidElement;

    // 异步数据的「空状态」三件套（loading/errorKey/errorParams）在 13 处重复：
    // 语义就是「没在加载、没有错误」，各点再补自己的字段（list/data/entries/errorPaths…）。
    let EMPTY_ASYNC_STATUS = { loading: false, errorKey: null, errorParams: null };

    /** 官方 UI 原语：缺失时安全降级（Tooltip 用 title 属性代替）。 */
    /** @type {any} */
    let primitives = {};
    try {
      primitives = require("@deepseek-ai/dsh-client-ui-primitives") || {};
    } catch (_error) {
      primitives = {};
    }
    let Tooltip = primitives.Tooltip;

    /** locale 命名空间；必须与 locale/*.json 顶层键一致。 */
    let NS = "sessionRewind";

    /** 简体中文词典（键集的事实来源）。 */
    let zh = {
      "shortcut.rewind": "回溯",
      "dialog.title": "回溯",
      "dialog.desc": "将会话恢复到之前的某条消息。",
      "dialog.titleConfirm": "回退到此处",
      "dialog.descConfirm": "从对话中移除此消息及其后的所有内容。",
      "dialog.cancel": "取消",
      "dialog.confirm": "开始回退",
      "dialog.executing": "正在回退…",
      "dialog.settling": "正在停止当前回合并回退…",
      "dialog.loading": "正在读取…",
      "dialog.empty": "没有可回溯的消息。",
      "dialog.previewLoading": "正在计算影响面…",
      "dialog.previewFailed": "无法获取预览：{message}",
      "dialog.previewUnavailable": "预览不可用，将按「仅回退对话」执行。",
      "button.rewind": "回退到此处",
      "confirm.summary":
        "将截断 {n} 条上下文记录（撤回 {messages} 条用户/助手消息，约 {tokens} token）",
      "confirm.modeTitle": "回退范围",
      "confirm.modeChat": "仅回退对话",
      "confirm.modeChatHint": "只截断模型上下文，不动工作区文件；撤回内容仍可在面板找回",
      "confirm.modeBoth": "回退对话和文件",
      "confirm.modeBothHint":
        "截断上下文并改写工作区文件（还原 / 移入回收站）；写入前建救援点，可从面板恢复",
      "confirm.filesNone": "本轮没有可追踪的文件改动",
      "confirm.filesConflicts": "有 {n} 个文件与预期不一致，无法执行文件回退",
      "confirm.filesUnavailable": "当前无法回退文件",
      "confirm.fileSummary": "将还原 {restored} 个文件、移入回收站 {trashed} 个",
      "confirm.restoreDeleted": "其中 {n} 个文件已被删除，将按记录重建",
      "confirm.pathsMore": "展开全部 {n} 个路径",
      "confirm.pathsLess": "收起路径",
      "confirm.skipped": "{n} 个文件被跳过",
      "confirm.trackingScope":
        "文件回退只覆盖本会话工作目录内由 write / edit / apply_patch 做的改动；bash、脚本、子代理与工作区外改动不追踪。",
      "confirm.recoverable": "上下文撤回不可撤销，但内容保留在「已撤回」页签，可复制或放回输入框。",
      "confirm.recoverableFiles":
        "文件写入前会自动创建救援点，新建的文件移入插件回收站；二者都能在面板里恢复。",
      "confirm.skippedReasonLine": "{reason}：{n} 个",
      "skip.reason.too-large": "超过 8 MiB",
      "skip.reason.binary": "二进制内容",
      "skip.reason.symlink": "符号链接",
      "skip.reason.excluded": "排除目录（.git / node_modules）",
      "skip.reason.outside-cwd": "工作区外",
      "skip.reason.not-a-file": "不是普通文件",
      "skip.reason.unreadable": "不可读",
      "skip.reason.invalid-path": "路径无效",
      "skip.reason.invalid-cwd": "工作区无效",
      "skip.reason.storage-full": "存储已满（暂停捕获）",
      "skip.reason.other": "其他原因",
      "confirm.conflictsTitle": "冲突文件（前 5 个）",
      "confirm.busy": "当前回合仍在运行：回退时会先停止它，队列中未投递的插话会被丢弃",
      "confirm.settling": "正在停止当前回合…",
      "confirm.resend": "回退后立即重发这条消息",
      "confirm.resendHint":
        "适合「重试这一轮」：回退后自动把原文发出去，想改内容就在输入框里编辑后再发。",
      "confirm.openToolCall": "目标之后有未完成的工具调用，回溯会截断它",
      "confirm.stateChanges": "这段区间里改过会话状态：{list}；回溯只撤回对话，不会回滚这些状态",
      "confirm.stateHint": "如需一并回退 plan/goal/待办等状态，请手动调整。",
      "state.planMode": "计划模式",
      "state.goal": "目标（goal）",
      "state.todo": "待办清单",
      "state.model": "模型选择",
      "state.permission": "权限预设",
      "state.sandbox": "沙箱模式",
      "state.agentPreset": "智能体预设",
      "state.schedule": "定时任务",
      "state.workingDirectory": "工作目录",
      "state.separator": "、",
      "timeline.kindRescue": "文件恢复",
      "timeline.rescueMeta": "从救援点恢复 {restored} 个文件 · {id}",
      "timeline.kindTrashRestore": "回收站恢复",
      "timeline.trashRestoreMeta": "从回收站恢复 {restored} 个文件",
      "timeline.kindTrashClear": "清空回收站",
      "timeline.trashClearMeta": "永久删除 {cleared} 个文件 · {bytes}",
      "toast.done": "已回退到此处，原消息已放回输入框",
      "toast.draft": "已回退；输入框已有内容，未覆盖",
      "toast.noComposer": "已回退，但未找到输入框",
      "toast.rewound":
        "已回退：截断 {n} 条上下文记录（撤回 {messages} 条用户/助手消息，约 {tokens} token）",
      "toast.rewoundFiles": "，还原 {restored} 个文件、移入回收站 {trashed} 个",
      "toast.rewoundFailed": "，{n} 个文件处理失败",
      "toast.rewoundSkipped": "；{n} 个文件被跳过",
      "toast.resent": "，已重发这条消息",
      "toast.stoppedTurn": "，已停止运行中的回合",
      "toast.draftKept": "；输入框已有内容，未覆盖",
      "toast.noComposerSuffix": "；未找到输入框",
      "toast.view": "查看",
      "toast.copied": "已复制",
      "toast.copyFailed": "复制失败",
      "toast.refilled": "已放回输入框",
      "toast.refillDraft": "输入框已有内容，未覆盖",
      "toast.refillNoComposer": "未找到输入框",
      "toast.rescueDone": "已从救援点恢复 {restored} 个文件",
      "toast.rescuePartial": "已恢复 {restored} 个文件，{failed} 个失败",
      "list.search": "搜索消息…",
      "list.searchEmpty": "没有匹配的消息。",
      "list.loadOlder": "加载更早",
      "list.filesBadge": "{n} 个文件",
      "drawer.title": "回溯面板",
      "drawer.close": "关闭",
      "drawer.refresh": "刷新",
      "drawer.openAria": "打开回溯面板",
      "drawer.tab.ghost": "已撤回",
      "drawer.tab.audit": "回溯记录",
      "drawer.tab.rescues": "救援点",
      "drawer.tab.settings": "设置",
      "drawer.hintRewind":
        "要回退到某条消息：直接点消息行右侧的「回退到此处」，或用下面的按钮打开候选列表。",
      "drawer.pickMessage": "选择消息回退",
      "ghost.empty": "还没有撤回记录",
      "ghost.cutMeta": "撤回 {n} 条用户/助手消息",
      "ghost.search": "搜索已撤回内容…",
      "ghost.loadOlder": "加载更早",
      "ghost.copy": "复制",
      "ghost.refill": "放回输入框",
      "ghost.noText": "（无文本）",
      "ghost.loadFailed": "无法加载已撤回内容：{message}",
      "ghost.mode.chat": "仅对话",
      "ghost.mode.both": "对话+文件",
      "audit.empty": "还没有回溯记录",
      "audit.meta": "{mode} · 撤回 {n} 条用户/助手消息 · 约 {tokens} token",
      "audit.metaLegacy": "{mode} · 撤回 {n} 条上下文记录 · 约 {tokens} token",
      "audit.files": "文件：还原 {restored}、回收站 {trashed}、跳过 {skipped}、失败 {failed}",
      "audit.paths": "查看 {n} 个路径",
      "audit.pathsLess": "收起路径",
      "audit.copyJson": "复制 JSON",
      "audit.loadFailed": "无法加载回溯记录：{message}",
      "audit.rescueId": "救援点 {id}",
      "rescues.empty": "还没有救援点",
      "rescues.meta": "目标 @{seq} · {n} 个文件",
      "rescues.restore": "恢复这些文件",
      "rescues.confirm": "恢复 {n} 个文件？当前内容会先另存为新的救援点。",
      "rescues.cancel": "取消",
      "rescues.restoring": "正在恢复…",
      "rescues.completed": "已完成",
      "rescues.incomplete": "未完成",
      "rescues.loadFailed": "无法加载救援点：{message}",
      "trash.title": "回收站",
      "trash.empty": "回收站是空的",
      "trash.meta": "{n} 个文件 · {bytes}",
      "trash.restore": "恢复这些文件",
      "trash.confirm": "恢复 {n} 个文件？当前内容会先另存为新的救援点。",
      "trash.clear": "清空",
      "trash.clearConfirm": "永久删除 {n} 个文件（{bytes}）？此操作不可撤销；想保留请先恢复。",
      "trash.clearConfirmAction": "确认永久删除",
      "trash.clearing": "正在清空…",
      "trash.clearDone": "已永久删除 {n} 个文件（{bytes}）",
      "trash.loadFailed": "无法加载回收站：{message}",
      "toast.trashRestored": "已从回收站恢复 {restored} 个文件",
      "toast.trashPartial": "已从回收站恢复 {restored} 个文件；{failed} 个失败",
      "settings.defaultMode": "默认回退范围",
      "settings.pageSize": "候选每页数量",
      "settings.confirmOnList": "从候选列表选择时先确认",
      "settings.confirmOnListHint": "关闭后，默认「仅回退对话」时会直接执行；文件模式始终先确认。",
      "settings.recall": "输入框 ↑/↓ 召回历史输入",
      "settings.recallHint":
        "空草稿（或光标在第一行）按 ↑ 召回上一条已发送消息，↓ 前进、到底恢复你原来的草稿；只填草稿，不回溯、不发送。",
      "settings.saved": "已保存",
      "settings.saveFailed": "保存失败",
      "settings.saveFailedStorage": "本地存储不可用，改动只在本次打开期间有效",
      "settings.retry": "重试",
      "settings.nav": "会话回溯",
      "settings.healthTitle": "诊断",
      "settings.healthRefresh": "刷新",
      "settings.healthLoading": "正在检查…",
      "settings.healthFailed": "诊断失败：{message}",
      "settings.healthOk": "正常",
      "settings.healthBad": "异常",
      "settings.usage": "占用 {bytes} · {entries} 条记录 · {sessions} 个会话 · {blobs} 个内容块",
      "settings.dataRoot": "数据目录",
      "settings.version": "版本",
      "settings.more": "更多设置",
      "health.dataRoot": "数据根",
      "health.tracking": "文件追踪",
      "health.storage": "文件存储",
      "health.storageLine": "{bytes} 字节 / {entries} 条记录 / {sessions} 个会话",
      "health.audit": "审计日志",
      "health.auditRecords": "可读 {count} 条记录",
      "health.auditRecordsAtLeast": "可读至少 {count} 条记录（已达读取上限）",
      "health.readOnlyTool": "只读工具",
      "health.enabled": "已启用",
      "health.disabled": "配置里已关闭",
      "health.disabledByConfig": "配置里已关闭",
      "health.notRegistered": "未注册",
      "health.orphans": "孤儿数据",
      "health.orphansNone": "没有孤儿；保留 {kept} 个未知条目",
      "health.orphansCount": "{count} 个目录 · {bytes} 字节；保留 {kept} 个未知条目",
      "health.orphansSkipped":
        "无法枚举存活会话（{workspaces} 个 workspace 不可读、{unknownLayout} 个布局未知），已跳过孤儿清理；保留 {kept} 个未知条目",
      "health.markerShape": "会话 marker 形状",
      "health.markerCuts": "{count} 个回溯区间",
      "health.sessionCwd": "会话工作目录",
      "health.cwdMissing": "缺失",
      "health.session": "会话检查",
      "error.busy": "请先停止当前回合（Esc）再回溯",
      "error.notFound": "会话不存在",
      "error.inert": "子代理会话不支持回溯",
      "error.badTarget": "无法定位这条消息",
      "error.notOnSurface": "这条消息已被压缩摘要遮蔽，无法回溯",
      "error.failed": "回溯失败",
      "error.filesConflict": "文件与预期不一致，未做任何修改",
      "error.filesUnavailable": "当前无法回退文件",
      "error.filesRescueFailed": "创建救援点失败，未做任何修改",
      "error.filesFailed": "部分文件处理失败",
      "error.rescueNotFound": "救援点不存在",
      "error.trashNotFound": "回收站记录不存在（可能已被恢复或清理）",
      "error.storageUnavailable": "存储不可用",
      "error.configInvalid": "配置无效",
      "error.generic": "操作失败：{message}",
      "relative.justNow": "刚刚",
      "relative.minutes": "{n} 分钟前",
      "relative.hours": "{n} 小时前",
      "relative.days": "{n} 天前",
    };

    /** English dictionary（键集与 zh 完全一致）。 */
    let en = {
      "shortcut.rewind": "Rewind",
      "dialog.title": "Rewind",
      "dialog.desc": "Restore this conversation to an earlier message.",
      "dialog.titleConfirm": "Rewind to here",
      "dialog.descConfirm": "Remove this message and everything after it from the conversation.",
      "dialog.cancel": "Cancel",
      "dialog.confirm": "Start rewind",
      "dialog.executing": "Rewinding…",
      "dialog.settling": "Stopping the running turn, then rewinding…",
      "dialog.loading": "Loading…",
      "dialog.empty": "No messages to rewind to.",
      "dialog.previewLoading": "Computing the impact…",
      "dialog.previewFailed": "Could not fetch the preview: {message}",
      "dialog.previewUnavailable": "Preview unavailable; this will rewind the conversation only.",
      "button.rewind": "Rewind to here",
      "confirm.summary":
        "This truncates {n} context record(s) ({messages} user/assistant message(s), about {tokens} tokens).",
      "confirm.modeTitle": "Scope",
      "confirm.modeChat": "Rewind conversation only",
      "confirm.modeChatHint":
        "Truncates the model context only; workspace files stay untouched. Withdrawn content stays in the panel.",
      "confirm.modeBoth": "Rewind conversation and files",
      "confirm.modeBothHint":
        "Truncates context and rewrites workspace files (restore / move to trash); a rescue point is created first and can be restored from the panel.",
      "confirm.filesNone": "No trackable file changes in this rewind",
      "confirm.filesConflicts":
        "{n} file(s) differ from the expected state; file rewind is unavailable",
      "confirm.filesUnavailable": "File rewind is unavailable",
      "confirm.fileSummary": "Restore {restored} file(s), move {trashed} new file(s) to trash",
      "confirm.restoreDeleted": "{n} of them were deleted and will be recreated",
      "confirm.pathsMore": "Show all {n} paths",
      "confirm.pathsLess": "Hide paths",
      "confirm.skipped": "{n} file(s) skipped",
      "confirm.trackingScope":
        "File rewind only covers changes made inside this session's working directory by write / edit / apply_patch; bash, scripts, subagent edits and changes outside the workspace are not tracked.",
      "confirm.recoverable":
        "The context cut cannot be undone, but the withdrawn content stays in the Withdrawn tab — copy it or put it back in the composer.",
      "confirm.recoverableFiles":
        "A rescue point is created before any file write, and newly created files go to the plugin trash; both can be restored from the panel.",
      "confirm.skippedReasonLine": "{reason}: {n}",
      "skip.reason.too-large": "over 8 MiB",
      "skip.reason.binary": "binary content",
      "skip.reason.symlink": "symbolic link",
      "skip.reason.excluded": "excluded directory (.git / node_modules)",
      "skip.reason.outside-cwd": "outside the workspace",
      "skip.reason.not-a-file": "not a regular file",
      "skip.reason.unreadable": "unreadable",
      "skip.reason.invalid-path": "invalid path",
      "skip.reason.invalid-cwd": "invalid workspace",
      "skip.reason.storage-full": "storage full (capture paused)",
      "skip.reason.other": "other reason",
      "confirm.conflictsTitle": "Conflicting files (first 5)",
      "confirm.busy":
        "The turn is still running: rewinding stops it first and drops any queued steering messages.",
      "confirm.settling": "Stopping the running turn…",
      "confirm.resend": "Send this message again right after rewinding",
      "confirm.resendHint":
        "Use this to retry a turn; to change the text, edit it in the composer instead.",
      "confirm.openToolCall": "An unfinished tool call follows the target; rewinding truncates it.",
      "confirm.stateChanges":
        "Session state changed inside this range: {list}. Rewinding only withdraws messages; these stay as they are.",
      "confirm.stateHint": "Adjust plan/goal/todo state by hand if you need it rolled back too.",
      "state.planMode": "plan mode",
      "state.goal": "goal",
      "state.todo": "todo list",
      "state.model": "model selection",
      "state.permission": "permission preset",
      "state.sandbox": "sandbox mode",
      "state.agentPreset": "agent preset",
      "state.schedule": "scheduled task",
      "state.workingDirectory": "working directory",
      "state.separator": ", ",
      "timeline.kindRescue": "File restore",
      "timeline.rescueMeta": "Restored {restored} file(s) from rescue {id}",
      "timeline.kindTrashRestore": "Trash restore",
      "timeline.trashRestoreMeta": "Restored {restored} file(s) from the trash",
      "timeline.kindTrashClear": "Trash cleared",
      "timeline.trashClearMeta": "Permanently deleted {cleared} file(s) · {bytes}",
      "toast.stoppedTurn": ", and the running turn was stopped",
      "toast.resent": ", and the message was sent again",
      "toast.done": "Rewound. The original message is back in the composer.",
      "toast.draft": "Rewound. The composer already had content, so it was kept.",
      "toast.noComposer": "Rewound, but no composer was found.",
      "toast.rewound":
        "Rewound: truncated {n} context record(s) (withdrew {messages} user/assistant message(s), about {tokens} tokens)",
      "toast.rewoundFiles": "; restored {restored} file(s), trashed {trashed}",
      "toast.rewoundFailed": "; {n} file(s) failed",
      "toast.rewoundSkipped": "; {n} file(s) skipped",
      "toast.draftKept": "; the composer already had content, so it was kept",
      "toast.noComposerSuffix": "; no composer was found",
      "toast.view": "View",
      "toast.copied": "Copied",
      "toast.copyFailed": "Copy failed",
      "toast.refilled": "Put back in the composer",
      "toast.refillDraft": "The composer already had content, so it was kept",
      "toast.refillNoComposer": "No composer was found",
      "toast.rescueDone": "Restored {restored} file(s) from the rescue point",
      "toast.rescuePartial": "Restored {restored} file(s); {failed} failed",
      "list.search": "Search messages…",
      "list.searchEmpty": "No matching messages.",
      "list.loadOlder": "Load older",
      "list.filesBadge": "{n} file(s)",
      "drawer.title": "Rewind panel",
      "drawer.close": "Close",
      "drawer.refresh": "Refresh",
      "drawer.openAria": "Open the rewind panel",
      "drawer.tab.ghost": "Withdrawn",
      "drawer.tab.audit": "History",
      "drawer.tab.rescues": "Rescue points",
      "drawer.tab.settings": "Settings",
      "drawer.hintRewind":
        'To rewind to a message, click "Rewind to here" on its row, or use the button below to open the candidate list.',
      "drawer.pickMessage": "Pick a message to rewind",
      "ghost.empty": "No withdrawn messages yet",
      "ghost.cutMeta": "{n} user/assistant message(s) withdrawn",
      "ghost.search": "Search withdrawn messages…",
      "ghost.loadOlder": "Load older",
      "ghost.copy": "Copy",
      "ghost.refill": "Put in composer",
      "ghost.noText": "(no text)",
      "ghost.loadFailed": "Could not load withdrawn messages: {message}",
      "ghost.mode.chat": "Conversation",
      "ghost.mode.both": "Conversation + files",
      "audit.empty": "No rewind history yet",
      "audit.meta": "{mode} · withdrew {n} user/assistant message(s) · about {tokens} tokens",
      "audit.metaLegacy": "{mode} · withdrew {n} context record(s) · about {tokens} tokens",
      "audit.files":
        "Files: {restored} restored, {trashed} trashed, {skipped} skipped, {failed} failed",
      "audit.paths": "Show {n} path(s)",
      "audit.pathsLess": "Hide paths",
      "audit.copyJson": "Copy JSON",
      "audit.loadFailed": "Could not load rewind history: {message}",
      "audit.rescueId": "Rescue {id}",
      "rescues.empty": "No rescue points yet",
      "rescues.meta": "Target @{seq} · {n} file(s)",
      "rescues.restore": "Restore these files",
      "rescues.confirm":
        "Restore {n} file(s)? The current content is saved as a new rescue point first.",
      "rescues.cancel": "Cancel",
      "rescues.restoring": "Restoring…",
      "rescues.completed": "Complete",
      "rescues.incomplete": "Incomplete",
      "rescues.loadFailed": "Could not load rescue points: {message}",
      "trash.title": "Trash",
      "trash.empty": "The trash is empty",
      "trash.meta": "{n} file(s) · {bytes}",
      "trash.restore": "Restore these files",
      "trash.confirm":
        "Restore {n} file(s)? The current content is saved as a new rescue point first.",
      "trash.clear": "Empty",
      "trash.clearConfirm":
        "Permanently delete {n} file(s) ({bytes})? This cannot be undone; restore them first if you want to keep them.",
      "trash.clearConfirmAction": "Delete permanently",
      "trash.clearing": "Emptying…",
      "trash.clearDone": "Permanently deleted {n} file(s) ({bytes})",
      "trash.loadFailed": "Could not load the trash: {message}",
      "toast.trashRestored": "Restored {restored} file(s) from the trash",
      "toast.trashPartial": "Restored {restored} file(s) from the trash; {failed} failed",
      "settings.defaultMode": "Default scope",
      "settings.pageSize": "Candidates per page",
      "settings.confirmOnList": "Confirm before executing from the list",
      "settings.confirmOnListHint":
        "When off, the default conversation-only mode runs directly; file mode always asks first.",
      "settings.recall": "↑/↓ recalls earlier prompts in the composer",
      "settings.recallHint":
        "In an empty draft (or with the caret on the first line) ↑ recalls the last prompt you sent, ↓ walks forward and restores your own draft at the bottom; it only fills the draft — never rewinds, never sends.",
      "settings.saved": "Saved",
      "settings.saveFailed": "Save failed",
      "settings.saveFailedStorage":
        "Local storage is unavailable — changes apply only to this window",
      "settings.retry": "Retry",
      "settings.nav": "Session rewind",
      "settings.healthTitle": "Diagnostics",
      "settings.healthRefresh": "Refresh",
      "settings.healthLoading": "Checking…",
      "settings.healthFailed": "Diagnostics failed: {message}",
      "settings.healthOk": "OK",
      "settings.healthBad": "Problem",
      "settings.usage": "{bytes} used · {entries} entries · {sessions} sessions · {blobs} blobs",
      "settings.dataRoot": "Data root",
      "settings.version": "Version",
      "settings.more": "More settings",
      "health.dataRoot": "Data root",
      "health.tracking": "File tracking",
      "health.storage": "File storage",
      "health.storageLine": "{bytes} bytes / {entries} entries / {sessions} sessions",
      "health.audit": "Audit log",
      "health.auditRecords": "{count} record(s) readable",
      "health.auditRecordsAtLeast": "at least {count} record(s) readable (read limit reached)",
      "health.readOnlyTool": "Read-only tool",
      "health.enabled": "enabled",
      "health.disabled": "disabled in config",
      "health.disabledByConfig": "disabled by config",
      "health.notRegistered": "not registered",
      "health.orphans": "Orphan data",
      "health.orphansNone": "none; kept {kept} unknown item(s)",
      "health.orphansCount": "{count} dir(s) · {bytes} bytes; kept {kept} unknown item(s)",
      "health.orphansSkipped":
        "cannot enumerate live sessions ({workspaces} unreadable workspace(s), {unknownLayout} unknown layout(s)); orphan cleanup was skipped; kept {kept} unknown item(s)",
      "health.markerShape": "Session marker shape",
      "health.markerCuts": "{count} cut(s)",
      "health.sessionCwd": "Session working directory",
      "health.cwdMissing": "missing",
      "health.session": "Session check",
      "error.busy": "Stop the current turn first (Esc), then rewind.",
      "error.notFound": "Session not found.",
      "error.inert": "Subagent sessions cannot be rewound.",
      "error.badTarget": "That message could not be located.",
      "error.notOnSurface":
        "That message was shadowed by a compaction summary and cannot be rewound.",
      "error.failed": "Rewind failed.",
      "error.filesConflict": "Files differ from the expected state; nothing was changed.",
      "error.filesUnavailable": "File rewind is unavailable.",
      "error.filesRescueFailed": "Could not create the rescue point; nothing was changed.",
      "error.filesFailed": "Some files could not be processed.",
      "error.rescueNotFound": "Rescue point not found.",
      "error.trashNotFound": "Trash record not found (it may have been restored or cleared).",
      "error.storageUnavailable": "Storage unavailable.",
      "error.configInvalid": "Invalid configuration.",
      "error.generic": "Operation failed: {message}",
      "relative.justNow": "just now",
      "relative.minutes": "{n} min ago",
      "relative.hours": "{n} h ago",
      "relative.days": "{n} d ago",
    };

    // ------------------------------------------------------------------
    // 迷你 store（参考 session-delete）
    // ------------------------------------------------------------------

    /** @param {any} initial @returns {any} */
    /** @param {...any} args @returns {any} */
    function anchorOf(...args) {
      return rewindModel === null ? undefined : rewindModel.anchorOf(...args);
    }

    /** @param {...any} args @returns {any} */
    function caretEdges(...args) {
      return rewindModel === null ? undefined : rewindModel.caretEdges(...args);
    }

    /** @param {...any} args @returns {any} */
    function clampInt(...args) {
      return rewindModel === null ? undefined : rewindModel.clampInt(...args);
    }

    /** @param {...any} args @returns {any} */
    function collectCuts(...args) {
      return rewindModel === null ? undefined : rewindModel.collectCuts(...args);
    }

    /** @param {...any} args @returns {any} */
    function conflictPathsOf(...args) {
      return rewindModel === null ? undefined : rewindModel.conflictPathsOf(...args);
    }

    /** @param {...any} args @returns {any} */
    function createDoubleEscape(...args) {
      return rewindModel === null ? undefined : rewindModel.createDoubleEscape(...args);
    }

    function createStore(/** @type {any} */ initial) {
      if (rewindModel !== null) return rewindModel.createStore(initial);
      let value = /** @type {any} */ (initial);
      const listeners = new Set();
      return {
        getSnapshot: () => value,
        subscribe: (/** @type {any} */ fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        set: (/** @type {any} */ next) => {
          value = typeof next === "function" ? next(value) : next;
          for (const fn of listeners) fn();
        },
      };
    }
    function createRecallCache(/** @type {...any} */ ...args) {
      let impl = /** @type {any} */ (null);
      const resolve = () => (impl ??= rewindModel?.createRecallCache(...args) ?? null);
      const has = (/** @type {string} */ name) => /** @type {any} */ (resolve())?.[name];
      return {
        peek: (/** @type {any} */ id) => has("peek")?.(id),
        set: (/** @type {any} */ id, /** @type {any} */ items) => has("set")?.(id, items),
        forget: (/** @type {any} */ id) => has("forget")?.(id),
        fresh: (/** @type {any} */ id) => has("fresh")?.(id) ?? false,
      };
    }
    /** @param {...any} args @returns {any} */
    function cutOfMarkerNode(...args) {
      return rewindModel === null ? undefined : rewindModel.cutOfMarkerNode(...args);
    }

    /** @param {...any} args @returns {any} */
    function cutsForSession(...args) {
      return rewindModel === null ? undefined : rewindModel.cutsForSession(...args);
    }

    /** @param {...any} args @returns {any} */
    function effectiveMode(...args) {
      return rewindModel === null ? undefined : rewindModel.effectiveMode(...args);
    }

    /** @param {...any} args @returns {any} */
    function errorTextKey(...args) {
      return rewindModel === null ? undefined : rewindModel.errorTextKey(...args);
    }

    /** @param {...any} args @returns {any} */
    function failedPathsOf(...args) {
      return rewindModel === null ? undefined : rewindModel.failedPathsOf(...args);
    }

    /** @param {...any} args @returns {any} */
    function fileModeState(...args) {
      return rewindModel === null ? undefined : rewindModel.fileModeState(...args);
    }

    /** @param {...any} args @returns {any} */
    function filesReceiptOf(...args) {
      return rewindModel === null ? undefined : rewindModel.filesReceiptOf(...args);
    }

    /** @param {...any} args @returns {any} */
    function focusWrapIndex(...args) {
      return rewindModel === null ? undefined : rewindModel.focusWrapIndex(...args);
    }

    /** @param {...any} args @returns {any} */
    function formatBytes(...args) {
      return rewindModel === null ? undefined : rewindModel.formatBytes(...args);
    }

    /** @param {...any} args @returns {any} */
    function formatClock(...args) {
      return rewindModel === null ? undefined : rewindModel.formatClock(...args);
    }

    /** @param {...any} args @returns {any} */
    function formatCount(...args) {
      return rewindModel === null ? undefined : rewindModel.formatCount(...args);
    }

    /** @param {...any} args @returns {any} */
    function formatDateTime(...args) {
      return rewindModel === null ? undefined : rewindModel.formatDateTime(...args);
    }

    /** @param {...any} args @returns {any} */
    function ghostCutKey(...args) {
      return rewindModel === null ? undefined : rewindModel.ghostCutKey(...args);
    }

    /** @param {...any} args @returns {any} */
    function healthCheckDetail(...args) {
      return rewindModel === null ? undefined : rewindModel.healthCheckDetail(...args);
    }

    /** @param {...any} args @returns {any} */
    function healthCheckLabel(...args) {
      return rewindModel === null ? undefined : rewindModel.healthCheckLabel(...args);
    }

    /** @param {...any} args @returns {any} */
    function hiddenNode(...args) {
      return rewindModel === null ? undefined : rewindModel.hiddenNode(...args);
    }

    /** @param {...any} args @returns {any} */
    function historyFromCandidates(...args) {
      return rewindModel === null ? undefined : rewindModel.historyFromCandidates(...args);
    }

    /** @param {...any} args @returns {any} */
    function imageFileName(...args) {
      return rewindModel === null ? undefined : rewindModel.imageFileName(...args);
    }

    /** @param {...any} args @returns {any} */
    function imageRefsOf(...args) {
      return rewindModel === null ? undefined : rewindModel.imageRefsOf(...args);
    }

    /** @param {...any} args @returns {any} */
    function inCut(...args) {
      return rewindModel === null ? undefined : rewindModel.inCut(...args);
    }

    /** @param {...any} args @returns {any} */
    function isRecallGesture(...args) {
      return rewindModel === null ? undefined : rewindModel.isRecallGesture(...args);
    }

    /** @param {...any} args @returns {any} */
    function mediaExtensionOf(...args) {
      return rewindModel === null ? undefined : rewindModel.mediaExtensionOf(...args);
    }

    /** @param {...any} args @returns {any} */
    function mergeCandidatePages(...args) {
      return rewindModel === null ? undefined : rewindModel.mergeCandidatePages(...args);
    }

    /** @param {...any} args @returns {any} */
    function mergeCuts(...args) {
      return rewindModel === null ? undefined : rewindModel.mergeCuts(...args);
    }

    /** @param {...any} args @returns {any} */
    function mergeGhostCuts(...args) {
      return rewindModel === null ? undefined : rewindModel.mergeGhostCuts(...args);
    }

    /** @param {...any} args @returns {any} */
    function modeLabelKey(...args) {
      return rewindModel === null ? undefined : rewindModel.modeLabelKey(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeAuditEntries(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeAuditEntries(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeAuditEntry(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeAuditEntry(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeCandidatePage(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeCandidatePage(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeFiles(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeFiles(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeGhost(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeGhost(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeGhostItem(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeGhostItem(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeHealth(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeHealth(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeImages(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeImages(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizePathList(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizePathList(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizePreview(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizePreview(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeRescuePaths(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeRescuePaths(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeRescueResult(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeRescueResult(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeRescues(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeRescues(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeRestoreList(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeRestoreList(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeStateChanges(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeStateChanges(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeTab(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeTab(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeTrashImpact(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeTrashImpact(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeTrashOps(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeTrashOps(...args);
    }

    /** @param {...any} args @returns {any} */
    function normalizeTrashResult(...args) {
      return rewindModel === null ? undefined : rewindModel.normalizeTrashResult(...args);
    }

    /** @param {...any} args @returns {any} */
    function pageParamsOf(...args) {
      return rewindModel === null ? undefined : rewindModel.pageParamsOf(...args);
    }

    /** @param {...any} args @returns {any} */
    function parseCutBroadcast(...args) {
      return rewindModel === null ? undefined : rewindModel.parseCutBroadcast(...args);
    }

    /** @param {...any} args @returns {any} */
    function previewOf(...args) {
      return rewindModel === null ? undefined : rewindModel.previewOf(...args);
    }

    /** @param {...any} args @returns {any} */
    function recallStep(...args) {
      return rewindModel === null ? undefined : rewindModel.recallStep(...args);
    }

    /** @param {...any} args @returns {any} */
    function recoverableHintKeys(...args) {
      return rewindModel === null ? undefined : rewindModel.recoverableHintKeys(...args);
    }

    /** @param {...any} args @returns {any} */
    function relativeOf(...args) {
      return rewindModel === null ? undefined : rewindModel.relativeOf(...args);
    }

    /** @param {...any} args @returns {any} */
    function resolveCutSession(...args) {
      return rewindModel === null ? undefined : rewindModel.resolveCutSession(...args);
    }

    /** @param {...any} args @returns {any} */
    function rewindSummaryOf(...args) {
      return rewindModel === null ? undefined : rewindModel.rewindSummaryOf(...args);
    }

    function sanitizePrefs(/** @type {any} */ raw) {
      if (rewindModel !== null) return rewindModel.sanitizePrefs(raw);
      const out = /** @type {any} */ (Object.assign({}, PREF_DEFAULTS));
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        if (raw.defaultMode === "chat" || raw.defaultMode === "both")
          out.defaultMode = raw.defaultMode;
        if (Number.isFinite(raw.pageSize))
          out.pageSize = Math.min(PAGE_SIZE_MAX, Math.max(PAGE_SIZE_MIN, Math.round(raw.pageSize)));
        for (const key of ["confirmOnList", "recallEnabled"])
          if (typeof raw[key] === "boolean") out[key] = raw[key];
      }
      return out;
    }
    /** @param {...any} args @returns {any} */
    function signatureOfCuts(...args) {
      return rewindModel === null ? undefined : rewindModel.signatureOfCuts(...args);
    }

    /** @param {...any} args @returns {any} */
    function skippedReasonSummary(...args) {
      return rewindModel === null ? undefined : rewindModel.skippedReasonSummary(...args);
    }

    /** @param {...any} args @returns {any} */
    function skipReasonKey(...args) {
      return rewindModel === null ? undefined : rewindModel.skipReasonKey(...args);
    }

    /** @param {...any} args @returns {any} */
    function textOfMessage(...args) {
      return rewindModel === null ? undefined : rewindModel.textOfMessage(...args);
    }

    /** @param {...any} args @returns {any} */
    function trashPartialOf(...args) {
      return rewindModel === null ? undefined : rewindModel.trashPartialOf(...args);
    }

    class DoubleEscape {
      /** @param {any} intervalMs 双击窗口（毫秒） */
      constructor(intervalMs) {
        this.intervalMs = typeof intervalMs === "number" && intervalMs > 0 ? intervalMs : 500;
        /** @type {{ sessionId: any, time: number } | null} */
        this.first = null;
      }

      reset() {
        this.first = null;
      }

      /** @param {any} input @returns {boolean} */
      press(input) {
        let sessionId = input ? input.sessionId : undefined;
        let at = input && typeof input.time === "number" ? input.time : Date.now();
        let first = this.first;
        if (
          first &&
          first.sessionId === sessionId &&
          at >= first.time &&
          at - first.time <= this.intervalMs
        ) {
          this.first = null;
          return true;
        }
        this.first = { sessionId: sessionId, time: at };
        return false;
      }
    }
    function useStore(/** @type {any} */ store) {
      return React.useSyncExternalStore(store.subscribe, store.getSnapshot);
    }

    /** 当前会话 id（回溯可见性层与模型层共用）。 @type {string | null} */
    let activeSession = null;
    // 这些常量/类两边都要用：定义留在 client 半，chunk 通过 deps 取。
    let PREF_STORAGE_KEY = "dsh-session-rewind.prefs.v1";

    let PREF_DEFAULTS = Object.freeze({
      defaultMode: "chat",
      pageSize: 100,
      confirmOnList: true,
      recallEnabled: true,
    });

    let PAGE_SIZE_MIN = 20;

    let PAGE_SIZE_MAX = 500;

    let RECALL_LIMIT = 100;

    let RECALL_TTL_MS = 1500;

    let CARET_LINE_RATIO = 0.6;

    let CUT_BROADCAST_KEY = "dsh-session-rewind.cut-broadcast.v1";

    let DRAWER_TABS = ["ghost", "audit", "rescues"];

    let FOCUSABLE_SELECTOR =
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

    let SETTINGS_SAVE_TIMING = { resetMs: 2500 };

    class RewindVisibilityBuilder {
      /** @param {any} inner @param {any} cutsRef @param {any} sessionId */
      constructor(inner, cutsRef, sessionId) {
        this.inner = inner;
        this.cutsRef = cutsRef;
        this.initialSessionId = typeof sessionId === "string" ? sessionId : null;
        // 一旦在 rebuild 期间观察到会话 id 就记住：之后流式 apply 没有 activeSession 时
        // 仍能用宿主 cuts 兜底（否则 apply 会把 hidden 全量替换回 visible）。
        this.sessionId = this.initialSessionId;
        /** @type {Map<string, any>} */
        this.originals = new Map();
        /** @type {Map<string, any>} */
        this.derived = new Map();
        /** @type {Map<string, any>} */
        this.derivedBase = new Map();
        /** @type {any[]} */
        this.cuts = [];
        this.cutSignature = "[]";
        this.lastSignature = "[]";
      }

      get empty() {
        return this.inner ? this.inner.empty : undefined;
      }

      /** @param {any} node */
      setOriginal(node) {
        if (node && typeof node.key === "string") this.originals.set(node.key, node);
      }

      /** @param {any} nodes */
      setAll(nodes) {
        this.originals.clear();
        this.derived.clear();
        this.derivedBase.clear();
        for (let i = 0; i < nodes.length; i += 1) this.setOriginal(nodes[i]);
        this.refreshCuts();
      }

      refreshCuts() {
        this.sessionId = resolveCutSession(this.sessionId, activeSession, this.initialSessionId);
        let marker = collectCuts(Array.from(this.originals.values()));
        let fallback = cutsForSession(this.sessionId, null, null, this.cutsRef);
        this.cuts = mergeCuts(marker, fallback);
        this.cutSignature = signatureOfCuts(this.cuts);
      }

      /** @param {any} node */
      deriveOne(node) {
        let key = node?.key;
        if (this.derivedBase.get(key) === node && this.derived.has(key))
          return this.derived.get(key);
        let out = inCut(node, this.cuts) ? hiddenNode(node) : node;
        this.derivedBase.set(key, node);
        this.derived.set(key, out);
        return out;
      }

      deriveAll() {
        /** @type {any[]} */
        let out = [];
        let self = this;
        this.originals.forEach(function each(/** @type {any} */ node) {
          out.push(self.deriveOne(node));
        });
        return out;
      }

      /** @param {any} input */
      replace(input) {
        let nodes = input && Array.isArray(input.nodes) ? input.nodes : [];
        this.setAll(nodes);
        this.lastSignature = this.cutSignature;
        /** @type {{ nodes: any[], timeline: any, changedTurns?: any }} */
        let payload = { nodes: this.deriveAll(), timeline: input ? input.timeline : undefined };
        if (input && input.changedTurns !== undefined) payload.changedTurns = input.changedTurns;
        return this.inner.replace(payload);
      }

      /** @param {any} input */
      apply(input) {
        let upserts = input && Array.isArray(input.upserts) ? input.upserts : [];
        for (let i = 0; i < upserts.length; i += 1) this.setOriginal(upserts[i]);
        this.refreshCuts();
        if (this.cutSignature !== this.lastSignature) {
          this.lastSignature = this.cutSignature;
          /** @type {{ nodes: any[], timeline: any, changedTurns?: any }} */
          let full = { nodes: this.deriveAll(), timeline: input ? input.timeline : undefined };
          if (input && input.changedTurns !== undefined) full.changedTurns = input.changedTurns;
          return this.inner.replace(full);
        }
        /** @type {any[]} */
        let derived = [];
        for (let j = 0; j < upserts.length; j += 1) derived.push(this.deriveOne(upserts[j]));
        /** @type {{ upserts: any[], timeline: any, changedTurns?: any }} */
        let payload = { upserts: derived, timeline: input ? input.timeline : undefined };
        if (input && input.changedTurns !== undefined) payload.changedTurns = input.changedTurns;
        return this.inner.apply(payload);
      }

      groupInput() {
        return this.inner && typeof this.inner.groupInput === "function"
          ? this.inner.groupInput()
          : undefined;
      }

      publish() {
        if (this.inner && typeof this.inner.publish === "function") this.inner.publish();
      }
    }

    // ADR 0030 Stage 6a（session-rewind 第二轮）：模型层搬进 client.rewind-model.js。
    /** @type {any} */
    let rewindModelModule = null;
    /** @type {any} */
    let rewindModel = null;

    function rebuildSession(/** @type {any} */ ui, /** @type {any} */ sessionId) {
      if (!ui || typeof ui.binding !== "function" || typeof sessionId !== "string") return;
      let previous = activeSession;
      activeSession = sessionId;
      try {
        let binding = ui.binding(sessionId);
        if (binding && typeof binding.rebuild === "function") binding.rebuild();
      } catch (_error) {
        // 该会话此刻不可重建（teardown 窗口）；忽略。
      } finally {
        activeSession = previous;
      }
    }

    /** 所有 retainedBy > 0 的会话重建一次 chat。 */
    function rebuildOpenSessions(/** @type {any} */ ui, /** @type {any} */ sessions) {
      if (!ui || !sessions) return;
      let snapshot;
      try {
        let list = sessions.list;
        snapshot = list && typeof list.getSnapshot === "function" ? list.getSnapshot() : undefined;
      } catch (_error) {
        return;
      }
      if (!snapshot) return;
      let ids = new Set();
      if (Array.isArray(snapshot.ids))
        snapshot.ids.forEach((/** @type {any} */ id) => {
          ids.add(id);
        });
      if (snapshot.byId)
        Object.keys(snapshot.byId).forEach((/** @type {any} */ id) => {
          ids.add(id);
        });
      let byId = snapshot.byId || {};
      ids.forEach((/** @type {any} */ id) => {
        let row = byId[id];
        let retained = row?.retainedBy;
        if (!retained) return;
        let total = 0;
        Object.keys(retained).forEach((/** @type {any} */ source) => {
          let count = retained[source];
          if (typeof count === "number") total += count;
        });
        if (total > 0) rebuildSession(ui, id);
      });
    }

    /**
     * 安装可见性层：找到 views 里 target==='chat' 的定义，保存并替换 create。
     * 卸载时还原。ctx.effect 生命周期内生效。
     */
    function installChatVisibility(/** @type {any} */ ctx, /** @type {any} */ cutsRef) {
      let stopped = false;
      function install() {
        /** @type {null | (() => void)} */
        let currentCleanup = null;
        function installOn(/** @type {any} */ ui) {
          try {
            if (typeof currentCleanup === "function") currentCleanup();
            currentCleanup = null;
            if (!ui?.views || typeof ui.views.entries !== "function") return;
            let views = ui.views;
            let patches = new Map();
            function restore() {
              patches.forEach((/** @type {any} */ record, /** @type {any} */ definition) => {
                try {
                  if (definition.create === record.wrapper) definition.create = record.original;
                } catch (_error) {
                  /* ignore */
                }
              });
              patches.clear();
            }
            function ensure() {
              try {
                let found;
                let entries = views.entries();
                for (let i = 0; i < entries.length; i += 1) {
                  if (entries[i] && entries[i].target === "chat") {
                    found = entries[i];
                    break;
                  }
                }
                if (!found || typeof found.create !== "function") return;
                let record = patches.get(found);
                if (record && found.create === record.wrapper) return;
                let original = found.create;
                let wrapper = function createRewindAwareBuilder() {
                  return new RewindVisibilityBuilder(original.call(found), cutsRef, activeSession);
                };
                found.create = wrapper;
                patches.set(found, { original: original, wrapper: wrapper });
              } catch (_error) {
                /* 探测失败不影响其它功能 */
              }
            }
            let unsubscribe = null;
            try {
              if (typeof views.subscribe === "function") unsubscribe = views.subscribe(ensure);
            } catch (_error) {
              unsubscribe = null;
            }
            ensure();
            rebuildOpenSessions(ui, ctx.sessions);
            currentCleanup = function cleanup() {
              try {
                if (typeof unsubscribe === "function") unsubscribe();
              } catch (_error) {
                /* ignore */
              }
              restore();
              rebuildOpenSessions(ui, ctx.sessions);
            };
          } catch (_error) {
            /* degrade */
          }
        }
        let scopeOff = null;
        try {
          if (typeof ctx.inject === "function") {
            scopeOff = ctx.inject(["uiConversation"], (/** @type {any} */ scope) => {
              if (stopped) return;
              let ui;
              try {
                ui = scope.get("uiConversation");
              } catch (_error) {
                ui = undefined;
              }
              installOn(ui);
            });
          } else {
            installOn(safeGet(ctx, "uiConversation"));
          }
        } catch (_error) {
          /* degrade */
        }
        return function dispose() {
          stopped = true;
          try {
            if (typeof scopeOff === "function") scopeOff();
          } catch (_error) {
            /* ignore */
          }
          try {
            if (typeof currentCleanup === "function") currentCleanup();
          } catch (_error) {
            /* ignore */
          }
          currentCleanup = null;
        };
      }
      if (typeof ctx.effect === "function")
        return ctx.effect(install, "session-rewind: chat visibility");
      return install();
    }

    // ------------------------------------------------------------------
    // 每消息 ↶ 按钮：接管 conversation.chat.node 里 key==='user' 的 entry
    // ------------------------------------------------------------------

    /** 读注册组件背后的 renderer（解包 memo / forwardRef）。 */
    function rendererOf(/** @type {any} */ component) {
      if (typeof component === "function") return component;
      if (component && typeof component === "object") {
        if (typeof component.type === "function") return component.type;
        if (typeof component.render === "function") return component.render;
      }
      return undefined;
    }

    /** 行渲染 props 的寻址字段；形状不符返回 undefined。 */
    function targetOf(/** @type {any} */ props) {
      if (!props) return undefined;
      let node = props.node;
      let data = node?.data;
      let sessionId = props.sessionId;
      if (
        typeof sessionId !== "string" &&
        props.session &&
        typeof props.session.sessionId === "string"
      ) {
        sessionId = props.session.sessionId;
      }
      if (typeof sessionId !== "string") return undefined;
      if (!data || typeof data.seq !== "number" || typeof data.time !== "number") return undefined;
      return { sessionId: sessionId, seq: data.seq, time: data.time, text: textOfMessage(data) };
    }

    function isUserSource(/** @type {any} */ node) {
      let data = node?.data;
      let source = data?.source;
      return !!source && source.kind === "user";
    }

    /** 给 actions row 追加我们的按钮（extraActions）。形状不符返回原元素。 */
    function appendExtra(
      /** @type {any} */ actionsRow,
      /** @type {any} */ target,
      /** @type {any} */ text,
      /** @type {any} */ deps,
    ) {
      if (!isValidElement(actionsRow)) return actionsRow;
      try {
        let element = deps.renderElement({
          sessionId: target.sessionId,
          seq: target.seq,
          time: target.time,
          text: typeof text === "string" ? text : target.text,
        });
        if (element === null || element === undefined) return actionsRow;
        let existing = actionsRow.props ? actionsRow.props.extraActions : undefined;
        return cloneElement(actionsRow, { extraActions: h(Fragment, null, existing, element) });
      } catch (_error) {
        return actionsRow;
      }
    }

    /** 把我们的按钮塞进行元素构造出的 actions row。兼容两种 shape。 */
    function injectAction(
      /** @type {any} */ row,
      /** @type {any} */ target,
      /** @type {any} */ deps,
    ) {
      let props = row.props || {};
      if (typeof props.actions === "function") {
        let build = props.actions;
        return cloneElement(row, {
          actions: (/** @type {any} */ text) => appendExtra(build(text), target, text, deps),
        });
      }
      let children = props.children;
      if (children === undefined || children === null) return row;
      let list = Array.isArray(children) ? children : [children];
      let changed = false;
      let next = list.map((/** @type {any} */ child) => {
        if (changed || !isValidElement(child)) return child;
        let childProps = child.props || {};
        if (typeof childProps.clock !== "string") return child;
        changed = true;
        return appendExtra(child, target, childProps.text, deps);
      });
      if (!changed) return row;
      return cloneElement(row, { children: next.length === 1 ? next[0] : next });
    }

    /** 包装官方 renderer：先拿行元素，再注入按钮。任何异常原样返回。 */
    function rowWithAction(/** @type {any} */ official, /** @type {any} */ deps) {
      return function RewindActionRow(/** @type {any} */ props) {
        let row;
        try {
          row = official(props);
        } catch (_error) {
          return null;
        }
        try {
          if (!isValidElement(row)) return row;
          if (!isUserSource(props.node)) return row;
          let target = targetOf(props);
          if (!target) return row;
          if (typeof deps.canRewind === "function" && !deps.canRewind(target.sessionId)) return row;
          return injectAction(row, target, deps);
        } catch (_error) {
          return row;
        }
      };
    }

    /** ↶ 图标按钮（28px，跟随宿主主题）。 */
    function RewindButton(/** @type {any} */ props) {
      let label = props.t("button.rewind");
      let onClick = (/** @type {any} */ event) => {
        try {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (event && typeof event.stopPropagation === "function") event.stopPropagation();
        } catch (_error) {
          /* ignore */
        }
        props.onRewind(props.target);
      };
      let icon = h(
        "svg",
        {
          width: 15,
          height: 15,
          viewBox: "0 0 16 16",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.6,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
        },
        h("path", { d: "M6.5 3.5 3 7l3.5 3.5" }),
        h("path", { d: "M3 7h6a3.5 3.5 0 0 1 0 7H7" }),
      );
      let button = h(
        "button",
        {
          type: "button",
          className: "dsh-srw-action",
          title: label,
          "aria-label": label,
          onClick: onClick,
        },
        icon,
      );
      if (typeof Tooltip === "function")
        return h(Tooltip, { label: label, side: "bottom" }, button);
      return button;
    }

    /** 接管 user 行组件，安装/卸载可重复。 */
    function installRowAction(/** @type {any} */ slots, /** @type {any} */ deps) {
      if (!slots || typeof slots.entries !== "function") return function noop() {};
      let taken = new Map();

      function tick() {
        if (typeof slots.register !== "function") return;
        try {
          slots.register(
            { name: "conversation.chat.node", key: "dsh-session-rewind:mount" },
            () => null,
          )();
        } catch (_error) {
          /* 只影响刷新速度 */
        }
      }

      function takeOver(/** @type {any} */ entry) {
        if (!entry || taken.has(entry)) return false;
        if (entry.options?.key !== "user") return false;
        let official = rendererOf(entry.component);
        if (!official) return false;
        let original = entry.component;
        let replacement = rowWithAction(official, deps);
        try {
          entry.component = replacement;
        } catch (_error) {
          return false;
        }
        taken.set(entry, { original: original, replacement: replacement });
        return true;
      }

      function sync() {
        let changed = false;
        let entries;
        try {
          entries = slots.entries("conversation.chat.node");
        } catch (_error) {
          return;
        }
        if (!entries) return;
        for (let i = 0; i < entries.length; i += 1) if (takeOver(entries[i])) changed = true;
        if (changed) tick();
      }

      sync();
      let unsubscribe = null;
      try {
        if (typeof slots.subscribe === "function")
          unsubscribe = slots.subscribe("conversation.chat.node", sync);
      } catch (_error) {
        unsubscribe = null;
      }
      return function dispose() {
        try {
          if (typeof unsubscribe === "function") unsubscribe();
        } catch (_error) {
          /* ignore */
        }
        taken.forEach((/** @type {any} */ record, /** @type {any} */ entry) => {
          try {
            if (entry.component === record.replacement) entry.component = record.original;
          } catch (_error) {
            /* ignore */
          }
        });
        taken.clear();
      };
    }

    // ------------------------------------------------------------------
    // 浮层 UI（候选列表 / 确认框 / 回溯抽屉 / toast）
    // ------------------------------------------------------------------

    /**
     * 抽屉回收站「清空」内联确认行的焦点选择范围。
     *
     * 抽屉页签按钮本身带 `data-modal-autofocus`，抽屉里 `querySelector` 会先命中的是页签，
     * 所以内联确认出现时要在确认行范围内优先找主按钮（复审 N3）。
     */
    const INLINE_CONFIRM_FOCUS_SELECTOR = "[data-srw-trash-clear] [data-modal-autofocus]";

    /**
     * 浮层打开/状态变化时该聚焦哪个节点：内联确认行优先，其次常规 `data-modal-autofocus`
     * （对话框主按钮 / 抽屉当前页签），最后任意可聚焦元素。
     * @param {any} host 浮层根节点（document 兼容的 querySelector 即可）
     * @returns {any}
     */
    function pickOverlayFocusTarget(host) {
      return (
        (host && typeof host.querySelector === "function"
          ? host.querySelector(INLINE_CONFIRM_FOCUS_SELECTOR) ||
            host.querySelector("[data-modal-autofocus]") ||
            host.querySelector(FOCUSABLE_SELECTOR)
          : null) || null
      );
    }

    function safeGet(/** @type {any} */ ctx, /** @type {any} */ name) {
      try {
        return ctx && typeof ctx.get === "function" ? ctx.get(name) : undefined;
      } catch (_error) {
        return undefined;
      }
    }

    function createCutStore() {
      let map = new Map();
      function isCut(/** @type {any} */ cut) {
        return !!cut && typeof cut.targetSeq === "number" && typeof cut.markerSeq === "number";
      }
      return {
        get: (/** @type {any} */ sessionId) => {
          let list = map.get(sessionId);
          return list ? list.slice() : [];
        },
        set: (/** @type {any} */ sessionId, /** @type {any} */ cuts) => {
          if (!Array.isArray(cuts)) {
            map.set(sessionId, []);
            return;
          }
          map.set(
            sessionId,
            cuts.filter(isCut).map((/** @type {any} */ cut) => ({
              targetSeq: cut.targetSeq,
              markerSeq: cut.markerSeq,
            })),
          );
        },
        add: (/** @type {any} */ sessionId, /** @type {any} */ cut) => {
          if (!isCut(cut)) return;
          let list = map.get(sessionId) || [];
          let exists = list.some(
            (/** @type {any} */ item) =>
              item.targetSeq === cut.targetSeq && item.markerSeq === cut.markerSeq,
          );
          if (exists) return;
          map.set(sessionId, list.concat([{ targetSeq: cut.targetSeq, markerSeq: cut.markerSeq }]));
        },
        has: (/** @type {any} */ sessionId) => map.has(sessionId),
        clear: (/** @type {any} */ sessionId) => {
          map.delete(sessionId);
        },
      };
    }

    // ------------------------------------------------------------------
    // 插件主体
    // ------------------------------------------------------------------

    try {
      if (typeof require.async === "function") {
        require.async("./client.rewind-views.js").then(
          (mod) => {
            rewindViewsModule = mod;
            markChunkReady();
            rewindViews = rewindViewsModule({
              React,
              h,
              DRAWER_TABS,
              EMPTY_ASYNC_STATUS,
              fileModeState,
              FOCUSABLE_SELECTOR,
              focusWrapIndex,
              formatBytes,
              formatCount,
              formatDateTime,
              Fragment,
              ghostCutKey,
              healthCheckDetail,
              healthCheckLabel,
              modeLabelKey,
              PAGE_SIZE_MAX,
              PAGE_SIZE_MIN,
              pickOverlayFocusTarget,
              recoverableHintKeys,
              relativeOf,
              skippedReasonSummary,
              Tooltip,
              useStore,
            });
            pushRewindSettingsDeps();
            /** @type {any} */ (window).__dshClientChunks = Object.assign(
              /** @type {any} */ (window).__dshClientChunks || {},
              { rewindViews: true },
            );
          },
          (error) => {
            /** @type {any} */ (window).__dshClientChunks = Object.assign(
              /** @type {any} */ (window).__dshClientChunks || {},
              { rewindViews: String(/** @type {any} */ (error)?.message || error).slice(0, 200) },
            );
          },
        );
      }
    } catch (error) {
      /** @type {any} */ (window).__dshClientChunks = Object.assign(
        /** @type {any} */ (window).__dshClientChunks || {},
        { rewindViews: String(/** @type {any} */ (error)?.message || error).slice(0, 200) },
      );
    }

    try {
      if (typeof require.async === "function") {
        require.async("./client.rewind-model.js").then(
          (mod) => {
            rewindModelModule = mod;
            markChunkReady();
            rewindModel = rewindModelModule({
              React,
              activeSession,
              CARET_LINE_RATIO,
              CUT_BROADCAST_KEY,
              DoubleEscape,
              DRAWER_TABS,
              FOCUSABLE_SELECTOR,
              PAGE_SIZE_MAX,
              PAGE_SIZE_MIN,
              PREF_DEFAULTS,
              PREF_STORAGE_KEY,
              RECALL_LIMIT,
              RECALL_TTL_MS,
              RewindVisibilityBuilder,
              SETTINGS_SAVE_TIMING,
            });
            /** @type {any} */ (window).__dshClientChunks = Object.assign(
              /** @type {any} */ (window).__dshClientChunks || {},
              { rewindModel: true },
            );
          },
          (error) => {
            /** @type {any} */ (window).__dshClientChunks = Object.assign(
              /** @type {any} */ (window).__dshClientChunks || {},
              { rewindModel: String(/** @type {any} */ (error)?.message || error).slice(0, 200) },
            );
          },
        );
      }
    } catch (error) {
      /** @type {any} */ (window).__dshClientChunks = Object.assign(
        /** @type {any} */ (window).__dshClientChunks || {},
        { rewindModel: String(/** @type {any} */ (error)?.message || error).slice(0, 200) },
      );
    }

    exports.inject = ["slots", "locale", "sessions", "shortcuts", "connection"];
    /** @param {any} ctx */
    exports.apply = function apply(/** @type {any} */ ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh: zh, en: en }), "session-rewind: dictionaries");

      /** @type {any} */
      let t;
      try {
        t = ctx.locale.bind(NS);
      } catch (_error) {
        t = function fallbackT(/** @type {any} */ key) {
          return key;
        };
      }

      // 注入样式：全部走宿主 CSS 变量，深浅色自动跟随；用 data-plugin 标注归属。
      ctx.effect(() => {
        let style = document.createElement("style");
        style.dataset.plugin = "@kangyishuai/dsh-session-rewind";
        style.textContent = [
          ".dsh-srw-action{width:28px;height:28px;border-radius:var(--dsw-radius-sm,6px);color:var(--dsw-alias-label-tertiary,GrayText);background:transparent;border:none;display:inline-flex;align-items:center;justify-content:center;padding:0;cursor:pointer;transition:background-color 120ms ease,color 120ms ease;}",
          ".dsh-srw-action:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.16));color:var(--dsw-alias-label-secondary,GrayText);}",
          ".dsh-srw-action:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4f7cff);outline-offset:1px;}",
          ".dsh-srw-mask{position:fixed;inset:0;z-index:2147000000;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.45));display:flex;align-items:center;justify-content:center;}",
          ".dsh-srw-dialog{width:min(560px,92vw);max-height:78vh;overflow:auto;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base,Canvas));color:var(--dsw-alias-label-primary,CanvasText);border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));border-radius:10px;padding:18px 20px;box-shadow:0 16px 48px rgba(0,0,0,.35);font-size:13px;line-height:1.6;}",
          ".dsh-srw-title{font-size:15px;font-weight:600;margin-bottom:6px;}",
          ".dsh-srw-desc{color:var(--dsw-alias-label-secondary,GrayText);margin-bottom:12px;}",
          ".dsh-srw-list{display:flex;flex-direction:column;gap:2px;}",
          ".dsh-srw-dim{color:var(--dsw-alias-label-tertiary,GrayText);padding:8px 0;}",
          ".dsh-srw-error{color:var(--dsw-alias-state-error-primary,#d9534f);padding:8px 0;}",
          ".dsh-srw-row{display:flex;gap:10px;align-items:baseline;width:100%;text-align:left;padding:8px 10px;border:none;border-radius:8px;background:transparent;color:inherit;cursor:pointer;font-size:13px;}",
          ".dsh-srw-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));}",
          ".dsh-srw-row[data-active=true]{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.16));}",
          ".dsh-srw-preview{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
          ".dsh-srw-time{color:var(--dsw-alias-label-tertiary,GrayText);font-size:12px;white-space:nowrap;}",
          ".dsh-srw-target{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));border-radius:8px;padding:10px 12px;display:flex;gap:10px;align-items:baseline;}",
          ".dsh-srw-footer{display:flex;justify-content:flex-end;gap:8px;margin-top:16px;}",
          ".dsh-srw-btn{padding:6px 14px;border-radius:8px;font-size:13px;cursor:pointer;background:transparent;color:var(--dsw-alias-label-primary,inherit);border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));}",
          ".dsh-srw-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.16));}",
          ".dsh-srw-btn:disabled{opacity:.45;cursor:not-allowed;}",
          // 主按钮：底与字必须成对取自宿主语义 token。--dsw-alias-brand-primary 是「反色表面色」
          // （浅色近黑 #0f1115、深色近白 #f9fafb），配死白 #fff 会在深色主题下变成白底白字（1.05:1）。
          ".dsh-srw-btn-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#4f7cff));color:var(--dsw-alias-label-primary-foreground,#fff);border-color:transparent;font-weight:500;}",
          ".dsh-srw-btn-primary:hover{background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-button-primary-fill));}",
          ".dsh-srw-toast{position:fixed;bottom:24px;right:24px;z-index:2147000000;background:var(--dsw-alias-toast-bg,Canvas);color:var(--dsw-alias-toast-label,CanvasText);border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));border-radius:10px;padding:10px 14px;font-size:13px;box-shadow:0 10px 30px rgba(0,0,0,.35);display:flex;gap:12px;align-items:center;max-width:min(520px,90vw);}",
          ".dsh-srw-toast-text{flex:1;min-width:0;}",
          ".dsh-srw-toast-action{white-space:nowrap;}",
          // toast 底色两个主题都是深色，链接色必须用该表面自己的文字 token + 下划线做可点线索；
          // 用 --dsw-alias-link 在浅色主题会变成 #4176e6 压深底（2.86:1）。
          ".dsh-srw-toast .dsh-srw-toast-action{color:var(--dsw-alias-toast-label,#fff);text-decoration:underline;text-underline-offset:2px;}",
          ".dsh-srw-body{display:flex;flex-direction:column;gap:10px;}",
          ".dsh-srw-search{width:100%;box-sizing:border-box;padding:7px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));background:var(--dsw-alias-bg-layer-1,transparent);color:inherit;font-size:13px;margin-bottom:6px;}",
          ".dsh-srw-search:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4f7cff);outline-offset:1px;}",
          ".dsh-srw-summary{font-weight:600;}",
          ".dsh-srw-group{display:flex;flex-direction:column;gap:6px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2));border-radius:8px;padding:10px 12px;}",
          ".dsh-srw-group-title{display:flex;justify-content:space-between;align-items:center;font-weight:600;color:var(--dsw-alias-label-secondary,GrayText);font-size:12px;}",
          ".dsh-srw-option{display:flex;gap:8px;align-items:flex-start;cursor:pointer;border-radius:6px;padding:4px 6px;}",
          ".dsh-srw-option[data-active=true]{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));}",
          ".dsh-srw-option[data-disabled=true]{opacity:.55;cursor:not-allowed;}",
          ".dsh-srw-option input{margin-top:3px;}",
          ".dsh-srw-option-body{display:flex;flex-direction:column;gap:1px;min-width:0;}",
          ".dsh-srw-option-label{font-weight:500;}",
          ".dsh-srw-option-hint{color:var(--dsw-alias-label-tertiary,GrayText);font-size:12px;}",
          ".dsh-srw-option-reason{color:var(--dsw-alias-state-error-primary,#d9534f);font-size:12px;}",
          ".dsh-srw-files{display:flex;flex-direction:column;gap:4px;}",
          ".dsh-srw-files-title{font-weight:500;}",
          ".dsh-srw-paths{display:flex;flex-direction:column;gap:2px;font-size:12px;}",
          ".dsh-srw-path{display:flex;gap:8px;align-items:baseline;padding:2px 0;min-width:0;}",
          ".dsh-srw-path-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--ds-font-family-code,ui-monospace,monospace);}",
          ".dsh-srw-path[data-kind=restore] .dsh-srw-path-name{color:var(--dsw-alias-state-success-primary,#3c9a5f);}",
          // 警告色：宿主 token 是 state-warn-*（没有 state-warning-*）。文字用 warn-label，描边才用 warn-primary。
          ".dsh-srw-path[data-kind=trash] .dsh-srw-path-name{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary));}",
          ".dsh-srw-path[data-kind=conflict] .dsh-srw-path-name,.dsh-srw-path[data-kind=skipped] .dsh-srw-path-name{color:var(--dsw-alias-state-error-primary,#d9534f);}",
          ".dsh-srw-path-bytes,.dsh-srw-path-reason{color:var(--dsw-alias-label-tertiary,GrayText);white-space:nowrap;}",
          ".dsh-srw-warn{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary));}",
          ".dsh-srw-warn-list{display:flex;flex-direction:column;gap:3px;}",
          ".dsh-srw-warn-title{font-weight:600;color:var(--dsw-alias-state-error-primary,#d9534f);}",
          ".dsh-srw-badge{font-size:11px;color:var(--dsw-alias-label-tertiary,GrayText);border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.3));border-radius:999px;padding:0 7px;white-space:nowrap;}",
          ".dsh-srw-badge[data-ok=true]{color:var(--dsw-alias-state-success-primary,#3c9a5f);}",
          ".dsh-srw-badge[data-ok=false]{color:var(--dsw-alias-state-error-primary,#d9534f);}",
          ".dsh-srw-load-older{display:flex;justify-content:center;padding-top:8px;}",
          ".dsh-srw-link{background:none;border:none;padding:0 2px;color:var(--dsw-alias-link,var(--dsw-alias-brand-primary,#4f7cff));cursor:pointer;font-size:12px;}",
          ".dsh-srw-link:hover{text-decoration:underline;}",
          ".dsh-srw-link:disabled{opacity:.5;cursor:not-allowed;text-decoration:none;}",
          ".dsh-srw-btn-sm{padding:3px 10px;font-size:12px;}",
          ".dsh-srw-drawer-mask{position:fixed;inset:0;z-index:2147000000;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.35));display:flex;justify-content:flex-end;}",
          ".dsh-srw-drawer{width:min(520px,94vw);height:100%;overflow:auto;box-sizing:border-box;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base,Canvas));color:var(--dsw-alias-label-primary,CanvasText);border-left:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));padding:16px 18px;font-size:13px;line-height:1.6;box-shadow:-16px 0 48px rgba(0,0,0,.3);}",
          ".dsh-srw-drawer-head{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:10px;}",
          ".dsh-srw-drawer-title{margin-bottom:0;}",
          ".dsh-srw-drawer-actions{display:flex;gap:10px;}",
          ".dsh-srw-tabs{display:flex;gap:2px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.25));margin-bottom:12px;}",
          ".dsh-srw-tab{background:none;border:none;border-bottom:2px solid transparent;color:var(--dsw-alias-label-tertiary,GrayText);padding:6px 10px;font-size:13px;cursor:pointer;}",
          ".dsh-srw-tab[data-active=true]{color:var(--dsw-alias-label-primary,inherit);border-bottom-color:var(--dsw-alias-brand-primary,#4f7cff);}",
          ".dsh-srw-tab-body{display:flex;flex-direction:column;gap:10px;}",
          ".dsh-srw-cuts{display:flex;flex-direction:column;gap:12px;}",
          // 时间线：竖线 + 圆点 + 卡片
          ".dsh-srw-timeline{display:flex;flex-direction:column;gap:0;position:relative;}",
          ".dsh-srw-tl-node{position:relative;display:flex;gap:12px;padding:0 0 14px 0;}",
          ".dsh-srw-tl-node::before{content:'';position:absolute;left:5px;top:14px;bottom:0;width:1px;background:var(--dsw-alias-border-l3,rgba(128,128,128,.35));}",
          ".dsh-srw-tl-node:last-child{padding-bottom:0;}",
          ".dsh-srw-tl-node:last-child::before{display:none;}",
          // 圆点描边环必须用圆点所在表面的底色（对话框/抽屉都是 bg-layer-2），否则深色下会露出黑边。
          ".dsh-srw-tl-dot{flex:none;width:11px;height:11px;margin-top:4px;border-radius:50%;background:var(--dsw-alias-brand-primary,#4f7cff);box-shadow:0 0 0 2px var(--dsw-alias-bg-layer-2,transparent);}",
          ".dsh-srw-tl-node[data-kind='rescue-restore'] .dsh-srw-tl-dot{background:var(--dsw-alias-label-secondary,GrayText);}",
          ".dsh-srw-tl-card{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1;}",
          ".dsh-srw-tl-head{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;}",
          ".dsh-srw-cut{display:flex;flex-direction:column;gap:4px;}",
          ".dsh-srw-cut-head{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;}",
          ".dsh-srw-strong{font-weight:600;}",
          ".dsh-srw-item{display:flex;gap:8px;align-items:baseline;padding:4px 6px;border-radius:6px;}",
          ".dsh-srw-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.1));}",
          ".dsh-srw-kind{font-size:11px;color:var(--dsw-alias-label-tertiary,GrayText);min-width:58px;}",
          ".dsh-srw-item-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
          ".dsh-srw-item-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;}",
          ".dsh-srw-audit-actions{padding:2px 0;}",
          ".dsh-srw-audit-files{font-size:12px;color:var(--dsw-alias-label-secondary,GrayText);}",
          ".dsh-srw-confirm-row{display:flex;flex-direction:column;gap:6px;border:1px solid var(--dsw-alias-state-warn-primary,#c08a2e);border-radius:8px;padding:8px 10px;}",
          ".dsh-srw-setting{display:flex;gap:10px;align-items:center;flex-wrap:wrap;}",
          ".dsh-srw-setting-label{min-width:150px;color:var(--dsw-alias-label-secondary,GrayText);}",
          ".dsh-srw-check{display:flex;gap:8px;align-items:center;cursor:pointer;}",
          ".dsh-srw-input{width:90px;padding:4px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));background:transparent;color:inherit;font-size:13px;}",
          ".dsh-srw-health-group{margin-top:4px;}",
          ".dsh-srw-health{display:flex;flex-direction:column;gap:4px;}",
          ".dsh-srw-health-head{display:flex;gap:10px;align-items:center;}",
          ".dsh-srw-checks{display:flex;flex-direction:column;gap:2px;font-size:12px;}",
          ".dsh-srw-check-row{display:flex;gap:8px;align-items:baseline;}",
          ".dsh-srw-check-row[data-ok=false]{color:var(--dsw-alias-state-error-primary,#d9534f);}",
          ".dsh-srw-check-mark{width:14px;text-align:center;}",
          ".dsh-srw-check-name{font-weight:500;}",
          ".dsh-srw-paths-error .dsh-srw-path-name{color:var(--dsw-alias-state-error-primary,#d9534f);}",
          ".dsh-srw-check-detail{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
          ".dsh-srw-break{word-break:break-all;}",
          ".dsh-srw-saved{padding-top:0;}",
          ".dsh-srw-settings-save{display:flex;gap:10px;align-items:center;margin-top:10px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.25));font-size:12px;color:var(--dsw-alias-label-tertiary,GrayText);}",
          '.dsh-srw-settings-save[data-state="saved"] .dsh-srw-settings-save-text{color:var(--dsw-alias-state-success-primary,#2f9e63);}',
          '.dsh-srw-settings-save[data-state="error"]{color:var(--dsw-alias-state-error-primary,#d9534f);}',
          ".dsh-srw-skipped{padding-top:0;}",
          ".dsh-srw-skip-reason{font-size:12px;color:var(--dsw-alias-label-tertiary,GrayText);}",
          ".dsh-srw-recoverable{margin-top:2px;padding:6px 8px;border-radius:6px;background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.08));}",
          ".dsh-srw-recoverable-line{font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary,GrayText);}",
          ".dsh-srw-drawer-hint{display:flex;gap:10px;align-items:baseline;justify-content:space-between;flex-wrap:wrap;padding:0 2px 6px;font-size:12px;}",
          ".dsh-srw-more{margin-top:6px;padding-top:4px;border-top:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.25));}",
          ".dsh-srw-more-summary{cursor:pointer;font-size:13px;color:var(--dsw-alias-label-secondary,GrayText);}",
          ".dsh-srw-more > .dsh-srw-setting{margin-top:8px;}",
          ".dsh-srw-tab-body > .dsh-srw-group + .dsh-srw-group{margin-top:12px;}",
        ].join("\n");
        document.head.appendChild(style);
        return () => style.remove();
      }, "session-rewind: styles");

      let cutStore = createCutStore();

      /** 输入框召回历史缓存（来源是宿主 sessionRewind/candidates）。 */
      let recallCache = createRecallCache();

      /** 读客户端偏好（localStorage 缺失/脏数据都退回默认值）。 */
      function readPrefs() {
        try {
          let raw = window.localStorage ? window.localStorage.getItem(PREF_STORAGE_KEY) : null;
          if (!raw) return sanitizePrefs(null);
          return sanitizePrefs(JSON.parse(raw));
        } catch (_error) {
          return sanitizePrefs(null);
        }
      }

      /**
       * 写客户端偏好（写不进去只影响持久化，不影响本次会话）。
       * @param {any} next
       * @returns {boolean} 是否真的落进 localStorage（false = 只在内存里）
       */
      function writePrefs(/** @type {any} */ next) {
        try {
          if (window.localStorage) {
            window.localStorage.setItem(PREF_STORAGE_KEY, JSON.stringify(next));
            return true;
          }
        } catch (_error) {
          /* 存储不可用（隐私模式/配额满）：下面的状态行会如实告诉用户 */
        }
        return false;
      }

      let prefs = readPrefs();
      /** 设置分节用的两个 store：偏好与诊断（不与抽屉状态耦合）。 */
      let prefsStore = createStore(prefs);
      let settingsHealthStore = createStore({
        ...EMPTY_ASYNC_STATUS,
        data: null,
      });
      /**
       * 设置分节保存状态（[plugin-conventions §7.2.6]）：自动保存也要看得见结果。
       * state: clean | saved | error；error 时保留最后一次 patch，重试按钮可再写一次。
       * @type {any}
       */
      let settingsSaveStore = createStore({
        state: "clean",
        errorKey: null,
        retryable: false,
      });
      /** @type {any} */
      let settingsSaveTimer = null;
      /** @type {any} */
      let lastPrefsPatch = null;

      function emptyTabState() {
        return { loading: false, errorKey: null, errorParams: null };
      }

      function createDrawerState() {
        return {
          open: false,
          sessionId: null,
          tab: "ghost",
          ghost: Object.assign(emptyTabState(), {
            cuts: [],
            nextCursor: null,
            q: "",
            loadingOlder: false,
          }),
          audit: Object.assign(emptyTabState(), { entries: [], expanded: {} }),
          rescues: Object.assign(emptyTabState(), {
            list: [],
            pendingId: null,
            executingId: null,
            // AUD-REW-08：回收站并入救援点页签（页签数保持 3）。
            trash: { loading: false, errorKey: null, errorParams: null, list: [] },
            trashPendingId: null,
            trashExecutingId: null,
            trashClearId: null,
            trashClearImpact: null,
            trashClearExecuting: false,
          }),
          settings: Object.assign(emptyTabState(), {
            prefs: prefs,
            health: { loading: false, errorKey: null, errorParams: null, data: null },
            saved: false,
          }),
        };
      }

      let store = createStore({
        mode: null,
        origin: null,
        sessionId: null,
        // 候选列表
        candidates: [],
        selected: 0,
        listLoading: false,
        listLoadingOlder: false,
        listCursor: null,
        listSearch: "",
        listErrorKey: null,
        listErrorParams: null,
        // 确认框
        target: null,
        preview: null,
        previewLoading: false,
        previewErrorKey: null,
        previewErrorParams: null,
        rewindMode: "chat",
        showAllPaths: false,
        resend: false,
        busy: false,
        executing: false,
        ...EMPTY_ASYNC_STATUS,
        errorPaths: [],
        // 抽屉
        drawer: createDrawerState(),
        toast: null,
      });

      /** 宿主 RPC 通道。 */
      function call(/** @type {any} */ method, /** @type {any} */ request) {
        let rpc;
        try {
          rpc = ctx.connection?.rpc;
        } catch (_error) {
          rpc = undefined;
        }
        if (!rpc || typeof rpc.call !== "function") {
          return Promise.reject(new Error("session-rewind: no connection to the host"));
        }
        let payload = request === undefined ? { args: {} } : { args: { request: request } };
        return Promise.resolve(rpc.call("/api", `sessionRewind/${method}`, payload)).then(
          (/** @type {any} */ result) => {
            if (!result || typeof result !== "object") return result;
            if (result.ok === false) {
              let error = /** @type {Error & { code?: string, details?: any }} */ (
                new Error(result.error?.message || "host rejected the call")
              );
              error.code = result.error ? result.error.code : undefined;
              error.details =
                result.error && typeof result.error === "object" ? result.error.details : undefined;
              throw error;
            }
            return Object.hasOwn(result, "value") ? result.value : result;
          },
        );
      }

      function patch(/** @type {any} */ partial) {
        store.set((/** @type {any} */ previous) =>
          Object.assign({}, previous, typeof partial === "function" ? partial(previous) : partial),
        );
      }

      /** 更新抽屉（section 为空 = 更新抽屉顶层字段）。 */
      function patchDrawer(/** @type {any} */ section, /** @type {any} */ partial) {
        patch((/** @type {any} */ state) => {
          let drawer = state.drawer;
          if (!drawer) return {};
          let nextDrawer = Object.assign({}, drawer);
          if (section) {
            nextDrawer[section] = Object.assign(
              {},
              drawer[section],
              typeof partial === "function" ? partial(drawer[section]) : partial,
            );
          } else {
            Object.assign(nextDrawer, typeof partial === "function" ? partial(drawer) : partial);
          }
          return { drawer: nextDrawer };
        });
      }

      /**
       * @param {any} toast { key?, params?, text?, action? }
       */
      function showToast(toast) {
        patch({ toast: toast || null });
      }

      function showToastKey(/** @type {any} */ key, /** @type {any} */ params = {}) {
        showToast({ key: key, params: params || {} });
      }

      function uiConversationOf() {
        return safeGet(ctx, "uiConversation");
      }

      function rebuildSessionById(/** @type {any} */ sessionId) {
        let ui = uiConversationOf();
        if (ui) rebuildSession(ui, sessionId);
      }

      function bindingOf(/** @type {any} */ sessionId) {
        try {
          return ctx.sessions && typeof ctx.sessions.binding === "function"
            ? ctx.sessions.binding(sessionId)
            : undefined;
        } catch (_error) {
          return undefined;
        }
      }

      function sessionSnapshotOf(/** @type {any} */ sessionId) {
        let binding = bindingOf(sessionId);
        if (!binding?.session || typeof binding.session.getSnapshot !== "function")
          return undefined;
        try {
          return binding.session.getSnapshot();
        } catch (_error) {
          return undefined;
        }
      }

      /** 子代理会话：不显示按钮、不响应 Esc Esc、host 返回 inert。 */
      function isInert(/** @type {any} */ sessionId) {
        let snapshot = sessionSnapshotOf(sessionId);
        if (!snapshot) return false;
        return snapshot.subagent !== null && snapshot.subagent !== undefined;
      }

      /** 空闲会话才参与双击判定。 */
      function isIdle(/** @type {any} */ sessionId) {
        let snapshot = sessionSnapshotOf(sessionId);
        if (!snapshot) return false;
        if (snapshot.removed) return false;
        if (snapshot.running !== false) return false;
        return snapshot.subagent === null || snapshot.subagent === undefined;
      }

      /** 回填输入框；返回 'ok' | 'draft' | 'none'。 */
      /** 复用刚回填的 draft 直接提交（「回退后立即重发」）。 @param {any} sessionId */
      function submitComposer(/** @type {any} */ sessionId) {
        try {
          let conversation = safeGet(ctx, "conversation");
          let scope =
            ctx.sessions && typeof ctx.sessions.scope === "function"
              ? ctx.sessions.scope(sessionId)
              : undefined;
          if (!conversation?.input || typeof conversation.input.for !== "function") return false;
          if (scope === undefined) return false;
          let facade = conversation.input.for(scope);
          if (!facade) return false;
          if (facade.actions && typeof facade.actions.submit === "function") {
            facade.actions.submit();
            return true;
          }
          if (typeof facade.submit === "function") {
            facade.submit("queue");
            return true;
          }
          return false;
        } catch (_error) {
          return false;
        }
      }

      /**
       * 某会话输入框的 façade（`conversation.input.for(scope)`）。
       * 拿不到时返回 undefined —— 调用方自己决定退化路径。
       * @param {any} sessionId
       * @returns {any}
       */
      function composerFacadeOf(/** @type {any} */ sessionId) {
        try {
          let conversation = safeGet(ctx, "conversation");
          let scope =
            ctx.sessions && typeof ctx.sessions.scope === "function"
              ? ctx.sessions.scope(sessionId)
              : undefined;
          if (
            conversation?.input &&
            typeof conversation.input.for === "function" &&
            scope !== undefined
          ) {
            return conversation.input.for(scope);
          }
        } catch (_error) {
          /* 退化到 DOM 通道 */
        }
        return undefined;
      }

      /**
       * 把整段文本写进输入框草稿（召回用：允许覆盖当前草稿，与 fillComposer 的区别就在这里）。
       * 优先走宿主 façade 的 `setDraft`；退化路径与 fillComposer 的 DOM 兜底一致。
       * @param {any} sessionId
       * @param {any} text
       * @returns {"ok" | "none"}
       */
      function writeComposerDraft(/** @type {any} */ sessionId, /** @type {any} */ text) {
        let value = typeof text === "string" ? text : "";
        let facade = composerFacadeOf(sessionId);
        if (facade && typeof facade.setDraft === "function") {
          try {
            facade.setDraft(value);
            return "ok";
          } catch (_error) {
            /* 退化到 DOM 通道 */
          }
        }
        let el = null;
        try {
          el = document.querySelector("[data-composer-input]");
        } catch (_error) {
          el = null;
        }
        if (!el || !(el instanceof HTMLElement)) return "none";
        try {
          el.focus();
          let selection =
            typeof document.getSelection === "function" ? document.getSelection() : null;
          if (selection) {
            let range = document.createRange();
            range.selectNodeContents(el);
            selection.removeAllRanges();
            selection.addRange(range);
          }
          let ok = false;
          try {
            ok = document.execCommand("insertText", false, value);
          } catch (_error) {
            ok = false;
          }
          if (!ok) {
            el.textContent = value;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            ok = true;
          }
          return ok ? "ok" : "none";
        } catch (_error) {
          return "none";
        }
      }

      /**
       * 光标是否贴着输入框首/末行（浏览器侧封装；纯判定交给 caretEdges）。
       * @param {any} el contenteditable 输入框
       * @returns {{first: boolean, last: boolean}}
       */
      function caretEdgesOf(/** @type {any} */ el) {
        try {
          let selection =
            typeof document.getSelection === "function" ? document.getSelection() : null;
          if (!selection || selection.rangeCount === 0 || selection.isCollapsed !== true)
            return { first: false, last: false };
          let range = selection.getRangeAt(0).cloneRange();
          range.collapse(true);
          let rect = range.getBoundingClientRect();
          if (
            !rect ||
            (rect.top === 0 && rect.bottom === 0 && rect.width === 0 && rect.height === 0)
          ) {
            let rects = range.getClientRects();
            if (rects && rects.length > 0) rect = rects[0];
          }
          let box = el.getBoundingClientRect();
          let style =
            typeof window.getComputedStyle === "function" ? window.getComputedStyle(el) : null;
          let lineHeight = style ? parseFloat(style.lineHeight) : NaN;
          if (!Number.isFinite(lineHeight) || lineHeight <= 0)
            lineHeight = rect && rect.height > 0 ? rect.height : 20;
          return caretEdges(rect, box, lineHeight);
        } catch (_error) {
          return { first: false, last: false };
        }
      }

      /**
       * 读输入框草稿与提交阶段：优先宿主 façade，拿不到时退回 DOM 文本。
       * @param {any} sessionId
       * @param {any} target 焦点里的 contenteditable
       * @returns {{draft: string, phase: string}}
       */
      function readComposer(/** @type {any} */ sessionId, /** @type {any} */ target) {
        let facade = composerFacadeOf(sessionId);
        let snapshot = facade ? facade.snapshot : undefined;
        if (snapshot) {
          return {
            draft: typeof snapshot.draft === "string" ? snapshot.draft : "",
            phase: typeof snapshot.phase === "string" ? snapshot.phase : "plain",
          };
        }
        return {
          draft: typeof target?.textContent === "string" ? target.textContent : "",
          phase: "plain",
        };
      }

      /**
       * 输入框历史召回（↑/↓）：只替换草稿，绝不回溯、绝不发送。
       *
       * 历史来自本插件自己的宿主 RPC `sessionRewind/candidates`（真人消息、surface 感知、
       * 完整文本），按会话缓存；键处理走宿主的 fixed input 通道
       * （`shortcuts.observeFixedInput`）——裸 ↑/↓ 已被宿主固定动作 `move` 占用，
       * 注册快捷键会冲突，而观察通道连输入法组合与「是否已被消费」都替我们算好了。
       * @param {any} scope 拿到 shortcuts 的作用域
       * @param {any} cache createRecallCache() 的实例
       */
      function installComposerRecall(/** @type {any} */ scope, /** @type {any} */ cache) {
        let shortcuts = scope?.shortcuts;
        if (!shortcuts || typeof shortcuts.observeFixedInput !== "function") return;
        /**
         * 每会话的浏览状态。`written` 记录我们最后写进草稿的文本：
         * façade 的快照可能晚一拍，用它区分「快照还没跟上」和「用户真的改了」。
         * @type {Map<string, {index: number, saved: string, written: string}>}
         */
        let states = new Map();
        /** @type {Map<string, Promise<any>>} 并发合并：同一会话只发一次 RPC。 */
        let inflight = new Map();

        /** @param {any} sessionId */
        function stateOf(sessionId) {
          let found = states.get(sessionId);
          if (!found) {
            found = { index: -1, saved: "", written: "" };
            states.set(sessionId, found);
          }
          return found;
        }

        /**
         * 拉一页历史写进缓存。
         * @param {any} sessionId
         * @returns {Promise<Array<{seq: number, text: string}>>}
         */
        function loadHistory(sessionId) {
          let running = inflight.get(sessionId);
          if (running) return running;
          let promise = call("candidates", { sessionId: sessionId, limit: RECALL_LIMIT })
            .then((value) => historyFromCandidates(normalizeCandidatePage(value).candidates))
            .catch(() => [])
            .then((items) => {
              inflight.delete(sessionId);
              cache.set(sessionId, items);
              return items;
            });
          inflight.set(sessionId, promise);
          return promise;
        }

        /**
         * 走一步浏览：算新状态、必要时写草稿。
         * @param {any} sessionId
         * @param {"ArrowUp" | "ArrowDown"} code
         * @param {string} draft
         * @param {Array<{seq: number, text: string}>} items
         * @param {any} input fixed-input 输入（异步补填时传空对象，没有 consume）
         * @returns {void}
         */
        function stepOnce(sessionId, code, draft, items, input) {
          let state = stateOf(sessionId);
          if (state.index >= 0) {
            let current = items[state.index];
            /* 用户自己改过草稿（既不是我们填的那条，也不是刚写进去的那条）→ 退出浏览 */
            if (!current || (current.text !== draft && state.written !== draft)) {
              state.index = -1;
              state.saved = "";
              state.written = "";
              return;
            }
          }
          let step = recallStep(state, code, items.length, draft);
          state.index = step.index;
          state.saved = step.saved;
          let value =
            step.restore !== null
              ? step.restore
              : step.index >= 0 && items[step.index]
                ? items[step.index].text
                : null;
          if (typeof input?.consume === "function") input.consume();
          if (value === null) return;
          if (writeComposerDraft(sessionId, value) !== "ok") {
            showToastKey("toast.refillNoComposer");
            return;
          }
          state.written = value;
        }

        /** @param {any} input */
        function onFixedInput(input) {
          try {
            if (!prefs.recallEnabled) return;
            if (input?.type !== "keydown") return;
            if (!isRecallGesture(input.gesture)) return;
            let context = input.context || {};
            if (context.modal !== null && context.modal !== undefined) return;
            if (context.region !== "editable") return;
            let target = context.target;
            if (target?.isContentEditable !== true) return;
            let occurrence = target.closest ? target.closest("[data-conversation-session]") : null;
            if (!occurrence) return;
            let sessionId = occurrence.getAttribute("data-conversation-session");
            if (!sessionId || isInert(sessionId)) return;

            let code = input.gesture.code;
            let composer = readComposer(sessionId, target);
            if (composer.phase !== "plain") return;
            let draft = composer.draft;
            let browsing = stateOf(sessionId).index >= 0;

            if (!browsing) {
              if (code === "ArrowDown") return;
              /* 有草稿时只有光标贴着首行才接管 ↑，否则方向键交给编辑器 */
              if (draft.trim() !== "" && !caretEdgesOf(target).first) return;
            } else if (code === "ArrowDown" && !caretEdgesOf(target).last) {
              return;
            }

            /* 浏览中：列表必须保持稳定（否则下标会指向别的消息），只有浏览开始时才重拉。 */
            if (browsing) {
              let browsingItems = cache.peek(sessionId);
              if (browsingItems === undefined || browsingItems.length === 0) return;
              stepOnce(sessionId, code, draft, browsingItems, input);
              return;
            }

            /* 开始浏览：缓存还新鲜就直接用，否则先拉一份最新的（本地 RPC，毫秒级），
             * 这样「刚发出去的那条」一定在历史里。 */
            let items = cache.peek(sessionId);
            if (items !== undefined && cache.fresh(sessionId)) {
              stepOnce(sessionId, code, draft, items, input);
              return;
            }

            /* 冷启动或过期：先把方向键吃掉（避免光标乱跳），拿到历史再填草稿 */
            if (typeof input.consume === "function") input.consume();
            loadHistory(sessionId)
              .then((loaded) => {
                if (loaded.length === 0) return;
                let again = readComposer(sessionId, target);
                if (again.phase !== "plain" || again.draft !== draft) return;
                if (stateOf(sessionId).index >= 0) return;
                stepOnce(sessionId, "ArrowUp", draft, loaded, null);
              })
              .catch(() => {});
          } catch (_error) {
            /* 召回是锦上添花：任何异常都不影响输入框本身 */
          }
        }

        scope.effect(
          () => shortcuts.observeFixedInput(onFixedInput),
          "session-rewind: composer recall",
        );
      }

      function fillComposer(/** @type {any} */ sessionId, /** @type {any} */ text) {
        let facade = composerFacadeOf(sessionId);
        if (facade) {
          let draft = "";
          try {
            draft =
              facade.snapshot && typeof facade.snapshot.draft === "string"
                ? facade.snapshot.draft
                : "";
          } catch (_error) {
            draft = "";
          }
          if (draft.trim() !== "") return "draft";
          try {
            if (typeof facade.setDraft === "function") {
              facade.setDraft(text);
              try {
                if (typeof facade.focus === "function") facade.focus();
              } catch (_error) {
                /* focus 是呈现，draft 才重要 */
              }
              return "ok";
            }
          } catch (_error) {
            /* facade 抛错时退化为 DOM 通道 */
          }
        }
        let el = null;
        try {
          el = document.querySelector("[data-composer-input]");
        } catch (_error) {
          el = null;
        }
        if (!el || !(el instanceof HTMLElement)) return "none";
        let current = el.textContent || "";
        if (current.trim() !== "") return "draft";
        try {
          el.focus();
        } catch (_error) {
          /* ignore */
        }
        try {
          let selection =
            typeof document.getSelection === "function" ? document.getSelection() : null;
          if (selection) {
            let range = document.createRange();
            range.selectNodeContents(el);
            selection.removeAllRanges();
            selection.addRange(range);
          }
        } catch (_error) {
          /* ignore */
        }
        let ok = false;
        try {
          ok = document.execCommand("insertText", false, text);
        } catch (_error) {
          ok = false;
        }
        if (!ok) {
          try {
            el.textContent = text;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            ok = true;
          } catch (_error) {
            ok = false;
          }
        }
        return ok ? "ok" : "none";
      }

      // ---- store 上的行为 ----

      /** 把 RPC 失败转成 store 里的错误字段。 */
      function errorStateOf(/** @type {any} */ error) {
        return {
          errorKey: errorTextKey(error?.code),
          errorParams: { message: String(error?.message || error) },
        };
      }

      /** 候选列表：重置并拉第一页（游标为空）。 */
      function openList(/** @type {any} */ sessionId) {
        patch({
          mode: "list",
          origin: "list",
          sessionId: sessionId,
          candidates: [],
          selected: 0,
          listLoading: true,
          listLoadingOlder: false,
          listCursor: null,
          listSearch: "",
          listErrorKey: null,
          listErrorParams: null,
          target: null,
          preview: null,
          previewLoading: false,
          previewErrorKey: null,
          previewErrorParams: null,
          resend: false,
          busy: false,
          executing: false,
          ...EMPTY_ASYNC_STATUS,
          errorPaths: [],
        });
        fetchCandidates(sessionId, { reset: true, q: "" });
      }

      /** 拉一页候选（reset=true 覆盖，false 追加更早一页）。 */
      function fetchCandidates(/** @type {any} */ sessionId, /** @type {any} */ options) {
        let reset = options && options.reset === true;
        let cursor = reset ? null : store.getSnapshot().listCursor;
        let query = typeof options?.q === "string" ? options.q : store.getSnapshot().listSearch;
        let params = pageParamsOf(prefs, cursor, query);
        patch(reset ? { listLoading: true } : { listLoadingOlder: true });
        call("candidates", Object.assign({ sessionId: sessionId }, params))
          .then((/** @type {any} */ value) => {
            let page = normalizeCandidatePage(value);
            patch((/** @type {any} */ state) => {
              if (state.mode !== "list" || state.sessionId !== sessionId) return {};
              let candidates = reset
                ? page.candidates
                : mergeCandidatePages(state.candidates, page.candidates);
              return {
                candidates: candidates,
                selected: reset ? 0 : Math.max(0, Math.min(candidates.length - 1, state.selected)),
                listCursor: page.nextCursor,
                listLoading: false,
                listLoadingOlder: false,
                listErrorKey: null,
                listErrorParams: null,
              };
            });
          })
          .catch((/** @type {any} */ error) => {
            let failure = errorStateOf(error);
            patch((/** @type {any} */ state) =>
              state.mode === "list" && state.sessionId === sessionId
                ? Object.assign({}, failure, { listLoading: false, listLoadingOlder: false })
                : {},
            );
          });
      }

      /** 搜索框：防抖后按 q 重新拉第一页。 */
      function setListSearch(/** @type {any} */ value) {
        let sessionId = store.getSnapshot().sessionId;
        let query = typeof value === "string" ? value : "";
        patch({ listSearch: query });
        if (listSearchTimer !== null) clearTimeout(listSearchTimer);
        listSearchTimer = setTimeout(() => {
          listSearchTimer = null;
          if (!sessionId) return;
          fetchCandidates(sessionId, { reset: true, q: query });
        }, 300);
      }

      /** 候选列表「加载更早」。 */
      function loadOlderCandidates() {
        let state = store.getSnapshot();
        if (state.mode !== "list" || !state.sessionId) return;
        if (state.listCursor === null || state.listCursor === undefined) return;
        if (state.listLoading || state.listLoadingOlder) return;
        fetchCandidates(state.sessionId, { reset: false });
      }

      /**
       * 打开确认框：先用 preview RPC 取影响面（失败也允许按仅对话执行）。
       * 偏好里关掉「列表先确认」且默认仅对话时，从列表选择直接执行。
       * @param {any} candidate 目标消息
       * @param {any} sessionId 会话 id
       * @param {any} [origin] "list" | "row" | "command"
       */
      function openConfirm(/** @type {any} */ candidate, /** @type {any} */ sessionId, origin) {
        if (!candidate || typeof candidate.seq !== "number") return;
        let from = typeof origin === "string" ? origin : "row";
        if (from === "list" && prefs.confirmOnList === false && prefs.defaultMode !== "both") {
          executeRewind(sessionId, candidate, "chat", from);
          return;
        }
        let snapshot = sessionSnapshotOf(sessionId);
        let busy = snapshot ? snapshot.running !== false : false;
        patch({
          mode: "confirm",
          origin: from,
          sessionId: sessionId,
          target: candidate,
          preview: null,
          previewLoading: true,
          previewErrorKey: null,
          previewErrorParams: null,
          rewindMode: effectiveMode(prefs.defaultMode, null),
          showAllPaths: false,
          resend: false,
          busy: busy,
          executing: false,
          ...EMPTY_ASYNC_STATUS,
          errorPaths: [],
        });
        call("preview", { sessionId: sessionId, targetSeq: candidate.seq })
          .then((/** @type {any} */ value) => {
            let preview = normalizePreview(value);
            patch((/** @type {any} */ state) => {
              if (state.mode !== "confirm" || state.sessionId !== sessionId) return {};
              if (!state.target || state.target.seq !== candidate.seq) return {};
              return {
                preview: preview,
                previewLoading: false,
                previewErrorKey: null,
                previewErrorParams: null,
                rewindMode: effectiveMode(prefs.defaultMode, preview),
              };
            });
          })
          .catch((/** @type {any} */ error) => {
            let failure = errorStateOf(error);
            patch((/** @type {any} */ state) =>
              state.mode === "confirm" &&
              state.sessionId === sessionId &&
              state.target &&
              state.target.seq === candidate.seq
                ? Object.assign({}, failure, {
                    previewLoading: false,
                    previewErrorKey: failure.errorKey,
                    previewErrorParams: failure.errorParams,
                    preview: null,
                    rewindMode: "chat",
                  })
                : {},
            );
          });
      }

      /** 确认框里切换回退范围。 */
      /** 「回退后立即重发」勾选。 @param {boolean} value */
      function setResend(/** @type {any} */ value) {
        patch({ resend: value === true });
      }

      function setRewindMode(/** @type {any} */ mode) {
        patch({ rewindMode: mode === "both" ? "both" : "chat" });
      }

      /** 确认框里展开/收起完整路径列表。 */
      function togglePathList() {
        patch((/** @type {any} */ state) => ({ showAllPaths: !state.showAllPaths }));
      }

      /** 取消对话框：列表里打开的退回列表，其它直接关闭。 */
      function cancelDialog() {
        let state = store.getSnapshot();
        if (state && state.mode === "confirm" && state.origin === "list") {
          back();
          return;
        }
        close();
      }

      function back() {
        patch({
          mode: "list",
          preview: null,
          previewLoading: false,
          previewErrorKey: null,
          previewErrorParams: null,
          resend: false,
          busy: false,
          executing: false,
          ...EMPTY_ASYNC_STATUS,
          errorPaths: [],
        });
      }

      function close() {
        patch({
          mode: null,
          origin: null,
          target: null,
          preview: null,
          previewLoading: false,
          previewErrorKey: null,
          previewErrorParams: null,
          resend: false,
          busy: false,
          executing: false,
          ...EMPTY_ASYNC_STATUS,
          errorPaths: [],
        });
      }

      function move(/** @type {any} */ delta) {
        patch((/** @type {any} */ state) => {
          if (state.mode !== "list" || !state.candidates.length) return {};
          let total = state.candidates.length;
          let next = Math.max(0, Math.min(total - 1, state.selected + delta));
          return { selected: next };
        });
      }

      function pick() {
        let state = store.getSnapshot();
        let candidate = state.candidates[state.selected];
        if (candidate) openConfirm(candidate, state.sessionId, "list");
      }

      // ---- 执行回溯 ----

      /** 搜索/保存提示用的一次性定时器。 @type {any} */
      let listSearchTimer = null;
      /** @type {any} */
      let ghostSearchTimer = null;
      /** @type {any} */
      let prefsSavedTimer = null;

      /**
       * 执行一次回溯；成功/失败都回到 store（失败在有对话框时留在对话框里展示）。
       * @param {any} sessionId 会话 id
       * @param {any} target { seq, time, preview?, text? }
       * @param {any} mode "chat" | "both"
       * @param {any} origin 打开来源
       */
      function executeRewind(
        /** @type {any} */ sessionId,
        /** @type {any} */ target,
        /** @type {any} */ mode,
        /** @type {any} */ origin,
      ) {
        if (!sessionId || !target || typeof target.seq !== "number") return;
        let state = store.getSnapshot();
        if (state?.executing) return;
        let wasConfirm = state?.mode === "confirm";
        // 仅对话模式下才有「回退后立即重发」。
        let resend = wasConfirm && state?.resend === true && mode !== "both";
        /** @type {any} */
        let busyState = {
          origin: origin,
          sessionId: sessionId,
          target: target,
          executing: true,
          loading: true,
          errorKey: null,
          errorParams: null,
          errorPaths: [],
        };
        if (wasConfirm) busyState.mode = "confirm";
        patch(busyState);
        call("rewind", {
          sessionId: sessionId,
          targetSeq: target.seq,
          mode: mode === "both" ? "both" : "chat",
        })
          .then((/** @type {any} */ value) => {
            handleRewindSuccess(sessionId, target, value, resend);
          })
          .catch((/** @type {any} */ error) => {
            handleRewindFailure(sessionId, target, origin, wasConfirm, error);
          });
      }

      /** 成功：更新 cut、重建 chat、回填文本+图片、刷新抽屉、toast。 */
      function handleRewindSuccess(
        /** @type {any} */ sessionId,
        /** @type {any} */ target,
        /** @type {any} */ value,
        /** @type {boolean} */ resend,
      ) {
        let summary = rewindSummaryOf(value);
        cutStore.add(sessionId, {
          targetSeq: summary.targetSeq === null ? target.seq : summary.targetSeq,
          markerSeq: summary.markerSeq === null ? target.seq : summary.markerSeq,
        });
        rebuildSessionById(sessionId);
        /* 召回历史也要跟着收缩：被这次回溯撤下的消息不能再被 ↑ 翻出来 */
        recallCache.forget(sessionId);
        let outcome = fillComposer(sessionId, summary.text || target.text || "");
        // 同源其它视图也要立刻隐藏这些行（它们不会被这次 append 唤醒）。
        broadcastCut(sessionId, summary);
        let text = t("toast.rewound", {
          n: summary.removedCount,
          messages: summary.removedMessageCount,
          tokens: formatCount(summary.tokens),
        });
        if (summary.files) {
          text += t("toast.rewoundFiles", {
            restored: summary.files.restored.length,
            trashed: summary.files.trashed.length,
          });
          if (summary.files.failed.length > 0) {
            text += t("toast.rewoundFailed", { n: summary.files.failed.length });
          }
          if (summary.files.skipped.length > 0) {
            text += t("toast.rewoundSkipped", { n: summary.files.skipped.length });
          }
        }
        if (summary.cancelledTurn) text += t("toast.stoppedTurn");
        let resent = false;
        if (resend === true && outcome === "ok") {
          resent = submitComposer(sessionId);
          if (resent) text += t("toast.resent");
        }
        if (outcome === "draft") text += t("toast.draftKept");
        else if (outcome === "none") text += t("toast.noComposerSuffix");
        patch({
          mode: null,
          origin: null,
          target: null,
          preview: null,
          previewLoading: false,
          previewErrorKey: null,
          previewErrorParams: null,
          resend: false,
          busy: false,
          executing: false,
          ...EMPTY_ASYNC_STATUS,
          errorPaths: [],
        });
        // AUD-REW-20：失败/跳过时「查看」直接打开回溯记录（带完整清单），否则看已撤回。
        let viewTab =
          summary.files && (summary.files.failed.length > 0 || summary.files.skipped.length > 0)
            ? "audit"
            : "ghost";
        showToast({
          text: text,
          action: {
            labelKey: "toast.view",
            onClick: () => openDrawer(sessionId, viewTab),
          },
        });
        if (summary.images.length > 0) restoreImages(sessionId, summary.images);
        refreshOpenDrawer(sessionId);
      }

      /** 失败：文件冲突/失败把路径列出来，其余按错误码显示文案。 */
      function handleRewindFailure(
        /** @type {any} */ sessionId,
        /** @type {any} */ target,
        /** @type {any} */ origin,
        /** @type {any} */ wasConfirm,
        /** @type {any} */ error,
      ) {
        let state = store.getSnapshot();
        let failure = errorStateOf(error);
        if (wasConfirm !== true) {
          // 从列表直接执行（偏好关掉了确认）时失败：只弹 toast，保留候选列表。
          patch({
            executing: false,
            loading: false,
            busy: false,
            errorKey: null,
            errorParams: null,
            errorPaths: [],
          });
          showToastKey(failure.errorKey, failure.errorParams);
          return;
        }
        let details = error?.details;
        let paths = conflictPathsOf(details).concat(failedPathsOf(details));
        patch({
          mode: "confirm",
          origin: origin === "list" || (state && state.origin === "list") ? "list" : "row",
          sessionId: sessionId,
          target: target,
          executing: false,
          loading: false,
          previewLoading: false,
          busy: false,
          errorKey: failure.errorKey,
          errorParams: failure.errorParams,
          errorPaths: paths,
        });
      }

      /** 确认框「开始回退」；busy / 执行中 / 预览加载中都不允许。 */
      function doRewind() {
        let state = store.getSnapshot();
        if (state?.mode !== "confirm" || !state.target) return;
        // 运行中的回合不再由客户端拒绝：宿主会先取消并等到 idle 再回溯（v2.1）。
        if (state.executing === true || state.previewLoading === true) return;
        executeRewind(state.sessionId, state.target, state.rewindMode, state.origin || "row");
      }

      // ---- 抽屉：已撤回 / 回溯记录 / 救援点 / 设置 ----

      /** 打开抽屉（默认已撤回 tab）；已有其它会话的抽屉状态则重置。 */
      function openDrawer(/** @type {any} */ sessionId, /** @type {any} */ tab) {
        if (!sessionId) return;
        let nextTab = normalizeTab(tab);
        patch((/** @type {any} */ state) => {
          let current = state.drawer;
          let reuse =
            current && current.open === true && current.sessionId === sessionId ? current : null;
          let base = reuse || createDrawerState();
          return {
            mode: null,
            origin: null,
            drawer: Object.assign({}, base, {
              open: true,
              sessionId: sessionId,
              tab: nextTab,
            }),
          };
        });
        // 面板打开时宿主会话一定已就绪：顺手再种一次 cuts，修复冷启动时的可见性。
        seedCuts(sessionId);
        loadDrawerTab(sessionId, nextTab, false);
      }

      /** 面板里「选择消息回退」：关闭抽屉并打开候选列表（USIM-U2-10：抽屉会盖住行内 ↶）。 */
      function pickMessageFromDrawer() {
        let sessionId = store.getSnapshot().drawer?.sessionId;
        closeDrawer();
        if (typeof sessionId === "string" && sessionId !== "") openList(sessionId);
      }

      function closeDrawer() {
        patchDrawer(null, { open: false, sessionId: null });
        patchDrawer("rescues", {
          pendingId: null,
          executingId: null,
          trashPendingId: null,
          trashExecutingId: null,
          trashClearId: null,
          trashClearImpact: null,
          trashClearExecuting: false,
        });
      }

      function setDrawerTab(/** @type {any} */ tab) {
        let state = store.getSnapshot();
        let drawer = state.drawer;
        if (!drawer?.sessionId) return;
        let nextTab = normalizeTab(tab);
        patchDrawer(null, { tab: nextTab });
        loadDrawerTab(drawer.sessionId, nextTab, false);
      }

      function refreshDrawer() {
        let drawer = store.getSnapshot().drawer;
        if (!drawer?.open || !drawer.sessionId) return;
        loadDrawerTab(drawer.sessionId, drawer.tab, true);
      }

      /** 回溯成功后，抽屉正开着就刷新当前 tab。 */
      function refreshOpenDrawer(/** @type {any} */ sessionId) {
        let drawer = store.getSnapshot().drawer;
        if (drawer?.open !== true || drawer.sessionId !== sessionId) return;
        loadDrawerTab(sessionId, drawer.tab, true);
      }

      /** 按 tab 加载数据（force=false 时已有数据就只静默刷新）。 */
      function loadDrawerTab(
        /** @type {any} */ sessionId,
        /** @type {any} */ tab,
        /** @type {any} */ force,
      ) {
        if (tab === "ghost") loadGhost(sessionId, { reset: true, force: force });
        else if (tab === "audit") loadAudit(sessionId);
        else if (tab === "rescues") loadRescues(sessionId);
        else loadHealth(sessionId);
      }

      /** 已撤回内容（宿主 ghost RPC；q 交给宿主做包含匹配）。 */
      function loadGhost(/** @type {any} */ sessionId, /** @type {any} */ options) {
        let reset = options?.reset !== false;
        let drawer = store.getSnapshot().drawer;
        let previous = drawer?.ghost ? drawer.ghost : { q: "", nextCursor: null };
        let query = options && typeof options.q === "string" ? options.q : previous.q;
        let cursor = reset ? null : previous.nextCursor;
        if (!reset && (cursor === null || cursor === undefined)) return;
        patchDrawer(
          "ghost",
          reset ? { loading: true, loadingOlder: false } : { loadingOlder: true },
        );
        /** @type {any} */
        let request = { sessionId: sessionId, limit: 200 };
        if (typeof cursor === "number") request.cursor = cursor;
        if (query) request.q = query;
        call("ghost", request)
          .then((/** @type {any} */ value) => {
            let page = normalizeGhost(value);
            patchDrawer("ghost", (/** @type {any} */ state) => ({
              loading: false,
              loadingOlder: false,
              errorKey: null,
              errorParams: null,
              cuts: reset ? page.cuts : mergeGhostCuts(state.cuts, page.cuts),
              nextCursor: page.nextCursor,
              q: query,
            }));
          })
          .catch((/** @type {any} */ error) => {
            let failure = errorStateOf(error);
            patchDrawer(
              "ghost",
              Object.assign({}, failure, { loading: false, loadingOlder: false }),
            );
          });
      }

      /** 已撤回搜索框：防抖后按 q 重新拉第一页。 */
      function searchGhost(/** @type {any} */ value) {
        let sessionId = store.getSnapshot().drawer?.sessionId;
        let query = typeof value === "string" ? value : "";
        patchDrawer("ghost", { q: query });
        if (ghostSearchTimer !== null) clearTimeout(ghostSearchTimer);
        ghostSearchTimer = setTimeout(() => {
          ghostSearchTimer = null;
          if (sessionId) loadGhost(sessionId, { reset: true, q: query });
        }, 300);
      }

      function loadOlderGhost() {
        let drawer = store.getSnapshot().drawer;
        if (!drawer?.sessionId || !drawer.ghost) return;
        if (drawer.ghost.loading || drawer.ghost.loadingOlder) return;
        if (drawer.ghost.nextCursor === null || drawer.ghost.nextCursor === undefined) return;
        loadGhost(drawer.sessionId, { reset: false, q: drawer.ghost.q });
      }

      /** 回溯记录（audit RPC，倒序）。 */
      function loadAudit(/** @type {any} */ sessionId) {
        patchDrawer("audit", { loading: true });
        call("audit", { sessionId: sessionId, limit: 50 })
          .then((/** @type {any} */ value) => {
            patchDrawer("audit", {
              ...EMPTY_ASYNC_STATUS,
              entries: normalizeAuditEntries(value),
            });
          })
          .catch((/** @type {any} */ error) => {
            patchDrawer("audit", Object.assign({}, errorStateOf(error), { loading: false }));
          });
      }

      /** 展开/收起一条审计记录的路径清单。 */
      function toggleAuditPaths(/** @type {any} */ id) {
        patchDrawer("audit", (/** @type {any} */ state) => {
          /** @type {any} */
          let expanded = Object.assign({}, state.expanded);
          if (expanded[id] === true) delete expanded[id];
          else expanded[id] = true;
          return { expanded: expanded };
        });
      }

      /** 恢复点 tab 数据：救援点 + 回收站（AUD-REW-08）。 */
      function loadRescues(/** @type {any} */ sessionId) {
        patchDrawer("rescues", { loading: true });
        patchDrawer("rescues", (/** @type {any} */ state) => ({
          trash: Object.assign({}, state.trash, { loading: true }),
        }));
        call("rescues", { sessionId: sessionId })
          .then((/** @type {any} */ value) => {
            patchDrawer("rescues", {
              ...EMPTY_ASYNC_STATUS,
              list: normalizeRescues(value),
            });
          })
          .catch((/** @type {any} */ error) => {
            patchDrawer("rescues", Object.assign({}, errorStateOf(error), { loading: false }));
          });
        call("trash", { sessionId: sessionId })
          .then((/** @type {any} */ value) => {
            patchDrawer("rescues", () => ({
              trash: {
                ...EMPTY_ASYNC_STATUS,
                list: normalizeTrashOps(value),
              },
            }));
          })
          .catch((/** @type {any} */ error) => {
            let failure = errorStateOf(error);
            patchDrawer("rescues", (/** @type {any} */ state) => ({
              trash: Object.assign({}, state.trash, failure, { loading: false }),
            }));
          });
      }

      function setPendingRescue(/** @type {any} */ id) {
        patchDrawer("rescues", { pendingId: typeof id === "string" ? id : null });
      }

      function cancelRescue() {
        patchDrawer("rescues", { pendingId: null });
      }

      /** 二次确认后恢复救援点（安全由宿主负责：先另存新救援点再写回）。 */
      function confirmRescue() {
        let drawer = store.getSnapshot().drawer;
        let sessionId = drawer?.sessionId;
        let rescueId = drawer?.rescues?.pendingId ?? null;
        if (!sessionId || !rescueId) return;
        patchDrawer("rescues", { executingId: rescueId });
        call("restoreRescue", { sessionId: sessionId, rescueId: rescueId })
          .then((/** @type {any} */ value) => {
            let result = normalizeRescueResult(value);
            patchDrawer("rescues", { pendingId: null, executingId: null });
            if (result.failed.length > 0) {
              // 契约兜底：宿主若改成「部分失败也返回结果」，这里同样按真实数量提示。
              // 生产里 service 部分失败是抛 files-failed（见下面的 catch），走 catch 分支。
              showToastKey("toast.rescuePartial", {
                restored: result.restored.length,
                failed: result.failed.length,
              });
            } else {
              showToastKey("toast.rescueDone", { restored: result.restored.length });
            }
            loadRescues(sessionId);
            loadAudit(sessionId);
          })
          .catch((/** @type {any} */ error) => {
            let partial = trashPartialOf(error);
            if (partial !== null) {
              // 部分成功（复审 N3）：service 在部分文件恢复失败时抛 files-failed，完整结果放在
              // `error.details.files`（B1 修好后 details 已平铺可达）。与 confirmTrashRestore 同款：
              // 收起确认行、按真实数量提示、刷新救援点与审计列表，不要用通用错误盖掉「已恢复了几个」。
              patchDrawer("rescues", { pendingId: null, executingId: null });
              showToastKey("toast.rescuePartial", partial);
              loadRescues(sessionId);
              loadAudit(sessionId);
              return;
            }
            patchDrawer("rescues", { executingId: null });
            let failure = errorStateOf(error);
            showToastKey(failure.errorKey, failure.errorParams);
          });
      }

      /** 回收站：进入「恢复这一批」的二次确认。 */
      function setPendingTrashRestore(/** @type {any} */ id) {
        patchDrawer("rescues", {
          trashPendingId: typeof id === "string" ? id : null,
          trashClearId: null,
          trashClearImpact: null,
        });
      }

      function cancelTrashRestore() {
        patchDrawer("rescues", { trashPendingId: null });
      }

      /** 从回收站恢复（宿主先建 rescue-of-rescue，再写回）。 */
      function confirmTrashRestore() {
        let drawer = store.getSnapshot().drawer;
        let sessionId = drawer?.sessionId;
        let auditId = drawer?.rescues?.trashPendingId ?? null;
        if (!sessionId || !auditId) return;
        patchDrawer("rescues", { trashExecutingId: auditId });
        call("restoreTrash", { sessionId: sessionId, auditId: auditId })
          .then((/** @type {any} */ value) => {
            let result = normalizeTrashResult(value);
            patchDrawer("rescues", { trashPendingId: null, trashExecutingId: null });
            if (result.failed.length > 0) {
              showToastKey("toast.trashPartial", {
                restored: result.restored.length,
                failed: result.failed.length,
              });
            } else {
              showToastKey("toast.trashRestored", { restored: result.restored.length });
            }
            loadRescues(sessionId);
            loadAudit(sessionId);
          })
          .catch((/** @type {any} */ error) => {
            let partial = trashPartialOf(error);
            if (partial !== null) {
              // 部分成功：服务端已经把 restored/failed 放进 details；按真实数量提示并刷新，
              // 不要用通用错误盖掉「已恢复了几个」。
              patchDrawer("rescues", { trashPendingId: null, trashExecutingId: null });
              showToastKey("toast.trashPartial", partial);
              loadRescues(sessionId);
              loadAudit(sessionId);
              return;
            }
            patchDrawer("rescues", { trashExecutingId: null });
            let failure = errorStateOf(error);
            showToastKey(failure.errorKey, failure.errorParams);
          });
      }

      /** 清空回收站第一步：dry-run 拿影响面（ADR 0002：数量/字节/能否恢复）。 */
      function previewTrashClear(/** @type {any} */ id) {
        let sessionId = store.getSnapshot().drawer?.sessionId;
        if (!sessionId || typeof id !== "string") return;
        patchDrawer("rescues", {
          trashClearId: id,
          trashClearImpact: null,
          trashPendingId: null,
          trashClearExecuting: false,
        });
        call("clearTrash", { sessionId: sessionId, auditId: id, dryRun: true })
          .then((/** @type {any} */ value) => {
            let impact = normalizeTrashImpact(value);
            patchDrawer("rescues", (/** @type {any} */ state) =>
              state.trashClearId === id ? { trashClearImpact: impact } : {},
            );
          })
          .catch((/** @type {any} */ error) => {
            patchDrawer("rescues", {
              trashClearId: null,
              trashClearImpact: null,
              trashClearExecuting: false,
            });
            let failure = errorStateOf(error);
            showToastKey(failure.errorKey, failure.errorParams);
          });
      }

      function cancelTrashClear() {
        patchDrawer("rescues", {
          trashClearId: null,
          trashClearImpact: null,
          trashClearExecuting: false,
        });
      }

      /** 清空回收站第二步：确认后永久删除（审计由宿主写 `trash-clear`）。 */
      function confirmTrashClear() {
        let drawer = store.getSnapshot().drawer;
        let sessionId = drawer?.sessionId;
        let auditId = drawer?.rescues?.trashClearId ?? null;
        let impact = drawer?.rescues?.trashClearImpact ?? null;
        if (!sessionId || !auditId || !impact) return;
        patchDrawer("rescues", { trashClearExecuting: true });
        call("clearTrash", { sessionId: sessionId, auditId: auditId, dryRun: false })
          .then((/** @type {any} */ value) => {
            let cleared = normalizeTrashImpact(value);
            patchDrawer("rescues", {
              trashClearId: null,
              trashClearImpact: null,
              trashClearExecuting: false,
            });
            showToastKey("trash.clearDone", {
              n: cleared.files,
              bytes: formatBytes(cleared.bytes),
            });
            loadRescues(sessionId);
            loadAudit(sessionId);
          })
          .catch((/** @type {any} */ error) => {
            patchDrawer("rescues", { trashClearExecuting: false });
            let failure = errorStateOf(error);
            showToastKey(failure.errorKey, failure.errorParams);
            loadRescues(sessionId);
          });
      }

      /** 诊断（health RPC）。 */
      /** 设置分节里的诊断：不带 sessionId 走全局体检，结果写进 settingsHealthStore。 */
      function loadSettingsHealth() {
        settingsHealthStore.set({ loading: true, errorKey: null, errorParams: null, data: null });
        call("health", {})
          .then((/** @type {any} */ value) => {
            settingsHealthStore.set({
              ...EMPTY_ASYNC_STATUS,
              data: normalizeHealth(value),
            });
          })
          .catch((/** @type {any} */ error) => {
            let failure = errorStateOf(error);
            settingsHealthStore.set({
              loading: false,
              errorKey: failure.errorKey,
              errorParams: failure.errorParams,
              data: null,
            });
          });
      }

      function loadHealth(/** @type {any} */ sessionId) {
        let target = sessionId || store.getSnapshot().drawer?.sessionId;
        patchDrawer("settings", {
          health: { loading: true, errorKey: null, errorParams: null, data: null },
        });
        call("health", target ? { sessionId: target } : {})
          .then((/** @type {any} */ value) => {
            patchDrawer("settings", {
              health: {
                ...EMPTY_ASYNC_STATUS,
                data: normalizeHealth(value),
              },
            });
          })
          .catch((/** @type {any} */ error) => {
            let failure = errorStateOf(error);
            patchDrawer("settings", {
              health: {
                loading: false,
                errorKey: failure.errorKey,
                errorParams: failure.errorParams,
                data: null,
              },
            });
          });
      }

      /**
       * 设置分节保存状态：成功 → 短暂 saved 再回落 clean；失败 → error + 可重试。
       * @param {boolean} persisted
       */
      function markPrefsSaveResult(persisted) {
        if (settingsSaveTimer !== null) {
          clearTimeout(settingsSaveTimer);
          settingsSaveTimer = null;
        }
        if (persisted) {
          settingsSaveStore.set({ state: "saved", errorKey: null, retryable: false });
          settingsSaveTimer = setTimeout(() => {
            settingsSaveTimer = null;
            settingsSaveStore.set({ state: "clean", errorKey: null, retryable: false });
          }, SETTINGS_SAVE_TIMING.resetMs);
          return;
        }
        settingsSaveStore.set({
          state: "error",
          errorKey: "settings.saveFailedStorage",
          retryable: true,
        });
      }

      /** 设置项：写入 localStorage 并立刻生效。 */
      function updatePrefs(/** @type {any} */ partial) {
        lastPrefsPatch = partial;
        prefs = sanitizePrefs(Object.assign({}, prefs, partial));
        let persisted = writePrefs(prefs);
        prefsStore.set(prefs);
        patchDrawer("settings", { prefs: prefs, saved: true });
        if (prefsSavedTimer !== null) clearTimeout(prefsSavedTimer);
        prefsSavedTimer = setTimeout(() => {
          prefsSavedTimer = null;
          patchDrawer("settings", { saved: false });
        }, 2000);
        markPrefsSaveResult(persisted);
      }

      /** 重试最后一次没落盘的偏好改动（存储恢复后可用）。 */
      function retryPrefs() {
        if (lastPrefsPatch === null) return;
        updatePrefs(lastPrefsPatch);
      }

      /** 复制文本到剪贴板（best-effort）。 */
      function copyText(/** @type {any} */ text) {
        let value = typeof text === "string" ? text : "";
        let clipboard;
        try {
          clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
        } catch (_error) {
          clipboard = undefined;
        }
        if (clipboard && typeof clipboard.writeText === "function") {
          Promise.resolve(clipboard.writeText(value))
            .then(() => showToastKey("toast.copied"))
            .catch(() => showToastKey("toast.copyFailed"));
          return;
        }
        showToastKey("toast.copyFailed");
      }

      /** 复制一条审计记录的 JSON。 */
      function copyJson(/** @type {any} */ entry) {
        let text;
        try {
          text = JSON.stringify(entry, null, 2);
        } catch (_error) {
          showToastKey("toast.copyFailed");
          return;
        }
        copyText(text);
      }

      /** 把一条已撤回的用户消息放回输入框（不恢复上下文）。 */
      function refillGhostItem(/** @type {any} */ item) {
        let sessionId = store.getSnapshot().drawer?.sessionId;
        if (!sessionId || !item || item.kind !== "user") return;
        let outcome = fillComposer(sessionId, item.text || "");
        if (outcome === "draft") showToastKey("toast.refillDraft");
        else if (outcome === "none") showToastKey("toast.refillNoComposer");
        else showToastKey("toast.refilled");
      }

      /**
       * 图片回填：把 rewind 响应 target.images 里的持久附件放回 composer。
       * best-effort：任何一步失败只跳过图片，绝不影响已经完成的回溯。
       * @param {any} sessionId 会话 id
       * @param {any} images normalizeImages 的产物
       */
      function restoreImages(/** @type {any} */ sessionId, /** @type {any} */ images) {
        let refs = Array.isArray(images) ? images : [];
        if (refs.length === 0) return Promise.resolve(undefined);
        let conversation = safeGet(ctx, "conversation");
        let binding = bindingOf(sessionId);
        let session = binding?.session;
        let scope;
        try {
          scope =
            ctx.sessions && typeof ctx.sessions.scope === "function"
              ? ctx.sessions.scope(sessionId)
              : undefined;
        } catch (_error) {
          scope = undefined;
        }
        if (
          !session ||
          typeof session.readAttachment !== "function" ||
          !conversation ||
          !conversation.input ||
          typeof conversation.input.for !== "function" ||
          typeof conversation.createDrafts !== "function" ||
          scope === undefined
        ) {
          return Promise.resolve(undefined);
        }
        /** @type {File[]} */
        let files = [];
        let chain = Promise.resolve();
        for (let index = 0; index < refs.length; index += 1) {
          let ref = refs[index];
          chain = chain.then(() => {
            if (!mediaExtensionOf(ref.mediaType)) return undefined;
            if (!(ref.bytes > 0) || !(ref.width > 0) || !(ref.height > 0)) {
              return undefined;
            }
            /** @type {any} */
            let request = {
              attachmentId: ref.attachmentId,
              mediaType: ref.mediaType,
              bytes: ref.bytes,
              width: ref.width,
              height: ref.height,
            };
            if (ref.name) request.name = ref.name;
            return Promise.resolve(session.readAttachment(request))
              .then((/** @type {any} */ result) => {
                if (result?.ok !== true || !result?.value?.data) {
                  return undefined;
                }
                try {
                  files.push(
                    new File([result.value.data], imageFileName(ref, index), {
                      type: ref.mediaType,
                    }),
                  );
                } catch (_error) {
                  /* 单张图片失败不影响其它 */
                }
                return undefined;
              })
              .catch(() => undefined);
          });
        }
        return chain
          .then(() => {
            if (files.length === 0) return undefined;
            try {
              let snapshot = sessionSnapshotOf(sessionId);
              let uploadImages =
                !snapshot || snapshot.subagent === null || snapshot.subagent === undefined;
              let drafts = conversation.createDrafts(sessionId, files, uploadImages);
              let facade = conversation.input.for(scope);
              let admitted =
                typeof facade.addAttachments === "function"
                  ? facade.addAttachments(drafts.map((/** @type {any} */ draft) => draft.id))
                  : false;
              if (
                admitted === false &&
                typeof conversation.releaseDraftAttachments === "function"
              ) {
                conversation.releaseDraftAttachments(drafts);
              }
            } catch (_error) {
              /* 图片回填失败只影响图片 */
            }
            return undefined;
          })
          .catch(() => undefined);
      }

      /** 拉一次宿主 cuts 作为可见性兜底（静默失败）。 */
      /**
       * 把「这个会话刚回溯过」广播给同源其它视图（多标签/多窗口一致性）。
       * localStorage 的 storage 事件只在**其它** document 触发，不会回环到自己。
       * @param {any} sessionId
       * @param {any} summary
       */
      function broadcastCut(sessionId, summary) {
        try {
          if (!window.localStorage) return;
          window.localStorage.setItem(
            CUT_BROADCAST_KEY,
            JSON.stringify({
              sessionId: sessionId,
              targetSeq:
                summary && typeof summary.targetSeq === "number" ? summary.targetSeq : null,
              markerSeq:
                summary && typeof summary.markerSeq === "number" ? summary.markerSeq : null,
              at: Date.now(),
            }),
          );
        } catch (_error) {
          /* 存储不可用时退化为「只有本视图知道」 */
        }
      }

      /**
       * 监听其它视图的广播：收到就按宿主 cuts 重新隐藏（宿主是权威来源，不信任广播内容）。
       * @returns {() => void} disposer
       */
      function installCutBroadcast() {
        /** @param {any} event */
        function onStorage(event) {
          if (!event || event.key !== CUT_BROADCAST_KEY) return;
          let payload = parseCutBroadcast(event.newValue);
          if (!payload) return;
          seedCuts(payload.sessionId);
        }
        try {
          window.addEventListener("storage", onStorage);
        } catch (_error) {
          return function noop() {};
        }
        return function dispose() {
          try {
            window.removeEventListener("storage", onStorage);
          } catch (_error) {
            /* ignore */
          }
        };
      }

      /** 每会话正在进行的重试次数（避免并发重复计时）。 @type {Map<string, number>} */
      let seedCutRetries = new Map();

      /**
       * 拉宿主的 cuts 并重建 chat（可见性兜底，USIM-U3-01）。
       *
       * 冷启动/宿主重启时，客户端选会话与宿主 resume 会话是并发的：第一次 `cuts` RPC 可能
       * 在会话就绪前失败，而旧实现一次失败就静默放弃，于是「重启后已撤回的消息重新可见，
       * 面板却仍标已撤回」。这里做有限次退避重试（约 5s），成功后立刻重建。
       * @param {any} sessionId
       * @returns {Promise<void>}
       */
      function seedCuts(/** @type {any} */ sessionId) {
        let attempt = seedCutRetries.get(sessionId) ?? 0;
        return call("cuts", { sessionId: sessionId })
          .then((/** @type {any} */ value) => {
            seedCutRetries.delete(sessionId);
            let list = value && Array.isArray(value.cuts) ? value.cuts : [];
            cutStore.set(sessionId, list);
            rebuildSessionById(sessionId);
          })
          .catch(() => {
            let next = attempt + 1;
            if (next > 5 || typeof sessionId !== "string") return;
            seedCutRetries.set(sessionId, next);
            setTimeout(
              () => {
                seedCuts(sessionId);
              },
              Math.min(300 * next, 1500),
            );
          });
      }

      function clearToast() {
        patch({ toast: null });
      }

      let api = {
        openList: openList,
        openConfirm: openConfirm,
        cancelDialog: cancelDialog,
        back: back,
        close: close,
        move: move,
        pick: pick,
        doRewind: doRewind,
        setRewindMode: setRewindMode,
        setResend: setResend,
        togglePathList: togglePathList,
        setListSearch: setListSearch,
        loadOlderCandidates: loadOlderCandidates,
        seedCuts: seedCuts,
        clearToast: clearToast,
        openDrawer: openDrawer,
        closeDrawer: closeDrawer,
        pickMessageFromDrawer: pickMessageFromDrawer,
        setDrawerTab: setDrawerTab,
        refreshDrawer: refreshDrawer,
        searchGhost: searchGhost,
        loadOlderGhost: loadOlderGhost,
        toggleAuditPaths: toggleAuditPaths,
        copyText: copyText,
        copyJson: copyJson,
        refillGhostItem: refillGhostItem,
        loadHealth: loadHealth,
        loadSettingsHealth: loadSettingsHealth,
        prefsStore: prefsStore,
        settingsHealthStore: settingsHealthStore,
        settingsSaveStore: settingsSaveStore,
        updatePrefs: updatePrefs,
        retryPrefs: retryPrefs,
        setPendingRescue: setPendingRescue,
        cancelRescue: cancelRescue,
        confirmRescue: confirmRescue,
        setPendingTrashRestore: setPendingTrashRestore,
        cancelTrashRestore: cancelTrashRestore,
        confirmTrashRestore: confirmTrashRestore,
        previewTrashClear: previewTrashClear,
        cancelTrashClear: cancelTrashClear,
        confirmTrashClear: confirmTrashClear,
      };

      // ---- 安装各层 ----

      installChatVisibility(ctx, cutStore);

      // 多视图一致性：别的标签页回溯后，本视图按宿主 cuts 重新隐藏。
      ctx.effect(() => installCutBroadcast(), "session-rewind: cut broadcast");

      ctx.effect(
        () =>
          installRowAction(ctx.slots, {
            canRewind: (/** @type {any} */ sessionId) => !isInert(sessionId),
            renderElement: (/** @type {any} */ target) =>
              h(RewindButton, {
                target: target,
                t: t,
                onRewind: (/** @type {any} */ picked) => openConfirm(picked, picked.sessionId),
              }),
          }),
        "session-rewind: row action",
      );

      // ESC ESC：仅空闲会话参与双击判定，绝不抢内置「Esc Esc 停止」。
      try {
        ctx.inject(["shortcuts"], (/** @type {any} */ scope) => {
          let shortcuts = scope?.shortcuts;
          if (!shortcuts) return;
          let interval =
            typeof shortcuts.stopSequenceMs === "number" ? shortcuts.stopSequenceMs : 500;
          let esc = new DoubleEscape(interval);

          scope.effect(
            () =>
              shortcuts.registerFixed({
                id: "fixed.rewind",
                label: () => t("shortcut.rewind"),
                keys: ["Esc", "Esc"],
                bindings: [{ code: "Escape", modifiers: [] }],
                group: "input",
              }),
            "session-rewind: shortcut reference",
          );

          scope.effect(
            () =>
              shortcuts.observeFixedInput((/** @type {any} */ input) => {
                if (!input || input.type === "reset") {
                  esc.reset();
                  return;
                }
                let gesture = input.gesture || {};
                let context = input.context || {};
                if (
                  gesture.code !== "Escape" ||
                  gesture.control ||
                  gesture.alt ||
                  gesture.shift ||
                  gesture.meta ||
                  gesture.repeat ||
                  gesture.composing ||
                  gesture.defaultPrevented ||
                  context.modal !== null ||
                  context.region === "terminal" ||
                  !context.target
                ) {
                  esc.reset();
                  return;
                }
                let occurrence = null;
                try {
                  occurrence = context.target.closest("[data-conversation-session]");
                } catch (_error) {
                  occurrence = null;
                }
                if (!occurrence) {
                  esc.reset();
                  return;
                }
                let sessionId = occurrence.getAttribute("data-conversation-session");
                if (!sessionId || !isIdle(sessionId)) {
                  esc.reset();
                  return;
                }
                let now =
                  typeof performance !== "undefined" && typeof performance.now === "function"
                    ? performance.now()
                    : Date.now();
                if (esc.press({ sessionId: sessionId, time: now })) {
                  try {
                    if (typeof input.consume === "function") input.consume();
                  } catch (_error) {
                    /* ignore */
                  }
                  openList(sessionId);
                }
              }),
            "session-rewind: esc esc",
          );

          // 输入框 ↑/↓ 历史召回（非破坏性）：同一通道的第二个观察者。
          installComposerRecall(scope, recallCache);
        });
      } catch (_error) {
        /* shortcuts 缺失时降级：无 Esc Esc 入口 */
      }

      ctx.effect(
        () =>
          ctx.slots.inject("shell.overlay", () =>
            ctx.slots.register(
              { name: "shell.overlay", id: "session-rewind", locale: NS },
              (/** @type {any} */ props) =>
                h(
                  RewindOverlay,
                  Object.assign({}, props, { store: store, api: api, t: props.t || t }),
                ),
            ),
          ),
        "session-rewind: overlay",
      );

      // 会话头部动作区：挂载时拉一次宿主 cuts（可见性兜底）+ 打开回溯抽屉的图标。
      ctx.effect(
        () =>
          ctx.slots.inject("conversation.session.header.actions", () =>
            ctx.slots.register(
              {
                name: "conversation.session.header.actions",
                id: "session-rewind-header",
                order: 1000,
                locale: NS,
              },
              (/** @type {any} */ props) =>
                h(SessionHeaderActions, Object.assign({}, props, { api: api, t: props.t || t })),
            ),
          ),
        "session-rewind: header actions",
      );

      rewindSettingsDeps = {
        prefsStore: prefsStore,
        healthStore: settingsHealthStore,
        saveStore: settingsSaveStore,
        api: api,
        t: t,
      };
      pushRewindSettingsDeps();

      // 设置 → 会话回溯：撤回偏好与诊断（原来挤在抽屉里的第 4 个页签）。
      // 会话级的「回溯记录 / 救援点」没有搬 —— 它们依赖当前会话，放进全局设置页语义不对。
      ctx.effect(
        () =>
          ctx.slots.inject("settings.section", () =>
            ctx.slots.register(
              {
                name: "settings.section",
                id: "session-rewind",
                order: 91,
                label: () => t("settings.nav"),
                locale: NS,
              },
              RewindSettingsSection,
            ),
          ),
        "session-rewind: settings section",
      );

      // /rewind 命令装饰：裸 `/rewind` 直接打开本插件自己的候选对话框。
      //
      // USIM-U2-26：宿主 popupSelect 下拉在本插件这条路径上实测键盘导航失效
      // （↑/↓ 不移动、Enter 无反应，只有鼠标点候选才行），而宿主自己的 `/` 命令菜单是好的。
      // 改用宿主支持的 `ui.kind:"action"`：不渲染宿主下拉，直接打开与 Esc Esc 完全同一套
      // 候选对话框——它自带 ↑/↓、Enter、Esc 与搜索，且只列会话消息（不会混入输入历史）。
      // 参数形式 /rewind @<seq> [chat|both] 仍由 host 命令直接执行（见 service.handleRewindCommand）。
      const installCommandDecoration = (/** @type {any} */ scope, /** @type {any} */ commandUi) => {
        scope.effect(
          () =>
            commandUi.decorate({
              name: "rewind",
              // DSH 的 decoration 在菜单/直接回车时都会先问 available；缺了它这一步会抛错，
              // 表现为「/rewind 回车没有任何反应」。
              available: (/** @type {any} */ session) =>
                Boolean(session && typeof session.sessionId === "string"),
              ui: {
                kind: "action",
                run: (/** @type {any} */ session) => {
                  let sessionId =
                    session && typeof session.sessionId === "string"
                      ? session.sessionId
                      : undefined;
                  if (sessionId) openList(sessionId);
                },
              },
            }),
          "session-rewind: command decoration",
        );
      };
      try {
        if (typeof ctx.inject === "function") {
          ctx.inject(["commandUi"], (/** @type {any} */ scope) => {
            const commandUi =
              scope?.commandUi ?? scope?.get?.("commandUi") ?? safeGet(ctx, "commandUi");
            if (commandUi && typeof commandUi.decorate === "function") {
              installCommandDecoration(scope, commandUi);
            }
          });
        } else {
          const commandUi = safeGet(ctx, "commandUi");
          if (commandUi && typeof commandUi.decorate === "function") {
            installCommandDecoration(ctx, commandUi);
          }
        }
      } catch (_error) {
        /* commandUi 缺失时降级：只有按钮/Esc Esc 入口 */
      }
    };

    // 供 node:vm 单测读取的纯函数出口（非枚举，不影响运行时）。
    Object.defineProperty(exports, "__test", {
      value: Object.freeze({
        DoubleEscape: DoubleEscape,
        createDoubleEscape: createDoubleEscape,
        anchorOf: anchorOf,
        cutOfMarkerNode: cutOfMarkerNode,
        collectCuts: collectCuts,
        inCut: inCut,
        hiddenNode: hiddenNode,
        mergeCuts: mergeCuts,
        signatureOfCuts: signatureOfCuts,
        textOfMessage: textOfMessage,
        previewOf: previewOf,
        relativeOf: relativeOf,
        errorTextKey: errorTextKey,
        trashPartialOf: trashPartialOf,
        // v2：偏好 / 预览 / 候选分页 / 抽屉数据 / 图片回填
        PREF_DEFAULTS: PREF_DEFAULTS,
        PREF_STORAGE_KEY: PREF_STORAGE_KEY,
        PAGE_SIZE_MIN: PAGE_SIZE_MIN,
        PAGE_SIZE_MAX: PAGE_SIZE_MAX,
        // 单测把「已保存」短暂态改短，避免真等 2.5s（生产值不变）。
        settingsSaveTiming: SETTINGS_SAVE_TIMING,
        DRAWER_TABS: DRAWER_TABS,
        clampInt: clampInt,
        sanitizePrefs: sanitizePrefs,
        formatCount: formatCount,
        formatBytes: formatBytes,
        formatClock: formatClock,
        formatDateTime: formatDateTime,
        normalizePathList: normalizePathList,
        normalizeRestoreList: normalizeRestoreList,
        normalizeFiles: normalizeFiles,
        normalizePreview: normalizePreview,
        normalizeStateChanges: normalizeStateChanges,
        parseCutBroadcast: parseCutBroadcast,
        CUT_BROADCAST_KEY: CUT_BROADCAST_KEY,
        fileModeState: fileModeState,
        effectiveMode: effectiveMode,
        conflictPathsOf: conflictPathsOf,
        failedPathsOf: failedPathsOf,
        normalizeCandidatePage: normalizeCandidatePage,
        mergeCandidatePages: mergeCandidatePages,
        pageParamsOf: pageParamsOf,
        normalizeGhostItem: normalizeGhostItem,
        normalizeGhost: normalizeGhost,
        ghostCutKey: ghostCutKey,
        mergeGhostCuts: mergeGhostCuts,
        filesReceiptOf: filesReceiptOf,
        normalizeAuditEntry: normalizeAuditEntry,
        normalizeAuditEntries: normalizeAuditEntries,
        normalizeRescuePaths: normalizeRescuePaths,
        normalizeRescues: normalizeRescues,
        normalizeRescueResult: normalizeRescueResult,
        normalizeTrashOps: normalizeTrashOps,
        normalizeTrashResult: normalizeTrashResult,
        normalizeTrashImpact: normalizeTrashImpact,
        normalizeHealth: normalizeHealth,
        normalizeImages: normalizeImages,
        imageRefsOf: imageRefsOf,
        mediaExtensionOf: mediaExtensionOf,
        imageFileName: imageFileName,
        rewindSummaryOf: rewindSummaryOf,
        normalizeTab: normalizeTab,
        modeLabelKey: modeLabelKey,
        // AUD-REW-06/07/16/17：可恢复性、焦点陷阱、诊断文案、跳过原因
        recoverableHintKeys: recoverableHintKeys,
        skippedReasonSummary: skippedReasonSummary,
        skipReasonKey: skipReasonKey,
        focusWrapIndex: focusWrapIndex,
        FOCUSABLE_SELECTOR: FOCUSABLE_SELECTOR,
        // USIM-U3-01：冷启动/重启后的可见性兜底（builder 动态解析会话 + cuts 重试）
        resolveCutSession: resolveCutSession,
        cutsForSession: cutsForSession,
        RewindVisibilityBuilder: RewindVisibilityBuilder,
        createCutStore: createCutStore,
        withActiveSession: (
          /** @type {string | null} */ sessionId,
          /** @type {() => any} */ fn,
        ) => {
          let previous = activeSession;
          activeSession = typeof sessionId === "string" ? sessionId : null;
          try {
            return fn();
          } finally {
            activeSession = previous;
          }
        },
        healthCheckLabel: healthCheckLabel,
        healthCheckDetail: healthCheckDetail,
        // 组件出口（仅测试用：vm 里用假 React 渲染断言，宿主运行时不需要）
        RewindOverlay: RewindOverlay,
        ConfirmBody: ConfirmBody,
        RewindDialog: RewindDialog,
        AuditTab: AuditTab,
        RescuesTab: RescuesTab,
        SettingsTab: SettingsTab,
        Btn: Btn,
        pickOverlayFocusTarget: pickOverlayFocusTarget,
        INLINE_CONFIRM_FOCUS_SELECTOR: INLINE_CONFIRM_FOCUS_SELECTOR,
        // v3：输入历史召回（非破坏性）
        RECALL_LIMIT: RECALL_LIMIT,
        CARET_LINE_RATIO: CARET_LINE_RATIO,
        historyFromCandidates: historyFromCandidates,
        isRecallGesture: isRecallGesture,
        recallStep: recallStep,
        caretEdges: caretEdges,
        createRecallCache: createRecallCache,
        RECALL_TTL_MS: RECALL_TTL_MS,
        dictionaries: Object.freeze({ zh: zh, en: en }),
      }),
    });

    /**
     * @param {any} [props]
     * @param {any} [extra]
     * @returns {any}
     */
    function Btn(props, extra) {
      const views = rewindViews;
      if (views === null) return null;
      return extra === undefined ? views.Btn(props) : views.Btn(props, extra);
    }

    /**
     * @param {any} [props]
     * @param {any} [extra]
     * @returns {any}
     */
    function ConfirmBody(props, extra) {
      const views = rewindViews;
      if (views === null) return null;
      return extra === undefined ? views.ConfirmBody(props) : views.ConfirmBody(props, extra);
    }

    /**
     * @param {any} [props]
     * @param {any} [extra]
     * @returns {any}
     */
    function RewindDialog(props, extra) {
      const views = rewindViews;
      if (views === null) return null;
      return extra === undefined ? views.RewindDialog(props) : views.RewindDialog(props, extra);
    }

    /**
     * @param {any} [props]
     * @param {any} [extra]
     * @returns {any}
     */
    function AuditTab(props, extra) {
      const views = rewindViews;
      if (views === null) return null;
      return extra === undefined ? views.AuditTab(props) : views.AuditTab(props, extra);
    }

    /**
     * @param {any} [props]
     * @param {any} [extra]
     * @returns {any}
     */
    function RescuesTab(props, extra) {
      const views = rewindViews;
      if (views === null) return null;
      return extra === undefined ? views.RescuesTab(props) : views.RescuesTab(props, extra);
    }

    /**
     * @param {any} [props]
     * @param {any} [extra]
     * @returns {any}
     */
    function SettingsTab(props, extra) {
      const views = rewindViews;
      if (views === null) return null;
      return extra === undefined ? views.SettingsTab(props) : views.SettingsTab(props, extra);
    }

    /**
     * @param {any} [props]
     * @param {any} [extra]
     * @returns {any}
     */
    function RewindSettingsSection(props, extra) {
      useChunkReady(); // chunk 到达后触发一次重渲染
      const views = rewindViews;
      if (views === null) return null;
      return extra === undefined
        ? views.RewindSettingsSection(props)
        : views.RewindSettingsSection(props, extra);
    }

    /**
     * @param {any} [props]
     * @param {any} [extra]
     * @returns {any}
     */
    function RewindOverlay(props, extra) {
      const views = rewindViews;
      if (views === null) return null;
      return extra === undefined ? views.RewindOverlay(props) : views.RewindOverlay(props, extra);
    }

    /**
     * @param {any} [props]
     * @param {any} [extra]
     * @returns {any}
     */
    function SessionHeaderActions(props, extra) {
      const views = rewindViews;
      if (views === null) return null;
      return extra === undefined
        ? views.SessionHeaderActions(props)
        : views.SessionHeaderActions(props, extra);
    }

    return module.exports;
  },
});
