// @ts-check
// client 半的**顾问设置字段原语**（chunk）：group/subgroup 分组壳、fieldShell 字段壳、数字/开关/
// 下拉/模型/强度等控件渲染器（adosor 设置分节的可复用零件）。
//
// 为什么独立成文件（ADR 0030 Stage 5b）：从 2,134 行的 `client.advisor-settings.js` 里拆出 493 行
// 「字段原语」，让两边都回到 2,000 行以下。这些函数原先是 `AdvisorSettings` 的闭包内函数，
// 搬法沿用 Stage 4 的「env 每帧注入」：
//
//   deps（chunk 创建时一次的稳定依赖）：h
//   env （每次渲染新建）：这些函数引用到的局部量、回调与 setter，由设置分节组装
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-advisor/client.advisor-fields.js",
  factory() {
    /**
     * @param {{ h: Function }} deps
     * @returns {(env: Record<string, any>) => Record<string, Function>}
     */
    return function createAdvisorFields(deps) {
      var h = deps.h;

      /**
       * @param {Record<string, any>} env 本帧的局部量（见 client.advisor-settings.js 的组装处）
       * @returns {Record<string, Function>}
       */
      function buildAdvisorFields(env) {
        var chooseEffort = env.chooseEffort;
        var chooseModel = env.chooseModel;
        var chooseProvider = env.chooseProvider;
        var commitAllowedModels = env.commitAllowedModels;
        var commitOne = env.commitOne;
        var draft = env.draft;
        var errorBanner = env.errorBanner;
        var info = env.info;
        var load = env.load;
        var loadInfoFor = env.loadInfoFor;
        var models = env.models;
        var onModelText = env.onModelText;
        var openHelp = env.openHelp;
        var setOpenHelp = env.setOpenHelp;
        var setTexts = env.setTexts;
        var SETTINGS_DEFAULTS = env.SETTINGS_DEFAULTS;
        var SETTINGS_LIMITS = env.SETTINGS_LIMITS;
        var SETTINGS_MONEY_FIELDS = env.SETTINGS_MONEY_FIELDS;
        var SETTINGS_UNLIMITED_FIELDS = env.SETTINGS_UNLIMITED_FIELDS;
        var snap = env.snap;
        var t = env.t;
        var texts = env.texts;
        var toggleFlag = env.toggleFlag;
        /**
         * @param {any} titleKey @param {any} children @param {any} key
         * @returns {any}
         */
        function group(titleKey, children, key) {
          return h(
            "section",
            { className: "dsh-advisor-group", key: key, "data-advisor-group": key },
            [h("div", { className: "dsh-advisor-group-title", key: "title" }, t(titleKey))].concat(
              children,
            ),
          );
        }

        /**
         * 高级区里的小分组标题。
         * @param {string} titleKey
         * @param {any[]} children
         * @param {string} key
         * @returns {any}
         */
        function subgroup(titleKey, children, key) {
          return h(
            "div",
            { className: "dsh-advisor-subgroup", key: key },
            [
              h("div", { className: "dsh-advisor-subgroup-title", key: "title" }, t(titleKey)),
            ].concat(children),
          );
        }

        /**
         * 字段外壳：label + 可选「?」帮助按钮 + 控件 + 可选内联提示。
         * 帮助说明只在点开时渲染，避免每个字段常驻两三行说明把页面撑长。
         * @param {string} key
         * @param {string} labelKey
         * @param {any[]} controlNodes
         * @param {{ controlId?: string, hint?: string, helpText?: string, metaText?: string }} [options]
         * @returns {any}
         */
        function fieldShell(key, labelKey, controlNodes, options) {
          const opts = options === undefined ? {} : options;
          const controlId =
            typeof opts.controlId === "string" ? opts.controlId : `dsh-advisor-${key}`;
          const helpText = typeof opts.helpText === "string" ? opts.helpText : "";
          const metaText = typeof opts.metaText === "string" ? opts.metaText : "";
          const hint = typeof opts.hint === "string" ? opts.hint : "";
          const helpId = `dsh-advisor-help-${key}`;
          const isHelpOpen = openHelp === key;
          const labelChildren = [
            h(
              "label",
              { className: "dsh-advisor-label", htmlFor: controlId, key: "label" },
              t(labelKey),
            ),
          ];
          if (helpText !== "") {
            labelChildren.push(
              h(
                "button",
                {
                  "aria-controls": isHelpOpen ? helpId : undefined,
                  "aria-expanded": isHelpOpen ? "true" : "false",
                  "aria-label": t("settings.help.open").replace("{field}", t(labelKey)),
                  className: "dsh-advisor-help-btn",
                  key: "help",
                  onClick: function toggleHelp() {
                    setOpenHelp(isHelpOpen ? "" : key);
                  },
                  onKeyDown: function closeHelp(/** @type {any} */ event) {
                    if (event && event.key === "Escape") setOpenHelp("");
                  },
                  title: t("settings.help.open").replace("{field}", t(labelKey)),
                  type: "button",
                },
                "?",
              ),
            );
          }
          const rowChildren = [
            h("div", { className: "dsh-advisor-label-wrap", key: "labelWrap" }, labelChildren),
          ].concat(controlNodes);
          if (hint !== "") {
            rowChildren.push(h("span", { className: "dsh-advisor-hint", key: "hint" }, hint));
          }
          const children = [
            h(
              "div",
              { className: "dsh-advisor-row", "data-advisor-row": key, key: "row" },
              rowChildren,
            ),
          ];
          if (helpText !== "" && isHelpOpen) {
            const helpChildren = [h("p", { key: "text" }, helpText)];
            if (metaText !== "") {
              helpChildren.push(
                h("p", { className: "dsh-advisor-help-meta", key: "meta" }, metaText),
              );
            }
            helpChildren.push(
              h(
                "p",
                { className: "dsh-advisor-help-tech", key: "tech" },
                t("settings.help.tech").replace("{key}", key),
              ),
            );
            children.push(
              h(
                "div",
                { className: "dsh-advisor-help-body", id: helpId, key: "helpBody", role: "note" },
                helpChildren,
              ),
            );
          }
          return h(
            "div",
            { className: "dsh-advisor-field", "data-advisor-field": key, key: key },
            children,
          );
        }

        /**
         * 默认值 + 范围提示；数值字段共用。
         * @param {string} key
         * @returns {string}
         */
        function rangeText(key) {
          const limit = SETTINGS_LIMITS[key];
          const rangeKey =
            SETTINGS_UNLIMITED_FIELDS.indexOf(key) >= 0
              ? "settings.budget.rangeUnlimited"
              : "settings.budget.range";
          return t(rangeKey)
            .replace("{default}", String(SETTINGS_DEFAULTS[key]))
            .replace("{min}", String(limit[0]))
            .replace("{max}", String(limit[1]));
        }

        /**
         * 数字输入 + 可选单位 + 可选帮助说明。
         * @param {string} key
         * @param {string} labelKey
         * @param {{ hint?: string, help?: string, unit?: string }} [options]
         * @returns {any}
         */
        function numberField(key, labelKey, options) {
          const opts = options === undefined ? {} : options;
          const limit = SETTINGS_LIMITS[key];
          const digits = SETTINGS_MONEY_FIELDS[key];
          const step = digits === 2 ? "0.01" : digits === 4 ? "0.001" : "1";
          const helpText = typeof opts.help === "string" ? opts.help : "";
          let hint = typeof opts.hint === "string" ? opts.hint : "";
          if (helpText === "" && hint === "") hint = rangeText(key);
          const control = h("input", {
            className: "dsh-advisor-input",
            id: `dsh-advisor-${key}`,
            key: "input",
            max: String(limit[1]),
            min: String(limit[0]),
            onBlur: function onNumberBlur() {
              commitOne(key);
            },
            onChange: function onNumberChange(/** @type {any} */ event) {
              const value = String(event.target.value);
              setTexts(function mergeNumber(/** @type {any} */ prev) {
                return Object.assign({}, prev, { [key]: value });
              });
            },
            inputMode: digits === undefined ? "numeric" : "decimal",
            step: step,
            type: "number",
            value: typeof texts[key] === "string" ? texts[key] : "",
          });
          const controls = [control];
          if (typeof opts.unit === "string" && opts.unit !== "") {
            controls.push(h("span", { className: "dsh-advisor-unit", key: "unit" }, opts.unit));
          }
          return fieldShell(key, labelKey, controls, {
            controlId: `dsh-advisor-${key}`,
            helpText: helpText,
            hint: hint,
            metaText: helpText === "" ? "" : rangeText(key),
          });
        }

        /** temperature：留空表示不传，可为小数。 @returns {any} */
        function temperatureField() {
          const control = h("input", {
            className: "dsh-advisor-input",
            id: "dsh-advisor-temperature",
            key: "input",
            max: "2",
            min: "0",
            onBlur: function onTemperatureBlur() {
              commitOne("temperature");
            },
            onChange: function onTemperatureChange(/** @type {any} */ event) {
              const value = String(event.target.value);
              setTexts(function mergeTemperature(/** @type {any} */ prev) {
                return Object.assign({}, prev, { temperature: value });
              });
            },
            placeholder: t("settings.advanced.temperatureEmpty"),
            step: "0.1",
            type: "number",
            value: typeof texts.temperature === "string" ? texts.temperature : "",
          });
          return fieldShell("temperature", "settings.advanced.temperature", [control], {
            controlId: "dsh-advisor-temperature",
            helpText: t("settings.advanced.temperatureHint"),
            metaText: t("settings.help.defaultNotSent"),
          });
        }

        /**
         * 开关一行。
         * @param {string} key
         * @param {string} labelKey
         * @param {{ hint?: string, help?: string, meta?: string }} [options]
         * @returns {any}
         */
        function switchField(key, labelKey, options) {
          const opts = options === undefined ? {} : options;
          const control = h("input", {
            checked: draft[key] === true,
            "data-advisor-switch": key,
            id: `dsh-advisor-${key}`,
            key: "input",
            onChange: function onSwitch(/** @type {any} */ event) {
              toggleFlag(key, event.target.checked === true);
            },
            type: "checkbox",
          });
          return fieldShell(key, labelKey, [control], {
            controlId: `dsh-advisor-${key}`,
            helpText: typeof opts.help === "string" ? opts.help : "",
            hint: typeof opts.hint === "string" ? opts.hint : "",
            metaText: typeof opts.meta === "string" ? opts.meta : "",
          });
        }

        /**
         * 下拉一行（枚举字段，如 mode / scope / postAnswer）。
         * @param {string} key
         * @param {string} labelKey
         * @param {string[]} values 合法取值；选项文案拼成 `${prefix}${value}`
         * @param {string} prefix
         * @param {string} current
         * @param {(value: string) => void} onPick
         * @param {{ hint?: string, help?: string, meta?: string }} [options]
         * @returns {any}
         */
        function selectField(key, labelKey, values, prefix, current, onPick, options) {
          const opts = options === undefined ? {} : options;
          const optionNodes = values.map(function renderOption(/** @type {string} */ value) {
            return h("option", { key: value, value: value }, t(prefix + value));
          });
          const control = h(
            "select",
            {
              className: "dsh-advisor-select",
              "data-advisor-select": key,
              id: `dsh-advisor-${key}`,
              key: "select",
              onChange: function onSelectChange(/** @type {any} */ event) {
                onPick(String(event.target.value));
              },
              value: current,
            },
            optionNodes,
          );
          return fieldShell(key, labelKey, [control], {
            controlId: `dsh-advisor-${key}`,
            helpText: typeof opts.help === "string" ? opts.help : "",
            hint: typeof opts.hint === "string" ? opts.hint : "",
            metaText: typeof opts.meta === "string" ? opts.meta : "",
          });
        }

        /**
         * 白名单一行：逗号分隔文本；保存时才转成数组。
         * @returns {any}
         */
        function allowedModelsField() {
          const control = h("input", {
            className: "dsh-advisor-input",
            id: "dsh-advisor-allowedModels",
            key: "input",
            onBlur: commitAllowedModels,
            onChange: function onAllowedModelsChange(/** @type {any} */ event) {
              const value = String(event.target.value);
              setTexts(function mergeAllowed(/** @type {any} */ prev) {
                return Object.assign({}, prev, { allowedModels: value });
              });
            },
            placeholder: t("settings.advanced.allowedModelsPlaceholder"),
            type: "text",
            value: typeof texts.allowedModels === "string" ? texts.allowedModels : "",
          });
          return fieldShell("allowedModels", "settings.advanced.allowedModels", [control], {
            controlId: "dsh-advisor-allowedModels",
            helpText: t("settings.advanced.allowedModelsHint"),
            metaText: t("settings.help.defaultEmpty"),
          });
        }

        /** provider 下拉：来自 options.routes，declared 标「自定义」。 @returns {any} */
        function providerField() {
          const routes = snap === null ? [] : snap.routes;
          const options = [
            h("option", { key: "__empty", value: "" }, t("settings.provider.empty")),
          ];
          let known = false;
          for (let index = 0; index < routes.length; index += 1) {
            const route = routes[index];
            const label =
              route.source === "declared"
                ? `${route.displayName} · ${t("settings.provider.declared")}`
                : route.displayName;
            options.push(h("option", { key: route.provider, value: route.provider }, label));
            if (route.provider === draft.provider) known = true;
          }
          if (draft.provider !== "" && !known) {
            options.push(
              h(
                "option",
                { key: "__stale", value: draft.provider },
                `${draft.provider} ${t("settings.provider.stale")}`,
              ),
            );
          }
          const control = h(
            "select",
            {
              className: "dsh-advisor-select",
              "data-advisor-provider": "",
              id: "dsh-advisor-provider",
              key: "select",
              onChange: function onProviderChange(/** @type {any} */ event) {
                chooseProvider(String(event.target.value));
              },
              value: draft.provider,
            },
            options,
          );
          return fieldShell("provider", "settings.provider", [control], {
            controlId: "dsh-advisor-provider",
            hint: routes.length === 0 ? t("settings.provider.none") : "",
          });
        }

        /** 模型下拉 + 手填输入。 @returns {any} */
        function modelField() {
          const list = models;
          const options = [h("option", { key: "__empty", value: "" }, t("settings.model.empty"))];
          let known = false;
          if (list !== null) {
            for (let index = 0; index < list.length; index += 1) {
              const model = list[index];
              const label = model.name === model.id ? model.id : `${model.name} (${model.id})`;
              options.push(h("option", { key: model.id, value: model.id }, label));
              if (model.id === draft.model) known = true;
            }
            if (draft.model !== "" && !known) {
              options.push(
                h(
                  "option",
                  { key: "__stale", value: draft.model },
                  `${draft.model} ${t("settings.model.stale")}`,
                ),
              );
            }
          }
          let hint = "";
          if (draft.provider === "") hint = t("settings.model.pickProvider");
          else if (list === null) hint = t("settings.model.loading");
          else if (list.length === 0) hint = t("settings.model.none");
          if (hint !== "") hint = `${hint} · ${t("settings.model.manualHint")}`;
          const controls = h("div", { className: "dsh-advisor-controls", key: "controls" }, [
            h(
              "select",
              {
                className: "dsh-advisor-select",
                "data-advisor-model": "",
                disabled: list === null,
                id: "dsh-advisor-model",
                key: "select",
                onChange: function onModelChange(/** @type {any} */ event) {
                  chooseModel(String(event.target.value));
                },
                value: draft.model,
              },
              options,
            ),
            h("input", {
              "aria-label": t("settings.model.manual"),
              className: "dsh-advisor-input",
              "data-advisor-model-text": "",
              key: "manual",
              onBlur: function onModelTextBlur() {
                if (draft.model !== "" && draft.provider !== "") {
                  loadInfoFor(draft.provider, draft.model);
                }
              },
              onChange: function onModelTextChange(/** @type {any} */ event) {
                onModelText(String(event.target.value));
              },
              placeholder: t("settings.model.manual"),
              type: "text",
              value: draft.model,
            }),
          ]);
          return fieldShell("model", "settings.model", [controls], {
            controlId: "dsh-advisor-model",
            hint: hint === "" ? t("settings.model.manualHint") : hint,
          });
        }

        /** 思考档下拉：auto + modelInfo.efforts；拿不到只留 auto。 @returns {any} */
        function effortField() {
          const efforts = info.efforts;
          const options = [h("option", { key: "__auto", value: "" }, t("settings.effort.auto"))];
          let known = false;
          for (let index = 0; index < efforts.length; index += 1) {
            const effort = efforts[index];
            options.push(h("option", { key: effort, value: effort }, effort));
            if (effort === draft.reasoningEffort) known = true;
          }
          if (
            draft.reasoningEffort !== "" &&
            !known &&
            info.state !== "idle" &&
            info.state !== "loading"
          ) {
            options.push(
              h(
                "option",
                { key: "__stale", value: draft.reasoningEffort },
                `${draft.reasoningEffort} ${t("settings.effort.stale")}`,
              ),
            );
          }
          let hint;
          if (draft.model === "") hint = t("settings.effort.pickModel");
          else if (info.state === "loading") hint = t("settings.model.loading");
          else if (info.state === "error") hint = t("settings.error.modelInfo");
          else if (info.state === "empty" || efforts.length === 0) hint = t("settings.effort.none");
          else hint = t("settings.effort.count").replace("{count}", String(efforts.length));
          const control = h(
            "select",
            {
              className: "dsh-advisor-select",
              "data-advisor-effort": "",
              disabled: draft.model === "" || info.state === "loading",
              id: "dsh-advisor-effort",
              key: "select",
              onChange: function onEffortChange(/** @type {any} */ event) {
                chooseEffort(String(event.target.value));
              },
              value: draft.reasoningEffort,
            },
            options,
          );
          return fieldShell("effort", "settings.effort", [control], {
            controlId: "dsh-advisor-effort",
            hint: hint,
          });
        }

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

        /**
         * 当前草稿是否有未保存改动。
         * @returns {boolean}
         */
        return {
          group,
          subgroup,
          fieldShell,
          rangeText,
          numberField,
          temperatureField,
          switchField,
          selectField,
          allowedModelsField,
          providerField,
          modelField,
          effortField,
        };
      }

      return buildAdvisorFields;
    };
  },
});
