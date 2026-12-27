// @ts-check
// client 半的**库视图**（文件面 / 产物面 / 记忆面）与**例程视图**（Routines 页签）。
//
// 为什么合在一个 chunk（ADR 0030 Stage 3d）：两者都是「只在这个页签/面板里用」的中等组件，
// 依赖同构（props + 少量模块级工具），合在一起省掉一层文件跳转；拆开也只是两个工厂函数。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.views.js",
  factory() {
    /**
     * @param {Record<string, any>} deps 模块级工具与兄弟组件（见 client.js 的调用点）
     * @returns {{ LibraryView: Function, RoutinesView: Function, libraryFilesPartialNote: Function }}
     */
    return function createViews(deps) {
      var h = deps.h;
      var useState = deps.useState;
      var useEffect = deps.useEffect;
      var useCallback = deps.useCallback;
      var text = deps.text;
      var call = deps.call;
      var styles = deps.styles;
      var T = deps.T;
      var getArtifactViewer = deps.getArtifactViewer;
      var getRemindersPanel = deps.getRemindersPanel;
      var artifactCardFor = deps.artifactCardFor;
      var baseName = deps.baseName;
      var defaultRoutineDraft = deps.defaultRoutineDraft;
      var formatBytes = deps.formatBytes;
      var formatWhen = deps.formatWhen;
      var isImeConfirmKey = deps.isImeConfirmKey;
      var routineDeleteCloseAllowed = deps.routineDeleteCloseAllowed;
      var RoutineDeleteDialog = deps.RoutineDeleteDialog;
      var routineDraftAfterCreate = deps.routineDraftAfterCreate;
      var smallButton = deps.smallButton;
      var stackColumn6 = deps.stackColumn6;
      var useModalLayer = deps.useModalLayer;

      /**
       * 搜索 partial 的未搜索目录清单（可操作提示：去这些目录开一个会话再重试）。
       * @param {any} t @param {any[]} skippedDirs
       * @returns {string}
       */
      function skippedDirsNote(t, skippedDirs) {
        var dirs = (Array.isArray(skippedDirs) ? skippedDirs : [])
          .filter((/** @type {any} */ item) => item?.reason === "no-session")
          .map((/** @type {any} */ item) => String(item?.dir ?? ""))
          .filter((/** @type {string} */ dir) => dir !== "");
        return dirs.length === 0
          ? ""
          : ` ${text(t, "library.filesSkippedDirs", { dirs: dirs.join(", ") })}`;
      }

      /**
       * Library 文件面的 partial/截断说明：未覆盖目录只列确有 scope 授权失败的（no-session），
       * 预算耗尽不提示去开会话；会话列表截断时如实附加说明。
       * @param {any} t @param {any} files @param {number} totalDirs
       * @returns {string}
       */
      function libraryFilesPartialNote(t, files, totalDirs) {
        if (!files || (files.partial !== true && files.hostLookupTruncated !== true)) return "";
        var notes = [];
        if (files.partial === true) {
          const listed = Array.isArray(files.dirs) ? files.dirs.length : 0;
          const total = Number(totalDirs) > 0 ? Number(totalDirs) : listed;
          let note = text(t, "library.filesPartial", { listed: listed, total: total });
          const skipped = (Array.isArray(files.dirs) ? files.dirs : [])
            .filter(
              (/** @type {any} */ entry) =>
                entry && entry.ok === false && entry.reason === "no-session",
            )
            .map((/** @type {any} */ entry) => String(entry.dir ?? ""))
            .filter((/** @type {string} */ dir) => dir !== "");
          if (skipped.length > 0)
            note = `${note} ${text(t, "library.filesSkippedDirs", { dirs: skipped.join(", ") })}`;
          notes.push(note);
        }
        if (files.hostLookupTruncated === true) notes.push(text(t, "library.hostLookupTruncated"));
        return notes.join(" ");
      }

      /** 搜索 partial 的会话列表截断提示（与是否 partial 无关，由调用点按需追加）。 */
      function hostLookupTruncatedNote(/** @type {any} */ t, /** @type {unknown} */ truncated) {
        return truncated === true ? ` ${text(t, "library.hostLookupTruncated")}` : "";
      }

      /** 搜索失败原因：no-session 且会话列表截断时改用专门文案，不静默当作完整发现。 */
      function searchResultError(/** @type {any} */ result) {
        if (result?.available !== false) return "";
        if (result?.reason === "no-session" && result?.hostLookupTruncated === true)
          return "no-session-truncated";
        return String(result?.reason || "unavailable");
      }

      /** Library 降级原因的人话文案（no-dir / no-session / host-unavailable / search-failed 等）。 */
      function libraryReasonText(/** @type {any} */ t, /** @type {string} */ reason) {
        if (reason === "no-dir") return text(t, "library.filesNoDir");
        if (reason === "no-session") return text(t, "library.filesNoSession");
        if (reason === "no-session-truncated") return text(t, "library.noSessionTruncated");
        if (reason === "budget-exhausted") return text(t, "library.budgetExhausted");
        if (reason === "host-unavailable") return text(t, "library.filesHostUnavailable");
        if (reason === "search-failed") return text(t, "library.searchFailed");
        if (reason === "loading") return text(t, "detail.loading");
        return String(reason || "");
      }

      /**
       * B5 · F33/F34/U15：Library 视图 = 文件面 + 产物面。
       *
       * 视觉对齐 Claude 的 `Artifacts ⌄` 段：小标题 + 计量 + 缩略图列表（标题/类型/版本/时间）。
       * 降级是**明示**的：artifacts 未装或契约不对时写「产物库需要兼容的 dsh-artifacts」，
       * 只列文件面，绝不显示「没有产物」（那是在说谎）。
       * @param {any} props
       */
      function LibraryView(props) {
        const viewerState = useState(null);
        const viewerItem = viewerState[0];
        const setViewerItem = viewerState[1];
        // M4：文件树表格（名称/类型/大小/更新），Claude 的 Library 文件树形态
        const fileTableFor = (/** @type {any} */ dirView) =>
          h(
            "div",
            {
              style: { display: "flex", flexDirection: "column", gap: "1px" },
              "data-projects-library-table": String(dirView.dir),
            },
            h(
              "div",
              {
                style: {
                  display: "grid",
                  gridTemplateColumns: "minmax(0,1fr) 52px 64px 74px",
                  gap: "6px",
                  fontSize: "11px",
                  color: T.faint,
                  padding: "0 2px",
                  borderBottom: `1px solid ${T.borderSoft}`,
                },
                "data-projects-library-table-head": "",
              },
              h("span", {}, text(t, "library.colName")),
              h("span", {}, text(t, "library.colType")),
              h("span", { style: { textAlign: "right" } }, text(t, "library.colSize")),
              h("span", { style: { textAlign: "right" } }, text(t, "library.colUpdated")),
            ),
            (Array.isArray(dirView.entries) ? dirView.entries : []).map(
              (/** @type {any} */ entry) =>
                h(
                  "div",
                  {
                    key: String(entry.path),
                    style: {
                      display: "grid",
                      gridTemplateColumns: "minmax(0,1fr) 52px 64px 74px",
                      gap: "6px",
                      alignItems: "center",
                      fontSize: "11.5px",
                    },
                    "data-projects-library-file": String(entry.path),
                    "data-projects-library-file-type": String(entry.type || "file"),
                    "data-projects-library-file-row": String(entry.path),
                  },
                  h(
                    "span",
                    {
                      style: {
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        fontFamily: "ui-monospace, monospace",
                      },
                      title: String(entry.path),
                    },
                    `${String(entry.type || "file") === "directory" ? "▸ " : ""}${String(entry.name || entry.path)}`,
                  ),
                  h("span", { style: { color: T.faint } }, String(entry.type || "file")),
                  h(
                    "span",
                    {
                      style: { textAlign: "right", color: T.faint },
                      "data-projects-library-file-size": String(entry.path),
                    },
                    Number(entry.size) > 0
                      ? `${Math.max(1, Math.round(Number(entry.size) / 1024))} KB`
                      : "—",
                  ),
                  h(
                    "span",
                    {
                      style: { textAlign: "right", color: T.faint },
                      "data-projects-library-file-updated": String(entry.path),
                    },
                    Number(entry.updatedAt) > 0 ? formatWhen(t, Number(entry.updatedAt)) : "—",
                  ),
                ),
            ),
          );

        var api = props.api;
        var t = props.t;
        var project = props.project || {};
        var library = props.library || null;
        var files = library?.files ?? { available: false, reason: "loading", dirs: [] }; // 未加载时的降级
        var artifacts = library?.artifacts ?? {
          available: false,
          reason: "loading",
          rows: [],
          stored: [],
          summary: {},
        };
        var stored = Array.isArray(artifacts.stored) ? artifacts.stored : [];
        var rows = Array.isArray(artifacts.rows) ? artifacts.rows : [];
        // 合并：服务在线时以行中的实时数据为准；自存映射补旧产物（同 id 去重）。
        /** @type {Record<string, boolean>} */
        var seen = {};
        /** @type {any[]} */
        var artifactRows = [];
        rows.concat(stored).forEach((/** @type {any} */ item) => {
          var id = String(item?.id ?? "");
          if (id === "" || seen[id]) return;
          seen[id] = true;
          artifactRows.push(item);
        });
        var degraded = artifacts.available !== true;
        var summary = artifacts.summary || {};
        var count = Number(summary.count || artifactRows.length || 0);
        var bytes = Number(summary.bytes || 0);
        var loaded = library !== null && library !== undefined;
        var st = useState({
          query: "",
          busy: false,
          matches: null,
          error: "",
          partial: null,
          openNote: "",
          openNoteError: false,
        });
        var view = st[0];
        var setView = st[1];

        var runSearch = () => {
          var query = String(view.query || "").trim();
          if (query === "") {
            setView((/** @type {any} */ prev) => ({
              ...prev,
              matches: null,
              error: "",
              partial: null,
            }));
            return;
          }
          setView((/** @type {any} */ prev) => ({ ...prev, busy: true, error: "", partial: null }));
          call(api.ctx, "searchLibraryFiles", { projectId: project.id, query: query }).then(
            (/** @type {any} */ result) => {
              setView((/** @type {any} */ prev) => ({
                ...prev,
                busy: false,
                matches: Array.isArray(result?.matches) ? result.matches : [],
                error: searchResultError(result),
                partial:
                  result?.available === true && result?.partial === true
                    ? {
                        listed: Number(result?.dirsSearched ?? 0),
                        total: Number(result?.dirsTotal ?? 0),
                        skippedDirs: Array.isArray(result?.skippedDirs) ? result.skippedDirs : [],
                        hostLookupTruncated: result?.hostLookupTruncated === true,
                      }
                    : null,
              }));
            },
            (/** @type {any} */ error) => {
              setView((/** @type {any} */ prev) => ({
                ...prev,
                busy: false,
                matches: [],
                error: String(error?.message ?? error).slice(0, 160),
                partial: null,
              }));
            },
          );
        };

        /** 右栏服务是否可用（宿主没提供时不渲染成"点了才失败"的按钮）。 */
        var openArtifactPanel = () => {
          // 宿主右栏页签（docs/plugin-conventions §8.5）：拿不到就降级为内联提示，不假装打开了。
          // `sidebarRight` 是晚于插件就绪的服务（官方 ui-reference / artifacts 都写进 inject），
          // 而且**不同版本方法名不同**：openTab(kind, opts) 与 openTabIn(sessionId, kind, opts) 都要试。
          var sidebar =
            api.ctx?.sidebarRight ||
            (typeof api.ctx?.get === "function" ? api.ctx.get("sidebarRight") : undefined);
          var opened = false;
          if (typeof sidebar?.openTab === "function") {
            try {
              sidebar.openTab("artifact", { params: { projectId: project.id } });
              opened = true;
            } catch {
              opened = false;
            }
          }
          var sid = "";
          if (!opened && typeof sidebar?.openTabIn === "function") {
            try {
              sid =
                String(props.threads?.[0]?.sessionId || "") ||
                String(project.coordinatorSessionId || "");
              sidebar.openTabIn(sid, "artifact", { params: { projectId: project.id } });
              opened = true;
            } catch {
              opened = false;
            }
          }
          setView((/** @type {any} */ prev) => ({
            ...prev,
            // 成功也要反馈：projects 是全局面板，宿主右栏在当前布局可能根本不可见，
            // 以前 openTab 成功 = 界面零变化，用户会以为按钮坏了。
            openNote: opened
              ? text(t, "library.openedHint")
              : text(t, "library.openPanelUnavailable"),
            openNoteError: !opened,
          }));
          return opened;
        };

        var artifactCard = (/** @type {any} */ item, /** @type {string} */ keyPrefix) =>
          artifactCardFor(
            t,
            item,
            artifacts.available === true,
            keyPrefix,
            (/** @type {any} */ target) => setViewerItem(target),
          );

        return h(
          "div",
          {
            style: { display: "flex", flexDirection: "column", gap: "10px" },
            "data-projects-library": "",
            "data-projects-library-loaded": loaded ? "true" : "false",
            "data-projects-library-artifacts-available":
              artifacts.available === true ? "true" : "false",
            "data-projects-library-degraded": degraded
              ? String(artifacts.reason || "unavailable")
              : "false",
          },
          viewerItem
            ? h(getArtifactViewer() ?? (() => null), {
                t: t,
                item: viewerItem,
                onClose: () => setViewerItem(null),
              })
            : null,
          // —— 标题 + 产物计量 + 打开宿主右栏 ——
          h(
            "div",
            { style: { display: "flex", alignItems: "baseline", gap: "8px", flexWrap: "wrap" } },
            h("h3", { style: styles.name }, text(t, "library.title")),
            h(
              "span",
              { style: styles.meta, "data-projects-library-meter": "" },
              text(t, artifacts.hasMore ? "library.partialMeter" : "library.meter", {
                count: count,
                bytes: formatBytes(bytes),
              }),
            ),
            h("span", { style: { flex: "1 1 auto" } }),
            h(
              "button",
              {
                type: "button",
                style: styles.secondaryButton,
                "data-projects-artifact-open": "",
                disabled: degraded,
                title: degraded
                  ? text(t, "library.artifactsMissing")
                  : text(t, "library.openPanelHint"),
                onClick: openArtifactPanel,
              },
              text(t, "library.openPanel"),
            ),
          ),
          view.openNote
            ? h(
                "div",
                {
                  style: {
                    ...styles.meta,
                    color: view.openNoteError === true ? T.danger : T.dim,
                  },
                  "data-projects-library-open-note": "",
                },
                view.openNote,
              )
            : null,
          // —— 产物面（降级时明示，不显示「没有产物」）——
          degraded
            ? h(
                "div",
                {
                  style: {
                    ...styles.meta,
                    border: `1px dashed ${T.border}`,
                    borderRadius: "10px",
                    padding: "8px 10px",
                  },
                  "data-projects-library-degraded-note": "",
                },
                artifacts.reason
                  ? text(t, "library.unavailableReason", {
                      label: text(t, "library.artifactsMissing"),
                      reason: String(artifacts.reason),
                    })
                  : text(t, "library.artifactsMissing"),
              )
            : artifactRows.length === 0
              ? h(
                  "div",
                  { style: styles.meta, "data-projects-library-artifacts-empty": "" },
                  text(t, "library.artifactsEmpty"),
                )
              : h(
                  "div",
                  {
                    style: { display: "flex", flexDirection: "column", gap: "6px" },
                    "data-projects-library-artifacts": "",
                  },
                  h("span", { style: styles.meta }, `${text(t, "library.artifactsTitle")} ⌄`),
                  artifactRows.map((item) => artifactCard(item, "lib:")),
                ),
          // —— 文件面：宿主 workspaceFiles（search 只搜文件名，UI 必须写明）——
          h(
            "div",
            { style: { display: "flex", flexDirection: "column", gap: "6px" } },
            h(
              "div",
              { style: { display: "flex", alignItems: "baseline", gap: "8px", flexWrap: "wrap" } },
              h("span", { style: styles.name }, text(t, "library.filesTitle")),
              h(
                "span",
                {
                  style: styles.meta,
                  "data-projects-library-file-count": "",
                  ...(files.partial === true
                    ? { "data-projects-library-files-partial": "true" }
                    : {}),
                },
                files.partial === true
                  ? text(t, "library.filesCountPartial", { count: Number(files.total || 0) })
                  : text(t, "library.filesCount", { count: Number(files.total || 0) }),
              ),
            ),
            // AUD-projects-ui-06：service 算好的 files.partial（预算用尽后目录不再列）必须显示出来，
            // 否则多目录项目会把「少列了几个目录」看成「那些目录没文件」。
            libraryFilesPartialNote(
              t,
              files,
              Array.isArray(project.dirs) ? project.dirs.length : 0,
            ) !== ""
              ? h(
                  "span",
                  {
                    style: { ...styles.meta, color: T.danger },
                    "data-projects-library-files-partial-note": "",
                  },
                  libraryFilesPartialNote(
                    t,
                    files,
                    Array.isArray(project.dirs) ? project.dirs.length : 0,
                  ),
                )
              : null,
            h(
              "span",
              {
                style: { ...styles.meta, color: T.faint },
                "data-projects-library-search-note": "",
              },
              text(t, "library.searchByNameOnly"),
            ),
            h(
              "div",
              { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
              h("input", {
                type: "text",
                style: { ...styles.input, flex: "1 1 160px" },
                value: view.query,
                placeholder: text(t, "library.searchPlaceholder"),
                "data-projects-library-search": "",
                onChange: (/** @type {any} */ event) => {
                  setView((/** @type {any} */ prev) => ({
                    ...prev,
                    query: String(event.target.value || ""),
                  }));
                },
                onKeyDown: (/** @type {any} */ event) => {
                  if (isImeConfirmKey(event)) return; // 复审 A4：IME 上词不触发搜索
                  if (event.key === "Enter") runSearch();
                },
              }),
              h(
                "button",
                {
                  type: "button",
                  style: styles.secondaryButton,
                  "data-projects-library-search-run": "",
                  disabled: view.busy === true,
                  onClick: runSearch,
                },
                view.busy ? text(t, "library.searching") : text(t, "library.search"),
              ),
            ),
            view.matches !== null
              ? h(
                  "div",
                  {
                    style: { display: "flex", flexDirection: "column", gap: "2px" },
                    "data-projects-library-matches": "",
                  },
                  view.matches.length === 0
                    ? h("span", { style: styles.meta }, text(t, "library.searchEmpty"))
                    : view.matches.map((/** @type {any} */ match) =>
                        h(
                          "span",
                          {
                            key: String(match.path),
                            style: { ...styles.meta, fontFamily: "ui-monospace, monospace" },
                            "data-projects-library-match": String(match.path),
                          },
                          String(match.path),
                        ),
                      ),
                )
              : null,
            view.partial
              ? h(
                  "span",
                  {
                    style: { ...styles.meta, color: T.danger },
                    "data-projects-library-search-partial": "",
                  },
                  text(t, "library.filesPartial", {
                    listed: view.partial.listed,
                    total: view.partial.total,
                  }),
                  skippedDirsNote(t, view.partial.skippedDirs),
                  hostLookupTruncatedNote(t, view.partial.hostLookupTruncated),
                )
              : null,
            view.error !== ""
              ? h("span", { style: styles.error }, libraryReasonText(t, view.error))
              : null,
            files.available === false
              ? h(
                  "div",
                  {
                    style: { ...styles.meta, color: T.faint },
                    "data-projects-library-files-unavailable": String(files.reason || ""),
                  },
                  libraryReasonText(t, String(files.reason || "")),
                )
              : h(
                  "div",
                  {
                    style: { display: "flex", flexDirection: "column", gap: "6px" },
                    "data-projects-library-files": "",
                  },
                  (Array.isArray(files.dirs) ? files.dirs : []).map((/** @type {any} */ dirView) =>
                    h(
                      "div",
                      {
                        key: String(dirView.dir),
                        style: { display: "flex", flexDirection: "column", gap: "2px" },
                        "data-projects-library-dir": String(dirView.dir),
                      },
                      h(
                        "span",
                        { style: { ...styles.meta, color: T.faint } },
                        baseName(String(dirView.dir)) +
                          (dirView.truncated === true ? ` · ${text(t, "library.truncated")}` : ""),
                      ),
                      dirView.ok === false
                        ? h(
                            "span",
                            { style: styles.error },
                            libraryReasonText(t, String(dirView.reason || dirView.error || "")),
                          )
                        : dirView.entries.length === 0
                          ? h(
                              "span",
                              { style: { ...styles.meta, whiteSpace: "normal", lineHeight: 1.5 } },
                              text(t, "library.filesEmpty"),
                            )
                          : fileTableFor(dirView),
                    ),
                  ),
                ),
          ),
        );
      }

      /** @param {any} props */
      function RoutinesView(props) {
        const api = props.api;
        const t = props.t;
        const project = props.project;
        const [view, setView] = useState(null);
        const [draft, setDraft] = useState(defaultRoutineDraft());
        // O3：删除 routine 会撤掉宿主定时任务并丢历史（不可恢复），先进确认框。
        const [deleteTarget, setDeleteTarget] = useState(null);
        const [busy, setBusy] = useState("");
        const [message, setMessage] = useState({ text: "", ok: null });
        const [history, setHistory] = useState({ routineId: "", rows: [], retention: null });
        // M4：Routines 详情三段（Trigger / Instructions / Runs in），一次只开一个
        const [detailId, setDetailId] = useState("");
        // 编辑一条 routine（指令/频率/时间）：只支持已有 routine，不新增
        const [editId, setEditId] = useState("");
        const [editDraft, setEditDraft] = useState({
          instructions: "",
          frequency: "daily",
          time: "09:00",
        });
        const load = useCallback(() => {
          call(api.ctx, "routinesView", { projectId: project.id }).then(
            (/** @type {any} */ result) => setView(result),
            (/** @type {any} */ error) =>
              setView({ available: false, reason: String(error?.message ?? error), routines: [] }),
          );
        }, [api, project.id]);
        useEffect(() => {
          load();
          const timer = setInterval(() => {
            const doc = typeof document === "undefined" ? null : document;
            if (doc?.hidden === true) return;
            load();
          }, 5000);
          return () => clearInterval(timer);
        }, [load]);
        // O3：删除确认框的 Esc / 默认聚焦 / Tab 环 / 焦点归还（ADR 0002 §确认框）。
        useModalLayer({
          open: deleteTarget !== null,
          selector: "[data-projects-routine-delete-dialog]",
          // busy 时 Esc 不关框（与取消按钮一致），避免「框关了但删除继续」的错觉。
          onClose: () => {
            if (routineDeleteCloseAllowed(deleteTarget)) setDeleteTarget(null);
          },
        });
        const confirmDeleteRoutine = () => {
          const target = deleteTarget;
          if (target === null || target.busy === true) return;
          const routine = target.routine || {};
          setDeleteTarget((/** @type {any} */ prev) => ({ ...prev, busy: true, error: "" }));
          call(api.ctx, "deleteRoutine", { projectId: project.id, routineId: routine.id }).then(
            (/** @type {any} */ result) => {
              setDeleteTarget(null);
              const failed = result && result.ok === false;
              report(
                failed
                  ? String(result.reason) ||
                      text(t, "routines.actionFailed", { label: text(t, "routines.delete") })
                  : text(t, "routines.actionDone", { label: text(t, "routines.delete") }),
                !failed,
              );
              load();
            },
            (/** @type {any} */ error) =>
              setDeleteTarget((/** @type {any} */ prev) =>
                prev === null
                  ? prev
                  : { ...prev, busy: false, error: String(error?.message ?? error).slice(0, 200) },
              ),
          );
        };
        const report = (/** @type {any} */ textValue, /** @type {any} */ ok) =>
          setMessage({ text: textValue, ok });
        /**
         * 跑一条 routine 动作。
         *
         * B1（复审）：busy 状态与展示文案必须分离——busy 判等用稳定 key（如 `"create"`），
         * 提示里用本地化 label。以前 busy 里塞本地化文本、按钮判等仍用 `"create"`，
         * 导致「正在创建…」永远不显示。
         * @param {any} label 成功/失败提示里的动作名（本地化文案）
         * @param {any} promise
         * @param {string} [busyKey] 稳定 busy key（默认用 label；需要判等时显式传）
         */
        const runAction = (
          /** @type {any} */ label,
          /** @type {any} */ promise,
          /** @type {string} */ busyKey,
        ) => {
          setBusy(busyKey === undefined ? label : busyKey);
          report("", null);
          promise.then(
            (/** @type {any} */ result) => {
              setBusy("");
              if (result && result.ok === false)
                report(
                  String(result.reason) ||
                    text(t, "routines.actionFailed", { label: String(label) }),
                  false,
                );
              else report(text(t, "routines.actionDone", { label: String(label) }), true);
              load();
            },
            (/** @type {any} */ error) => {
              setBusy("");
              report(String(error?.message ?? error).slice(0, 200), false);
            },
          );
        };
        /** @type {any[]} */
        const routines = Array.isArray(view?.routines) ? view.routines : [];
        const frequencyOptions = [
          ["manual", text(t, "routines.freq.manual")],
          ["hourly", text(t, "routines.freq.hourly")],
          ["daily", text(t, "routines.freq.daily")],
          ["weekdays", text(t, "routines.freq.weekdays")],
          ["weekly", text(t, "routines.freq.weekly")],
          ["monthly", text(t, "routines.freq.monthly")],
        ];
        const weekdayNames = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((id) =>
          text(t, `routines.weekday.${id}`),
        );
        const automatic = draft.frequency !== "manual";
        return h(
          "div",
          {
            style: { display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 },
            "data-projects-routines": "",
            "data-projects-routines-available": view ? (view.available ? "yes" : "no") : "loading",
          },
          h(
            "div",
            { style: styles.railBodyFull, "data-projects-routines-cost": "" },
            view?.costHint || text(t, "routines.costHint"),
          ),
          view && view.available === false
            ? h(
                "div",
                {
                  style: { ...styles.meta, color: T.danger },
                  "data-projects-routines-unavailable": "",
                },
                text(t, "routines.scheduleUnavailablePrefix") +
                  String(view.reason || "unknown") +
                  text(t, "routines.scheduleUnavailableSuffix"),
              )
            : null,
          // —— 新建表单 ——
          h(
            "div",
            {
              style: {
                ...stackColumn6,
                border: `1px solid ${T.borderSoft}`,
                borderRadius: "10px",
                padding: "8px 10px",
              },
            },
            h("span", { style: styles.name }, text(t, "routines.formTitle")),
            h(
              "label",
              { style: styles.fieldLabel },
              h("span", { style: styles.meta }, text(t, "routines.name")),
              h("input", {
                style: styles.input,
                value: draft.name,
                placeholder: text(t, "routines.namePlaceholder"),
                "data-projects-routine-name": "",
                onChange: (/** @type {any} */ event) =>
                  setDraft((/** @type {any} */ prev) => ({ ...prev, name: event.target.value })),
              }),
            ),
            h(
              "label",
              { style: styles.fieldLabel },
              h("span", { style: styles.meta }, text(t, "routines.instructionsLabel")),
              h("textarea", {
                style: { ...styles.input, minHeight: "54px", resize: "vertical" },
                value: draft.instructions,
                placeholder: text(t, "routines.instructionsPlaceholder"),
                "data-projects-routine-instructions": "",
                onChange: (/** @type {any} */ event) =>
                  setDraft((/** @type {any} */ prev) => ({
                    ...prev,
                    instructions: event.target.value,
                  })),
              }),
            ),
            h(
              "div",
              { style: { display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "flex-end" } },
              h(
                "label",
                { style: { ...styles.fieldLabel, flex: "1 1 150px" } },
                h("span", { style: styles.meta }, text(t, "routines.frequency")),
                h(
                  "select",
                  {
                    style: styles.input,
                    value: draft.frequency,
                    "data-projects-routine-frequency": "",
                    onChange: (/** @type {any} */ event) =>
                      setDraft((/** @type {any} */ prev) => ({
                        ...prev,
                        frequency: event.target.value,
                      })),
                  },
                  frequencyOptions.map((/** @type {any} */ option) =>
                    h("option", { key: option[0], value: option[0] }, option[1]),
                  ),
                ),
              ),
              h(
                "label",
                { style: { ...styles.fieldLabel, flex: "0 1 110px" } },
                h("span", { style: styles.meta }, text(t, "routines.time")),
                h("input", {
                  style: styles.input,
                  value: draft.time,
                  "data-projects-routine-time": "",
                  onChange: (/** @type {any} */ event) =>
                    setDraft((/** @type {any} */ prev) => ({ ...prev, time: event.target.value })),
                }),
              ),
              draft.frequency === "weekly"
                ? h(
                    "label",
                    { style: { ...styles.fieldLabel, flex: "0 1 110px" } },
                    h("span", { style: styles.meta }, text(t, "routines.weekday")),
                    h(
                      "select",
                      {
                        style: styles.input,
                        value: String(draft.weekday),
                        "data-projects-routine-weekday": "",
                        onChange: (/** @type {any} */ event) =>
                          setDraft((/** @type {any} */ prev) => ({
                            ...prev,
                            weekday: Number(event.target.value),
                          })),
                      },
                      weekdayNames.map((/** @type {any} */ label, /** @type {any} */ index) =>
                        h("option", { key: label, value: String(index) }, label),
                      ),
                    ),
                  )
                : null,
              draft.frequency === "monthly"
                ? h(
                    "label",
                    { style: { ...styles.fieldLabel, flex: "0 1 110px" } },
                    h("span", { style: styles.meta }, text(t, "routines.dayOfMonth")),
                    h("input", {
                      style: styles.input,
                      value: String(draft.dayOfMonth),
                      "data-projects-routine-day": "",
                      onChange: (/** @type {any} */ event) =>
                        setDraft((/** @type {any} */ prev) => ({
                          ...prev,
                          dayOfMonth: Number(event.target.value),
                        })),
                    }),
                  )
                : null,
            ),
            h(
              "div",
              { style: { display: "flex", gap: "6px", alignItems: "center" } },
              h(
                "button",
                {
                  type: "button",
                  style: styles.primaryButton,
                  disabled: busy !== "",
                  "data-projects-routine-create": "",
                  onClick: () =>
                    runAction(
                      text(t, "routines.create"),
                      call(api.ctx, "createRoutine", {
                        projectId: project.id,
                        // 宿主网关按**参数名**包：方法与 `(projectId, input)` 对应，
                        // 所以表单字段要落在 input 里（扁平传会被 gateway 判成 unexpected）。
                        input: {
                          name: draft.name,
                          instructions: draft.instructions,
                          frequency: draft.frequency,
                          time: draft.time,
                          weekday: draft.weekday,
                          dayOfMonth: draft.dayOfMonth,
                        },
                      }).then((/** @type {any} */ result) => {
                        // O4：成功才清空（失败保留用户输入）。
                        setDraft((/** @type {any} */ prev) =>
                          routineDraftAfterCreate(prev, result),
                        );
                        return result;
                      }),
                      // B1：busy 用稳定 key，按钮文案才能按 `busy === "create"` 显示「正在创建…」。
                      "create",
                    ),
                },
                busy === "create" ? text(t, "routines.creating") : text(t, "routines.create"),
              ),
              h(
                "span",
                { style: styles.meta },
                automatic ? text(t, "routines.autoHint") : text(t, "routines.manualHint"),
              ),
            ),
            message.text !== ""
              ? h(
                  "span",
                  {
                    style: { ...styles.meta, color: message.ok === false ? T.danger : T.text },
                    "data-projects-routine-message": "",
                  },
                  message.text,
                )
              : null,
          ),
          // —— 列表 ——
          routines.length === 0
            ? h(
                "div",
                {
                  style: { ...styles.meta, whiteSpace: "normal", lineHeight: 1.5 },
                  "data-projects-routines-empty": "",
                },
                text(t, "routines.empty"),
              )
            : h(
                "div",
                { style: { display: "flex", flexDirection: "column", gap: "6px" } },
                routines.map((/** @type {any} */ routine) =>
                  h(
                    "div",
                    {
                      key: routine.id,
                      style: {
                        display: "flex",
                        flexDirection: "column",
                        gap: "4px",
                        border: `1px solid ${T.borderSoft}`,
                        borderRadius: "10px",
                        padding: "8px 10px",
                        minWidth: 0,
                      },
                      "data-projects-routine": routine.id,
                      "data-projects-routine-id": routine.id,
                    },
                    h(
                      "div",
                      { style: { display: "flex", gap: "6px", alignItems: "center", minWidth: 0 } },
                      h(
                        "span",
                        {
                          style: {
                            ...styles.name,
                            flex: "1 1 auto",
                            minWidth: 0,
                            overflow: "hidden",
                          },
                          title: routine.name,
                        },
                        String(routine.name || routine.id),
                      ),
                      h(
                        "span",
                        {
                          style: styles.meta,
                          "data-projects-routine-status":
                            routine.hostStatus || routine.status?.status || "",
                        },
                        routine.enabled === false
                          ? text(t, "routines.disabled")
                          : String(routine.status?.label || ""),
                      ),
                    ),
                    h("span", { style: styles.meta }, String(routine.description || "")),
                    // M4：详情三段（Claude 的 Routines 详情 = Trigger / Instructions / Runs in）
                    h(
                      "button",
                      {
                        type: "button",
                        style: {
                          textAlign: "left",
                          background: "transparent",
                          border: "none",
                          padding: "0",
                          cursor: "pointer",
                          fontSize: "11.5px",
                          color: T.dim,
                        },
                        "data-projects-routine-detail-toggle": routine.id,
                        "data-projects-routine-detail-open":
                          detailId === routine.id ? "true" : "false",
                        onClick: () => setDetailId(detailId === routine.id ? "" : routine.id),
                      },
                      detailId === routine.id
                        ? `▾ ${text(t, "routines.detail")}`
                        : `▸ ${text(t, "routines.detail")}`,
                    ),
                    detailId === routine.id
                      ? h(
                          "div",
                          {
                            style: { display: "flex", flexDirection: "column", gap: "4px" },
                            "data-projects-routine-detail": routine.id,
                          },
                          h(
                            "span",
                            { style: { ...styles.meta, color: T.text, fontWeight: 600 } },
                            text(t, "routines.trigger"),
                          ),
                          h("span", { style: styles.meta }, String(routine.description || "")),
                          h(
                            "span",
                            { style: styles.meta },
                            text(t, "routines.hostStatus", {
                              status: String(
                                routine.hostStatus || routine.status?.status || "unknown",
                              ),
                            }),
                          ),
                          h(
                            "span",
                            { style: { ...styles.meta, color: T.text, fontWeight: 600 } },
                            text(t, "routines.instructions"),
                          ),
                          h(
                            "span",
                            { style: { ...styles.meta, whiteSpace: "pre-wrap" } },
                            String(routine.instructions || "").slice(0, 400),
                          ),
                          h(
                            "span",
                            { style: { ...styles.meta, color: T.text, fontWeight: 600 } },
                            text(t, "routines.runsOn"),
                          ),
                          h(
                            "span",
                            { style: styles.meta, "data-projects-routine-detail-runs": routine.id },
                            `${String(view?.timeZone || "")} · ${String(view?.projectDir || "")}`,
                          ),
                          h(
                            "div",
                            { style: { display: "flex", gap: "6px", marginTop: "2px" } },
                            h(
                              "button",
                              {
                                type: "button",
                                style: smallButton,
                                "data-projects-routine-edit": routine.id,
                                onClick: () => {
                                  setEditId(routine.id);
                                  setEditDraft({
                                    instructions: String(routine.instructions || ""),
                                    frequency: String(routine.frequency || "daily"),
                                    time: String(routine.time || "09:00").slice(0, 5),
                                  });
                                },
                              },
                              text(t, "routines.edit"),
                            ),
                          ),
                          editId === routine.id
                            ? h(
                                "div",
                                {
                                  style: { display: "flex", flexDirection: "column", gap: "4px" },
                                  "data-projects-routine-edit-form": routine.id,
                                },
                                h("textarea", {
                                  style: {
                                    ...styles.input,
                                    minHeight: "64px",
                                    fontFamily: "inherit",
                                  },
                                  value: editDraft.instructions,
                                  "data-projects-routine-edit-instructions": "",
                                  onChange: (/** @type {any} */ event) =>
                                    setEditDraft((/** @type {any} */ prev) => ({
                                      ...prev,
                                      instructions: event.target.value,
                                    })),
                                }),
                                h(
                                  "div",
                                  { style: { display: "flex", gap: "6px" } },
                                  h(
                                    "select",
                                    {
                                      style: styles.input,
                                      value: editDraft.frequency,
                                      "data-projects-routine-edit-frequency": "",
                                      onChange: (/** @type {any} */ event) =>
                                        setEditDraft((/** @type {any} */ prev) => ({
                                          ...prev,
                                          frequency: event.target.value,
                                        })),
                                    },
                                    [
                                      "manual",
                                      "hourly",
                                      "daily",
                                      "weekdays",
                                      "weekly",
                                      "monthly",
                                    ].map((/** @type {string} */ value) =>
                                      h("option", { key: value, value }, value),
                                    ),
                                  ),
                                  h("input", {
                                    style: { ...styles.input, width: "90px" },
                                    value: editDraft.time,
                                    placeholder: "HH:mm",
                                    "data-projects-routine-edit-time": "",
                                    onChange: (/** @type {any} */ event) =>
                                      setEditDraft((/** @type {any} */ prev) => ({
                                        ...prev,
                                        time: event.target.value,
                                      })),
                                  }),
                                ),
                                h(
                                  "button",
                                  {
                                    type: "button",
                                    style: smallButton,
                                    "data-projects-routine-edit-save": routine.id,
                                    onClick: () =>
                                      runAction(
                                        text(t, "routines.update"),
                                        call(api.ctx, "updateRoutine", {
                                          projectId: project.id,
                                          routineId: routine.id,
                                          input: {
                                            name: String(routine.name || routine.id),
                                            instructions: editDraft.instructions,
                                            frequency: editDraft.frequency,
                                            time: editDraft.time,
                                          },
                                        }).then((/** @type {any} */ result) => {
                                          if (result?.ok === true) setEditId("");
                                          return result;
                                        }),
                                      ),
                                  },
                                  text(t, "routines.save"),
                                ),
                              )
                            : null,
                        )
                      : null,
                    h(
                      "span",
                      { style: styles.meta, "data-projects-routine-lastdelivery": "" },
                      routine.lastDelivery?.deliveredAt
                        ? text(t, "routines.lastDelivery", {
                            at: String(routine.lastDelivery.deliveredAt),
                          })
                        : routine.lastRunAt
                          ? text(t, "routines.lastRun", { at: String(routine.lastRunAt) })
                          : text(t, "routines.historyEmpty"),
                    ),
                    h(
                      "div",
                      { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
                      h(
                        "button",
                        {
                          type: "button",
                          style: smallButton,
                          disabled: busy !== "",
                          "data-projects-routine-toggle": routine.id,
                          onClick: () =>
                            runAction(
                              text(t, "routines.switch"),
                              call(api.ctx, "setRoutineEnabled", {
                                projectId: project.id,
                                routineId: routine.id,
                                enabled: routine.enabled === false,
                              }),
                            ),
                        },
                        routine.enabled === false
                          ? text(t, "routines.enable")
                          : text(t, "routines.disable"),
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          style: smallButton,
                          disabled: busy !== "",
                          title: text(t, "routines.deliveryNote"),
                          "data-projects-routine-run": routine.id,
                          onClick: () =>
                            runAction(
                              "Run now",
                              call(api.ctx, "runRoutineNow", {
                                projectId: project.id,
                                routineId: routine.id,
                              }),
                            ),
                        },
                        "Run now",
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          style: smallButton,
                          "data-projects-routine-history": routine.id,
                          onClick: () => {
                            call(api.ctx, "routineHistory", {
                              projectId: project.id,
                              routineId: routine.id,
                            }).then(
                              (/** @type {any} */ result) =>
                                setHistory({
                                  routineId: routine.id,
                                  rows: Array.isArray(result?.rows) ? result.rows : [],
                                  retention: result?.retention ?? null,
                                  hostAvailable: result?.hostAvailable === true,
                                }),
                              (/** @type {any} */ error) =>
                                setHistory({
                                  routineId: routine.id,
                                  rows: [],
                                  retention: null,
                                  error: String(error?.message ?? error),
                                }),
                            );
                          },
                        },
                        "History",
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          style: { ...smallButton, color: T.danger },
                          disabled: busy !== "",
                          "data-projects-routine-delete": routine.id,
                          // O3：不再直接删——先开确认框，确认后才调 RPC。
                          onClick: () => setDeleteTarget({ routine, busy: false, error: "" }),
                        },
                        text(t, "routines.delete"),
                      ),
                    ),
                    history.routineId === routine.id
                      ? h(
                          "div",
                          {
                            style: { display: "flex", flexDirection: "column", gap: "2px" },
                            "data-projects-routine-history-panel": routine.id,
                            "data-projects-routine-history-count": String(history.rows.length),
                          },
                          history.rows.length === 0
                            ? h("span", { style: styles.meta }, text(t, "routines.historyNone"))
                            : history.rows.map((/** @type {any} */ row, /** @type {any} */ index) =>
                                h(
                                  "span",
                                  { key: index, style: styles.meta },
                                  [
                                    String(row.at || ""),
                                    String(row.status || ""),
                                    String(row.message || ""),
                                  ]
                                    .filter((part) => part !== "")
                                    .join(" · "),
                                ),
                              ),
                          history.retention
                            ? h(
                                "span",
                                { style: styles.meta },
                                text(t, "routines.retention", {
                                  days:
                                    String(history.retention.days ?? "?") +
                                    text(t, "routines.retentionDays"),
                                  records:
                                    String(history.retention.records ?? "?") +
                                    text(t, "routines.retentionRecords"),
                                }),
                              )
                            : null,
                        )
                      : null,
                  ),
                ),
              ),
          h(getRemindersPanel() ?? (() => null), { api: api, t: props.t, project: project }),
          deleteTarget === null
            ? null
            : h(
                "div",
                { key: "routine-delete-layer" },
                h(RoutineDeleteDialog, {
                  t: t,
                  routine: deleteTarget.routine,
                  busy: deleteTarget.busy === true,
                  error: deleteTarget.error || "",
                  onCancel: () => setDeleteTarget(null),
                  onConfirm: confirmDeleteRoutine,
                }),
              ),
        );
      }

      // —— B4 · F30 提醒（双模式：timer 免费 / schedule 计费）——
      return { LibraryView, RoutinesView, libraryFilesPartialNote };
    };
  },
});
