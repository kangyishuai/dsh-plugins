// @ts-check
// client 半的**回溯 UI 组件**（chunk）：确认浮层 / 候选列表 / 对话框 / toast / 抽屉四个页签 /
// 设置分节 / 会话头部入口。
//
// 为什么独立成文件（ADR 0030 Stage 5c，session-rewind）：这些组件占 client.js 1,704 行，
// 且只依赖 props 与「纯函数层」（格式化 / 归一化）。方法沿用 projects / advisor：
// 工厂 + 依赖注入，client 侧惰性挂载。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-session-rewind/client.rewind-views.js",
  factory() {
    /**
     * @param {Record<string, any>} deps 模块级工具（见 client.js 的调用点）
     * @returns {Record<string, Function>}
     */
    return function createRewindViews(deps) {
      var React = deps.React;
      var h = deps.h;

      /** 设置分节的数据依赖由 client 在 apply 时注入（chunk 不持有它）。 */
      var DRAWER_TABS = deps.DRAWER_TABS;
      var EMPTY_ASYNC_STATUS = deps.EMPTY_ASYNC_STATUS;
      var fileModeState = deps.fileModeState;
      var FOCUSABLE_SELECTOR = deps.FOCUSABLE_SELECTOR;
      var focusWrapIndex = deps.focusWrapIndex;
      var formatBytes = deps.formatBytes;
      var formatCount = deps.formatCount;
      var formatDateTime = deps.formatDateTime;
      var Fragment = deps.Fragment;
      var ghostCutKey = deps.ghostCutKey;
      var healthCheckDetail = deps.healthCheckDetail;
      var healthCheckLabel = deps.healthCheckLabel;
      var modeLabelKey = deps.modeLabelKey;
      var PAGE_SIZE_MAX = deps.PAGE_SIZE_MAX;
      var PAGE_SIZE_MIN = deps.PAGE_SIZE_MIN;
      var pickOverlayFocusTarget = deps.pickOverlayFocusTarget;
      var recoverableHintKeys = deps.recoverableHintKeys;
      var relativeOf = deps.relativeOf;
      var skippedReasonSummary = deps.skippedReasonSummary;
      var Tooltip = deps.Tooltip;
      var useStore = deps.useStore;
      function Btn(/** @type {any} */ props) {
        let className = props.primary ? "dsh-srw-btn dsh-srw-btn-primary" : "dsh-srw-btn";
        if (props.small) className += " dsh-srw-btn-sm";
        return h(
          "button",
          {
            type: "button",
            className: className,
            disabled: props.disabled,
            onClick: props.onClick,
            title: props.title,
            // AUD-REW-07：宿主的 [data-modal-autofocus] 约定（本插件的浮层自管焦点）。
            "data-modal-autofocus": props.autofocus === true ? "" : undefined,
          },
          props.children,
        );
      }

      /** 行内文字按钮（复制 / 展开 / 放回输入框这类非主要动作）。 */
      function LinkBtn(/** @type {any} */ props) {
        return h(
          "button",
          {
            type: "button",
            className: "dsh-srw-link",
            disabled: props.disabled,
            onClick: props.onClick,
            title: props.title,
          },
          props.children,
        );
      }

      /** 时间文案（相对时间；抽屉里用绝对时间更直观）。 */
      function relativeText(/** @type {any} */ t, /** @type {any} */ time) {
        const relative = relativeOf(time, Date.now());
        return t(relative.key, relative.params);
      }

      /** 单选：回退范围（仅对话 / 对话+文件）。文件不可用时禁用并给出原因。 */
      function ModePicker(/** @type {any} */ props) {
        const t = props.t;
        const mode = props.mode;
        const fileState = props.fileState;
        const onChange = props.onChange;

        function option(
          /** @type {any} */ value,
          /** @type {any} */ labelKey,
          /** @type {any} */ hintKey,
          /** @type {any} */ disabled,
          /** @type {any} */ reasonKey,
          /** @type {any} */ reasonParams,
        ) {
          const active = mode === value;
          return h(
            "label",
            {
              key: value,
              className: "dsh-srw-option",
              "data-active": active ? "true" : undefined,
              "data-disabled": disabled ? "true" : undefined,
            },
            h("input", {
              type: "radio",
              name: "dsh-srw-mode",
              value: value,
              checked: active,
              disabled: disabled,
              onChange: () => {
                if (!disabled) onChange(value);
              },
            }),
            h(
              "span",
              { className: "dsh-srw-option-body" },
              h("span", { className: "dsh-srw-option-label" }, t(labelKey)),
              h("span", { className: "dsh-srw-option-hint" }, t(hintKey)),
              disabled && reasonKey
                ? h(
                    "span",
                    { className: "dsh-srw-option-reason" },
                    t(reasonKey, reasonParams || {}),
                  )
                : null,
            ),
          );
        }

        return h(
          "div",
          { className: "dsh-srw-group" },
          h("div", { className: "dsh-srw-group-title" }, t("confirm.modeTitle")),
          option("chat", "confirm.modeChat", "confirm.modeChatHint", false, null, null),
          option(
            "both",
            "confirm.modeBoth",
            "confirm.modeBothHint",
            !fileState.available,
            fileState.reasonKey,
            fileState.reasonParams,
          ),
        );
      }

      /** 文件影响摘要：还原/回收站数量 + 前 5 个路径（可展开全部）。 */
      function FileSummary(/** @type {any} */ props) {
        const t = props.t;
        const files = props.files;
        const expanded = props.expanded;
        const onToggle = props.onToggle;
        /** @type {any[]} */
        const entries = [];
        for (let i = 0; i < files.restore.length; i += 1) {
          entries.push({
            kind: "restore",
            path: files.restore[i].path,
            bytes: files.restore[i].bytes,
            reason: "",
          });
        }
        for (let j = 0; j < files.trash.length; j += 1) {
          entries.push({
            kind: "trash",
            path: files.trash[j].path,
            bytes: files.trash[j].bytes,
            reason: "",
          });
        }
        for (let k = 0; k < files.skipped.length; k += 1) {
          entries.push({
            kind: "skipped",
            path: files.skipped[k].path,
            bytes: files.skipped[k].bytes,
            reason: files.skipped[k].reason,
          });
        }
        let deletedCount = 0;
        for (let i = 0; i < files.restore.length; i += 1) {
          if (files.restore[i].deleted === true) deletedCount += 1;
        }
        const visible = expanded ? entries : entries.slice(0, 5);
        const rows = visible.map((/** @type {any} */ entry) =>
          h(
            "div",
            {
              key: `${entry.kind}:${entry.path}`,
              className: "dsh-srw-path",
              "data-kind": entry.kind,
            },
            h("span", { className: "dsh-srw-path-name", title: entry.path }, entry.path),
            entry.reason ? h("span", { className: "dsh-srw-path-reason" }, entry.reason) : null,
            h("span", { className: "dsh-srw-path-bytes" }, formatBytes(entry.bytes)),
          ),
        );
        const more =
          entries.length > 5
            ? h(
                LinkBtn,
                { onClick: onToggle },
                expanded ? t("confirm.pathsLess") : t("confirm.pathsMore", { n: entries.length }),
              )
            : null;
        return h(
          "div",
          { className: "dsh-srw-files" },
          h(
            "div",
            { className: "dsh-srw-files-title" },
            t("confirm.fileSummary", {
              restored: files.restore.length,
              trashed: files.trash.length,
            }),
          ),
          deletedCount > 0
            ? h(
                "div",
                {
                  className: "dsh-srw-dim dsh-srw-deleted",
                  "data-srw-deleted": String(deletedCount),
                },
                t("confirm.restoreDeleted", { n: deletedCount }),
              )
            : null,
          h("div", { className: "dsh-srw-paths" }, rows),
          more,
          files.skipped.length > 0
            ? h(
                "div",
                {
                  className: "dsh-srw-dim dsh-srw-skipped",
                  "data-srw-skipped": String(files.skipped.length),
                },
                h("div", null, t("confirm.skipped", { n: files.skipped.length })),
                skippedReasonSummary(files).map((/** @type {any} */ item) =>
                  h(
                    "div",
                    {
                      key: `skip:${item.reason}`,
                      className: "dsh-srw-skip-reason",
                      "data-reason": item.reason,
                    },
                    t("confirm.skippedReasonLine", { reason: t(item.key), n: item.count }),
                  ),
                ),
              )
            : null,
        );
      }

      /** 冲突 / 失败路径列表（最多 5 条）。 */
      function PathList(/** @type {any} */ props) {
        const paths = Array.isArray(props.paths) ? props.paths.slice(0, 5) : [];
        if (paths.length === 0) return null;
        return h(
          "div",
          { className: "dsh-srw-paths dsh-srw-paths-error" },
          paths.map((/** @type {any} */ path) =>
            h(
              "div",
              { key: String(path), className: "dsh-srw-path", "data-kind": "conflict" },
              h("span", { className: "dsh-srw-path-name" }, String(path)),
            ),
          ),
        );
      }

      /** 确认框主体：目标消息 + 影响面预览 + 模式 + 文件摘要 + 警告 + busy/错误。 */
      function ConfirmBody(/** @type {any} */ props) {
        const state = props.state;
        const api = props.api;
        const t = props.t;
        const target = state.target || {};
        const preview = state.preview;
        /** @type {any[]} */
        const blocks = [];

        blocks.push(
          h(
            "div",
            { key: "target", className: "dsh-srw-target" },
            h("span", { className: "dsh-srw-preview" }, target.preview || target.text || ""),
            h("span", { className: "dsh-srw-time" }, relativeText(t, target.time)),
          ),
        );

        if (state.previewLoading) {
          blocks.push(
            h("div", { key: "pl", className: "dsh-srw-dim" }, t("dialog.previewLoading")),
          );
        } else if (state.previewErrorKey) {
          blocks.push(
            h(
              "div",
              { key: "pe", className: "dsh-srw-error" },
              t("dialog.previewFailed", {
                message: t(state.previewErrorKey, state.previewErrorParams || {}),
              }),
            ),
          );
        } else if (!preview) {
          blocks.push(
            h("div", { key: "pu", className: "dsh-srw-dim" }, t("dialog.previewUnavailable")),
          );
        } else {
          blocks.push(
            h(
              "div",
              { key: "sum", className: "dsh-srw-summary" },
              t("confirm.summary", {
                n: preview.chat.removedCount,
                messages: preview.chat.removedMessageCount,
                tokens: formatCount(preview.chat.tokens),
              }),
            ),
          );
          if (preview.chat.crossesOpenToolCall) {
            blocks.push(
              h("div", { key: "tool", className: "dsh-srw-warn" }, t("confirm.openToolCall")),
            );
          }
          // 区间里改过的会话状态：回溯只切模型上下文，不会回滚这些设置。
          const stateChanges = Array.isArray(preview.stateChanges) ? preview.stateChanges : [];
          if (stateChanges.length > 0) {
            const labels = stateChanges
              .map((/** @type {any} */ item) =>
                item.count > 1 ? `${t(item.labelKey)} ×${item.count}` : t(item.labelKey),
              )
              .join(t("state.separator"));
            blocks.push(
              h(
                "div",
                { key: "state", className: "dsh-srw-warn", "data-rewind-state": "true" },
                t("confirm.stateChanges", { list: labels }),
              ),
              h(
                "div",
                { key: "state-hint", className: "dsh-srw-option-hint" },
                t("confirm.stateHint"),
              ),
            );
          }
          blocks.push(
            h(ModePicker, {
              key: "modes",
              t: t,
              mode: state.rewindMode,
              fileState: fileModeState(preview),
              onChange: api.setRewindMode,
            }),
            // USIM-U2-03 / U3-08：写清「文件回退只覆盖哪些改动」，避免把「无文件变更」读成
            // 「文件没动过」。
            h(
              "div",
              {
                key: "tracking-scope",
                className: "dsh-srw-option-hint",
                "data-srw-tracking-scope": "",
              },
              t("confirm.trackingScope"),
            ),
          );
          if (
            preview.files.tracked &&
            (preview.files.restore.length + preview.files.trash.length > 0 ||
              preview.files.skipped.length > 0)
          ) {
            blocks.push(
              h(FileSummary, {
                key: "files",
                t: t,
                files: preview.files,
                expanded: state.showAllPaths === true,
                onToggle: api.togglePathList,
              }),
            );
          }
          // files-skipped 的 host 文案是英文兜底；有结构化 skipped 时改由 FileSummary 本地化展示。
          const warnings = preview.warnings.filter(
            (/** @type {any} */ warning) => warning.code !== "files-skipped",
          );
          if (warnings.length > 0) {
            blocks.push(
              h(
                "div",
                { key: "warn", className: "dsh-srw-warn-list" },
                warnings.map((/** @type {any} */ warning, /** @type {any} */ index) =>
                  h(
                    "div",
                    { key: `${warning.code}:${index}`, className: "dsh-srw-warn" },
                    warning.message,
                  ),
                ),
              ),
            );
          }
          if (preview.files.conflicts.length > 0) {
            blocks.push(
              h(
                "div",
                { key: "conflicts", className: "dsh-srw-warn-list" },
                h("div", { className: "dsh-srw-warn-title" }, t("confirm.conflictsTitle")),
                h(PathList, {
                  paths: preview.files.conflicts.map((/** @type {any} */ item) => item.path),
                }),
              ),
            );
          }
        }

        // AUD-REW-06 / ADR 0002：破坏性确认框必须写清「能否恢复」。
        blocks.push(
          h(
            "div",
            {
              key: "recoverable",
              className: "dsh-srw-recoverable",
              "data-rewind-recoverable": "true",
            },
            recoverableHintKeys(preview, state.rewindMode).map((/** @type {any} */ key) =>
              h("div", { key: key, className: "dsh-srw-recoverable-line" }, t(key)),
            ),
          ),
        );

        // 「回退后立即重发」：仅对话模式提供（文件模式先还原文件，语义不同）。
        if (state.rewindMode !== "both" && state.previewLoading !== true) {
          blocks.push(
            h(
              "div",
              { key: "resend", className: "dsh-srw-setting" },
              h(
                "label",
                { className: "dsh-srw-check" },
                h("input", {
                  type: "checkbox",
                  "data-rewind-resend": "true",
                  checked: state.resend === true,
                  onChange: (/** @type {any} */ event) => {
                    if (event?.target) api.setResend(event.target.checked === true);
                  },
                }),
                h("span", null, t("confirm.resend")),
              ),
              h("div", { className: "dsh-srw-option-hint" }, t("confirm.resendHint")),
            ),
          );
        }
        if (state.busy) {
          blocks.push(
            h(
              "div",
              { key: "busy", className: "dsh-srw-warn" },
              state.executing === true ? t("confirm.settling") : t("confirm.busy"),
            ),
          );
        }
        if (state.errorKey) {
          blocks.push(
            h(
              "div",
              { key: "err", className: "dsh-srw-error" },
              h("div", null, t(state.errorKey, state.errorParams || {})),
              h(PathList, { paths: state.errorPaths || [] }),
            ),
          );
        }
        return h("div", { className: "dsh-srw-body" }, blocks);
      }

      /** 候选列表主体：搜索框 + 列表 + 加载更早。 */
      function CandidateList(/** @type {any} */ props) {
        const state = props.state;
        const api = props.api;
        const t = props.t;
        const search = h("input", {
          type: "search",
          className: "dsh-srw-search",
          "data-modal-autofocus": "",
          placeholder: t("list.search"),
          value: state.listSearch || "",
          "aria-label": t("list.search"),
          onChange: (/** @type {any} */ event) => {
            if (event?.target) api.setListSearch(String(event.target.value || ""));
          },
        });

        let body;
        if (state.listLoading && state.candidates.length === 0) {
          body = h("div", { className: "dsh-srw-dim" }, t("dialog.loading"));
        } else if (state.listErrorKey) {
          body = h(
            "div",
            { className: "dsh-srw-error" },
            t(state.listErrorKey, state.listErrorParams || {}),
          );
        } else {
          let rows = state.candidates.map(
            (/** @type {any} */ candidate, /** @type {any} */ index) => {
              const active = index === state.selected ? "true" : undefined;
              return h(
                "button",
                {
                  key: String(candidate.seq),
                  type: "button",
                  className: "dsh-srw-row",
                  "data-active": active,
                  onClick: () => api.openConfirm(candidate, state.sessionId, "list"),
                },
                h(
                  "span",
                  { className: "dsh-srw-preview" },
                  candidate.preview || candidate.text || "",
                ),
                candidate.hasFiles
                  ? h(
                      "span",
                      {
                        className: "dsh-srw-badge",
                        title: t("list.filesBadge", { n: candidate.fileCount }),
                      },
                      t("list.filesBadge", { n: candidate.fileCount }),
                    )
                  : null,
                h("span", { className: "dsh-srw-time" }, relativeText(t, candidate.time)),
              );
            },
          );
          if (rows.length === 0) {
            rows = [
              h(
                "div",
                { key: "empty", className: "dsh-srw-dim" },
                state.listSearch ? t("list.searchEmpty") : t("dialog.empty"),
              ),
            ];
          }
          body = h("div", { className: "dsh-srw-list" }, rows);
        }

        return h(
          "div",
          { className: "dsh-srw-body" },
          search,
          body,
          state.listCursor !== null && state.listCursor !== undefined
            ? h(
                "div",
                { className: "dsh-srw-load-older" },
                h(
                  LinkBtn,
                  { disabled: state.listLoadingOlder === true, onClick: api.loadOlderCandidates },
                  state.listLoadingOlder ? t("dialog.loading") : t("list.loadOlder"),
                ),
              )
            : null,
        );
      }

      function RewindDialog(/** @type {any} */ props) {
        const state = props.state;
        const api = props.api;
        const t = props.t;
        const confirmMode = state.mode === "confirm";
        const title = confirmMode ? t("dialog.titleConfirm") : t("dialog.title");
        const desc = confirmMode ? t("dialog.descConfirm") : t("dialog.desc");
        const body = confirmMode
          ? h(ConfirmBody, { state: state, api: api, t: t })
          : h(CandidateList, { state: state, api: api, t: t });

        let footer;
        if (confirmMode) {
          // v2.1：运行中的回合不再阻止执行——宿主会先取消并等到 idle 再回溯。
          const disabled = state.executing === true || state.previewLoading === true;
          const executing = state.executing === true || state.loading === true;
          footer = h(
            Fragment,
            null,
            h(
              Btn,
              { autofocus: disabled === true, onClick: () => api.cancelDialog() },
              t("dialog.cancel"),
            ),
            h(
              Btn,
              {
                primary: true,
                autofocus: disabled !== true,
                disabled: disabled,
                onClick: () => api.doRewind(),
              },
              executing
                ? state.busy === true
                  ? t("dialog.settling")
                  : t("dialog.executing")
                : t("dialog.confirm"),
            ),
          );
        } else {
          footer = h(Btn, { onClick: () => api.close() }, t("dialog.cancel"));
        }

        return h(
          "div",
          { className: "dsh-srw-mask", "data-window-drag-exclude": "", onClick: () => api.close() },
          h(
            "div",
            {
              className: "dsh-srw-dialog",
              role: "dialog",
              "aria-modal": "true",
              "aria-label": title,
              onClick: (/** @type {any} */ event) => {
                if (event && typeof event.stopPropagation === "function") event.stopPropagation();
              },
            },
            h("div", { className: "dsh-srw-title" }, title),
            h("div", { className: "dsh-srw-desc" }, desc),
            body,
            h("div", { className: "dsh-srw-footer" }, footer),
          ),
        );
      }

      function ToastLine(/** @type {any} */ props) {
        const toast = props.toast || {};
        const t = props.t;
        const text = typeof toast.text === "string" ? toast.text : t(toast.key, toast.params || {});
        const action = toast.action
          ? h(
              "button",
              {
                type: "button",
                className: "dsh-srw-link dsh-srw-toast-action",
                onClick: toast.action.onClick,
              },
              t(toast.action.labelKey),
            )
          : null;
        return h(
          "div",
          { className: "dsh-srw-toast", role: "status" },
          h("span", { className: "dsh-srw-toast-text" }, text),
          action,
        );
      }

      // ---- 回溯抽屉 ----

      /** 已撤回 tab：按回溯分组，搜索交给宿主 ghost 的 q。 */
      function GhostTab(/** @type {any} */ props) {
        const data = props.data;
        const api = props.api;
        const t = props.t;
        let body;
        if (data.loading && data.cuts.length === 0) {
          body = h("div", { className: "dsh-srw-dim" }, t("dialog.loading"));
        } else if (data.errorKey) {
          body = h(
            "div",
            { className: "dsh-srw-error" },
            t("ghost.loadFailed", { message: t(data.errorKey, data.errorParams || {}) }),
          );
        } else if (data.cuts.length === 0) {
          body = h("div", { className: "dsh-srw-dim" }, t("ghost.empty"));
        } else {
          body = h(
            "div",
            { className: "dsh-srw-cuts" },
            data.cuts.map((/** @type {any} */ cut) =>
              h(
                "div",
                { key: ghostCutKey(cut), className: "dsh-srw-cut" },
                h(
                  "div",
                  { className: "dsh-srw-cut-head" },
                  h(
                    "span",
                    { className: "dsh-srw-strong" },
                    t("ghost.cutMeta", { n: cut.removedCount }),
                  ),
                  h("span", { className: "dsh-srw-badge" }, t(modeLabelKey(cut.mode))),
                  h("span", { className: "dsh-srw-time" }, formatDateTime(cut.time)),
                ),
                cut.items.map((/** @type {any} */ item, /** @type {any} */ index) =>
                  h(
                    "div",
                    {
                      key: `${cut.targetSeq}:${item.seq ?? index}`,
                      className: "dsh-srw-item",
                      "data-kind": item.kind,
                    },
                    h("span", { className: "dsh-srw-kind", "data-kind": item.kind }, item.kind),
                    h(
                      "span",
                      { className: "dsh-srw-item-text", title: item.text },
                      item.text || t("ghost.noText"),
                    ),
                    h(
                      "span",
                      { className: "dsh-srw-item-actions" },
                      h(LinkBtn, { onClick: () => api.copyText(item.text) }, t("ghost.copy")),
                      item.kind === "user"
                        ? h(
                            LinkBtn,
                            { onClick: () => api.refillGhostItem(item) },
                            t("ghost.refill"),
                          )
                        : null,
                    ),
                  ),
                ),
              ),
            ),
          );
        }
        return h(
          "div",
          { className: "dsh-srw-tab-body" },
          h("input", {
            type: "search",
            className: "dsh-srw-search",
            placeholder: t("ghost.search"),
            value: data.q || "",
            "aria-label": t("ghost.search"),
            onChange: (/** @type {any} */ event) => {
              if (event?.target) api.searchGhost(String(event.target.value || ""));
            },
          }),
          body,
          data.nextCursor !== null && data.nextCursor !== undefined
            ? h(
                "div",
                { className: "dsh-srw-load-older" },
                h(
                  LinkBtn,
                  { disabled: data.loadingOlder === true, onClick: api.loadOlderGhost },
                  data.loadingOlder ? t("dialog.loading") : t("ghost.loadOlder"),
                ),
              )
            : null,
        );
      }

      /** 回溯记录 tab：audit 列表 + 可展开路径 + 复制 JSON。 */
      function AuditTab(/** @type {any} */ props) {
        const data = props.data;
        const api = props.api;
        const t = props.t;
        if (data.loading && data.entries.length === 0) {
          return h("div", { className: "dsh-srw-dim" }, t("dialog.loading"));
        }
        if (data.errorKey) {
          return h(
            "div",
            { className: "dsh-srw-error" },
            t("audit.loadFailed", { message: t(data.errorKey, data.errorParams || {}) }),
          );
        }
        if (data.entries.length === 0) {
          return h("div", { className: "dsh-srw-dim" }, t("audit.empty"));
        }
        // 时间线：竖线 + 节点。回溯事件与「从救援点恢复文件」放在同一条轴上，按时间倒序。
        return h(
          "div",
          { className: "dsh-srw-timeline" },
          data.entries.map((/** @type {any} */ entry) => {
            const expanded = data.expanded && data.expanded[entry.id] === true;
            const files = entry.files;
            const kind = entry.kind;
            const isRescueRestore = kind === "rescue-restore";
            const isTrashRestore = kind === "trash-restore";
            const isTrashClear = kind === "trash-clear";
            /** @type {any[]} */
            const pathGroups = [];
            if (files) {
              if (files.restored.length > 0)
                pathGroups.push({ kind: "restore", paths: files.restored });
              if (files.trashed.length > 0)
                pathGroups.push({ kind: "trash", paths: files.trashed });
              if (files.skipped.length > 0)
                pathGroups.push({
                  kind: "skipped",
                  paths: files.skipped.map((/** @type {any} */ item) => item.path),
                });
              if (files.failed.length > 0)
                pathGroups.push({
                  kind: "conflict",
                  paths: files.failed.map((/** @type {any} */ item) => item.path),
                });
            }
            // 清空回收站的行把被永久删除的路径放在顶层 paths（files 里只有 cleared 计数）。
            if (isTrashClear && Array.isArray(entry.paths) && entry.paths.length > 0)
              pathGroups.push({ kind: "trash", paths: entry.paths });
            const pathCount = pathGroups.reduce(
              (/** @type {any} */ sum, /** @type {any} */ group) => sum + group.paths.length,
              0,
            );
            // 复审 N1：文件动作行按动作显示徽章（不再标成「对话」），meta 用文件口径。
            const badge = isRescueRestore
              ? t("timeline.kindRescue")
              : isTrashRestore
                ? t("timeline.kindTrashRestore")
                : isTrashClear
                  ? t("timeline.kindTrashClear")
                  : t(modeLabelKey(entry.mode));
            let meta;
            if (isRescueRestore) {
              meta = t("timeline.rescueMeta", {
                restored: files ? files.restored.length : 0,
                id: entry.rescueId || "",
              });
            } else if (isTrashRestore) {
              // 恢复失败/跳过的明细由下面的 audit.files 行给出，这里只报恢复成功数。
              meta = t("timeline.trashRestoreMeta", {
                restored: files ? files.restored.length : 0,
              });
            } else if (isTrashClear) {
              meta = t("timeline.trashClearMeta", {
                cleared: files ? files.cleared : 0,
                bytes: formatBytes(entry.bytes),
              });
            } else if (entry.removedMessageCountKnown === true) {
              meta = t("audit.meta", {
                mode: t(modeLabelKey(entry.mode)),
                n: entry.removedMessageCount,
                tokens: formatCount(entry.tokens),
              });
            } else {
              // 历史 audit 行（0.7.0 及以前）没有 removedMessageCount：只有节点数，
              // 用中性口径「上下文记录」，避免和 ghost 面板的「用户/助手消息」混淆。
              meta = t("audit.metaLegacy", {
                mode: t(modeLabelKey(entry.mode)),
                n: entry.removedCount,
                tokens: formatCount(entry.tokens),
              });
            }
            return h(
              "div",
              {
                key: entry.id,
                className: "dsh-srw-tl-node",
                "data-kind": kind,
              },
              h("span", { className: "dsh-srw-tl-dot", "aria-hidden": "true" }),
              h(
                "div",
                { className: "dsh-srw-tl-card" },
                h(
                  "div",
                  { className: "dsh-srw-tl-head" },
                  h(
                    "span",
                    { className: "dsh-srw-strong" },
                    formatDateTime(entry.time) || entry.id,
                  ),
                  h("span", { className: "dsh-srw-badge" }, badge),
                ),
                h("div", { className: "dsh-srw-time" }, meta),
                files && !isTrashClear
                  ? h(
                      "div",
                      { className: "dsh-srw-audit-files" },
                      t("audit.files", {
                        restored: files.restored.length,
                        trashed: files.trashed.length,
                        skipped: files.skipped.length,
                        failed: files.failed.length,
                      }),
                    )
                  : null,
                files?.rescueId
                  ? h(
                      "div",
                      { className: "dsh-srw-dim" },
                      t("audit.rescueId", { id: files.rescueId }),
                    )
                  : null,
                h(
                  "div",
                  { className: "dsh-srw-item-actions dsh-srw-audit-actions" },
                  pathCount > 0
                    ? h(
                        LinkBtn,
                        { onClick: () => api.toggleAuditPaths(entry.id) },
                        expanded ? t("audit.pathsLess") : t("audit.paths", { n: pathCount }),
                      )
                    : null,
                  h(LinkBtn, { onClick: () => api.copyJson(entry) }, t("audit.copyJson")),
                ),
                expanded
                  ? h(
                      "div",
                      { className: "dsh-srw-paths" },
                      pathGroups.map((/** @type {any} */ group) =>
                        group.paths.map((/** @type {any} */ path) =>
                          h(
                            "div",
                            {
                              key: `${group.kind}:${path}`,
                              className: "dsh-srw-path",
                              "data-kind": group.kind,
                            },
                            h("span", { className: "dsh-srw-path-name", title: path }, path),
                          ),
                        ),
                      ),
                    )
                  : null,
              ),
            );
          }),
        );
      }

      /**
       * 恢复点 tab（AUD-REW-08）：救援点 + 回收站两个分节。
       *
       * 页签数量保持 3（conventions §7：面板页签 ≤3），回收站并入救援点页签；两个分节都走
       * 「二次确认 + 影响面」的内联确认，清空回收站额外先 dry-run 拿影响面（ADR 0002）。
       */
      function RescuesTab(/** @type {any} */ props) {
        const data = props.data;
        const api = props.api;
        const t = props.t;
        const trash = data.trash || {
          ...EMPTY_ASYNC_STATUS,
          list: [],
        };

        let rescuesBody;
        if (data.loading && data.list.length === 0) {
          rescuesBody = h("div", { className: "dsh-srw-dim" }, t("dialog.loading"));
        } else if (data.errorKey) {
          rescuesBody = h(
            "div",
            { className: "dsh-srw-error" },
            t("rescues.loadFailed", { message: t(data.errorKey, data.errorParams || {}) }),
          );
        } else if (data.list.length === 0) {
          rescuesBody = h("div", { className: "dsh-srw-dim" }, t("rescues.empty"));
        } else {
          rescuesBody = h(
            "div",
            { className: "dsh-srw-cuts" },
            data.list.map((/** @type {any} */ rescue) => {
              const pending = data.pendingId === rescue.id;
              const executing = data.executingId === rescue.id;
              return h(
                "div",
                { key: rescue.id, className: "dsh-srw-cut", "data-srw-rescue": rescue.id },
                h(
                  "div",
                  { className: "dsh-srw-cut-head" },
                  h(
                    "span",
                    { className: "dsh-srw-strong" },
                    formatDateTime(rescue.time) || rescue.id,
                  ),
                  h(
                    "span",
                    { className: "dsh-srw-badge" },
                    rescue.completed ? t("rescues.completed") : t("rescues.incomplete"),
                  ),
                  h(
                    "span",
                    { className: "dsh-srw-time" },
                    t("rescues.meta", {
                      seq: rescue.targetSeq === null ? "?" : rescue.targetSeq,
                      n: rescue.paths.length,
                    }),
                  ),
                ),
                h(
                  "div",
                  { className: "dsh-srw-paths" },
                  rescue.paths.slice(0, 5).map((/** @type {any} */ item) =>
                    h(
                      "div",
                      {
                        key: item.path,
                        className: "dsh-srw-path",
                        "data-kind": item.existed ? "restore" : "trash",
                      },
                      h("span", { className: "dsh-srw-path-name", title: item.path }, item.path),
                      h("span", { className: "dsh-srw-path-bytes" }, formatBytes(item.bytes)),
                    ),
                  ),
                ),
                pending
                  ? h(
                      "div",
                      { className: "dsh-srw-confirm-row" },
                      h(
                        "div",
                        { className: "dsh-srw-warn" },
                        t("rescues.confirm", { n: rescue.paths.length }),
                      ),
                      h(
                        "div",
                        { className: "dsh-srw-item-actions" },
                        h(Btn, { small: true, onClick: api.cancelRescue }, t("rescues.cancel")),
                        h(
                          Btn,
                          {
                            small: true,
                            primary: true,
                            disabled: executing,
                            onClick: api.confirmRescue,
                          },
                          executing ? t("rescues.restoring") : t("rescues.restore"),
                        ),
                      ),
                    )
                  : h(
                      "div",
                      { className: "dsh-srw-item-actions" },
                      h(
                        LinkBtn,
                        { disabled: executing, onClick: () => api.setPendingRescue(rescue.id) },
                        executing ? t("rescues.restoring") : t("rescues.restore"),
                      ),
                    ),
              );
            }),
          );
        }

        let trashBody;
        if (trash.loading && trash.list.length === 0) {
          trashBody = h("div", { className: "dsh-srw-dim" }, t("dialog.loading"));
        } else if (trash.errorKey) {
          trashBody = h(
            "div",
            { className: "dsh-srw-error" },
            t("trash.loadFailed", { message: t(trash.errorKey, trash.errorParams || {}) }),
          );
        } else if (trash.list.length === 0) {
          trashBody = h("div", { className: "dsh-srw-dim" }, t("trash.empty"));
        } else {
          trashBody = h(
            "div",
            { className: "dsh-srw-cuts" },
            trash.list.map((/** @type {any} */ op) => {
              const restoring = data.trashPendingId === op.id;
              const executing = data.trashExecutingId === op.id;
              const clearing = data.trashClearId === op.id;
              const clearExecuting = data.trashClearExecuting === true;
              const impact = clearing ? data.trashClearImpact : null;
              /** @type {any[]} */
              const actions = [];
              if (restoring) {
                actions.push(
                  h(
                    "div",
                    { className: "dsh-srw-confirm-row" },
                    h(
                      "div",
                      { className: "dsh-srw-warn" },
                      t("trash.confirm", { n: op.paths.length }),
                    ),
                    h(
                      "div",
                      { className: "dsh-srw-item-actions" },
                      h(Btn, { small: true, onClick: api.cancelTrashRestore }, t("rescues.cancel")),
                      h(
                        Btn,
                        {
                          small: true,
                          primary: true,
                          disabled: executing,
                          onClick: api.confirmTrashRestore,
                        },
                        executing ? t("rescues.restoring") : t("trash.restore"),
                      ),
                    ),
                  ),
                );
              } else if (clearing) {
                if (impact === null) {
                  actions.push(
                    h(
                      "div",
                      { className: "dsh-srw-confirm-row" },
                      h("div", { className: "dsh-srw-dim" }, t("dialog.loading")),
                      h(
                        "div",
                        { className: "dsh-srw-item-actions" },
                        h(Btn, { small: true, onClick: api.cancelTrashClear }, t("rescues.cancel")),
                      ),
                    ),
                  );
                } else {
                  actions.push(
                    h(
                      "div",
                      { className: "dsh-srw-confirm-row", "data-srw-trash-clear": "" },
                      h(
                        "div",
                        { className: "dsh-srw-warn" },
                        t("trash.clearConfirm", {
                          n: impact.files,
                          bytes: formatBytes(impact.bytes),
                        }),
                      ),
                      h(
                        "div",
                        { className: "dsh-srw-item-actions" },
                        // N3（ADR 0002 / §7.4.2）：不可恢复操作默认聚焦主按钮（回车即执行）；
                        // 执行中主按钮 disabled，焦点回落「取消」。
                        h(
                          Btn,
                          {
                            small: true,
                            autofocus: clearExecuting === true,
                            onClick: api.cancelTrashClear,
                          },
                          t("rescues.cancel"),
                        ),
                        h(
                          Btn,
                          {
                            small: true,
                            primary: true,
                            autofocus: clearExecuting !== true,
                            disabled: clearExecuting,
                            onClick: api.confirmTrashClear,
                          },
                          clearExecuting ? t("trash.clearing") : t("trash.clearConfirmAction"),
                        ),
                      ),
                    ),
                  );
                }
              } else {
                actions.push(
                  h(
                    "div",
                    { className: "dsh-srw-item-actions" },
                    h(
                      LinkBtn,
                      { disabled: executing, onClick: () => api.setPendingTrashRestore(op.id) },
                      executing ? t("rescues.restoring") : t("trash.restore"),
                    ),
                    h(
                      LinkBtn,
                      { disabled: executing, onClick: () => api.previewTrashClear(op.id) },
                      t("trash.clear"),
                    ),
                  ),
                );
              }
              return h(
                "div",
                {
                  key: op.id,
                  className: "dsh-srw-cut",
                  "data-srw-trash-op": op.id,
                },
                h(
                  "div",
                  { className: "dsh-srw-cut-head" },
                  h("span", { className: "dsh-srw-strong" }, formatDateTime(op.time) || op.id),
                  h(
                    "span",
                    { className: "dsh-srw-time" },
                    t("trash.meta", {
                      n: op.paths.length,
                      bytes: formatBytes(op.totalBytes),
                    }),
                  ),
                ),
                h(
                  "div",
                  { className: "dsh-srw-paths" },
                  op.paths
                    .slice(0, 5)
                    .map((/** @type {any} */ item) =>
                      h(
                        "div",
                        { key: item.path, className: "dsh-srw-path", "data-kind": "trash" },
                        h("span", { className: "dsh-srw-path-name", title: item.path }, item.path),
                        h("span", { className: "dsh-srw-path-bytes" }, formatBytes(item.bytes)),
                      ),
                    ),
                ),
                actions,
              );
            }),
          );
        }

        return h(
          "div",
          { className: "dsh-srw-tab-body" },
          h(
            "div",
            { className: "dsh-srw-group" },
            h("div", { className: "dsh-srw-group-title" }, t("drawer.tab.rescues")),
            rescuesBody,
          ),
          h(
            "div",
            { className: "dsh-srw-group", "data-srw-trash": "" },
            h("div", { className: "dsh-srw-group-title" }, t("trash.title")),
            trashBody,
          ),
        );
      }

      /** 设置 tab：本地偏好 + 诊断。 */
      /**
       * 撤回偏好 + 诊断。原来是抽屉里的第 4 个页签，现在渲染在
       * 「设置 → 会话回溯」分节里：prefs / health 由调用方通过 props 传入。
       */
      function SettingsTab(/** @type {any} */ props) {
        const prefs = props.prefs;
        const api = props.api;
        const t = props.t;
        const health = props.health || { loading: false, errorKey: null, data: null };

        const modeRow = h(
          "label",
          {
            className: "dsh-srw-option",
            "data-active": prefs.defaultMode === "chat" ? "true" : undefined,
          },
          h("input", {
            type: "radio",
            name: "dsh-srw-default-mode",
            checked: prefs.defaultMode === "chat",
            onChange: () => api.updatePrefs({ defaultMode: "chat" }),
          }),
          h(
            "span",
            { className: "dsh-srw-option-body" },
            h("span", { className: "dsh-srw-option-label" }, t("confirm.modeChat")),
          ),
        );
        const modeRowBoth = h(
          "label",
          {
            className: "dsh-srw-option",
            "data-active": prefs.defaultMode === "both" ? "true" : undefined,
          },
          h("input", {
            type: "radio",
            name: "dsh-srw-default-mode",
            checked: prefs.defaultMode === "both",
            onChange: () => api.updatePrefs({ defaultMode: "both" }),
          }),
          h(
            "span",
            { className: "dsh-srw-option-body" },
            h("span", { className: "dsh-srw-option-label" }, t("confirm.modeBoth")),
          ),
        );

        const pageRow = h(
          "label",
          { className: "dsh-srw-setting" },
          h("span", { className: "dsh-srw-setting-label" }, t("settings.pageSize")),
          h("input", {
            type: "number",
            className: "dsh-srw-input",
            min: PAGE_SIZE_MIN,
            max: PAGE_SIZE_MAX,
            step: 10,
            value: prefs.pageSize,
            onChange: (/** @type {any} */ event) => {
              if (event?.target) api.updatePrefs({ pageSize: Number(event.target.value) });
            },
          }),
        );

        const confirmRow = h(
          "div",
          { className: "dsh-srw-setting" },
          h(
            "label",
            { className: "dsh-srw-check" },
            h("input", {
              type: "checkbox",
              checked: prefs.confirmOnList !== false,
              onChange: (/** @type {any} */ event) => {
                if (event?.target)
                  api.updatePrefs({ confirmOnList: event.target.checked === true });
              },
            }),
            h("span", null, t("settings.confirmOnList")),
          ),
          h("div", { className: "dsh-srw-option-hint" }, t("settings.confirmOnListHint")),
        );

        const recallRow = h(
          "div",
          { className: "dsh-srw-setting" },
          h(
            "label",
            { className: "dsh-srw-check" },
            h("input", {
              type: "checkbox",
              checked: prefs.recallEnabled !== false,
              onChange: (/** @type {any} */ event) => {
                if (event?.target)
                  api.updatePrefs({ recallEnabled: event.target.checked === true });
              },
            }),
            h("span", null, t("settings.recall")),
          ),
          h("div", { className: "dsh-srw-option-hint" }, t("settings.recallHint")),
        );

        let healthBlock;
        if (health.loading) {
          healthBlock = h("div", { className: "dsh-srw-dim" }, t("settings.healthLoading"));
        } else if (health.errorKey) {
          healthBlock = h(
            "div",
            { className: "dsh-srw-error" },
            t("settings.healthFailed", { message: t(health.errorKey, health.errorParams || {}) }),
          );
        } else if (health.data) {
          const view = health.data;
          healthBlock = h(
            "div",
            { className: "dsh-srw-health" },
            h(
              "div",
              { className: "dsh-srw-health-head" },
              h(
                "span",
                { className: "dsh-srw-badge", "data-ok": view.ok ? "true" : "false" },
                view.ok ? t("settings.healthOk") : t("settings.healthBad"),
              ),
              view.pluginVersion
                ? h(
                    "span",
                    { className: "dsh-srw-dim", "data-srw-plugin-version": view.pluginVersion },
                    t("settings.pluginVersion", { version: view.pluginVersion }),
                  )
                : null,
              view.version
                ? h(
                    "span",
                    { className: "dsh-srw-dim", "data-srw-schema-version": view.version },
                    t("settings.schemaVersion", { version: view.version }),
                  )
                : null,
            ),
            view.dataRoot
              ? h(
                  "div",
                  { className: "dsh-srw-dim dsh-srw-break", title: view.dataRoot },
                  `${t("settings.dataRoot")}: ${view.dataRoot}`,
                )
              : null,
            view.usageAvailable === false
              ? h(
                  "div",
                  { className: "dsh-srw-dim", "data-srw-usage-unavailable": "" },
                  t("settings.usageUnavailable"),
                )
              : h(
                  "div",
                  { className: "dsh-srw-dim" },
                  t("settings.usage", {
                    bytes: formatBytes(view.usage.bytes),
                    entries: formatCount(view.usage.entries),
                    sessions: formatCount(view.usage.sessions),
                    blobs: formatCount(view.usage.blobs),
                  }),
                ),
            h(
              "div",
              { className: "dsh-srw-checks" },
              view.checks.map((/** @type {any} */ check, /** @type {any} */ index) =>
                h(
                  "div",
                  {
                    key: `${check.nameKey || check.name}:${index}`,
                    className: "dsh-srw-check-row",
                    "data-ok": check.ok ? "true" : "false",
                    "data-check": check.nameKey || check.name,
                  },
                  h("span", { className: "dsh-srw-check-mark" }, check.ok ? "✓" : "✗"),
                  h("span", { className: "dsh-srw-check-name" }, healthCheckLabel(check, t)),
                  healthCheckDetail(check, t) !== ""
                    ? h(
                        "span",
                        { className: "dsh-srw-dim dsh-srw-check-detail" },
                        healthCheckDetail(check, t),
                      )
                    : null,
                ),
              ),
            ),
          );
        } else {
          healthBlock = h("div", { className: "dsh-srw-dim" }, t("settings.healthLoading"));
        }

        return h(
          "div",
          { className: "dsh-srw-tab-body" },
          h(
            "div",
            { className: "dsh-srw-group" },
            h("div", { className: "dsh-srw-group-title" }, t("settings.defaultMode")),
            modeRow,
            modeRowBoth,
          ),
          recallRow,
          // 「已保存」提示来自抽屉时代的 store；分节里没有这个状态，恒不显示。
          props.saved === true
            ? h("div", { className: "dsh-srw-dim dsh-srw-saved" }, t("settings.saved"))
            : null,
          // AUD-REW-17 / conventions §7.2：首屏只留常用偏好，低频项与诊断收进默认收起的「更多设置」。
          h(
            "details",
            { className: "dsh-srw-more", "data-srw-more-settings": "" },
            h("summary", { className: "dsh-srw-more-summary" }, t("settings.more")),
            pageRow,
            confirmRow,
            h(
              "div",
              { className: "dsh-srw-group dsh-srw-health-group" },
              h(
                "div",
                { className: "dsh-srw-group-title" },
                h("span", null, t("settings.healthTitle")),
                h(
                  LinkBtn,
                  { onClick: props.onRefreshHealth || api.loadHealth },
                  t("settings.healthRefresh"),
                ),
              ),
              healthBlock,
            ),
          ),
        );
      }

      /**
       * 设置分节依赖：settings.section 的注册方式与其它槽位不同（宿主直接渲染组件、
       * 不经过 inject 合并 props），所以依赖在 apply() 里挂到模块级，组件自己取。
       * @type {{ prefsStore?: any, healthStore?: any, saveStore?: any, api?: any, t?: any } | null}
       */
      let settingsSectionDeps = null;

      function RewindSettingsSection() {
        const deps = settingsSectionDeps;
        // 兜底：依赖在 apply() 里先挂好；缺了就把状态渲染出来，不要让整个设置页崩掉。
        if (!deps?.prefsStore || !deps.healthStore) {
          return h("div", { className: "dsh-srw-settings-page", "data-srw-settings": "" }, "");
        }
        // 注意：本文件的 useStore 直接返回快照值（不像 session-delete 返回数组）。
        const prefs = useStore(deps.prefsStore);
        const health = useStore(deps.healthStore);
        const saveStatus = useStore(deps.saveStore);
        const api = deps.api;
        const t = deps.t;
        React.useEffect(() => {
          api.loadSettingsHealth();
        }, []);
        // 保存状态行（[plugin-conventions §7.2.6]）：自动保存的偏好也要能确认「已保存 / 失败可重试」。
        // 放在分节底部、SettingsTab 之后：与显式保存插件的动作条位置一致。
        const saveView = saveStatus || { state: "clean", errorKey: null, retryable: false };
        const saveState =
          saveView.state === "error" ? "error" : saveView.state === "saved" ? "saved" : "clean";
        const saveText =
          saveState === "error"
            ? `${t("settings.saveFailed")}${saveView.errorKey ? `：${t(saveView.errorKey)}` : ""}`
            : saveState === "saved"
              ? t("settings.saved")
              : `· ${t("settings.saved")}`;
        const saveStatusNode = h(
          "div",
          {
            className: "dsh-srw-settings-save",
            "data-session-rewind-settings-status": saveState,
            "data-state": saveState,
            role: "status",
            "aria-live": "polite",
          },
          [
            h("span", { key: "text", className: "dsh-srw-settings-save-text" }, saveText),
            saveState === "error" && saveView.retryable === true
              ? h(
                  "button",
                  {
                    key: "retry",
                    type: "button",
                    className: "dsh-srw-link",
                    "data-session-rewind-settings-retry": "",
                    onClick: () => {
                      if (typeof api.retryPrefs === "function") api.retryPrefs();
                    },
                  },
                  t("settings.retry"),
                )
              : null,
          ],
        );
        return h(
          "div",
          { className: "dsh-srw-settings-page", "data-srw-settings": "" },
          h(SettingsTab, {
            prefs: prefs,
            health: health,
            api: api,
            t: t,
            onRefreshHealth: () => api.loadSettingsHealth(),
          }),
          saveStatusNode,
        );
      }

      function RewindDrawer(/** @type {any} */ props) {
        const state = props.state;
        const drawer = state.drawer;
        const api = props.api;
        const t = props.t;
        if (drawer?.open !== true) return null;
        const tab = drawer.tab;
        let body = null;
        if (tab === "audit") body = h(AuditTab, { data: drawer.audit, api: api, t: t });
        else if (tab === "rescues") body = h(RescuesTab, { data: drawer.rescues, api: api, t: t });
        else body = h(GhostTab, { data: drawer.ghost, api: api, t: t });

        return h(
          "div",
          {
            className: "dsh-srw-drawer-mask",
            "data-window-drag-exclude": "",
            onClick: () => api.closeDrawer(),
          },
          h(
            "aside",
            {
              className: "dsh-srw-drawer",
              "data-window-drag-exclude": "",
              role: "dialog",
              "aria-modal": "true",
              "aria-label": t("drawer.title"),
              onClick: (/** @type {any} */ event) => {
                if (event && typeof event.stopPropagation === "function") event.stopPropagation();
              },
            },
            h(
              "div",
              { className: "dsh-srw-drawer-head" },
              h("span", { className: "dsh-srw-title dsh-srw-drawer-title" }, t("drawer.title")),
              h(
                "span",
                { className: "dsh-srw-drawer-actions" },
                h(LinkBtn, { onClick: api.refreshDrawer }, t("drawer.refresh")),
                h(LinkBtn, { onClick: api.closeDrawer }, t("drawer.close")),
              ),
            ),
            h(
              "div",
              { className: "dsh-srw-drawer-hint" },
              h("span", { className: "dsh-srw-dim" }, t("drawer.hintRewind")),
              h(LinkBtn, { onClick: api.pickMessageFromDrawer }, t("drawer.pickMessage")),
            ),
            h(
              "div",
              { className: "dsh-srw-tabs", role: "tablist" },
              DRAWER_TABS.map((/** @type {any} */ name) =>
                h(
                  "button",
                  {
                    key: name,
                    type: "button",
                    role: "tab",
                    className: "dsh-srw-tab",
                    "data-active": tab === name ? "true" : undefined,
                    "data-modal-autofocus": tab === name ? "" : undefined,
                    "aria-selected": tab === name ? "true" : "false",
                    onClick: () => api.setDrawerTab(name),
                  },
                  t(`drawer.tab.${name}`),
                ),
              ),
            ),
            body,
          ),
        );
      }

      /** 全局键盘：对话框（↑↓/Enter/Esc）与抽屉（Esc）。 */
      function handleOverlayKey(
        /** @type {any} */ event,
        /** @type {any} */ store,
        /** @type {any} */ api,
      ) {
        const state = store.getSnapshot();
        if (!state) return;
        if (state.mode) {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            api.cancelDialog();
            return;
          }
          if (state.mode === "list") {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              event.stopPropagation();
              api.move(1);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              event.stopPropagation();
              api.move(-1);
            } else if (event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              api.pick();
            }
          } else if (state.mode === "confirm" && event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            if (!state.executing && !state.previewLoading) api.doRewind();
          }
          return;
        }
        const drawer = state.drawer;
        if (drawer && drawer.open === true && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (drawer.rescues.pendingId) api.cancelRescue();
          else api.closeDrawer();
        }
      }

      function RewindOverlay(/** @type {any} */ props) {
        const state = useStore(props.store);
        const store = props.store;
        const api = props.api;
        const overlayOpen = !!state.mode || (state.drawer && state.drawer.open === true);
        React.useEffect(() => {
          if (!overlayOpen) return undefined;
          const onKey = (/** @type {any} */ event) => handleOverlayKey(event, store, api);
          window.addEventListener("keydown", onKey, true);
          return () => window.removeEventListener("keydown", onKey, true);
        }, [overlayOpen]);
        React.useEffect(() => {
          if (!state.toast) return undefined;
          const hasAction = !!state.toast.action;
          const timer = setTimeout(
            () => {
              api.clearToast();
            },
            hasAction ? 6000 : 3200,
          );
          return () => clearTimeout(timer);
        }, [state.toast]);

        // AUD-REW-07：浮层自管焦点（宿主的 useModalLayer 只服务它自己的 Modal 组件）。
        // 打开时聚焦 [data-modal-autofocus]（不可执行时是「取消」），Tab 在浮层内环绕，
        // 关闭时把焦点还给打开它的元素（↶ 按钮 / 面板入口）。
        const restoreFocusRef = React.useRef(null);
        React.useEffect(() => {
          const doc = typeof document === "undefined" ? null : document;
          if (!doc) return undefined;
          const hostOf = () => doc.querySelector(".dsh-srw-dialog, .dsh-srw-drawer");
          if (!overlayOpen) {
            /** @type {any} */
            const previous = restoreFocusRef.current;
            restoreFocusRef.current = null;
            if (previous && typeof previous.focus === "function" && doc.contains(previous)) {
              previous.focus();
            }
            return undefined;
          }
          const host = hostOf();
          if (!host) return undefined;
          if (!restoreFocusRef.current) restoreFocusRef.current = doc.activeElement;
          const timer = setTimeout(() => {
            const current = hostOf();
            if (!current) return;
            /** @type {any} */
            const target = pickOverlayFocusTarget(current);
            if (target && typeof target.focus === "function") target.focus();
          }, 0);
          const onKey = (/** @type {any} */ event) => {
            if (event.key !== "Tab") return;
            const current = hostOf();
            if (!current) return;
            /** @type {any[]} */
            const nodes = [...current.querySelectorAll(FOCUSABLE_SELECTOR)].filter(
              (/** @type {any} */ el) => el.offsetParent !== null || el === doc.activeElement,
            );
            if (nodes.length === 0) return;
            const index = nodes.indexOf(doc.activeElement);
            const wrap = focusWrapIndex(nodes.length, index, event.shiftKey === true);
            if (wrap !== null) {
              event.preventDefault();
              if (typeof nodes[wrap].focus === "function") nodes[wrap].focus();
            }
          };
          doc.addEventListener("keydown", onKey, true);
          return () => {
            clearTimeout(timer);
            doc.removeEventListener("keydown", onKey, true);
          };
          // 确认框打开时 preview 先是 loading，主按钮此时 disabled、「取消」拿 autofocus；
          // preview 到达/执行开始后 autofocus 会移回主按钮——必须重跑聚焦逻辑，
          // 否则焦点会永远停在「取消」上（真机 U3-01 复验抓到的 §7.4.2 偏差）。
        }, [
          overlayOpen,
          state.mode,
          state.drawer?.open,
          state.drawer?.tab,
          state.previewLoading,
          state.executing,
          state.loading,
          // N3：回收站内联「清空」确认出现/加载出影响面/进入执行时，重新决定焦点落在哪。
          state.drawer?.rescues?.trashClearId,
          state.drawer?.rescues?.trashClearImpact,
          state.drawer?.rescues?.trashClearExecuting,
        ]);

        const dialog = state.mode ? h(RewindDialog, { state: state, api: api, t: props.t }) : null;
        const drawer = h(RewindDrawer, { state: state, api: api, t: props.t });
        const toast = state.toast ? h(ToastLine, { toast: state.toast, t: props.t }) : null;
        return h(Fragment, null, dialog, drawer, toast);
      }

      /** 会话头部动作区：拉一次宿主 cuts（可见性兜底）+ 打开回溯抽屉的图标按钮。 */
      function SessionHeaderActions(/** @type {any} */ props) {
        const api = props.api;
        const t = props.t;
        const sessionId = props.sessionId;
        React.useEffect(() => {
          if (sessionId && api) api.seedCuts(sessionId);
        }, [sessionId]);
        const label = t("drawer.openAria");
        const icon = h(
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
          h("path", { d: "M2.5 8a5.5 5.5 0 1 0 1.7-4" }),
          h("path", { d: "M2.2 1.3v3h3" }),
          h("path", { d: "M8 5.2v3.2l2 1.4" }),
        );
        const button = h(
          "button",
          {
            type: "button",
            className: "dsh-srw-action",
            title: label,
            "aria-label": label,
            onClick: () => {
              if (typeof sessionId === "string") api.openDrawer(sessionId, "ghost");
            },
          },
          icon,
        );
        if (typeof Tooltip === "function")
          return h(Tooltip, { label: label, side: "bottom" }, button);
        return button;
      }

      // ------------------------------------------------------------------
      // 通用小工具
      // ------------------------------------------------------------------

      return {
        setSettingsSectionDeps(/** @type {any} */ next) {
          settingsSectionDeps = next;
        },
        Btn,
        LinkBtn,
        relativeText,
        ModePicker,
        FileSummary,
        PathList,
        ConfirmBody,
        CandidateList,
        RewindDialog,
        ToastLine,
        GhostTab,
        AuditTab,
        RescuesTab,
        SettingsTab,
        RewindSettingsSection,
        RewindDrawer,
        handleOverlayKey,
        RewindOverlay,
        SessionHeaderActions,
      };
    };
  },
});
