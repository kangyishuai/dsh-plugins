// @ts-check
// client 半的**项目设置分节**（chunk）：`ProjectsSettings` —— 设置页「项目」分节的全部字段与
// 危险操作开关（约 2,000 行，占 client.js 约 25%）。
//
// 为什么独立成文件（ADR 0030 Stage 6b，projects 第二轮）：它是 client.js 里最大的一块组件。
// 依赖只有 props 与模块级纯工具（文案 / 样式 / 小组件），方法沿用 Stage 5a：工厂 + 依赖注入。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.projects-settings.js",
  factory() {
    /**
     * @param {Record<string, any>} deps
     * @returns {Function}
     */
    return function createProjectsSettings(deps) {
      var h = deps.h;
      var budgetSummaryLine = deps.budgetSummaryLine;
      var budgetSummaryParts = deps.budgetSummaryParts;
      var call = deps.call;
      var DangerSwitches = deps.DangerSwitches;
      var formatWhen = deps.formatWhen;
      var oneLineEllipsis = deps.oneLineEllipsis;
      var PermissionNarrowCard = deps.PermissionNarrowCard;
      var PR_TIERS = deps.PR_TIERS;
      var PREAPPROVE_ACTIONS = deps.PREAPPROVE_ACTIONS;
      var rowGap6 = deps.rowGap6;
      var SETTINGS_SAVE_TIMING = deps.SETTINGS_SAVE_TIMING;
      var stackColumn6 = deps.stackColumn6;
      var styles = deps.styles;
      var T = deps.T;
      var text = deps.text;
      var useCallback = deps.useCallback;
      var useEffect = deps.useEffect;
      var useModalLayer = deps.useModalLayer;
      var useRef = deps.useRef;
      var useState = deps.useState;
      function ProjectsSettings(/** @type {any} */ props) {
        var api = props.api;
        var t = props.t;
        var state = useState({
          loading: true,
          describe: null,
          error: null,
          projects: [],
          selectedId: "",
        });
        var view = state[0];
        var setView = state[1];

        // B2：重启协调器（F45）+ 实验性实时监听（F21）+ 轮询状态回读
        var ciView = useState({ ui: null, poll: null, spec: null, busy: "", message: "" });
        var ci = ciView[0];
        var setCi = ciView[1];

        var reload = useCallback(() => {
          Promise.all([
            call(api.ctx, "describe"),
            call(api.ctx, "listProjects"),
            call(api.ctx, "uiState"),
            call(api.ctx, "prPollState"),
            call(api.ctx, "realtimeCiSpec"),
          ]).then(
            (values) => {
              var projects = Array.isArray(values[1]) ? values[1] : [];
              setView((/** @type {any} */ prev) => ({
                loading: false,
                describe: values[0] || null,
                error: null,
                projects: projects,
                selectedId: prev.selectedId || (projects[0] ? projects[0].id : ""),
              }));
              setCi((/** @type {any} */ prev) => ({
                ...prev,
                ui: values[2] || null,
                poll: values[3] || null,
                spec: values[4] || prev.spec,
              }));
            },
            (/** @type {any} */ error) => {
              setView((/** @type {any} */ prev) => ({
                ...prev,
                loading: false,
                describe: null,
                error: String(error?.message ?? error),
              }));
            },
          );
        }, [api, setView]);

        useEffect(() => {
          reload();
        }, [reload]);

        /**
         * 统一保存状态（[plugin-conventions §7.2.6]）：预算（显式保存）、策略开关与通知开关
         * （自动保存）共用同一行状态；error 保留最后一次动作（kind = budget | policy | notify）
         * 以便重试。重试严格绑定**保存时的 projectId**：切项目后旧 pending 一律作废并提示。
         */
        var saveViewHook = useState({
          state: "clean",
          errorText: "",
          retryable: false,
          kind: "",
          /** 切项目后作废旧 pending 的一次性提示（clean 态显示）。 */
          hintText: "",
        });
        var saveView = saveViewHook[0];
        var setSaveView = saveViewHook[1];
        var saveTimerRef = useRef(/** @type {any} */ (null));
        /** 最后一次失败的「策略」patch：{ projectId, patch }。 */
        var lastPolicyPatchRef = useRef(/** @type {any} */ (null));
        /** 最后一次失败的「预算」patch：{ projectId, patch }（整份 patch，不含表单可达值）。 */
        var lastBudgetPatchRef = useRef(/** @type {any} */ (null));
        /** 最后一次失败的「通知开关」：{ projectId, prefs }。 */
        var lastNotifyPrefsRef = useRef(/** @type {any} */ (null));
        /** 有未完成的失败保存（用于切项目时提示，而不是静默清掉）。 */
        var savePendingRef = useRef(false);
        /** 当前选中项目 id 的最新值（异步回调里判断「响应是否已过期」）。 */
        var selectedIdRef = useRef("");
        /** 保存序号：只让最后一次保存的结果更新状态行（防并发/过期响应覆盖）。 */
        var saveSeqRef = useRef(0);

        /** 保存成功：短暂显示「已保存」，之后回落「· 已保存」。 */
        var markSettingsSaved = useCallback(() => {
          if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
          savePendingRef.current = false;
          setSaveView({ state: "saved", errorText: "", retryable: false, kind: "", hintText: "" });
          saveTimerRef.current = setTimeout(() => {
            saveTimerRef.current = null;
            setSaveView({
              state: "clean",
              errorText: "",
              retryable: false,
              kind: "",
              hintText: "",
            });
          }, SETTINGS_SAVE_TIMING.resetMs);
        }, [setSaveView]);

        /**
         * 保存某项目的策略 patch。projectId 显式传入（不读「当前选中」），
         * 保证重试/迟到响应都不会写到别的项目上。
         * @param {string} projectId
         * @param {any} patch
         */
        var savePolicyPatch = useCallback(
          (/** @type {string} */ projectId, /** @type {any} */ patch) => {
            var selected = view.projects.find(
              (/** @type {any} */ project) => project.id === projectId,
            );
            if (!selected) {
              savePendingRef.current = false;
              setSaveView({
                state: "clean",
                errorText: "",
                retryable: false,
                kind: "",
                hintText: text(t, "settings.saveProjectChanged"),
              });
              return;
            }
            var nextPolicy = { ...selected.policy, ...patch };
            lastPolicyPatchRef.current = { projectId: projectId, patch: patch };
            savePendingRef.current = true;
            saveSeqRef.current += 1;
            var seq = saveSeqRef.current;
            setSaveView({ state: "saving", errorText: "", retryable: false, kind: "policy" });
            call(api.ctx, "updateProject", { id: projectId, patch: { policy: nextPolicy } }).then(
              () => {
                // 过期响应（期间又保存过 / 已切项目）：不覆盖当前状态。
                if (seq !== saveSeqRef.current || selectedIdRef.current !== projectId) return;
                markSettingsSaved();
                reload();
              },
              (/** @type {any} */ error) => {
                if (seq !== saveSeqRef.current || selectedIdRef.current !== projectId) return;
                setSaveView({
                  state: "error",
                  errorText: text(t, "settings.saveFailedDetail", {
                    reason: String(error?.message ?? error).slice(0, 160),
                  }),
                  retryable: true,
                  kind: "policy",
                });
              },
            );
          },
          [api, markSettingsSaved, reload, setSaveView, t, view.projects],
        );

        var applyPolicy = useCallback(
          (/** @type {any} */ patch) => {
            var selected = view.projects.find(
              (/** @type {any} */ project) => project.id === view.selectedId,
            );
            if (!selected) return;
            savePolicyPatch(String(selected.id), patch);
          },
          [savePolicyPatch, view.projects, view.selectedId],
        );

        var describe = view.describe;
        // —— B3：设置四分区（F41/U19）+ 预算（F22）+ Usage（F49）+ Debug access（F50）+ 通知（F58）——
        var sectionState = useState("general");
        var section = sectionState[0];
        var setSection = sectionState[1];
        var b3State = useState({
          usage: null,
          content: null,
          gh: null,
          // 审计从项目页签外迁到这里（§7.3：审计/诊断进设置页）
          audit: [],
          message: "",
          busy: "",
          draft: null,
        });
        var b3 = /** @type {any} */ (b3State[0]);
        var setB3 = /** @type {any} */ (b3State[1]);
        var selectedForB3 =
          view.projects.find((/** @type {any} */ project) => project.id === view.selectedId) ||
          view.projects[0] ||
          null;
        var selectedForB3Id = selectedForB3 ? String(selectedForB3.id) : "";
        selectedIdRef.current = selectedForB3Id;
        /**
         * 切项目：旧项目的失败 pending（重试载荷）、预算草稿与 error 态全部作废。
         * 有 pending 时在状态行留一句「项目已切换，请重新保存」，不静默清掉。
         */
        useEffect(() => {
          lastPolicyPatchRef.current = null;
          lastBudgetPatchRef.current = null;
          lastNotifyPrefsRef.current = null;
          if (savePendingRef.current) {
            savePendingRef.current = false;
            setSaveView({
              state: "clean",
              errorText: "",
              retryable: false,
              kind: "",
              hintText: text(t, "settings.saveProjectChanged"),
            });
          }
          setB3((/** @type {any} */ prev) =>
            prev.draft === null && prev.busy === "" ? prev : { ...prev, draft: null, busy: "" },
          );
        }, [selectedForB3Id]);
        var loadB3 = useCallback(() => {
          if (selectedForB3Id === "") return;
          Promise.all([
            call(api.ctx, "usageView", { projectId: selectedForB3Id }).catch(() => null),
            call(api.ctx, "getProjectContent", { projectId: selectedForB3Id }).catch(() => null),
            call(api.ctx, "listAudit", { projectId: selectedForB3Id }).catch(() => null),
          ]).then((/** @type {any} */ values) => {
            setB3((/** @type {any} */ prev) => ({
              ...prev,
              usage: values[0],
              content: values[1],
              audit: Array.isArray(values[2]) ? values[2] : [],
            }));
          });
        }, [api, selectedForB3Id]);
        useEffect(() => {
          loadB3();
        }, [loadB3]);
        // 复审 F5：`weeklyTokens` 早就是真预算字段（写入口/归一化/两道闸都有），
        // 但设置页这里硬编码 4 个 key，用户根本改不到周预算。
        var budgetKeys = [
          "maxThreadsPerDay",
          "maxConcurrent",
          "maxStepsPerThread",
          "dailyTokens",
          "weeklyTokens",
        ];
        var budgetValues = /** @type {Record<string, any>} */ ({});
        budgetKeys.forEach((/** @type {any} */ key) => {
          var stored = selectedForB3?.budget ? selectedForB3.budget[key] : null;
          budgetValues[key] = Object.hasOwn(b3.draft || {}, key)
            ? b3.draft[key]
            : stored === null || stored === undefined
              ? ""
              : String(stored);
        });
        /** 预算表单是否有未保存改动（与已存值比较；空 = 不限）。 */
        var budgetDirty = /** @type {boolean} */ (false);
        if (b3.draft) {
          budgetKeys.forEach((/** @type {any} */ key) => {
            if (!Object.hasOwn(b3.draft, key)) return;
            var storedBudget = selectedForB3?.budget ? selectedForB3.budget[key] : null;
            var storedText =
              storedBudget === null || storedBudget === undefined ? "" : String(storedBudget);
            if (String(b3.draft[key] === "" ? "" : b3.draft[key]).trim() !== storedText.trim()) {
              budgetDirty = true;
            }
          });
        }
        var setDraft = (/** @type {any} */ key, /** @type {any} */ value) => {
          setB3((/** @type {any} */ prev) => ({
            ...prev,
            draft: { ...(prev.draft || {}), [key]: value },
          }));
        };
        /**
         * 保存某项目的预算 patch。projectId 显式传入；成功时恢复既有「预算已保存：{summary}」
         * 回执（`data-projects-settings-b3-result`，smoke-projects 有断言），同时更新统一状态行。
         * @param {string} projectId
         * @param {Record<string, any>} patch
         */
        var saveBudgetPatch = (projectId, patch) => {
          savePendingRef.current = true;
          lastBudgetPatchRef.current = { projectId: projectId, patch: patch };
          saveSeqRef.current += 1;
          var seq = saveSeqRef.current;
          setB3((/** @type {any} */ prev) => ({ ...prev, busy: "budget" }));
          setSaveView({ state: "saving", errorText: "", retryable: false, kind: "budget" });
          call(api.ctx, "setBudget", { projectId: projectId, budget: patch }).then(
            (/** @type {any} */ result) => {
              if (seq !== saveSeqRef.current || selectedIdRef.current !== projectId) return;
              setB3((/** @type {any} */ prev) => ({
                ...prev,
                busy: "",
                draft: null,
                // AUD-projects-ui-08：保存提示回显人话摘要（smoke 断言读这个节点）。
                message: text(t, "settings.budgetSavedSummary", {
                  summary: budgetSummaryParts(t, result?.budget || patch, budgetKeys).join(" · "),
                }),
              }));
              markSettingsSaved();
              reload();
            },
            (/** @type {any} */ error) => {
              if (seq !== saveSeqRef.current || selectedIdRef.current !== projectId) return;
              setB3((/** @type {any} */ prev) => ({ ...prev, busy: "" }));
              setSaveView({
                state: "error",
                errorText: text(t, "settings.saveFailedDetail", {
                  reason: String(error?.message ? error.message : error).slice(0, 160),
                }),
                retryable: true,
                kind: "budget",
              });
            },
          );
        };

        var saveBudget = () => {
          if (!selectedForB3 || budgetDirty !== true) return;
          var patch = /** @type {Record<string, any>} */ ({});
          budgetKeys.forEach((/** @type {any} */ key) => {
            var raw = String(budgetValues[key] === "" ? "" : budgetValues[key]).trim();
            patch[key] = raw === "" ? null : Number(raw);
          });
          saveBudgetPatch(String(selectedForB3.id), patch);
        };

        /**
         * 重试最后一次保存失败的预算 / 策略 / 通知开关改动。
         * 严格校验「当前选中项目 === 失败时的项目」：切项目后旧 pending 已作废，
         * 这里再兜一道，绝不把上一次的 patch 写到另一个项目上。
         */
        var retrySettingsSave = () => {
          var pending =
            saveView.kind === "budget"
              ? lastBudgetPatchRef.current
              : saveView.kind === "notify"
                ? lastNotifyPrefsRef.current
                : lastPolicyPatchRef.current;
          if (pending === null || pending === undefined) {
            setSaveView({
              state: "clean",
              errorText: "",
              retryable: false,
              kind: "",
              hintText: text(t, "settings.saveProjectChanged"),
            });
            return;
          }
          if (pending.projectId !== selectedIdRef.current) {
            lastPolicyPatchRef.current = null;
            lastBudgetPatchRef.current = null;
            lastNotifyPrefsRef.current = null;
            savePendingRef.current = false;
            setSaveView({
              state: "clean",
              errorText: "",
              retryable: false,
              kind: "",
              hintText: text(t, "settings.saveProjectChanged"),
            });
            return;
          }
          if (saveView.kind === "budget") saveBudgetPatch(pending.projectId, pending.patch);
          else if (saveView.kind === "notify") saveNotifyPrefs(pending.projectId, pending.prefs);
          else savePolicyPatch(pending.projectId, pending.patch);
        };
        var b3Message =
          b3.message === ""
            ? null
            : h(
                "div",
                {
                  style: { color: T.dim, marginTop: "6px" },
                  "data-projects-settings-b3-result": "",
                },
                b3.message,
              );
        var budgetPanel = h(
          "div",
          {
            style: { display: "flex", flexDirection: "column", gap: "6px" },
            "data-projects-settings-budget": "",
          },
          h("div", { style: { color: T.dim, fontSize: "12px" } }, text(t, "settings.budget")),
          h(
            "span",
            { style: { color: T.faint, fontSize: "11.5px" } },
            text(t, "settings.moreHint"),
          ),
          h(
            "div",
            { style: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "flex-end" } },
            budgetKeys.map((/** @type {any} */ key) =>
              h(
                "label",
                {
                  key: key,
                  style: {
                    display: "flex",
                    flexDirection: "column",
                    gap: "2px",
                    fontSize: "11.5px",
                    color: T.faint,
                  },
                },
                h("span", null, text(t, `settings.budgetLabel.${key}`)),
                h("input", {
                  type: "text",
                  inputMode: "numeric",
                  value: budgetValues[key],
                  placeholder: text(t, "settings.budgetUnlimited"),
                  "data-projects-budget-input": key,
                  style: { ...styles.input, width: "84px" },
                  onChange: (/** @type {any} */ event) => {
                    setDraft(key, event.target.value);
                  },
                }),
              ),
            ),
            h(
              "button",
              {
                type: "button",
                style: {
                  ...styles.button,
                  opacity: budgetDirty === true && b3.busy !== "budget" ? 1 : 0.5,
                  cursor: budgetDirty === true && b3.busy !== "budget" ? "pointer" : "not-allowed",
                },
                "data-projects-budget-save": "",
                "data-projects-settings-save": "",
                disabled: budgetDirty !== true || b3.busy === "budget",
                onClick: saveBudget,
              },
              text(t, "settings.budgetSave"),
            ),
          ),
          // M6：失败自动重试（诚实语义：失败结束后自动再发「继续」，最多 2 次）
          h(
            "label",
            {
              style: { display: "flex", gap: "6px", alignItems: "center", fontSize: "12px" },
              "data-projects-auto-retry-row": "",
            },
            h("input", {
              type: "checkbox",
              checked: selectedForB3?.policy?.autoRetry === true,
              "data-projects-auto-retry": "",
              onChange: (/** @type {any} */ event) =>
                applyPolicy({ autoRetry: event.target.checked === true }),
            }),
            text(t, "settings.autoRetry"),
          ),
          h(
            "span",
            { style: { color: T.faint, fontSize: "11.5px" } },
            text(t, "settings.autoRetryHint"),
          ),
          b3Message,
        );
        var memoryPanel = h(
          "div",
          {
            "data-projects-settings-memory": "",
            style: { display: "flex", flexDirection: "column", gap: "6px" },
          },
          h("div", { style: { color: T.dim, fontSize: "12px" } }, text(t, "settings.memoryTitle")),
          h(
            "div",
            {
              style: { color: T.dim, fontSize: "12px" },
              "data-projects-settings-memory-counts": "",
            },
            text(t, "settings.memoryCounts", {
              instructions: b3.content ? b3.content.instructionsChars : 0,
              memory: b3.content ? b3.content.memoryChars : 0,
              fragments:
                b3.content && Array.isArray(b3.content.fragments) ? b3.content.fragments.length : 0,
            }),
          ),
          // AUD-projects-ui-03：首屏第 3 行是「最常确认」的规则计数；明细收进折叠。
          h(
            "span",
            { style: { color: T.dim, fontSize: "12px" }, "data-projects-memory-instructions": "" },
            text(t, "settings.memoryInstructions", {
              used: Number(b3.content?.instructionsChars ?? 0),
              limit: Number(b3.content?.instructionsLimit ?? 16_000),
              updated: b3.content?.instructionsUpdatedAt
                ? formatWhen(t, b3.content.instructionsUpdatedAt)
                : text(t, "settings.memoryNever"),
            }),
          ),
          h(
            "details",
            { style: { marginTop: "6px" }, "data-projects-settings-more": "memory" },
            h(
              "summary",
              { style: { cursor: "pointer", color: T.dim }, "data-projects-disclosure": "" },
              text(t, "settings.more"),
            ),
            h(
              "div",
              {
                style: { display: "flex", flexDirection: "column", gap: "6px", marginTop: "6px" },
              },
              h(
                "div",
                {
                  style: { display: "flex", flexDirection: "column", gap: "3px" },
                  "data-projects-memory-layers": "",
                },
                h(
                  "span",
                  {
                    style: { color: T.dim, fontSize: "12px" },
                    "data-projects-memory-index-updated": "",
                  },
                  text(t, "settings.memoryIndexUpdated", {
                    updated: b3.content?.memoryUpdatedAt
                      ? formatWhen(t, b3.content.memoryUpdatedAt)
                      : text(t, "settings.memoryNever"),
                  }),
                ),
                Array.isArray(b3.content?.memoryFiles) && b3.content.memoryFiles.length > 0
                  ? h(
                      "div",
                      {
                        style: { display: "flex", flexDirection: "column", gap: "1px" },
                        "data-projects-memory-files": "",
                      },
                      b3.content.memoryFiles.slice(0, 8).map((/** @type {any} */ file) =>
                        h(
                          "span",
                          {
                            key: String(file.name),
                            style: {
                              display: "flex",
                              gap: "8px",
                              fontSize: "11.5px",
                              color: T.faint,
                            },
                            "data-projects-memory-file": String(file.name),
                          },
                          h(
                            "span",
                            {
                              style: {
                                fontFamily: "ui-monospace, monospace",
                                minWidth: 0,
                                flex: "1 1 auto",
                              },
                            },
                            String(file.name),
                          ),
                          h("span", {}, formatWhen(t, file.updatedAt)),
                        ),
                      ),
                    )
                  : h(
                      "span",
                      {
                        style: { color: T.faint, fontSize: "11.5px" },
                        "data-projects-memory-files-empty": "",
                      },
                      text(t, "settings.memoryFilesEmpty"),
                    ),
              ),
              h(
                "button",
                {
                  type: "button",
                  style: styles.button,
                  "data-projects-template-apply": "",
                  onClick: () => {
                    if (!selectedForB3) return;
                    call(api.ctx, "applyProjectTemplate", { projectId: selectedForB3.id }).then(
                      (/** @type {any} */ result) => {
                        setB3((/** @type {any} */ prev) => ({
                          ...prev,
                          message: text(t, "settings.memoryTemplateDone", {
                            path: String(result?.agentsPath || ""),
                          }),
                        }));
                        loadB3();
                      },
                      (/** @type {any} */ error) => {
                        setB3((/** @type {any} */ prev) => ({
                          ...prev,
                          message: String(error?.message ? error.message : error).slice(0, 160),
                        }));
                      },
                    );
                  },
                },
                text(t, "settings.memoryTemplate"),
              ),
              b3Message,
            ),
          ),
        );
        var usage = b3.usage;
        var usagePanel = h(
          "div",
          {
            "data-projects-settings-usage": "",
            style: { display: "flex", flexDirection: "column", gap: "4px" },
          },
          h("div", { style: { color: T.dim, fontSize: "12px" } }, text(t, "settings.usageTitle")),
          usage
            ? h(
                "div",
                { style: { color: T.text, fontSize: "12px" } },
                h(
                  "div",
                  { "data-projects-usage-tokens": "" },
                  text(t, "settings.usageTokens", {
                    today: usage.todayTokens,
                    total: usage.totalTokens,
                  }),
                ),
                h(
                  "div",
                  { "data-projects-usage-context": "" },
                  text(t, "settings.usageContext", {
                    instructions: usage.context ? usage.context.instructionsChars : 0,
                    memory: usage.context ? usage.context.memoryChars : 0,
                    fragments: usage.context ? usage.context.fragments : 0,
                  }),
                ),
              )
            : h(
                "div",
                { style: { color: T.faint, fontSize: "12px" }, "data-projects-usage-empty": "" },
                text(t, "settings.usageEmpty"),
              ),
          h(
            "details",
            { style: { marginTop: "4px" }, "data-projects-settings-more": "usage" },
            h(
              "summary",
              { style: { cursor: "pointer", color: T.dim }, "data-projects-disclosure": "" },
              text(t, "settings.more"),
            ),
            h(
              "div",
              {
                style: { display: "flex", flexDirection: "column", gap: "4px", marginTop: "6px" },
              },
              usage
                ? h(
                    "div",
                    {
                      style: { color: T.text, fontSize: "12px" },
                      "data-projects-usage-threads": "",
                    },
                    text(t, "settings.usageThreads", {
                      total: usage.threads ? usage.threads.total : 0,
                      today: usage.threads ? usage.threads.today : 0,
                      working: usage.threads ? usage.threads.working : 0,
                      waiting: usage.threads ? usage.threads.waiting : 0,
                    }),
                  )
                : null,
              h(
                "div",
                {
                  style: { color: T.faint, fontSize: "11.5px" },
                  "data-projects-usage-money": "none",
                },
                text(t, "settings.usageNote"),
              ),
            ),
          ),
        );
        var notifyPrefs = selectedForB3?.notifyPrefs || {
          failed: true,
          "waiting-user": true,
          completed: false,
        };
        // Claude 的通知是「四档」；我们底层是三个布尔，这里用**档位预设**表达真实行为
        var notifyTier = (() => {
          var failed = notifyPrefs.failed === true;
          var waiting = notifyPrefs["waiting-user"] === true;
          var completed = notifyPrefs.completed === true;
          if (failed && waiting && completed) return "all";
          if (failed && waiting) return "coordinator";
          if (!failed && waiting) return "waiting";
          if (!failed && !waiting && !completed) return "none";
          return "custom";
        })();
        /**
         * 保存某项目的通知开关。走统一状态行（§7.2.6），失败保留 pending 可重试；
         * 不再只往 b3.message 写一句（那会和状态行形成两套反馈）。
         * @param {string} projectId
         * @param {Record<string, any>} prefs
         */
        var saveNotifyPrefs = (projectId, prefs) => {
          savePendingRef.current = true;
          lastNotifyPrefsRef.current = { projectId: projectId, prefs: prefs };
          saveSeqRef.current += 1;
          var seq = saveSeqRef.current;
          setSaveView({ state: "saving", errorText: "", retryable: false, kind: "notify" });
          call(api.ctx, "setNotifyPrefs", { projectId: projectId, prefs: prefs }).then(
            () => {
              if (seq !== saveSeqRef.current || selectedIdRef.current !== projectId) return;
              markSettingsSaved();
              reload();
            },
            (/** @type {any} */ error) => {
              if (seq !== saveSeqRef.current || selectedIdRef.current !== projectId) return;
              setSaveView({
                state: "error",
                errorText: text(t, "settings.saveFailedDetail", {
                  reason: String(error?.message ? error.message : error).slice(0, 160),
                }),
                retryable: true,
                kind: "notify",
              });
            },
          );
        };
        var setNotifyTier = (/** @type {any} */ tier) => {
          if (!selectedForB3) return;
          var prefs =
            tier === "all"
              ? { failed: true, "waiting-user": true, completed: true }
              : tier === "coordinator"
                ? { failed: true, "waiting-user": true, completed: false }
                : tier === "waiting"
                  ? { failed: false, "waiting-user": true, completed: false }
                  : { failed: false, "waiting-user": false, completed: false };
          saveNotifyPrefs(String(selectedForB3.id), prefs);
        };
        var setNotifyPref = (/** @type {any} */ key, /** @type {any} */ value) => {
          if (!selectedForB3) return;
          var prefs = /** @type {Record<string, any>} */ ({});
          prefs[key] = value;
          saveNotifyPrefs(String(selectedForB3.id), prefs);
        };
        var notifyRow = h(
          "div",
          {
            style: { display: "flex", flexDirection: "column", gap: "4px" },
            "data-projects-notify-prefs": "",
          },
          h("span", { style: { color: T.dim, fontSize: "12px" } }, text(t, "settings.notifyTitle")),
          h(
            "select",
            {
              style: styles.input,
              value: notifyTier === "custom" ? "custom" : notifyTier,
              "data-projects-notify-tier": notifyTier,
              onChange: (/** @type {any} */ event) =>
                setNotifyTier(String(event.target.value || "")),
            },
            ["all", "coordinator", "waiting", "none"]
              .concat(notifyTier === "custom" ? ["custom"] : [])
              .map((/** @type {string} */ tier) =>
                h("option", { key: tier, value: tier }, text(t, `settings.notifyTier.${tier}`)),
              ),
          ),
          h(
            "span",
            { style: { ...styles.meta, fontSize: "11px" } },
            text(t, "settings.notifyTierHint"),
          ),
          h(
            "div",
            { style: { display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center" } },
            ["failed", "waiting-user", "completed"].map((/** @type {any} */ key) => {
              var labelKey =
                key === "failed"
                  ? "settings.notifyFailed"
                  : key === "waiting-user"
                    ? "settings.notifyWaiting"
                    : "settings.notifyCompleted";
              return h(
                "label",
                {
                  key: key,
                  style: {
                    display: "flex",
                    gap: "4px",
                    alignItems: "center",
                    fontSize: "12px",
                    color: T.dim,
                  },
                },
                h("input", {
                  type: "checkbox",
                  checked: notifyPrefs[key] === true,
                  "data-projects-notify-pref": key,
                  onChange: (/** @type {any} */ event) => {
                    setNotifyPref(key, event.target.checked);
                  },
                }),
                text(t, labelKey),
              );
            }),
          ),
        );
        var debugPanel = h(
          "div",
          {
            "data-projects-settings-debug": "",
            style: { display: "flex", flexDirection: "column", gap: "6px" },
          },
          h(
            "div",
            { style: { color: T.dim, fontSize: "12px" }, "data-projects-debug-access": "" },
            text(t, "settings.debugTitle"),
          ),
          describe
            ? h(
                "div",
                { style: { color: T.dim, fontSize: "12px" }, "data-projects-debug-rows": "" },
                text(t, "settings.debugRows", {
                  projects: describe.projectCount,
                  active: describe.activeCount,
                  attached: describe.attachedSessions,
                }),
              )
            : null,
          h(
            "details",
            { style: { marginTop: "6px" }, "data-projects-settings-more": "debug" },
            h(
              "summary",
              { style: { cursor: "pointer", color: T.dim }, "data-projects-disclosure": "" },
              text(t, "settings.more"),
            ),
            h(
              "div",
              {
                style: { display: "flex", flexDirection: "column", gap: "8px", marginTop: "6px" },
              },
              notifyRow,
              h(
                "div",
                { style: { display: "flex", gap: "8px", alignItems: "center" } },
                h(
                  "button",
                  {
                    type: "button",
                    style: styles.button,
                    "data-projects-gh-check": "",
                    disabled: b3.busy === "gh",
                    onClick: () => {
                      setB3((/** @type {any} */ prev) => ({ ...prev, busy: "gh", message: "" }));
                      call(api.ctx, "githubCheck").then(
                        (/** @type {any} */ result) => {
                          setB3((/** @type {any} */ prev) => ({
                            ...prev,
                            busy: "",
                            gh: result,
                            message: text(
                              t,
                              result && result.level === "ok" ? "settings.ghOk" : "settings.ghFail",
                              {
                                message: String(result?.message || ""),
                                hint: String(result?.hint || ""),
                              },
                            ),
                          }));
                        },
                        (/** @type {any} */ error) => {
                          setB3((/** @type {any} */ prev) => ({
                            ...prev,
                            busy: "",
                            message: String(error?.message ? error.message : error).slice(0, 160),
                          }));
                        },
                      );
                    },
                  },
                  text(t, b3.busy === "gh" ? "settings.ghChecking" : "settings.ghCheck"),
                ),
                h(
                  "span",
                  {
                    style: { color: T.faint, fontSize: "11.5px" },
                    "data-projects-gh-result": b3.gh ? String(b3.gh.level || "") : "",
                  },
                  b3.gh ? String(b3.gh.message || "") : "",
                ),
              ),
              b3Message,
            ),
          ),
          // 审计（原项目详情「审计」页签）：审计/诊断属于设置页，不再占项目页签（§7.3）。
          // 最多列最近 100 条（与 listAudit 的截断一致，新的在前）：设置页不是审计浏览器，
          // 全量留给 listAudit 的调用方（工具/脚本）。
          h(
            "div",
            {
              style: {
                marginTop: "4px",
                paddingTop: "6px",
                borderTop: `1px solid ${T.borderSoft}`,
                display: "flex",
                flexDirection: "column",
                gap: "4px",
              },
              "data-projects-settings-audit": "",
            },
            h(
              "div",
              { style: { color: T.dim, fontSize: "12px" }, "data-projects-audit-title": "" },
              text(t, "settings.auditTitle", {
                count: Array.isArray(b3.audit) ? b3.audit.length : 0,
              }),
            ),
            Array.isArray(b3.audit) && b3.audit.length > 0
              ? h(
                  "div",
                  { "data-projects-audit": "" },
                  b3.audit
                    .slice(-100)
                    .reverse()
                    .map((/** @type {any} */ entry, /** @type {any} */ index) =>
                      h(
                        "div",
                        {
                          key: String(index),
                          style: { display: "flex", gap: "8px", alignItems: "baseline" },
                          "data-projects-audit-row": String(entry.action || entry.kind || "?"),
                        },
                        h(
                          "span",
                          { style: { ...styles.name, minWidth: 0 } },
                          String(entry.action || entry.kind || "?"),
                        ),
                        h("span", { style: styles.meta }, String(entry.at || "")),
                      ),
                    ),
                )
              : h(
                  "p",
                  { style: styles.empty, "data-projects-audit-empty": "" },
                  text(t, "detail.auditEmpty"),
                ),
          ),
        );
        // —— AUD-projects-ui-03：设置分节首屏 3 行摘要 + 「更多设置」默认收起 ——
        // 以前 general 首屏常驻 12–15 行（预算表单 + 权限卡 + 重启 + CI + 策略）。
        // 预算摘要行给一个「改预算」按钮：点开同一个折叠，改一个数不用先找折叠标题。
        /** @param {Record<string, any>|null|undefined} budget */
        var budgetSummaryText = (budget) => budgetSummaryLine(t, budget, budgetKeys);
        var moreRef = useRef(/** @type {any} */ (null));
        var selectedGeneral =
          view.projects.find((/** @type {any} */ item) => item.id === view.selectedId) || null;
        var openMore = () => {
          if (moreRef.current) moreRef.current.open = true;
        };
        var restartPendingState = useState("");
        var restartPending = restartPendingState[0];
        var setRestartPending = restartPendingState[1];
        useModalLayer({
          open: restartPending !== "",
          selector: "[data-projects-restart-confirm-dialog]",
          onClose: () => setRestartPending(""),
          restoreSelector: `[data-projects-settings-restart="${String(restartPending)}"]`,
        });
        var runRestart = (/** @type {string} */ projectId) => {
          setCi((/** @type {any} */ prev) => ({ ...prev, busy: "restart", message: "" }));
          call(api.ctx, "restartCoordinator", { projectId: projectId }).then(
            (/** @type {any} */ result) => {
              setCi((/** @type {any} */ prev) => ({
                ...prev,
                busy: "",
                message: text(t, "settings.restartDone", {
                  previous: String(result?.previousSessionId ?? "").slice(0, 10),
                }),
              }));
              reload();
            },
            (/** @type {any} */ error) =>
              setCi((/** @type {any} */ prev) => ({
                ...prev,
                busy: "",
                message: String(error?.message ?? error).slice(0, 160),
              })),
          );
        };
        var summaryRows = h(
          "div",
          {
            style: { display: "flex", flexDirection: "column", gap: "4px" },
            "data-projects-settings-general": "",
          },
          h(
            "div",
            { style: styles.summary, "data-projects-settings-summary": "" },
            describe
              ? text(t, "settings.summary", { count: describe.projectCount })
              : text(t, "settings.unavailable"),
          ),
          describe
            ? h(
                "div",
                {
                  style: {
                    color: T.dim,
                    ...oneLineEllipsis,
                  },
                  title: String(describe.dataRoot ?? ""),
                  "data-projects-settings-root": "",
                },
                text(t, "settings.dataRootLine", { root: String(describe.dataRoot ?? "") }),
              )
            : null,
          h(
            "div",
            { style: { display: "flex", gap: "8px", alignItems: "center", minWidth: 0 } },
            h(
              "span",
              {
                style: {
                  color: T.dim,
                  minWidth: 0,
                  flex: "1 1 auto",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                },
                "data-projects-settings-budget-summary": "",
              },
              budgetSummaryText(selectedGeneral?.budget ?? null),
            ),
            h(
              "button",
              {
                type: "button",
                style: {
                  ...styles.secondaryButton,
                  padding: "0 8px",
                  fontSize: "11.5px",
                  flex: "none",
                },
                "data-projects-settings-budget-edit": "",
                onClick: openMore,
              },
              text(t, "settings.budgetEdit"),
            ),
          ),
          view.error ? h("div", { style: styles.error }, view.error) : null,
        );
        var moreBody = h(
          "div",
          { style: { display: "flex", flexDirection: "column", gap: "10px", marginTop: "8px" } },
          h(
            "span",
            { style: { color: T.faint, fontSize: "11.5px" } },
            text(t, "settings.moreHint"),
          ),
          budgetPanel,
          (() => {
            var selectedForDanger = view.projects.find(
              (/** @type {any} */ project) => project.id === view.selectedId,
            );
            if (!selectedForDanger) return null;
            return h(DangerSwitches, {
              t: t,
              policy: selectedForDanger.policy,
              onChange: applyPolicy,
            });
          })(),
          (() => {
            var selectedForPreset = view.projects.find(
              (/** @type {any} */ item) => item.id === view.selectedId,
            );
            if (!selectedForPreset) return null;
            return h(
              "div",
              { style: { marginTop: "8px" } },
              h(PermissionNarrowCard, {
                api: api,
                t: t,
                project: selectedForPreset,
              }),
            );
          })(),
          // —— B2/F45：Restart 行（丢掉当前协调器会话，重开一个）——
          (() => {
            var selectedForRestart = view.projects.find(
              (/** @type {any} */ project) => project.id === view.selectedId,
            );
            var projectId = selectedForRestart ? selectedForRestart.id : "";
            var coordinatorId = String(selectedForRestart?.coordinatorSessionId ?? "");
            return h(
              "div",
              {
                style: {
                  marginTop: "8px",
                  display: "flex",
                  gap: "8px",
                  alignItems: "center",
                  flexWrap: "wrap",
                },
                "data-projects-settings-restart-row": projectId,
                "data-projects-settings-coordinator": coordinatorId,
              },
              h(
                "button",
                {
                  type: "button",
                  style: styles.button,
                  "data-projects-settings-restart": projectId,
                  disabled: projectId === "" || ci.busy !== "",
                  // USIM-U1-07：这一下会丢掉当前协调者会话，不能像普通按钮一样直接执行。
                  onClick: () => {
                    if (projectId === "") return;
                    setRestartPending(projectId);
                  },
                },
                text(t, "settings.restartRow"),
              ),
              h(
                "span",
                { style: { color: T.dim, fontSize: "12px", minWidth: 0, flex: "1 1 220px" } },
                text(t, "settings.restartHint"),
              ),
            );
          })(),
          (() => {
            var enabled = ci.ui?.realtimeCi === true;
            var poll = ci.poll || null;
            return h(
              "div",
              {
                style: { marginTop: "8px", display: "flex", flexDirection: "column", gap: "2px" },
                "data-projects-realtime-ci-row": "",
                "data-projects-realtime-ci-state": enabled ? "on" : "off",
                "data-projects-realtime-ci-persisted": ci.ui?.available === true ? "yes" : "no",
              },
              h(
                "label",
                { style: { display: "flex", gap: "6px", alignItems: "center" } },
                h("input", {
                  type: "checkbox",
                  // 未实现：见详情页同一处注释（gh webhook 扩展 + 仓库管理员 + 验签，本轮不做）
                  checked: false,
                  disabled: true,
                  "data-projects-realtime-ci": "",
                  "data-projects-realtime-ci-implemented": "no",
                }),
                text(t, "settings.realtimeCi"),
                h(
                  "span",
                  {
                    style: { color: T.faint, fontSize: "11.5px" },
                    "data-projects-realtime-ci-unavailable": "",
                  },
                  text(t, "settings.realtimeCiUnavailable"),
                ),
              ),
              h(
                "span",
                { style: { color: T.faint, fontSize: "11.5px", marginLeft: "20px" } },
                ci.spec?.warning ? String(ci.spec.warning) : text(t, "settings.realtimeCiHint"),
              ),
              poll
                ? h(
                    "span",
                    {
                      style: { color: T.dim, fontSize: "11.5px", marginLeft: "20px" },
                      "data-projects-poll-state": poll.running ? "running" : "stopped",
                    },
                    text(t, "settings.pollState", {
                      state: poll.running
                        ? text(t, "settings.pollRunning")
                        : text(t, "settings.pollStopped"),
                      at: poll.lastAt ? new Date(poll.lastAt).toLocaleTimeString() : "—",
                      delay: String(Math.round(Number(poll.nextDelayMs ?? 30000) / 1000)),
                    }),
                  )
                : null,
            );
          })(),
          ci.message !== ""
            ? h(
                "div",
                {
                  style: { marginTop: "6px", color: T.dim },
                  "data-projects-settings-b2-result": "",
                },
                ci.message,
              )
            : null,
          h(
            "details",
            { style: { marginTop: "8px" }, "data-projects-policy": "" },
            h(
              "summary",
              { style: { cursor: "pointer", color: T.dim }, "data-projects-disclosure": "" },
              text(t, "settings.policyTitle"),
            ),
            view.projects.length === 0
              ? h("div", { style: { color: T.faint } }, text(t, "settings.noProjects"))
              : h(
                  "div",
                  {
                    style: {
                      ...stackColumn6,
                      marginTop: "6px",
                    },
                  },
                  h(
                    "select",
                    {
                      style: styles.input,
                      value: view.selectedId,
                      "data-projects-policy-project": "",
                      onChange: (/** @type {any} */ event) =>
                        setView((/** @type {any} */ prev) => ({
                          ...prev,
                          selectedId: event.target.value,
                        })),
                    },
                    view.projects.map((/** @type {any} */ project) =>
                      h("option", { key: project.id, value: project.id }, project.name),
                    ),
                  ),
                  (() => {
                    var selected = view.projects.find(
                      (/** @type {any} */ project) => project.id === view.selectedId,
                    );
                    if (!selected) return null;
                    return h(
                      "div",
                      { style: { display: "flex", flexDirection: "column", gap: "6px" } },
                      h(
                        "label",
                        { style: { display: "flex", gap: "8px", alignItems: "center" } },
                        h(
                          "span",
                          { style: { color: T.dim, flex: "none" } },
                          text(t, "settings.autonomy"),
                        ),
                        h(
                          "select",
                          {
                            style: styles.input,
                            value: selected.policy?.autonomy ?? "L1",
                            "data-projects-policy-autonomy": "",
                            onChange: (/** @type {any} */ event) =>
                              applyPolicy({ autonomy: event.target.value }),
                          },
                          ["L0", "L1", "L2", "L3"].map((level) =>
                            h(
                              "option",
                              { key: level, value: level },
                              `${level} — ${text(t, `settings.level.${level}`)}`,
                            ),
                          ),
                        ),
                      ),
                      h("input", {
                        style: styles.input,
                        value: selected.policy?.persona ?? "",
                        placeholder: text(t, "settings.persona"),
                        "data-projects-policy-persona": "",
                        // 非受控输入：切换项目时必须重挂载，否则显示的是上一个项目的人格
                        key: `persona-${selected.id}`,
                        // 不逐字提交：每敲一个字符就写一次 projects.json，
                        // 输入长人格时会触发几十次磁盘写。改成失焦/回车时才提交。
                        defaultValue: selected.policy?.persona ?? "",
                        onBlur: (/** @type {any} */ event) => {
                          if (event.target.value !== (selected.policy?.persona ?? "")) {
                            applyPolicy({ persona: event.target.value });
                          }
                        },
                        onKeyDown: (/** @type {any} */ event) => {
                          if (event.key === "Enter") event.target.blur();
                        },
                      }),
                      h(
                        "label",
                        {
                          style: {
                            ...rowGap6,
                            color: T.dim,
                          },
                        },
                        h("input", {
                          type: "checkbox",
                          checked: selected.policy?.routing?.fallback !== false,
                          "data-projects-policy-fallback": "",
                          onChange: (/** @type {any} */ event) =>
                            applyPolicy({
                              routing: {
                                ...(selected.policy?.routing ?? {}),
                                fallback: event.target.checked,
                              },
                            }),
                        }),
                        text(t, "settings.fallback"),
                      ),
                      // AUD-PROJ-05：PR 四档以前没有界面入口（`policy.pr.tier` 在 client 零引用），
                      // 用户只能在 RPC/手改 JSON 里选，auto-merge 档实际不可达。
                      h(
                        "label",
                        { style: { display: "flex", gap: "8px", alignItems: "center" } },
                        h(
                          "span",
                          { style: { color: T.dim, flex: "none" } },
                          text(t, "settings.prTier"),
                        ),
                        h(
                          "select",
                          {
                            style: styles.input,
                            value: selected.policy?.pr?.tier ?? "draft",
                            "data-projects-policy-pr-tier": "",
                            onChange: (/** @type {any} */ event) =>
                              applyPolicy({
                                pr: { ...(selected.policy?.pr ?? {}), tier: event.target.value },
                              }),
                          },
                          PR_TIERS.map((/** @type {any} */ tier) =>
                            h(
                              "option",
                              { key: tier, value: tier },
                              text(t, `settings.prTier.${tier}`),
                            ),
                          ),
                        ),
                      ),
                      // AUD-PROJ-30：preapprove（预授权）白名单以前零 UI 引用，而命中后会
                      // **直接执行**危险动作（含 delete-project）。这里把开关摆出来，
                      // 并如实写明「勾上就等于预先委托执行权」。
                      h(
                        "details",
                        { "data-projects-policy-preapprove": "" },
                        h(
                          "summary",
                          {
                            style: { cursor: "pointer", color: T.dim },
                            "data-projects-disclosure": "",
                          },
                          text(t, "settings.preapproveTitle"),
                        ),
                        h(
                          "div",
                          {
                            style: {
                              display: "flex",
                              flexDirection: "column",
                              gap: "3px",
                              marginTop: "4px",
                            },
                          },
                          h(
                            "div",
                            { style: { color: T.faint, fontSize: "12px" } },
                            text(t, "settings.preapproveHint"),
                          ),
                          PREAPPROVE_ACTIONS.map((/** @type {any} */ action) => {
                            const list = Array.isArray(selected.policy?.preapprove)
                              ? selected.policy.preapprove.map((/** @type {any} */ item) =>
                                  String(item),
                                )
                              : [];
                            return h(
                              "label",
                              {
                                key: action,
                                style: {
                                  display: "flex",
                                  gap: "6px",
                                  alignItems: "flex-start",
                                  color: T.dim,
                                },
                              },
                              h("input", {
                                type: "checkbox",
                                checked: list.includes(action),
                                "data-projects-preapprove-action": action,
                                onChange: (/** @type {any} */ event) =>
                                  applyPolicy({
                                    preapprove: event.target.checked
                                      ? [...list, action]
                                      : list.filter((/** @type {any} */ item) => item !== action),
                                  }),
                              }),
                              h("span", null, text(t, `settings.preapprove.${action}`)),
                            );
                          }),
                          Array.isArray(selected.policy?.preapprove) &&
                            selected.policy.preapprove.length > 0
                            ? h(
                                "div",
                                {
                                  style: { color: T.danger, fontSize: "12px" },
                                  "data-projects-preapprove-warning": "",
                                },
                                text(t, "settings.preapproveRisk"),
                              )
                            : null,
                        ),
                      ),
                    );
                  })(),
                ),
          ),
          h(
            "div",
            { style: { color: T.faint }, "data-projects-settings-hint": "" },
            text(t, "settings.hint"),
          ),
        );
        var generalSection = h(
          "div",
          {
            style: { display: "flex", flexDirection: "column" },
            "data-projects-settings-general-pane": "",
          },
          summaryRows,
          h(
            "details",
            { ref: moreRef, style: { marginTop: "6px" }, "data-projects-settings-more": "general" },
            h(
              "summary",
              { style: { cursor: "pointer", color: T.dim }, "data-projects-disclosure": "" },
              text(t, "settings.more"),
            ),
            moreBody,
          ),
        );
        var sectionPanel = h(
          "div",
          {
            style: { marginTop: "8px", display: "flex", flexDirection: "column", gap: "6px" },
            "data-projects-settings-panel": section,
          },
          section === "general"
            ? generalSection
            : section === "memory"
              ? memoryPanel
              : section === "usage"
                ? usagePanel
                : debugPanel,
        );
        // 统一保存状态行，固定在分节底部（[plugin-conventions §7.2.6]）：
        // 预算（显式保存）、策略开关与通知开关（自动保存）都在这一行给结果；失败可重试。
        var saveUiState =
          saveView.state === "saving"
            ? "saving"
            : saveView.state === "error"
              ? "error"
              : budgetDirty === true
                ? "dirty"
                : saveView.state === "saved"
                  ? "saved"
                  : "clean";
        var saveUiText =
          saveUiState === "saving"
            ? text(t, "settings.saveSaving")
            : saveUiState === "error"
              ? saveView.errorText || text(t, "settings.saveFailed")
              : saveUiState === "dirty"
                ? text(t, "settings.saveUnsaved")
                : saveUiState === "saved"
                  ? text(t, "settings.saveSaved")
                  : saveView.hintText
                    ? saveView.hintText
                    : `\u00b7 ${text(t, "settings.saveSaved")}`;
        var settingsSaveRow = h(
          "div",
          {
            style: {
              display: "flex",
              gap: "8px",
              alignItems: "center",
              marginTop: "8px",
              paddingTop: "6px",
              borderTop: `1px solid ${T.borderSoft}`,
              fontSize: "12px",
              color: saveUiState === "error" ? T.danger : T.dim,
            },
            "data-projects-settings-status": saveUiState,
            "data-state": saveUiState,
            role: "status",
            "aria-live": "polite",
          },
          [
            h(
              "span",
              { key: "text", style: { minWidth: 0, overflowWrap: "anywhere" } },
              saveUiText,
            ),
            saveUiState === "error" && saveView.retryable === true
              ? h(
                  "button",
                  {
                    key: "retry",
                    type: "button",
                    style: styles.secondaryButton,
                    "data-projects-settings-retry": "",
                    onClick: retrySettingsSave,
                  },
                  text(t, "settings.saveRetry"),
                )
              : null,
          ],
        );
        var sectionNav = h(
          "div",
          {
            style: { display: "flex", gap: "6px", flexWrap: "wrap", marginTop: "8px" },
            "data-projects-settings-nav": "",
          },
          ["general", "memory", "usage", "debug"].map((id) =>
            h(
              "button",
              {
                key: id,
                type: "button",
                "data-projects-settings-nav-item": id,
                "aria-selected": section === id ? "true" : "false",
                style: {
                  ...styles.button,
                  ...(section === id ? { borderColor: T.accentText, color: T.accentText } : {}),
                },
                onClick: () => {
                  setSection(id);
                },
              },
              text(t, `settings.nav.${id}`),
            ),
          ),
        );
        return h(
          "div",
          {
            style: { color: T.text, fontSize: "13px" },
            "data-projects-settings": "",
            "data-projects-settings-section": section,
          },
          h(
            "style",
            { key: "projects-settings-rules" },
            [
              "summary[data-projects-disclosure]{list-style:none;cursor:pointer;display:flex;align-items:center;gap:4px;}",
              "summary[data-projects-disclosure]::-webkit-details-marker{display:none;}",
              "summary[data-projects-disclosure]::before{content:'▸';flex:none;width:1em;color:currentColor;opacity:.65;}",
              "details[open]>summary[data-projects-disclosure]::before{content:'▾';}",
            ].join("\n"),
          ),
          sectionNav,
          sectionPanel,
          settingsSaveRow,
          // USIM-U1-07：重开协调者会话的二次确认（会丢掉当前回复）。
          restartPending !== ""
            ? h(
                "div",
                { style: styles.backdrop, "data-projects-restart-confirm": "" },
                h(
                  "div",
                  {
                    role: "alertdialog",
                    "aria-modal": "true",
                    "aria-labelledby": "projects-restart-confirm-title",
                    "aria-describedby": "projects-restart-confirm-impact",
                    "data-projects-restart-confirm-dialog": "",
                    style: { ...styles.dialog, maxWidth: "420px" },
                  },
                  h(
                    "div",
                    { style: styles.dialogTitle, id: "projects-restart-confirm-title" },
                    text(t, "settings.restartConfirmTitle"),
                  ),
                  h(
                    "div",
                    { style: { color: T.text }, id: "projects-restart-confirm-impact" },
                    text(t, "settings.restartConfirmImpact"),
                  ),
                  h(
                    "div",
                    { style: { display: "flex", gap: "8px", justifyContent: "flex-end" } },
                    h(
                      "button",
                      {
                        type: "button",
                        style: styles.secondaryButton,
                        "data-projects-restart-confirm-cancel": "",
                        onClick: () => setRestartPending(""),
                      },
                      text(t, "detail.cancel"),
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
                        "data-projects-restart-confirm-go": "",
                        "data-modal-autofocus": "",
                        "data-projects-danger": "",
                        onClick: () => {
                          var projectId = restartPending;
                          setRestartPending("");
                          runRestart(projectId);
                        },
                      },
                      text(t, "settings.restartConfirm"),
                    ),
                  ),
                ),
              )
            : null,
        );
      }

      return ProjectsSettings;
    };
  },
});
