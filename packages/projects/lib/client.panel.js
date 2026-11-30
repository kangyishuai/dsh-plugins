// @ts-check
// client 半的**侧栏主面板**（chunk）：项目列表 / 分组 / 搜索 / 新建入口 / 回收站入口。
//
// 为什么独立成文件（ADR 0030 Stage 3b）：`ProjectsPanel` 是 client.js 里最大的**顶层组件**（1,154 行），
// 依赖只有 props 与模块级工具/兄弟组件，所以按「工厂 + 依赖注入」搬：`client.js` 侧只留接线与降级。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.panel.js",
  factory() {
    /**
     * @param {Record<string, any>} deps 模块级工具与兄弟组件（见 client.js 的调用点）
     * @returns {Function} React 组件
     */
    return function createProjectsPanel(deps) {
      var h = deps.h;
      var useState = deps.useState;
      var useEffect = deps.useEffect;
      var useCallback = deps.useCallback;
      var text = deps.text;
      var filterProjects = deps.filterProjects;
      var sortProjects = deps.sortProjects;
      var call = deps.call;
      var styles = deps.styles;
      var T = deps.T;
      var getPanelTrash = deps.getPanelTrash;
      var uiIcon = deps.uiIcon;
      var ProjectDetailSafe = deps.ProjectDetailSafe;
      var baseName = deps.baseName;
      var isSafeDirPath = deps.isSafeDirPath;
      var MAX_CONTEXT_DIRS = deps.MAX_CONTEXT_DIRS;
      var relativeLabel = deps.relativeLabel;
      var menuItemStyle = deps.menuItemStyle;
      var menuItemProps = deps.menuItemProps;
      var rowGap8 = deps.rowGap8;
      var ensureNewProjectModal = deps.ensureNewProjectModal;
      var useModalLayer = deps.useModalLayer;
      // 兄弟组件（chunk 之间不能互相 import，只能由 client.js 注入）
      var Popover = deps.Popover;
      var ToastStack = deps.ToastStack;
      var FirstRunGuide = deps.FirstRunGuide;

      /** @param {any} props */
      function ProjectsPanel(props) {
        var api = props.api;
        var t = props.t;
        var state = useState({ loading: true, error: null, projects: [], describe: null });
        var view = state[0];
        var setView = state[1];
        var queryState = useState("");
        var query = queryState[0];
        var setQuery = queryState[1];
        var sortState = useState({ key: "lastActive", open: false });
        var sort = sortState[0];
        var setSort = sortState[1];
        var menuState = useState("");
        var openMenu = menuState[0];
        var setOpenMenu = menuState[1];
        var hoverState = useState("");
        var hovered = hoverState[0];
        var setHovered = hoverState[1];
        var selectedState = useState(null);
        var selectedId = selectedState[0];
        var setSelectedId = selectedState[1];
        var highlightState = useState("");
        var highlight = highlightState[0];
        var setHighlight = highlightState[1];
        var toastState = useState([]);
        var toasts = toastState[0];
        var setToasts = toastState[1];
        var createState = useState({
          open: false,
          mode: "",
          name: "",
          goal: "",
          // F2 Context 多选：目录（≤10，逐个 workspaceRoot）+ 仓库（owner/repo）+ 图标
          dirs: [],
          dirDraft: "",
          repos: [],
          repoDraft: "",
          icon: "",
          instructions: "",
          busy: false,
          error: "",
        });
        var createForm = createState[0];
        var setCreateForm = createState[1];
        var editState = useState({
          project: null,
          name: "",
          goal: "",
          icon: "",
          busy: false,
          error: "",
        });
        var editForm = editState[0];
        var setEditForm = editState[1];
        var deleteState = useState({ project: null, impact: null, busy: false, error: "" });
        var rowDelete = deleteState[0];
        var setRowDelete = deleteState[1];
        // 约定 §7.4.2：破坏性操作主按钮默认聚焦（由 useModalLayer 统一接管，
        // 同时补上 Tab 环与「焦点跑到背景也能收到 Esc」，AUD-projects-ui-05）。
        // 模态焦点陷阱 + Esc：新建项目/编辑详情两个弹窗共用。
        // 以前 Tab 会跑回背景控件、焦点在外时 Esc 收不到——aria-modal 与实际行为不符（UI 复审 P1）。
        useEffect(() => {
          const modalOpen = createForm.open === true;
          const editOpen = Boolean(editForm.project);
          if (!modalOpen && !editOpen) return undefined;
          const selector = modalOpen
            ? "[data-projects-new-dialog]"
            : "[data-projects-edit-details] [role=dialog]";
          const close = () => {
            if (modalOpen) {
              setCreateForm((/** @type {any} */ prev) => ({ ...prev, open: false, mode: "" }));
              return;
            }
            setEditForm({ project: null, name: "", goal: "", busy: false, error: "" });
          };
          const focusables = () =>
            [
              ...document.querySelectorAll(
                `${selector} button, ${selector} input, ${selector} select, ${selector} textarea`,
              ),
            ].filter((node) => {
              const element = /** @type {any} */ (node);
              return element.disabled !== true && element.tabIndex !== -1;
            });
          const onKeyDown = (/** @type {any} */ event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close();
              return;
            }
            if (event.key !== "Tab") return;
            const dialog = /** @type {any} */ (document.querySelector(selector));
            if (!dialog) return;
            const items = focusables();
            if (items.length === 0) return;
            const first = /** @type {any} */ (items[0]);
            const last = /** @type {any} */ (items[items.length - 1]);
            if (!dialog.contains(document.activeElement)) {
              event.preventDefault();
              first.focus();
              return;
            }
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          };
          document.addEventListener("keydown", onKeyDown, true);
          if (editOpen) {
            setTimeout(() => {
              const input = /** @type {any} */ (
                document.querySelector("[data-projects-edit-name]")
              );
              if (input && typeof input.focus === "function") input.focus();
            }, 0);
          }
          return () => document.removeEventListener("keydown", onKeyDown, true);
        }, [createForm.open, editForm.project?.id]);
        // 关闭时把焦点还给触发行菜单（审查：Esc/取消后 activeElement 落到 BODY）
        const closeRowDelete = () => {
          const projectId = String(rowDelete.project?.id ?? "");
          setRowDelete({ project: null, impact: null, busy: false, error: "" });
          if (projectId === "") return;
          setTimeout(() => {
            const trigger = /** @type {any} */ (
              document.querySelector(`[data-projects-row-menu="${projectId}"]`)
            );
            if (trigger && typeof trigger.focus === "function") trigger.focus();
          }, 0);
        };
        useModalLayer({
          open: Boolean(rowDelete.project),
          selector: "[data-projects-row-delete-dialog]",
          onClose: closeRowDelete,
        });
        // F63 首启引导：一次性。默认 done=true，避免 RPC 回来之前闪一下引导框。
        // 真正的值来自宿主 storageDomain（projects_ui.firstRunDone，跨重启保留）。
        var firstRunState = useState({
          loaded: false,
          done: true,
          available: false,
          dismissed: false,
        });
        var firstRun = firstRunState[0];
        var setFirstRun = firstRunState[1];

        var dismissToast = useCallback((/** @type {string} */ id) => {
          setToasts((/** @type {any} */ prev) =>
            (Array.isArray(prev) ? prev : []).filter((/** @type {any} */ item) => item.id !== id),
          );
        }, []);

        var pushToast = useCallback(
          (/** @type {string} */ message) => {
            var id = `toast-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
            setToasts((/** @type {any} */ prev) =>
              [...(Array.isArray(prev) ? prev : []), { id, message }].slice(-3),
            );
          },
          [setToasts],
        );

        /**
         * 关掉首启引导并落盘 firstRunDone（F63）。
         * storageDomain 不可用时只在本进程内生效——回执里的 available=false 就是"没持久化"的证据。
         */
        var finishFirstRun = useCallback(() => {
          setFirstRun((/** @type {any} */ prev) => ({ ...prev, dismissed: true, done: true }));
          call(api.ctx, "setFirstRunDone", { done: true }).then(
            (/** @type {any} */ readback) => {
              setFirstRun((/** @type {any} */ prev) => ({
                ...prev,
                done: readback?.firstRunDone !== false,
                available: readback?.available === true,
              }));
            },
            () => {
              /* 写失败：本次运行内不再打扰，下次启动会再出现（比假装写成功更诚实） */
            },
          );
        }, [api, setFirstRun]);

        // O1（发版后真机）：列表页删除项目后，回收站区块还显示「空的」，整页刷新才对。
        // PanelTrash 自己持有 entries；这里加一个 epoch，删除成功后让回收站重新走自己的
        // load 路径，而不是重置整个面板。
        var trashEpochState = useState(0);
        var trashEpoch = trashEpochState[0];
        var setTrashEpoch = trashEpochState[1];

        var refresh = useCallback(() => {
          setView((/** @type {any} */ prev) => ({
            loading: true,
            error: prev.error,
            projects: prev.projects,
            describe: prev.describe,
          }));
          return Promise.all([
            call(api.ctx, "listProjects"),
            call(api.ctx, "describe"),
            call(api.ctx, "uiState"),
          ]).then(
            (values) => {
              setView({
                loading: false,
                error: null,
                projects: values[0] || [],
                describe: values[1] || null,
              });
              var ui = values[2];
              if (ui && typeof ui === "object") {
                setFirstRun((/** @type {any} */ prev) => ({
                  ...prev,
                  loaded: true,
                  done: ui.firstRunDone !== false,
                  available: ui.available === true,
                }));
              } else {
                setFirstRun((/** @type {any} */ prev) => ({ ...prev, loaded: true }));
              }
            },
            (/** @type {any} */ error) => {
              setView({
                loading: false,
                error: String(error?.message ?? error),
                projects: [],
                describe: null,
              });
            },
          );
        }, [api]);

        useEffect(() => {
          void refresh();
        }, [refresh]);

        // 新建成功后的一行高亮：2.5s 后自动褪掉（只是视觉反馈，不承担任何状态）
        useEffect(() => {
          if (highlight === "") return undefined;
          var timer = setTimeout(() => setHighlight(""), 2500);
          return () => clearTimeout(timer);
        }, [highlight]);

        var projects = Array.isArray(view.projects) ? view.projects : [];

        /** 收藏：先乐观更新，失败回滚并弹 toast；成功后 refresh 回读持久值（E1 回读）。 */
        var togglePin = useCallback(
          (/** @type {any} */ project) => {
            var next = project.pinned !== true;
            var apply = (/** @type {boolean} */ pinned) =>
              setView((/** @type {any} */ prev) => ({
                ...prev,
                projects: (prev.projects || []).map((/** @type {any} */ item) =>
                  item.id === project.id ? { ...item, pinned } : item,
                ),
              }));
            apply(next);
            setOpenMenu("");
            call(api.ctx, "setProjectPinned", { projectId: project.id, pinned: next }).then(
              () => {
                pushToast(
                  text(t, next ? "panel.toastPinned" : "panel.toastUnpinned", {
                    name: project.name,
                  }),
                );
                void refresh();
              },
              (/** @type {any} */ error) => {
                apply(project.pinned === true);
                pushToast(text(t, "panel.pinFailed", { reason: String(error?.message ?? error) }));
              },
            );
          },
          [api, pushToast, refresh, setOpenMenu, setView, t],
        );

        var setArchived = useCallback(
          (/** @type {any} */ project, /** @type {boolean} */ archive) => {
            setOpenMenu("");
            call(api.ctx, archive ? "archiveProject" : "unarchiveProject", { id: project.id }).then(
              () => {
                pushToast(
                  text(t, archive ? "panel.toastArchived" : "panel.toastUnarchived", {
                    name: project.name,
                  }),
                );
                void refresh();
              },
              (/** @type {any} */ error) => {
                pushToast(
                  text(t, "panel.rowActionFailed", { reason: String(error?.message ?? error) }),
                );
              },
            );
          },
          [api, pushToast, refresh, setOpenMenu, t],
        );

        var askRowDelete = useCallback(
          (/** @type {any} */ project) => {
            setOpenMenu("");
            setRowDelete({ project, impact: null, busy: false, error: "" });
            call(api.ctx, "previewDeleteProject", { id: project.id }).then(
              (/** @type {any} */ impact) =>
                setRowDelete((/** @type {any} */ prev) => ({ ...prev, impact: impact || null })),
              (/** @type {any} */ error) =>
                setRowDelete((/** @type {any} */ prev) => ({
                  ...prev,
                  error: String(error?.message ?? error),
                })),
            );
          },
          [api, setOpenMenu, setRowDelete],
        );

        var confirmRowDelete = useCallback(() => {
          var project = rowDelete.project;
          if (!project || rowDelete.busy) return;
          setRowDelete((/** @type {any} */ prev) => ({ ...prev, busy: true }));
          call(api.ctx, "deleteProject", { id: project.id }).then(
            () => {
              setRowDelete({ project: null, impact: null, busy: false, error: "" });
              pushToast(text(t, "panel.toastDeleted", { name: project.name }));
              // 删除成功 → 项目进了回收站：回收站区块立即重载（O1）。
              setTrashEpoch((/** @type {any} */ prev) => prev + 1);
              void refresh();
            },
            (/** @type {any} */ error) =>
              setRowDelete((/** @type {any} */ prev) => ({
                ...prev,
                busy: false,
                error: String(error?.message ?? error),
              })),
          );
        }, [api, pushToast, refresh, rowDelete, setRowDelete, setTrashEpoch, t]);

        var submitCreate = useCallback(() => {
          var value = String(createForm.name ?? "").trim();
          if (value === "" || createForm.busy) return;
          // USIM-U2-09：填了绝对路径但没点「添加目录」时，草稿会被静默丢掉，创建后显示
          // 「工作区未绑定」。提交前把草稿并进去；非法路径当场报错并留在表单里。
          var dirs = Array.isArray(createForm.dirs) ? createForm.dirs : [];
          var draftDir = String(createForm.dirDraft ?? "").trim();
          if (draftDir !== "") {
            if (!isSafeDirPath(draftDir)) {
              setCreateForm((/** @type {any} */ prev) => ({
                ...prev,
                error: text(t, "panel.new.invalidDir"),
              }));
              return;
            }
            if (!dirs.includes(draftDir)) {
              if (dirs.length >= MAX_CONTEXT_DIRS) {
                setCreateForm((/** @type {any} */ prev) => ({
                  ...prev,
                  error: text(t, "panel.new.contextLimit", { count: MAX_CONTEXT_DIRS }),
                }));
                return;
              }
              dirs = [...dirs, draftDir];
            }
          }
          setCreateForm((/** @type {any} */ prev) => ({ ...prev, busy: true, error: "" }));
          var input = {
            goal: String(createForm.goal ?? "").trim(),
            // F2：Context 多选（目录 ≤10 / 仓库 / 图标）一次提交，后端 store 再收敛一遍
            dirs: dirs,
            repos: Array.isArray(createForm.repos) ? createForm.repos : [],
            icon: String(createForm.icon ?? "").trim(),
          };
          call(api.ctx, "createProject", { name: value, input })
            .then((/** @type {any} */ created) => {
              var instructions = String(createForm.instructions ?? "").trim();
              if (instructions === "" || !created?.id) return created;
              // 指令先写后注入：走既有的 setProjectInstructions（写 instructions.md），
              // 失败不阻断建项目——项目已建成，只是没有初始指令（错误会显示在表单里）。
              return call(api.ctx, "setProjectInstructions", {
                options: { projectId: created.id, text: instructions },
              }).then(() => created);
            })
            .then((/** @type {any} */ created) => {
              setCreateForm({
                open: false,
                mode: "",
                name: "",
                goal: "",
                dirs: [],
                dirDraft: "",
                repos: [],
                repoDraft: "",
                icon: "",
                instructions: "",
                busy: false,
                error: "",
              });
              if (created?.id) setHighlight(String(created.id));
              pushToast(text(t, "panel.toastCreated", { name: value }));
              return refresh();
            })
            .catch((/** @type {any} */ error) => {
              setCreateForm((/** @type {any} */ prev) => ({
                ...prev,
                busy: false,
                error: text(t, "panel.errorCreate", {
                  reason: String(error?.message ?? error),
                }),
              }));
            });
        }, [api, createForm, pushToast, refresh, setCreateForm, setHighlight, t]);

        var saveEdit = useCallback(() => {
          var target = editForm.project;
          if (!target || editForm.busy) return;
          var name = String(editForm.name ?? "").trim();
          if (name === "") return;
          setEditForm((/** @type {any} */ prev) => ({ ...prev, busy: true, error: "" }));
          call(api.ctx, "updateProject", {
            id: target.id,
            // F1：图标也在这里改（短标记，不是图片）
            patch: {
              name,
              goal: String(editForm.goal ?? ""),
              icon: String(editForm.icon ?? ""),
            },
          }).then(
            () => {
              setEditForm({
                project: null,
                name: "",
                goal: "",
                icon: "",
                busy: false,
                error: "",
              });
              pushToast(text(t, "panel.toastUpdated", { name }));
              void refresh();
            },
            (/** @type {any} */ error) =>
              setEditForm((/** @type {any} */ prev) => ({
                ...prev,
                busy: false,
                error: String(error?.message ?? error),
              })),
          );
        }, [api, editForm, pushToast, refresh, setEditForm, t]);

        var describe = view.describe;
        var summaryText = describe
          ? text(t, "panel.summary", {
              projects: describe.projectCount,
              active: describe.activeCount,
              threads: projects.reduce(
                (/** @type {number} */ sum, /** @type {any} */ project) =>
                  sum + Number(project.threadCount || 0),
                0,
              ),
              attached: describe.attachedSessions,
            })
          : "";

        var visible = sortProjects(filterProjects(projects, query), sort.key);
        var selectedProject = selectedId
          ? projects.find((/** @type {any} */ project) => project.id === selectedId)
          : null;

        /** 行内「⋯」菜单内容：编辑详情 / 归档（或恢复）/ 删除…（复用同一 handler）。 */
        var rowMenu = (/** @type {any} */ project) =>
          h(
            "div",
            {
              style: { display: "flex", flexDirection: "column", gap: "2px" },
              "data-projects-row-menu-list": project.id,
            },
            h(
              "button",
              {
                ...menuItemProps,
                "data-projects-row-menu-edit": project.id,
                onClick: () => {
                  setOpenMenu("");
                  setEditForm({
                    project,
                    name: String(project.name ?? ""),
                    goal: String(project.goal ?? ""),
                    busy: false,
                    error: "",
                  });
                },
              },
              text(t, "panel.rowEdit"),
            ),
            h(
              "button",
              {
                ...menuItemProps,
                "data-projects-row-menu-archive": project.id,
                onClick: () => setArchived(project, project.state !== "archived"),
              },
              project.state === "archived"
                ? text(t, "panel.rowUnarchive")
                : text(t, "panel.rowArchive"),
            ),
            h(
              "button",
              {
                type: "button",
                role: "menuitem",
                style: { ...menuItemStyle, color: T.danger },
                "data-projects-row-menu-delete": project.id,
                onClick: () => askRowDelete(project),
              },
              text(t, "panel.rowDelete"),
            ),
          );

        var row = (/** @type {any} */ project) => {
          var archived = project.state === "archived";
          var pinned = project.pinned === true;
          // F1/F31：等待数来自宿主 pendingInput（权威），未读数来自 pendingInput + 手动标记
          var waiting = Number(project.waiting || 0);
          var working = Number(project.working || 0);
          var unread = Number(project.unread || 0);
          var meta = [
            text(t, "panel.threads", { count: Number(project.threadCount || 0) }),
            waiting > 0 ? text(t, "panel.waiting", { count: waiting }) : "",
            working > 0 && waiting === 0 ? text(t, "panel.working", { count: working }) : "",
            relativeLabel(t, project.updatedAt),
            archived ? text(t, "panel.state.archived") : "",
          ]
            .filter((part) => part !== "")
            .join(" · ");
          return h(
            "div",
            {
              key: project.id,
              style: {
                ...styles.row,
                background:
                  highlight === project.id || hovered === project.id ? T.hover : "transparent",
              },
              "data-projects-row": project.id,
              "data-project-id": project.id,
              "data-pinned": pinned ? "true" : "false",
              // 列表行是主入口：纯键盘用户必须能进详情（审查 P1：以前只有收藏/⋯ 可聚焦）
              role: "button",
              tabIndex: 0,
              "aria-label": project.name,
              onKeyDown: (/** @type {any} */ event) => {
                if (event?.key !== "Enter" && event?.key !== " ") return;
                event.preventDefault();
                setSelectedId(project.id);
              },
              "data-projects-state": project.state,
              "data-row-state": archived ? "archived" : "active",
              "data-projects-row-waiting": String(waiting),
              "data-projects-row-unread-count": String(unread),
              onMouseEnter: () => setHovered(project.id),
              onMouseLeave: () => setHovered(""),
              onClick: (/** @type {any} */ event) => {
                // 行内 ⋯ 菜单/弹窗的点击不能冒泡成「打开详情」：
                // 以前点「删除…」会先弹确认框、同时把详情页也打开（真机复验发现）。
                if (
                  event?.target?.closest?.(
                    "button, [role=menu], [role=menuitem], input, a, select, label",
                  )
                ) {
                  return;
                }
                setSelectedId(project.id);
              },
            },
            pinned
              ? h(
                  "span",
                  { style: styles.pinMark, "data-projects-pin-mark": project.id },
                  uiIcon("pin", "📌", 13),
                )
              : null,
            // 状态点与详情行同义：等你=强调色（蓝紫）、在跑=暗色；纯视觉，语义由 meta/aria 承担
            waiting > 0 || working > 0
              ? h("span", {
                  style: {
                    ...styles.dot,
                    background: waiting > 0 ? T.accentText : T.dim,
                    marginTop: 0,
                  },
                  "data-projects-row-dot": waiting > 0 ? "waiting" : "working",
                  "aria-hidden": "true",
                })
              : null,
            unread > 0
              ? h(
                  "span",
                  {
                    style: { ...styles.badge, "data-projects-row-unread": project.id },
                    title: text(t, "panel.unread", { count: unread }),
                  },
                  String(unread),
                )
              : null,
            h(
              "div",
              { style: styles.rowMain },
              h(
                "span",
                {
                  style: styles.name,
                  "data-projects-row-name": project.id,
                  title: String(project.id),
                },
                project.icon
                  ? h(
                      "span",
                      { style: { marginRight: "6px" }, "data-projects-row-icon": project.id },
                      String(project.icon),
                    )
                  : null,
                project.name,
              ),
              project.goal
                ? h(
                    "span",
                    { style: styles.goal, "data-projects-row-goal": project.id },
                    project.goal,
                  )
                : null,
              h("span", { style: styles.meta, "data-projects-row-meta": project.id }, meta),
              archived
                ? h(
                    "span",
                    { style: styles.archiveBadge, "data-projects-row-archived": project.id },
                    project.archivedAt
                      ? text(t, "panel.archivedAt", { date: relativeLabel(t, project.archivedAt) })
                      : text(t, "panel.state.archived"),
                  )
                : null,
            ),
            Array.isArray(project.dirs) && project.dirs.length > 0
              ? h(
                  "span",
                  {
                    style: styles.dirBadge,
                    "data-projects-row-dir": project.id,
                    title: String(project.dirs[0]),
                  },
                  uiIcon("folder", "🗂", 13),
                  h(
                    "span",
                    { style: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" } },
                    baseName(project.dirs[0]),
                  ),
                )
              : null,
            h(
              "button",
              {
                type: "button",
                style: {
                  ...styles.iconButton,
                  color: pinned ? T.accentText : T.dim,
                },
                "data-projects-pin": project.id,
                "data-pinned": pinned ? "true" : "false",
                "aria-label": text(t, pinned ? "panel.unpin" : "panel.pin"),
                "aria-pressed": pinned ? "true" : "false",
                onClick: (/** @type {any} */ event) => {
                  event.stopPropagation();
                  togglePin(project);
                },
              },
              uiIcon(pinned ? "pin" : "unpin", "📌", 14),
            ),
            h(Popover, {
              open: openMenu === project.id,
              onClose: () => setOpenMenu(""),
              anchor: h(
                "button",
                {
                  type: "button",
                  style: styles.iconButton,
                  "data-projects-row-menu": project.id,
                  "aria-label": text(t, "panel.rowMenu"),
                  "aria-haspopup": "menu",
                  "aria-expanded": openMenu === project.id ? "true" : "false",
                  onClick: (/** @type {any} */ event) => {
                    event.stopPropagation();
                    setOpenMenu(openMenu === project.id ? "" : project.id);
                  },
                },
                uiIcon("more", "⋯", 16),
              ),
              menu: rowMenu(project),
            }),
          );
        };

        return h(
          "section",
          {
            style: styles.root,
            "data-projects-panel": "",
            // 冒烟与排障用：把渲染状态挂成属性，断言不必猜 DOM 结构
            "data-projects-status": `${view.loading ? "loading" : "ready"}|${projects.length}|${
              view.error ? "error" : "ok"
            }|${describe ? describe.attachedSessions : "-"}`,
          },
          // 内联样式写不了 :disabled / :focus-visible：面板级注入两条规则
          h(
            "style",
            { key: "projects-ui-rules" },
            [
              "[data-projects-panel] button:disabled{opacity:.45;cursor:not-allowed}",
              "[data-projects-panel] [data-projects-threads],[data-projects-panel] [data-projects-threads] *{box-sizing:border-box}",
              "[data-projects-panel] [data-projects-threads]{overflow-x:clip}",
              // 图标按钮的 hover 反馈：内联 style 无法写 :hover，用属性锚点 + !important 限定范围
              "[data-projects-panel] [data-projects-row-menu]:hover,[data-projects-panel] [data-projects-pin]:hover,[data-projects-panel] [data-projects-bell]:hover,[data-projects-panel] [data-panel-add-view]:hover,[data-projects-panel] [data-panel-settings-open]:hover,[data-projects-panel] [data-projects-thread-menu]:hover,[data-projects-panel] [data-projects-thread-expand]:hover,[data-projects-panel] [data-composer-attach]:hover,[data-projects-panel] [data-projects-composer-model]:hover,[data-projects-panel] [data-projects-search-clear]:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))!important;border-radius:6px}",
              '[data-projects-panel] [role="button"]:focus-visible,[data-projects-panel] button:focus-visible{outline:2px solid var(--dsw-alias-label-primary-bluish,#2f6fed);outline-offset:2px}',
              // 危险文字的可读红：宿主 state-error-primary 在深色/浅色都只有 ~2.3–4.3:1，
              // 这里按 color-scheme 取成对颜色（浅色 #b3261e / 深色 #ff8c8c），两主题都 ≥4.5:1
              "[data-projects-panel] [data-projects-danger]{color:light-dark(#b3261e,#ff8c8c)!important}",
              "[data-projects-panel] [data-projects-danger]{border-color:light-dark(#b3261e,#ff8c8c)!important}",
              // 窄窗单列：一次只显示「对话」或「线程面板」之一（composer 不再被右栏挤到中部）
              '[data-projects-panel] [data-projects-detail-grid][data-narrow-pane="threads"] [data-projects-detail-main]{display:none!important}',
              '[data-projects-panel] [data-projects-detail-grid][data-narrow-pane="chat"] [data-panel-column]{display:none!important}',
              "summary[data-projects-disclosure]{list-style:none;cursor:pointer;display:flex;align-items:center;gap:4px;}",
              "summary[data-projects-disclosure]::-webkit-details-marker{display:none;}",
              "summary[data-projects-disclosure]::before{content:'▸';flex:none;width:1em;color:currentColor;opacity:.65;}",
              "details[open]>summary[data-projects-disclosure]::before{content:'▾';}",
            ].join("\n"),
          ),
          h(
            "div",
            { style: styles.page },
            h(
              "div",
              {
                style: selectedProject ? { ...styles.headRow, display: "none" } : styles.headRow,
                "data-projects-head-row": "",
              },
              h(
                "div",
                { style: { minWidth: 0, flex: "1 1 auto" } },
                h(
                  "span",
                  { style: styles.pageTitle, "data-projects-title": "" },
                  text(t, "panel.title"),
                ),
                h("span", { style: styles.pageSummary, "data-projects-summary": "" }, summaryText),
              ),
              h(
                "div",
                { style: styles.toolbar },
                h(
                  "label",
                  { style: styles.searchWrap },
                  uiIcon("search", "⌕", 14),
                  h("input", {
                    style: styles.searchInput,
                    value: query,
                    placeholder: text(t, "panel.search"),
                    "data-projects-search": "",
                    "aria-label": text(t, "panel.search"),
                    onChange: (/** @type {any} */ event) => setQuery(event.target.value),
                  }),
                  query === ""
                    ? null
                    : h(
                        "button",
                        {
                          type: "button",
                          style: styles.iconButton,
                          "data-projects-search-clear": "",
                          "aria-label": text(t, "panel.searchClear"),
                          onClick: () => setQuery(""),
                        },
                        "✕",
                      ),
                ),
                h(Popover, {
                  open: sort.open,
                  onClose: () => setSort((/** @type {any} */ prev) => ({ ...prev, open: false })),
                  anchor: h(
                    "button",
                    {
                      type: "button",
                      style: {
                        ...styles.iconButton,
                        background: sort.open ? T.hover : "transparent",
                      },
                      "data-projects-sort": "",
                      "data-sort": sort.key,
                      "aria-label": text(t, "panel.sort"),
                      "aria-haspopup": "menu",
                      "aria-expanded": sort.open ? "true" : "false",
                      onClick: () =>
                        setSort((/** @type {any} */ prev) => ({ ...prev, open: !prev.open })),
                    },
                    uiIcon("sort", "↕", 16),
                  ),
                  menuAttrs: { "data-projects-sort-menu": "" },
                  menu: h(
                    "div",
                    { style: { display: "flex", flexDirection: "column", gap: "2px" } },
                    ["lastActive", "created", "name"].map((key) => {
                      var active = sort.key === key;
                      return h(
                        "button",
                        {
                          key: key,
                          type: "button",
                          role: "menuitemradio",
                          "aria-checked": active ? "true" : "false",
                          "data-projects-sort-option": key,
                          style: { ...menuItemStyle, color: active ? T.accentText : T.text },
                          onClick: () =>
                            setSort((/** @type {any} */ prev) => ({ ...prev, key, open: false })),
                        },
                        h(
                          "span",
                          { style: { minWidth: 0, flex: "1 1 auto" } },
                          text(t, `panel.sort.${key}`),
                        ),
                        active ? h("span", { "data-projects-sort-check": "" }, "✓") : null,
                      );
                    }),
                  ),
                }),
                h(
                  "button",
                  {
                    type: "button",
                    style: styles.primaryButton,
                    "data-projects-new": "",
                    onClick: () =>
                      setCreateForm((/** @type {any} */ prev) => ({
                        ...prev,
                        open: true,
                        mode: "",
                        error: "",
                      })),
                  },
                  text(t, "panel.create"),
                ),
              ),
            ),
            view.loading && projects.length === 0
              ? h(
                  "div",
                  { style: { ...styles.meta, padding: "12px 2px" }, "data-projects-loading": "" },
                  text(t, "menu.loading"),
                )
              : null,
            view.error
              ? h(
                  "div",
                  {
                    style: {
                      ...styles.error,
                      ...rowGap8,
                    },
                    "data-projects-error": "",
                  },
                  h("span", { style: { flex: "1 1 auto" } }, view.error),
                  h(
                    "button",
                    {
                      type: "button",
                      style: { ...styles.secondaryButton, fontSize: "11.5px", padding: "1px 8px" },
                      "data-projects-retry": "panel",
                      onClick: () => refresh(),
                    },
                    text(t, "panel.retry"),
                  ),
                )
              : null,
            // 详情打开时列表必须卸载：否则同一批锚点（row / pin / row-menu）会出现两份，
            // 菜单和收藏就会被点到隐藏的那一份上。
            selectedProject
              ? null
              : projects.length === 0 && !view.loading
                ? h(
                    "div",
                    { style: styles.empty, "data-projects-empty": "" },
                    h("span", { style: styles.emptyTitle }, text(t, "panel.empty")),
                    h("span", { style: styles.emptyHint }, text(t, "panel.emptyHint")),
                    // CTA 只在头部保留一个：空态再放一个同名按钮会出现两个完全相同的 Tab 停靠点
                  )
                : visible.length === 0 && query !== ""
                  ? h(
                      "div",
                      { style: styles.empty, "data-projects-search-empty": "" },
                      h("span", { style: styles.emptyHint }, text(t, "panel.searchEmpty")),
                    )
                  : h("div", { style: styles.list, "data-projects-list": "" }, visible.map(row)),
            // 一个项目都没有时，详情页进不去——回收站必须在面板这层有出口，否则恢复入口自锁
            selectedProject
              ? null
              : h(getPanelTrash() ?? (() => null), {
                  api: api,
                  t: t,
                  onChanged: refresh,
                  // O1：删除项目后回收站立即重载（0 是初始值，变化即重新 load）。
                  reloadToken: trashEpoch,
                }),
          ),
          selectedProject
            ? h(ProjectDetailSafe, {
                api: api,
                t: t,
                project: selectedProject,
                // F7 项目切换器：详情页标题栏直接换项目，不用先回列表
                projects: projects,
                onSwitchProject: (/** @type {string} */ id) => setSelectedId(id),
                onBack: () => {
                  setSelectedId(null);
                  // 详情页里建了线程/改了目录，回列表必须刷新，否则面板还显示旧线程数（走查发现）
                  refresh();
                },
                onDeleted: () => {
                  setSelectedId(null);
                  refresh();
                },
                // 恢复/其它"改了项目集合"的操作：只刷新列表，不切换选中项
                onChanged: () => refresh(),
                onToast: pushToast,
                onEditDetails: (/** @type {any} */ target) =>
                  setEditForm({
                    project: target,
                    name: String(target.name ?? ""),
                    goal: String(target.goal ?? ""),
                    icon: String(target.icon ?? ""),
                    busy: false,
                    error: "",
                  }),
              })
            : null,
          (() => {
            // chunk 未就绪时先不渲染（用户再点一次即可）；就绪后惰性创建一次，组件身份保持稳定。
            var modal = ensureNewProjectModal();
            if (modal === null) return null;
            return h(modal, {
              t: t,
              form: createForm,
              setForm: setCreateForm,
              onSubmit: submitCreate,
            });
          })(),
          // F63 首启引导（一次性）：与宿主的「预览版说明」共用同一条用户旅程，排在它之后
          h(FirstRunGuide, {
            t: t,
            open:
              firstRun.loaded === true && firstRun.done === false && firstRun.dismissed !== true,
            available: firstRun.available === true,
            onDone: finishFirstRun,
          }),
          editForm.project
            ? h(
                "div",
                {
                  style: styles.backdrop,
                  "data-projects-edit-details": editForm.project.id,
                  onMouseDown: (/** @type {any} */ event) => {
                    if (event.target === event.currentTarget)
                      setEditForm({ project: null, name: "", goal: "", busy: false, error: "" });
                  },
                  onKeyDownCapture: (/** @type {any} */ event) => {
                    if (event.key === "Escape") {
                      event.stopPropagation();
                      setEditForm({ project: null, name: "", goal: "", busy: false, error: "" });
                    }
                  },
                },
                h(
                  "div",
                  {
                    role: "dialog",
                    "aria-modal": "true",
                    "aria-label": text(t, "panel.rowEdit"),
                    style: styles.dialog,
                  },
                  h(
                    "div",
                    { style: styles.dialogHead },
                    h("span", { style: styles.dialogTitle }, text(t, "panel.rowEdit")),
                  ),
                  h(
                    "label",
                    { style: styles.fieldLabel },
                    h("span", { style: styles.meta }, text(t, "panel.new.nameLabel")),
                    h("input", {
                      style: styles.input,
                      value: String(editForm.name ?? ""),
                      "data-projects-edit-name": "",
                      "data-modal-autofocus": "",
                      onChange: (/** @type {any} */ event) =>
                        setEditForm((/** @type {any} */ prev) => ({
                          ...prev,
                          name: event.target.value,
                        })),
                    }),
                  ),
                  h(
                    "label",
                    { style: styles.fieldLabel },
                    h("span", { style: styles.meta }, text(t, "panel.new.goalLabel")),
                    h("textarea", {
                      style: { ...styles.input, minHeight: "64px" },
                      value: String(editForm.goal ?? ""),
                      placeholder: text(t, "panel.new.goalPlaceholder"),
                      "data-projects-edit-goal": "",
                      onChange: (/** @type {any} */ event) =>
                        setEditForm((/** @type {any} */ prev) => ({
                          ...prev,
                          goal: event.target.value,
                        })),
                    }),
                  ),
                  h(
                    "label",
                    { style: styles.fieldLabel },
                    h("span", { style: styles.meta }, text(t, "panel.new.iconLabel")),
                    h("input", {
                      style: styles.input,
                      value: String(editForm.icon ?? ""),
                      placeholder: "🚀",
                      maxLength: 8,
                      "data-projects-edit-icon": "",
                      onChange: (/** @type {any} */ event) =>
                        setEditForm((/** @type {any} */ prev) => ({
                          ...prev,
                          icon: event.target.value,
                        })),
                    }),
                  ),
                  editForm.error ? h("span", { style: styles.error }, editForm.error) : null,
                  h(
                    "div",
                    { style: { display: "flex", gap: "8px", justifyContent: "flex-end" } },
                    h(
                      "button",
                      {
                        type: "button",
                        style: styles.secondaryButton,
                        "data-projects-edit-cancel": "",
                        onClick: () =>
                          setEditForm({
                            project: null,
                            name: "",
                            goal: "",
                            busy: false,
                            error: "",
                          }),
                      },
                      text(t, "detail.cancel"),
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        style: styles.primaryButton,
                        "data-projects-edit-save": "",
                        disabled: editForm.busy,
                        onClick: saveEdit,
                      },
                      text(t, "panel.rowSave"),
                    ),
                  ),
                ),
              )
            : null,
          rowDelete.project
            ? h(
                "div",
                {
                  style: styles.backdrop,
                  "data-projects-row-delete-panel": rowDelete.project.id,
                  onKeyDownCapture: (/** @type {any} */ event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      closeRowDelete();
                    }
                  },
                },
                h(
                  "div",
                  {
                    role: "alertdialog",
                    "aria-modal": "true",
                    "aria-labelledby": "projects-row-delete-title",
                    "aria-describedby": "projects-row-delete-impact",
                    "data-projects-row-delete-dialog": "",
                    style: { ...styles.dialog, maxWidth: "420px" },
                  },
                  h(
                    "div",
                    { style: styles.dialogHead },
                    h(
                      "span",
                      { id: "projects-row-delete-title", style: styles.dialogTitle },
                      text(t, "panel.rowDeleteTitle"),
                    ),
                  ),
                  h(
                    "span",
                    {
                      id: "projects-row-delete-impact",
                      style: {
                        color: rowDelete.error !== "" ? T.danger : T.text,
                        fontSize: "13px",
                      },
                      "data-projects-row-delete-impact": "",
                      ...(rowDelete.error !== "" ? { "data-projects-row-delete-error": "" } : {}),
                    },
                    // 以前 error 永远被 impact.summary 遮住：拒绝删除时用户看不到任何原因
                    rowDelete.error !== ""
                      ? rowDelete.error
                      : (rowDelete.impact?.impact?.summary ?? ""),
                  ),
                  h(
                    "div",
                    {
                      style: {
                        display: "flex",
                        gap: "8px",
                        justifyContent: "flex-end",
                        marginTop: "8px",
                      },
                    },
                    h(
                      "button",
                      {
                        type: "button",
                        style: styles.secondaryButton,
                        "data-projects-row-delete-cancel": "",
                        onClick: closeRowDelete,
                      },
                      text(t, "detail.deleteCancel"),
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        style: {
                          ...styles.secondaryButton,
                          borderColor: T.danger,
                          color: T.danger,
                        },
                        "data-projects-row-delete-confirm": "",
                        // 约定 §7.4.2：破坏性操作主按钮默认聚焦、回车即执行（与详情页弹窗统一）
                        "data-modal-autofocus": "",
                        "data-projects-danger": "",
                        disabled: rowDelete.busy,
                        onClick: confirmRowDelete,
                      },
                      rowDelete.busy ? text(t, "detail.deleting") : text(t, "detail.deleteConfirm"),
                    ),
                  ),
                ),
              )
            : null,
          h(ToastStack, { items: toasts, onDismiss: dismissToast, t: t }),
        );
      }
      return ProjectsPanel;
    };
  },
});
