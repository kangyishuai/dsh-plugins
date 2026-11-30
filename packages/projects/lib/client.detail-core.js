// @ts-check
// client 半的**详情页核心状态与回调**（chunk）：页签 / 数据加载 / 草稿 / 路线 / 删除 / 授权 /
// 清理 / 回收站 / 目录编辑等 92 个绑定。
//
// 为什么独立成文件（ADR 0030 Stage 4i）：这是 `ProjectDetail` 里最后一块大的 `useState`/`useCallback`
// （721 行）。搬法与 Stage 4c/4d 相同：chunk 导出自定义 hook，靠 `ProjectDetailSafe` 的就绪门禁
// 保证 hooks 顺序稳定；顺序上它必须**先于** coordinator / overview 两个 hook 运行
// （后两者通过 ctx 读它产出的状态）。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.detail-core.js",
  factory() {
    /**
     * @param {Record<string, any>} deps 模块级工具（见 client.js 的调用点）
     * @returns {(ctx: Record<string, any>) => Record<string, any>}
     */
    return function createDetailCore(deps) {
      var useState = deps.useState;
      var useEffect = deps.useEffect;
      var useCallback = deps.useCallback;
      var useRef = deps.useRef;
      var text = deps.text;
      var call = deps.call;

      /**
       * @param {Record<string, any>} ctx 实例级依赖（api / t / project / props，见 client.js）
       * @returns {Record<string, any>}
       */
      function useDetailCore(ctx) {
        var props = ctx.props;
        var api = props.api;
        var t = props.t;
        var project = props.project;
        var collapsedInitRef = ctx.collapsedInitRef;
        var formatBytes = ctx.formatBytes;
        var MAX_CONTEXT_DIRS = ctx.MAX_CONTEXT_DIRS;
        var setCollapsedGroups = ctx.setCollapsedGroups;
        var useModalLayer = ctx.useModalLayer;
        const tabState = useState("threads");
        const tab = tabState[0];
        const setTab = tabState[1];
        // 换项目/重进详情时回到「线程」：否则上次停在「审计」会让人误以为项目里没有线程
        useEffect(() => {
          setTab("threads");
        }, [project.id, setTab]);
        const dataState = useState({
          loading: true,
          error: "",
          threads: [],
          content: null,
        });
        const data = dataState[0];
        const setData = dataState[1];

        // M4：快捷键（Claude 的 P/R/A/D 思路；这里落到右栏四个视图）。
        // 只在没在输入框里时生效，避免打字被劫持。
        useEffect(() => {
          if (typeof window === "undefined") return undefined;
          const onKeyDown = (/** @type {any} */ event) => {
            if (event?.defaultPrevented || event?.metaKey || event?.ctrlKey || event?.altKey)
              return;
            const target = event?.target;
            const tag = String(target?.tagName ?? "").toLowerCase();
            if (
              tag === "input" ||
              tag === "textarea" ||
              tag === "select" ||
              target?.isContentEditable
            )
              return;
            const key = String(event?.key ?? "").toLowerCase();
            const next =
              key === "p"
                ? "threads"
                : key === "l"
                  ? "library"
                  : key === "r"
                    ? "routines"
                    : key === "v"
                      ? "views"
                      : "";
            if (next === "") return;
            setTab(next);
          };
          window.addEventListener("keydown", onKeyDown);
          return () => window.removeEventListener("keydown", onKeyDown);
        }, [setTab]);

        const load = useCallback(
          (/** @type {boolean} */ silent) => {
            // 静默刷新：后台轮询不把整页切回「加载中…」，否则行/锚点会周期性消失
            if (silent !== true) {
              setData((/** @type {any} */ prev) => ({ ...prev, loading: true, error: "" }));
            }
            Promise.all([
              call(api.ctx, "progress", { projectId: project.id }),
              call(api.ctx, "getProjectContent", { projectId: project.id }),
              // 审计不再进详情页（§7.3 外迁到设置 Debug），这里不再轮询 listAudit。
              call(api.ctx, "listApprovals", { projectId: project.id }),
              call(api.ctx, "uiState"),
              // B2：协调者区（F9/F11）+ 模型目录（F24）
              call(api.ctx, "coordinatorView", { projectId: project.id }),
              call(api.ctx, "modelCatalog"),
              call(api.ctx, "prPollState"),
              // P0 复审：policy / threadDefaults 的写路径必须能回读——只刷 progress 不够，
              // 父级传进来的 project 是打开详情那一刻的快照，得自己再取一次项目记录。
              call(api.ctx, "getProject", { projectId: project.id }).catch(() => null),
              // B4：右栏「定时任务」段的计数（F36）与提醒待触发数（F30）
              call(api.ctx, "routinesView", { projectId: project.id }).catch(() => null),
              call(api.ctx, "remindersView", { projectId: project.id }).catch(() => null),
              // B5 · F33/F34：Library 视图（文件面 workspaceFiles + 产物面 artifacts / 自存映射）
              call(api.ctx, "libraryView", { projectId: project.id }).catch(() => null),
            ]).then(
              (values) => {
                setData({
                  loading: false,
                  error: "",
                  threads: Array.isArray(values[0]?.rows) ? values[0].rows : [],
                  progress: values[0] || null,
                  projectState: values[0]?.projectState ?? project.state,
                  content: values[1] || null,
                  approvals: Array.isArray(values[2]) ? values[2] : [],
                  ui: values[3] || null,
                  coordinator: values[4] || null,
                  models: values[5] || null,
                  poll: values[6] || null,
                  liveProject: values[7] || null,
                  routines: (() => {
                    const view = values[8];
                    if (!view || view.available === false)
                      return { count: 0, summary: text(t, "routines.railUnavailable") };
                    const count = Array.isArray(view.routines) ? view.routines.length : 0;
                    return {
                      count,
                      summary:
                        count === 0
                          ? text(t, "routines.railEmpty")
                          : text(t, "routines.railCount", { count }),
                    };
                  })(),
                  reminders: values[9] || null,
                  library: values[10] || null,
                });
                // F25 折叠状态存宿主 storageDomain（跨重启保留）；读不到就当全部展开。
                // 只在首次加载时套用：否则 5s 轮询会用旧值把用户刚点的折叠弹回去。
                if (collapsedInitRef.current !== true) {
                  collapsedInitRef.current = true;
                  if (values[3] && typeof values[3].collapsedGroups === "object") {
                    setCollapsedGroups({ ...values[3].collapsedGroups });
                  }
                }
              },
              (/** @type {any} */ error) => {
                setData({
                  loading: false,
                  error: String(error?.message ?? error),
                  threads: [],
                  content: null,
                });
              },
            );
          },
          [api, project.id],
        );
        // Overview 自己会变（线程跑完一轮、宿主 pendingInput 出现）：5s 静默刷新一次。
        // 不切 loading、只更新数据；事件驱动的实时化（去掉轮询）留给 B2 的 replay 修复。
        useEffect(() => {
          const timer = setInterval(() => {
            // 后台标签页不轮询：详情页一轮是 11 个 RPC，藏着页面跑纯浪费
            const doc = typeof document === "undefined" ? null : document;
            if (doc?.hidden === true) return;
            load(true);
          }, 5000);
          return () => clearInterval(timer);
        }, [load]);
        const [threadAction, setThreadAction] = useState({ pending: "", message: "", ok: null });

        // 线程操作的两种终态（原先每个调用点手写 4 行对象）：只改状态，不改语义。
        const setThreadOk = (/** @type {string} */ message) =>
          setThreadAction({ pending: "", ok: true, message });
        const setThreadFail = (/** @type {string} */ message) =>
          setThreadAction({ pending: "", ok: false, message });
        const reclaimDir = useCallback(
          (/** @type {string} */ sessionId) => {
            setThreadAction({ pending: sessionId, message: "", ok: null });
            call(api.ctx, "reclaimThread", { sessionId }).then(
              (/** @type {any} */ result) => {
                setThreadAction({
                  pending: "",
                  ok: result?.reclaimed === true,
                  message:
                    result?.reclaimed === true
                      ? text(t, "detail.threadReclaimed")
                      : text(t, "detail.threadReclaimKept", {
                          reason: String(result?.reason ?? "?"),
                        }),
                });
                load();
              },
              (/** @type {any} */ error) =>
                setThreadAction({
                  pending: "",
                  ok: false,
                  message: text(t, "detail.threadActionFailed", {
                    reason: String(error?.message ?? error),
                  }),
                }),
            );
          },
          [api, load, setThreadAction, t],
        );
        const removeThread = useCallback(
          (/** @type {string} */ sessionId) => {
            if (threadAction.pending !== sessionId) {
              setThreadAction({ pending: sessionId, message: "", ok: null });
              return;
            }
            call(api.ctx, "detachThread", { sessionId }).then(
              (/** @type {any} */ result) => {
                // 记录删了，但 worktree/分支还在磁盘：如实提示，别让用户以为已经清干净
                setThreadAction({
                  pending: "",
                  ok: true,
                  message: result?.worktree
                    ? text(t, "detail.threadRemovedWithWorktree", { path: String(result.worktree) })
                    : text(t, "detail.threadRemoved"),
                });
                load();
                if (typeof props.onChanged === "function") props.onChanged();
              },
              (/** @type {any} */ error) =>
                setThreadAction({
                  pending: "",
                  ok: false,
                  message: text(t, "detail.threadActionFailed", {
                    reason: String(error?.message ?? error),
                  }),
                }),
            );
          },
          [api, load, props, setThreadAction, t, threadAction.pending],
        );
        const [mem, setMem] = useState({
          editing: false,
          draft: "",
          busy: false,
          message: "",
          append: "",
        });
        const saveInstructions = useCallback(() => {
          setMem((/** @type {any} */ prev) => ({ ...prev, busy: true }));
          call(api.ctx, "setProjectInstructions", {
            options: { projectId: project.id, text: mem.draft },
          }).then(
            (/** @type {any} */ result) => {
              setMem((/** @type {any} */ prev) => ({
                ...prev,
                busy: false,
                editing: false,
                message:
                  Number(result?.chars ?? 0) === 0
                    ? text(t, "detail.memoryCleared")
                    : text(t, "detail.memorySaved", { chars: Number(result?.chars ?? 0) }),
              }));
              if (typeof props.onChanged === "function") props.onChanged();
              load();
            },
            (/** @type {any} */ error) =>
              setMem((/** @type {any} */ prev) => ({
                ...prev,
                busy: false,
                message: text(t, "detail.memorySaveFailed", {
                  reason: String(error?.message ?? error),
                }),
              })),
          );
        }, [api, mem.draft, project.id, props, setMem, t]);
        const appendMemoryLine = useCallback(() => {
          const line = String(mem.append ?? "").trim();
          if (line === "") return;
          call(api.ctx, "appendMemory", { projectId: project.id, text: line }).then(
            (/** @type {any} */ result) => {
              setMem((/** @type {any} */ prev) => ({
                ...prev,
                append: "",
                message:
                  result?.added === false
                    ? text(t, "detail.memoryAppendDup")
                    : text(t, "detail.memoryAppended"),
              }));
              load();
            },
            (/** @type {any} */ error) =>
              setMem((/** @type {any} */ prev) => ({
                ...prev,
                message: text(t, "detail.memorySaveFailed", {
                  reason: String(error?.message ?? error),
                }),
              })),
          );
        }, [api, load, mem.append, project.id, setMem, t]);

        const draftState = useState("");
        const draft = draftState[0];
        const setDraft = draftState[1];
        // Claude 只有一个 composer：这里用目标切换统一「协调者 / 新线程」两条发送路
        const composerTargetState = useState("thread");
        const composerTarget = composerTargetState[0];
        const setComposerTarget = composerTargetState[1];
        // 「按规则派活」默认收起：它是补充入口，不该和 composer 抢视觉位置（Claude 只有一个输入框）
        const routeRowState = useState(false);
        const showRouteRow = routeRowState[0];
        const setShowRouteRow = routeRowState[1];
        // 主列顶部的排障信息（PR 轮询/compaction/实时监听）默认收起：
        // 参考图的主列是"对话内容优先"，这些属于诊断，折成一行摘要
        const prBarClosedState = useState("");
        const prBarClosed = prBarClosedState[0];
        const setPrBarClosed = prBarClosedState[1];
        const groupHoverState = useState("");
        const [groupHover, setGroupHover] = groupHoverState;
        const diagnosticsState = useState(false);
        const showDiagnostics = diagnosticsState[0];
        const setShowDiagnostics = diagnosticsState[1];
        const busyState = useState(false);
        const busy = busyState[0];
        const setBusy = busyState[1];

        const routeState = useState(null);
        const routeResult = routeState[0];
        const setRouteResult = routeState[1];
        const routeInput = useState("");
        const routeText = routeInput[0];
        const setRouteText = routeInput[1];
        const routeBusyState = useState(false);
        const routeBusy = routeBusyState[0];
        const setRouteBusy = routeBusyState[1];
        const dispatchRoute = useCallback(() => {
          const value = String(routeText).trim();
          if (value === "" || routeBusy) return;
          setRouteBusy(true);
          call(api.ctx, "route", { projectId: project.id, text: value }).then(
            (/** @type {any} */ result) => {
              setRouteBusy(false);
              setRouteResult(result);
              load();
            },
            (/** @type {any} */ error) => {
              setRouteBusy(false);
              setRouteResult({
                executed: false,
                reason: String(error?.message ?? error),
                decision: null,
              });
            },
          );
        }, [api, load, project.id, routeBusy, routeText, setRouteBusy, setRouteResult]);

        const deleteState = useState({ confirming: false, busy: false, impact: null });
        const del = deleteState[0];
        const setDel = deleteState[1];
        // 破坏性确认框的默认聚焦 / Tab 环 / Esc / 焦点归还统一走 useModalLayer（AUD-projects-ui-05）。
        const deleteConfirmRef = useRef(null);
        // 关闭确认框：状态复位 + 焦点还给触发它的按钮（审查：Esc 之前完全没反应）
        const closeDeleteConfirm = useCallback(() => {
          setDel({ confirming: false, busy: false, impact: null });
          const doc = typeof document === "undefined" ? null : document;
          const target = /** @type {any} */ (
            doc?.querySelector("[data-projects-delete]") ??
              doc?.querySelector("[data-projects-row-menu]")
          );
          if (target && typeof target.focus === "function") target.focus();
        }, [setDel]);
        useModalLayer({
          open: del.confirming === true,
          selector: "[data-projects-delete-confirm-panel]",
          onClose: closeDeleteConfirm,
        });
        const resolveApproval = useCallback(
          (/** @type {any} */ requestId, /** @type {any} */ status) => {
            call(api.ctx, "resolveApproval", { requestId, status }).then(
              () => load(),
              (/** @type {any} */ error) => {
                setData((/** @type {any} */ prev) => ({
                  ...prev,
                  error: String(error?.message ?? error),
                }));
              },
            );
          },
          [api, load, setData],
        );

        const execState = useState({ busy: "", ok: null, message: "" });
        const exec = execState[0];
        const setExec = execState[1];
        // 执行一次已批准的申请：这是「批准 ≠ 可执行」里那独立的一步。
        // 服务端还会再过一遍开关/阈值/幂等，所以这里不做乐观判断——把真实结果回显出来。
        const executeApproval = useCallback(
          (/** @type {any} */ requestId) => {
            setExec({ busy: requestId, ok: null, message: "" });
            call(api.ctx, "executeApproval", { requestId }).then(
              (/** @type {any} */ result) => {
                const ok = result?.executed === true;
                setExec({
                  busy: "",
                  ok,
                  message: ok
                    ? text(t, "detail.executed")
                    : text(t, "detail.refused", { reason: String(result?.reason ?? "?") }),
                });
                load();
              },
              (/** @type {any} */ error) => {
                setExec({ busy: "", ok: false, message: String(error?.message ?? error) });
              },
            );
          },
          [api, load, setExec, t],
        );

        const grantsState = useState("");
        const grantsDraft = grantsState[0];
        const setGrantsDraft = grantsState[1];
        const grants = Object.keys(project?.policy?.repoGrants ?? {});
        const setGrants = useCallback(
          (/** @type {string[]} */ next) => {
            /** @type {Record<string, true>} */
            const map = {};
            for (const key of next) map[key] = true;
            const policy = { ...(project?.policy ?? {}), repoGrants: map };
            call(api.ctx, "updateProject", { id: project.id, patch: { policy } }).then(
              () => load(),
              (/** @type {any} */ error) =>
                setData((/** @type {any} */ prev) => ({
                  ...prev,
                  error: String(error?.message ?? error),
                })),
            );
          },
          [api, load, project?.policy, project.id, setData],
        );

        const purgeState = useState({ phase: "idle", eligible: 0, kept: 0, message: "" });
        const purge = purgeState[0];
        const setPurge = purgeState[1];
        const trashState = useState({ entries: [], loaded: false, message: "" });
        const trash = trashState[0];
        const setTrash = trashState[1];
        const loadTrash = useCallback(() => {
          call(api.ctx, "listTrash", {}).then(
            (/** @type {any} */ result) =>
              setTrash((/** @type {any} */ prev) => ({
                ...prev,
                entries: Array.isArray(result?.entries) ? result.entries : [],
                loaded: true,
              })),
            (/** @type {any} */ error) =>
              setTrash((/** @type {any} */ prev) => ({
                ...prev,
                loaded: true,
                message: String(error?.message ?? error),
              })),
          );
        }, [api, setTrash]);
        const [pendingDelete, setPendingDelete] = useState({ entryId: "", confirmAll: false });
        const deleteEntry = useCallback(
          (/** @type {any} */ entry) => {
            if (pendingDelete.entryId !== entry.entryId) {
              // 两步确认：第一次点只进入确认态，避免误触不可恢复操作
              setPendingDelete({ entryId: entry.entryId, confirmAll: false });
              return;
            }
            call(api.ctx, "deleteTrashEntry", {
              options: { entryId: entry.entryId, confirm: true },
            }).then(
              (/** @type {any} */ result) => {
                setPendingDelete({ entryId: "", confirmAll: false });
                setTrash((/** @type {any} */ prev) => ({
                  ...prev,
                  entries: prev.entries.filter(
                    (/** @type {any} */ item) => item.entryId !== entry.entryId,
                  ),
                  message: text(t, "detail.trashDeleted", {
                    size: formatBytes(Number(result?.bytes ?? entry.sizeBytes)),
                  }),
                }));
                loadTrash();
              },
              (/** @type {any} */ error) =>
                setTrash((/** @type {any} */ prev) => ({
                  ...prev,
                  message: text(t, "detail.trashDeleteFailed", {
                    reason: String(error?.message ?? error),
                  }),
                })),
            );
          },
          [api, loadTrash, pendingDelete.entryId, setPendingDelete, setTrash, t],
        );
        const emptyAll = useCallback(() => {
          if (pendingDelete.confirmAll !== true) {
            setPendingDelete({ entryId: "", confirmAll: true });
            return;
          }
          call(api.ctx, "emptyTrash", { options: { confirm: true } }).then(
            (/** @type {any} */ result) => {
              setPendingDelete({ entryId: "", confirmAll: false });
              setTrash({
                entries: [],
                loaded: false,
                message: text(t, "detail.trashEmptied", { count: Number(result?.count ?? 0) }),
              });
              loadTrash();
            },
            (/** @type {any} */ error) =>
              setTrash((/** @type {any} */ prev) => ({
                ...prev,
                message: text(t, "detail.trashDeleteFailed", {
                  reason: String(error?.message ?? error),
                }),
              })),
          );
        }, [api, loadTrash, pendingDelete.confirmAll, setPendingDelete, setTrash, t]);
        const restoreEntry = useCallback(
          (/** @type {string} */ entryId) => {
            call(api.ctx, "restoreTrash", { entryId }).then(
              (/** @type {any} */ result) => {
                setTrash({
                  entries: [],
                  loaded: false,
                  message: text(t, "detail.trashRestored", {
                    name: result?.name ?? "",
                    count: result?.threadCount ?? 0,
                  }),
                });
                loadTrash();
                // 恢复的是"另一个"项目，必须刷新列表——否则用户看到"点了恢复但项目没回来"
                if (typeof props.onChanged === "function") props.onChanged();
              },
              (/** @type {any} */ error) =>
                setTrash((/** @type {any} */ prev) => ({
                  ...prev,
                  message: text(t, "detail.trashFailed", {
                    reason: String(error?.message ?? error),
                  }),
                })),
            );
          },
          [api, loadTrash, setTrash, t],
        );
        useEffect(() => {
          if (!trash.loaded) loadTrash();
        }, [trash.loaded, loadTrash]);

        const previewPurge = useCallback(() => {
          setPurge({ phase: "loading", eligible: 0, kept: 0, message: "" });
          call(api.ctx, "purgeTrash", { options: { dryRun: true, projectId: project.id } }).then(
            (/** @type {any} */ result) => {
              const eligible = Array.isArray(result?.eligible) ? result.eligible.length : 0;
              setPurge({
                phase: eligible > 0 ? "confirm" : "idle",
                eligible,
                kept: Number(result?.kept ?? 0),
                message: eligible > 0 ? "" : text(t, "detail.purgeNothing"),
              });
            },
            (/** @type {any} */ error) =>
              setPurge({
                phase: "idle",
                eligible: 0,
                kept: 0,
                message: String(error?.message ?? error),
              }),
          );
        }, [api, project.id, setPurge, t]);
        const runPurge = useCallback(() => {
          setPurge((/** @type {any} */ prev) => ({ ...prev, phase: "loading" }));
          call(api.ctx, "purgeTrash", {
            options: { dryRun: false, confirm: "purge", projectId: project.id },
          }).then(
            (/** @type {any} */ result) => {
              const ok = result?.ok === true;
              setPurge({
                phase: "idle",
                eligible: 0,
                kept: Number(result?.kept ?? 0),
                message: ok
                  ? text(t, "detail.purged", { count: (result?.purged ?? []).length })
                  : text(t, "detail.refused", { reason: String(result?.reason ?? "?") }),
              });
            },
            (/** @type {any} */ error) =>
              setPurge({
                phase: "idle",
                eligible: 0,
                kept: 0,
                message: String(error?.message ?? error),
              }),
          );
        }, [api, project.id, setPurge, t]);

        const askDelete = useCallback(() => {
          call(api.ctx, "previewDeleteProject", { id: project.id }).then(
            (/** @type {any} */ preview) =>
              setDel({ confirming: true, busy: false, impact: preview }),
            (/** @type {any} */ error) =>
              setDel({
                confirming: true,
                busy: false,
                impact: { impact: { summary: String(error?.message ?? error) } },
              }),
          );
        }, [api, project.id, setDel]);
        const confirmDelete = useCallback(() => {
          setDel((/** @type {any} */ prev) => ({ ...prev, busy: true }));
          call(api.ctx, "deleteProject", { id: project.id }).then(
            () => {
              setDel({ confirming: false, busy: false, impact: null });
              if (typeof props.onDeleted === "function") props.onDeleted();
            },
            (/** @type {any} */ error) => {
              setDel({ confirming: false, busy: false, impact: null });
              setData((/** @type {any} */ prev) => ({
                ...prev,
                error: String(error?.message ?? error),
              }));
            },
          );
        }, [api, project.id, props, setData, setDel]);

        const dirState = useState(
          project.dirs && project.dirs.length > 0 ? String(project.dirs[0]) : "",
        );
        const dirDraft = dirState[0];
        const setDirDraft = dirState[1];
        const dirInfoState = useState({ path: "", exists: false, isGit: false, writable: false });
        const dirInfo = dirInfoState[0];
        const setDirInfo = dirInfoState[1];
        const dirEditingState = useState(false);
        const dirEditing = dirEditingState[0];
        const setDirEditing = dirEditingState[1];
        // F35 多目录编辑：pending 列表在保存前只改本地；保存时一次性写回（≤10）
        const dirPendingState = useState([]);
        const dirPending = dirPendingState[0];
        const setDirPending = dirPendingState[1];
        const saveDir = useCallback(() => {
          const value = String(dirDraft).trim();
          // 相对路径/空值当场拒绝：以前会被静默存下来，直到建线程时才崩在宿主里，
          // 报错还是"cwd must be an absolute path"，用户根本对不上号（验收时踩到）
          if (value !== "" && !value.startsWith("/")) {
            setDirInfo({
              path: value,
              exists: false,
              isGit: false,
              writable: false,
              invalid: true,
            });
            return;
          }
          // F35：pending 列表 + 本次输入一次写回；去重、上限 10（后端也会拒）
          const next = [...(Array.isArray(dirPending) ? dirPending : [])];
          if (value !== "" && !next.includes(value)) {
            if (next.length >= MAX_CONTEXT_DIRS) {
              setDirInfo({
                path: value,
                exists: false,
                isGit: false,
                writable: false,
                invalid: true,
              });
              if (typeof props.onToast === "function") {
                // 文案带两个占位符（`{count}` + `{used}`）：只传 count 会让 toast 渲染出裸
                // `已加 {used} 个`（复审 A3）。
                props.onToast(
                  text(t, "detail.dirLimit", {
                    count: MAX_CONTEXT_DIRS,
                    used: Array.isArray(dirPending) ? dirPending.length : 0,
                  }),
                );
              }
              return;
            }
            next.push(value);
          }
          const primary = next[0] ?? "";
          call(api.ctx, "updateProject", {
            id: project.id,
            patch: { dirs: next },
          })
            .then(() => {
              // 绑完立刻探一次：非 git 目录意味着线程**不会隔离**，必须当场说清（走查发现静默降级）
              if (primary === "") {
                setDirInfo({ path: "", exists: false, isGit: false, writable: false });
                return;
              }
              call(api.ctx, "inspectDir", { options: { path: primary } }).then(
                (/** @type {any} */ info) => setDirInfo({ path: primary, ...info }),
                () => setDirInfo({ path: primary, exists: true, isGit: false, writable: true }),
              );
            })
            .then(() => {
              load();
              // 父级列表缓存着 project.dirs：不刷新，右栏「项目目录」值行会显示旧值
              if (typeof props.onChanged === "function") props.onChanged();
            })
            .catch((/** @type {any} */ error) => {
              setData((/** @type {any} */ prev) => ({
                ...prev,
                error: String(error?.message ?? error),
              }));
            });
        }, [api, dirDraft, dirPending, load, project.id, props, setData, setDirInfo, t]);

        const createThread = useCallback(() => {
          const task = String(draft).trim();
          if (task === "" || busy) return;
          setBusy(true);
          call(api.ctx, "createThread", { projectId: project.id, task }).then(
            (/** @type {any} */ created) => {
              setDraft("");
              setBusy(false);
              load();
              // warning 有两种：prompt-failed 才是"任务没送达"（红色）；
              // not-a-git-repository 是"没绑目录 → 跑在插件数据目录"的预期降级（中性提示，6s 自动消失）。
              // AUD-PROJ-24：项目默认模型失效时以前只写审计，用户以为默认模型生效了。
              // 现在服务端把原因放进回执的 modelWarning，这里如实提示（线程仍照常跑）。
              if (created?.modelWarning && !created?.promptFailed) {
                setThreadAction({
                  pending: "",
                  ok: false,
                  message: text(t, "detail.threadModelFailed", {
                    reason: String(created.modelWarning).slice(0, 160),
                  }),
                });
              }
              // 看结构化字段（promptFailed / promptFailureReason），**不解析 warning 文案前缀**：
              // 前缀一改解析就静默失效，界面会把「任务没送达」误报成「隔离降级」。
              if (created?.promptFailed === true) {
                const why = String(created.promptFailureReason ?? created.warning ?? "");
                setThreadFail(text(t, "detail.threadPromptFailed", { reason: why.slice(0, 120) }));
              } else if (created?.warning) {
                const warning = String(created.warning);
                setThreadOk(text(t, "detail.threadIsolationHint", { reason: warning }));
                setTimeout(() => {
                  setThreadAction((/** @type {any} */ prev) =>
                    prev?.message === text(t, "detail.threadIsolationHint", { reason: warning })
                      ? { pending: "", ok: null, message: "" }
                      : prev,
                  );
                }, 6000);
              }
            },
            (/** @type {any} */ error) => {
              setBusy(false);
              setData((/** @type {any} */ prev) => ({
                ...prev,
                error: String(error?.message ?? error),
              }));
            },
          );
        }, [api, busy, draft, load, project.id, setBusy, setDraft, setData]);

        useEffect(() => {
          load();
        }, [load]);

        // —— B2 本地状态：协调者发送 / 线程展开 / steer / 模型 / Create PR ——
        return {
          api,
          t,
          project,
          tabState,
          tab,
          setTab,
          dataState,
          data,
          setData,
          load,
          threadAction,
          setThreadOk,
          setThreadFail,
          reclaimDir,
          removeThread,
          mem,
          saveInstructions,
          appendMemoryLine,
          draftState,
          draft,
          setDraft,
          composerTargetState,
          composerTarget,
          setComposerTarget,
          routeRowState,
          showRouteRow,
          setShowRouteRow,
          prBarClosedState,
          prBarClosed,
          setPrBarClosed,
          groupHoverState,
          groupHover,
          diagnosticsState,
          showDiagnostics,
          setShowDiagnostics,
          busyState,
          busy,
          setBusy,
          routeState,
          routeResult,
          setRouteResult,
          routeInput,
          routeText,
          setRouteText,
          routeBusyState,
          routeBusy,
          setRouteBusy,
          dispatchRoute,
          deleteState,
          del,
          setDel,
          deleteConfirmRef,
          closeDeleteConfirm,
          resolveApproval,
          execState,
          exec,
          setExec,
          executeApproval,
          grantsState,
          grantsDraft,
          setGrantsDraft,
          grants,
          setGrants,
          purgeState,
          purge,
          setPurge,
          trashState,
          trash,
          setTrash,
          loadTrash,
          pendingDelete,
          deleteEntry,
          emptyAll,
          restoreEntry,
          previewPurge,
          runPurge,
          askDelete,
          confirmDelete,
          dirState,
          dirDraft,
          setDirDraft,
          dirInfoState,
          dirInfo,
          setDirInfo,
          dirEditingState,
          dirEditing,
          setDirEditing,
          dirPendingState,
          dirPending,
          setDirPending,
          saveDir,
          createThread,
          setMem,
          setThreadAction,
          setGroupHover,
        };
      }

      return useDetailCore;
    };
  },
});
