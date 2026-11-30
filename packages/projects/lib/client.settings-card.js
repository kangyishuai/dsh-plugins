// @ts-check
// client 半的**项目设置卡**（chunk）：通用 / 记忆 / 环境三个分区混装在同一张卡里。
//
// 为什么独立成文件（ADR 0030 Stage 3c）：`B3ContextCard` 是 `ProjectDetail` 之外最大的组件（902 行），
// 依赖只有 props 与模块级工具/兄弟组件，按「工厂 + 依赖注入」搬；`client.js` 侧只留接线与降级。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.settings-card.js",
  factory() {
    /**
     * @param {Record<string, any>} deps 模块级工具与兄弟组件（见 client.js 的调用点）
     * @returns {Function} React 组件
     */
    return function createB3ContextCard(deps) {
      var h = deps.h;
      var useState = deps.useState;
      var useEffect = deps.useEffect;
      var text = deps.text;
      var call = deps.call;
      var styles = deps.styles;
      var T = deps.T;
      var rowGap6 = deps.rowGap6;
      var rowGap8 = deps.rowGap8;
      var stackColumn6 = deps.stackColumn6;
      var baseName = deps.baseName;

      /**
       * F55/U20 授权卡 + F42 线程默认模型 + F3 从会话开线程 + F62 @ 源状态。
       * 放在右栏「上下文」段里：设置页在本机 profile 可能被禁用，这里保证功能可达、可测。
       * @param {any} props
       */
      function B3ContextCard(props) {
        var api = props.api;
        // 这张卡混装三种分区内容（通用/记忆/环境），按当前分区隐藏而不是卸载
        var b3Pane = String(props.activePane || "");
        var paneStyle = (/** @type {string} */ pane, /** @type {any} */ base) => {
          if (b3Pane === "" || pane === b3Pane) return base;
          return { ...(base || {}), display: "none" };
        };
        var t = props.t;
        var project = props.project || {};
        var dirs = Array.isArray(project.dirs) ? project.dirs : [];
        var folderAuth = project.policy?.folderAuth || {};
        var defaults = project.threadDefaults || { provider: "", model: "", reasoningEffort: "" };
        var coordinatorDefaults = project.coordinatorDefaults || {
          provider: "",
          model: "",
          reasoningEffort: "",
        };
        var st = useState({
          message: "",
          busy: "",
          catalog: null,
          sessions: null,
          rename: "",
          manualOpen: false,
          /** F55：授权 RPC 回执里的 mode（宿主回读值），父级刷新前先用它渲染。 */
          folderModes: {},
          /** F42：setThreadDefaults 回执里的 defaults（宿主回读值），同样先于父级刷新。 */
          savedDefaults: null,
          /** D3：setCoordinatorDefaults 回执里的 defaults。 */
          savedCoordinatorDefaults: null,
          /** D3：目录为空时的手填兜底（与线程默认一致） */
          coordinatorManualOpen: false,
        });
        var view = st[0];
        var setView = st[1];
        var reload = props.onChanged;
        // F42：下拉是**可写**的，选中值必须有自己的 state（不能回写 props 旧值——那是假保存）。
        var pickedState = useState({
          model:
            defaults.provider && defaults.model ? `${defaults.provider}|${defaults.model}` : "",
          effort: defaults.reasoningEffort || "",
        });
        var picked = pickedState[0];
        var setPicked = pickedState[1];
        // 协调者默认模型是**独立**的下拉（视频里 Coordination 与 Thread 两个旋钮）。
        var coordinatorPickedState = useState({
          model:
            coordinatorDefaults.provider && coordinatorDefaults.model
              ? `${coordinatorDefaults.provider}|${coordinatorDefaults.model}`
              : "",
          effort: coordinatorDefaults.reasoningEffort || "",
        });
        var coordinatorPicked = coordinatorPickedState[0];
        var setCoordinatorPicked = coordinatorPickedState[1];
        // F62：`@` 源是晚于插件就绪的服务，注册状态变化要能让这张卡重渲染（否则永远停在初始值）。
        var mentionTick = useState(0);
        var forceMention = mentionTick[1];
        useEffect(() => {
          if (typeof api.subscribeMentionSource !== "function") return undefined;
          return api.subscribeMentionSource(() => {
            forceMention((/** @type {number} */ n) => n + 1);
          });
        }, [api, forceMention]);
        // 项目切换 / 宿主回读变化时，把下拉重置为盘上值。
        useEffect(() => {
          setPicked({
            model:
              defaults.provider && defaults.model ? `${defaults.provider}|${defaults.model}` : "",
            effort: defaults.reasoningEffort || "",
          });
        }, [project.id, defaults.provider, defaults.model, defaults.reasoningEffort, setPicked]);
        useEffect(() => {
          setCoordinatorPicked({
            model:
              coordinatorDefaults.provider && coordinatorDefaults.model
                ? `${coordinatorDefaults.provider}|${coordinatorDefaults.model}`
                : "",
            effort: coordinatorDefaults.reasoningEffort || "",
          });
        }, [
          project.id,
          coordinatorDefaults.provider,
          coordinatorDefaults.model,
          coordinatorDefaults.reasoningEffort,
          setCoordinatorPicked,
        ]);

        useEffect(() => {
          call(api.ctx, "modelCatalog").then(
            (/** @type {any} */ catalog) => {
              setView((/** @type {any} */ prev) => ({ ...prev, catalog: catalog || null }));
            },
            () => {
              setView((/** @type {any} */ prev) => ({ ...prev, catalog: null }));
            },
          );
        }, [api, project.id]);
        var note = (/** @type {string} */ message) => {
          setView((/** @type {any} */ prev) => ({ ...prev, message: message }));
        };
        var fail = (/** @type {any} */ error) => {
          note(String(error?.message ? error.message : error).slice(0, 160));
        };
        var decide = (/** @type {string} */ path, /** @type {string} */ decision) => {
          call(api.ctx, "authorizeFolder", {
            projectId: project.id,
            path: path,
            decision: decision,
          }).then((/** @type {any} */ result) => {
            var label =
              decision === "default"
                ? text(t, "b3.folderDefault")
                : decision === "deny"
                  ? text(t, "b3.folderDeny")
                  : text(t, "b3.folderOnce");
            // 服务端回执带 summary.mode（它自己从 store 回读）——先落到本地再等父级刷新。
            var mode = String(result?.summary?.mode || result?.decision || decision);
            setView((/** @type {any} */ prev) => ({
              ...prev,
              folderModes: { ...prev.folderModes, [path]: mode },
            }));
            note(text(t, "b3.folderSaved", { decision: label }));
            if (typeof reload === "function") reload();
          }, fail);
        };
        var saveCoordinatorDefaults = () => {
          var parts = String(coordinatorPicked.model || "").split("|");
          var provider = parts.length > 1 ? parts[0] : "";
          var modelId = parts.length > 1 ? parts.slice(1).join("|") : "";
          call(api.ctx, "setCoordinatorDefaults", {
            projectId: project.id,
            provider: provider,
            model: modelId,
            reasoningEffort: String(coordinatorPicked.effort || ""),
            source: "settings",
          }).then((/** @type {any} */ result) => {
            var readback = result?.defaults || {};
            setView((/** @type {any} */ prev) => ({
              ...prev,
              savedCoordinatorDefaults: {
                provider: String(readback.provider ?? ""),
                model: String(readback.model ?? ""),
                reasoningEffort: String(readback.reasoningEffort ?? ""),
              },
            }));
            setCoordinatorPicked({
              model:
                readback.provider && readback.model
                  ? `${readback.provider}|${readback.model}`
                  : String(coordinatorPicked.model || ""),
              effort: String(readback.reasoningEffort ?? coordinatorPicked.effort ?? ""),
            });
            note(text(t, "b3.coordinatorSaved"));
            if (typeof reload === "function") reload();
          }, fail);
        };
        var saveDefaults = () => {
          var parts = String(picked.model || "").split("|");
          var provider = parts.length > 1 ? parts[0] : "";
          var modelId = parts.length > 1 ? parts.slice(1).join("|") : "";
          call(api.ctx, "setThreadDefaults", {
            projectId: project.id,
            provider: provider,
            model: modelId,
            reasoningEffort: String(picked.effort || ""),
          }).then((/** @type {any} */ result) => {
            // 回读盘上的值（不是把刚选的值再写一遍）：服务端返回 readback defaults。
            var readback = result?.defaults || {};
            setView((/** @type {any} */ prev) => ({
              ...prev,
              savedDefaults: {
                provider: String(readback.provider ?? ""),
                model: String(readback.model ?? ""),
                reasoningEffort: String(readback.reasoningEffort ?? ""),
              },
            }));
            setPicked({
              model:
                readback.provider && readback.model
                  ? `${readback.provider}|${readback.model}`
                  : String(picked.model || ""),
              effort: String(readback.reasoningEffort ?? picked.effort ?? ""),
            });
            note(text(t, "b3.modelSaved"));
            if (typeof reload === "function") reload();
          }, fail);
        };
        var loadSessions = () => {
          call(api.ctx, "recentSessions", { projectId: project.id }).then(
            (/** @type {any} */ result) => {
              setView((/** @type {any} */ prev) => ({
                ...prev,
                sessions: Array.isArray(result?.sessions) ? result.sessions : [],
              }));
            },
            () => {
              setView((/** @type {any} */ prev) => ({ ...prev, sessions: [] }));
            },
          );
        };
        var attach = (/** @type {string} */ sessionId) => {
          call(api.ctx, "attachThread", { sessionId: sessionId, projectId: project.id }).then(
            () => {
              note(text(t, "b3.sessionsAttached", { id: String(sessionId).slice(0, 10) }));
              if (typeof reload === "function") reload();
            },
            fail,
          );
        };
        // F42：modelCatalog → 可写的模型/effort 下拉。结构不认识就只留「继承宿主默认」。
        /** @type {{ value: string, label: string }[]} */
        var options = [{ value: "", label: text(t, "b3.modelInherit") }];
        /** @type {Record<string, string[]>} */
        var effortByModel = {};
        var appendCatalogOptions = (/** @type {any} */ catalog) => {
          if (!catalog || typeof catalog !== "object") return;
          const groups = Array.isArray(catalog.groups) ? catalog.groups : [];
          for (const group of groups) {
            const models = Array.isArray(group?.models) ? group.models : [];
            const provider = String(group?.id || group?.provider || "");
            for (const model of models) {
              const id = String(model?.id || model?.model || "");
              if (id === "") continue;
              const value = provider === "" ? id : `${provider}|${id}`;
              const rawEfforts =
                model?.reasoning && Array.isArray(model.reasoning.efforts)
                  ? model.reasoning.efforts
                  : [];
              const efforts = [];
              for (const item of rawEfforts) {
                const effortId =
                  typeof item === "string"
                    ? item
                    : String((item && (item.id || item.value || item.name)) || "");
                if (effortId !== "") efforts.push(effortId);
              }
              options.push({
                value: value,
                label:
                  (group.name ? `${String(group.name)}/` : provider ? `${provider}/` : "") + id,
              });
              effortByModel[value] = efforts;
            }
          }
        };
        appendCatalogOptions(view.catalog);
        var effortChoices = (effortByModel[picked.model] || []).slice();
        // 当前值不在目录里（部署换了 / 目录没暴露）也要留在选项里，不能把盘上的值吞掉。
        if (picked.effort !== "" && effortChoices.indexOf(picked.effort) < 0) {
          effortChoices.push(picked.effort);
        }
        // 目录统计（测试与 UI 共用）：下拉选项必须等于目录里的模型数 + 1（继承），
        // 硬编码任何一条都会在这条等式上露馅。
        var catalogStats = JSON.stringify({
          groups:
            view.catalog && Array.isArray(view.catalog.groups) ? view.catalog.groups.length : 0,
          models: options.length - 1,
          failures:
            view.catalog && Array.isArray(view.catalog.failures) ? view.catalog.failures.length : 0,
          selectedEfforts: (effortByModel[picked.model] || []).length,
        });
        // 协调者默认的回读锚点（宿主回读值，不是本地选择）
        var coordinatorDefaultsReadback = JSON.stringify(
          view.savedCoordinatorDefaults || {
            provider: String(coordinatorDefaults.provider || ""),
            model: String(coordinatorDefaults.model || ""),
            reasoningEffort: String(coordinatorDefaults.reasoningEffort || ""),
          },
        );
        var coordinatorEffortChoices = (effortByModel[coordinatorPicked.model] || []).slice();
        if (
          coordinatorPicked.effort !== "" &&
          coordinatorEffortChoices.indexOf(coordinatorPicked.effort) < 0
        ) {
          coordinatorEffortChoices.push(coordinatorPicked.effort);
        }
        // 回读锚点：值来自宿主回读（props.project.threadDefaults），不是本地选择。
        var defaultsReadback = JSON.stringify(
          view.savedDefaults || {
            provider: String(defaults.provider || ""),
            model: String(defaults.model || ""),
            reasoningEffort: String(defaults.reasoningEffort || ""),
          },
        );
        return h(
          "div",
          {
            style: { display: "flex", flexDirection: "column", gap: "8px" },
            "data-projects-b3-card": "",
            "data-projects-mention-source-state": String(api.mentionSource || "unavailable"),
          },
          // F62：@ 源注册状态（注册失败也要诚实显示）
          h(
            "div",
            {
              style: paneStyle("general", styles.meta),
              "data-projects-mention-source": String(api.mentionSource || "unavailable"),
            },
            text(
              t,
              api.mentionSource === "registered" ? "b3.mentionRegistered" : "b3.mentionUnavailable",
            ),
          ),
          // F62：候选预览（不依赖 inputTriggers 是否可用，直接读 host RPC）
          h(
            "div",
            {
              style: paneStyle("memory", { display: "flex", flexWrap: "wrap", gap: "6px" }),
              "data-projects-mention-candidates": "",
            },
            (view.mentions || []).map((/** @type {any} */ item) =>
              h(
                "span",
                {
                  key: `${String(item.kind)}:${String(item.id)}`,
                  style: styles.inlineChip,
                  "data-projects-mention-candidate": `${String(item.kind)}:${String(item.id)}`,
                },
                String(item.label || ""),
              ),
            ),
            h(
              "button",
              {
                type: "button",
                style: styles.secondaryButton,
                "data-projects-mention-load": "",
                onClick: () => {
                  call(api.ctx, "mentionItems", { query: "" }).then((/** @type {any} */ items) => {
                    setView((/** @type {any} */ prev) => ({
                      ...prev,
                      mentions: Array.isArray(items) ? items.slice(0, 6) : [],
                    }));
                  }, fail);
                },
              },
              text(t, "b3.mentionTitle"),
            ),
          ),
          // F37：碎片计数（写入口在记忆页签；右栏保持只读观感）
          h(
            "span",
            { style: paneStyle("memory", styles.meta), "data-projects-frag-count": "" },
            text(t, "b3.fragLimit", {
              count: Array.isArray(props.fragments) ? props.fragments.length : 0,
              limit: 100,
            }),
          ),
          // M5：Environment 摘要（Claude 的「Your computer / Repositories / Folders without asking」）
          h(
            "div",
            {
              style: paneStyle("environment", {
                display: "flex",
                flexDirection: "column",
                gap: "3px",
              }),
              "data-projects-env-summary": "",
            },
            h(
              "span",
              { style: { ...styles.meta, color: T.dim }, "data-projects-env-machine": "" },
              text(t, "b3.envMachine", {
                value:
                  dirs.length > 0 ? text(t, "b3.envMachineLocal") : text(t, "b3.envMachineNoDir"),
              }),
            ),
            h(
              "span",
              { style: { ...styles.meta, color: T.dim }, "data-projects-env-repos": "" },
              text(t, "b3.envRepos", { count: dirs.length }),
            ),
            h(
              "span",
              { style: { ...styles.meta, color: T.dim }, "data-projects-env-allowed": "" },
              (() => {
                const allowed = Array.isArray(dirs)
                  ? dirs.filter((/** @type {string} */ dir) => {
                      const record = folderAuth[dir] || null;
                      const mode = String(view.folderModes[dir] || record?.mode || "");
                      return mode === "default";
                    })
                  : [];
                return allowed.length === 0
                  ? text(t, "b3.envAllowedEmpty")
                  : text(t, "b3.envAllowed", {
                      count: allowed.length,
                      names: allowed
                        .map((/** @type {string} */ dir) => baseName(dir))
                        .join(text(t, "detail.nameSeparator")),
                    });
              })(),
            ),
          ),
          // F55/U20：本地文件夹授权卡
          h(
            "div",
            {
              style: paneStyle("environment", {
                ...stackColumn6,
              }),
              "data-projects-folder-auth": "",
            },
            h(
              "span",
              {
                style: {
                  ...rowGap8,
                  justifyContent: "space-between",
                },
              },
              h("span", { style: styles.name }, text(t, "b3.folderTitle")),
              h(
                "button",
                {
                  type: "button",
                  style: { ...styles.secondaryButton, padding: "1px 8px", fontSize: "11.5px" },
                  "data-projects-folder-add": "",
                  title: text(t, "b3.folderAddHint"),
                  onClick: () => {
                    if (typeof props.onAddDir === "function") props.onAddDir();
                  },
                },
                `+ ${text(t, "b3.folderAdd")}`,
              ),
            ),
            dirs.length === 0
              ? h("span", { style: styles.meta }, text(t, "b3.folderNoDir"))
              : dirs.map((/** @type {string} */ dir) => {
                  var record = folderAuth[dir] || null;
                  var mode = String(view.folderModes[dir] || record?.mode || "");
                  var stateLabel =
                    mode === "default"
                      ? text(t, "b3.folderDefaultTag")
                      : mode === "deny"
                        ? text(t, "b3.folderDeniedTag")
                        : mode === "once"
                          ? record && record.used === true
                            ? text(t, "b3.folderOnceUsed")
                            : text(t, "b3.folderOnce")
                          : text(t, "b3.folderUnset");
                  return h(
                    "div",
                    {
                      key: dir,
                      style: {
                        border: `1px solid ${T.borderSoft}`,
                        borderRadius: "10px",
                        padding: "8px 10px",
                        ...stackColumn6,
                      },
                      "data-projects-folder-card": dir,
                      "data-projects-folder-mode": mode || "unset",
                    },
                    h(
                      "span",
                      {
                        style: { display: "flex", alignItems: "center", gap: "6px", minWidth: 0 },
                      },
                      h("span", { style: styles.name }, baseName(dir)),
                      Array.isArray(project.repos) && project.repos.length > 0
                        ? h(
                            "span",
                            {
                              style: {
                                fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                                fontSize: "11px",
                                color: T.dim,
                                border: `1px solid ${T.borderSoft}`,
                                borderRadius: "6px",
                                padding: "0 5px",
                                flex: "none",
                              },
                              "data-projects-folder-repo": dir,
                            },
                            String(project.repos[0]),
                          )
                        : null,
                    ),
                    h(
                      "span",
                      {
                        style: {
                          ...styles.meta,
                          color: T.faint,
                          fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                          fontSize: "11px",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        },
                        title: dir,
                        "data-projects-folder-path": dir,
                      },
                      dir,
                    ),
                    h(
                      "span",
                      { style: { ...styles.meta, whiteSpace: "normal" } },
                      text(t, "b3.folderCopy"),
                    ),
                    h(
                      "span",
                      {
                        style: { ...styles.meta, color: T.faint, whiteSpace: "normal" },
                        "data-projects-folder-cwd-hint": dir,
                      },
                      text(t, "b3.folderWorktreeHint"),
                    ),
                    h(
                      "span",
                      {
                        style: { ...styles.meta, color: T.faint },
                        "data-projects-folder-state": dir,
                      },
                      stateLabel,
                    ),
                    h(
                      "div",
                      { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
                      h(
                        "button",
                        {
                          type: "button",
                          style: styles.secondaryButton,
                          "data-projects-folder-decision": "deny",
                          "data-projects-folder-path": dir,
                          onClick: () => {
                            decide(dir, "deny");
                          },
                        },
                        text(t, "b3.folderDeny"),
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          style: styles.secondaryButton,
                          "data-projects-folder-decision": "default",
                          "data-projects-folder-path": dir,
                          onClick: () => {
                            decide(dir, "default");
                          },
                        },
                        text(t, "b3.folderDefault"),
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          style: styles.secondaryButton,
                          "data-projects-folder-decision": "once",
                          "data-projects-folder-path": dir,
                          onClick: () => {
                            decide(dir, "once");
                          },
                        },
                        text(t, "b3.folderOnce"),
                      ),
                    ),
                  );
                }),
          ),
          // D3：协调者默认模型 / effort（与线程默认分开；视频里 Coordination 与 Thread 是两个旋钮）
          h(
            "div",
            {
              style: paneStyle("general", { display: "flex", flexDirection: "column", gap: "4px" }),
              "data-projects-coordinator-defaults": "",
              "data-projects-coordinator-defaults-value": coordinatorDefaultsReadback,
            },
            h("span", { style: styles.name }, text(t, "b3.coordinatorTitle")),
            h(
              "label",
              {
                style: {
                  ...rowGap6,
                  fontSize: "12px",
                  color: T.dim,
                },
              },
              h(
                "span",
                { style: { whiteSpace: "nowrap", flex: "0 0 auto" } },
                text(t, "b3.coordinatorModel"),
              ),
              h(
                "select",
                {
                  style: styles.input,
                  value: coordinatorPicked.model,
                  "data-projects-coordinator-model": "",
                  onChange: (/** @type {any} */ event) => {
                    var next = String(event.target.value || "");
                    setCoordinatorPicked((/** @type {any} */ prev) => {
                      var allowed = effortByModel[next] || [];
                      var effort =
                        prev.effort === "" || allowed.indexOf(prev.effort) >= 0 ? prev.effort : "";
                      return { model: next, effort: effort };
                    });
                  },
                },
                options.map((/** @type {any} */ option) =>
                  h(
                    "option",
                    { key: option.value || "inherit", value: option.value },
                    option.label,
                  ),
                ),
              ),
            ),
            h(
              "label",
              {
                style: {
                  ...rowGap6,
                  fontSize: "12px",
                  color: T.dim,
                },
              },
              h("span", null, text(t, "b3.coordinatorEffort")),
              h(
                "select",
                {
                  style: styles.input,
                  value: coordinatorPicked.effort,
                  "data-projects-coordinator-effort": "",
                  onChange: (/** @type {any} */ event) => {
                    var next = String(event.target.value || "");
                    setCoordinatorPicked((/** @type {any} */ prev) => ({ ...prev, effort: next }));
                  },
                },
                [""]
                  .concat(coordinatorEffortChoices)
                  .map((/** @type {string} */ value) =>
                    h(
                      "option",
                      { key: value || "inherit", value: value },
                      value || text(t, "b3.modelInherit"),
                    ),
                  ),
              ),
            ),
            h(
              "div",
              { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
              h(
                "button",
                {
                  type: "button",
                  style: styles.secondaryButton,
                  "data-projects-coordinator-defaults-save": "",
                  onClick: saveCoordinatorDefaults,
                },
                text(t, "b3.modelSave"),
              ),
              h(
                "button",
                {
                  type: "button",
                  style: styles.secondaryButton,
                  "data-projects-coordinator-manual-toggle": "",
                  onClick: () =>
                    setView((/** @type {any} */ prev) => ({
                      ...prev,
                      coordinatorManualOpen: !prev.coordinatorManualOpen,
                    })),
                },
                text(t, "b3.modelManual"),
              ),
            ),
            view.coordinatorManualOpen
              ? h(
                  "div",
                  {
                    style: { display: "flex", gap: "6px", flexWrap: "wrap" },
                    "data-projects-coordinator-manual": "",
                  },
                  h("input", {
                    style: { ...styles.input, fontSize: "12px", padding: "3px 8px" },
                    value: coordinatorPicked.model,
                    placeholder: "provider|model",
                    "data-projects-coordinator-model-manual": "",
                    onChange: (/** @type {any} */ event) =>
                      setCoordinatorPicked((/** @type {any} */ prev) => ({
                        ...prev,
                        model: String(event.target.value || ""),
                      })),
                  }),
                  h("input", {
                    style: { ...styles.input, fontSize: "12px", padding: "3px 8px" },
                    value: coordinatorPicked.effort,
                    placeholder: "effort",
                    "data-projects-coordinator-effort-manual": "",
                    onChange: (/** @type {any} */ event) =>
                      setCoordinatorPicked((/** @type {any} */ prev) => ({
                        ...prev,
                        effort: String(event.target.value || ""),
                      })),
                  }),
                )
              : null,
          ),
          // F42：线程默认模型 / effort
          h(
            "div",
            {
              style: paneStyle("general", { display: "flex", flexDirection: "column", gap: "4px" }),
              "data-projects-thread-defaults": "",
              "data-projects-thread-defaults-value": defaultsReadback,
              "data-projects-model-catalog": catalogStats,
            },
            h("span", { style: styles.name }, text(t, "b3.modelTitle")),
            h(
              "label",
              {
                style: {
                  ...rowGap6,
                  fontSize: "12px",
                  color: T.dim,
                },
              },
              h("span", { style: { whiteSpace: "nowrap", flex: "0 0 auto" } }, text(t, "b3.model")),
              h(
                "select",
                {
                  style: styles.input,
                  value: picked.model,
                  "data-projects-thread-model": "",
                  "data-projects-thread-model-count": String(options.length - 1),
                  onChange: (/** @type {any} */ event) => {
                    var next = String(event.target.value || "");
                    setPicked((/** @type {any} */ prev) => {
                      var allowed = effortByModel[next] || [];
                      var effort =
                        prev.effort === "" || allowed.indexOf(prev.effort) >= 0 ? prev.effort : "";
                      return { model: next, effort: effort };
                    });
                  },
                },
                options.map((/** @type {any} */ option) =>
                  h(
                    "option",
                    { key: option.value || "inherit", value: option.value },
                    option.label,
                  ),
                ),
              ),
            ),
            h(
              "label",
              {
                style: {
                  ...rowGap6,
                  fontSize: "12px",
                  color: T.dim,
                },
              },
              h("span", null, text(t, "b3.effort")),
              h(
                "select",
                {
                  style: styles.input,
                  value: picked.effort,
                  "data-projects-thread-effort": "",
                  "data-projects-thread-effort-count": String(effortChoices.length),
                  onChange: (/** @type {any} */ event) => {
                    var next = String(event.target.value || "");
                    setPicked((/** @type {any} */ prev) => ({ ...prev, effort: next }));
                  },
                },
                [""]
                  .concat(effortChoices)
                  .map((/** @type {string} */ value) =>
                    h(
                      "option",
                      { key: value || "inherit", value: value },
                      value || text(t, "b3.modelInherit"),
                    ),
                  ),
              ),
            ),
            // 下拉自身就是可写路径；按钮把当前选择写给宿主，并回读宿主值（不是回写旧 props）。
            h(
              "div",
              { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
              h(
                "button",
                {
                  type: "button",
                  style: styles.secondaryButton,
                  "data-projects-thread-defaults-save": "",
                  onClick: saveDefaults,
                },
                text(t, "b3.modelSave"),
              ),
              h(
                "button",
                {
                  type: "button",
                  style: styles.secondaryButton,
                  "data-projects-recent-sessions": "",
                  onClick: loadSessions,
                },
                text(t, "b3.sessionsLoad"),
              ),
            ),
            // 模型目录不可用（无凭据部署）时的**可写兜底**：手填 provider|model / effort。
            // 默认收起（右栏值行应保持只读观感）；点「手填」才展开，保存写的就是这里看到的值。
            h(
              "button",
              {
                type: "button",
                style: { ...styles.secondaryButton, alignSelf: "flex-start" },
                "data-projects-thread-manual-toggle": "",
                "aria-expanded": view.manualOpen ? "true" : "false",
                onClick: () =>
                  setView((/** @type {any} */ prev) => ({ ...prev, manualOpen: !prev.manualOpen })),
              },
              text(t, "b3.modelManualToggle"),
            ),
            view.manualOpen
              ? h(
                  "div",
                  { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
                  h("input", {
                    type: "text",
                    style: { ...styles.input, width: "170px" },
                    value: picked.model,
                    placeholder: text(t, "b3.modelManual"),
                    "data-projects-thread-model-manual": "",
                    onChange: (/** @type {any} */ event) =>
                      setPicked((/** @type {any} */ prev) => ({
                        ...prev,
                        model: String(event.target.value || ""),
                      })),
                  }),
                  h("input", {
                    type: "text",
                    style: { ...styles.input, width: "120px" },
                    value: picked.effort,
                    placeholder: text(t, "b3.effortManual"),
                    "data-projects-thread-effort-manual": "",
                    onChange: (/** @type {any} */ event) =>
                      setPicked((/** @type {any} */ prev) => ({
                        ...prev,
                        effort: String(event.target.value || ""),
                      })),
                  }),
                  h("span", { style: styles.meta }, text(t, "b3.modelManualHint")),
                )
              : null,
          ),
          // F3：从会话开线程
          view.sessions
            ? h(
                "div",
                {
                  style: paneStyle("general", {
                    display: "flex",
                    flexDirection: "column",
                    gap: "4px",
                  }),
                  "data-projects-recent-list": "",
                },
                view.sessions.length === 0
                  ? h("span", { style: styles.meta }, text(t, "b3.sessionsEmpty"))
                  : view.sessions.slice(0, 5).map((/** @type {any} */ session) => {
                      var attached = session.attached === true;
                      return h(
                        "div",
                        {
                          key: session.sessionId,
                          style: { display: "flex", gap: "6px", alignItems: "center", minWidth: 0 },
                          "data-projects-recent-session": session.sessionId,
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
                          String(session.title || session.sessionId).slice(0, 60),
                        ),
                        h(
                          "button",
                          {
                            type: "button",
                            style: styles.secondaryButton,
                            disabled: attached,
                            "data-projects-attach-session": session.sessionId,
                            onClick: () => {
                              attach(String(session.sessionId));
                            },
                          },
                          text(t, "b3.sessionsAttach"),
                        ),
                      );
                    }),
              )
            : null,
          view.message !== ""
            ? h(
                "div",
                { style: { color: T.dim, fontSize: "11.5px" }, "data-projects-b3-message": "" },
                view.message,
              )
            : null,
        );
      }
      return B3ContextCard;
    };
  },
});
