// @ts-check
// client 半的**详情页协调者与线程状态**（chunk）：发送 / 重启协调者、steer 线程、模型选择、
// Create PR、自动修复、目录提交、线程菜单悬停等 state 与回调。
//
// 为什么独立成文件（ADR 0030 Stage 4c）：这段是 `ProjectDetail` 里最大的一块**状态与回调**（524 行），
// 全是 `useState` / `useCallback` —— 搬进 chunk 必须保持 **hooks 调用顺序稳定**，所以：
//   · chunk 到货前不渲染详情（`ProjectDetailSafe` 先给占位）；到货后第一次真实渲染一次性跑这批
//     hooks，之后顺序不变；
//   · 模块级工具走 deps，逐帧变化的局部量走 ctx。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.detail-coordinator.js",
  factory() {
    /**
     * @param {Record<string, any>} deps 模块级工具（见 client.js 的调用点）
     * @returns {(ctx: Record<string, any>) => Record<string, any>}
     */
    return function createDetailCoordinator(deps) {
      var useState = deps.useState;
      var useEffect = deps.useEffect;
      var useCallback = deps.useCallback;
      var text = deps.text;
      var call = deps.call;

      /**
       * @param {Record<string, any>} ctx 逐帧的局部量与回调（见 client.js 的组装处）
       * @returns {Record<string, any>}
       */
      function useDetailCoordinator(ctx) {
        var api = ctx.api;
        var baseName = ctx.baseName;
        var data = ctx.data;
        var dirDraft = ctx.dirDraft;
        var load = ctx.load;
        var project = ctx.project;
        var props = ctx.props;
        var saveDir = ctx.saveDir;
        var setDirEditing = ctx.setDirEditing;
        var setThreadAction = ctx.setThreadAction;
        var setThreadFail = ctx.setThreadFail;
        var setThreadOk = ctx.setThreadOk;
        var t = ctx.t;
        var useModalLayer = ctx.useModalLayer;
        const coordinatorDraftState = useState("");
        const coordinatorDraft = coordinatorDraftState[0];
        const setCoordinatorDraft = coordinatorDraftState[1];
        const coordinatorBusyState = useState(false);
        const coordinatorBusy = coordinatorBusyState[0];
        const setCoordinatorBusy = coordinatorBusyState[1];
        // USIM-U2-19：建协调者会立刻跑一轮模型（花 token）；重开协调者会丢当前回复。
        // 两个动作都先弹确认，说明成本与影响面，再执行。
        const coordinatorConfirmState = useState("");
        const coordinatorConfirm = coordinatorConfirmState[0];
        const setCoordinatorConfirm = coordinatorConfirmState[1];
        const coordinatorMsgState = useState("");
        const coordinatorMsg = coordinatorMsgState[0];
        const setCoordinatorMsg = coordinatorMsgState[1];
        const expandedState = useState("");
        const expandedThread = expandedState[0];
        // M4：PR 三段式卡的数据源（只读 prOverview；合并/审阅动作需要新 seam）
        const artifactViewerState = useState(/** @type {any} */ (null));
        const artifactViewer = artifactViewerState[0];
        const setArtifactViewer = artifactViewerState[1];
        // 合并 PR 的二次确认（同一时刻只 armed 一条线程）
        const mergeArmState = useState("");
        const mergeArm = mergeArmState[0];
        const setMergeArm = mergeArmState[1];
        const prInfoState = useState(/** @type {any} */ ({}));
        const prInfo = prInfoState[0];
        // PR 概览缓存加 TTL：以前拿到一次就永不刷新，CI/合并状态会一直停在旧值
        const prInfoAtState = useState(/** @type {Record<string, number>} */ ({}));
        const prInfoAt = prInfoAtState[0];
        const setPrInfoAt = prInfoAtState[1];
        const setPrInfo = prInfoState[1];
        // 展开某条线程时拉一次 PR 概览（有 prNumber 才拉；失败不打扰）
        useEffect(() => {
          const sid = String(expandedThread || "");
          const fetchedAt = Number(prInfoAt[sid] ?? 0);
          if (sid === "" || (prInfo[sid] !== undefined && Date.now() - fetchedAt < 30_000)) return;
          const row = (data.progress?.rows ?? []).find(
            (/** @type {any} */ item) => String(item.sessionId) === sid,
          );
          if (!row || Number(row.prNumber) <= 0) return;
          const markFetched = () =>
            setPrInfoAt((/** @type {any} */ prev) => ({ ...prev, [sid]: Date.now() }));
          call(api.ctx, "prOverview", { projectId: project.id, sessionId: sid }).then(
            (/** @type {any} */ result) => {
              setPrInfo((/** @type {any} */ prev) => ({ ...prev, [sid]: result }));
              markFetched();
            },
            () => {
              setPrInfo((/** @type {any} */ prev) => ({ ...prev, [sid]: { ok: false } }));
              markFetched();
            },
          );
        }, [
          api,
          data.progress,
          expandedThread,
          prInfo,
          prInfoAt,
          project.id,
          setPrInfo,
          setPrInfoAt,
        ]);

        const setExpandedThread = expandedState[1];
        const steerDraftState = useState("");
        const steerDraft = steerDraftState[0];
        const setSteerDraft = steerDraftState[1];
        const busyActionState = useState("");
        const busyAction = busyActionState[0];
        const setBusyAction = busyActionState[1];
        const modelPickState = useState({});
        const modelPick = modelPickState[0];
        const setModelPick = modelPickState[1];
        // F24/P1-3：effort 下拉与宿主回读（以前只传 provider/model，effort 从不传）
        const modelEffortPickState = useState({});
        const modelEffortPick = modelEffortPickState[0];
        const setModelEffortPick = modelEffortPickState[1];
        const modelSelectionState = useState({});
        const modelSelection = modelSelectionState[0];
        const setModelSelection = modelSelectionState[1];

        const sendCoordinator = useCallback(() => {
          const value = String(coordinatorDraft).trim();
          if (value === "" || coordinatorBusy) return;
          setCoordinatorBusy(true);
          setCoordinatorMsg("");
          call(api.ctx, "sendToCoordinator", { projectId: project.id, text: value }).then(
            (/** @type {any} */ result) => {
              setCoordinatorBusy(false);
              setCoordinatorDraft("");
              setCoordinatorMsg(
                result?.created === true
                  ? text(t, "detail.coordinatorCreated")
                  : text(t, "detail.coordinatorMsgSent"),
              );
              load(true);
            },
            (/** @type {any} */ error) => {
              setCoordinatorBusy(false);
              setCoordinatorMsg(String(error?.message ?? error).slice(0, 200));
            },
          );
        }, [api, coordinatorBusy, coordinatorDraft, load, project.id, t]);

        const createCoordinator = useCallback(() => {
          if (coordinatorBusy) return;
          setCoordinatorBusy(true);
          setCoordinatorMsg("");
          call(api.ctx, "ensureCoordinator", { projectId: project.id }).then(
            (/** @type {any} */ result) => {
              setCoordinatorBusy(false);
              setCoordinatorMsg(
                result?.created === true
                  ? text(t, "detail.coordinatorCreated")
                  : text(t, "detail.coordinatorMsgSent"),
              );
              load(true);
            },
            (/** @type {any} */ error) => {
              setCoordinatorBusy(false);
              setCoordinatorMsg(String(error?.message ?? error).slice(0, 200));
            },
          );
        }, [api, coordinatorBusy, load, project.id, t]);

        const restartCoordinator = useCallback(() => {
          if (coordinatorBusy) return;
          setCoordinatorBusy(true);
          setCoordinatorMsg("");
          call(api.ctx, "restartCoordinator", { projectId: project.id }).then(
            () => {
              setCoordinatorBusy(false);
              setCoordinatorMsg(text(t, "detail.coordinatorRestarted"));
              load(true);
            },
            (/** @type {any} */ error) => {
              setCoordinatorBusy(false);
              setCoordinatorMsg(String(error?.message ?? error).slice(0, 200));
            },
          );
        }, [api, coordinatorBusy, load, project.id, t]);
        useModalLayer({
          open: coordinatorConfirm !== "",
          selector: "[data-projects-coordinator-confirm-dialog]",
          onClose: () => setCoordinatorConfirm(""),
          restoreSelector:
            coordinatorConfirm === "create"
              ? "[data-projects-coordinator-create]"
              : "[data-projects-coordinator-restart]",
        });

        const steerThreadNow = useCallback(
          (/** @type {string} */ sessionId) => {
            const value = String(steerDraft).trim();
            if (value === "" || busyAction !== "") return;
            setBusyAction(`steer:${sessionId}`);
            call(api.ctx, "steerThread", { sessionId, text: value }).then(
              (/** @type {any} */ result) => {
                setBusyAction("");
                setSteerDraft("");
                setThreadAction({
                  pending: "",
                  ok: true,
                  message:
                    result?.running === true
                      ? text(t, "detail.steered")
                      : text(t, "detail.steeredQueued"),
                });
                load(true);
              },
              (/** @type {any} */ error) => {
                setBusyAction("");
                setThreadFail(String(error?.message ?? error).slice(0, 200));
              },
            );
          },
          [api, busyAction, load, setThreadAction, steerDraft, t],
        );

        const applyModel = useCallback(
          (
            /** @type {string} */ sessionId,
            /** @type {any} */ option,
            /** @type {string} */ effort,
          ) => {
            if (!option || busyAction !== "") return;
            setBusyAction(`model:${sessionId}`);
            const wantedEffort = String(effort ?? "").trim();
            call(api.ctx, "selectThreadModel", {
              projectId: project.id,
              sessionId,
              input: {
                provider: option.provider,
                model: option.model,
                // 空串 = 继承宿主默认（服务端只在不空时带上该字段）
                reasoningEffort: wantedEffort,
              },
            }).then(
              (/** @type {any} */ result) => {
                setBusyAction("");
                setModelSelection((/** @type {any} */ prev) => ({
                  ...prev,
                  [sessionId]: result?.selection ?? null,
                }));
                setThreadAction({
                  pending: "",
                  ok: true,
                  message:
                    wantedEffort === ""
                      ? text(t, "detail.modelSaved", { model: String(result?.model ?? "") })
                      : text(t, "detail.modelSavedEffort", {
                          model: String(result?.model ?? ""),
                          effort: String(result?.reasoningEffort ?? wantedEffort),
                        }),
                });
                load(true);
              },
              (/** @type {any} */ error) => {
                setBusyAction("");
                setThreadFail(String(error?.message ?? error).slice(0, 200));
              },
            );
          },
          [api, busyAction, load, project.id, setThreadAction, t],
        );

        const createPrFor = useCallback(
          (/** @type {string} */ sessionId) => {
            if (busyAction !== "") return;
            setBusyAction(`pr:${sessionId}`);
            call(api.ctx, "createPr", { projectId: project.id, sessionId }).then(
              (/** @type {any} */ result) => {
                setBusyAction("");
                const opened = result?.opened === true;
                const reason = String(result?.reason ?? "?");
                // 复审 F4：auto-merge 档跑到 CI 通过时，这里返回的是「已排入合并审批」，
                // 不是失败——如实给一个正向回执，别让用户以为出错了。
                const awaitingApproval = reason === "merge/awaiting-approval";
                // 复审 N5：`wait-ci` / `give-up` / `none(tier=off)` / `update(pr-exists)` 都是
                // 「当前不满足继续条件」，不是故障——中性文案，别再报「开 PR 失败」。
                const decisionAction = String(result?.decision?.action ?? "");
                const notReady = ["none", "give-up", "wait-ci", "update"].includes(decisionAction);
                setThreadAction({
                  pending: "",
                  ok: opened || awaitingApproval,
                  message: opened
                    ? text(t, "detail.prCreated", { number: Number(result?.prNumber ?? 0) })
                    : awaitingApproval
                      ? text(t, "detail.prPendingApproval", {
                          number: Number(result?.prNumber ?? 0),
                        })
                      : notReady
                        ? text(t, "detail.prNotReady", { reason })
                        : text(t, "detail.prFailed", { reason }),
                });
                load(true);
              },
              (/** @type {any} */ error) => {
                setBusyAction("");
                setThreadFail(String(error?.message ?? error).slice(0, 200));
              },
            );
          },
          [api, busyAction, load, project.id, setThreadAction, t],
        );

        // F21（B2 复审 P1-2）：auto-fix 的手动触发入口。
        // 以前 `autoFixStep` 只有服务端实现、没有任何调用者，等于死代码；这里把它接到按钮上，
        // 结果（继续修 / 停下 + 原因）回显到行内动作条，审计由服务端写（autofix/round|stopped）。
        const autofixFor = useCallback(
          (/** @type {string} */ sessionId) => {
            if (busyAction !== "") return;
            setBusyAction(`fix:${sessionId}`);
            call(api.ctx, "autoFixStep", {
              projectId: project.id,
              input: { sessionId, log: "", changedFiles: [] },
            }).then(
              (/** @type {any} */ result) => {
                setBusyAction("");
                const continued = result?.continued === true;
                setThreadAction({
                  pending: "",
                  ok: continued,
                  message: continued
                    ? text(t, "detail.autofixStarted", {
                        round: Number(result?.round ?? 0),
                        reason: String(result?.reason ?? "queued"),
                      })
                    : text(t, "detail.autofixStopped", { reason: String(result?.reason ?? "?") }),
                });
                load(true);
              },
              (/** @type {any} */ error) => {
                setBusyAction("");
                setThreadFail(String(error?.message ?? error).slice(0, 200));
              },
            );
          },
          [api, busyAction, load, project.id, setThreadAction, t],
        );

        // F24：把 modelCatalog 摊平成 <option>；结构不认识就返回空（UI 明说"没暴露"）
        const modelOptions = (() => {
          const groups = Array.isArray(data.models?.groups) ? data.models.groups : [];
          /** @type {Array<{ key: string, provider: string, model: string, efforts: string[], label: string }>} */
          const out = [];
          for (const group of groups) {
            const models = Array.isArray(group?.models)
              ? group.models
              : Array.isArray(group?.items)
                ? group.items
                : [];
            for (const model of models) {
              const id =
                typeof model === "string"
                  ? model
                  : String(model?.id ?? model?.model ?? model?.name ?? "");
              if (id === "") continue;
              const provider = String(group?.provider ?? group?.id ?? group?.name ?? "");
              // F24/P1-3：尽力取 reasoning.efforts（可能是字符串数组，也可能是 {id,label} 数组）
              const reasoning = model && typeof model === "object" ? (model.reasoning ?? {}) : {};
              const rawEfforts = Array.isArray(reasoning?.efforts) ? reasoning.efforts : [];
              const efforts = rawEfforts
                .map((/** @type {any} */ item) =>
                  typeof item === "string"
                    ? item
                    : String(item?.id ?? item?.value ?? item?.name ?? ""),
                )
                .filter((/** @type {string} */ item) => item !== "");
              const modelLabel =
                model && typeof model === "object"
                  ? String(model.label ?? model.name ?? model.displayName ?? id)
                  : id;
              const groupLabel = String(group?.label ?? group?.name ?? provider);
              out.push({
                key: `${provider}:${id}`,
                provider,
                model: id,
                efforts,
                label:
                  groupLabel !== "" && !modelLabel.toLowerCase().includes(groupLabel.toLowerCase())
                    ? text(t, "detail.modelWithGroup", { model: modelLabel, group: groupLabel })
                    : modelLabel,
              });
            }
          }
          return out;
        })();

        // 3.x：composer 的模型/档位药丸（Claude 的 `Opus 5.5 · Low ▾`）
        const composerModelOpenState = useState(false);
        const composerModelOpen = composerModelOpenState[0];
        const setComposerModelOpen = composerModelOpenState[1];
        const composerPickState = useState(/** @type {any} */ (null));
        // 协调者 composer 的药丸（D3：写 coordinatorDefaults，与线程默认独立）
        // M3：协调者消息折叠（只显示最近 3 条，更早的折起来）
        const coordFoldState = useState(false);
        const coordFoldOpen = coordFoldState[0];
        const setCoordFoldOpen = coordFoldState[1];
        const coordPillOpenState = useState(false);
        const coordPillOpen = coordPillOpenState[0];
        const setCoordPillOpen = coordPillOpenState[1];
        const coordPickState = useState(/** @type {any} */ (null));
        const coordPick = coordPickState[0];
        const setCoordPick = coordPickState[1];
        const coordinatorDefaults = data.progress?.coordinatorDefaults ??
          data.liveProject?.coordinatorDefaults ??
          props.project?.coordinatorDefaults ?? {
            provider: "",
            model: "",
            reasoningEffort: "",
          };
        const coordPillLabel = (() => {
          const model = String(coordinatorDefaults.model ?? "");
          if (model === "") return text(t, "detail.composerModelInherit");
          const provider = String(coordinatorDefaults.provider ?? "");
          const effort = String(coordinatorDefaults.reasoningEffort ?? "");
          const base = provider === "" ? model : `${provider}/${model}`;
          return effort === "" ? base : `${base} · ${effort}`;
        })();
        const coordPicked = coordPick ?? {
          provider: String(coordinatorDefaults.provider ?? ""),
          model: String(coordinatorDefaults.model ?? ""),
          effort: String(coordinatorDefaults.reasoningEffort ?? ""),
        };
        const saveCoordinatorModel = () => {
          call(api.ctx, "setCoordinatorDefaults", {
            projectId: project.id,
            provider: String(coordPicked.provider ?? ""),
            model: String(coordPicked.model ?? ""),
            reasoningEffort: String(coordPicked.effort ?? ""),
            source: "composer",
          }).then(
            () => {
              setCoordPillOpen(false);
              setCoordPick(null);
              setThreadOk(text(t, "detail.coordinatorSaved"));
              load();
            },
            (/** @type {any} */ error) =>
              setThreadAction({
                pending: "",
                ok: false,
                message: text(t, "detail.coordinatorSaveFailed", {
                  reason: String(error?.message ?? error).slice(0, 160),
                }),
              }),
          );
        };
        const composerPick = composerPickState[0];
        const setComposerPick = composerPickState[1];
        // 读**回读值**（getProject 的 liveProject），不是父级列表快照——否则保存后药丸不变
        const threadDefaults = data.progress?.threadDefaults ??
          data.liveProject?.threadDefaults ??
          props.project?.threadDefaults ?? {
            provider: "",
            model: "",
            reasoningEffort: "",
          };
        const composerModelLabel = (() => {
          const model = String(threadDefaults.model ?? "");
          const effort = String(threadDefaults.reasoningEffort ?? "");
          if (model === "") return text(t, "detail.composerModelInherit");
          const provider = String(threadDefaults.provider ?? "");
          const base = provider === "" ? model : `${provider}/${model}`;
          return effort === "" ? base : `${base} · ${effort}`;
        })();
        const composerPicked = composerPick ?? {
          model: String(threadDefaults.model ?? ""),
          effort: String(threadDefaults.reasoningEffort ?? ""),
        };
        const composerPickEntry = modelOptions.find(
          (/** @type {any} */ option) => option.key === String(composerPicked.model ?? ""),
        );
        const composerEfforts = Array.isArray(composerPickEntry?.efforts)
          ? composerPickEntry.efforts
          : [];
        const saveComposerModel = () => {
          const key = String(composerPicked.model ?? "");
          const sep = key.indexOf(":");
          const provider = sep >= 0 ? key.slice(0, sep) : "";
          const model = sep >= 0 ? key.slice(sep + 1) : key;
          call(api.ctx, "setThreadDefaults", {
            projectId: project.id,
            provider,
            model,
            reasoningEffort: String(composerPicked.effort ?? ""),
          }).then(
            () => {
              setComposerModelOpen(false);
              setComposerPick(null);
              load();
            },
            (/** @type {any} */ error) =>
              setThreadAction({
                pending: "",
                ok: false,
                message: String(error?.message ?? error).slice(0, 200),
              }),
          );
        };

        // 页签最多 3 个（docs/plugin-conventions.md §7.3）：Library 走右栏入口、审计进设置 Debug，
        // 两者都不再占页签，页签只剩「线程 / 记忆 / Routines」。
        const tabs = [
          {
            id: "threads",
            label: text(t, "detail.tab.threads", {
              count: data.progress?.total ?? data.threads.length,
            }),
          },
          { id: "library", label: text(t, "detail.tab.library") },
          { id: "routines", label: text(t, "detail.tab.routines") },
          { id: "views", label: text(t, "detail.tab.views") },
        ];

        // 右栏 Library 行的一行摘要（文件面 + 产物面；数据没到就说「打开查看」）
        const libraryRailSummary = (() => {
          const library = data.library;
          if (!library) return text(t, "library.railLoading");
          return text(t, "library.railSummary", {
            files: Number(library.files?.total || 0),
            artifacts: Number(library.artifacts?.summary?.count || 0),
          });
        })();
        const budgetText = data.progress?.budget
          ? text(t, "detail.budget", {
              today: data.progress.budget.used?.today ?? 0,
              running: data.progress.budget.used?.running ?? 0,
            })
          : "";
        const projectStateText =
          data.projectState === "archived"
            ? text(t, "detail.projectState.archived")
            : data.projectState === "paused"
              ? text(t, "detail.projectState.paused")
              : text(t, "detail.projectState.active");
        const dirList = Array.isArray(project.dirs) ? project.dirs : [];
        const dirSummary = dirList.length > 0 ? baseName(dirList[0]) : text(t, "detail.none");
        // 值行点「编辑」才出输入控件（右栏不常驻 input）
        // 线程行的「⋯」：回收目录 / 移除追踪 收进来（锚点挂在菜单项上，语义不变）
        const threadMenuState = useState("");
        const threadMenu = threadMenuState[0];
        const setThreadMenu = threadMenuState[1];
        const threadHoverState = useState("");
        const threadHover = threadHoverState[0];
        const setThreadHover = threadHoverState[1];
        const grantsEditingState = useState(false);
        const grantsEditing = grantsEditingState[0];
        const setGrantsEditing = grantsEditingState[1];
        // F29：自动 resolve 的读回值（RPC 回执优先于 props，避免「点了没变」的假开关）
        const autoResolveState = useState(null);
        const autoResolveLocal = autoResolveState[0];
        const setAutoResolveLocal = autoResolveState[1];
        /** 目录编辑：路径非法时**不关窗**（让「必须绝对路径」的说明留在原位） */
        const submitDir = () => {
          const value = String(dirDraft).trim();
          // 非法路径也要交给 saveDir：它只改 dirInfo（当场说明为什么不行），不写盘
          saveDir();
          if (value !== "" && !value.startsWith("/")) return; // 不关窗，让用户改
          setDirEditing(false);
        };

        return {
          coordinatorDraftState,
          coordinatorDraft,
          setCoordinatorDraft,
          coordinatorBusyState,
          coordinatorBusy,
          setCoordinatorBusy,
          coordinatorConfirmState,
          coordinatorConfirm,
          setCoordinatorConfirm,
          coordinatorMsgState,
          coordinatorMsg,
          setCoordinatorMsg,
          expandedState,
          expandedThread,
          artifactViewerState,
          artifactViewer,
          setArtifactViewer,
          mergeArmState,
          mergeArm,
          setMergeArm,
          prInfoState,
          prInfo,
          prInfoAtState,
          prInfoAt,
          setPrInfoAt,
          setPrInfo,
          setExpandedThread,
          steerDraftState,
          steerDraft,
          setSteerDraft,
          busyActionState,
          busyAction,
          setBusyAction,
          modelPickState,
          modelPick,
          setModelPick,
          modelEffortPickState,
          modelEffortPick,
          setModelEffortPick,
          modelSelectionState,
          modelSelection,
          setModelSelection,
          sendCoordinator,
          createCoordinator,
          restartCoordinator,
          steerThreadNow,
          applyModel,
          createPrFor,
          autofixFor,
          modelOptions,
          composerModelOpenState,
          composerModelOpen,
          setComposerModelOpen,
          composerPickState,
          coordFoldState,
          coordFoldOpen,
          setCoordFoldOpen,
          coordPillOpenState,
          coordPillOpen,
          setCoordPillOpen,
          coordPickState,
          coordPick,
          setCoordPick,
          coordinatorDefaults,
          coordPillLabel,
          coordPicked,
          saveCoordinatorModel,
          composerPick,
          setComposerPick,
          threadDefaults,
          composerModelLabel,
          composerPicked,
          composerPickEntry,
          composerEfforts,
          saveComposerModel,
          tabs,
          libraryRailSummary,
          budgetText,
          projectStateText,
          dirList,
          dirSummary,
          threadMenuState,
          threadMenu,
          setThreadMenu,
          threadHoverState,
          threadHover,
          setThreadHover,
          grantsEditingState,
          grantsEditing,
          setGrantsEditing,
          autoResolveState,
          autoResolveLocal,
          setAutoResolveLocal,
          submitDir,
        };
      }

      return useDetailCoordinator;
    };
  },
});
