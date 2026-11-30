// @ts-check
// client 半的**零散视图与浮层**（chunk）：产物查看器 / 提醒面板 / 回收站面板 / 通知浮层 / 线程重命名。
//
// 为什么合一个 chunk（ADR 0030 Stage 3e）：五个组件各自只有 70–360 行，依赖同构（props + 少量模块级
// 工具），搬进同一个文件省掉多次接线；它们被「库视图 / 例程视图 / 主面板」这几个 chunk 或详情页引用，
// 所以由 `client.js` 用 `ensureMisc()` 惰性构造后，通过 **getter** 传给那些 chunk（chunk 之间不互相 import）。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.misc.js",
  factory() {
    /**
     * @param {Record<string, any>} deps 模块级工具与兄弟组件（见 client.js 的调用点）
     * @returns {Record<string, Function>}
     */
    return function createMisc(deps) {
      var h = deps.h;
      var useState = deps.useState;
      var useEffect = deps.useEffect;
      var useCallback = deps.useCallback;
      var text = deps.text;
      var call = deps.call;
      var styles = deps.styles;
      var T = deps.T;
      var diffAttention = deps.diffAttention;
      var menuItemProps = deps.menuItemProps;
      var parseArtifactBlocks = deps.parseArtifactBlocks;
      var React = deps.React;
      var renderArtifactBlocks = deps.renderArtifactBlocks;
      var smallButton = deps.smallButton;
      var stackColumn6 = deps.stackColumn6;
      var summarize = deps.summarize;
      var useModalLayer = deps.useModalLayer;
      var Z = deps.Z;

      /**
       * 产物内容查看器（弹层）。内容走同源 HTTP 路由 `/artifacts/<id>`（带页面凭据），
       * 不需要新 RPC——所以在旧宿主上也能用。
       * @param {any} props
       */
      function ArtifactViewer(props) {
        var t = props.t;
        var item = props.item || {};
        // AUD-projects-ui-04：产物查看器是 4 个入口共用的全屏遮罩，以前没有 dialog 语义、
        // 没有 Esc、也不接管焦点（键盘用户打开后 Esc 关不掉、焦点还在背景里）。
        useModalLayer({
          open: true,
          selector: "[data-projects-artifact-dialog]",
          onClose: () => {
            if (typeof props.onClose === "function") props.onClose();
          },
        });
        var st = useState({ loading: true, error: "", blocks: [], text: "" });
        var view = st[0];
        var setView = st[1];
        useEffect(() => {
          var id = String(item.id || "");
          if (id === "") return undefined;
          var alive = true;
          fetch(`/artifacts/${encodeURIComponent(id)}`, { credentials: "same-origin" })
            .then((response) => {
              if (!response.ok) throw new Error(`HTTP ${response.status}`);
              return response.text();
            })
            .then((text) => {
              if (!alive) return;
              setView({ loading: false, error: "", blocks: parseArtifactBlocks(text), text: text });
            })
            .catch((error) => {
              if (!alive) return;
              setView({
                loading: false,
                error: String(error?.message ? error.message : error),
                blocks: [],
                text: "",
              });
            });
          return () => {
            alive = false;
          };
        }, [item.id]);
        return h(
          "div",
          {
            style: {
              position: "fixed",
              inset: "0",
              zIndex: Z.viewer,
              background: "rgba(0,0,0,0.45)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            },
            "data-projects-artifact-viewer": String(item.id || ""),
            onClick: (/** @type {any} */ event) => {
              if (event.target === event.currentTarget && typeof props.onClose === "function")
                props.onClose();
            },
          },
          h(
            "div",
            {
              role: "dialog",
              "aria-modal": "true",
              "aria-labelledby": "projects-artifact-title",
              "data-projects-artifact-dialog": "",
              style: {
                width: "min(760px, calc(100vw - 64px))",
                maxHeight: "calc(100vh - 96px)",
                overflow: "auto",
                background: T.card,
                border: `1px solid ${T.border}`,
                borderRadius: "12px",
                padding: "14px 16px",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                boxShadow: "0 18px 48px rgba(0,0,0,0.35)",
              },
            },
            h(
              "div",
              { style: { display: "flex", alignItems: "center", gap: "8px" } },
              h(
                "span",
                {
                  id: "projects-artifact-title",
                  style: { ...styles.name, flex: "1 1 auto", minWidth: 0 },
                },
                String(item.title || item.id || ""),
              ),
              h(
                "button",
                {
                  type: "button",
                  style: { ...styles.secondaryButton, padding: "1px 8px", fontSize: "11.5px" },
                  "data-modal-autofocus": "",
                  "data-projects-artifact-viewer-close": "",
                  onClick: () => {
                    if (typeof props.onClose === "function") props.onClose();
                  },
                },
                text(t, "artifacts.viewerClose"),
              ),
            ),
            view.loading
              ? h("span", { style: styles.meta }, text(t, "artifacts.viewerLoading"))
              : view.error !== ""
                ? h(
                    "span",
                    { style: styles.error },
                    text(t, "artifacts.viewerErrorLine", {
                      label: text(t, "artifacts.viewerError"),
                      reason: view.error,
                    }),
                  )
                : renderArtifactBlocks(view.blocks),
          ),
        );
      }

      /** @param {any} props */
      function RemindersPanel(props) {
        const api = props.api;
        const t = props.t;
        const project = props.project;
        const [view, setView] = useState(null);
        const [form, setForm] = useState({
          open: false,
          mode: "",
          text: "",
          minutes: "5",
          message: "",
          ok: null,
          busy: false,
        });
        const load = useCallback(() => {
          call(api.ctx, "remindersView", { projectId: project.id }).then(
            (/** @type {any} */ result) => setView(result),
            (/** @type {any} */ error) =>
              setView({ list: [], defaultMode: "timer", reason: String(error?.message ?? error) }),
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
        const defaultMode = String(view?.defaultMode || "timer");
        const openForm = () =>
          setForm((/** @type {any} */ prev) => ({
            ...prev,
            open: true,
            mode: defaultMode,
            message: "",
            ok: null,
          }));
        const patch = (/** @type {any} */ next) =>
          setForm((/** @type {any} */ prev) => ({ ...prev, ...next }));
        const submit = () => {
          const minutes = Number(String(form.minutes).trim());
          const dueAt = new Date(Date.now() + (Number.isFinite(minutes) ? minutes : 0) * 60_000);
          patch({ busy: true, message: "", ok: null });
          call(api.ctx, "createReminder", {
            projectId: project.id,
            input: {
              at: dueAt.toISOString(),
              text: form.text,
              mode: form.mode || defaultMode,
            },
          }).then(
            (/** @type {any} */ result) => {
              if (result && result.ok === false) {
                patch({
                  busy: false,
                  ok: false,
                  message: String(result.reason) || text(t, "reminders.createFailed"),
                });
                return;
              }
              patch({
                busy: false,
                ok: true,
                message: text(t, "reminders.created", { mode: String(result?.mode || "") }),
              });
              load();
            },
            (/** @type {any} */ error) =>
              patch({
                busy: false,
                ok: false,
                message: String(error?.message ?? error).slice(0, 200),
              }),
          );
        };
        /** @type {any[]} */
        const list = Array.isArray(view?.list) ? view.list : [];
        /** @type {any[]} */
        const active = list.filter((/** @type {any} */ item) => item.state === "pending");
        /** @type {any[]} */
        const fired = list.filter((/** @type {any} */ item) => item.state === "fired");
        const modeNote =
          (form.mode || defaultMode) === "schedule"
            ? text(t, "reminders.note.schedule")
            : text(t, "reminders.note.timer");
        return h(
          "div",
          {
            style: {
              ...stackColumn6,
              border: `1px solid ${T.borderSoft}`,
              borderRadius: "10px",
              padding: "8px 10px",
              marginTop: "6px",
            },
            "data-projects-reminders": "",
            "data-projects-reminder-default": defaultMode,
            "data-projects-reminder-pending": String(view?.pendingCount ?? active.length),
            "data-projects-reminder-unread": String(view?.unreadCount ?? 0),
            "data-projects-reminder-armed": String(view?.armed?.armed ?? 0),
          },
          h(
            "div",
            { style: { display: "flex", gap: "6px", alignItems: "center", minWidth: 0 } },
            h(
              "span",
              { style: { ...styles.name, flex: "1 1 auto" } },
              fired.length > 0
                ? text(t, "reminders.titleFired", {
                    pending: String(active.length),
                    fired: String(fired.length),
                  })
                : text(t, "reminders.title", { pending: String(active.length) }),
            ),
            h(
              "button",
              {
                type: "button",
                style: { ...styles.secondaryButton, padding: "2px 10px", fontSize: "12px" },
                "data-projects-reminder-open": "",
                onClick: openForm,
              },
              text(t, "reminders.new"),
            ),
          ),
          h(
            "div",
            { style: styles.railBodyFull },
            text(t, "reminders.defaultLine", {
              mode:
                defaultMode === "schedule"
                  ? text(t, "reminders.mode.schedule")
                  : text(t, "reminders.mode.timer"),
            }),
          ),
          h(
            "div",
            { style: { display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" } },
            h("span", { style: styles.meta }, text(t, "reminders.defaultLabel")),
            [
              ["timer", text(t, "reminders.mode.timer")],
              ["schedule", text(t, "reminders.mode.schedule")],
            ].map((/** @type {any} */ option) =>
              h(
                "button",
                {
                  key: option[0],
                  type: "button",
                  "data-projects-reminder-default-option": option[0],
                  "aria-selected": defaultMode === option[0] ? "true" : "false",
                  style: {
                    ...smallButton,
                    ...(defaultMode === option[0]
                      ? { borderColor: T.accentText, color: T.accentText }
                      : {}),
                  },
                  onClick: () =>
                    call(api.ctx, "setReminderDefault", {
                      projectId: project.id,
                      mode: option[0],
                    }).then(() => load()),
                },
                option[1],
              ),
            ),
          ),
          form.open
            ? h(
                "div",
                {
                  style: {
                    ...stackColumn6,
                    border: `1px solid ${T.border}`,
                    borderRadius: "10px",
                    padding: "8px 10px",
                  },
                  // AUD-projects-ui-12：这是一张内联表单，不是模态：以前声明 aria-modal 会让
                  // 屏读器把背景判为不可用，而背景其实可点。改 role=group + 标题关联。
                  role: "group",
                  "aria-labelledby": "projects-reminder-form-title",
                  "data-projects-reminder-dialog": "open",
                },
                h(
                  "div",
                  { style: { display: "flex", gap: "6px", alignItems: "center" } },
                  h(
                    "span",
                    { style: styles.name, id: "projects-reminder-form-title" },
                    text(t, "reminders.dialogTitle"),
                  ),
                  h("span", { style: { flex: "1 1 auto" } }),
                  h(
                    "button",
                    {
                      type: "button",
                      style: styles.iconButton,
                      "data-projects-reminder-close": "",
                      "aria-label": text(t, "reminders.close"),
                      onClick: () => patch({ open: false }),
                    },
                    "✕",
                  ),
                ),
                h(
                  "div",
                  { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
                  [
                    ["timer", text(t, "reminders.mode.timerPill")],
                    ["schedule", text(t, "reminders.mode.schedulePill")],
                  ].map((/** @type {any} */ option) =>
                    h(
                      "button",
                      {
                        key: option[0],
                        type: "button",
                        "data-projects-reminder-mode": option[0],
                        "aria-selected":
                          (form.mode || defaultMode) === option[0] ? "true" : "false",
                        style: {
                          ...styles.button,
                          borderColor:
                            (form.mode || defaultMode) === option[0] ? T.accentText : T.border,
                          color: (form.mode || defaultMode) === option[0] ? T.accentText : T.text,
                        },
                        onClick: () => patch({ mode: option[0] }),
                      },
                      option[1],
                    ),
                  ),
                ),
                h("span", { style: styles.meta, "data-projects-reminder-note": "" }, modeNote),
                h(
                  "label",
                  { style: styles.fieldLabel },
                  h("span", { style: styles.meta }, text(t, "reminders.textLabel")),
                  h("input", {
                    style: styles.input,
                    value: form.text,
                    placeholder: text(t, "reminders.textPlaceholder"),
                    "data-projects-reminder-text": "",
                    "data-modal-autofocus": "",
                    onChange: (/** @type {any} */ event) => patch({ text: event.target.value }),
                  }),
                ),
                h(
                  "label",
                  { style: styles.fieldLabel },
                  h("span", { style: styles.meta }, text(t, "reminders.minutesLabel")),
                  h("input", {
                    style: styles.input,
                    value: form.minutes,
                    inputMode: "decimal",
                    "data-projects-reminder-minutes": "",
                    onChange: (/** @type {any} */ event) => patch({ minutes: event.target.value }),
                  }),
                ),
                h(
                  "div",
                  { style: { display: "flex", gap: "6px", alignItems: "center" } },
                  h(
                    "button",
                    {
                      type: "button",
                      style: styles.primaryButton,
                      disabled: form.busy === true,
                      "data-projects-reminder-submit": "",
                      onClick: submit,
                    },
                    form.busy === true
                      ? text(t, "reminders.creating")
                      : text(t, "reminders.create"),
                  ),
                  form.message !== ""
                    ? h(
                        "span",
                        {
                          style: { ...styles.meta, color: form.ok === false ? T.danger : T.text },
                          "data-projects-reminder-message": "",
                        },
                        String(form.message),
                      )
                    : null,
                ),
              )
            : null,
          list.length > 0
            ? h(
                "div",
                { style: { display: "flex", flexDirection: "column", gap: "2px" } },
                list.map((reminder) =>
                  h(
                    "div",
                    {
                      key: reminder.id,
                      style: { display: "flex", gap: "6px", alignItems: "center", minWidth: 0 },
                      "data-projects-reminder-row": reminder.id,
                      "data-projects-reminder-state": String(reminder.state || ""),
                    },
                    h(
                      "span",
                      {
                        style: {
                          ...styles.meta,
                          flex: "1 1 auto",
                          minWidth: 0,
                          overflow: "hidden",
                        },
                        title: String(reminder.text || ""),
                      },
                      [
                        String(reminder.text || ""),
                        reminder.mode === "schedule"
                          ? text(t, "reminders.mode.schedule")
                          : text(t, "reminders.mode.timer"),
                        String(reminder.remaining?.text || ""),
                        reminder.state === "fired" ? text(t, "reminders.fired") : "",
                      ]
                        .filter((piece) => piece !== "")
                        .join(" · "),
                    ),
                    reminder.state === "pending"
                      ? h(
                          "button",
                          {
                            type: "button",
                            style: smallButton,
                            "data-projects-reminder-complete": reminder.id,
                            onClick: () =>
                              call(api.ctx, "completeReminder", {
                                projectId: project.id,
                                reminderId: reminder.id,
                              }).then(() => load()),
                          },
                          text(t, "reminders.complete"),
                        )
                      : null,
                    reminder.state === "pending"
                      ? h(
                          "button",
                          {
                            type: "button",
                            style: smallButton,
                            "data-projects-reminder-cancel": reminder.id,
                            onClick: () =>
                              call(api.ctx, "cancelReminder", {
                                projectId: project.id,
                                reminderId: reminder.id,
                              }).then(() => load()),
                          },
                          text(t, "reminders.cancel"),
                        )
                      : null,
                  ),
                ),
              )
            : null,
        );
      }

      // —— B4 · F52 权限收窄（默认「继承宿主」，只会收窄，不会放宽）——

      /**
       * 面板级回收站（只在"一个项目都没有"时出现）。
       * 为什么需要它：回收站原先只挂在项目详情页里，删掉最后一个项目后就再也进不去详情页，
       * 恢复入口自锁——这是 0.6.0 验收时发现的死锁。这里给一条不依赖项目的出路。
       * @param {any} props
       */
      function PanelTrash(props) {
        const api = props.api;
        const t = props.t;
        const stateTuple = useState({ entries: [], loaded: false, message: "", pending: "" });
        const state = stateTuple[0];
        const setState = stateTuple[1];
        const size = (/** @type {number} */ bytes) => {
          const n = Number.isFinite(bytes) ? Math.max(0, Number(bytes)) : 0;
          if (n < 1024) return `${n} B`;
          if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
          return `${(n / 1024 / 1024).toFixed(1)} MB`;
        };
        const load = useCallback(() => {
          call(api.ctx, "listTrash", {}).then(
            (/** @type {any} */ result) =>
              setState((/** @type {any} */ prev) => ({
                ...prev,
                entries: Array.isArray(result?.entries) ? result.entries : [],
                loaded: true,
              })),
            (/** @type {any} */ error) =>
              setState((/** @type {any} */ prev) => ({
                ...prev,
                loaded: true,
                message: String(error?.message ?? error),
              })),
          );
        }, [api, setState]);
        // O1：挂载时加载一次；父级删除项目后通过 reloadToken 通知回收站重载，
        // 复用同一个 load 路径，不重置整个面板。
        const reloadToken = props.reloadToken;
        useEffect(() => {
          load();
        }, [load, reloadToken]);
        const restore = useCallback(
          (/** @type {any} */ entry) => {
            call(api.ctx, "restoreTrash", { entryId: entry.entryId }).then(
              (/** @type {any} */ result) => {
                setState({
                  entries: [],
                  loaded: false,
                  message: text(t, "detail.trashRestored", {
                    name: result?.name ?? "",
                    count: result?.threadCount ?? 0,
                  }),
                  pending: "",
                });
                load();
                props.onChanged();
              },
              (/** @type {any} */ error) =>
                setState((/** @type {any} */ prev) => ({
                  ...prev,
                  message: text(t, "detail.trashFailed", {
                    reason: String(error?.message ?? error),
                  }),
                })),
            );
          },
          [api, load, props, setState, t],
        );
        const remove = useCallback(
          (/** @type {any} */ entry) => {
            if (state.pending !== entry.entryId) {
              setState((/** @type {any} */ prev) => ({ ...prev, pending: entry.entryId }));
              return;
            }
            call(api.ctx, "deleteTrashEntry", {
              options: { entryId: entry.entryId, confirm: true },
            }).then(
              (/** @type {any} */ result) => {
                setState((/** @type {any} */ prev) => ({
                  ...prev,
                  pending: "",
                  entries: prev.entries.filter(
                    (/** @type {any} */ item) => item.entryId !== entry.entryId,
                  ),
                  message: text(t, "detail.trashDeleted", {
                    size: size(Number(result?.bytes ?? entry.sizeBytes)),
                  }),
                }));
              },
              (/** @type {any} */ error) =>
                setState((/** @type {any} */ prev) => ({
                  ...prev,
                  message: text(t, "detail.trashDeleteFailed", {
                    reason: String(error?.message ?? error),
                  }),
                })),
            );
          },
          [api, setState, state.pending, t],
        );
        if (state.entries.length === 0 && state.message === "") {
          return h(
            "div",
            { "data-projects-trash": "", style: { ...styles.meta, marginTop: "8px" } },
            text(t, "detail.trashEmpty"),
          );
        }
        return h(
          "div",
          {
            "data-projects-trash": "",
            style: {
              border: `1px solid ${T.border}`,
              borderRadius: "8px",
              padding: "8px 10px",
              marginTop: "10px",
              ...stackColumn6,
            },
          },
          h("div", { style: styles.name }, text(t, "detail.trashTitle")),
          state.entries.map((/** @type {any} */ entry) =>
            h(
              "div",
              {
                key: entry.entryId,
                "data-projects-trash-row": entry.entryId,
                style: {
                  display: "flex",
                  gap: "8px",
                  alignItems: "center",
                  justifyContent: "space-between",
                },
              },
              h(
                "span",
                {
                  style: {
                    ...styles.meta,
                    minWidth: 0,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  },
                },
                text(t, "panel.trashRow", {
                  name: entry.name,
                  threads: entry.threadCount,
                  size: size(entry.sizeBytes),
                }),
              ),
              h(
                "div",
                { style: { display: "flex", gap: "6px" } },
                h(
                  "button",
                  {
                    type: "button",
                    style: styles.button,
                    "data-projects-trash-restore": entry.entryId,
                    onClick: () => restore(entry),
                  },
                  text(t, "detail.trashRestore"),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    style: { ...styles.button, borderColor: T.danger, color: T.danger },
                    "data-projects-trash-delete": entry.entryId,
                    onClick: () => remove(entry),
                  },
                  state.pending === entry.entryId
                    ? text(t, "detail.trashDeleteConfirm", { size: size(entry.sizeBytes) })
                    : text(t, "detail.trashDelete"),
                ),
              ),
            ),
          ),
          state.message !== ""
            ? h("div", { style: styles.meta, "data-projects-trash-result": "" }, state.message)
            : null,
        );
      }

      /**
       * 全局通知：轮询各活跃项目的线程状态，新出现「失败 / 等你」时弹一条应用内 toast。
       * 不依赖浏览器 Notification（那条需要用户手势授权，默认不开）。
       * @param {{api: any, t: any, onOpen?: () => void}} props
       */
      function ProjectsNotifier(props) {
        const api = props.api;
        const t = props.t;
        const state = useState(null);
        const notice = state[0];
        const setNotice = state[1];
        // B4/F30：提醒到点后由宿主标记 fired+unread，这里轮询出来弹 toast（弹过就 ack）。
        const reminderState = useState(null);
        const reminderNotice = reminderState[0];
        const setReminderNotice = reminderState[1];
        const previous = React.useRef({ threads: {}, projects: [] });

        useEffect(() => {
          let cancelled = false;
          const tick = () => {
            // 页面在后台时不轮询：每 5s 一次 listProjects + 每项目 progress，
            // 在用户没看的时候纯属浪费（而且没人能看见 toast）。
            const doc = typeof document === "undefined" ? null : document;
            if (doc?.hidden === true) return;
            // 轻量 RPC：只回线程六态 + 项目通知开关；不再每 5s 对每个项目跑 progress()。
            // 以前 progress() 会为每条 isolated 线程 spawn 一次 git，多项目时是进程风暴。
            call(api.ctx, "threadStates").then(
              (/** @type {any} */ projects) => {
                if (cancelled || !Array.isArray(projects)) return;
                /** @type {Record<string, {state: string, projectId?: string}>} */
                const threads = {};
                /** @type {Record<string, any>} */
                const prefsByProject = {};
                for (const project of projects) {
                  const projectId = String(project?.projectId ?? "");
                  if (projectId === "") continue;
                  prefsByProject[projectId] = project.notifyPrefs || {};
                  for (const row of project.rows ?? []) {
                    threads[String(row.sessionId)] = {
                      state: String(row.state ?? "idle"),
                      projectId,
                    };
                  }
                }
                const active = projects.map((/** @type {any} */ project) => project.projectId);
                const next = {
                  threads,
                  projects: active,
                };
                const items = diffAttention(previous.current, next);
                previous.current = next;
                // F58：按项目的通知开关过滤（项目没配置就用默认值：失败/等你开、完成关）
                const defaults = { failed: true, "waiting-user": true, completed: false };
                const filtered = items.filter((/** @type {any} */ item) => {
                  const override = prefsByProject[item.projectId] || {};
                  const prefs = { ...defaults, ...override };
                  return prefs[item.kind] !== false;
                });
                const counts = summarize(filtered);
                const parts = [];
                if (counts.failed > 0)
                  parts.push(text(t, "notify.failed", { count: counts.failed }));
                if (counts.waiting > 0)
                  parts.push(text(t, "notify.waiting", { count: counts.waiting }));
                if (counts.completed > 0)
                  parts.push(text(t, "notify.completed", { count: counts.completed }));
                const line = parts.join(" · ");
                if (line !== "") setNotice({ text: line, at: Date.now() });
              },
              () => {},
            );
          };
          tick();
          const timer = setInterval(tick, 5000);
          return () => {
            cancelled = true;
            clearInterval(timer);
          };
        }, [api]);

        useEffect(() => {
          let cancelled = false;
          const tick = () => {
            const doc = typeof document === "undefined" ? null : document;
            if (doc?.hidden === true) return;
            call(api.ctx, "allDueReminders").then(
              (/** @type {any} */ result) => {
                if (cancelled) return;
                const todo = Array.isArray(result?.todo) ? result.todo : [];
                if (todo.length === 0) return;
                setReminderNotice({
                  ids: todo.map((/** @type {any} */ item) => ({
                    projectId: item.projectId,
                    id: item.id,
                  })),
                  text: todo
                    .map((/** @type {any} */ item) => String(item.text || ""))
                    .filter((/** @type {string} */ line) => line !== "")
                    .join(" · "),
                  at: Date.now(),
                });
                // 弹过就标 notified：关掉再开不重复弹（unread 标记仍在提醒列表里）
                for (const item of todo) {
                  void call(api.ctx, "ackReminder", {
                    projectId: item.projectId,
                    reminderId: item.id,
                  }).catch(() => {});
                }
              },
              () => {},
            );
          };
          tick();
          const timer = setInterval(tick, 3000);
          return () => {
            cancelled = true;
            clearInterval(timer);
          };
        }, [api]);

        useEffect(() => {
          if (!notice) return undefined;
          const timer = setTimeout(() => setNotice(null), 8000);
          return () => clearTimeout(timer);
        }, [notice]);

        useEffect(() => {
          if (!reminderNotice) return undefined;
          const timer = setTimeout(() => setReminderNotice(null), 12000);
          return () => clearTimeout(timer);
        }, [reminderNotice]);

        return h(
          "div",
          { "data-projects-notifier": "", style: { display: "contents" } },
          reminderNotice
            ? h(
                "div",
                {
                  role: "status",
                  "data-projects-reminder-toast": String((reminderNotice.ids ?? []).length),
                  onClick: () => props.onOpen?.(),
                  style: {
                    position: "fixed",
                    right: "16px",
                    bottom: notice ? "92px" : "16px",
                    zIndex: Z.noticeRaised,
                    maxWidth: "320px",
                    padding: "10px 12px",
                    borderRadius: "8px",
                    border: `1px solid ${T.border}`,
                    background: T.bg,
                    color: T.text,
                    boxShadow: "0 6px 20px rgba(0,0,0,0.18)",
                    fontSize: "13px",
                    cursor: "pointer",
                  },
                },
                h(
                  "div",
                  { style: { fontWeight: 600, marginBottom: "2px" } },
                  text(t, "notify.reminderTitle"),
                ),
                h(
                  "div",
                  { style: { color: T.dim } },
                  String(reminderNotice.text) || text(t, "notify.reminderFallback"),
                ),
              )
            : null,
          notice
            ? h(
                "div",
                {
                  role: "status",
                  "data-projects-toast": "",
                  style: {
                    position: "fixed",
                    right: "16px",
                    bottom: "16px",
                    zIndex: Z.notice,
                    maxWidth: "320px",
                    padding: "10px 12px",
                    borderRadius: "8px",
                    border: `1px solid ${T.border}`,
                    background: T.bg,
                    color: T.text,
                    boxShadow: "0 6px 20px rgba(0,0,0,0.18)",
                    fontSize: "13px",
                    cursor: "pointer",
                  },
                  onClick: () => {
                    setNotice(null);
                    if (typeof props.onOpen === "function") props.onOpen();
                  },
                },
                notice.text,
              )
            : null,
        );
      }

      /**
       * F23：线程重命名（内联在既有 ⋯ 菜单里：输入 + 保存，走 renameThread RPC）。
       * @param {any} props
       */
      function ThreadRename(props) {
        var api = props.api;
        var t = props.t;
        var row = props.row || {};
        var sessionId = String(row.sessionId || "");
        var st = useState({ renaming: false, title: String(row.title || ""), message: "" });
        var view = st[0];
        var setView = st[1];
        /** @param {any} next */
        var patch = (next) => {
          setView((/** @type {any} */ prev) => ({ ...prev, ...next }));
        };
        var rename = () => {
          call(api.ctx, "renameThread", { sessionId: sessionId, title: view.title }).then(
            () => {
              patch({ renaming: false, message: t("b3.renamed") });
              if (typeof props.onChanged === "function") props.onChanged();
              if (typeof props.onDone === "function") props.onDone();
            },
            (/** @type {any} */ error) => {
              patch({ message: String(error?.message ?? error).slice(0, 120) });
            },
          );
        };
        return h(
          "div",
          {
            style: { display: "flex", flexDirection: "column", gap: "4px" },
            "data-projects-thread-rename-row": sessionId,
          },
          view.renaming
            ? h(
                "div",
                { style: { display: "flex", gap: "6px", alignItems: "center" } },
                h("input", {
                  style: styles.input,
                  value: view.title,
                  placeholder: t("b3.renamePlaceholder"),
                  "data-projects-thread-rename-input": "",
                  onChange: (/** @type {any} */ event) => patch({ title: event.target.value }),
                }),
                h(
                  "button",
                  {
                    type: "button",
                    style: styles.button,
                    "data-projects-thread-rename-save": "",
                    onClick: rename,
                  },
                  t("b3.renameSave"),
                ),
              )
            : h(
                "button",
                {
                  ...menuItemProps,
                  "data-projects-thread-rename": sessionId,
                  onClick: () => patch({ renaming: true }),
                },
                t("b3.actionRename"),
              ),
          view.message !== ""
            ? h(
                "span",
                { style: styles.meta, "data-projects-thread-rename-message": "" },
                view.message,
              )
            : null,
        );
      }

      return { ArtifactViewer, RemindersPanel, PanelTrash, ProjectsNotifier, ThreadRename };
    };
  },
});
