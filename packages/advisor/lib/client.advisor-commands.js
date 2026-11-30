// @ts-check
// client 半的**命令面板与建议加载层**（chunk）：`/advisor` 命令的选项构建、候选抓取、草稿写入、
// 选中动作与建议加载（buildOptions / fetchCandidates / optionsFor / writeDraft /
// openSettingsBestEffort / onSelect / loadAdvice，390 行）。
//
// 为什么独立成文件（ADR 0030 Stage 6d，advisor 第二轮）：这些是 `apply()` 里成套的
// 「取数据 + 写草稿 + 落卡片」逻辑，client 侧按名称调用 → 搬走用「返回函数表 + destructure」，
// 不需要逐个转发包装。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-advisor/client.advisor-commands.js",
  factory() {
    /**
     * @returns {(env: Record<string, any>) => Record<string, Function>}
     */
    return function createAdvisorCommands() {
      /**
       * @param {Record<string, any>} env apply() 里的局部量与回调
       * @returns {Record<string, Function>}
       */
      function buildAdvisorCommands(env) {
        var ADVICE_CACHE_TTL_MS = env.ADVICE_CACHE_TTL_MS;
        var adviceCache = env.adviceCache;
        var AdvisorCommandCard = env.AdvisorCommandCard;
        var AdvisorSettingsLazy = env.AdvisorSettingsLazy;
        var AdvisorToast = env.AdvisorToast;
        var AdvisorTurnLine = env.AdvisorTurnLine;
        var asString = env.asString;
        var callRemote = env.callRemote;
        var COMMAND_NAME = env.COMMAND_NAME;
        var ctx = env.ctx;
        var h = env.h;
        var interpretSetModel = env.interpretSetModel;
        var isRpcFailure = env.isRpcFailure;
        var lastRows = env.lastRows;
        var normalizeAdviceItems = env.normalizeAdviceItems;
        var normalizeCandidates = env.normalizeCandidates;
        var notReadyOption = env.notReadyOption;
        var NS = env.NS;
        var onCommandExecuted = env.onCommandExecuted;
        var parseRouteId = env.parseRouteId;
        var serviceOf = env.serviceOf;
        var showToast = env.showToast;
        var t = env.t;
        var toastStore = env.toastStore;
        function buildOptions(/** @type {any} */ raw) {
          const data = normalizeCandidates(raw);
          /** @type {any[]} */
          const rows = [];
          /** @type {Set<string>} */
          const seen = new Set();
          /** @param {any} row */
          const push = (row) => {
            if (!row || typeof row.id !== "string" || row.id === "" || seen.has(row.id)) return;
            seen.add(row.id);
            rows.push(row);
          };

          if (data !== null && data.current !== null) {
            push({
              id: `current:${data.current.id}`,
              label: data.current.label,
              detail: data.current.detail || t("current.detail"),
              group: { name: "current", label: t("group.current") },
              active: true,
              kind: "current",
              reason: "",
              route: data.current.route,
            });
          }

          if (data !== null) {
            for (let index = 0; index < data.groups.length; index += 1) {
              const group = data.groups[index];
              const groupField =
                group.label === "" ? undefined : { name: `group:${index}`, label: group.label };
              for (let j = 0; j < group.items.length; j += 1) {
                const item = group.items[j];
                const blocked = item.disabled === true;
                push({
                  id: `model:${item.id}`,
                  label: blocked ? `${item.label} ⚠` : item.label,
                  detail: blocked ? item.reason || item.detail || t("blocked.detail") : item.detail,
                  group: groupField,
                  kind: blocked ? "blocked" : "model",
                  reason: item.reason,
                  route: item.route,
                  disabled: blocked,
                });
              }
            }
            for (let k = 0; k < data.extras.length; k += 1) {
              const extra = data.extras[k];
              if (extra.id === "off") {
                push({
                  id: "off",
                  label: extra.label || t("off.label"),
                  detail: extra.detail || t("off.detail"),
                  group: { name: "extras", label: t("group.extras") },
                  kind: "off",
                  reason: "",
                  route: null,
                });
              } else {
                push({
                  id: "settings",
                  label: extra.label || t("settings.label"),
                  detail: extra.detail || t("settings.detail"),
                  group: { name: "extras", label: t("group.extras") },
                  kind: "settings",
                  reason: "",
                  route: null,
                });
              }
            }
          }

          const hasChoice = rows.some((row) => row.kind === "model" || row.kind === "current");
          if (!hasChoice) return [notReadyOption()].concat(rows);
          return rows;
        }

        /**
         * 取候选列表。宿主的 SRC 派发按方法参数名做严格校验：宿主方法没有声明参数时
         * 传 `request` 会被判 "unexpected request"；声明了 `request` 时又必须传。
         * 两种形状都兼容：先按无参数调用，失败再带空 request 重试一次。
         * @returns {Promise<any>}
         */
        async function fetchCandidates() {
          let raw = await callRemote("candidates", undefined);
          if (raw === undefined || isRpcFailure(raw)) raw = await callRemote("candidates", {});
          return raw;
        }

        /**
         * 每次打开选择器都重新 RPC（宿主的路由/模型随时可能被用户改），绝不跨次缓存。
         * @returns {Promise<any[]>}
         */
        async function optionsFor() {
          /** @type {any[]} */
          let rows;
          try {
            const raw = await fetchCandidates();
            rows = buildOptions(raw);
          } catch (_error) {
            rows = [notReadyOption()];
          }
          if (!Array.isArray(rows) || rows.length === 0) rows = [notReadyOption()];
          lastRows = new Map();
          for (let index = 0; index < rows.length; index += 1) {
            lastRows.set(rows[index].id, rows[index]);
          }
          return rows;
        }

        /**
         * 尽力把 `/advisor doctor` 写进会话输入框草稿；拿不到输入框就返回 false（绝不报错）。
         * @param {any} sessionId
         * @param {string} text
         * @returns {boolean}
         */
        function writeDraft(sessionId, text) {
          try {
            if (typeof sessionId !== "string" || sessionId === "") return false;
            const conversation = serviceOf("conversation");
            const input = conversation ? conversation.input : undefined;
            if (!input) return false;
            /** @type {any} */
            let facade;
            if (typeof input.shell === "function") {
              try {
                facade = input.shell(sessionId);
              } catch (_error) {
                facade = undefined;
              }
            }
            if (!facade && typeof input.for === "function") {
              const sessions = serviceOf("sessions");
              const scope =
                sessions && typeof sessions.scope === "function"
                  ? sessions.scope(sessionId)
                  : undefined;
              if (scope !== undefined) facade = input.for(scope);
            }
            if (!facade) return false;
            const actions =
              facade.actions && typeof facade.actions === "object" ? facade.actions : facade;
            if (typeof actions.setDraft !== "function") return false;
            actions.setDraft(text);
            return true;
          } catch (_error) {
            return false;
          }
        }

        /**
         * 「去配置」的降级路径：0.2.2 的设置面板是 slot 壳，宿主没有向业务包暴露「打开设置页」
         * 的客户端导航 API，所以退化成把 /advisor doctor 塞进输入框草稿（拿不到输入框就只提示）。
         * @param {any} sessionId
         */
        function openSettingsBestEffort(sessionId) {
          if (writeDraft(sessionId, "/advisor doctor")) {
            showToast(t("settings.hint"), "info");
            return;
          }
          showToast(t("toast.settings"), "info");
        }

        /**
         * 选中回调：成功/失败都必须有反馈；永不抛错（宿主会把它当命令失败弹错误）。
         * @param {any} option
         * @param {any} session
         */
        async function onSelect(option, session) {
          try {
            const sessionId =
              session && typeof session.sessionId === "string" ? session.sessionId : "";
            const optionId = option && typeof option.id === "string" ? option.id : "";
            let row = optionId === "" ? null : lastRows.get(optionId);
            if (!row && option && typeof option === "object") row = option;
            if (!row) {
              showToast(t("toast.stale"), "error");
              return;
            }

            if (row.kind === "current") {
              showToast(t("toast.current"), "info");
              return;
            }
            if (row.kind === "blocked") {
              showToast(row.reason || t("blocked.detail"), "error");
              return;
            }
            if (row.kind === "not-ready") {
              openSettingsBestEffort(sessionId);
              return;
            }
            if (row.kind === "settings") {
              openSettingsBestEffort(sessionId);
              return;
            }
            if (row.kind === "off") {
              const result = await callRemote("setModel", {
                provider: "",
                model: "",
                reasoningEffort: "",
              });
              const outcome = interpretSetModel(result, t);
              showToast(
                outcome.ok ? t("toast.off") : outcome.message,
                outcome.ok ? "info" : "error",
              );
              return;
            }

            const route = row.route || parseRouteId(row.id);
            if (!route || route.provider === "" || route.model === "") {
              showToast(t("toast.stale"), "error");
              return;
            }
            const request = {
              provider: route.provider,
              model: route.model,
              reasoningEffort: asString(route.reasoningEffort),
            };
            const applied = await callRemote("setModel", request);
            const outcome = interpretSetModel(applied, t);
            if (!outcome.ok) {
              showToast(outcome.message, "error");
              return;
            }
            const appliedRoute = outcome.route || request;
            const provider = asString(appliedRoute.provider) || request.provider;
            const model = asString(appliedRoute.model) || request.model;
            const rawEffort =
              appliedRoute.reasoningEffort !== undefined
                ? appliedRoute.reasoningEffort
                : appliedRoute.effort;
            const effort = asString(rawEffort) || request.reasoningEffort;
            showToast(
              t("toast.applied")
                .replace("{route}", `${provider}/${model}`)
                .replace("{effort}", effort === "" ? t("effort.auto") : effort),
              "ok",
            );
          } catch (_error) {
            showToast(t("error.failed"), "error");
          }
        }

        // ------------------------------------------------------------------
        // 注册：toast（shell.overlay）+ `/advisor` 命令装饰（popupSelect）
        // ------------------------------------------------------------------

        // shell.overlay 是常驻浮层：默认渲染 null，只有 showToast 之后才出现一行提示。
        ctx.effect(
          () =>
            ctx.slots.inject("shell.overlay", () =>
              ctx.slots.register(
                { name: "shell.overlay", id: "advisor", order: 860, locale: NS },
                function AdvisorOverlay(/** @type {any} */ props) {
                  return h(AdvisorToast, Object.assign({}, props, { store: toastStore }));
                },
              ),
            ),
          "advisor: overlay toast",
        );

        /**
         * 设置卡片的 api：全部经 callRemote，形状固定为宿主声明的 request 字段。
         * 组件只负责渲染与降级，RPC 顺序由组件触发（options → models → modelInfo → updateSettings / doctor）。
         */
        const settingsApi = {
          options: (/** @type {string} */ sessionId) =>
            callRemote("options", { sessionId: sessionId }),
          models: (/** @type {string} */ provider) => callRemote("models", { provider: provider }),
          modelInfo: (/** @type {string} */ provider, /** @type {string} */ model) =>
            callRemote("modelInfo", { provider: provider, model: model }),
          updateSettings: (/** @type {any} */ patch) =>
            callRemote("updateSettings", { patch: patch }),
          doctor: (/** @type {string} */ sessionId) =>
            callRemote("doctor", { sessionId: sessionId }),
          preview: (/** @type {string} */ sessionId) =>
            callRemote("preview", { sessionId: sessionId }),
          notify: (/** @type {string} */ message, /** @type {string} */ tone) =>
            showToast(message, tone === "error" || tone === "ok" ? tone : "info"),
        };

        // 设置页 → 通用：顾问的模式、路由、预算、隐私与状态摘要。
        ctx.effect(
          () =>
            ctx.slots.inject("settings.section", () =>
              ctx.slots.register(
                {
                  name: "settings.section",
                  id: "advisor",
                  order: 92,
                  label: () => t("settings.nav"),
                  locale: NS,
                  // 同时注入 apply 里绑定的 t：宿主没给 props.t 时也不会退化成裸 key。
                  inject: () => ({ api: settingsApi, t: t }),
                },
                AdvisorSettingsLazy,
              ),
            ),
          "advisor: settings card",
        );

        /**
         * 拉某会话的顾问记录：同一 sessionId 只发一次 RPC（in-flight Promise 也进缓存），
         * 失败/畸形一律退化成空数组并清掉缓存（下次挂载可重试），绝不弹错。
         * @param {string} sessionId
         * @returns {Promise<any[]>}
         * @param {string} sessionId @param {boolean} [force]
         */
        function loadAdvice(sessionId, force) {
          if (typeof sessionId !== "string" || sessionId === "") return Promise.resolve([]);
          if (force === true) adviceCache.delete(sessionId);
          const cached = adviceCache.get(sessionId);
          // 缓存带 TTL：影子/答后建议是在回合**结束之后**才落盘的，
          // 永远命中旧 Promise 会让顾问线永远不出现（真机踩过）。
          if (cached !== undefined) {
            if (Date.now() - cached.at < ADVICE_CACHE_TTL_MS) return cached.promise;
            adviceCache.delete(sessionId);
          }
          const pending = callRemote("advice", { sessionId: sessionId }).then(
            function onAdvice(/** @type {any} */ raw) {
              const items = normalizeAdviceItems(raw);
              if (items === null) {
                adviceCache.delete(sessionId);
                return [];
              }
              return items;
            },
            function onAdviceFailed() {
              adviceCache.delete(sessionId);
              return [];
            },
          );
          adviceCache.set(sessionId, { at: Date.now(), promise: pending });
          return pending;
        }

        /** 顾问线的 api：只有一个方法，失败已在 loadAdvice 里降级。 */
        const tailApi = {
          advice: (/** @type {string} */ sessionId, /** @type {boolean} [force] */ force) =>
            loadAdvice(sessionId, force === true),
        };

        // 顾问线：每轮答案尾部一行（与 next-step 的决策卡并存，order 排在其后）。
        ctx.effect(
          () =>
            ctx.slots.inject("conversation.chat.turnTail", () =>
              ctx.slots.register(
                {
                  name: "conversation.chat.turnTail",
                  id: "advisor-turn-line",
                  order: 1100,
                  locale: NS,
                  inject: () => ({ api: tailApi, t: t }),
                },
                AdvisorTurnLine,
              ),
            ),
          "advisor: turn line",
        );

        /**
         * `/advisor` 命令卡片：宿主 command 节点的 keyed 子 slot（`CommandNodeView` 用
         * `entryKey: node.name` 分发）。key 必须是命令名，否则永远落到宿主的通用卡片上。
         * 槽不存在时宿主自己的 fallback 仍然生效（只是回到单行省略号），不影响插件激活。
         */
        ctx.effect(
          () =>
            ctx.slots.inject("conversation.chat.commandview", () =>
              ctx.slots.register(
                {
                  name: "conversation.chat.commandview",
                  id: "advisor-command",
                  key: COMMAND_NAME,
                  locale: NS,
                },
                AdvisorCommandCard,
              ),
            ),
          "advisor: command card",
        );

        // 命令回执：宿主的本地执行确认事件（缺失时静默降级）。
        try {
          if (typeof ctx.on === "function") {
            ctx.effect(
              () => ctx.on("command/executed", onCommandExecuted),
              "advisor: command receipt",
            );
          }
        } catch (_error) {
          /* 旧宿主没有这个事件：卡片仍可读，只是少了即时回执 */
        }

        return {
          buildOptions,
          fetchCandidates,
          optionsFor,
          writeDraft,
          openSettingsBestEffort,
          onSelect,
          loadAdvice,
        };
      }

      return buildAdvisorCommands;
    };
  },
});
