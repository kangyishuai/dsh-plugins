// @ts-check
// client 半的**详情页 Overview 交互状态**（chunk）：药丸过滤 / 分组折叠 / 组内轮播 /
// 视图可见性切换 / 命令面板 / 右栏抽屉等（F25–F31）。
//
// 为什么独立成文件（ADR 0030 Stage 4d）：与 Stage 4c 同款 —— 这块是 504 行 `useState`/`useCallback`，
// 搬进 chunk 后是自定义 hook，必须靠 `ProjectDetailSafe` 的就绪门禁保证 hooks 顺序稳定。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.detail-overview.js",
  factory() {
    /**
     * @param {Record<string, any>} deps 模块级工具（见 client.js 的调用点）
     * @returns {(ctx: Record<string, any>) => Record<string, any>}
     */
    return function createDetailOverview(deps) {
      var useState = deps.useState;
      var useEffect = deps.useEffect;
      var useCallback = deps.useCallback;
      var useRef = deps.useRef;
      var text = deps.text;
      var call = deps.call;

      /** @type {Record<string, boolean>} 跨实例共享的最后折叠状态（#460：详情可能挂载两次） */
      var lastCollapsedGroups = {};

      /**
       * 折叠状态由 Overview 持有。首次读到宿主偏好时恢复一次，轮询和晚到的回执不能覆盖手动选择。
       * @param {any} ui
       */
      function useGroupState(ui) {
        const initialized = useRef(false);
        const [collapsedGroups, update] = useState(() => ({ ...lastCollapsedGroups }));
        const setCollapsedGroups = useCallback(
          (/** @type {any} */ next) => {
            initialized.current = true;
            const value = typeof next === "function" ? next(lastCollapsedGroups) : next;
            lastCollapsedGroups = { ...(value ?? {}) };
            update(lastCollapsedGroups);
          },
          [update],
        );
        useEffect(() => {
          if (!initialized.current && ui?.collapsedGroups) setCollapsedGroups(ui.collapsedGroups);
        }, [ui, setCollapsedGroups]);
        return { collapsedGroups, setCollapsedGroups };
      }

      /**
       * @param {Record<string, any>} ctx 逐帧的局部量与回调（见 client.js 的组装处）
       * @returns {Record<string, any>}
       */
      function useDetailOverview(ctx) {
        var api = ctx.api;
        var content = ctx.content;
        var data = ctx.data;
        var draft = ctx.draft;
        var gridRef = ctx.gridRef;
        var load = ctx.load;
        var pinnedLocal = ctx.pinnedLocal;
        var project = ctx.project;
        var props = ctx.props;
        var setData = ctx.setData;
        var setDraft = ctx.setDraft;
        var setMenuOpen = ctx.setMenuOpen;
        var setNarrow = ctx.setNarrow;
        var setPinnedLocal = ctx.setPinnedLocal;
        var setTab = ctx.setTab;
        var setThreadAction = ctx.setThreadAction;
        var setThreadMenu = ctx.setThreadMenu;
        var t = ctx.t;
        var useModalLayer = ctx.useModalLayer;
        const filterState = useState("");
        const filter = filterState[0];
        const setFilter = filterState[1];
        const { collapsedGroups, setCollapsedGroups } = useGroupState(data.ui);
        const carouselState = useState({});
        const carousel = carouselState[0];
        const setCarousel = carouselState[1];
        const switcherState = useState(false);
        const switcherOpen = switcherState[0];
        const setSwitcherOpen = switcherState[1];
        const groupMenuState = useState("");
        const groupMenu = groupMenuState[0];
        const setGroupMenu = groupMenuState[1];
        // 设置抽屉：rail 里的 15 段设置不再常驻右栏（Claude 是独立 Project settings），
        // 由面板 header 的 ⚙ 打开；锚点保持原样，冒烟/桌面回归照旧能点。
        // D1：右栏可见性持久化在项目记录里（visibleViews）；override 只做乐观反馈
        // M3：生成态的秒数需要每秒重渲染（只在有 working 行时开定时器）
        const tickState = useState(0);
        // 只用 setter 强制重渲染（tick 值本身不参与计算）
        const setTick = tickState[1];
        const hasWorkingRow = (data.progress?.rows ?? []).some(
          (/** @type {any} */ row) => String(row?.view?.state ?? "") === "working",
        );
        useEffect(() => {
          if (!hasWorkingRow) return undefined;
          const timer = setInterval(() => {
            const doc = typeof document === "undefined" ? null : document;
            if (doc?.hidden === true) return;
            setTick((/** @type {number} */ n) => n + 1);
          }, 1000);
          return () => clearInterval(timer);
        }, [hasWorkingRow, setTick]);
        const stepsHoverIdState = useState("");
        const stepsHoverId = stepsHoverIdState[0];
        const setStepsHoverId = stepsHoverIdState[1];
        const visibleOverrideState = useState(/** @type {string[]|null} */ (null));
        const visibleOverride = visibleOverrideState[0];
        const setVisibleOverride = visibleOverrideState[1];
        const storedVisibleViews = Array.isArray(data.progress?.visibleViews)
          ? data.progress.visibleViews
          : Array.isArray(project.visibleViews)
            ? project.visibleViews
            : ["library", "routines"];
        const visibleList = visibleOverride ?? storedVisibleViews;
        /** @type {Record<string, boolean>} */
        const visibleTabs = {
          threads: true,
          library: visibleList.indexOf("library") >= 0,
          routines: visibleList.indexOf("routines") >= 0,
        };
        // 盘上值追上选择后，清掉乐观 override
        useEffect(() => {
          if (visibleOverride === null) return;
          if (storedVisibleViews.join(",") === visibleOverride.join(",")) setVisibleOverride(null);
        }, [storedVisibleViews.join(","), visibleOverride, setVisibleOverride]);
        /** 视图切换的渲染状态挂在面板根节点上（AUD-projects-ui-13：不再污染 document.body，也不跨导航残留）。 */
        // 静态检查（check-plugins）按字面量确认「冒烟引用的 data-* 锚点在 client 源码里存在」；
        // 动态 `data-projects-${name}` 必须在这里列出全集，改锚点时两处一起改。
        const PANEL_TRACE_KEYS = [
          "data-projects-toggle-hit",
          "data-projects-view-error",
          "data-projects-view-stage",
          "data-projects-view-result",
        ];
        const setPanelTrace = (/** @type {string} */ name, /** @type {string} */ value) => {
          if (!PANEL_TRACE_KEYS.includes(`data-projects-${name}`)) return;
          const root = /** @type {any} */ (document.querySelector("[data-projects-panel]"));
          if (!root) return;
          try {
            root.setAttribute(`data-projects-${name}`, value);
          } catch (_error) {
            /* DOM 属性写失败不影响动作本身 */
          }
        };
        const toggleVisibleView = (/** @type {string} */ id, /** @type {boolean} */ next) => {
          setPanelTrace("toggle-hit", `${id}:${String(next)}`);
          const base = visibleList.filter((/** @type {string} */ item) => item !== id);
          const nextList = next ? [...base, id] : base;
          setVisibleOverride(nextList);
          let pending = null;
          try {
            pending = call(api.ctx, "setVisibleViews", {
              projectId: project.id,
              // 标量参数最稳：数组/嵌套对象过网关都可能被收窄
              viewsText: nextList.join(","),
            });
          } catch (error) {
            setPanelTrace(
              "view-error",
              `sync: ${String(/** @type {any} */ (error)?.message ?? error).slice(0, 240)}`,
            );
            return;
          }
          setPanelTrace("view-stage", "then-attached");
          pending.then(
            (/** @type {any} */ result) => {
              setPanelTrace("view-stage", "resolved");
              setPanelTrace("view-result", JSON.stringify(result ?? null).slice(0, 240));
              // 不清 override：等 load() 回读到与选择一致的盘上值再清。
              // 旧宿主若忽略 visibleViews，UI 仍按选择隐藏（只是刷新后回默认）。
              load();
            },
            (/** @type {any} */ error) => {
              setPanelTrace("view-stage", "rejected");
              setVisibleOverride(null);
              // 调试/回归用：把失败原因挂在面板锚点上，别静默吞掉（本轮排查就卡在这）
              setPanelTrace("view-error", String(error?.message ?? error).slice(0, 300));
            },
          );
        };
        const viewNameState = useState("");
        const viewName = viewNameState[0];
        const setViewName = viewNameState[1];
        const panelQueryState = useState("");
        const panelQuery = panelQueryState[0];
        const setPanelQuery = panelQueryState[1];
        const panelPaneState = useState("general");
        const panelPane = panelPaneState[0];
        const setPanelPane = panelPaneState[1];
        const panelSettingsState = useState(false);
        const panelSettingsOpen = panelSettingsState[0];
        const setPanelSettingsOpen = panelSettingsState[1];
        // Esc 关闭 + 焦点归还触发按钮（评审：抽屉没有 dialog 语义、Esc 无效、焦点不归还）
        const closePanelSettings = () => {
          setPanelSettingsOpen(false);
          setTimeout(() => {
            const opener = /** @type {any} */ (
              document.querySelector("[data-panel-settings-open]")
            );
            if (opener && typeof opener.focus === "function") opener.focus();
          }, 0);
        };
        // AUD-projects-ui-05/19：抽屉以前只有 document 级 Esc（无 Tab 环、打开不聚焦）。
        useModalLayer({
          open: panelSettingsOpen,
          selector: '[data-panel-settings-drawer="open"]',
          onClose: closePanelSettings,
          restoreSelector: "[data-panel-settings-open]",
        });
        const threadInputRef = useRef(null);
        /** IME 合成标记（AUD-01）：composition 期间的 Enter 一律不算发送。 */
        const imeStateRef = useRef({ active: false });
        // F28 `Welcome back, {名}.`：宿主账号没有注入到插件 client（settings.section 之外），
        // 只能走 deepseekAccount/getState 这个 Remote 试读；未登录/未挂载时如实退化成
        // 「Welcome back.」（不拿项目名冒充人名）。
        const userNameState = useState("");
        const userName = userNameState[0];
        const setUserName = userNameState[1];
        useEffect(() => {
          let cancelled = false;
          const rpc = api.ctx?.connection?.rpc;
          if (!rpc || typeof rpc.call !== "function") return undefined;
          Promise.resolve(rpc.call("/api", "deepseekAccount/getState", { args: { _request: {} } }))
            .then((/** @type {any} */ result) => {
              if (cancelled) return;
              const value =
                result && typeof result === "object" && "value" in result ? result.value : result;
              const candidates = [
                value?.profile?.name,
                value?.account?.name,
                value?.details?.name,
                value?.user?.name,
                value?.name,
              ];
              const picked = candidates.find(
                (/** @type {unknown} */ item) => typeof item === "string" && item.trim() !== "",
              );
              if (typeof picked === "string") setUserName(picked.trim().slice(0, 40));
            })
            .catch(() => {
              /* 未登录/服务未挂载：没有名字就不显示名字 */
            });
          return () => {
            cancelled = true;
          };
        }, [api]);

        /** F25：折叠一个分组并落盘（storageDomain；失败只影响"下次还折叠"）。 */
        const setGroupCollapsed = useCallback(
          (/** @type {string} */ groupId, /** @type {boolean} */ collapsed) => {
            setCollapsedGroups((/** @type {any} */ prev) => {
              const next = { ...prev };
              if (collapsed) next[groupId] = true;
              else delete next[groupId];
              return next;
            });
            call(api.ctx, "setGroupCollapsed", { group: groupId, collapsed }).catch(
              (/** @type {any} */ error) => {
                // AUD-projects-ui-14：写盘失败以前完全静默（刷新后分组又展开）。这里如实提示。
                setThreadAction({
                  pending: "",
                  ok: false,
                  message: text(t, "detail.collapseSaveFailed", {
                    reason: String(error?.message ?? error).slice(0, 120),
                  }),
                });
              },
            );
          },
          [api, setCollapsedGroups, setThreadAction, t],
        );
        const collapseAllGroups = useCallback(
          (/** @type {boolean} */ collapsed) => {
            /** @type {Record<string, boolean>} */
            const next = {};
            const groups = Array.isArray(data.progress?.groups) ? data.progress.groups : [];
            for (const group of groups) {
              if (collapsed) next[String(group.id)] = true;
              call(api.ctx, "setGroupCollapsed", {
                group: String(group.id),
                collapsed,
              }).catch((/** @type {any} */ error) => {
                setThreadAction({
                  pending: "",
                  ok: false,
                  message: text(t, "detail.collapseSaveFailed", {
                    reason: String(error?.message ?? error).slice(0, 120),
                  }),
                });
              });
            }
            setCollapsedGroups(next);
          },
          [api, data.progress, setCollapsedGroups],
        );
        /** 自定义视图：保存的是"当前筛选条件"，不是结果快照。 */
        const views = Array.isArray(data.progress?.views) ? data.progress.views : [];
        /**
         * 视图 RPC 调用：宿主的 `addView` 可能是位置参数（新版）或单对象参数（旧版）。
         * 新版按 `{projectId,name,...}` 传；旧版需要 `{request:{...}}`。网关校验失败时自动重试一次，
         * 这样"装完插件还没重启宿主"的场景也能用（重试只发生在明确的字段不匹配错误上）。
         */
        const callViewRpc = (/** @type {string} */ method, /** @type {any} */ args) => {
          return call(api.ctx, method, args).then(
            (/** @type {any} */ result) => result,
            (/** @type {any} */ error) => {
              const message = String(error?.message ?? error);
              if (!/args fields do not match|unexpected "/u.test(message)) throw error;
              return call(api.ctx, method, { request: args });
            },
          );
        };
        /** 斜杠命令（Claude 的 "Type / for commands"）：选中即跳转，不创建线程。 */
        const slashCommands = [
          {
            key: "memory",
            label: text(t, "detail.slash.memory"),
            run: () => {
              setPanelPane("memory");
              setPanelSettingsOpen(true);
            },
          },
          {
            key: "routines",
            label: text(t, "detail.slash.routines"),
            run: () => setTab("routines"),
          },
          {
            key: "settings",
            label: text(t, "detail.slash.settings"),
            run: () => setPanelSettingsOpen(true),
          },
          {
            key: "clear",
            label: text(t, "detail.slash.clear"),
            run: () => {
              setFilter("");
              setPanelQuery("");
            },
          },
        ];
        const slashQuery = draft.startsWith("/") ? draft.slice(1).trim().toLowerCase() : "";
        const slashOpen = draft.startsWith("/");
        const slashMatches = slashOpen
          ? slashCommands.filter((command) =>
              slashQuery === ""
                ? true
                : command.key.indexOf(slashQuery) >= 0 ||
                  command.label.toLowerCase().indexOf(slashQuery) >= 0,
            )
          : [];
        const slashIndexState = useState(0);
        const slashIndex = slashIndexState[0];
        const setSlashIndex = slashIndexState[1];
        const runSlashCommand = (/** @type {any} */ command) => {
          if (!command) return;
          command.run();
          setDraft("");
        };
        const saveView = () => {
          const name = viewName.trim();
          if (name === "") return;
          callViewRpc("addView", {
            projectId: project.id,
            name,
            filter,
            query: panelQuery,
          }).then(
            () => {
              setViewName("");
              load();
            },
            (/** @type {any} */ error) =>
              setThreadAction({
                pending: "",
                ok: false,
                message: text(t, "detail.viewSaveFailed", {
                  reason: String(error?.message ?? error),
                }),
              }),
          );
        };
        const deleteView = (/** @type {string} */ viewId) => {
          callViewRpc("deleteView", { projectId: project.id, viewId }).then(
            () => load(),
            (/** @type {any} */ error) =>
              setThreadAction({
                pending: "",
                ok: false,
                message: text(t, "detail.viewSaveFailed", {
                  reason: String(error?.message ?? error),
                }),
              }),
          );
        };
        /** F26：药丸点击 = 过滤该状态；再点一次清除。 */
        const toggleFilter = useCallback(
          (/** @type {string} */ state) => {
            setFilter((/** @type {any} */ prev) => (prev === state ? "" : state));
            setCarousel({});
          },
          [setFilter, setCarousel],
        );
        /** F29：手动 resolve / 重开。回执带回读值，面板不自己猜状态。 */
        const resolveRow = useCallback(
          (/** @type {string} */ sessionId, /** @type {boolean} */ resolved) => {
            setThreadMenu("");
            setThreadAction({ pending: sessionId, message: "", ok: null });
            call(api.ctx, "resolveThread", { sessionId, resolved }).then(
              (/** @type {any} */ result) => {
                setThreadAction({
                  pending: "",
                  ok: true,
                  message:
                    result?.readback === "resolved"
                      ? text(t, "detail.resolved")
                      : text(t, "detail.reopened"),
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
        /** F31：手动标记未读/已读（与 pendingInput 的「等你」圆点分开）。 */
        const markUnread = useCallback(
          (/** @type {string} */ sessionId, /** @type {boolean} */ unread) => {
            setThreadMenu("");
            call(api.ctx, "setThreadUnread", { sessionId, unread }).then(
              () => load(),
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
        /** U14：组内前后切换（轮播位置只影响高亮，不过滤数据）。 */
        const moveCarousel = useCallback(
          (
            /** @type {string} */ groupId,
            /** @type {number} */ delta,
            /** @type {number} */ count,
          ) => {
            if (count <= 0) return;
            setCarousel((/** @type {any} */ prev) => ({
              ...prev,
              [groupId]: (((Number(prev[groupId] ?? 0) + delta) % count) + count) % count,
            }));
          },
          [setCarousel],
        );
        /** 时长（U12 右侧元信息）：与项目列表同一套相对时间文案（中文界面不再 now/5m 混排）。 */
        const durationLabel = useCallback(
          (/** @type {number|null} */ ms) => {
            if (!(Number(ms) > 0)) return "";
            const seconds = Math.round(Number(ms) / 1000);
            if (seconds < 60) return text(t, "panel.relative.now");
            const minutes = Math.round(seconds / 60);
            if (minutes < 60) return text(t, "panel.relative.minutes", { count: minutes });
            const hours = Math.round(minutes / 60);
            if (hours < 24) return text(t, "panel.relative.hours", { count: hours });
            return text(t, "panel.relative.days", { count: Math.round(hours / 24) });
          },
          [t],
        );
        const groupLabel = useCallback(
          (/** @type {string} */ id) => {
            const value = t(`detail.group.${id}`);
            return typeof value === "string" && !value.startsWith("detail.") ? value : id;
          },
          [t],
        );
        const hasDir = Array.isArray(props.project?.dirs) && props.project.dirs.length > 0;
        const stateIsArchived = data.projectState === "archived";
        // 收藏状态优先读持久值（props.project 来自父级列表），本地只做乐观覆盖
        const pinned = pinnedLocal === null ? props.project?.pinned === true : pinnedLocal;
        // MEMORY.md 是索引文件；条目数按索引里「非空且不是标题行」的行计。
        // 没有更细的条目结构可读，所以这是一个**下界**而不是精确值（不编精确数字）。
        const memoryEntries = String(content.memoryIndex ?? "")
          .split("\n")
          .filter((/** @type {string} */ line) => {
            const value = line.trim();
            return value !== "" && !value.startsWith("#");
          }).length;

        useEffect(() => {
          setPinnedLocal(null);
          setMenuOpen(false);
        }, [project.id, setMenuOpen, setPinnedLocal]);

        // 窄窗（<760px）降为单列：右栏落到主列之后，不压缩线程列表
        useEffect(() => {
          const node = gridRef.current;
          if (!node || typeof ResizeObserver !== "function") return undefined;
          const observer = new ResizeObserver((entries) => {
            const width = entries[0]?.contentRect?.width ?? 0;
            if (width > 0) setNarrow(width < 940);
          });
          observer.observe(node);
          return () => observer.disconnect();
        }, [setNarrow]);

        const togglePin = useCallback(() => {
          const next = !pinned;
          setPinnedLocal(next);
          call(api.ctx, "setProjectPinned", { projectId: project.id, pinned: next }).then(
            () => {
              if (typeof props.onToast === "function")
                props.onToast(
                  text(t, next ? "panel.toastPinned" : "panel.toastUnpinned", {
                    name: project.name,
                  }),
                );
              if (typeof props.onChanged === "function") props.onChanged();
            },
            (/** @type {any} */ error) => {
              setPinnedLocal(!next);
              if (typeof props.onToast === "function")
                props.onToast(
                  text(t, "panel.pinFailed", { reason: String(error?.message ?? error) }),
                );
            },
          );
        }, [api, pinned, project.id, project.name, props, setPinnedLocal, t]);

        const toggleArchive = useCallback(() => {
          setMenuOpen(false);
          const archive = data.projectState !== "archived";
          call(api.ctx, archive ? "archiveProject" : "unarchiveProject", { id: project.id }).then(
            () => {
              if (typeof props.onToast === "function")
                props.onToast(
                  text(t, archive ? "panel.toastArchived" : "panel.toastUnarchived", {
                    name: project.name,
                  }),
                );
              load();
              if (typeof props.onChanged === "function") props.onChanged();
            },
            (/** @type {any} */ error) => {
              setData((/** @type {any} */ prev) => ({
                ...prev,
                error: String(error?.message ?? error),
              }));
            },
          );
        }, [
          api,
          data.projectState,
          load,
          project.id,
          project.name,
          props,
          setData,
          setMenuOpen,
          t,
        ]);

        /**
         * F27/U12 行解剖：状态点 + 标题 + 副标题（最近 tool/call，没有就留空）+ 右侧元信息
         * （步进 n/m、PR 徽章、通知数、时长）+ 行内菜单（resolve/未读/回收/移除）。
         * 既有锚点（thread-row / -state / -dot / -pill / -stats / -worktree / -menu /
         * -reclaim / -remove）保持不变：冒烟与桌面回归靠它们定位。
         * @param {any} row @param {boolean} focused
         */

        /**
         * 线程行渲染的 per-render 上下文（ADR 0030 Stage 4a）：把 `ProjectDetail` 这一帧用到的
         * 局部量与回调一次性打包交给 chunk；chunk 只做渲染，不持有状态。
         */
        return {
          filterState,
          filter,
          setFilter,
          collapsedGroups,
          carouselState,
          carousel,
          setCarousel,
          switcherState,
          switcherOpen,
          setSwitcherOpen,
          groupMenuState,
          groupMenu,
          setGroupMenu,
          tickState,
          setTick,
          hasWorkingRow,
          stepsHoverIdState,
          stepsHoverId,
          setStepsHoverId,
          visibleOverrideState,
          visibleOverride,
          setVisibleOverride,
          storedVisibleViews,
          visibleList,
          visibleTabs,
          PANEL_TRACE_KEYS,
          setPanelTrace,
          toggleVisibleView,
          viewNameState,
          viewName,
          setViewName,
          panelQueryState,
          panelQuery,
          setPanelQuery,
          panelPaneState,
          panelPane,
          setPanelPane,
          panelSettingsState,
          panelSettingsOpen,
          setPanelSettingsOpen,
          closePanelSettings,
          threadInputRef,
          imeStateRef,
          userNameState,
          userName,
          setUserName,
          setGroupCollapsed,
          collapseAllGroups,
          views,
          callViewRpc,
          slashCommands,
          slashQuery,
          slashOpen,
          slashMatches,
          slashIndexState,
          slashIndex,
          setSlashIndex,
          runSlashCommand,
          saveView,
          deleteView,
          toggleFilter,
          resolveRow,
          markUnread,
          moveCarousel,
          durationLabel,
          groupLabel,
          hasDir,
          stateIsArchived,
          pinned,
          memoryEntries,
          togglePin,
          toggleArchive,
        };
      }

      return useDetailOverview;
    };
  },
});
