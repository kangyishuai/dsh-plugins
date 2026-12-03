// @ts-check
// client 半的**B3 第二批 UI**（chunk）：会话菜单归属项 / 例程删除确认框 / 权限收窄卡 /
// 危险开关 / 例程草稿与统计。
//
// 为什么独立成文件（ADR 0030 Stage 6c）：这批是从 `client.js` 里最后一块「只在交互期使用」
// 的组件与纯函数（约 500 行）。搬法与其他 chunk 相同：注册 id → factory(deps) 返回函数表 →
// 主文件惰性代理（组件未就绪返回 null，槽位包装用 `useChunkReady()` 触发重渲染）。
//
// `interaction` 在 chunk 创建时可能还没到货，所以通过 `getInteraction` / `isInteractionReady`
// 两个 getter 读取，而不是快照。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.b3-views.js",
  factory() {
    /**
     * @param {Record<string, any>} deps
     * @returns {Record<string, Function>}
     */
    return function createB3Views(deps) {
      var h = deps.h;
      var T = deps.T;
      var styles = deps.styles;
      var text = deps.text;
      var useState = deps.useState;
      var useCallback = deps.useCallback;
      var useEffect = deps.useEffect;
      var call = deps.call;
      var smallButton = deps.smallButton;
      var DANGER_KEYS = deps.DANGER_KEYS;
      var getInteraction = deps.getInteraction;

      /**
       * 把 attachThread 的冲突错误本地化（B2 复审 P2）。
       * @param {any} t @param {any} error
       * @returns {string}
       */
      function threadErrorText(t, error) {
        var raw = String(error?.message || error || "");
        if (/already belongs to project|thread-in-other-project/iu.test(raw)) {
          return text(t, "detail.threadConflict");
        }
        return raw.slice(0, 200);
      }
      var isInteractionReady = deps.isInteractionReady;

      /**
       * 会话行「…」菜单里的一项：把该会话归属到某个项目。
       * slot 契约：renderSlot(slot, target.value, { hookContext })，target.value 里带会话标识。
       * 刻意用内联展开而不是弹窗：菜单里再弹 modal 会叠两层焦点陷阱。
       * @param {any} props
       */
      function AttachToProjectMenu(props) {
        const expanded = useState(false);
        const open = expanded[0];
        const setOpen = expanded[1];
        const state = useState({ loading: false, error: "", projects: [] });
        const view = state[0];
        const setView = state[1];
        const t = props.api.t;
        const api = props.api;

        const sessionId =
          props.sessionId ||
          props.session?.id ||
          props.target?.sessionId ||
          props.value?.sessionId ||
          props.id ||
          "";

        const load = useCallback(() => {
          setView((/** @type {any} */ prev) => ({
            loading: true,
            error: prev.error,
            projects: prev.projects,
          }));
          call(api.ctx, "listProjects").then(
            (/** @type {any} */ projects) => {
              setView({
                loading: false,
                error: "",
                projects: Array.isArray(projects) ? projects : [],
              });
            },
            (/** @type {any} */ error) => {
              setView({ loading: false, error: String(error?.message ?? error), projects: [] });
            },
          );
        }, [api]);

        const attach = useCallback(
          (/** @type {any} */ projectId) => {
            if (String(sessionId) === "") return;
            call(api.ctx, "attachThread", { sessionId: String(sessionId), projectId }).then(
              () => {
                const hook = props.hookContext;
                if (Array.isArray(hook) && typeof hook[1] === "function") hook[1](false);
              },
              (/** @type {any} */ error) => {
                setView((/** @type {any} */ prev) => ({
                  loading: false,
                  error: threadErrorText(t, error),
                  projects: prev.projects,
                }));
              },
            );
          },
          [api, props, sessionId],
        );

        if (String(sessionId) === "") return null;

        return h(
          "div",
          { "data-projects-attach": sessionId },
          h(
            "button",
            {
              type: "button",
              style: { ...styles.button, width: "100%", textAlign: "left", marginTop: "4px" },
              "data-projects-attach-open": "",
              onClick: () => {
                setOpen(!open);
                if (!open) load();
              },
            },
            text(t, "menu.attach"),
          ),
          open
            ? h(
                "div",
                {
                  style: { marginTop: "4px", display: "flex", flexDirection: "column", gap: "2px" },
                  "data-projects-attach-list": "",
                },
                view.loading ? h("span", { style: styles.meta }, text(t, "menu.loading")) : null,
                view.error ? h("span", { style: styles.error }, view.error) : null,
                view.projects.length === 0 && !view.loading
                  ? h(
                      "span",
                      { style: styles.meta, "data-projects-attach-empty": "" },
                      text(t, "menu.empty"),
                    )
                  : view.projects.map((/** @type {any} */ project) =>
                      h(
                        "button",
                        {
                          type: "button",
                          key: project.id,
                          style: { ...styles.button, textAlign: "left" },
                          "data-projects-attach-option": project.id,
                          onClick: () => attach(project.id),
                        },
                        project.threadCount > 0
                          ? `${project.name} · ${text(t, "panel.threads", { count: project.threadCount })}`
                          : project.name,
                      ),
                    ),
              )
            : null,
        );
      }

      // —— B4 · F36 Routines（六档频率 + Run now + History + 成本提示）——
      // 数据全部来自 host `routinesView`（宿主 schedule 的状态 + 本地记录），
      // 面板不自己算 cron、也不自己记「上次跑没跑」。
      /** @param {any} props */
      /**
       * Routine 新建表单的默认值。O4：成功创建后回到这里；失败保持用户输入。
       * @returns {{ name: string, instructions: string, frequency: string, time: string, weekday: number, dayOfMonth: number }}
       */
      function defaultRoutineDraft() {
        return {
          name: "",
          instructions: "",
          frequency: "daily",
          time: "09:00",
          weekday: 1,
          dayOfMonth: 1,
        };
      }

      /**
       * 创建 routine 的结果 → 下一次表单草稿。
       * 只有「确定成功」才清空（O4：成功后表单还留着，用户很容易再点一次建出重复任务）；
       * 失败 / 无结果保留输入，不让人白填一遍。
       * @param {any} draft @param {any} result
       * @returns {any}
       */
      function routineDraftAfterCreate(draft, result) {
        // 失败（宿主明确 {ok:false}）与无结果（null/undefined）都保留输入；只有拿到结果对象
        // 且没有被标失败时才清空。实际 `createRoutine` 永远返回对象、`call()` 又把 ok:false
        // 变抛错，所以「无结果」分支当前不可达——留着是为了让实现与注释一致，不静默清空。
        if (!result || result.ok === false) return draft;
        return defaultRoutineDraft();
      }

      /**
       * O3：确认框能否关闭。
       * busy 时忽略 Esc（取消按钮也已 disabled）：避免「框关了但删除还在跑」的错觉。
       * @param {{ busy?: boolean } | null} target
       * @returns {boolean}
       */
      function routineDeleteCloseAllowed(target) {
        return target === null || target === undefined || target.busy !== true;
      }

      /**
       * O3：Routine 删除确认框（破坏性操作，ADR 0002）。
       * 默认聚焦、Esc、Tab 环、焦点归还由调用方的 `useModalLayer` 统一接管；
       * 这里只负责一行影响面 + 两个按钮。无 hooks，方便单测直接调用渲染。
       * @param {{ t: any, routine: any, busy?: boolean, error?: string,
       *   onCancel: () => void, onConfirm: () => void }} props
       * @returns {any}
       */
      function RoutineDeleteDialog(props) {
        const t = props.t;
        const routine = props.routine || {};
        return h(
          "div",
          {
            style: styles.backdrop,
            "data-projects-routine-delete-panel": String(routine.id ?? ""),
          },
          h(
            "div",
            {
              role: "alertdialog",
              "aria-modal": "true",
              "aria-labelledby": "projects-routine-delete-title",
              "aria-describedby": "projects-routine-delete-impact",
              "data-projects-routine-delete-dialog": "",
              style: { ...styles.dialog, maxWidth: "460px" },
            },
            h(
              "div",
              { style: styles.dialogHead },
              h(
                "span",
                { id: "projects-routine-delete-title", style: styles.dialogTitle },
                text(t, "routines.deleteConfirmTitle"),
              ),
            ),
            h(
              "span",
              {
                id: "projects-routine-delete-impact",
                style: { fontSize: "13px", color: T.text, wordBreak: "break-word" },
                "data-projects-routine-delete-impact": "",
              },
              isInteractionReady() ? getInteraction().routineDeleteImpact(routine, t) : "",
            ),
            props.error
              ? h(
                  "span",
                  {
                    style: { ...styles.meta, color: T.danger, wordBreak: "break-word" },
                    "data-projects-routine-delete-error": "",
                  },
                  String(props.error),
                )
              : null,
            h(
              "div",
              {
                style: {
                  display: "flex",
                  gap: "8px",
                  justifyContent: "flex-end",
                  marginTop: "10px",
                },
              },
              h(
                "button",
                {
                  type: "button",
                  style: styles.secondaryButton,
                  "data-projects-routine-delete-cancel": "",
                  disabled: props.busy === true,
                  onClick: () => props.onCancel(),
                },
                text(t, "detail.deleteCancel"),
              ),
              h(
                "button",
                {
                  type: "button",
                  style: { ...styles.secondaryButton, borderColor: T.danger, color: T.danger },
                  // 约定 §7.4.2：破坏性主按钮默认聚焦，回车即执行
                  "data-modal-autofocus": "",
                  "data-projects-danger": "",
                  "data-projects-routine-delete-confirm": "",
                  disabled: props.busy === true,
                  onClick: () => props.onConfirm(),
                },
                props.busy === true ? text(t, "detail.deleting") : text(t, "routines.delete"),
              ),
            ),
          ),
        );
      }

      /** @param {any} props */
      /** @param {any} props */
      /** @param {any} props */
      function PermissionNarrowCard(props) {
        const api = props.api;
        const t = props.t;
        const project = props.project;
        const [view, setView] = useState(null);
        const [busy, setBusy] = useState(false);
        const [message, setMessage] = useState({ text: "", ok: null });
        const load = useCallback(() => {
          call(api.ctx, "permissionState", { projectId: project.id }).then(
            (/** @type {any} */ result) => setView(result),
            (/** @type {any} */ error) =>
              setView({
                catalog: { available: false, options: [], notes: [] },
                sessions: [],
                reason: String(error?.message ?? error),
              }),
          );
        }, [api, project.id]);
        useEffect(() => {
          load();
        }, [load]);
        const catalog = view?.catalog ?? { available: false, options: [], notes: [] };
        const current = view ? String(view.preset ?? "") : "";
        const choose = (/** @type {any} */ next) => {
          setBusy(true);
          setMessage({ text: "", ok: null });
          call(api.ctx, "setProjectPreset", { projectId: project.id, preset: next }).then(
            (/** @type {any} */ result) => {
              setBusy(false);
              if (result && result.ok === false) {
                setMessage({
                  text: String(result.reason) || text(t, "permission.setFailed"),
                  ok: false,
                });
                return;
              }
              const applied = Array.isArray(result?.applied?.applied) ? result.applied.applied : [];
              const okCount = applied.filter((/** @type {any} */ item) => item.ok === true).length;
              const pending = applied.length - okCount;
              setMessage({
                text:
                  text(t, "permission.saved") +
                  (applied.length === 0
                    ? text(t, "permission.savedNewSession")
                    : text(t, "permission.readback", { ok: okCount, total: applied.length }) +
                      (pending > 0 ? text(t, "permission.pending", { count: pending }) : "")),
                ok: pending === 0,
              });
              load();
            },
            (/** @type {any} */ error) => {
              setBusy(false);
              setMessage({ text: String(error?.message ?? error).slice(0, 200), ok: false });
            },
          );
        };
        /** @type {any[]} */
        const sessions = Array.isArray(view?.sessions) ? view.sessions : [];
        const lastApplied = sessions.find((/** @type {any} */ item) => item?.at) ?? null;
        return h(
          "div",
          {
            style: { display: "flex", flexDirection: "column", gap: "6px" },
            "data-projects-preset": "",
            "data-projects-preset-available": catalog.available ? "yes" : "no",
            "data-projects-preset-current": current,
            // 回读证据：每个会话的 {sessionId, kind, targetPreset, currentPreset, ok, mode}（原样给冒烟/排查用）
            "data-projects-preset-readback": JSON.stringify(sessions),
          },
          h(
            "div",
            { style: { display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" } },
            h("span", { style: styles.meta }, text(t, "permission.label")),
            h(
              "select",
              {
                style: { ...styles.input, flex: "1 1 200px" },
                value: current,
                disabled: busy || catalog.available !== true,
                "data-projects-preset-select": "",
                onChange: (/** @type {any} */ event) => {
                  const next = String(event.target.value);
                  if (next === current) return;
                  choose(next);
                },
              },
              catalog.available
                ? [catalog.inherit, ...(catalog.options ?? [])].map((/** @type {any} */ option) =>
                    h(
                      "option",
                      {
                        key: option.name,
                        value: option.name,
                        "data-projects-preset-option": option.name,
                      },
                      String(option.label) +
                        (option.relation === "narrower" ? text(t, "permission.narrower") : "") +
                        (option.isDefault ? text(t, "permission.hostDefault") : ""),
                    ),
                  )
                : h("option", { value: "" }, text(t, "permission.unavailable")),
            ),
            h(
              "button",
              {
                type: "button",
                style: smallButton,
                disabled: busy || catalog.available !== true,
                "data-projects-preset-apply": "",
                onClick: () => {
                  setBusy(true);
                  call(api.ctx, "applyProjectPreset", { projectId: project.id }).then(
                    (/** @type {any} */ result) => {
                      setBusy(false);
                      const applied = Array.isArray(result?.applied) ? result.applied : [];
                      setMessage({
                        text: text(t, "permission.applied", {
                          ok: applied.filter((/** @type {any} */ item) => item.ok === true).length,
                          total: applied.length,
                        }),
                        ok: applied.every((/** @type {any} */ item) => item.ok === true),
                      });
                      load();
                    },
                    (/** @type {any} */ error) => {
                      setBusy(false);
                      setMessage({
                        text: String(error?.message ?? error).slice(0, 200),
                        ok: false,
                      });
                    },
                  );
                },
              },
              text(t, "permission.applyToSessions"),
            ),
          ),
          h(
            "div",
            { style: styles.meta, "data-projects-preset-note": "" },
            text(t, "permission.gateNote"),
          ),
          sessions.length > 0
            ? h(
                "div",
                { style: styles.meta, "data-projects-preset-sessions": String(sessions.length) },
                text(t, "permission.sessionsReadback", {
                  ok: sessions.filter((/** @type {any} */ item) => item.ok === true).length,
                  total: sessions.length,
                  extra: lastApplied?.currentPreset
                    ? text(t, "permission.sessionsCurrent", {
                        preset: String(lastApplied.currentPreset),
                      })
                    : text(t, "permission.sessionsHandles"),
                }),
              )
            : null,
          message.text !== ""
            ? h(
                "span",
                {
                  style: { ...styles.meta, color: message.ok === false ? T.danger : T.text },
                  "data-projects-preset-message": "",
                },
                String(message.text),
              )
            : null,
          (catalog.notes ?? []).length > 0
            ? h(
                "details",
                { style: styles.meta },
                h(
                  "summary",
                  { style: { cursor: "pointer" }, "data-projects-disclosure": "" },
                  text(t, "permission.notesTitle"),
                ),
                (catalog.notes ?? []).map((/** @type {any} */ note, /** @type {any} */ index) =>
                  h("div", { key: index, style: styles.meta }, `· ${String(note)}`),
                ),
              )
            : null,
        );
      }

      /**
       * 只统计条数；文案由调用方用 locale 拼（client 半不应出现硬编码语言文案）。
       * @param {any[]} items
       */
      function summarize(items) {
        const list = Array.isArray(items) ? items : [];
        return {
          failed: list.filter((item) => item.kind === "failed").length,
          waiting: list.filter((item) => item.kind === "waiting-user").length,
          completed: list.filter((item) => item.kind === "completed").length,
        };
      }

      /**
       * 危险开关：默认全关，每项带一句风险说明。打开需要用户明确勾选。
       * @param {{t: any, policy: any, onChange: (patch: any) => void}} props
       */
      function DangerSwitches(/** @type {any} */ props) {
        const t = props.t;
        const danger = props.policy?.danger ?? {};
        const dangerPanes = /** @type {any} */ (props);
        const dangerHidden = Boolean(
          dangerPanes.pane && dangerPanes.activePane && dangerPanes.pane !== dangerPanes.activePane,
        );
        return h(
          "details",
          {
            "data-projects-policy-danger": "",
            style: dangerHidden ? { display: "none" } : undefined,
          },
          h(
            "summary",
            { style: { cursor: "pointer", color: T.dim }, "data-projects-disclosure": "" },
            text(t, "settings.dangerTitle"),
          ),
          h(
            "div",
            { style: { display: "flex", flexDirection: "column", gap: "4px", marginTop: "4px" } },
            h(
              "div",
              { style: { color: T.faint, fontSize: "12px" } },
              text(t, "settings.dangerHint"),
            ),
            DANGER_KEYS.map((/** @type {any} */ key) =>
              h(
                "label",
                {
                  key: key,
                  style: { display: "flex", gap: "6px", alignItems: "flex-start", color: T.dim },
                },
                h("input", {
                  type: "checkbox",
                  checked: danger[key] === true,
                  "data-projects-danger-switch": key,
                  onChange: (/** @type {any} */ event) =>
                    props.onChange({ danger: { ...danger, [key]: event.target.checked } }),
                }),
                h(
                  "span",
                  null,
                  text(t, `settings.danger.${key}.label`) +
                    " — " +
                    text(t, `settings.danger.${key}.risk`),
                ),
              ),
            ),
          ),
        );
      }

      return {
        AttachToProjectMenu: AttachToProjectMenu,
        RoutineDeleteDialog: RoutineDeleteDialog,
        PermissionNarrowCard: PermissionNarrowCard,
        DangerSwitches: DangerSwitches,
        defaultRoutineDraft: defaultRoutineDraft,
        routineDraftAfterCreate: routineDraftAfterCreate,
        routineDeleteCloseAllowed: routineDeleteCloseAllowed,
        summarize: summarize,
      };
    };
  },
});
