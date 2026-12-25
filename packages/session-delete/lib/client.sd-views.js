// @ts-check
// client 半的**删除/回收站 UI 组件**（chunk）：删除确认框、回收站面板、回执行、设置分节、toast。
//
// 为什么独立成文件（ADR 0030 Stage 5d，session-delete）：这五个组件占 client.js 1,541 行，
// 依赖 props + 模块级纯函数（格式化 / 影响面 / 失败文案）。方法沿用 Stage 5a/5c：
// 工厂 + 依赖注入，client 侧保留同名转发包装（chunk 未就绪渲染 null）。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-session-delete/client.sd-views.js",
  factory() {
    /**
     * @param {Record<string, any>} deps 模块级工具（见 client.js 的调用点）
     * @returns {Record<string, Function>}
     */
    return function createSdViews(deps) {
      var React = deps.React;
      var h = deps.h;
      var Dialog = deps.Dialog;
      var SettingRow = deps.SettingRow;
      var Disclosure = deps.Disclosure;
      var Btn = deps.Btn;
      var Check = deps.Check;
      var Toggle = deps.Toggle;
      var joinList = deps.joinList;
      var impactLine = deps.impactLine;
      var formatBytes = deps.formatBytes;
      var formatTime = deps.formatTime;
      var errorText = deps.errorText;
      var isPartialFailure = deps.isPartialFailure;
      var trashFailureText = deps.trashFailureText;
      var restoreNotice = deps.restoreNotice;
      var restoreFailures = deps.restoreFailures;
      var T = deps.T;
      var MenuItemButton = deps.MenuItemButton;
      var IconTrash = deps.IconTrash;
      var useStore = deps.useStore;
      var createSettingsLoader = deps.createSettingsLoader;
      var createSettingsCache = deps.createSettingsCache;
      var BATCH_CHUNK = deps.BATCH_CHUNK;
      var PANEL_POLL_MS = deps.PANEL_POLL_MS;
      var runBatch = deps.runBatch;
      var createPanelLoader = deps.createPanelLoader;
      var SETTINGS_SAVE_TIMING = deps.SETTINGS_SAVE_TIMING;
      var footerFormForFacts = deps.footerFormForFacts;
      function DeleteConfirm(/** @type {any} */ props) {
        var requestState = useStore(props.requestStore);
        var request = requestState[0];
        var planState = React.useState(null);
        var plan = planState[0];
        var setPlan = planState[1];
        var errorState = React.useState(null);
        var error = errorState[0];
        var setError = errorState[1];
        var busyState = React.useState(false);
        var busy = busyState[0];
        var setBusy = busyState[1];
        var cascadeState = React.useState(false);
        var cascade = cascadeState[0];
        var setCascade = cascadeState[1];
        var confirmRef = React.useRef(null);
        var cancelRef = React.useRef(null);
        var workspaceId = request?.workspaceId ? String(request.workspaceId) : null;
        var isWorkspace = workspaceId !== null;
        var requestKey = request
          ? isWorkspace
            ? `workspace:${workspaceId}`
            : `session:${request.sessionId}`
          : null;

        /** 偏好只决定「初值」：用户这次勾了什么，下次就带过来。 */
        var rememberCascade = (/** @type {any} */ next) => {
          setCascade(next);
          props.prefsStore.set({ cascadeChildren: next });
          props.call("setPrefs", { cascadeChildren: next }).catch(() => {});
        };

        React.useEffect(() => {
          if (!requestKey) {
            setPlan(null);
            setError(null);
            setBusy(false);
            return undefined;
          }
          var alive = true;
          setPlan(null);
          setError(null);
          setCascade(props.prefsStore.getSnapshot()?.cascadeChildren === true);
          var pending = workspaceId
            ? props.call("planWorkspace", { workspaceId: workspaceId })
            : props.call("plan", { sessionId: request.sessionId });
          pending
            .then((/** @type {any} */ value) => {
              if (alive) setPlan(value);
            })
            .catch((/** @type {any} */ reason) => {
              if (alive) setError(errorText(reason));
            });
          return () => {
            alive = false;
          };
        }, [requestKey]);

        // hooks 必须在任何 return 之前：确认框组件常驻挂载，提前 return 会让 hook 数量在
        // 「有请求 / 无请求」两种渲染之间变化，React 会直接抛 rendered more hooks 错误。
        var blocked = isWorkspace ? false : (plan?.blockers?.length ?? 0) > 0;
        var children =
          isWorkspace || !plan ? [] : Array.isArray(plan.children) ? plan.children : [];
        var removes = isWorkspace || !plan ? [] : Array.isArray(plan.removes) ? plan.removes : [];
        // 工作区预览里的 children 是**汇总数字**，会话计划里是数组，这里统一成数量。
        var childCount = isWorkspace ? Number(plan?.children ?? 0) : children.length;
        var sessionTotal = isWorkspace ? Number(plan?.total ?? 0) : 0;
        var canConfirm = !!plan && !blocked && !busy && (!isWorkspace || sessionTotal > 0);

        /** 焦点策略：可确认时落在破坏性按钮（回车即删），否则落在「取消」。 */
        React.useEffect(() => {
          if (!request) return;
          var target = canConfirm ? confirmRef.current : cancelRef.current;
          if (target && typeof target.focus === "function") target.focus();
        }, [canConfirm, plan, request]);

        if (!request) return null;

        var close = () => {
          if (busy) return;
          props.requestStore.set(null);
        };
        var confirm = () => {
          if (!plan || busy) return;
          setBusy(true);
          var pending = isWorkspace
            ? props.call("trashWorkspace", {
                workspaceId: workspaceId,
                digest: plan.digest,
                cascade: cascade && childCount > 0,
              })
            : props.call("trash", {
                sessionId: request.sessionId,
                digest: plan.digest,
                title: request.title || null,
                cascade: cascade && children.length > 0,
              });
          pending
            .then((/** @type {any} */ result) => {
              props.requestStore.set(null);
              if (isWorkspace) props.onTrashedMany?.(result);
              else
                props.onTrashed?.(
                  Object.assign({}, result, {
                    wasCurrent: request.currentId === request.sessionId,
                    workspaceId: request.workspaceId ?? null,
                  }),
                );
            })
            .catch((/** @type {any} */ reason) => {
              setBusy(false);
              if (!isWorkspace && isPartialFailure(reason)) {
                // 已移入回收站但收尾失败（AUD-SD-03）：磁盘事实变了，别让用户以为「删除失败」
                // 再点一次（重试只会得到 not-found）。关框、按事实提示、照常刷新列表。
                props.requestStore.set(null);
                const partialEntryId = reason?.details?.entryId ?? null;
                props.onTrashed?.({
                  sessionId: request.sessionId,
                  entryId: partialEntryId,
                  title: request.title || null,
                  wasCurrent: request.currentId === request.sessionId,
                  workspaceId: request.workspaceId ?? null,
                });
                // 错误 toast 也带上 entryId：partial 的「已进回收站」仍然给撤销入口，
                // 否则用户只剩面板一条路（复审 F12）。
                props.toastStore?.set({
                  entryId: partialEntryId,
                  title: request.title || null,
                  text: trashFailureText(reason, props.t),
                  error: true,
                });
                return;
              }
              setError(trashFailureText(reason, props.t));
            });
        };

        var impact = isWorkspace
          ? plan
            ? props.t("confirm.workspace.summary", {
                n: sessionTotal,
                size: formatBytes(plan.sizeBytes),
              })
            : props.t("confirm.loading")
          : plan
            ? impactLine(plan, props.t) || props.t("confirm.size", { size: "?" })
            : props.t("confirm.loading");

        var body = h(
          React.Fragment,
          null,
          !isWorkspace && request.title
            ? h(
                "div",
                {
                  className: "dsh-sdel-truncate",
                  style: { fontWeight: 600, marginBottom: "4px" },
                  title: request.title,
                },
                request.title,
              )
            : null,
          h("div", { style: { color: T.dim }, "data-session-delete-impact": "" }, impact),
          !isWorkspace && removes.length > 0
            ? h(
                "div",
                {
                  style: { color: T.faint, fontSize: "12px", marginTop: "2px" },
                  "data-session-delete-refs": "",
                },
                props.t("confirm.refs", { n: removes.length }),
              )
            : null,
          isWorkspace && plan && plan.live > 0
            ? h(
                "div",
                { style: { color: T.faint, fontSize: "12px", marginTop: "2px" } },
                props.t("confirm.workspace.live", { n: plan.live }),
              )
            : null,
          isWorkspace && plan && plan.blocked > 0
            ? h(
                "div",
                { style: { color: T.danger, fontSize: "12px", marginTop: "2px" } },
                props.t("confirm.workspace.blocked", { n: plan.blocked }),
              )
            : null,
          childCount > 0
            ? h(
                "div",
                { style: { marginTop: "10px" } },
                h(Check, {
                  checked: cascade,
                  disabled: busy,
                  label: props.t("confirm.cascade", { n: childCount }),
                  onChange: rememberCascade,
                }),
              )
            : null,
          blocked
            ? h(
                "div",
                {
                  style: { color: T.danger, marginTop: "10px" },
                  role: "alert",
                  "data-session-delete-blocked": "",
                },
                props.t("confirm.blocked", { reason: plan.blockers[0].message }),
              )
            : null,
          error
            ? h(
                "div",
                { style: { color: T.danger, marginTop: "8px" }, "data-session-delete-error": "" },
                error,
              )
            : null,
          plan
            ? h(
                "div",
                { style: { marginTop: "10px" } },
                h(
                  Disclosure,
                  { label: props.t("confirm.details"), meta: null, maxHeight: "180px" },
                  isWorkspace
                    ? h(
                        React.Fragment,
                        null,
                        sessionTotal > 0
                          ? h(
                              "div",
                              null,
                              props.t("confirm.detail.workspaceSessions", {
                                list: joinList(plan.sessions, 8),
                              }),
                            )
                          : null,
                        plan.missing && plan.missing.length > 0
                          ? h(
                              "div",
                              null,
                              props.t("confirm.workspace.missing", { n: plan.missing.length }),
                            )
                          : null,
                        h("div", null, props.t("confirm.detail.recoverable")),
                      )
                    : h(
                        React.Fragment,
                        null,
                        removes.length > 0
                          ? h(
                              "div",
                              null,
                              props.t("confirm.detail.refs", { list: joinList(removes) }),
                            )
                          : null,
                        children.length > 0
                          ? h(
                              "div",
                              null,
                              props.t("confirm.detail.children", { list: joinList(children) }),
                            )
                          : null,
                        plan.trashPath
                          ? h(
                              "div",
                              null,
                              props.t("confirm.detail.trashPath", { path: plan.trashPath }),
                            )
                          : null,
                        h("div", null, props.t("confirm.detail.recoverable")),
                      ),
                ),
              )
            : null,
        );

        return h(
          Dialog,
          {
            onClose: close,
            closeLabel: props.t("confirm.cancel"),
            title: isWorkspace
              ? props.t("confirm.workspace.title", {
                  name: request.title || plan?.title || workspaceId,
                })
              : props.t("confirm.title"),
            description: props.t("confirm.desc"),
            footer: h(
              React.Fragment,
              null,
              h(
                Btn,
                { innerRef: cancelRef, action: "cancel", onClick: close, disabled: busy },
                props.t("confirm.cancel"),
              ),
              h(
                Btn,
                {
                  innerRef: confirmRef,
                  action: "confirm",
                  modalAutofocus: true,
                  onClick: confirm,
                  variant: "danger",
                  disabled: !canConfirm,
                },
                busy
                  ? props.t("confirm.pending")
                  : isWorkspace
                    ? props.t("confirm.workspace.confirm", { n: sessionTotal })
                    : props.t("confirm.confirm"),
              ),
            ),
          },
          body,
        );
      }

      /**
       * 回收站面板：只有一件事 —— 看列表、选条目、恢复或彻底删除。
       * 批量条固定在列表上方（不随内容滚动），80 条时也不会「找不到按钮」。
       */
      function TrashPanel(/** @type {any} */ props) {
        var panelState = useStore(props.panelStore);
        var open = panelState[0];
        var dataState = React.useState(null);
        var data = dataState[0];
        var setData = dataState[1];
        var errorState = React.useState(null);
        var error = errorState[0];
        var setError = errorState[1];
        var busyIdState = React.useState(null);
        var busyId = busyIdState[0];
        var setBusyId = busyIdState[1];
        var confirmPurgeState = React.useState(null);
        var confirmPurge = confirmPurgeState[0];
        var setConfirmPurge = confirmPurgeState[1];
        var selectedState = React.useState({});
        var selected = selectedState[0];
        var setSelected = selectedState[1];
        var batchState = React.useState(null);
        var batch = batchState[0];
        var setBatch = batchState[1];
        var readOnlyState = React.useState(false);
        var readOnly = readOnlyState[0];
        var setReadOnly = readOnlyState[1];
        // 恢复结果里没通过的引用（USIM-U3-05）：留住清单，界面才能「可展开 + 可重试」。
        var restoreDetailState = React.useState(null);
        var restoreDetail = restoreDetailState[0];
        var setRestoreDetail = restoreDetailState[1];
        var retryingState = React.useState(false);
        var retrying = retryingState[0];
        var setRetrying = retryingState[1];
        var batchControl = React.useRef({ stop: false });

        var loader = React.useMemo(
          () =>
            createPanelLoader(props.call, {
              setData: setData,
              setReadOnly: setReadOnly,
              setError: setError,
            }),
          [],
        );
        var refresh = React.useCallback(() => {
          void loader.load();
        }, [loader]);

        React.useEffect(() => {
          if (!open) return undefined;
          void loader.load();
          void loader.loadHealth();
          // 面板打开期间自动同步：agent 工具、另一个窗口都可能改动回收站。
          const timer = setInterval(() => {
            if (document.visibilityState === "visible") refresh();
          }, PANEL_POLL_MS);
          const onVisible = () => {
            if (document.visibilityState === "visible") refresh();
          };
          document.addEventListener("visibilitychange", onVisible);
          return () => {
            clearInterval(timer);
            document.removeEventListener("visibilitychange", onVisible);
          };
        }, [open]);

        if (!open) return null;

        var entries = data?.entries || [];
        var selectedIds = Object.keys(selected).filter(
          (/** @type {string} */ entryId) => selected[entryId],
        );
        var allSelected = entries.length > 0 && selectedIds.length === entries.length;
        var batchRunning = batch?.running === true;

        var doRestore = (/** @type {any} */ entryId, /** @type {any} */ sessionId) => {
          setBusyId(entryId);
          setRestoreDetail(null);
          props
            .call("restore", { entryId: entryId })
            .then((/** @type {any} */ result) => {
              setBusyId(null);
              refresh();
              props.bump?.();
              var failures = restoreFailures(result);
              if (failures.length === 0) {
                // 恢复成功的终点就是「回到会话里」：先关框再重开（USIM-U2-17）。
                // 成功路径只走 onRestoreComplete 一处（N2：以前这里还会再调一次
                // onRestored，导致 refreshRows + openSession 各跑两遍）。
                setError(null);
                setRestoreDetail(null);
                props.onRestoreComplete?.(result);
                return;
              }
              // 没全过：仍要把 retired 清掉并刷新列表，再把话说清楚（AUD-SD-02）。
              props.onRestored?.(result?.sessionId || sessionId, { open: false });
              setError(restoreNotice(result, props.t));
              setRestoreDetail({
                sessionId: result?.sessionId || sessionId,
                result: result,
                failures: failures,
              });
            })
            .catch((/** @type {any} */ reason) => {
              setBusyId(null);
              setError(errorText(reason));
            });
        };

        /**
         * 重检未通过的引用（USIM-U3-05 的可操作出口）：宿主按回执里的快照重放一次。
         */
        var retryFailedRefs = () => {
          if (!restoreDetail || retrying) return;
          setRetrying(true);
          props
            .call("recheckRestore", {
              receiptId:
                typeof restoreDetail.result?.receiptId === "string"
                  ? restoreDetail.result.receiptId
                  : undefined,
              sessionId: restoreDetail.sessionId,
            })
            .then((/** @type {any} */ result) => {
              setRetrying(false);
              props.bump?.();
              var left = restoreFailures(result);
              if (left.length === 0) {
                setError(props.t("restore.retry.ok"));
                setRestoreDetail(null);
                props.onRestored?.(result?.sessionId || restoreDetail.sessionId);
                refresh();
                return;
              }
              setError(props.t("restore.retry.partial", { n: left.length }));
              setRestoreDetail({
                sessionId: result?.sessionId || restoreDetail.sessionId,
                result: result,
                failures: left,
              });
            })
            .catch((/** @type {any} */ reason) => {
              setRetrying(false);
              setError(errorText(reason));
            });
        };
        var doPurge = (/** @type {any} */ entryId, /** @type {any} */ sessionId) => {
          setBusyId(entryId);
          props
            .call("purge", { entryId: entryId })
            .then(() => {
              setBusyId(null);
              setConfirmPurge(null);
              refresh();
              props.bump?.();
              props.onPurged?.(sessionId);
            })
            .catch((/** @type {any} */ reason) => {
              setBusyId(null);
              setError(errorText(reason));
            });
        };

        /**
         * 分批执行批量动作。宿主单次上限是防御性的硬上限，界面按 BATCH_CHUNK 切块，
         * 每块之间让出一帧：进度可见、可中途停止、部分失败不中断其余批次。
         * @param {string[]} ids
         * @param {"purge" | "restore"} kind
         */
        var startBatch = (ids, kind) => {
          if (ids.length === 0 || batchRunning) return;
          batchControl.current = { stop: false };
          setBatch({ kind: kind, running: true, done: 0, total: ids.length, failures: [] });
          void runBatch({
            ids: ids,
            kind: kind,
            call: props.call,
            chunkSize: BATCH_CHUNK,
            onProgress: (/** @type {any} */ state) => {
              setBatch(state);
            },
            shouldStop: () => batchControl.current.stop === true,
            onRestored: (/** @type {any} */ sessionId, /** @type {any} */ info) =>
              props.onRestored?.(sessionId, info),
          }).then((/** @type {any} */ summary) => {
            setSelected((/** @type {any} */ current) => {
              /** @type {Record<string, boolean>} */
              var keep = {};
              for (let index = 0; index < summary.failures.length; index += 1) {
                if (current[summary.failures[index].entryId]) {
                  keep[summary.failures[index].entryId] = true;
                }
              }
              return keep;
            });
            setConfirmPurge(null);
            refresh();
            props.bump?.();
            if (kind === "purge") props.onPurged?.(undefined);
            // 批量恢复全绿时同样「完成即关框」（U2-17 的批量版）；有失败就留在面板里看清单。
            if (kind === "restore" && summary.failures.length === 0) {
              props.onBatchRestoreDone?.(summary);
            }
          });
        };

        var toolbar = h(
          "div",
          { className: "dsh-sdel-toolbar", "data-session-delete-toolbar": "" },
          h(Check, {
            checked: allSelected,
            disabled: batchRunning || entries.length === 0,
            label:
              selectedIds.length > 0
                ? props.t("trash.selectCount", { n: selectedIds.length, total: entries.length })
                : props.t("trash.selectAll"),
            onChange: (/** @type {any} */ next) => {
              /** @type {Record<string, boolean>} */
              var map = {};
              if (next) {
                for (let index = 0; index < entries.length; index += 1) {
                  map[entries[index].entryId] = true;
                }
              }
              setSelected(map);
            },
          }),
          h("span", { style: { flex: 1 } }),
          h(
            Btn,
            {
              disabled: batchRunning || selectedIds.length === 0,
              action: "batch-restore",
              onClick: () => startBatch(selectedIds, "restore"),
            },
            props.t("trash.restoreMany", { n: selectedIds.length }),
          ),
          h(
            Btn,
            {
              variant: "danger",
              disabled: batchRunning || selectedIds.length === 0,
              action: "batch-purge",
              onClick: () => setConfirmPurge("__batch__"),
            },
            props.t("trash.purgeMany", { n: selectedIds.length }),
          ),
        );

        var batchLine = batch
          ? h(
              "div",
              { className: "dsh-sdel-batch", "data-session-delete-batch": "" },
              h(
                "span",
                { role: "status" },
                batch.running
                  ? props.t("batch.progress", { done: batch.done, total: batch.total })
                  : props.t("batch.done", {
                      ok: batch.total - batch.failures.length,
                      total: batch.total,
                    }),
              ),
              batch.failures.length > 0
                ? h(
                    "span",
                    { style: { color: T.danger }, "data-session-delete-batch-failed": "" },
                    props.t("batch.failed", { n: batch.failures.length }),
                  )
                : null,
              batch.partials > 0
                ? h(
                    "span",
                    { style: { color: T.danger }, "data-session-delete-batch-partial": "" },
                    props.t("batch.partial", { n: batch.partials }),
                  )
                : null,
              batch.running
                ? h(
                    Btn,
                    {
                      tight: true,
                      onClick: () => {
                        batchControl.current.stop = true;
                      },
                    },
                    props.t("batch.stop"),
                  )
                : null,
            )
          : null;

        var confirmLine =
          confirmPurge === "__batch__"
            ? h(
                "div",
                { className: "dsh-sdel-confirm", "data-session-delete-confirm-row": "" },
                h("span", null, props.t("trash.purgeManyConfirm", { n: selectedIds.length })),
                h(
                  Btn,
                  {
                    tight: true,
                    variant: "danger",
                    action: "batch-purge-confirm",
                    onClick: () => startBatch(selectedIds, "purge"),
                  },
                  props.t("panel.purge"),
                ),
                h(
                  Btn,
                  {
                    tight: true,
                    action: "batch-purge-cancel",
                    onClick: () => setConfirmPurge(null),
                  },
                  props.t("panel.cancelConfirm"),
                ),
              )
            : null;

        var rows = [];
        for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
          const entry = entries[entryIndex];
          const confirmThis = confirmPurge === entry.entryId;
          rows.push(
            h(
              "div",
              {
                key: entry.entryId,
                className: "dsh-sdel-row",
                "data-session-delete-row": String(entry.entryId),
                "data-session-delete-row-session": String(entry.sessionId ?? ""),
              },
              h(Check, {
                checked: Boolean(selected[entry.entryId]),
                disabled: batchRunning,
                onChange: () =>
                  setSelected((/** @type {any} */ current) => ({
                    ...current,
                    [entry.entryId]: !current[entry.entryId],
                  })),
              }),
              h(
                "span",
                { className: "dsh-sdel-row-text" },
                h(
                  "span",
                  {
                    className: "dsh-sdel-row-title dsh-sdel-truncate",
                    title: entry.title || entry.sessionId,
                    "data-session-delete-row-title": "",
                  },
                  entry.title || entry.sessionId,
                ),
                h(
                  "span",
                  { className: "dsh-sdel-row-meta", "data-session-delete-row-meta": "" },
                  `${props.t("panel.size", { size: formatBytes(entry.bytes) })} · ${props.t("panel.trashedAt", { time: formatTime(entry.trashedAt) })}`,
                ),
              ),
              confirmThis
                ? h(
                    "span",
                    {
                      className: "dsh-sdel-row-actions dsh-sdel-row-actions--open",
                      "data-session-delete-row-actions": "confirm",
                    },
                    h(
                      Btn,
                      {
                        tight: true,
                        variant: "danger",
                        action: "row-purge-confirm",
                        onClick: () => doPurge(entry.entryId, entry.sessionId),
                      },
                      props.t("panel.purgeConfirm"),
                    ),
                    h(
                      Btn,
                      {
                        tight: true,
                        action: "row-purge-cancel",
                        onClick: () => setConfirmPurge(null),
                      },
                      props.t("panel.cancelConfirm"),
                    ),
                  )
                : h(
                    "span",
                    { className: "dsh-sdel-row-actions", "data-session-delete-row-actions": "" },
                    h(
                      Btn,
                      {
                        tight: true,
                        action: "row-restore",
                        disabled: busyId === entry.entryId || batchRunning,
                        onClick: () => doRestore(entry.entryId, entry.sessionId),
                      },
                      props.t("panel.restore"),
                    ),
                    h(
                      Btn,
                      {
                        tight: true,
                        variant: "danger",
                        action: "row-purge",
                        disabled: busyId === entry.entryId || batchRunning,
                        onClick: () => setConfirmPurge(entry.entryId),
                      },
                      props.t("panel.purge"),
                    ),
                  ),
            ),
          );
        }

        var body = h(
          React.Fragment,
          null,
          readOnly
            ? h(
                "div",
                {
                  style: { color: T.danger, marginBottom: "10px" },
                  "data-session-delete-readonly": "",
                },
                props.t("panel.readOnly"),
              )
            : null,
          error
            ? h(
                "div",
                {
                  style: { color: T.danger, marginBottom: "10px" },
                  "data-session-delete-error": "",
                },
                error,
              )
            : null,
          restoreDetail
            ? h(
                "div",
                {
                  className: "dsh-sdel-restore-detail",
                  "data-session-delete-restore-detail": "",
                  role: "alert",
                  style: {
                    border: `1px solid ${T.border}`,
                    borderRadius: "8px",
                    padding: "8px 10px",
                    marginBottom: "10px",
                    fontSize: "12px",
                    color: T.dim,
                  },
                },
                h(
                  "div",
                  { style: { color: T.danger, fontWeight: 600, marginBottom: "4px" } },
                  props.t("restore.detail.title"),
                ),
                restoreDetail.failures.map((/** @type {any} */ item, /** @type {number} */ index) =>
                  h(
                    "div",
                    {
                      key: `restore-failure-${index}`,
                      className: "dsh-sdel-truncate",
                      title: `${item.label}：${item.detail}`,
                      "data-session-delete-restore-failure": item.id,
                    },
                    `${item.label}：${item.detail}`,
                  ),
                ),
                restoreDetail.result?.wasLive === true
                  ? h(
                      "div",
                      { style: { marginTop: "6px", color: T.faint } },
                      props.t("restore.busyHint"),
                    )
                  : null,
                h(
                  "div",
                  { style: { marginTop: "8px" } },
                  h(
                    Btn,
                    {
                      tight: true,
                      action: "restore-retry",
                      disabled: retrying,
                      onClick: retryFailedRefs,
                    },
                    retrying ? props.t("restore.detail.retrying") : props.t("restore.detail.retry"),
                  ),
                ),
              )
            : null,
          entries.length === 0
            ? h(
                "div",
                { "data-session-delete-panel": "", "data-session-delete-empty": "" },
                h("div", { style: { color: T.dim, padding: "12px 0" } }, props.t("panel.empty")),
              )
            : h(
                "div",
                { className: "dsh-sdel-panel", "data-session-delete-panel": "" },
                toolbar,
                confirmLine,
                batchLine,
                h("div", { className: "dsh-sdel-list", "data-session-delete-list": "" }, rows),
              ),
          (data?.unknown?.length ?? 0) > 0
            ? h(
                "div",
                {
                  style: { color: T.faint, fontSize: "12px", marginTop: "8px" },
                  "data-session-delete-unknown": "",
                },
                props.t("panel.unknown", { n: data.unknown.length }),
              )
            : null,
          (data?.pending?.length ?? 0) > 0
            ? h(
                "div",
                {
                  style: { color: T.faint, fontSize: "12px", marginTop: "4px" },
                  "data-session-delete-pending": "",
                },
                props.t("panel.pending", { n: data.pending.length }),
              )
            : null,
        );

        return h(
          Dialog,
          {
            onClose: () => {
              if (batchRunning) return;
              props.panelStore.set(false);
            },
            closeLabel: props.t("panel.close"),
            title: props.t("panel.title"),
            footer: h(
              Btn,
              {
                onClick: () => {
                  props.panelStore.set(false);
                },
                disabled: batchRunning,
              },
              props.t("panel.close"),
            ),
          },
          body,
        );
      }

      /**
       * 一条操作回执：摘要一行，展开后逐项列出引用/校验结果（USIM-U3-05）。
       * 用户被 toast 指引来「详见操作回执」，这里就必须真的能查到是哪一处没通过，
       * 并且对恢复回执提供「重试未通过的引用」。
       */
      function ReceiptRow(/** @type {any} */ props) {
        var receipt = props.receipt || {};
        var retryingState = React.useState(false);
        var retrying = retryingState[0];
        var setRetrying = retryingState[1];
        var noteState = React.useState(null);
        var note = noteState[0];
        var setNote = noteState[1];
        var refs = Array.isArray(receipt.refs) ? receipt.refs : [];
        var checks = Array.isArray(receipt.checks) ? receipt.checks : [];
        var failures = restoreFailures(receipt);
        var action = String(receipt.action || "");
        // B1（复审）：没有 `expected` 快照的旧回执不能重检——服务端也会拒绝，
        // 这里先不给按钮，别让用户点出一个假的「重检通过」。
        var hasSnapshot = receipt.expected !== null && typeof receipt.expected === "object";
        var retryable =
          failures.length > 0 &&
          (action === "restore" || action === "restore-recheck") &&
          typeof receipt.sessionId === "string" &&
          hasSnapshot &&
          typeof props.call === "function";

        /** @type {any[]} */
        var detailLines = [];
        /** @param {string} title @param {any[]} items @param {string} keyPrefix */
        var pushGroup = (title, items, keyPrefix) => {
          if (items.length === 0) return;
          detailLines.push(
            h(
              "div",
              { key: `${keyPrefix}-title`, style: { color: T.faint, marginTop: "4px" } },
              title,
            ),
          );
          items.forEach((/** @type {any} */ item, /** @type {number} */ index) => {
            var status = String(item?.status || "");
            var label = String(item?.label || item?.id || "");
            var detail = item?.detail ? String(item.detail) : "";
            var mark = status === "ok" ? "✓" : status === "failed" ? "✗" : "·";
            detailLines.push(
              h(
                "div",
                {
                  key: `${keyPrefix}-${index}`,
                  style: { color: status === "failed" ? T.danger : T.dim },
                  "data-session-delete-receipt-item": `${item?.id || ""}:${status}`,
                },
                `${mark} ${label}${detail ? `：${detail}` : ""}${item?.retried === true ? `（${props.t("restore.detail.retried")}）` : ""}`,
              ),
            );
          });
        };
        pushGroup(props.t("receipt.refs"), refs, "refs");
        // trash 回执的引用清单在 `removed` 里（N3）：两者都渲染，文案才对得上
        // README 的「show every reference and check」。
        var removed = Array.isArray(receipt.removed) ? receipt.removed : [];
        pushGroup(props.t("receipt.removed"), removed, "removed");
        pushGroup(props.t("receipt.checks"), checks, "checks");

        var summaryText = `${formatTime(receipt.at)} · ${action} · ${String(receipt.title || receipt.sessionId || "")}`;
        if (refs.length > 0 || checks.length > 0) {
          summaryText +=
            failures.length > 0
              ? ` · ${props.t("receipt.summary.partial", { n: failures.length })}`
              : ` · ${props.t("receipt.summary.ok")}`;
        }

        return h(
          "details",
          {
            className: "dsh-sdel-receipt",
            "data-session-delete-receipt": String(receipt.id || ""),
            style: { padding: "2px 0" },
          },
          h("summary", { className: "dsh-sdel-truncate", title: summaryText }, summaryText),
          detailLines.length > 0
            ? h(
                "div",
                { style: { padding: "4px 0 4px 12px", fontSize: "12px", lineHeight: 1.5 } },
                detailLines,
              )
            : null,
          receipt.wasLive === true
            ? h(
                "div",
                { style: { padding: "0 0 4px 12px", fontSize: "12px", color: T.faint } },
                props.t("restore.busyHint"),
              )
            : null,
          retryable
            ? h(
                "div",
                { style: { padding: "0 0 4px 12px" } },
                h(
                  Btn,
                  {
                    tight: true,
                    action: "receipt-restore-retry",
                    disabled: retrying,
                    onClick: () => {
                      if (retrying) return;
                      setRetrying(true);
                      props
                        .call("recheckRestore", {
                          receiptId: typeof receipt.id === "string" ? receipt.id : undefined,
                          sessionId: receipt.sessionId,
                        })
                        .then((/** @type {any} */ result) => {
                          setRetrying(false);
                          var left = restoreFailures(result);
                          setNote(
                            left.length === 0
                              ? props.t("restore.retry.ok")
                              : props.t("restore.retry.partial", { n: left.length }),
                          );
                          props.onChanged?.();
                        })
                        .catch((/** @type {any} */ reason) => {
                          setRetrying(false);
                          setNote(errorText(reason));
                        });
                    },
                  },
                  retrying ? props.t("restore.detail.retrying") : props.t("restore.detail.retry"),
                ),
                note
                  ? h("div", { style: { color: T.faint, marginTop: "4px" } }, String(note))
                  : null,
              )
            : null,
        );
      }

      /**
       * 设置页「会话回收站」：偏好 + 回收站概览 + 维护（体检/回执/审计）。
       * 原来这四块是回收站面板里的四个页签，搬到这里后主面板只剩一件事。
       * 设置页体检结论的页面级缓存：重开设置页复用，不重复扫全库（AUD-SD-08）。
       */
      var settingsHealthCache = createSettingsCache();

      function SettingsSection(/** @type {any} */ props) {
        var prefsState = useStore(props.prefsStore);
        var prefs = prefsState[0];
        var infoState = React.useState(null);
        var info = infoState[0];
        var setInfo = infoState[1];
        var healthState = React.useState(settingsHealthCache.health);
        var health = healthState[0];
        var setHealth = healthState[1];
        var healthErrorState = React.useState(null);
        var healthError = healthErrorState[0];
        var setHealthError = healthErrorState[1];
        var receiptsState = React.useState(null);
        var receipts = receiptsState[0];
        var setReceipts = receiptsState[1];
        var auditState = React.useState(null);
        var audit = auditState[0];
        var setAudit = auditState[1];
        var scanningState = React.useState(false);
        var scanning = scanningState[0];
        var setScanning = scanningState[1];
        var cleaningState = React.useState(false);
        var cleaning = cleaningState[0];
        var setCleaning = cleaningState[1];
        var confirmCleanState = React.useState(false);
        var confirmClean = confirmCleanState[0];
        var setConfirmClean = confirmCleanState[1];
        var msgState = React.useState("");
        var message = msgState[0];
        var setMessage = msgState[1];
        /**
         * 保存状态（[plugin-conventions §7.2.6]）：偏好是自动保存的，改完必须能确认落盘结果。
         * state: clean | saving | saved | error（error 保留最后一次写入，可重试）。
         */
        var saveStateHook = React.useState({
          state: "clean",
          errorText: "",
          retryable: false,
        });
        var save = saveStateHook[0];
        var setSave = saveStateHook[1];
        var saveTimerRef = React.useRef(null);
        var lastSaveRef = React.useRef(null);

        var loader = React.useMemo(
          () =>
            createSettingsLoader(
              props.call,
              {
                setInfo: setInfo,
                setReceipts: setReceipts,
                setAudit: setAudit,
                setHealth: setHealth,
                setHealthError: setHealthError,
                setMessage: setMessage,
              },
              settingsHealthCache,
            ),
          [],
        );

        React.useEffect(() => {
          // 只拉轻量数据；体检是用户动作（曾经一挂载就跑全库扫描，见 AUD-SD-08）。
          void loader.load();
        }, []);

        var entries = info?.entries || [];
        var totalBytes = 0;
        for (let index = 0; index < entries.length; index += 1) {
          totalBytes += Number(entries[index].bytes) || 0;
        }
        var cascade = prefs ? prefs.cascadeChildren === true : false;

        /** 保存成功：短暂显示「已保存」，之后回落「· 已保存」。 */
        var markSaveOk = () => {
          if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
          setSave({ state: "saved", errorText: "", retryable: false });
          saveTimerRef.current = setTimeout(() => {
            saveTimerRef.current = null;
            setSave({ state: "clean", errorText: "", retryable: false });
          }, SETTINGS_SAVE_TIMING.resetMs);
        };

        /**
         * 写偏好：仍然乐观更新（勾选立刻生效），但把 RPC 结果如实反映到状态行；
         * 失败保留最后一次写入，状态行进给「重试」。
         * @param {boolean} next
         */
        var writePrefs = (next) => {
          props.prefsStore.set({ cascadeChildren: next });
          setSave({ state: "saving", errorText: "", retryable: false });
          lastSaveRef.current = next;
          props.call("setPrefs", { cascadeChildren: next }).then(
            () => {
              markSaveOk();
            },
            (/** @type {any} */ reason) => {
              setSave({ state: "error", errorText: errorText(reason), retryable: true });
            },
          );
        };

        var setCascade = (/** @type {any} */ next) => {
          writePrefs(next === true);
        };

        var runScan = () => {
          setScanning(true);
          loader.scanHealth().then(() => {
            setScanning(false);
          });
        };

        var cleanable = health?.ok ? health.cleanable : null;
        var cleanRows = [];
        if (confirmClean && cleanable && cleanable.total > 0) {
          cleanRows.push(
            h(
              "div",
              { key: "confirm", style: { display: "flex", gap: "8px", alignItems: "center" } },
              h(
                "span",
                { style: { color: T.danger, fontSize: "12px" } },
                props.t("settings.health.cleanConfirm", { n: cleanable.total }),
              ),
              h(
                Btn,
                {
                  tight: true,
                  variant: "danger",
                  action: "health-clean",
                  disabled: cleaning,
                  onClick: () => {
                    setCleaning(true);
                    props
                      .call("cleanHealth", { classes: ["archived", "pinned", "workspace"] })
                      .then((/** @type {any} */ result) => {
                        setCleaning(false);
                        setConfirmClean(false);
                        setMessage(props.t("settings.health.cleaned", { n: result.total }));
                        // 刚清理过，缓存里的数字已经不对了：重新扫一次让结论刷新。
                        return loader.scanHealth();
                      })
                      .catch((/** @type {any} */ reason) => {
                        setCleaning(false);
                        setMessage(errorText(reason));
                      });
                  },
                },
                props.t("settings.health.clean", { n: cleanable.total }),
              ),
              h(
                Btn,
                {
                  tight: true,
                  action: "health-clean-cancel",
                  onClick: () => setConfirmClean(false),
                },
                props.t("confirm.cancel"),
              ),
            ),
          );
        }

        return h(
          "div",
          { className: "dsh-sdel-settings", "data-session-delete-settings": "" },
          h(
            "div",
            { className: "dsh-sdel-group", "data-session-delete-group": "delete" },
            props.t("settings.group.delete"),
          ),
          h(SettingRow, {
            anchor: "cascade",
            title: props.t("settings.cascade.title"),
            description: props.t("settings.cascade.desc"),
            action: h(Toggle, {
              checked: cascade,
              label: props.t("settings.cascade.title"),
              onChange: setCascade,
            }),
          }),
          h(SettingRow, {
            anchor: "cascade-reset",
            title: "",
            description: null,
            action: h(
              Btn,
              {
                tight: true,
                action: "cascade-reset",
                disabled: !cascade,
                onClick: () => {
                  setCascade(false);
                  setMessage(props.t("settings.cascade.resetDone"));
                },
              },
              props.t("settings.cascade.reset"),
            ),
          }),
          h(
            "div",
            { className: "dsh-sdel-group", "data-session-delete-group": "trash" },
            props.t("settings.group.trash"),
          ),
          h(SettingRow, {
            anchor: "trash",
            title: props.t("settings.trash.summary", {
              n: entries.length,
              size: formatBytes(totalBytes),
            }),
            description: info ? info.trashRoot : null,
            action: h(
              Btn,
              {
                tight: true,
                action: "open-trash",
                onClick: () => {
                  props.close?.();
                  props.panelStore.set(true);
                },
              },
              props.t("settings.trash.open"),
            ),
          }),
          h(
            "div",
            { className: "dsh-sdel-group", "data-session-delete-group": "maintenance" },
            props.t("settings.group.maintenance"),
          ),
          h(
            "div",
            {
              "data-session-delete-health": "",
              "data-session-delete-health-state": healthError
                ? "error"
                : scanning
                  ? "scanning"
                  : health
                    ? health.ok
                      ? "ok"
                      : "unavailable"
                    : "idle",
            },
            h(SettingRow, {
              anchor: "health",
              title: props.t("settings.health.title"),
              description: props.t("settings.health.desc"),
              action: h(
                React.Fragment,
                null,
                h(
                  Btn,
                  { tight: true, action: "health-run", disabled: scanning, onClick: runScan },
                  props.t("settings.health.run"),
                ),
                cleanable && cleanable.total > 0
                  ? h(
                      Btn,
                      {
                        tight: true,
                        action: "health-clean-confirm",
                        disabled: cleaning,
                        onClick: () => setConfirmClean(true),
                      },
                      props.t("settings.health.items", { n: cleanable.total }),
                    )
                  : null,
              ),
              children: healthError
                ? h(
                    "div",
                    { style: { color: T.danger, fontSize: "12px" } },
                    props.t("settings.health.unavailable", { reason: healthError }),
                  )
                : scanning
                  ? h(
                      "div",
                      { style: { color: T.faint, fontSize: "12px" } },
                      props.t("settings.loading"),
                    )
                  : !health
                    ? h(
                        "div",
                        { style: { color: T.faint, fontSize: "12px" } },
                        props.t("settings.health.idle"),
                      )
                    : !health.ok
                      ? h(
                          "div",
                          { style: { color: T.dim, fontSize: "12px" } },
                          props.t("settings.health.unavailable", { reason: health.reason || "" }),
                        )
                      : health.findings && health.findings.length === 0
                        ? h(
                            "div",
                            { style: { color: T.dim, fontSize: "12px" } },
                            props.t("settings.health.ok"),
                          )
                        : h(
                            "div",
                            { style: { color: T.dim, fontSize: "12px" } },
                            joinList(
                              (health.findings || []).map(
                                (/** @type {any} */ finding) => finding.label,
                              ),
                              4,
                            ),
                          ),
            }),
          ),
          cleanRows.length > 0 ? h("div", { style: { padding: "0 0 12px" } }, cleanRows) : null,
          h(
            "div",
            {
              className: "dsh-sdel-setting-row dsh-sdel-setting-row--stack",
              "data-session-delete-receipts": "",
            },
            h(
              Disclosure,
              {
                anchor: "receipts",
                label: props.t("settings.receipts.title"),
                meta: receipts ? String(receipts.length) : "",
              },
              !receipts || receipts.length === 0
                ? h("div", null, props.t("settings.receipts.empty"))
                : receipts.map((/** @type {any} */ receipt, /** @type {any} */ receiptIndex) =>
                    h(ReceiptRow, {
                      key: `receipt-${receiptIndex}`,
                      receipt: receipt,
                      call: props.call,
                      t: props.t,
                      onChanged: () => {
                        void loader.load();
                      },
                    }),
                  ),
            ),
          ),
          h(
            "div",
            {
              className: "dsh-sdel-setting-row dsh-sdel-setting-row--stack",
              "data-session-delete-audit": "",
            },
            h(Disclosure, {
              anchor: "audit",
              label: props.t("settings.audit.title"),
              meta: audit ? String(audit.length) : "",
              children:
                !audit || audit.length === 0
                  ? h("div", null, props.t("settings.audit.empty"))
                  : audit
                      .slice()
                      .reverse()
                      .map((/** @type {any} */ entry, /** @type {any} */ auditIndex) =>
                        h(
                          "div",
                          { key: `audit-${auditIndex}`, className: "dsh-sdel-truncate" },
                          `${formatTime(entry.ts)} · ${String(entry.action || "")} · ${String(entry.result || "")}${entry.detail ? ` · ${entry.detail}` : ""}`,
                        ),
                      ),
            }),
          ),
          message
            ? h(
                "div",
                {
                  style: { color: T.dim, fontSize: "12px", paddingTop: "8px" },
                  "data-session-delete-message": "",
                },
                message,
              )
            : null,
          // 保存状态行固定在本分节底部（[plugin-conventions §7.2.6]）：
          // 自动保存也要能确认「已保存」，失败给原因并可重试。
          h(
            "div",
            {
              "data-session-delete-settings-status": save.state,
              "data-state": save.state,
              role: "status",
              "aria-live": "polite",
              style: {
                display: "flex",
                gap: "8px",
                alignItems: "center",
                paddingTop: "10px",
                fontSize: "12px",
                color: save.state === "error" ? T.danger : T.dim,
              },
            },
            h(
              "span",
              null,
              save.state === "error"
                ? props.t("settings.saveFailedDetail", { reason: save.errorText })
                : save.state === "saved"
                  ? props.t("settings.saved")
                  : save.state === "saving"
                    ? props.t("settings.saving")
                    : `· ${props.t("settings.saved")}`,
            ),
            save.state === "error" && save.retryable === true
              ? h(
                  "button",
                  {
                    type: "button",
                    className: "dsh-sdel-btn dsh-sdel-btn--tight",
                    style: { padding: "2px 8px", borderRadius: "8px", fontSize: "12px" },
                    "data-session-delete-settings-retry": "",
                    onClick: () => {
                      if (lastSaveRef.current !== null) writePrefs(lastSaveRef.current);
                    },
                  },
                  props.t("settings.retry"),
                )
              : null,
          ),
        );
      }

      function TrashToast(/** @type {any} */ props) {
        var toastState = useStore(props.toastStore);
        var toast = toastState[0];
        var entryId = toast ? toast.entryId : null;
        var text = toast ? toast.text : null;
        var isError = toast?.error === true;
        var shownState = React.useState(false);
        var shown = shownState[0];
        var setShown = shownState[1];
        var restoreState = React.useState(false);
        var restoring = restoreState[0];
        var setRestoring = restoreState[1];

        React.useEffect(() => {
          if (!toast) {
            setShown(false);
            return undefined;
          }
          var raise = setTimeout(() => {
            setShown(true);
          }, 10);
          // 失败要能读到：错误 toast 不自动消失（AUD-SD-09 之前 6 秒就没了）。
          var timer =
            toast.error === true
              ? null
              : setTimeout(() => {
                  props.toastStore.set(null);
                }, 6000);
          return () => {
            clearTimeout(raise);
            if (timer !== null) clearTimeout(timer);
          };
        }, [toast]);

        if (!toast) return null;
        return h(
          "div",
          {
            "data-session-delete-toast": isError ? "error" : "ok",
            role: isError ? "alert" : "status",
            style: {
              position: "fixed",
              bottom: "24px",
              right: "24px",
              zIndex: 2147000000,
              background: T.toastBg,
              color: isError ? T.danger : T.toastText,
              border: `1px solid ${isError ? T.danger : T.border}`,
              borderRadius: "10px",
              padding: "10px 14px",
              fontSize: "13px",
              boxShadow: "0 10px 30px rgba(0,0,0,0.35)",
              display: "flex",
              alignItems: "center",
              gap: "12px",
              maxWidth: "min(520px, 92vw)",
              opacity: shown ? 1 : 0,
              transform: shown ? "translateY(0)" : "translateY(8px)",
              transition: "opacity .18s ease, transform .18s ease",
            },
          },
          h(
            "span",
            { "data-session-delete-toast-text": "" },
            text ? text : props.t("confirm.done"),
          ),
          isError
            ? h(
                Btn,
                {
                  tight: true,
                  action: "toast-dismiss",
                  onClick: () => props.toastStore.set(null),
                },
                props.t("panel.close"),
              )
            : null,
          entryId
            ? h(
                Btn,
                {
                  disabled: restoring,
                  action: "undo",
                  onClick: () => {
                    setRestoring(true);
                    props
                      .call("restore", { entryId: toast.entryId })
                      .then((/** @type {any} */ result) => {
                        setRestoring(false);
                        var notice = restoreNotice(result, props.t);
                        if (notice) {
                          // 会话回来了但引用没全回来：说清楚，别让人以为完整撤销了。
                          props.toastStore.set({ text: notice, error: true });
                          return;
                        }
                        props.toastStore.set(null);
                        props.onRestored?.(result?.sessionId);
                        props.bump?.();
                      })
                      .catch((/** @type {any} */ reason) => {
                        setRestoring(false);
                        // 撤销失败曾经完全静默（AUD-SD-09）：现在留在 toast 里直到用户关掉。
                        props.toastStore.set({
                          text: props.t("toast.undoFailed", { message: errorText(reason) }),
                          error: true,
                        });
                      });
                  },
                },
                props.t("confirm.undo"),
              )
            : null,
        );
      }

      /** 面板打开后的轮询间隔：外部（agent 工具 / 另一个窗口）改了回收站也要跟上。 */
      function DeleteSessionMenuItem(/** @type {any} */ props) {
        var menuState =
          typeof props.useMenuOpenState === "function"
            ? props.useMenuOpenState()
            : [false, () => {}];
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

      /**
       * 共享侧栏 footer 的实测事实（与 dsh-mobile 同一条容量契约 v1）：
       * 宿主只给 wide；占位数与行宽由本按钮只读测量，不修改宿主 DOM。
       * @param {any} button
       * @returns {{ row: any, lane: boolean, wrapped: boolean, count: number, rowWidth: number }}
       */
      function measureFooterSeat(button) {
        const noFacts = { row: null, lane: false, wrapped: false, count: 0, rowWidth: NaN };
        if (!button || typeof window.getComputedStyle !== "function") return noFacts;
        const styleOf = window.getComputedStyle.bind(window);
        let node = button;
        while (node?.parentElement) {
          const row = node.parentElement;
          const style = styleOf(row);
          if (style.display === "contents") {
            node = row;
            continue;
          }
          if (style.display !== "flex" && style.display !== "inline-flex") {
            if (row.children.length === 1) {
              node = row;
              continue;
            }
            return noFacts;
          }
          const facts = {
            row: row,
            lane: String(style.flexDirection || "").indexOf("row") === 0,
            wrapped: (style.flexWrap || "nowrap") !== "nowrap",
            count: 1,
            rowWidth: row.clientWidth,
          };
          if (!facts.lane) return facts;
          const collect = (/** @type {any} */ container) => {
            for (let index = 0; index < container.children.length; index += 1) {
              const child = container.children[index];
              const childStyle = styleOf(child);
              if (childStyle.display === "contents") {
                collect(child);
                continue;
              }
              if (child.contains(button)) continue;
              if (childStyle.position === "fixed" || childStyle.position === "absolute") continue;
              const rect = child.getBoundingClientRect();
              if (!(rect.width > 0 && rect.height > 0)) continue;
              facts.count += 1;
            }
          };
          collect(row);
          return facts;
        }
        return noFacts;
      }

      /** 侧栏底部的固定入口（slot: sidebar.footer.action，list，props 带 wide）。 */
      function TrashFooterButton(/** @type {any} */ props) {
        var buttonRef = React.useRef(null);
        var seatState = React.useState(props.wide ? "label" : "icon");
        var seatForm = seatState[0];
        var setSeatForm = seatState[1];
        var sharedState = React.useState(false);
        var shared = sharedState[0];
        var setShared = sharedState[1];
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
        React.useEffect(() => {
          const button = buttonRef.current;
          if (!button) return;
          if (!props.wide) {
            setSeatForm("icon");
            setShared(false);
            return;
          }
          /** @type {any} */
          let observed = null;
          /** @type {any} */
          let resize;
          /** @type {any} */
          let mutations;
          let applying = false;
          const check = () => {
            if (applying) return;
            applying = true;
            try {
              const facts = measureFooterSeat(button);
              const nextForm = footerFormForFacts(facts, true);
              setSeatForm(nextForm);
              setShared(nextForm === "label" && facts.count > 1);
              if (facts.row === observed) return;
              if (resize) resize.disconnect();
              if (mutations) mutations.disconnect();
              resize = undefined;
              mutations = undefined;
              observed = facts.row;
              if (!observed) return;
              if (typeof ResizeObserver === "function") {
                resize = new ResizeObserver(check);
                resize.observe(observed);
                resize.observe(button);
              }
              if (typeof MutationObserver === "function") {
                mutations = new MutationObserver(check);
                mutations.observe(observed, {
                  childList: true,
                  subtree: true,
                  attributes: true,
                  attributeFilter: ["style", "class", "hidden"],
                });
              }
            } finally {
              applying = false;
            }
          };
          check();
          window.addEventListener("resize", check);
          return () => {
            window.removeEventListener("resize", check);
            if (resize) resize.disconnect();
            if (mutations) mutations.disconnect();
          };
        }, [props.wide]);

        var label =
          props.t("footer.trash") + (typeof count === "number" && count > 0 ? ` (${count})` : "");
        return h(
          "button",
          {
            type: "button",
            title: label,
            "aria-label": label,
            onClick: () => props.openPanel(),
            ref: buttonRef,
            className:
              "dsh-sdel-footer" +
              (seatForm === "icon" ? " is-icon" : "") +
              (shared ? " is-shared" : ""),
            "data-session-delete-footer": "",
            "data-session-delete-footer-form": seatForm,
          },
          typeof IconTrash === "function"
            ? h(IconTrash, { size: seatForm === "icon" ? 18 : 16 })
            : h("span", null, "Trash"),
          seatForm === "label"
            ? h("span", { className: "dsh-sdel-footer-label" }, props.t("footer.trash"))
            : null,
          seatForm === "label" && typeof count === "number" && count > 0
            ? h(
                "span",
                {
                  "data-session-delete-count": "",
                  "data-session-delete-count-value": String(count),
                  style: {
                    marginLeft: "auto",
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

      /**
       * 加载回收站面板的数据。抽出来是为了单测能直接驱动它 —— 面板的加载失败
       * 不许把整个浮层（确认框、toast）一起拖死，这个行为必须在没有浏览器的地方也能验证。
       * @param {(method: string, request?: any) => Promise<any>} call
       * @param {{ setData?: (value: any) => void, setReadOnly?: (value: boolean) => void,
       *   setError?: (value: string | null) => void }} sinks
       * @returns {{ load: () => Promise<any>, loadHealth: () => Promise<void> }}
       */

      return {
        DeleteConfirm,
        DeleteSessionMenuItem,
        TrashFooterButton,
        TrashPanel,
        ReceiptRow,
        SettingsSection,
        TrashToast,
      };
    };
  },
});
