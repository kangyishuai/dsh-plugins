// @ts-check
// client 半：classic script，以 __ModuleLoader__.load 注册 factory，不能使用 import。
// 注册面：会话「…」菜单项 + 侧栏页脚回收站入口 + shell.overlay（确认框 / 回收站面板 / toast）
//          + 设置页「会话回收站」分节。
// 宿主调用走 ctx.connection.rpc.call("/api", ...) —— 无构建插件没有 typert 生成的客户端产物，
// 因此不能用 ctx.reflect.get("remote.xxx")（见 docs/runtime/0.2.1-rc.5.md §6.10）。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-session-delete",
  factory(require) {
    var module = { exports: /** @type {any} */ ({}) };
    var exports = module.exports;

    /** @type {any} */
    var React = require("react");

    // ADR 0030 Stage 5d：删除/回收站 UI 组件住在 chunk 里（`lib/client.sd-views.js`）。
    /** @type {any} */
    let sdViewsModule = null;
    /** @type {any} */
    let sdViews = null;

    var h = React.createElement;

    /** 官方 UI 原语：优先用它们以获得主题与动效，缺失时回退到自绘。 */
    /** @type {any} */
    var primitives = {};
    try {
      primitives = require("@deepseek-ai/dsh-client-ui-primitives") || {};
    } catch (_error) {
      primitives = {};
    }
    var MenuItemButton = primitives.MenuItemButton;
    var Modal = primitives.Modal;
    var IconTrash = primitives.IconTrashOutlineRegular;
    var PrimitiveCheckbox = primitives.Checkbox;
    var PrimitiveSwitch = primitives.Switch;

    /** 设计变量（宿主主题 token）：深色/浅色自动跟随。 */
    var T = {
      bg: "var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, Canvas))",
      bgBase: "var(--dsw-alias-bg-base, Canvas)",
      text: "var(--dsw-alias-label-primary, CanvasText)",
      dim: "var(--dsw-alias-label-secondary, GrayText)",
      faint: "var(--dsw-alias-label-tertiary, GrayText)",
      border: "var(--dsw-alias-border-l2, rgba(128,128,128,0.35))",
      hover: "var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.12))",
      hoverDanger: "var(--dsw-alias-interactive-bg-hover-danger, rgba(217,83,79,0.16))",
      danger: "var(--dsw-alias-state-error-primary, #d9534f)",
      // 与 danger 成对：反色实心填充必须配宿主的前景色 token，不能写死白。
      // 深色主题下宿主 error 是浅红 #f25a5a，白字只有 3.29:1；配 label-primary-foreground 是 5.75:1。
      dangerText: "var(--dsw-alias-label-primary-foreground, #fff)",
      mask: "var(--dsw-alias-bg-mask-1, rgba(0,0,0,0.45))",
      toastBg: "var(--dsw-alias-toast-bg, Canvas)",
      toastText: "var(--dsw-alias-toast-label, CanvasText)",
      brand: "var(--dsw-alias-brand-primary, #4f7cff)",
      radius: "10px",
    };

    /** locale 命名空间；必须与 locale/*.json 顶层键一致。 */
    var NS = "sessionDelete";

    /**
     * 简体中文词典（键集的事实来源）。
     * 精简原则：确认框正文只讲「删什么、多大、能不能恢复」，
     * 技术细节（引用清单、回收站路径、子会话标题）一律进「详情」。
     */
    var zh = {
      "menu.delete": "删除会话…",
      "menu.trash": "回收站…",
      "footer.trash": "回收站",
      "confirm.title": "删除会话？",
      "confirm.desc": "移入本机回收站，可以恢复。",
      "confirm.loading": "正在读取影响面…",
      "confirm.size": "约 {size}",
      "confirm.live": "本机已打开，会先关闭",
      "confirm.children": "{n} 个子会话",
      "confirm.cascade": "同时删除这 {n} 个子会话（各自进回收站，需分别恢复）",
      "confirm.refs": "将清理 {n} 处引用",
      "confirm.details": "详情",
      "confirm.detail.refs": "引用：{list}",
      "confirm.detail.children": "子会话：{list}",
      "confirm.detail.trashPath": "回收站：{path}",
      "confirm.detail.recoverable": "可恢复：删除后从回收站还原到原位置",
      "confirm.blocked": "暂时无法删除：{reason}",
      "confirm.cancel": "取消",
      "confirm.confirm": "移入回收站",
      "confirm.pending": "正在移入回收站…",
      "confirm.done": "已移入回收站",
      "confirm.undo": "撤销",
      "panel.title": "会话回收站",
      "panel.empty": "回收站是空的。",
      "panel.restore": "恢复",
      "panel.purge": "彻底删除",
      "panel.purgeConfirm": "不可恢复，确认",
      "panel.cancelConfirm": "取消",
      "panel.size": "{size}",
      "panel.trashedAt": "{time}",
      "panel.unknown": "{n} 个无法识别的目录已保留",
      "panel.pending": "{n} 个未完成的操作（重启后自动对账；仍未处理需人工核对）",
      "panel.readOnly": "只读模式：当前 DSH 版本缺少依赖接口，删除功能已禁用。",
      "panel.close": "关闭",
      "receipt.refs": "引用",
      "receipt.removed": "已清理的引用",
      "receipt.checks": "校验",
      "receipt.summary.ok": "全部通过",
      "receipt.summary.partial": "{n} 处未通过",
      "restore.detail.title": "未通过的引用与校验",
      "restore.detail.retry": "重试未通过的引用",
      "restore.detail.retrying": "正在重试…",
      "restore.detail.retried": "已自动重试一次",
      "restore.retry.ok": "重检通过：引用与校验全部恢复",
      "restore.retry.partial": "重检后仍有 {n} 处未通过",
      "restore.busyHint":
        "若发送被拒（提示 session/agent-busy），说明宿主还把这个会话标记为忙碌：重启 DSH，或新建会话继续。",
      "trash.selectAll": "全选",
      "trash.selectCount": "已选 {n}/{total}",
      "trash.restoreMany": "恢复（{n}）",
      "trash.purgeMany": "彻底删除（{n}）",
      "trash.purgeManyConfirm": "彻底删除 {n} 个？不可恢复",
      "batch.progress": "处理中 {done}/{total}",
      "batch.stop": "停止",
      "batch.done": "完成：{ok}/{total} 成功",
      "batch.failed": "{n} 个失败，已保留选中",
      "batch.partial": "其中 {n} 条引用未还原",
      "toast.failed": "操作失败：{message}",
      "toast.trashPartial": "已移入回收站，但收尾未完成：{message}（会话可在回收站恢复）",
      "toast.restorePartial": "会话已恢复，但 {n} 处引用/校验未通过（详见操作回执）",
      "toast.undoFailed": "撤销失败：{message}",
      "toast.trashedCurrent": "已移入回收站，可在回收站恢复",
      "toast.restored": "会话已恢复，正在重新打开",
      "toast.restoredMany": "已恢复 {n} 个会话，正在刷新列表",
      "settings.nav": "会话回收站",
      "settings.group.delete": "删除偏好",
      "settings.cascade.title": "记住「同时删除子会话」",
      "settings.cascade.desc": "下次打开删除确认框时沿用上次的勾选状态。",
      "settings.cascade.reset": "重置为默认（不勾选）",
      "settings.cascade.resetDone": "已重置",
      "settings.group.trash": "回收站",
      "settings.trash.summary": "{n} 个会话 · 占用 {size}",
      "settings.trash.open": "打开回收站",
      "settings.group.maintenance": "维护",
      "settings.health.title": "体检",
      "settings.health.desc": "检查指向已不存在会话的登记条目（只读；需要时手动运行）。",
      "settings.health.ok": "未发现失效引用。",
      "settings.health.idle": "尚未体检。点「运行体检」会扫描全库会话（只读）。",
      "settings.health.run": "运行体检",
      "settings.health.items": "{n} 条待清理",
      "settings.health.unavailable": "无法体检：{reason}",
      "settings.health.clean": "清理 {n} 条",
      "settings.health.cleanConfirm": "确认清理 {n} 条？只动登记表，不碰会话文件",
      "settings.health.cleaned": "已清理 {n} 条",
      "settings.receipts.title": "操作回执",
      "settings.receipts.empty": "还没有操作回执。",
      "settings.audit.title": "审计日志",
      "settings.audit.empty": "还没有审计记录。",
      "settings.audit.path": "日志文件：{path}",
      "settings.loading": "读取中…",
      "settings.saved": "已保存",
      "settings.saving": "保存中…",
      "settings.saveFailedDetail": "保存失败：{reason}",
      "settings.retry": "重试",
      "confirm.workspace.title": "删除「{name}」里的全部会话？",
      "confirm.workspace.summary": "{n} 个会话 · 约 {size}",
      "confirm.workspace.live": "{n} 个在本机已打开，会先关闭",
      "confirm.workspace.blocked": "{n} 个暂时无法删除，会逐条报出来",
      "confirm.workspace.missing": "{n} 个登记条目已失效，已忽略",
      "confirm.workspace.confirm": "移入回收站（{n}）",
      "confirm.detail.workspaceSessions": "会话：{list}",
      "menu.workspaceTrash": "删除此工作区的全部会话…",
      "toast.workspace.done": "已移入回收站 {ok}/{total} 个会话",
      "shortcut.delete": "删除当前会话…",
      "shortcut.workspace": "删除当前工作区的全部会话…",
      "shortcut.noSession": "没有可以删除的当前会话",
      "shortcut.busy": "删除确认框已经打开",
    };

    /** English dictionary（键集与 zh 完全一致）。 */
    var en = {
      "menu.delete": "Delete session…",
      "menu.trash": "Trash…",
      "footer.trash": "Trash",
      "confirm.title": "Delete session?",
      "confirm.desc": "Moves to the local trash and can be restored.",
      "confirm.loading": "Reading what will be removed…",
      "confirm.size": "about {size}",
      "confirm.live": "open in this window; closed first",
      "confirm.children": "{n} subagent session(s)",
      "confirm.cascade": "Also delete these {n} child session(s) (each goes to trash separately)",
      "confirm.refs": "Cleans {n} reference(s)",
      "confirm.details": "Details",
      "confirm.detail.refs": "References: {list}",
      "confirm.detail.children": "Child sessions: {list}",
      "confirm.detail.trashPath": "Trash: {path}",
      "confirm.detail.recoverable":
        "Recoverable: restore from the trash back to its original place",
      "confirm.blocked": "Cannot delete right now: {reason}",
      "confirm.cancel": "Cancel",
      "confirm.confirm": "Move to trash",
      "confirm.pending": "Moving to trash…",
      "confirm.done": "Moved to trash",
      "confirm.undo": "Undo",
      "panel.title": "Session trash",
      "panel.empty": "The trash is empty.",
      "panel.restore": "Restore",
      "panel.purge": "Delete for good",
      "panel.purgeConfirm": "Cannot be undone — confirm",
      "panel.cancelConfirm": "Cancel",
      "panel.size": "{size}",
      "panel.trashedAt": "{time}",
      "panel.unknown": "{n} unrecognized director(ies) kept",
      "panel.pending":
        "{n} unfinished operation(s) (reconciled on next start; leftovers need review)",
      "panel.readOnly":
        "Read-only: this DSH version is missing required APIs; deletion is disabled.",
      "panel.close": "Close",
      "receipt.refs": "References",
      "receipt.removed": "References cleaned",
      "receipt.checks": "Checks",
      "receipt.summary.ok": "all passed",
      "receipt.summary.partial": "{n} did not pass",
      "restore.detail.title": "References and checks that did not pass",
      "restore.detail.retry": "Retry the failed references",
      "restore.detail.retrying": "Retrying…",
      "restore.detail.retried": "retried once automatically",
      "restore.retry.ok": "Re-check passed: every reference and check recovered",
      "restore.retry.partial": "{n} still did not pass after the re-check",
      "restore.busyHint":
        "If sending is rejected (session/agent-busy), the host still marks this session busy: restart DSH, or continue in a new session.",
      "trash.selectAll": "Select all",
      "trash.selectCount": "{n}/{total} selected",
      "trash.restoreMany": "Restore ({n})",
      "trash.purgeMany": "Delete {n} permanently",
      "trash.purgeManyConfirm": "Permanently delete {n}? This cannot be undone",
      "batch.progress": "{done}/{total} done",
      "batch.stop": "Stop",
      "batch.done": "Done: {ok}/{total} succeeded",
      "batch.failed": "{n} failed; kept selected",
      "batch.partial": "{n} restored with incomplete references",
      "toast.failed": "Operation failed: {message}",
      "toast.trashPartial":
        "Moved to the trash, but cleanup did not finish: {message} (the session is restorable)",
      "toast.restorePartial":
        "Session restored, but {n} reference/check(s) did not pass (see the receipt)",
      "toast.undoFailed": "Undo failed: {message}",
      "toast.trashedCurrent": "Moved to the trash — restore it from there",
      "toast.restored": "Session restored — reopening it",
      "toast.restoredMany": "Restored {n} session(s); refreshing the list",
      "settings.nav": "Session trash",
      "settings.group.delete": "Deletion preferences",
      "settings.cascade.title": 'Remember "also delete child sessions"',
      "settings.cascade.desc": "The next delete confirmation starts from your last choice.",
      "settings.cascade.reset": "Reset to default (unchecked)",
      "settings.cascade.resetDone": "Reset",
      "settings.group.trash": "Trash",
      "settings.trash.summary": "{n} session(s) · {size}",
      "settings.trash.open": "Open trash",
      "settings.group.maintenance": "Maintenance",
      "settings.health.title": "Health",
      "settings.health.desc":
        "Checks bookkeeping that points at sessions that no longer exist (read-only; run it on demand).",
      "settings.health.ok": "No dangling references found.",
      "settings.health.idle": "No check yet. Run it to scan the whole library (read-only).",
      "settings.health.run": "Run check",
      "settings.health.items": "{n} to clean",
      "settings.health.unavailable": "Cannot run the check: {reason}",
      "settings.health.clean": "Clean {n}",
      "settings.health.cleanConfirm": "Clean {n} dangling reference(s)? Bookkeeping only.",
      "settings.health.cleaned": "Cleaned {n}",
      "settings.receipts.title": "Receipts",
      "settings.receipts.empty": "No operation receipts yet.",
      "settings.audit.title": "Audit log",
      "settings.audit.empty": "No audit entries yet.",
      "settings.audit.path": "Log file: {path}",
      "settings.loading": "Loading…",
      "settings.saved": "Saved",
      "settings.saving": "Saving…",
      "settings.saveFailedDetail": "Save failed: {reason}",
      "settings.retry": "Retry",
      "confirm.workspace.title": 'Delete every session in "{name}"?',
      "confirm.workspace.summary": "{n} session(s) · about {size}",
      "confirm.workspace.live": "{n} open in this window; closed first",
      "confirm.workspace.blocked": "{n} cannot be deleted right now and will be reported",
      "confirm.workspace.missing": "{n} stale bookkeeping entr(ies) ignored",
      "confirm.workspace.confirm": "Move {n} to trash",
      "confirm.detail.workspaceSessions": "Sessions: {list}",
      "menu.workspaceTrash": "Delete all sessions in this workspace…",
      "toast.workspace.done": "Moved {ok}/{total} session(s) to the trash",
      "shortcut.delete": "Delete current session…",
      "shortcut.workspace": "Delete every session in the current workspace…",
      "shortcut.noSession": "No current session to delete",
      "shortcut.busy": "A delete confirmation is already open",
    };

    /** @param {any} initial @returns {any} */
    function createStore(initial) {
      var value = initial;
      var listeners = new Set();
      return {
        getSnapshot: () => value,
        subscribe: (/** @type {any} */ listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        set: (/** @type {any} */ next) => {
          value = typeof next === "function" ? next(value) : next;
          listeners.forEach((/** @type {any} */ listener) => {
            listener();
          });
        },
      };
    }

    function useStore(/** @type {any} */ store) {
      return [React.useSyncExternalStore(store.subscribe, store.getSnapshot), store.set];
    }

    /** 主题化按钮：hover / active / focus-visible 由注入的 CSS 类提供，不依赖合成事件。 */
    /** 主题化按钮：hover / active / focus-visible 由注入的 CSS 类提供，不依赖合成事件。 */
    function Btn(/** @type {any} */ props) {
      var variant = props.variant === "danger" ? " dsh-sdel-btn--danger" : "";
      var quiet = props.variant === "quiet" ? " dsh-sdel-btn--quiet" : "";
      return h(
        "button",
        {
          type: "button",
          ref: props.innerRef,
          disabled: props.disabled,
          title: props.title,
          "aria-label": props.ariaLabel,
          "data-modal-autofocus": props.modalAutofocus ? "" : undefined,
          // 稳定的动作锚点：冒烟/桌面回归按它定位，不再依赖 CSS class 或文案。
          "data-session-delete-action": props.action,
          onClick: props.onClick,
          className: `dsh-sdel-btn${variant}${quiet}${props.tight ? " dsh-sdel-btn--tight" : ""}`,
          style: {
            padding: props.tight ? "2px 8px" : "6px 14px",
            borderRadius: "8px",
            fontSize: props.tight ? "12px" : "13px",
            cursor: props.disabled ? "not-allowed" : "pointer",
            opacity: props.disabled ? 0.45 : 1,
          },
        },
        props.children,
      );
    }

    /** 复选框：优先宿主原语（尺寸/焦点环与设置页一致），缺失时回退到原生 input。 */
    function Check(/** @type {any} */ props) {
      if (typeof PrimitiveCheckbox === "function") {
        return h(PrimitiveCheckbox, {
          checked: props.checked === true,
          disabled: props.disabled === true,
          label: props.label,
          onChange: props.onChange,
        });
      }
      return h(
        "label",
        { style: { display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" } },
        h("input", {
          type: "checkbox",
          checked: props.checked === true,
          disabled: props.disabled === true,
          onChange: (/** @type {any} */ event) => props.onChange?.(event.target.checked),
        }),
        props.label ? h("span", null, props.label) : null,
      );
    }

    /** 开关：优先宿主原语，缺失时回退到复选框。 */
    function Toggle(/** @type {any} */ props) {
      if (typeof PrimitiveSwitch === "function") {
        return h(PrimitiveSwitch, {
          checked: props.checked === true,
          disabled: props.disabled === true,
          label: props.label,
          onChange: props.onChange,
        });
      }
      return h(Check, props);
    }

    /** 折叠三角：纯文本字形，避免依赖宿主图标名（缺失时不会变成空白）。 */
    function Caret(/** @type {any} */ props) {
      return h(
        "span",
        {
          "aria-hidden": "true",
          style: {
            display: "inline-block",
            width: "10px",
            color: T.faint,
            transform: props.open ? "rotate(90deg)" : "none",
            transition: "transform 120ms ease",
            fontSize: "10px",
          },
        },
        "▶",
      );
    }

    /** 一行可折叠的「标题 + 说明 + 右侧控件」。 */
    function SettingRow(/** @type {any} */ props) {
      return h(
        "div",
        {
          className: "dsh-sdel-setting-row",
          "data-session-delete-setting-row": props.anchor,
        },
        h(
          "div",
          { className: "dsh-sdel-setting-text" },
          h("div", { className: "dsh-sdel-setting-title" }, props.title),
          props.description
            ? h("div", { className: "dsh-sdel-setting-desc" }, props.description)
            : null,
          props.children,
        ),
        props.action ? h("div", { className: "dsh-sdel-setting-action" }, props.action) : null,
      );
    }

    /** 折叠区：默认关闭，展开后限高滚动 —— 长列表不会把弹窗/设置页撑长。 */
    function Disclosure(/** @type {any} */ props) {
      var state = React.useState(false);
      var open = state[0];
      var setOpen = state[1];
      return h(
        React.Fragment,
        null,
        h(
          "button",
          {
            type: "button",
            className: "dsh-sdel-disclosure",
            "data-session-delete-disclosure": props.anchor,
            "aria-expanded": open ? "true" : "false",
            onClick: () => setOpen(!open),
          },
          h(Caret, { open: open }),
          h("span", null, props.label),
          props.meta ? h("span", { className: "dsh-sdel-disclosure-meta" }, props.meta) : null,
        ),
        open
          ? h(
              "div",
              {
                style: {
                  maxHeight: props.maxHeight || "220px",
                  overflowY: "auto",
                  padding: "2px 0 8px 16px",
                  color: T.dim,
                  fontSize: "12px",
                  lineHeight: 1.7,
                },
              },
              props.children,
            )
          : null,
      );
    }

    /** 挂载时淡入的容器：官方 Modal 没有明确的入场过渡时，用它补齐。 */
    function Reveal(/** @type {any} */ props) {
      const state = React.useState(false);
      const shown = state[0];
      const setShown = state[1];
      React.useEffect(() => {
        const frame = requestAnimationFrame(() => setShown(true));
        return () => cancelAnimationFrame(frame);
      }, []);
      const style = Object.assign(
        {
          opacity: shown ? 1 : 0,
          transform: shown ? "translateY(0) scale(1)" : "translateY(6px) scale(0.985)",
          transition: "opacity 180ms ease-out, transform 180ms ease-out",
        },
        props.style || {},
      );
      return h("div", { style: style }, props.children);
    }

    /** 主题化浮层：优先官方 Modal，缺失时自绘（至少跟随深浅色）。 */
    function Dialog(/** @type {any} */ props) {
      React.useEffect(() => {
        const onKey = (/** @type {any} */ event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          props.onClose?.();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, []);
      if (typeof Modal === "function") {
        return h(
          Modal,
          {
            open: true,
            onClose: props.onClose,
            closeLabel: props.closeLabel,
            title: props.title,
            description: props.description,
            footer: props.footer,
          },
          h(Reveal, null, props.children),
        );
      }
      return h(
        "div",
        {
          style: {
            position: "fixed",
            inset: 0,
            zIndex: 2147000000,
            background: T.mask,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          },
          // macOS 上覆盖页头的浮层必须显式声明窗口拖动排除，否则拖动会变成拖窗口。
          "data-window-drag-exclude": "",
          onClick: props.onClose,
        },
        h(
          Reveal,
          { style: { width: "min(480px, 92vw)" } },
          h(
            "div",
            {
              style: {
                width: "100%",
                maxHeight: "82vh",
                overflow: "auto",
                background: T.bg,
                color: T.text,
                border: `1px solid ${T.border}`,
                borderRadius: T.radius,
                padding: "18px 20px",
                fontSize: "13px",
                lineHeight: 1.6,
                boxShadow: "0 16px 48px rgba(0,0,0,0.35)",
              },
              onClick: (/** @type {any} */ event) => {
                event.stopPropagation();
              },
            },
            props.title
              ? h(
                  "div",
                  { style: { fontSize: "15px", fontWeight: 600, marginBottom: "6px" } },
                  props.title,
                )
              : null,
            props.description
              ? h("div", { style: { color: T.dim, marginBottom: "12px" } }, props.description)
              : null,
            props.children,
            props.footer
              ? h(
                  "div",
                  {
                    style: {
                      display: "flex",
                      justifyContent: "flex-end",
                      gap: "8px",
                      marginTop: "16px",
                    },
                  },
                  props.footer,
                )
              : null,
          ),
        ),
      );
    }

    /**
     * 中文/英文共用的列表连接符：把数组拼成一行，超过 max 条时补省略号。
     * @param {any[]} items
     * @param {number} [max]
     * @returns {string}
     */
    function joinList(items, max = 6) {
      var list = (Array.isArray(items) ? items : []).map((/** @type {any} */ item) =>
        String(
          item && typeof item === "object" ? (item.label ?? item.title ?? item.id ?? "") : item,
        ),
      );
      var shown = list.slice(0, max);
      return shown.join(" · ") + (list.length > max ? " …" : "");
    }

    /**
     * 把数组切成固定大小的批次：回收站 80 条时一次 RPC 会被宿主上限拒绝，
     * 界面必须分批并把进度显示出来（0.4.x 的 bug：整单被拒，看起来像没反应）。
     * @param {any[]} items
     * @param {number} size
     * @returns {any[][]}
     */
    function chunk(items, size) {
      var step = Math.max(1, Math.floor(size) || 1);
      /** @type {any[][]} */
      var out = [];
      for (let index = 0; index < (items || []).length; index += step) {
        out.push(items.slice(index, index + step));
      }
      return out;
    }

    /**
     * 确认框正文的一行影响面：只拼成立的事实，用 `·` 分隔。
     * 空值不进数组 —— 这是「不显示占位行」这条规则的单点实现。
     * @param {{ sizeBytes?: number, live?: boolean, children?: any[] }} plan
     * @param {(key: string, values?: any) => string} t
     * @returns {string}
     */
    function impactLine(plan, t) {
      /** @type {string[]} */
      var facts = [];
      if (plan && typeof plan.sizeBytes === "number") {
        facts.push(t("confirm.size", { size: formatBytes(plan.sizeBytes) }));
      }
      var children = Array.isArray(plan?.children) ? plan.children.length : 0;
      if (children > 0) facts.push(t("confirm.children", { n: children }));
      if (plan?.live) facts.push(t("confirm.live"));
      return facts.join(" · ");
    }

    function formatBytes(/** @type {any} */ bytes) {
      if (typeof bytes !== "number" || bytes < 0) return "?";
      if (bytes < 1024) return `${Math.round(bytes)} B`;
      var units = ["KB", "MB", "GB", "TB"];
      var value = bytes / 1024;
      var unit = 0;
      while (value >= 1024 && unit < units.length - 1) {
        value = value / 1024;
        unit += 1;
      }
      return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
    }

    function formatTime(/** @type {any} */ value) {
      if (typeof value !== "string") return "";
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return value;
      return date.toLocaleString(undefined, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    }

    function errorText(/** @type {any} */ error) {
      if (!error) return "unknown error";
      if (typeof error === "string") return error;
      if (error.message) return String(error.message);
      return String(error);
    }

    /**
     * 「会话已进回收站、只是收尾没做完」（AUD-SD-03）。
     * RPC 的 RemoteError 会保留 details；同时容忍 partial 直接挂在错误上。
     * @param {any} reason
     */
    function isPartialFailure(reason) {
      if (!reason || typeof reason !== "object") return false;
      if (reason.code === "session-delete/partial") return true;
      if (reason.partial === true) return true;
      return reason.details?.partial === true;
    }

    /**
     * 删除失败要按磁盘事实说话：已进回收站但收尾失败 ≠ 删除失败。
     * @param {any} reason
     * @param {(key: string, values?: any) => string} t
     */
    function trashFailureText(reason, t) {
      if (isPartialFailure(reason)) return t("toast.trashPartial", { message: errorText(reason) });
      return errorText(reason);
    }

    /**
     * 恢复的收尾提示：引用/校验没全过时返回一句「哪里不完整」，全过时返回 null。
     * @param {any} result
     * @param {(key: string, values?: any) => string} t
     * @returns {string | null}
     */
    function restoreNotice(result, t) {
      var failedRefs = Array.isArray(result?.refs)
        ? result.refs.filter((/** @type {any} */ item) => item.status === "failed").length
        : 0;
      var failedChecks = Array.isArray(result?.checks)
        ? result.checks.filter((/** @type {any} */ item) => item.status === "failed").length
        : 0;
      var count = failedRefs + failedChecks;
      if (result?.partial === true && count === 0) count = 1;
      if (count === 0) return null;
      return t("toast.restorePartial", { n: count });
    }

    /**
     * 恢复结果里「没通过」的逐项清单（USIM-U3-05）：引用在前、校验在后。
     * 新宿主直接给 `failures`（带 label/detail）；老宿主只有 refs/checks，
     * 这里按同一形状兜底，界面不用关心宿主版本。
     * @param {any} result
     * @returns {{ id: string, label: string, detail: string, kind: "ref" | "check" }[]}
     */
    function restoreFailures(result) {
      /** @type {{ id: string, label: string, detail: string, kind: "ref" | "check" }[]} */
      var out = [];
      var failures = Array.isArray(result?.failures) ? result.failures : null;
      /** @type {any} */
      var item;
      /** @type {any} */
      var group;
      /** @type {any} */
      var entry;
      if (failures) {
        for (let index = 0; index < failures.length; index += 1) {
          item = failures[index] || {};
          out.push({
            id: String(item.id || ""),
            label: String(item.label || item.id || ""),
            detail: String(item.detail || ""),
            kind: "ref",
          });
        }
        return out;
      }
      /** @type {{ list: any[] | undefined, kind: "ref" | "check" }[]} */
      var groups = [
        { list: result?.refs, kind: "ref" },
        { list: result?.checks, kind: "check" },
      ];
      for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
        group = groups[groupIndex];
        if (!Array.isArray(group.list)) continue;
        for (let itemIndex = 0; itemIndex < group.list.length; itemIndex += 1) {
          entry = group.list[itemIndex] || {};
          if (entry.status !== "failed") continue;
          out.push({
            id: String(entry.id || ""),
            label: String(entry.label || entry.id || ""),
            detail: String(entry.detail || ""),
            kind: group.kind,
          });
        }
      }
      return out;
    }

    /**
     * 恢复失败时给界面看的多行文本：哪一处没通过 + 下一步做什么。
     * @param {{ label: string, detail: string }[]} failures
     * @returns {string | null}
     */
    function restoreDetailText(failures) {
      if (!Array.isArray(failures) || failures.length === 0) return null;
      var lines = [];
      /** @type {any} */
      var item;
      for (let index = 0; index < failures.length; index += 1) {
        item = failures[index];
        lines.push(item.label ? `${item.label}：${item.detail}` : item.detail);
      }
      return lines.join("\n");
    }

    /**
     * 删除当前正在看的会话后该去哪（USIM-U2-05）：优先下一个可用会话，没有就回新会话页。
     * 纯函数，便于单测钉住「不要把人留在已删除的会话上」。
     * @param {{ deletedId?: string | null, currentId?: string | null, candidates?: string[] }} input
     * @returns {{ navigate: boolean, target: "session" | "home" | "none", id?: string }}
     */
    function afterTrashNavigation(input) {
      var deletedId = typeof input?.deletedId === "string" ? input.deletedId : "";
      var currentId = typeof input?.currentId === "string" ? input.currentId : "";
      if (!deletedId || currentId !== deletedId) return { navigate: false, target: "none" };
      var candidates = Array.isArray(input?.candidates) ? input.candidates : [];
      /** @type {any} */
      var id;
      for (let index = 0; index < candidates.length; index += 1) {
        id = candidates[index];
        if (typeof id === "string" && id.length > 0 && id !== deletedId) {
          return { navigate: true, target: "session", id: id };
        }
      }
      return { navigate: true, target: "home" };
    }

    function DeleteSessionMenuItem(/** @type {any} */ props) {
      var menuState =
        typeof props.useMenuOpenState === "function" ? props.useMenuOpenState() : [false, () => {}];
      var closeMenu = menuState[1];
      var onSelect = () => {
        closeMenu(false);
        props.requestDelete({ sessionId: props.sessionId, title: props.displayTitle || null });
      };
      if (typeof MenuItemButton === "function") {
        return h(
          MenuItemButton,
          {
            icon: typeof IconTrash === "function" ? h(IconTrash, { size: 14 }) : undefined,
            danger: true,
            separatorBefore: true,
            onSelect: onSelect,
          },
          props.t("menu.delete"),
        );
      }
      return h(
        "button",
        {
          type: "button",
          onClick: onSelect,
          className: "dsh-sdel-btn dsh-sdel-btn--danger",
          style: { display: "block", width: "100%", textAlign: "left", padding: "6px 12px" },
        },
        props.t("menu.delete"),
      );
    }

    /** 侧栏底部的固定入口（slot: sidebar.footer.action，list，props 带 wide）。 */
    function TrashFooterButton(/** @type {any} */ props) {
      var panelState = useStore(props.panelStore);
      var tickState = useStore(props.tickStore);
      var countState = React.useState(null);
      var count = countState[0];
      var setCount = countState[1];
      const fetchCount = () => {
        props
          .call("list")
          .then((/** @type {any} */ value) => {
            setCount(value?.entries ? value.entries.length : 0);
          })
          .catch(() => {
            // 计数拿不到就退回不带数字的入口，但别让 rejection 无声无息。
            setCount(null);
          });
      };
      React.useEffect(() => {
        fetchCount();
      }, [panelState[0], tickState[0]]);
      React.useEffect(() => {
        const onVisible = () => {
          if (document.visibilityState === "visible") fetchCount();
        };
        document.addEventListener("visibilitychange", onVisible);
        return () => document.removeEventListener("visibilitychange", onVisible);
      }, []);

      var label =
        props.t("footer.trash") + (typeof count === "number" && count > 0 ? ` (${count})` : "");
      return h(
        "button",
        {
          type: "button",
          title: label,
          "aria-label": label,
          onClick: () => props.openPanel(),
          className: "dsh-sdel-footer",
          "data-session-delete-footer": "",
          style: {
            display: "flex",
            alignItems: "center",
            gap: "6px",
            width: props.wide ? "100%" : "32px",
            height: "32px",
            justifyContent: props.wide ? "flex-start" : "center",
            padding: props.wide ? "0 8px" : 0,
            cursor: "pointer",
            fontSize: "12px",
          },
        },
        typeof IconTrash === "function" ? h(IconTrash, { size: 16 }) : h("span", null, "Trash"),
        props.wide ? h("span", null, props.t("footer.trash")) : null,
        typeof count === "number" && count > 0
          ? h(
              "span",
              {
                "data-session-delete-count": "",
                "data-session-delete-count-value": String(count),
                style: {
                  marginLeft: props.wide ? "auto" : 0,
                  minWidth: "16px",
                  padding: "0 4px",
                  borderRadius: "8px",
                  background: T.danger,
                  color: T.dangerText,
                  fontSize: "10px",
                  lineHeight: "16px",
                  textAlign: "center",
                },
              },
              String(count),
            )
          : null,
      );
    }

    /**
     * 删除确认框：会话与「整个工作区」共用一套。
     * 正文三行（标题 / 影响面 / 需要留意的一行）+ 一行级联勾选 + 折叠详情；
     * 默认焦点在「移入回收站」上（回车即生效），Esc 取消，不可删除时焦点回落到「取消」。
     */
    var PANEL_POLL_MS = 5000;

    /**
     * 加载回收站面板的数据。抽出来是为了单测能直接驱动它 —— 面板的加载失败
     * 不许把整个浮层（确认框、toast）一起拖死，这个行为必须在没有浏览器的地方也能验证。
     * @param {(method: string, request?: any) => Promise<any>} call
     * @param {{ setData?: (value: any) => void, setReadOnly?: (value: boolean) => void,
     *   setError?: (value: string | null) => void }} sinks
     * @returns {{ load: () => Promise<any>, loadHealth: () => Promise<void> }}
     */
    function createPanelLoader(call, sinks) {
      var report = (/** @type {any} */ reason) => {
        try {
          sinks.setError?.(errorText(reason));
        } catch (_error) {
          /* 渲染层挂了也不该让 RPC 的 rejection 逃逸成未捕获异常 */
        }
      };
      var load = () =>
        Promise.resolve()
          .then(() => call("list"))
          .then(
            (/** @type {any} */ value) => {
              try {
                sinks.setData?.(value);
              } catch (_error) {}
              return value;
            },
            (/** @type {any} */ reason) => {
              report(reason);
              return null;
            },
          );
      var loadHealth = () =>
        Promise.resolve()
          .then(() => call("health"))
          .then(
            (/** @type {any} */ value) => {
              try {
                sinks.setReadOnly?.(value?.readOnly === true);
              } catch (_error) {}
            },
            () => {
              /* 能力快照拿不到只影响只读横幅，不报错 */
            },
          );
      return { load: load, loadHealth: loadHealth };
    }

    /**
     * 设置页体检结论的缓存（AUD-SD-08）：页面会话内复用，重开设置页不再扫全库。
     */
    function createSettingsCache() {
      return { health: /** @type {any} */ (null), healthAt: 0 };
    }

    /**
     * 设置页加载器。设计目标（ADR 0004 §7）：
     * - 挂载时只拉轻量数据（list / receipts / audit），**绝不**自动跑全库体检；
     * - 体检是用户动作（`scanHealth()`），结果写进缓存供下次打开复用；
     * - 任何一个请求失败都只影响自己那一块，不许把设置页整体打挂。
     * @param {(method: string, request?: any) => Promise<any>} call
     * @param {{ setInfo?: (value: any) => void, setReceipts?: (value: any) => void,
     *   setAudit?: (value: any) => void, setHealth?: (value: any) => void,
     *   setHealthError?: (value: any) => void, setMessage?: (value: string) => void }} sinks
     * @param {{ health: any, healthAt: number }} [cache]
     */
    function createSettingsLoader(call, sinks, cache) {
      var shared = cache || createSettingsCache();
      /**
       * @param {((value: any) => void) | undefined} setter
       * @param {any} value
       */
      var push = (setter, value) => {
        try {
          setter?.(value);
        } catch (_error) {
          /* 渲染层挂了不该让 RPC 的 rejection 逃逸 */
        }
      };
      /**
       * @param {string} method
       * @param {((value: any) => void) | undefined} setter
       * @param {(value: any) => any} pick
       */
      var fetchInto = (method, setter, pick) =>
        Promise.resolve()
          .then(() => call(method))
          .then(
            (/** @type {any} */ value) => {
              push(setter, pick(value));
              return value;
            },
            (/** @type {any} */ reason) => {
              push(sinks.setMessage, errorText(reason));
              return null;
            },
          );

      var load = () => {
        // 先显示上次的体检结论（或 null = 尚未体检），不触发任何扫描。
        push(sinks.setHealth, shared.health);
        return Promise.all([
          fetchInto("list", sinks.setInfo, (/** @type {any} */ value) => value),
          fetchInto(
            "receipts",
            sinks.setReceipts,
            (/** @type {any} */ value) => value?.entries || [],
          ),
          fetchInto("audit", sinks.setAudit, (/** @type {any} */ value) => value?.entries || []),
        ]);
      };

      var scanHealth = () =>
        Promise.resolve()
          .then(() => call("healthScan"))
          .then(
            (/** @type {any} */ value) => {
              shared.health = value;
              shared.healthAt = Date.now();
              push(sinks.setHealth, value);
              push(sinks.setHealthError, null);
              return value;
            },
            (/** @type {any} */ reason) => {
              // 扫描失败只影响体检那一行：把原因放在那里，别抛进 React。
              shared.health = null;
              shared.healthAt = 0;
              push(sinks.setHealth, null);
              push(sinks.setHealthError, errorText(reason));
              return null;
            },
          );

      var invalidate = () => {
        shared.health = null;
        shared.healthAt = 0;
        push(sinks.setHealth, null);
      };

      return { load: load, scanHealth: scanHealth, invalidate: invalidate, cache: shared };
    }

    /**
     * 分批执行批量动作。宿主单次上限是防御性硬上限，界面按 chunkSize 切块；
     * 每块之间让出一帧：进度可见、可中途停止、部分失败不中断其余批次。
     * 抽成纯函数是为了在单测里用假 call 直接验证「>50 条不会被整单拒绝」与
     * 「部分失败被汇总、成功的也不再算失败」。
     * @param {{ ids: string[], kind: "purge" | "restore", call: (method: string, request?: any) => Promise<any>,
     *   chunkSize?: number, onProgress?: (state: any) => void, shouldStop?: () => boolean,
     *   onRestored?: (sessionId: string, options?: { open?: boolean }) => void }} options
     * @returns {Promise<{ kind: string, total: number, done: number, ok: number, failures: any[],
     *   partials: number, stopped: boolean }>}
     */
    async function runBatch(options) {
      var ids = options.ids || [];
      var kind = options.kind === "restore" ? "restore" : "purge";
      var chunkSize = options.chunkSize || BATCH_CHUNK;
      var groups = chunk(ids, chunkSize);
      /** @type {any[]} */
      var failures = [];
      var partials = 0;
      var done = 0;
      var stopped = false;
      const emit = (/** @type {boolean} */ running) => {
        try {
          options.onProgress?.({
            kind: kind,
            running: running,
            done: done,
            total: ids.length,
            failures: failures.slice(),
            partials: partials,
          });
        } catch (_error) {}
      };
      for (let index = 0; index < groups.length; index += 1) {
        if (options.shouldStop?.()) {
          stopped = true;
          break;
        }
        const group = groups[index];
        try {
          const result = await options.call(kind === "purge" ? "purgeMany" : "restoreMany", {
            entryIds: group,
          });
          const results = result?.results || [];
          for (let itemIndex = 0; itemIndex < results.length; itemIndex += 1) {
            const item = results[itemIndex];
            if (!item.ok) failures.push(item);
            else {
              // 条目回来了但引用没全回来：单独计数，批量行里要说出来（AUD-SD-02）。
              if (item.partial === true) partials += 1;
              // N1：批量恢复不逐条导航——宿主 replaceMain 会互相 supersede，
              // 最终停在任意一条还会闪；批量结束后统一交给 onBatchRestoreDone。
              if (kind === "restore" && item.sessionId) {
                options.onRestored?.(item.sessionId, { open: false });
              }
            }
          }
        } catch (reason) {
          for (let groupIndex = 0; groupIndex < group.length; groupIndex += 1) {
            failures.push({ entryId: group[groupIndex], ok: false, error: errorText(reason) });
          }
        }
        done += group.length;
        emit(true);
        // 让出一帧：让「处理中 n/total」和「停止」真的可见、可点。
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      emit(false);
      return {
        kind: kind,
        total: ids.length,
        done: done,
        ok: done - failures.length,
        failures: failures,
        partials: partials,
        stopped: stopped,
      };
    }

    /** 一个浮层里渲染确认框 + 面板 + toast，因为 shell.overlay 是单实例 slot。 */
    function SessionDeleteOverlay(/** @type {any} */ props) {
      return h(
        React.Fragment,
        null,
        h(
          DeleteConfirm,
          Object.assign({}, props, {
            requestStore: props.requestStore,
            prefsStore: props.prefsStore,
            call: props.call,
            onTrashed: props.onTrashed,
            onTrashedMany: props.onTrashedMany,
          }),
        ),
        h(
          TrashPanel,
          Object.assign({}, props, {
            panelStore: props.panelStore,
            call: props.call,
            onPurged: props.onPurged,
            onRestored: props.onRestored,
            onRestoreComplete: props.onRestoreComplete,
            onBatchRestoreDone: props.onBatchRestoreDone,
            tickStore: props.tickStore,
            bump: props.bump,
          }),
        ),
        h(TrashToast, Object.assign({}, props, { toastStore: props.toastStore, call: props.call })),
      );
    }

    /** 单批条目数：既让「处理中 n/total」有节奏，也避免一次 RPC 太久没有反馈。 */
    var BATCH_CHUNK = 20;
    /**
     * 设置分节「已保存」短暂态保留时长（ms）。生产 2500；单测通过 `__test.settingsSaveTiming` 改短
     * （[plugin-conventions §7.2.6]：自动保存也要有可见的保存状态）。
     */
    var SETTINGS_SAVE_TIMING = { resetMs: 2500 };

    /**
     * 等 contextMenus 服务就绪的宽限期（毫秒）。Cordis 的 inject 只有「必须」语义，
     * 没有可选依赖：老宿主永远不会提供这个服务，等下去就等于「会话菜单里没有删除项」。
     * 所以超时就认为没有该服务，退回到旧的 slot 渲染。
     */
    var MENU_FALLBACK = { ms: 1200 };

    /** 菜单图标键：注册到宿主的 contextMenu.icon keyed slot 上。 */
    var TRASH_ICON = "session-delete.trash";

    /** 快捷键命令 id：菜单行的 commandId 必须与它一致，键位提示才会显示。 */
    var COMMAND_DELETE = "session.delete";
    var COMMAND_DELETE_WORKSPACE = "session.deleteWorkspace";

    try {
      if (typeof require.async === "function") {
        require.async("./client.sd-views.js").then(
          (mod) => {
            sdViewsModule = mod;
            sdViews = sdViewsModule({
              React,
              h,
              Dialog,
              SettingRow,
              Disclosure,
              Btn,
              Check,
              Toggle,
              joinList,
              chunkOf: chunk,
              impactLine,
              formatBytes,
              formatTime,
              errorText,
              isPartialFailure,
              trashFailureText,
              restoreNotice,
              restoreFailures,
              T,
              useStore,
              createSettingsLoader,
              createSettingsCache,
              SETTINGS_SAVE_TIMING,
              BATCH_CHUNK,
              PANEL_POLL_MS,
              runBatch,
              createPanelLoader,
            });
            /** @type {any} */ (window).__dshClientChunks = Object.assign(
              /** @type {any} */ (window).__dshClientChunks || {},
              { sdViews: true },
            );
          },
          (error) => {
            /** @type {any} */ (window).__dshClientChunks = Object.assign(
              /** @type {any} */ (window).__dshClientChunks || {},
              { sdViews: String(/** @type {any} */ (error)?.message || error).slice(0, 200) },
            );
          },
        );
      }
    } catch (error) {
      /** @type {any} */ (window).__dshClientChunks = Object.assign(
        /** @type {any} */ (window).__dshClientChunks || {},
        { sdViews: String(/** @type {any} */ (error)?.message || error).slice(0, 200) },
      );
    }

    exports.inject = ["slots", "locale", "connection"];
    exports.apply = function apply(/** @type {any} */ ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh: zh, en: en }), "session-delete: dictionaries");

      /** @type {(key: string, values?: any) => string} */
      var translate;
      var fallbackTranslate = (/** @type {string} */ key) =>
        /** @type {Record<string, string>} */ (zh)[key] || key;
      try {
        translate =
          ctx.locale && typeof ctx.locale.bind === "function"
            ? ctx.locale.bind(NS)
            : fallbackTranslate;
      } catch (_error) {
        translate = fallbackTranslate;
      }

      // 用真实的 :hover / :focus-visible 伪类，避免依赖 React 合成事件与内联样式。
      // 原则：控件外观只调宿主 token；行高与间距对齐设置页（16px 竖向留白、.5px 分隔线）。
      ctx.effect(() => {
        const style = document.createElement("style");
        // 标注归属：便于在 DevTools 里认出这段样式、也方便测试断言插件确实加载了。
        style.setAttribute("data-plugin", "@kangyishuai/dsh-session-delete");
        style.textContent = [
          ".dsh-sdel-btn{background:transparent;color:var(--dsw-alias-label-primary,inherit);border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));transition:background-color 150ms ease,border-color 150ms ease,transform 80ms ease,color 150ms ease;white-space:nowrap;}",
          ".dsh-sdel-btn:hover:enabled{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.16));}",
          ".dsh-sdel-btn:active:enabled{transform:scale(.98);}",
          ".dsh-sdel-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4f7cff);outline-offset:1px;}",
          ".dsh-sdel-btn--danger{color:var(--dsw-alias-state-error-primary,#d9534f);}",
          ".dsh-sdel-btn--danger:hover:enabled{background:var(--dsw-alias-interactive-bg-hover-danger,rgba(217,83,79,.16));}",
          ".dsh-sdel-btn--quiet{border-color:transparent;}",
          ".dsh-sdel-btn--tight{padding:2px 8px;border-radius:6px;font-size:12px;}",
          ".dsh-sdel-footer{background:transparent;color:var(--dsw-alias-label-secondary,GrayText);border:1px solid transparent;border-radius:8px;transition:background-color 150ms ease,color 150ms ease;}",
          ".dsh-sdel-footer:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.16));color:var(--dsw-alias-label-primary,inherit);}",
          ".dsh-sdel-footer:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4f7cff);outline-offset:1px;}",
          ".dsh-sdel-truncate{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;}",
          ".dsh-sdel-panel{display:flex;flex-direction:column;gap:8px;min-height:0;}",
          ".dsh-sdel-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}",
          ".dsh-sdel-list{max-height:min(56vh,520px);overflow-y:auto;border-top:.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));}",
          ".dsh-sdel-row{display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));min-width:0;}",
          ".dsh-sdel-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08));}",
          ".dsh-sdel-row-text{display:flex;flex-direction:column;gap:1px;flex:1 1 auto;min-width:0;}",
          ".dsh-sdel-row-title{font-size:13px;line-height:18px;min-width:0;}",
          ".dsh-sdel-row-meta{color:var(--dsw-alias-label-tertiary,GrayText);font-size:11px;line-height:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}",
          ".dsh-sdel-row-actions{display:flex;gap:6px;flex:none;opacity:0;transition:opacity 120ms ease;}",
          ".dsh-sdel-row:hover .dsh-sdel-row-actions,.dsh-sdel-row:focus-within .dsh-sdel-row-actions,.dsh-sdel-row-actions--open{opacity:1;}",
          ".dsh-sdel-batch{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary,GrayText);}",
          ".dsh-sdel-confirm{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;background:var(--dsw-alias-interactive-bg-hover-danger,rgba(217,83,79,.12));font-size:12px;color:var(--dsw-alias-state-error-primary,#d9534f);}",
          ".dsh-sdel-disclosure{display:flex;align-items:center;gap:6px;background:transparent;border:none;padding:2px 0;cursor:pointer;color:var(--dsw-alias-label-secondary,GrayText);font-size:12px;font-family:inherit;}",
          ".dsh-sdel-disclosure:hover{color:var(--dsw-alias-label-primary,inherit);}",
          ".dsh-sdel-disclosure:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4f7cff);outline-offset:2px;border-radius:4px;}",
          ".dsh-sdel-disclosure-meta{margin-left:auto;color:var(--dsw-alias-label-tertiary,GrayText);}",
          ".dsh-sdel-settings{display:flex;flex-direction:column;width:100%;}",
          ".dsh-sdel-group{color:var(--dsw-alias-label-secondary,GrayText);font-size:12px;font-weight:600;padding:20px 0 4px;}",
          ".dsh-sdel-setting-row{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));}",
          ".dsh-sdel-setting-row--stack{display:block;}",
          ".dsh-sdel-setting-text{min-width:0;flex:1;}",
          ".dsh-sdel-setting-title{color:var(--dsw-alias-label-primary,inherit);font-size:14px;line-height:22px;}",
          ".dsh-sdel-setting-desc{color:var(--dsw-alias-label-tertiary,GrayText);font-size:12px;line-height:18px;margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
          ".dsh-sdel-setting-action{display:flex;align-items:center;gap:8px;flex:none;}",
        ].join("\n");
        document.head.appendChild(style);
        return () => style.remove();
      }, "session-delete: styles");

      var requestStore = createStore(null);
      var panelStore = createStore(false);
      var toastStore = createStore(null);
      var tickStore = createStore(0);
      var prefsStore = createStore(null);

      /**
       * 调宿主 sessionDelete 的 Remote 方法。走 /api 的普通 RPC 通道：
       * 无构建插件没有 typert 生成的客户端产物，不能用 ctx.reflect.get。
       * @param {string} method
       * @param {any} [request]
       * @returns {Promise<any>}
       */
      function call(method, request) {
        var rpc = ctx.connection?.rpc;
        if (!rpc || typeof rpc.call !== "function") {
          return Promise.reject(new Error("session-delete: no connection to the host"));
        }
        var payload = request === undefined ? { args: {} } : { args: { request: request } };
        return Promise.resolve(rpc.call("/api", `sessionDelete/${method}`, payload)).then(
          (/** @type {any} */ result) => {
            if (!result || typeof result !== "object") return result;
            if (result.ok === false) {
              const error = /** @type {any} */ (
                new Error(result.error?.message || "host rejected the call")
              );
              error.code = result.error?.code;
              throw error;
            }
            return "value" in result ? result.value : result;
          },
        );
      }

      /** 偏好只加载一次：确认框与设置页共享同一份快照。 */
      var loadPrefs = () => {
        call("getPrefs")
          .then((/** @type {any} */ value) => {
            prefsStore.set(value || { cascadeChildren: false });
          })
          .catch(() => {
            prefsStore.set({ cascadeChildren: false });
          });
      };
      loadPrefs();

      // 宿主列表 = persistence ∪ live：刷新会把宿主内存里还没释放的会话折回来。
      // 所以删掉的 id 要记住，并在每次 refresh 后重放移除事件（参考实现同款做法）。
      const retired = new Set();
      const hostSessions = () => {
        try {
          return ctx.get ? ctx.get("sessions") : undefined;
        } catch (_error) {
          return undefined;
        }
      };
      const refreshRows = async (/** @type {any} */ retireId) => {
        if (retireId) retired.add(retireId);
        const sessions = hostSessions();
        if (!sessions) return;
        try {
          await sessions.refresh?.();
        } catch (_error) {
          /* 刷新失败不影响已经完成的删除 */
        }
        retired.forEach((id) => {
          try {
            sessions.handleSessionRemoved?.(id);
          } catch (_error) {
            /* 旧版本没有该通道时忽略 */
          }
        });
      };

      /**
       * 宿主的界面导航服务（Client 半的 `uiWorkspace`）。
       * 不是公开契约，所以按「有就用、没有就降级」处理，绝不因为缺它抛错。
       */
      const uiWorkspace = () => {
        try {
          return ctx.get ? ctx.get("uiWorkspace") : undefined;
        } catch (_error) {
          return undefined;
        }
      };

      /** 当前列表里第一个可切换的会话 id（用于删除当前会话后自动跳走）。 */
      const availableSessionIds = () => {
        const sessions = hostSessions();
        const list = sessions?.list?.getSnapshot?.();
        if (!list) return [];
        const ids = Array.isArray(list.ids) ? list.ids : Object.keys(list.byId || {});
        /** @type {string[]} */
        const out = [];
        for (let index = 0; index < ids.length; index += 1) {
          const id = String(ids[index]);
          if (retired.has(id)) continue;
          out.push(id);
        }
        return out;
      };

      /**
       * 重新把视图绑到某个会话上（USIM-U2-05 / USIM-U3-02 ②）。
       *
       * 删除时宿主客户端会 dispose 这个会话的作用域；恢复/删除之后光刷新列表**不会**
       * 重建主视图的绑定，页面就停在「会话不可用」上（要切走再切回才好）。
       * `uiWorkspace.openSession` 是「选中会话并显示它的对话」这一条正式导航动作，
       * 会重新 retain 一份引用，正好补上这一步。
       * @param {string} sessionId
       * @returns {boolean}
       */
      const reopenSession = (sessionId) => {
        if (typeof sessionId !== "string" || sessionId.length === 0) return false;
        const workspace = uiWorkspace();
        if (workspace && typeof workspace.openSession === "function") {
          try {
            workspace.openSession(sessionId);
            return true;
          } catch (error) {
            ctx.logger?.warn?.(
              `session-delete: openSession failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        // 退化路径：至少把投影缓存刷一遍，标题与消息不至于停在旧值。
        try {
          const sessions = hostSessions();
          void sessions?.refreshProjections?.(sessionId);
        } catch (_error) {
          /* 老宿主没有该通道时忽略 */
        }
        return false;
      };

      /**
       * 删除的是当前正在看的会话时，别把人留在「已删除的会话」页上（USIM-U2-05）：
       * 切到下一个可用会话，没有就回新会话页。
       * @param {string | null | undefined} deletedId
       * @param {string | null} workspaceId
       */
      const leaveDeletedSessionView = (deletedId, workspaceId) => {
        if (typeof deletedId !== "string" || deletedId.length === 0) return false;
        const decision = afterTrashNavigation({
          deletedId: deletedId,
          currentId: deletedId,
          candidates: availableSessionIds(),
        });
        if (!decision.navigate) return false;
        const workspace = uiWorkspace();
        if (decision.target === "session" && decision.id) {
          if (reopenSession(decision.id)) return true;
        }
        if (workspace && typeof workspace.startSession === "function") {
          try {
            // 带上原工作区：否则宿主可能落到「选择一个工作区开始」的空态。
            if (typeof workspaceId === "string" && workspaceId.length > 0) {
              workspace.startSession(workspaceId);
            } else {
              workspace.startSession();
            }
            return true;
          } catch (error) {
            ctx.logger?.warn?.(
              `session-delete: startSession failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        // 宿主没有导航服务：至少让列表重算，README 里写明需要手动切换。
        void refreshRows(undefined);
        return false;
      };
      // 快捷键只做「打开回收站」这种非破坏性动作；删除始终需要菜单 + 确认框。
      window.addEventListener("keydown", (/** @type {any} */ event) => {
        if (!(event.metaKey || event.ctrlKey) || !event.altKey) return;
        if (event.key !== "t" && event.key !== "T") return;
        const target = /** @type {any} */ (event.target);
        const tag = target?.tagName ? String(target.tagName).toLowerCase() : "";
        if (tag === "input" || tag === "textarea" || target?.isContentEditable) return;
        event.preventDefault();
        panelStore.set(true);
      });

      const onTrashed = (/** @type {any} */ result) => {
        const deletedId = typeof result?.sessionId === "string" ? result.sessionId : null;
        // 优先用打开确认框时记下的判断（宿主删完就把行摘了），老路径再退回实时判断。
        const wasCurrent =
          result?.wasCurrent === true || (Boolean(deletedId) && currentSession()?.id === deletedId);
        toastStore.set({
          entryId: result?.entryId ?? null,
          title: result?.title || null,
          // 删除当前会话时把「还能恢复」说在明处（USIM-U2-05）。
          text: wasCurrent ? translate("toast.trashedCurrent") : undefined,
        });
        void refreshRows(deletedId ?? undefined).then(() => {
          tickStore.set(tickStore.getSnapshot() + 1);
          if (wasCurrent) leaveDeletedSessionView(deletedId, result?.workspaceId ?? null);
        });
      };
      /**
       * 工作区批量的收尾：逐条结果汇总成一句 toast，并把删掉的 id 记进 retired，
       * 让下一次 refreshRows 重放移除事件（否则刷新会把 live 会话折回来）。
       * @param {any} result
       */
      const onTrashedMany = (result) => {
        var ok = 0;
        var total = 0;
        const current = currentSession();
        /** @type {string | null} */
        var currentDeleted = null;
        if (result && Array.isArray(result.results)) {
          total = result.results.length;
          for (let index = 0; index < total; index += 1) {
            const item = result.results[index];
            if (!item.ok) continue;
            ok += 1;
            if (item.sessionId) {
              retired.add(String(item.sessionId));
              if (current?.id === item.sessionId) currentDeleted = String(item.sessionId);
            }
          }
        }
        toastStore.set({ text: translate("toast.workspace.done", { ok: ok, total: total }) });
        void refreshRows(undefined).then(() => {
          tickStore.set(tickStore.getSnapshot() + 1);
          if (currentDeleted) leaveDeletedSessionView(currentDeleted, null);
        });
      };

      /** 当前会话（主视图持有的那一条）。快捷键的语义就是「这个会话」。 */
      const currentSession = () => {
        try {
          const sessions = ctx.get ? ctx.get("sessions") : undefined;
          const list = sessions?.list?.getSnapshot?.();
          if (!list?.byId) return undefined;
          const ids = Array.isArray(list.ids) ? list.ids : Object.keys(list.byId);
          for (let index = 0; index < ids.length; index += 1) {
            const row = list.byId[ids[index]];
            if ((row?.retainedBy?.mainView ?? 0) > 0) return row;
          }
        } catch (_error) {
          return undefined;
        }
        return undefined;
      };

      /** 当前会话所属的工作区（工作区记账里包含它，或路径与它的 cwd 相同）。 */
      const currentWorkspace = () => {
        var row = currentSession();
        if (!row) return undefined;
        try {
          const workspaces = ctx.get ? ctx.get("workspaces") : undefined;
          const snapshot = workspaces?.list?.getSnapshot?.();
          const items = snapshot?.items || [];
          for (let index = 0; index < items.length; index += 1) {
            const item = items[index];
            if (Array.isArray(item.sessionIds) && item.sessionIds.includes(row.id)) return item;
          }
          for (let cursor = 0; cursor < items.length; cursor += 1) {
            if (typeof row.cwd === "string" && items[cursor].path === row.cwd) return items[cursor];
          }
        } catch (_error) {
          return undefined;
        }
        return undefined;
      };

      // 外部变更（agent 工具、另一个窗口、CLI）不会通知本页面，
      // 定期拉一次会话列表；页面重新可见时也立刻拉一次。
      ctx.effect(() => {
        const pull = () => {
          if (document.visibilityState === "visible") {
            void refreshRows(undefined);
            // 回收站条目也可能被 agent 工具/另一个窗口改变，顺带刷新页脚计数
            tickStore.set(tickStore.getSnapshot() + 1);
          }
        };
        const timer = setInterval(pull, 10_000);
        document.addEventListener("visibilitychange", pull);
        return () => {
          clearInterval(timer);
          document.removeEventListener("visibilitychange", pull);
        };
      }, "session-delete: poll external session removals");

      const onPurged = (/** @type {any} */ sessionId) => {
        void refreshRows(sessionId || undefined);
      };
      /**
       * 恢复后的列表收尾。
       * @param {any} sessionId
       * @param {{ open?: boolean }} [options] open=false 用于批量恢复：只刷新，不逐条导航（N1）
       */
      const onRestored = (sessionId, options = {}) => {
        if (sessionId) retired.delete(sessionId);
        // 恢复是「把会话还给我」：列表刷新之外还必须重建主视图绑定，
        // 否则当前视图停在「会话不可用」上（USIM-U3-02 ②）。
        void refreshRows(undefined).then(() => {
          if (options.open === false) return;
          reopenSession(typeof sessionId === "string" ? sessionId : "");
        });
      };

      /** 恢复成功的收尾：关框 + 说一句 + 重新打开会话（USIM-U2-17）。 */
      const onRestoreComplete = (/** @type {any} */ result) => {
        panelStore.set(false);
        toastStore.set({ text: translate("toast.restored") });
        onRestored(result?.sessionId, { open: true });
      };

      /** 批量恢复全绿的收尾：关框 + 汇总 toast，只刷新一次、不逐条导航（N1）。 */
      const onBatchRestoreDone = (/** @type {any} */ summary) => {
        panelStore.set(false);
        var ok = summary && typeof summary.ok === "number" ? summary.ok : 0;
        toastStore.set({ text: translate("toast.restoredMany", { n: ok }) });
        void refreshRows(undefined);
        tickStore.set(tickStore.getSnapshot() + 1);
      };

      /**
       * 菜单：优先走官方的 contextMenus 贡献。
       * 好处有三点：能参与官方排序（不再是「兼容位置」的附加行）、能显示快捷键、
       * 工作区「…」菜单也有正式入口。拿不到服务（老宿主）时退回旧 slot，功能不减。
       */
      const openSessionConfirm = (/** @type {any} */ sessionId, /** @type {any} */ title) => {
        // 打开确认框这一刻的「当前会话 / 当前工作区」必须记下来：
        // 删除成功后宿主会把这一行从列表里摘掉，事后再问「删的是当前会话吗」就问不到了。
        requestStore.set({
          sessionId: sessionId,
          title: title || null,
          currentId: currentSession()?.id ?? null,
          workspaceId: currentWorkspace()?.id ?? null,
        });
      };
      const openWorkspaceConfirm = (/** @type {any} */ workspaceId, /** @type {any} */ title) => {
        requestStore.set({ workspaceId: String(workspaceId), title: title || null });
      };

      /** @param {any} contextMenus */
      const installMenuContributions = (contextMenus) => {
        if (!contextMenus || typeof contextMenus.register !== "function") return false;
        try {
          ctx.effect(
            () =>
              contextMenus.register({
                id: COMMAND_DELETE,
                target: "session",
                order: 560,
                resolve: (/** @type {any} */ target) => [
                  {
                    id: "delete",
                    label: translate("menu.delete"),
                    danger: true,
                    separatorBefore: true,
                    ...(typeof IconTrash === "function" ? { icon: { key: TRASH_ICON } } : {}),
                    commandId: COMMAND_DELETE,
                    run: () => openSessionConfirm(target.sessionId, target.displayTitle),
                  },
                ],
              }),
            "session-delete: session menu action",
          );
          ctx.effect(
            () =>
              contextMenus.register({
                id: COMMAND_DELETE_WORKSPACE,
                target: "workspace",
                order: 250,
                resolve: (/** @type {any} */ target) => [
                  {
                    id: "delete-workspace-sessions",
                    label: translate("menu.workspaceTrash"),
                    danger: true,
                    separatorBefore: true,
                    ...(typeof IconTrash === "function" ? { icon: { key: TRASH_ICON } } : {}),
                    commandId: COMMAND_DELETE_WORKSPACE,
                    run: () => openWorkspaceConfirm(target.workspaceId, target.displayTitle),
                  },
                ],
              }),
            "session-delete: workspace menu action",
          );
          if (typeof IconTrash === "function") {
            try {
              ctx.effect(
                () =>
                  ctx.slots.inject("contextMenu.icon", () =>
                    ctx.slots.register(
                      { name: "contextMenu.icon", key: TRASH_ICON },
                      function TrashMenuIcon() {
                        return h(IconTrash, { size: 14 });
                      },
                    ),
                  ),
                "session-delete: menu icon",
              );
            } catch (_error) {
              /* 图标 slot 不存在时菜单仍然可用（宿主的 icon key 匹配不到就不画） */
            }
          }
          return true;
        } catch (error) {
          ctx.logger?.warn?.(
            `session-delete: cannot register menu contributions: ${errorText(error)}`,
          );
          return false;
        }
      };

      /** @returns {any} ctx.effect 的释放函数（contextMenus 迟到时用它撤掉旧 slot，避免两行）。 */
      const registerLegacyMenuItem = () =>
        ctx.effect(
          () =>
            ctx.slots.inject("sidebar.workspaces.session.menu.item", () =>
              ctx.slots.register(
                {
                  name: "sidebar.workspaces.session.menu.item",
                  id: "session-delete",
                  order: 420,
                  locale: NS,
                  inject: () => ({
                    requestDelete: (/** @type {any} */ request) => {
                      requestStore.set(request);
                    },
                  }),
                },
                DeleteSessionMenuItem,
              ),
            ),
          "session-delete: session menu item (legacy slot)",
        );

      /**
       * 快捷键：删除「当前会话」与「当前工作区的全部会话」。
       * 注册整体包 try/catch —— 与本机已有的自定义键位冲突时宿主会抛错，
       * 那种情况下只失去快捷键，菜单与确认框照常工作。
       * @param {any} shortcuts
       */
      const installShortcuts = (shortcuts) => {
        if (!shortcuts || typeof shortcuts.register !== "function") return;
        const register = (/** @type {any} */ command) => {
          try {
            ctx.effect(() => shortcuts.register(command), `session-delete: shortcut ${command.id}`);
          } catch (error) {
            ctx.logger?.warn?.(
              `session-delete: shortcut ${command.id} unavailable: ${errorText(error)}`,
            );
          }
        };
        const busy = () =>
          requestStore.getSnapshot()
            ? { status: "blocked", reason: translate("shortcut.busy") }
            : null;
        register({
          id: COMMAND_DELETE,
          label: () => translate("shortcut.delete"),
          aliases: ["delete session", "remove session", "删除会话"],
          // Linux（桌面与 Web）都不声明默认值：宿主把「修饰键 + Backspace」列为保留组合，
          // 声明了 register() 会抛错，整条快捷键就没了。用户在设置里可以自己绑。
          defaults: {
            "desktop:macos": { code: "Backspace", modifiers: ["primary", "alt"] },
            "desktop:windows": { code: "Backspace", modifiers: ["primary", "alt"] },
            "web:macos": { code: "Backspace", modifiers: ["primary", "alt"] },
            "web:windows": { code: "Backspace", modifiers: ["primary", "alt"] },
          },
          // 编辑区也放行：⌘⌥⌫ 不是 macOS/Windows 的文本编辑键（那些是 ⌘⌫ / ⌥⌫ / ⌘⌃⌫），
          // 而 composer 几乎总是持有焦点，只允许 page 会让快捷键实际上按不出来。
          // 终端排除在外：那里的删除键有更强的本地语义。
          regions: ["page", "editable"],
          modals: [],
          resolve: () => {
            const blockedNow = busy();
            if (blockedNow) return blockedNow;
            const row = currentSession();
            if (!row) return { status: "blocked", reason: translate("shortcut.noSession") };
            return {
              status: "handled",
              run: () => openSessionConfirm(row.id, row.displayTitle),
            };
          },
        });
        // 工作区级清空没有默认键位：误触代价太大，键位留给用户在设置里自己绑。
        register({
          id: COMMAND_DELETE_WORKSPACE,
          label: () => translate("shortcut.workspace"),
          aliases: ["delete workspace sessions", "清空工作区会话"],
          defaults: {},
          regions: ["page"],
          modals: [],
          resolve: () => {
            const blockedNow = busy();
            if (blockedNow) return blockedNow;
            const workspace = currentWorkspace();
            if (!workspace) return { status: "blocked", reason: translate("shortcut.noSession") };
            return {
              status: "handled",
              run: () => openWorkspaceConfirm(workspace.workspaceId, workspace.title),
            };
          },
        });
      };

      // 两个服务都可能比插件晚就绪：用 ctx.inject 延迟，缺任何一个都不影响插件本身加载。
      // ctx.inject 只有「必须」语义，所以再加一个宽限期兜底：超时就认定宿主没有
      // contextMenus，直接上旧的会话菜单 slot（否则老宿主上「删除会话」入口会整个消失）。
      let menusInstalled = false;
      /** @type {any} */
      let legacyDispose = null;
      const ensureLegacyMenu = () => {
        if (menusInstalled || legacyDispose) return;
        legacyDispose = registerLegacyMenuItem();
      };
      try {
        if (typeof ctx.inject === "function") {
          ctx.inject(["contextMenus"], (/** @type {any} */ scoped) => {
            const service = scoped?.contextMenus ?? (ctx.get ? ctx.get("contextMenus") : undefined);
            if (installMenuContributions(service)) {
              menusInstalled = true;
              if (legacyDispose) {
                legacyDispose();
                legacyDispose = null;
              }
            } else {
              ensureLegacyMenu();
            }
          });
          ctx.inject(["shortcuts"], (/** @type {any} */ scoped) => {
            installShortcuts(scoped?.shortcuts ?? (ctx.get ? ctx.get("shortcuts") : undefined));
          });
          const timer = setTimeout(ensureLegacyMenu, MENU_FALLBACK.ms);
          ctx.effect(() => () => clearTimeout(timer), "session-delete: menu fallback timer");
        } else {
          const menus = ctx.get ? ctx.get("contextMenus") : undefined;
          if (installMenuContributions(menus)) menusInstalled = true;
          else ensureLegacyMenu();
          installShortcuts(ctx.get ? ctx.get("shortcuts") : undefined);
        }
      } catch (error) {
        ctx.logger?.warn?.(
          `session-delete: menu/shortcut setup failed, falling back: ${errorText(error)}`,
        );
        ensureLegacyMenu();
      }

      // 回收站入口固定在侧栏页脚，不出现在每个会话的「…」菜单里。
      ctx.effect(
        () =>
          ctx.slots.inject("sidebar.footer.action", () =>
            ctx.slots.register(
              {
                name: "sidebar.footer.action",
                id: "session-delete-trash",
                order: 100,
                locale: NS,
                inject: () => ({
                  panelStore: panelStore,
                  tickStore: tickStore,
                  call: call,
                  openPanel: () => {
                    panelStore.set(true);
                  },
                }),
              },
              TrashFooterButton,
            ),
          ),
        "session-delete: sidebar footer trash entry",
      );

      // 设置页分节：偏好 + 回收站概览 + 维护（体检/回执/审计）。
      // 宿主没有 settings.section 的版本会静默跳过，不影响主流程。
      try {
        ctx.effect(
          () =>
            ctx.slots.inject("settings.section", () =>
              ctx.slots.register(
                {
                  name: "settings.section",
                  id: "session-delete",
                  order: 90,
                  label: () => translate("settings.nav"),
                  locale: NS,
                  inject: () => ({
                    prefsStore: prefsStore,
                    panelStore: panelStore,
                    call: call,
                  }),
                },
                SettingsSection,
              ),
            ),
          "session-delete: settings section",
        );
      } catch (error) {
        ctx.logger?.warn?.(`session-delete: settings section unavailable: ${errorText(error)}`);
      }

      ctx.effect(
        () =>
          ctx.slots.inject("shell.overlay", () =>
            ctx.slots.register(
              { name: "shell.overlay", id: "session-delete", locale: NS },
              function OverlayHost(/** @type {any} */ props) {
                return h(
                  SessionDeleteOverlay,
                  Object.assign({}, props, {
                    requestStore: requestStore,
                    panelStore: panelStore,
                    prefsStore: prefsStore,
                    toastStore: toastStore,
                    call: call,
                    onTrashed: onTrashed,
                    onTrashedMany: onTrashedMany,
                    onPurged: onPurged,
                    onRestored: onRestored,
                    onRestoreComplete: onRestoreComplete,
                    onBatchRestoreDone: onBatchRestoreDone,
                    tickStore: tickStore,
                    bump: () => tickStore.set(tickStore.getSnapshot() + 1),
                  }),
                );
              },
            ),
          ),
        "session-delete: overlay (confirm + panel + toast)",
      );
    };

    // 供 node:vm 单测读取的内部出口（非枚举，不影响运行时）。
    Object.defineProperty(exports, "__test", {
      value: Object.freeze({
        tokens: T,
        chunk: chunk,
        joinList: joinList,
        impactLine: impactLine,
        batchChunk: BATCH_CHUNK,
        // 单测把「已保存」短暂态改短，避免真等 2.5s（生产值不变）。
        settingsSaveTiming: SETTINGS_SAVE_TIMING,
        menuFallback: MENU_FALLBACK,
        createPanelLoader: createPanelLoader,
        createSettingsLoader: createSettingsLoader,
        createSettingsCache: createSettingsCache,
        trashFailureText: trashFailureText,
        restoreNotice: restoreNotice,
        restoreFailures: restoreFailures,
        restoreDetailText: restoreDetailText,
        afterTrashNavigation: afterTrashNavigation,
        isPartialFailure: isPartialFailure,
        runBatch: runBatch,
        panelPollMs: PANEL_POLL_MS,
        // 词典也暴露出来：单测要比对「内联词典 / locale/*.json」的键集，防止两处漂移。
        zh: zh,
        en: en,
      }),
    });

    /**
     * @param {any} [props]
     * @param {any} [extra]
     * @returns {any}
     */
    function TrashPanel(props, extra) {
      const views = sdViews;
      if (views === null) return null;
      return extra === undefined ? views.TrashPanel(props) : views.TrashPanel(props, extra);
    }
    /**
     * @param {any} [props]
     * @param {any} [extra]
     * @returns {any}
     */
    function SettingsSection(props, extra) {
      const views = sdViews;
      if (views === null) return null;
      return extra === undefined
        ? views.SettingsSection(props)
        : views.SettingsSection(props, extra);
    }
    /**
     * @param {any} [props]
     * @param {any} [extra]
     * @returns {any}
     */
    function TrashToast(props, extra) {
      const views = sdViews;
      if (views === null) return null;
      return extra === undefined ? views.TrashToast(props) : views.TrashToast(props, extra);
    }

    /**
     * @param {any} [props]
     * @param {any} [extra]
     * @returns {any}
     */
    function DeleteConfirm(props, extra) {
      const views = sdViews;
      if (views === null) return null;
      return extra === undefined ? views.DeleteConfirm(props) : views.DeleteConfirm(props, extra);
    }

    return module.exports;
  },
});
