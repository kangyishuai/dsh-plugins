// @ts-check
// client 半的**顾问设置分节**（chunk）：设置页里 advisor 的完整配置表单（模型/路由/预算/追踪等）。
//
// 为什么独立成文件（ADR 0030 Stage 5a，跨插件推广）：`AdvisorSettings` 是 advisor client 里最大的一块
// （2,054 行，占原文件 39%），依赖全是 props 与模块级工具，按「工厂 + 依赖注入」搬离主文件。
//
//   deps：模块级常量与纯函数（由 client.js 注入，见其调用点）
//   组件本身仍以 props 取 api / t，hooks 归属宿主组件（调用方用 `h(wrapper, props)` 同款写法）
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-advisor/client.advisor-settings.js",
  factory() {
    /**
     * @param {Record<string, any>} deps 模块级常量与工具（见 client.js 的调用点）
     * @returns {Function} React 组件
     */
    return function createAdvisorSettings(deps) {
      var React = deps.React;
      var h = deps.h;
      var SETTINGS_ADVANCED_FIELDS = deps.SETTINGS_ADVANCED_FIELDS;
      var SETTINGS_DEFAULTS = deps.SETTINGS_DEFAULTS;
      var SETTINGS_INT_FIELDS = deps.SETTINGS_INT_FIELDS;
      var SETTINGS_LIMITS = deps.SETTINGS_LIMITS;
      var SETTINGS_MODES = deps.SETTINGS_MODES;
      var SETTINGS_MONEY_FIELDS = deps.SETTINGS_MONEY_FIELDS;
      var SETTINGS_POST_ANSWER = deps.SETTINGS_POST_ANSWER;
      var SETTINGS_SAVE_TIMING = deps.SETTINGS_SAVE_TIMING;
      var SETTINGS_SCOPES = deps.SETTINGS_SCOPES;
      var SETTINGS_TRACE_PROMPT = deps.SETTINGS_TRACE_PROMPT;
      var SETTINGS_UNLIMITED_FIELDS = deps.SETTINGS_UNLIMITED_FIELDS;
      var asString = deps.asString;
      var clampFloat = deps.clampFloat;
      var clampInt = deps.clampInt;
      var clampMoney = deps.clampMoney;
      var convertCurrency = deps.convertCurrency;
      var currencyOf = deps.currencyOf;
      var diffSettings = deps.diffSettings;
      var effectiveState = deps.effectiveState;
      var formatCount = deps.formatCount;
      var formatMoney = deps.formatMoney;
      var formatMoneyInput = deps.formatMoneyInput;
      var fromUsd = deps.fromUsd;
      var interpretUpdate = deps.interpretUpdate;
      var normalizeDoctor = deps.normalizeDoctor;
      var normalizeModelInfo = deps.normalizeModelInfo;
      var normalizeModels = deps.normalizeModels;
      var normalizeOptions = deps.normalizeOptions;
      var normalizePreview = deps.normalizePreview;
      var normalizeSettingsView = deps.normalizeSettingsView;
      var normalizeStringList = deps.normalizeStringList;
      var settingsUiState = deps.settingsUiState;
      var tOf = deps.tOf;
      var buildAdvisorFields = deps.buildAdvisorFields;

      /** @param {any} props */
      function AdvisorSettings(props) {
        const api = props.api;
        const t = tOf(props);
        let sessionId = "";
        if (typeof props.sessionId === "string") sessionId = props.sessionId;
        else if (
          props.session !== null &&
          props.session !== undefined &&
          typeof props.session.sessionId === "string"
        ) {
          sessionId = props.session.sessionId;
        }

        const loadState = React.useState("loading");
        const load = loadState[0];
        const setLoad = loadState[1];
        const snapState = React.useState(/** @type {any} */ (null));
        const snap = snapState[0];
        const setSnap = snapState[1];
        const draftState = React.useState(/** @type {any} */ (null));
        const draft = draftState[0];
        const setDraft = draftState[1];
        const textsState = React.useState(/** @type {Record<string, string>} */ ({}));
        const texts = textsState[0];
        const setTexts = textsState[1];
        const modelsState = React.useState(/** @type {any[] | null} */ (null));
        const models = modelsState[0];
        const setModels = modelsState[1];
        const infoState = React.useState({ state: "idle", efforts: [], defaultEffort: "" });
        const info = infoState[0];
        const setInfo = infoState[1];
        const doctorState = React.useState(/** @type {any[] | null} */ (null));
        const doctor = doctorState[0];
        const setDoctor = doctorState[1];
        const errorState = React.useState(/** @type {any} */ (null));
        const error = errorState[0];
        const setError = errorState[1];
        const noticeState = React.useState("");
        const notice = noticeState[0];
        const setNotice = noticeState[1];
        const busyState = React.useState("");
        const busy = busyState[0];
        const setBusy = busyState[1];
        /**
         * 保存状态（[plugin-conventions §7.2.6]）：saved 是 2.5s 短暂态，之后回落 clean
         * （仍显示「· 已保存」）；error 一直留到下一次保存成功。详细原因由错误横幅给。
         */
        const saveStatusState = React.useState("clean");
        const saveStatus = saveStatusState[0];
        const setSaveStatus = saveStatusState[1];
        const saveTimer = React.useRef(/** @type {any} */ (null));
        React.useEffect(
          () => () => {
            if (saveTimer.current !== null) clearTimeout(saveTimer.current);
          },
          [],
        );
        /** 「预览会发什么」的返回正文；空串表示还没预览。 */
        const previewState = React.useState("");
        const previewText = previewState[0];
        const setPreviewText = previewState[1];
        const previewOpenState = React.useState(false);
        const previewOpen = previewOpenState[0];
        const setPreviewOpen = previewOpenState[1];
        /** 高级设置默认折叠；状态与诊断再单独一层。 */
        /**
         * 折叠/帮助状态用模块级缓存做初值，组件重挂载时不会把已展开的高级区收起。
         * @param {string} key
         * @param {any} initial
         * @returns {[any, (next: any) => void]}
         */
        function useUiState(key, initial) {
          const state = React.useState(
            settingsUiState[key] === undefined ? initial : settingsUiState[key],
          );
          const value = state[0];
          const setValue = state[1];
          const set = React.useCallback(
            function update(/** @type {any} */ next) {
              setValue(function apply(/** @type {any} */ prev) {
                const resolved = typeof next === "function" ? next(prev) : next;
                settingsUiState[key] = resolved;
                return resolved;
              });
            },
            [key],
          );
          return [value, set];
        }

        // 「更多设置」默认收起：首屏只留模式/路由/预算三行。
        const moreState = useUiState("more", false);
        const moreOpen = moreState[0];
        const setMoreOpen = moreState[1];
        const advancedState = useUiState("advanced", false);
        const advancedOpen = advancedState[0];
        const setAdvancedOpen = advancedState[1];
        const statusState = useUiState("status", false);
        const statusOpen = statusState[0];
        const setStatusOpen = statusState[1];
        /** off 时也可以显式展开配置；默认收起。 */
        const offExpandState = useUiState("off", false);
        const offExpanded = offExpandState[0];
        const setOffExpanded = offExpandState[1];
        /** 同一时间只展开一个字段的说明。 */
        const helpState = useUiState("help", "");
        const openHelp = helpState[0];
        const setOpenHelp = helpState[1];
        /** provider/model 切换可能并发：只接受最后一次请求的返回。 */
        const modelsSeq = React.useRef(0);
        const infoSeq = React.useRef(0);

        /**
         * 把 api 调用折算成 Promise：同步抛错也走失败分支（失败路径统一 undefined）。
         * @param {any} fn
         * @param {...any} args
         * @returns {Promise<any>}
         */
        function invoke(fn, ...args) {
          try {
            return Promise.resolve(fn.apply(null, args));
          } catch (_error) {
            return Promise.resolve(undefined);
          }
        }

        /**
         * 只清掉与本次成功调用同源的内联错误（别的错误继续显示）。
         * @param {string} source
         */
        function clearErrorFor(source) {
          setError(function clearMatching(/** @type {any} */ prev) {
            if (prev === null || typeof prev !== "object") return prev;
            return prev.retry === source ? null : prev;
          });
        }

        /**
         * 数值字段 → 文本；temperature 的空串表示「不传」。
         * @param {any} settings
         * @returns {Record<string, string>}
         */
        function textsOf(settings) {
          /** @type {Record<string, string>} */
          const out = {};
          for (let index = 0; index < SETTINGS_INT_FIELDS.length; index += 1) {
            const key = SETTINGS_INT_FIELDS[index];
            out[key] = String(settings[key]);
          }
          for (const key of Object.keys(SETTINGS_MONEY_FIELDS)) {
            out[key] = formatMoneyInput(settings[key], SETTINGS_MONEY_FIELDS[key]);
          }
          out.temperature = settings.temperature === null ? "" : String(settings.temperature);
          out.allowedModels = normalizeStringList(settings.allowedModels).join(", ");
          return out;
        }

        /**
         * 「逗号分隔」的白名单文本 → 数组：trim、去重、去空（半角/全角逗号都认）。
         * @param {string} text
         * @param {string[]} fallback 文本不可用时的当前值
         * @returns {string[]}
         */
        function parseAllowedModels(text, fallback) {
          if (typeof text !== "string") return normalizeStringList(fallback);
          const parts = text.split(/[,，]/);
          /** @type {string[]} */
          const out = [];
          for (let index = 0; index < parts.length; index += 1) {
            const value = parts[index].trim();
            if (value === "" || out.indexOf(value) >= 0) continue;
            out.push(value);
            if (out.length >= 50) break;
          }
          return out;
        }

        /**
         * 拉某 provider 的模型清单；失败只显示内联错误（保留手填入口）。
         * @param {string} provider
         */
        function loadModelsFor(provider) {
          modelsSeq.current += 1;
          const seq = modelsSeq.current;
          if (provider === "" || !api || typeof api.models !== "function") {
            setModels([]);
            return;
          }
          setModels(null);
          invoke(api.models, provider).then(
            function onModels(raw) {
              if (seq !== modelsSeq.current) return;
              const list = normalizeModels(raw);
              if (list === null) {
                setModels([]);
                setError({
                  text:
                    raw === undefined
                      ? t("settings.error.unreachable")
                      : t("settings.error.models"),
                  retry: "models",
                });
                return;
              }
              setModels(list);
              clearErrorFor("models");
            },
            function onModelsFailed() {
              if (seq !== modelsSeq.current) return;
              setModels([]);
              setError({ text: t("settings.error.unreachable"), retry: "models" });
            },
          );
        }

        /**
         * 拉某模型的思考档；拿不到 efforts 时只保留「自动」。
         * @param {string} provider
         * @param {string} model
         */
        function loadInfoFor(provider, model) {
          infoSeq.current += 1;
          const seq = infoSeq.current;
          if (provider === "" || model === "" || !api || typeof api.modelInfo !== "function") {
            setInfo({ state: "idle", efforts: [], defaultEffort: "" });
            return;
          }
          setInfo({ state: "loading", efforts: [], defaultEffort: "" });
          invoke(api.modelInfo, provider, model).then(
            function onModelInfo(raw) {
              if (seq !== infoSeq.current) return;
              const value = normalizeModelInfo(raw);
              if (value === null) {
                setInfo({ state: "error", efforts: [], defaultEffort: "" });
                setError({
                  text:
                    raw === undefined
                      ? t("settings.error.unreachable")
                      : t("settings.error.modelInfo"),
                  retry: "modelInfo",
                });
                return;
              }
              setInfo({
                state: value.efforts.length > 0 ? "ready" : "empty",
                efforts: value.efforts,
                defaultEffort: value.defaultEffort,
              });
              clearErrorFor("modelInfo");
            },
            function onModelInfoFailed() {
              if (seq !== infoSeq.current) return;
              setInfo({ state: "error", efforts: [], defaultEffort: "" });
              setError({ text: t("settings.error.unreachable"), retry: "modelInfo" });
            },
          );
        }

        const refresh = React.useCallback(
          function refreshFromHost() {
            if (!api || typeof api.options !== "function") {
              setLoad("error");
              setError({ text: t("settings.error.unreachable"), retry: "load" });
              return;
            }
            setLoad("loading");
            setBusy("load");
            setError(null);
            setNotice("");
            invoke(api.options, sessionId).then(
              function onOptions(raw) {
                setBusy("");
                const data = normalizeOptions(raw);
                if (data === null) {
                  setLoad("error");
                  setError({
                    text:
                      raw === undefined
                        ? t("settings.error.unreachable")
                        : t("settings.error.malformed"),
                    retry: "load",
                  });
                  return;
                }
                setSnap(data);
                setDraft(data.settings);
                setTexts(textsOf(data.settings));
                setModels(null);
                setInfo({ state: "idle", efforts: [], defaultEffort: "" });
                setDoctor(null);
                setPreviewText("");
                setPreviewOpen(false);
                setLoad("ready");
                if (data.settings.provider !== "") {
                  loadModelsFor(data.settings.provider);
                  if (data.settings.model !== "") {
                    loadInfoFor(data.settings.provider, data.settings.model);
                  }
                }
              },
              function onOptionsFailed() {
                setBusy("");
                setLoad("error");
                setError({ text: t("settings.error.unreachable"), retry: "load" });
              },
            );
          },
          [api, sessionId],
        );

        React.useEffect(
          function loadOnMount() {
            refresh();
          },
          [refresh],
        );

        /**
         * 把数字文本夹回 draft（空值保持原值；temperature 空 = null）。
         * @param {any} source
         * @returns {any}
         */
        function commitNumbers(source) {
          const next = Object.assign({}, source);
          for (let index = 0; index < SETTINGS_INT_FIELDS.length; index += 1) {
            const key = SETTINGS_INT_FIELDS[index];
            const raw = texts[key];
            if (typeof raw !== "string") continue;
            const text = raw.trim();
            if (text === "") continue;
            next[key] = clampInt(text, next[key], SETTINGS_LIMITS[key][0], SETTINGS_LIMITS[key][1]);
          }
          for (const key of Object.keys(SETTINGS_MONEY_FIELDS)) {
            const raw = texts[key];
            if (typeof raw !== "string") continue;
            const text = raw.trim();
            if (text === "") continue;
            next[key] = clampMoney(
              text,
              next[key],
              SETTINGS_LIMITS[key][0],
              SETTINGS_LIMITS[key][1],
              SETTINGS_MONEY_FIELDS[key],
            );
          }
          if (typeof texts.temperature === "string") {
            const tempText = texts.temperature.trim();
            next.temperature = tempText === "" ? null : clampFloat(tempText, null, 0, 2);
          }
          return next;
        }

        /**
         * 单个数字输入失焦时夹紧并回写规范文本。
         * @param {string} key
         */
        function commitOne(key) {
          if (!draft) return;
          const raw = texts[key];
          if (typeof raw !== "string") return;
          const text = raw.trim();
          if (key === "temperature") {
            const temperature = text === "" ? null : clampFloat(text, null, 0, 2);
            setDraft(Object.assign({}, draft, { temperature: temperature }));
            setTexts(
              Object.assign({}, texts, {
                temperature: temperature === null ? "" : String(temperature),
              }),
            );
            return;
          }
          const limit = SETTINGS_LIMITS[key];
          const digits = SETTINGS_MONEY_FIELDS[key];
          if (text === "") {
            const restored =
              digits === undefined ? String(draft[key]) : formatMoneyInput(draft[key], digits);
            setTexts(Object.assign({}, texts, { [key]: restored }));
            return;
          }
          const value =
            digits === undefined
              ? clampInt(text, draft[key], limit[0], limit[1])
              : clampMoney(text, draft[key], limit[0], limit[1], digits);
          setDraft(Object.assign({}, draft, { [key]: value }));
          setTexts(
            Object.assign({}, texts, {
              [key]: digits === undefined ? String(value) : formatMoneyInput(value, digits),
            }),
          );
        }

        /** 保存：只发改过的字段，成功后用返回值刷新本地状态。 */
        function save() {
          if (!draft || !snap) return;
          const committed = commitNumbers(draft);
          committed.allowedModels = parseAllowedModels(
            texts.allowedModels,
            committed.allowedModels,
          );
          setDraft(committed);
          setTexts(textsOf(committed));
          const patch = diffSettings(snap.settings, committed);
          if (Object.keys(patch).length === 0) {
            setError(null);
            setNotice(t("settings.noChanges"));
            return;
          }
          if (!api || typeof api.updateSettings !== "function") {
            setError({ text: t("settings.error.unreachable"), retry: "save" });
            setSaveStatus("error");
            return;
          }
          setBusy("save");
          setError(null);
          setNotice("");
          setSaveStatus("saving");
          invoke(api.updateSettings, patch).then(
            function onSaved(raw) {
              setBusy("");
              const outcome = interpretUpdate(raw);
              if (!outcome.ok) {
                let message;
                if (outcome.message !== "") {
                  message = t("settings.error.saveHost").replace("{message}", outcome.message);
                } else {
                  message =
                    raw === undefined ? t("settings.error.unreachable") : t("settings.error.save");
                }
                setError({ text: message, retry: "save" });
                setSaveStatus("error");
                return;
              }
              const settings = normalizeSettingsView(
                outcome.settings === null ? committed : outcome.settings,
              );
              // 价格来源/缓存未计价提示要跟着刚保存的设置走，不必等下一次手动重新加载。
              const cacheSource =
                settings.priceCacheReadPerMTok > 0 || settings.priceCacheWritePerMTok > 0
                  ? "settings"
                  : "none";
              setSnap(
                Object.assign({}, snap, {
                  settings: settings,
                  price: Object.assign({}, snap.price, { cacheSource: cacheSource }),
                }),
              );
              setDraft(settings);
              setTexts(textsOf(settings));
              // 「已保存」只由统一状态行说一次（§7.2.6 / §7.6.3），不再重复 notice/toast。
              setNotice("");
              setSaveStatus("saved");
              if (saveTimer.current !== null) clearTimeout(saveTimer.current);
              saveTimer.current = setTimeout(() => {
                saveTimer.current = null;
                setSaveStatus("clean");
              }, SETTINGS_SAVE_TIMING.resetMs);
              clearErrorFor("save");
            },
            function onSaveFailed() {
              setBusy("");
              setError({ text: t("settings.error.unreachable"), retry: "save" });
              setSaveStatus("error");
            },
          );
        }

        /** 诊断：逐条渲染 ✅/⚠️/❌ + message。 */
        function runDoctor() {
          if (!api || typeof api.doctor !== "function") {
            setError({ text: t("settings.error.unreachable"), retry: "doctor" });
            return;
          }
          setBusy("doctor");
          setError(null);
          invoke(api.doctor, sessionId).then(
            function onDoctor(raw) {
              setBusy("");
              const checks = normalizeDoctor(raw);
              if (checks === null) {
                setDoctor([]);
                setError({
                  text:
                    raw === undefined
                      ? t("settings.error.unreachable")
                      : t("settings.error.doctor"),
                  retry: "doctor",
                });
                return;
              }
              setDoctor(checks);
              clearErrorFor("doctor");
            },
            function onDoctorFailed() {
              setBusy("");
              setError({ text: t("settings.error.unreachable"), retry: "doctor" });
            },
          );
        }

        /** 预览：把「这一次会发出去什么」拉回来（不发送）；失败只显示内联错误。 */
        function runPreview() {
          if (!api || typeof api.preview !== "function") {
            setError({ text: t("settings.error.unreachable"), retry: "preview" });
            return;
          }
          setBusy("preview");
          setError(null);
          invoke(api.preview, sessionId).then(
            function onPreview(raw) {
              setBusy("");
              const text = normalizePreview(raw);
              if (text === null) {
                setError({
                  text:
                    raw === undefined
                      ? t("settings.error.unreachable")
                      : t("settings.error.preview"),
                  retry: "preview",
                });
                return;
              }
              setPreviewText(text);
              setPreviewOpen(true);
              clearErrorFor("preview");
            },
            function onPreviewFailed() {
              setBusy("");
              setError({ text: t("settings.error.unreachable"), retry: "preview" });
            },
          );
        }

        /** 折叠 / 展开已拉回来的预览正文。 */
        function togglePreview() {
          setPreviewOpen(function flip(/** @type {boolean} */ prev) {
            return !prev;
          });
        }

        /**
         * 把当前 provider 加进 confirmedHosts（去重后整表写回）。
         * 成功后用返回值刷新本地 settings，既有草稿改动保留。
         */
        function confirmHost() {
          if (!draft || !snap) return;
          const provider = asString(draft.provider).trim();
          if (provider === "") return;
          const next = normalizeStringList(
            normalizeStringList(snap.settings.confirmedHosts).concat([provider]),
          );
          if (!api || typeof api.updateSettings !== "function") {
            setError({ text: t("settings.error.unreachable"), retry: "confirm" });
            return;
          }
          setBusy("confirm");
          setError(null);
          setNotice("");
          invoke(api.updateSettings, { confirmedHosts: next }).then(
            function onConfirmed(raw) {
              setBusy("");
              const outcome = interpretUpdate(raw);
              if (!outcome.ok) {
                let message;
                if (outcome.message !== "") {
                  message = t("settings.error.saveHost").replace("{message}", outcome.message);
                } else {
                  message =
                    raw === undefined
                      ? t("settings.error.unreachable")
                      : t("settings.error.confirm");
                }
                setError({ text: message, retry: "confirm" });
                return;
              }
              const settings = normalizeSettingsView(
                outcome.settings === null
                  ? Object.assign({}, snap.settings, { confirmedHosts: next })
                  : outcome.settings,
              );
              setSnap(Object.assign({}, snap, { settings: settings }));
              setDraft(Object.assign({}, draft, { confirmedHosts: settings.confirmedHosts }));
              const done = t("settings.confirm.done").replace("{provider}", provider);
              setNotice(done);
              clearErrorFor("confirm");
              if (api && typeof api.notify === "function") api.notify(done, "ok");
            },
            function onConfirmFailed() {
              setBusy("");
              setError({ text: t("settings.error.unreachable"), retry: "confirm" });
            },
          );
        }

        /** 白名单输入失焦：回写规范化文本（去重、逗号统一成「, 」）。 */
        function commitAllowedModels() {
          if (!draft) return;
          const list = parseAllowedModels(texts.allowedModels, draft.allowedModels);
          setDraft(Object.assign({}, draft, { allowedModels: list }));
          setTexts(function mergeAllowed(/** @type {any} */ prev) {
            return Object.assign({}, prev, { allowedModels: list.join(", ") });
          });
        }

        /** 重新拉 options（含当前设置、路由与账本摘要）。 */
        function reload() {
          setDoctor(null);
          setError(null);
          setNotice("");
          refresh();
        }

        /** 内联错误的「重试」：按错误来源重放对应 RPC。 */
        function retry() {
          const action = error !== null && typeof error.retry === "string" ? error.retry : "load";
          if (action === "models") {
            loadModelsFor(draft ? draft.provider : "");
            return;
          }
          if (action === "modelInfo" && draft) {
            loadInfoFor(draft.provider, draft.model);
            return;
          }
          if (action === "save") {
            save();
            return;
          }
          if (action === "doctor") {
            runDoctor();
            return;
          }
          if (action === "preview") {
            runPreview();
            return;
          }
          if (action === "confirm") {
            confirmHost();
            return;
          }
          refresh();
        }

        /** @param {string} provider */
        function chooseProvider(provider) {
          if (!draft || provider === draft.provider) return;
          setDraft(
            Object.assign({}, draft, { provider: provider, model: "", reasoningEffort: "" }),
          );
          setModels(null);
          setInfo({ state: "idle", efforts: [], defaultEffort: "" });
          setError(null);
          loadModelsFor(provider);
        }

        /** @param {string} model */
        function chooseModel(model) {
          if (!draft) return;
          setDraft(Object.assign({}, draft, { model: model, reasoningEffort: "" }));
          setError(null);
          if (model !== "" && draft.provider !== "") loadInfoFor(draft.provider, model);
          else setInfo({ state: "idle", efforts: [], defaultEffort: "" });
        }

        /** @param {string} effort */
        function chooseEffort(effort) {
          if (!draft) return;
          setDraft(Object.assign({}, draft, { reasoningEffort: effort }));
        }

        /** @param {string} mode */
        function chooseMode(mode) {
          if (!draft) return;
          setDraft(Object.assign({}, draft, { mode: mode }));
          // 切回 off 时回到紧凑态；切到其它模式时保持/展开基础设置。
          if (mode === "off") setOffExpanded(false);
        }

        /** @param {string} scope */
        function chooseScope(scope) {
          if (!draft) return;
          setDraft(Object.assign({}, draft, { privacyScope: scope }));
        }

        /** @param {string} value */
        function choosePostAnswer(value) {
          if (!draft) return;
          setDraft(
            Object.assign({}, draft, {
              postAnswer: SETTINGS_POST_ANSWER.indexOf(value) >= 0 ? value : "off",
            }),
          );
        }

        /** @param {string} value */
        function chooseTracePrompt(value) {
          if (!draft) return;
          setDraft(
            Object.assign({}, draft, {
              tracePrompt: SETTINGS_TRACE_PROMPT.indexOf(value) >= 0 ? value : "preview",
            }),
          );
        }

        /** 切换币种：按当前汇率折算金额，保持真实价值不变。 @param {string} value */
        function chooseCurrency(value) {
          if (!draft) return;
          const nextCurrency = currencyOf(value);
          if (nextCurrency === draft.currency) return;
          const next = convertCurrency(draft, nextCurrency);
          setDraft(next);
          setTexts(textsOf(next));
          setError(null);
          setNotice(
            t("settings.currency.converted")
              .replace("{currency}", nextCurrency)
              .replace("{rate}", String(next.usdToCny)),
          );
        }

        /** 金额字段的币种单位。 @returns {string} */
        function currencyLabel() {
          return draft !== null && draft.currency === "CNY"
            ? t("settings.unit.cny")
            : t("settings.unit.usd");
        }

        /** 单价的币种单位。 @returns {string} */
        function priceUnit() {
          return draft !== null && draft.currency === "CNY"
            ? t("settings.unit.cnyPerMTok")
            : t("settings.unit.usdPerMTok");
        }

        /** 币种一行。 @returns {any} */
        function currencyField() {
          return selectField(
            "currency",
            "settings.currency",
            ["USD", "CNY"],
            "settings.currency.",
            draft.currency,
            chooseCurrency,
            { hint: t("settings.currencyHint") },
          );
        }

        /**
         * @param {string} key
         * @param {boolean} on
         */
        function toggleFlag(key, on) {
          if (!draft) return;
          setDraft(Object.assign({}, draft, { [key]: on }));
        }

        /** 手填 model id：输入时只更新草稿，失焦时再拉思考档。 @param {string} value */
        function onModelText(value) {
          if (!draft) return;
          setDraft(Object.assign({}, draft, { model: value, reasoningEffort: "" }));
          setInfo({ state: "idle", efforts: [], defaultEffort: "" });
        }

        /** 内联错误 + 重试；没有错误时返回 null。 @returns {any} */
        function errorBanner() {
          if (error === null || typeof error.text !== "string" || error.text === "") return null;
          return h(
            "div",
            { className: "dsh-advisor-error", role: "alert", "data-advisor-error": "" },
            [
              h("span", { className: "dsh-advisor-error-text", key: "text" }, error.text),
              h(
                "button",
                { className: "dsh-advisor-btn", key: "retry", type: "button", onClick: retry },
                t("settings.retry"),
              ),
            ],
          );
        }

        /**
         * @param {string} titleKey
         * @param {any[]} children
         * @param {string} key
         * @returns {any}
         */
        // ADR 0030 Stage 5b：字段原语搬进 client.advisor-fields.js（buildAdvisorFields）
        /** @type {Record<string, any>} */
        const fieldsEnv = {
          chooseEffort,
          chooseModel,
          chooseProvider,
          commitAllowedModels,
          commitOne,
          draft,
          errorBanner,
          info,
          load,
          loadInfoFor,
          models,
          onModelText,
          openHelp,
          setOpenHelp,
          setTexts,
          SETTINGS_DEFAULTS,
          SETTINGS_LIMITS,
          SETTINGS_MONEY_FIELDS,
          SETTINGS_UNLIMITED_FIELDS,
          snap,
          t,
          texts,
          toggleFlag,
        };
        const {
          group,
          subgroup,
          numberField,
          temperatureField,
          switchField,
          selectField,
          allowedModelsField,
          providerField,
          modelField,
          effortField,
        } = buildAdvisorFields(fieldsEnv);

        // 初次加载 / 重载：还没有可用快照时只渲染标题与加载态，避免半张卡片。
        if (snap === null || draft === null) {
          const body =
            load === "error"
              ? errorBanner()
              : h("div", { className: "dsh-advisor-note", key: "loading" }, t("settings.loading"));
          return h(
            "div",
            {
              "aria-label": t("settings.aria"),
              className: "dsh-advisor-settings",
              "data-advisor-settings": "",
              role: "group",
            },
            [
              h("div", { className: "dsh-advisor-head", key: "head" }, [
                h("div", { className: "dsh-advisor-title", key: "title" }, t("settings.title")),
                h("div", { className: "dsh-advisor-desc", key: "desc" }, t("settings.desc")),
              ]),
              body,
            ],
          );
        }

        function isDirty() {
          if (snap === null || draft === null) return false;
          return Object.keys(diffSettings(snap.settings, draft)).length > 0;
        }

        /**
         * 数组按内容比较、浮点按 epsilon 比较；其余用严格相等。
         * @param {any} a
         * @param {any} b
         * @returns {boolean}
         */
        function valuesEqual(a, b) {
          if (Array.isArray(a) || Array.isArray(b)) {
            return normalizeStringList(a).join("\u0000") === normalizeStringList(b).join("\u0000");
          }
          if (a === null || a === undefined) return b === null || b === undefined;
          if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 1e-9;
          return a === b;
        }

        /** 高级区里与默认值不同的项数；用于折叠标题徽标。 @returns {number} */
        function advancedChangedCount() {
          if (draft === null) return 0;
          let count = 0;
          for (let index = 0; index < SETTINGS_ADVANCED_FIELDS.length; index += 1) {
            const key = SETTINGS_ADVANCED_FIELDS[index];
            if (valuesEqual(draft[key], SETTINGS_DEFAULTS[key]) === false) count += 1;
          }
          return count;
        }

        /** 恢复高级字段默认值；不动模式、路由、隐私这些基础字段。 */
        function resetAdvanced() {
          if (draft === null) return;
          const next = Object.assign({}, draft);
          for (let index = 0; index < SETTINGS_ADVANCED_FIELDS.length; index += 1) {
            const key = SETTINGS_ADVANCED_FIELDS[index];
            const fallback = SETTINGS_DEFAULTS[key];
            next[key] = Array.isArray(fallback) ? fallback.slice() : fallback;
          }
          setDraft(next);
          setTexts(textsOf(next));
          setError(null);
          setNotice(t("settings.advanced.resetDone"));
        }

        /** 复制设置文件路径；剪贴板不可用时只提示手动复制。 */
        function copySettingsPath() {
          const path =
            snap !== null && typeof snap.settingsPath === "string" ? snap.settingsPath : "";
          if (path === "") {
            setNotice(t("settings.advanced.pathUnknown"));
            return;
          }
          try {
            if (
              typeof navigator !== "undefined" &&
              navigator.clipboard &&
              typeof navigator.clipboard.writeText === "function"
            ) {
              navigator.clipboard.writeText(path).then(
                function onCopied() {
                  setNotice(t("settings.advanced.copied"));
                },
                function onCopyFailed() {
                  setNotice(t("settings.advanced.copyFailed"));
                },
              );
              return;
            }
          } catch (_error) {
            /* 落回手动复制提示 */
          }
          setNotice(t("settings.advanced.copyFailed"));
        }

        /**
         * 一个可折叠区块：高级设置、状态与诊断共用。
         * @param {string} key
         * @param {string} title
         * @param {string} badge
         * @param {any[]} children
         * @param {boolean} isOpen
         * @param {() => void} onToggle
         * @returns {any}
         */
        function disclosure(key, title, badge, children, isOpen, onToggle) {
          return h(
            "section",
            { className: "dsh-advisor-disclosure", "data-advisor-disclosure": key, key: key },
            [
              h(
                "button",
                {
                  "aria-expanded": isOpen ? "true" : "false",
                  className: "dsh-advisor-disclosure-toggle",
                  "data-advisor-disclosure-toggle": key,
                  key: "toggle",
                  onClick: onToggle,
                  type: "button",
                },
                [
                  h("span", { className: "dsh-advisor-caret", key: "caret" }, isOpen ? "▾" : "▸"),
                  h("span", { className: "dsh-advisor-disclosure-title", key: "title" }, title),
                  badge === ""
                    ? null
                    : h("span", { className: "dsh-advisor-badge", key: "badge" }, badge),
                ],
              ),
              isOpen
                ? h("div", { className: "dsh-advisor-disclosure-body", key: "body" }, children)
                : null,
            ],
          );
        }

        /** off 时的紧凑卡片：只解释状态、给配置入口，不铺开任何设置。 @returns {any} */
        function offNotice() {
          const configured = draft.provider !== "" && draft.model !== "";
          return h("div", { className: "dsh-advisor-off", "data-advisor-off": "", key: "off" }, [
            h("div", { className: "dsh-advisor-off-title", key: "title" }, t("settings.off.title")),
            h(
              "div",
              { className: "dsh-advisor-note", key: "state" },
              configured
                ? t("settings.off.configured")
                    .replace("{provider}", draft.provider)
                    .replace("{model}", draft.model)
                : t("settings.off.unconfigured"),
            ),
            h("div", { className: "dsh-advisor-actions", key: "actions" }, [
              h(
                "button",
                {
                  className: "dsh-advisor-btn",
                  "data-advisor-configure": "",
                  key: "configure",
                  onClick: function toggleOffForm() {
                    setOffExpanded(!offExpanded);
                  },
                  type: "button",
                },
                offExpanded ? t("settings.off.collapse") : t("settings.off.configure"),
              ),
            ]),
          ]);
        }

        /**
         * 保存动作条：固定在分节底部（§7.2.5），无改动时保存 disabled；右侧永远有一行
         * 保存状态（§7.2.6）：clean「· 已保存」/ dirty「有未保存更改」/ saving / saved / error。
         * @param {boolean} dirty
         * @returns {any}
         */
        function actionBar(dirty) {
          const statusState =
            busy === "save"
              ? "saving"
              : saveStatus === "error" || (error !== null && error.retry === "save")
                ? "error"
                : dirty
                  ? "dirty"
                  : saveStatus === "saved"
                    ? "saved"
                    : "clean";
          const statusText =
            statusState === "saving"
              ? t("settings.saving")
              : statusState === "error"
                ? error !== null && typeof error.text === "string" && error.text !== ""
                  ? error.text
                  : t("settings.error.save")
                : statusState === "dirty"
                  ? t("settings.dirty")
                  : statusState === "saved"
                    ? t("settings.saved")
                    : `· ${t("settings.saved")}`;
          return h("div", { className: "dsh-advisor-actions", key: "actions" }, [
            h(
              "button",
              {
                className: "dsh-advisor-btn dsh-advisor-btn--primary",
                "data-advisor-save": "",
                "data-advisor-settings-save": "",
                disabled: busy === "save" || busy === "load" || dirty !== true,
                key: "save",
                onClick: save,
                type: "button",
              },
              busy === "save" ? t("settings.saving") : t("settings.save"),
            ),
            h(
              "button",
              {
                className: "dsh-advisor-btn",
                "data-advisor-reload": "",
                disabled: busy === "load",
                key: "reload",
                onClick: reload,
                type: "button",
              },
              t("settings.reload"),
            ),
            h(
              "span",
              {
                // 旧锚点 `data-advisor-dirty` 保留（§7.8「新锚点附加、不删旧锚点」），
                // 语义不变：只有 dirty 时存在；同时挂新锚点与新 class 供 §7.2.6 使用。
                className:
                  statusState === "dirty"
                    ? "dsh-advisor-save-status dsh-advisor-dirty"
                    : "dsh-advisor-save-status",
                "data-advisor-settings-status": statusState,
                "data-advisor-dirty": statusState === "dirty" ? "" : undefined,
                "data-state": statusState,
                key: "status",
                role: "status",
                "aria-live": "polite",
              },
              statusText,
            ),
          ]);
        }

        const sep = t("settings.status.sep");
        const totals = snap.totals;
        const priced = snap.price.source !== "none" || snap.price.cacheSource !== "none";
        const cacheTotal =
          (Number(totals.cacheReadTokens) || 0) + (Number(totals.cacheWriteTokens) || 0);
        const cacheUnpriced = cacheTotal > 0 && snap.price.cacheSource === "none";
        const lastText =
          snap.last === null
            ? t("settings.status.none")
            : snap.last.status + (snap.last.code === "" ? "" : ` · ${snap.last.code}`);
        const summaryLines = [
          t("settings.status.calls").replace("{count}", formatCount(totals.calls)),
          t("settings.status.tokens")
            .replace("{input}", formatCount(totals.inputTokens))
            .replace("{output}", formatCount(totals.outputTokens)),
          ...(cacheTotal > 0
            ? [
                t("settings.status.cache")
                  .replace("{read}", formatCount(totals.cacheReadTokens))
                  .replace("{write}", formatCount(totals.cacheWriteTokens)),
              ]
            : []),
          ...(cacheUnpriced ? [t("settings.status.cacheUnpriced")] : []),
          t("settings.status.cost") +
            sep +
            (priced
              ? `≈${formatMoney(
                  fromUsd(totals.costUsd, snap.settings.currency, snap.settings.usdToCny),
                  snap.settings.currency,
                  4,
                )}`
              : t("settings.status.costUnset")),
          t("settings.status.last") + sep + lastText,
          t("settings.status.skip") +
            sep +
            (snap.lastSkip === "" ? t("settings.status.none") : snap.lastSkip),
        ];

        let doctorNode = null;
        if (doctor !== null) {
          if (doctor.length === 0) {
            doctorNode = h(
              "div",
              { className: "dsh-advisor-note", key: "doctorEmpty" },
              t("settings.doctor.empty"),
            );
          } else {
            doctorNode = h(
              "div",
              { className: "dsh-advisor-checklist", "data-advisor-doctor": "", key: "doctorList" },
              doctor.map(
                function renderCheck(/** @type {any} */ check, /** @type {number} */ index) {
                  const mark =
                    check.status === "pass" ? "✅" : check.status === "warn" ? "⚠️" : "❌";
                  return h(
                    "div",
                    {
                      className: "dsh-advisor-check",
                      "data-status": check.status,
                      key: `check-${index}`,
                    },
                    `${mark} ${check.message}`,
                  );
                },
              ),
            );
          }
        }

        const priceSourceText = t(`settings.budget.priceSource.${snap.price.source}`);
        const cachePriceSourceText =
          t("settings.budget.cachePriceSource") +
          sep +
          t(`settings.budget.cachePriceSource.${snap.price.cacheSource}`);
        const poolLine = t("settings.budget.poolLine")
          .replace("{calls}", formatCount(snap.pool.calls))
          .replace(
            "{cost}",
            formatMoney(
              fromUsd(snap.pool.costUsd, snap.settings.currency, snap.settings.usdToCny),
              snap.settings.currency,
              4,
            ),
          );

        // 基础设置：只放开启前必须做的决定，以及每日预算与发送范围。
        const basicBody = [
          subgroup("settings.group.model", [providerField(), modelField(), effortField()], "model"),
          subgroup(
            "settings.group.spend",
            [
              currencyField(),
              numberField("maxCostPerDay", "settings.budget.maxCostPerDay", {
                hint: t("settings.basic.budgetHint"),
                unit: currencyLabel(),
              }),
            ],
            "spend",
          ),
          subgroup(
            "settings.group.privacy",
            [
              selectField(
                "scope",
                "settings.scope",
                SETTINGS_SCOPES,
                "settings.scope.",
                draft.privacyScope,
                chooseScope,
                { hint: t(`settings.scope.${draft.privacyScope}Hint`) },
              ),
              switchField("redact", "settings.privacy.redact", {
                hint: t("settings.privacy.redactHint"),
              }),
            ],
            "privacy",
          ),
        ];

        // 高级设置：调用限额、单价、生成参数、投递行为；默认折叠。
        const advancedBody = [
          h("div", { className: "dsh-advisor-note", key: "intro" }, t("settings.advanced.intro")),
          subgroup(
            "settings.group.limits",
            [
              h(
                "div",
                { className: "dsh-advisor-note", key: "dailyBudgetNote" },
                t("settings.advanced.dailyBudgetNote"),
              ),
              numberField("maxCallsPerTurn", "settings.budget.maxCallsPerTurn", {
                help: t("settings.help.calls"),
                unit: t("settings.unit.calls"),
              }),
              numberField("maxCallsPerSession", "settings.budget.maxCallsPerSession", {
                help: t("settings.help.calls"),
                unit: t("settings.unit.calls"),
              }),
              numberField("maxCallsPerHour", "settings.budget.maxCallsPerHour", {
                help: t("settings.help.calls"),
                unit: t("settings.unit.calls"),
              }),
              numberField("workspaceMaxCallsPerDay", "settings.budget.workspaceMaxCallsPerDay", {
                help: t("settings.budget.workspaceHint"),
                unit: t("settings.unit.calls"),
              }),
              numberField("workspaceMaxCostPerDay", "settings.budget.workspaceMaxCostPerDay", {
                help: t("settings.budget.workspaceHint"),
                unit: currencyLabel(),
              }),
              h(
                "div",
                { className: "dsh-advisor-readout", "data-advisor-pool": "", key: "pool" },
                poolLine,
              ),
            ],
            "limits",
          ),
          subgroup(
            "settings.group.money",
            [
              numberField("usdToCny", "settings.usdToCny", {
                help: t("settings.usdToCnyHint"),
                unit: t("settings.unit.cnyPerUsd"),
              }),
              numberField("priceInputPerMTok", "settings.budget.priceInputPerMTok", {
                help: t("settings.budget.priceHint"),
                unit: priceUnit(),
              }),
              numberField("priceOutputPerMTok", "settings.budget.priceOutputPerMTok", {
                help: t("settings.budget.priceHint"),
                unit: priceUnit(),
              }),
              numberField("priceCacheReadPerMTok", "settings.budget.priceCacheReadPerMTok", {
                help: t("settings.budget.cachePriceHint"),
                unit: priceUnit(),
              }),
              numberField("priceCacheWritePerMTok", "settings.budget.priceCacheWritePerMTok", {
                help: t("settings.budget.cachePriceHint"),
                unit: priceUnit(),
              }),
              h("div", { className: "dsh-advisor-readout", key: "priceSource" }, priceSourceText),
              h(
                "div",
                { className: "dsh-advisor-readout", key: "cachePriceSource" },
                cachePriceSourceText,
              ),
            ],
            "money",
          ),
          subgroup(
            "settings.group.generation",
            [
              numberField("maxTokens", "settings.advanced.maxTokens", {
                help: t("settings.advanced.maxTokensHint"),
                unit: t("settings.unit.tokens"),
              }),
              temperatureField(),
              numberField("maxInputChars", "settings.advanced.maxInputChars", {
                help: t("settings.advanced.maxInputCharsHint"),
                unit: t("settings.unit.chars"),
              }),
            ],
            "generation",
          ),
          subgroup(
            "settings.group.delivery",
            [
              numberField("sessionCap", "settings.advanced.sessionCap", {
                help: t("settings.advanced.sessionCapHint"),
                unit: t("settings.unit.items"),
              }),
              allowedModelsField(),
              selectField(
                "postAnswer",
                "settings.postAnswer",
                SETTINGS_POST_ANSWER,
                "settings.postAnswer.",
                draft.postAnswer,
                choosePostAnswer,
                { help: t("settings.postAnswer.hint"), meta: t("settings.help.defaultOffOption") },
              ),
              switchField("advisorTools", "settings.advisorTools", {
                help: t("settings.advisorToolsHint"),
                meta: t("settings.help.defaultOff"),
              }),
              switchField("dedupe", "settings.privacy.dedupe", {
                help: t("settings.privacy.dedupeHint"),
                meta: t("settings.help.defaultOn"),
              }),
              selectField(
                "tracePrompt",
                "settings.tracePrompt",
                SETTINGS_TRACE_PROMPT,
                "settings.tracePrompt.",
                draft.tracePrompt,
                chooseTracePrompt,
                {
                  help: t("settings.tracePrompt.hint"),
                  meta: t("settings.help.defaultPreview"),
                },
              ),
            ],
            "delivery",
          ),
          subgroup(
            "settings.group.more",
            [
              h("div", { className: "dsh-advisor-more", key: "more" }, [
                h(
                  "p",
                  { key: "text" },
                  t("settings.advanced.more").replace(
                    "{fields}",
                    t("settings.advanced.moreFields"),
                  ),
                ),
                h(
                  "p",
                  { className: "dsh-advisor-path", key: "path" },
                  snap.settingsPath === ""
                    ? t("settings.advanced.pathUnknown")
                    : t("settings.paths.settings").replace("{path}", snap.settingsPath),
                ),
                snap.settingsPath === ""
                  ? null
                  : h(
                      "button",
                      {
                        className: "dsh-advisor-btn",
                        "data-advisor-copy-path": "",
                        key: "copy",
                        onClick: copySettingsPath,
                        type: "button",
                      },
                      t("settings.advanced.copyPath"),
                    ),
              ]),
            ],
            "more",
          ),
          h("div", { className: "dsh-advisor-divider", key: "resetDivider" }),
          h("div", { className: "dsh-advisor-actions", key: "resetActions" }, [
            h(
              "button",
              {
                className: "dsh-advisor-btn",
                "data-advisor-reset": "",
                key: "reset",
                onClick: resetAdvanced,
                type: "button",
              },
              t("settings.advanced.reset"),
            ),
          ]),
          h(
            "div",
            { className: "dsh-advisor-note", key: "resetHint" },
            t("settings.advanced.resetHint"),
          ),
        ];

        // 「预览会发什么」的返回：可折叠 <pre>，空正文时整块不渲染。
        let previewNode = null;
        if (previewText !== "") {
          previewNode = h("div", { className: "dsh-advisor-preview", key: "previewBody" }, [
            h("div", { className: "dsh-advisor-row", key: "toggleRow" }, [
              h(
                "span",
                { className: "dsh-advisor-label", key: "label" },
                t("settings.preview.title"),
              ),
              h(
                "button",
                {
                  "aria-expanded": previewOpen ? "true" : "false",
                  className: "dsh-advisor-btn",
                  "data-advisor-preview-toggle": "",
                  key: "toggle",
                  onClick: togglePreview,
                  type: "button",
                },
                previewOpen ? t("settings.preview.collapse") : t("settings.preview.expand"),
              ),
            ]),
            previewOpen
              ? h(
                  "pre",
                  { className: "dsh-advisor-pre", "data-advisor-preview": "", key: "pre" },
                  previewText,
                )
              : null,
          ]);
        }

        // 跨 provider 确认：没选 provider 就不显示（没有可确认的对象）。
        let confirmRow = null;
        if (draft.provider !== "") {
          confirmRow = h("div", { className: "dsh-advisor-row", key: "confirmRow" }, [
            h("span", { className: "dsh-advisor-label", key: "label" }, t("settings.confirm")),
            h(
              "button",
              {
                className: "dsh-advisor-btn",
                "data-advisor-confirm": "",
                disabled: busy === "confirm",
                key: "run",
                onClick: confirmHost,
                type: "button",
              },
              busy === "confirm" ? t("settings.confirm.running") : t("settings.confirm.run"),
            ),
            h("span", { className: "dsh-advisor-hint", key: "hint" }, t("settings.confirm.hint")),
          ]);
        }

        const statusBody = [
          h(
            "div",
            { className: "dsh-advisor-summary", "data-advisor-summary": "", key: "summary" },
            summaryLines.map(
              function renderSummaryLine(/** @type {string} */ line, /** @type {number} */ index) {
                return h(
                  "div",
                  { className: "dsh-advisor-summary-line", key: `line-${index}` },
                  line,
                );
              },
            ),
          ),
          h("div", { className: "dsh-advisor-row", key: "previewRow" }, [
            h("span", { className: "dsh-advisor-label", key: "label" }, t("settings.preview")),
            h(
              "button",
              {
                className: "dsh-advisor-btn",
                "data-advisor-preview-run": "",
                disabled: busy === "preview",
                key: "run",
                onClick: runPreview,
                type: "button",
              },
              busy === "preview" ? t("settings.preview.running") : t("settings.preview.run"),
            ),
          ]),
          previewNode,
          confirmRow,
          h("div", { className: "dsh-advisor-row", key: "doctorRow" }, [
            h("span", { className: "dsh-advisor-label", key: "label" }, t("settings.doctor")),
            h(
              "button",
              {
                className: "dsh-advisor-btn",
                "data-advisor-doctor-run": "",
                disabled: busy === "doctor",
                key: "run",
                onClick: runDoctor,
                type: "button",
              },
              busy === "doctor" ? t("settings.doctor.running") : t("settings.doctor.run"),
            ),
          ]),
          doctorNode,
          h("div", { className: "dsh-advisor-paths", key: "paths" }, [
            snap.settingsPath === ""
              ? null
              : h(
                  "div",
                  { key: "settingsPath" },
                  t("settings.paths.settings").replace("{path}", snap.settingsPath),
                ),
            snap.ledgerPath === ""
              ? null
              : h(
                  "div",
                  { key: "ledgerPath" },
                  t("settings.paths.ledger").replace("{path}", snap.ledgerPath),
                ),
          ]),
        ];

        const noticeNode =
          notice === ""
            ? null
            : h("div", { className: "dsh-advisor-saved", key: "notice", role: "status" }, notice);

        const advancedChanged = advancedChangedCount();
        const advancedBadge =
          advancedChanged === 0
            ? t("settings.advanced.defaults")
            : t("settings.advanced.changed").replace("{count}", String(advancedChanged));
        const modeRow = selectField(
          "mode",
          "settings.mode",
          SETTINGS_MODES,
          "settings.mode.",
          draft.mode,
          chooseMode,
          { hint: t(`settings.mode.${draft.mode}Hint`) },
        );
        const showForm = draft.mode !== "off" || offExpanded;
        const dirty = isDirty();

        // ---- 首屏摘要：模式 / 路由 / 预算 ----
        // 设置从「通用设置里的一大张卡」搬进独立分节后，首屏只留三行；
        // 其余项收进「更多设置」折叠，默认收起（偏好仍然是可改的，只是不占首屏）。
        const routeText =
          (draft.provider === "" ? t("settings.route.unset") : draft.provider) +
          (draft.model === "" ? "" : ` / ${draft.model}`) +
          (draft.reasoningEffort === "" || draft.reasoningEffort === undefined
            ? ""
            : ` · ${draft.reasoningEffort}`);
        const budgetText =
          draft.maxCostPerDay > 0
            ? `${draft.maxCostPerDay} ${draft.currency}`
            : t("settings.budget.unlimited");
        /** @param {string} label @param {string} value */
        const summaryRow = (label, value) =>
          h("div", { className: "dsh-advisor-summary-row", key: label }, [
            h("span", { className: "dsh-advisor-summary-label", key: "label" }, label),
            h("span", { className: "dsh-advisor-summary-value", key: "value" }, value),
          ]);
        const modeSelect = h(
          "select",
          {
            className: "dsh-advisor-select dsh-advisor-select-compact",
            "data-advisor-select": "mode",
            key: "modeSelect",
            onChange: function onCompactModeChange(/** @type {any} */ event) {
              chooseMode(String(event.target.value));
            },
            value: draft.mode,
          },
          SETTINGS_MODES.map((/** @type {string} */ value) =>
            h("option", { key: value, value: value }, t(`settings.mode.${value}`)),
          ),
        );
        // 生效状态徽标：保存的 mode 只是偏好（advisory + 没选模型时宿主会直接跳过），
        // 摘要必须显示**真实生效状态与停用原因**（审计 USIM-U2-08）。
        // 用 `snap.settings`（宿主回来的保存值）而不是 `draft`：草稿里的改动尚未生效。
        const savedState = effectiveState(snap.settings);
        const effectiveChip = h(
          "span",
          {
            className: "dsh-advisor-effective",
            "data-advisor-effective": savedState.effective,
            "data-advisor-effective-reason": savedState.reason === null ? "" : savedState.reason,
            key: "effective",
            title: t("settings.effective.note"),
          },
          t(savedState.key),
        );
        const modeSummaryRow = h("div", { className: "dsh-advisor-summary-row", key: "mode" }, [
          h(
            "span",
            { className: "dsh-advisor-summary-label", key: "label" },
            t("settings.summary.mode"),
          ),
          h("span", { className: "dsh-advisor-summary-mode", key: "value" }, [
            modeSelect,
            effectiveChip,
          ]),
        ]);
        const summary = h("div", { className: "dsh-advisor-summary", "data-advisor-summary": "" }, [
          modeSummaryRow,
          summaryRow(t("settings.summary.route"), routeText),
          summaryRow(t("settings.summary.budget"), budgetText),
        ]);

        const children = [
          h("div", { className: "dsh-advisor-head", key: "head" }, [
            h("div", { className: "dsh-advisor-title", key: "title" }, t("settings.title")),
            h("div", { className: "dsh-advisor-desc", key: "desc" }, t("settings.desc")),
          ]),
          errorBanner(),
          summary,
        ];
        if (!showForm) {
          children.push(offNotice());
        } else {
          if (draft.mode === "off") children.push(offNotice());
          // 其余设置在折叠里：默认收起，标题上带「有改动」徽标。
          const moreBody = [
            // 首屏摘要里的模式下拉是紧凑版；展开「更多设置」后仍保留带说明的完整行。
            modeRow,
            group("settings.group.basic", basicBody, "basic"),
            disclosure(
              "advanced",
              t("settings.group.advanced"),
              advancedBadge,
              advancedBody,
              advancedOpen,
              function toggleAdvanced() {
                setAdvancedOpen(!advancedOpen);
              },
            ),
            disclosure(
              "status",
              t("settings.group.status"),
              t("settings.status.calls").replace("{count}", formatCount(totals.calls)),
              statusBody,
              statusOpen,
              function toggleStatus() {
                setStatusOpen(!statusOpen);
              },
            ),
          ];
          children.push(
            disclosure(
              "more",
              t("settings.group.more"),
              // 这里不放「高级项改了几处」的数字：对「更多设置」这个层级没意义，
              // 容易被读成「还有 13 项没看」。
              "",
              moreBody,
              moreOpen,
              function toggleMore() {
                setMoreOpen(!moreOpen);
              },
            ),
          );
        }
        children.push(noticeNode);
        children.push(actionBar(dirty));

        return h(
          "div",
          {
            "aria-label": t("settings.aria"),
            className: "dsh-advisor-settings",
            "data-advisor-settings": "",
            role: "group",
          },
          children,
        );
      }
      return AdvisorSettings;
    };
  },
});
