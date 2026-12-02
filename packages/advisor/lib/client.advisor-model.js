// @ts-check
// client 半的**数据模型层**（chunk，49 个纯函数）：RPC 返回值的归一化与解释、设置草稿的
// 比较与合并、金额/计数的格式化、路由与回执的解析（`normalizeCandidates` / `interpretSetModel` /
// `diffSettings` / `normalizeOptions` / `formatMoney` …）。
//
// 为什么独立成文件（ADR 0030 Stage 6g，advisor）：这一整块 1,196 行是**纯「输入 → 输出」**，
// 不含任何 `ctx` 副作用；client 侧用运行时解析的函数表接线（deferredChunkTable），
// 未就绪时调用是安全空操作。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-advisor/client.advisor-model.js",
  factory() {
    /**
     * @returns {(deps: Record<string, any>) => Record<string, Function>}
     */
    return function createAdvisorModel() {
      /**
       * @param {Record<string, any>} deps 模块级常量/工具
       * @returns {Record<string, Function>}
       */
      function buildAdvisorModel(deps) {
        var SETTINGS_SCOPES = deps.SETTINGS_SCOPES;
        var SETTINGS_MONEY_FIELDS = deps.SETTINGS_MONEY_FIELDS;
        var SETTINGS_MODES = deps.SETTINGS_MODES;
        var SETTINGS_LIMITS = deps.SETTINGS_LIMITS;
        var SETTINGS_INT_FIELDS = deps.SETTINGS_INT_FIELDS;
        var SETTINGS_EDITABLE_FIELDS = deps.SETTINGS_EDITABLE_FIELDS;
        var SETTINGS_DEFAULTS = deps.SETTINGS_DEFAULTS;
        var ADVICE_TRIGGERS = deps.ADVICE_TRIGGERS;
        var ADVICE_SEVERITIES = deps.ADVICE_SEVERITIES;
        var TOAST_LAYOUT = deps.TOAST_LAYOUT;
        /**
         * @param {any} value
         * @returns {string}
         */
        function asString(value) {
          return typeof value === "string" ? value : "";
        }

        /**
         * @param {any} value
         * @returns {number | null}
         */
        function finiteNumberOrNull(value) {
          return typeof value === "number" && Number.isFinite(value) ? value : null;
        }

        /**
         * toast / 命令回执的底部偏移（px，从视口底边算）。
         *
         * 目标是放在 composer **上方**：`bottom = viewportHeight - composerTop + gap`，
         * 其中 `composerTop` 是 `[data-composer-input]` 顶部；`gap`（16）含卡片自身的 8px 内边距，
         * 视觉上回执底边与 composer 卡片上沿隔 8px，不再压住输入区和发送按钮。
         * - 没有 composer（或量不到）→ 回退 `baseBottom`（24px，与 CSS 一致）。
         * - 窗口很矮时右下界用 `minVisible` 兜住：宁可少量重叠，也不让整块回执顶出视口。
         * @param {{ composerTop?: any, viewportHeight?: any }} [input]
         * @returns {number}
         */
        function toastBottomOffset(input) {
          const viewportHeight = finiteNumberOrNull(input?.viewportHeight);
          const composerTop = finiteNumberOrNull(input?.composerTop);
          const base = TOAST_LAYOUT.baseBottom;
          if (viewportHeight === null || viewportHeight <= 0 || composerTop === null) return base;
          const target = viewportHeight - composerTop + TOAST_LAYOUT.gap;
          const upper = Math.max(
            base,
            viewportHeight - TOAST_LAYOUT.minVisible - TOAST_LAYOUT.edge,
          );
          return Math.round(Math.max(base, Math.min(target, upper)));
        }

        /**
         * 回执整块的可用高度（px）：视口顶部留白到回执底边之间。
         * 量不到视口时返回 null，让 CSS 的 `42vh` 继续生效。
         * @param {{ bottom?: any, viewportHeight?: any }} [input]
         * @returns {number | null}
         */
        function toastMaxHeight(input) {
          const viewportHeight = finiteNumberOrNull(input?.viewportHeight);
          const bottom = finiteNumberOrNull(input?.bottom);
          if (viewportHeight === null || viewportHeight <= 0 || bottom === null) return null;
          return Math.max(0, Math.round(viewportHeight - bottom - TOAST_LAYOUT.edge));
        }

        /**
         * 回执正文的可用高度（px）：取「整块可用高度减头部预留」与「视口 42%」里的较小者。
         * 返回 null 时沿用 CSS 的 `max-height:42vh`。
         * @param {{ bottom?: any, viewportHeight?: any }} [input]
         * @returns {number | null}
         */
        function toastBodyMaxHeight(input) {
          const viewportHeight = finiteNumberOrNull(input?.viewportHeight);
          const sectionMax = toastMaxHeight(input);
          if (viewportHeight === null || viewportHeight <= 0 || sectionMax === null) return null;
          const viewportCap = Math.floor(viewportHeight * TOAST_LAYOUT.bodyViewportRatio);
          const sectionCap = sectionMax - TOAST_LAYOUT.headReserve;
          return Math.max(TOAST_LAYOUT.bodyFloor, Math.min(viewportCap, sectionCap));
        }

        /**
         * 渲染期量一次 composer 顶部与视口高度，得到回执定位。
         * 只做一次 `querySelector` + 一次 `getBoundingClientRect`，代价可忽略；在渲染期调用
         * 是为了 toast 出现的那一帧就到位（放到 effect 里会先按回退值闪一帧再跳）。
         * @returns {{ bottom: number, maxHeight: number | null, bodyMaxHeight: number | null, viewportHeight: number }}
         */
        function measureToastLayout() {
          let composerTop = null;
          let viewportHeight = 0;
          try {
            if (typeof document !== "undefined" && typeof document.querySelector === "function") {
              const composer = document.querySelector("[data-composer-input]");
              if (composer && typeof composer.getBoundingClientRect === "function") {
                composerTop = composer.getBoundingClientRect().top;
              }
            }
          } catch (_error) {
            composerTop = null;
          }
          try {
            if (typeof window !== "undefined" && typeof window.innerHeight === "number") {
              viewportHeight = window.innerHeight;
            } else if (typeof document !== "undefined" && document.documentElement) {
              viewportHeight = Number(document.documentElement.clientHeight) || 0;
            }
          } catch (_error) {
            viewportHeight = 0;
          }
          const bottom = toastBottomOffset({
            composerTop: composerTop,
            viewportHeight: viewportHeight,
          });
          return {
            bottom: bottom,
            maxHeight: toastMaxHeight({ bottom: bottom, viewportHeight: viewportHeight }),
            bodyMaxHeight: toastBodyMaxHeight({ bottom: bottom, viewportHeight: viewportHeight }),
            viewportHeight: viewportHeight,
          };
        }

        /**
         * 从候选 id 里解析路由：`provider/model[#effort]`。
         * provider 按第一段 `/` 切分，model 允许再包含 `/`；`#effort` 是可选后缀。
         * @param {any} id
         * @returns {{ provider: string, model: string, reasoningEffort: string } | null}
         */
        function parseRouteId(id) {
          const text = asString(id).trim();
          if (text === "") return null;
          let body = text;
          let effort = "";
          const hash = body.lastIndexOf("#");
          if (hash > 0) {
            effort = body.slice(hash + 1).trim();
            body = body.slice(0, hash);
          }
          const slash = body.indexOf("/");
          if (slash <= 0 || slash === body.length - 1) return null;
          const provider = body.slice(0, slash).trim();
          const model = body.slice(slash + 1).trim();
          if (provider === "" || model === "") return null;
          return { provider: provider, model: model, reasoningEffort: effort };
        }

        /**
         * 候选行的路由：宿主直接给 provider/model/reasoningEffort 时优先用它，否则解析 id。
         * @param {any} item
         * @returns {{ provider: string, model: string, reasoningEffort: string } | null}
         */
        function routeOfItem(item) {
          if (!item || typeof item !== "object") return null;
          const provider = asString(item.provider).trim();
          const model = asString(item.model).trim();
          if (provider !== "" && model !== "") {
            const rawEffort =
              item.reasoningEffort !== undefined ? item.reasoningEffort : item.effort;
            return {
              provider: provider,
              model: model,
              reasoningEffort: asString(rawEffort).trim(),
            };
          }
          return parseRouteId(item.id);
        }

        /**
         * @param {any} item
         * @returns {{ id: string, label: string, detail: string, reason: string, disabled: boolean, route: any } | null}
         */
        function normalizeItem(item) {
          if (!item || typeof item !== "object") return null;
          const id = asString(item.id).trim();
          if (id === "") return null;
          const label = asString(item.label).trim();
          return {
            id: id,
            label: label === "" ? id : label,
            detail: asString(item.detail).trim(),
            reason: asString(item.reason).trim(),
            disabled: item.disabled === true,
            route: routeOfItem(item),
          };
        }

        /**
         * @param {any} extra
         * @returns {{ id: "off" | "settings", label: string, detail: string } | null}
         */
        function normalizeExtra(extra) {
          if (!extra || typeof extra !== "object") return null;
          const id = asString(extra.id).trim();
          if (id !== "off" && id !== "settings") return null;
          return {
            id: id,
            label: asString(extra.label).trim(),
            detail: asString(extra.detail).trim(),
          };
        }

        /**
         * @param {any} current
         * @returns {{ id: string, label: string, detail: string, route: any } | null}
         */
        function normalizeCurrent(current) {
          if (!current || typeof current !== "object") return null;
          const id = asString(current.id).trim();
          const label = asString(current.label).trim();
          if (id === "" && label === "") return null;
          return {
            id: id === "" ? label : id,
            label: label === "" ? id : label,
            detail: asString(current.detail).trim(),
            route: routeOfItem(current),
          };
        }

        /**
         * 把宿主 `advisor/candidates` 的返回整理成结构化数据；畸形返回一律 null（调用方降级）。
         * @param {any} raw
         * @returns {{ groups: { label: string, items: any[] }[], extras: any[], current: any } | null}
         */
        function normalizeCandidates(raw) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
          if (raw.ok === false && raw.groups === undefined && raw.extras === undefined) return null;
          const groups = [];
          const sourceGroups = Array.isArray(raw.groups) ? raw.groups : [];
          for (let index = 0; index < sourceGroups.length; index += 1) {
            const group = sourceGroups[index];
            if (!group || typeof group !== "object") continue;
            const items = [];
            const sourceItems = Array.isArray(group.items) ? group.items : [];
            for (let j = 0; j < sourceItems.length; j += 1) {
              const normalized = normalizeItem(sourceItems[j]);
              if (normalized !== null) items.push(normalized);
            }
            groups.push({ label: asString(group.label).trim(), items: items });
          }
          const extras = [];
          const sourceExtras = Array.isArray(raw.extras) ? raw.extras : [];
          for (let k = 0; k < sourceExtras.length; k += 1) {
            const extra = normalizeExtra(sourceExtras[k]);
            if (extra !== null) extras.push(extra);
          }
          return { groups: groups, extras: extras, current: normalizeCurrent(raw.current) };
        }

        /**
         * 解 Typert 的 `{ ok, value }` 信封；没有 value 字段时按原样返回（可能是宿主直接给的结果）。
         * @param {any} result
         * @returns {any}
         */
        function unwrapEnvelope(result) {
          if (result === null || typeof result !== "object") return result;
          if (Object.hasOwn(result, "value")) return result.value;
          return result;
        }

        /**
         * 网关失败是 `{ ok:false, error:{ code, message } }`（普通 resolve，不是 reject），
         * 与业务失败（`{ ok:false, code, message }`）要分开处理。
         * @param {any} value
         * @returns {boolean}
         */
        function isRpcFailure(value) {
          return Boolean(
            value &&
              typeof value === "object" &&
              value.ok === false &&
              value.error &&
              typeof value.error === "object",
          );
        }

        /**
         * 把 `advisor/setModel` 的返回翻成人话；永远返回结构化结论。
         * @param {any} result
         * @param {(key: string) => string} translate
         * @returns {{ ok: boolean, message: string, route: any }}
         */
        function interpretSetModel(result, translate) {
          if (result === undefined || result === null) {
            return { ok: false, message: translate("error.unreachable"), route: null };
          }
          if (typeof result !== "object") {
            return { ok: false, message: translate("error.malformed"), route: null };
          }
          if (result.ok === true) {
            return {
              ok: true,
              message: "",
              route: result.route && typeof result.route === "object" ? result.route : null,
            };
          }
          let code = asString(result.code).trim();
          if (code === "" && result.error && typeof result.error === "object") {
            code = asString(result.error.code).trim();
          }
          // 网关层的参数/签名问题对用户是噪音：只留「哪里去看诊断」。
          if (code.startsWith("gateway/") || code === "remote-access/denied") {
            return { ok: false, message: translate("error.malformed"), route: null };
          }
          let message = asString(result.message).trim();
          if (message === "" && result.error && typeof result.error === "object") {
            message = asString(result.error.message).trim();
          }
          if (message === "") message = translate("error.failed");
          return { ok: false, message: message, route: null };
        }

        // ------------------------------------------------------------------
        // 设置页卡片：字段、默认值与夹紧区间
        // 默认值与 lib/settings.js 的 DEFAULT_SETTINGS 一致；前端只用于显示和二次夹紧，
        // 真正的校验仍在宿主（不复制宿主写入逻辑）。
        // ------------------------------------------------------------------

        /** 与 host 的 DEFAULT_SETTINGS 对齐；数值字段缺失时用它回落。 @type {Record<string, any>} */

        /** 与 settings.js 的 INT_LIMITS / MONEY_LIMITS 逐项一致；越界在前端先夹一次。 @type {Record<string, number[]>} */

        /** 金额字段的小数位；与 settings.js 的 MONEY_LIMITS 一致。 @type {Record<string, number>} */

        /** 所有整数输入字段（temperature 单独处理：可为空、可小数）。 */

        /** 高级区字段：用于「N 项已修改」徽标与「恢复默认」。 */

        /** 0 表示「不限」的预算字段；只影响提示文案。 */

        /** 模式与发送范围的白名单，与 settings.js 一致。 */

        /** 回合结束后的自动征询方式，与 settings.js 一致。 */

        /** 「记录发送内容」的取值，与 settings.js 一致。 */

        /** 卡片读写的字段：保存时只 diff 这些键，绝不把整个设置对象发回去。 */

        /**
         * 整数夹紧：与 settings.js 的 clampInt 同语义（取整、非有限值回落）。
         * @param {any} value
         * @param {number} fallback
         * @param {number} min
         * @param {number} max
         * @returns {number}
         */
        function clampInt(value, fallback, min, max) {
          const n = typeof value === "number" ? value : Number(value);
          if (!Number.isFinite(n)) return fallback;
          return Math.min(max, Math.max(min, Math.round(n)));
        }

        /**
         * 金额夹紧：与 settings.js 的 clampMoney 同语义（按固定小数位收口）。
         * @param {any} value
         * @param {number} fallback
         * @param {number} min
         * @param {number} max
         * @param {number} digits
         * @returns {number}
         */
        function clampMoney(value, fallback, min, max, digits) {
          const n = typeof value === "number" ? value : Number(value);
          if (!Number.isFinite(n)) return fallback;
          const bounded = Math.min(max, Math.max(min, n));
          const factor = 10 ** digits;
          return Math.round(bounded * factor) / factor;
        }

        /**
         * 可空小数夹紧（temperature）：空 / 非数字 → null。
         * @param {any} value
         * @param {number|null} fallback
         * @param {number} min
         * @param {number} max
         * @returns {number|null}
         */
        function clampFloat(value, fallback, min, max) {
          if (value === null || value === undefined || value === "") return fallback;
          const n = typeof value === "number" ? value : Number(value);
          if (!Number.isFinite(n)) return fallback;
          return Math.min(max, Math.max(min, n));
        }

        /**
         * 金额输入框的规范文本：去掉多余的尾零，0 显示成 "0"。
         * @param {any} value
         * @param {number} digits
         * @returns {string}
         */
        function formatMoneyInput(value, digits) {
          const n = Number(value);
          if (!Number.isFinite(n)) return "0";
          let text = n.toFixed(digits);
          if (text.indexOf(".") >= 0) text = text.replace(/0+$/, "").replace(/\.$/, "");
          return text === "" || text === "-0" ? "0" : text;
        }

        /**
         * 规整字符串数组（allowedModels / confirmedHosts）：去空、去重、截断条数。
         * 与 settings.js 的 normalizeStringList 同语义，前端只用它来显示。
         * @param {any} raw
         * @returns {string[]}
         */
        function normalizeStringList(raw) {
          if (!Array.isArray(raw)) return [];
          /** @type {string[]} */
          const out = [];
          for (let index = 0; index < raw.length; index += 1) {
            const value = asString(raw[index]).trim();
            if (value === "" || out.indexOf(value) >= 0) continue;
            out.push(value);
            if (out.length >= 50) break;
          }
          return out;
        }

        /**
         * 保存态 → 真实生效态（与 host 半 `lib/command-text.js` 的 `effectiveStateOf` 同语义）。
         * 设置页摘要必须显示这个，而不是只显示保存的 mode（审计 USIM-U2-08）。
         * @param {any} settings
         * @returns {{ effective: "on" | "shadow" | "off", reason: "mode" | "unconfigured" | null, key: string }}
         */
        function effectiveState(settings) {
          const mode =
            settings?.mode === "advisory" || settings?.mode === "shadow" ? settings.mode : "off";
          const provider = asString(settings?.provider).trim();
          const model = asString(settings?.model).trim();
          const configured = provider !== "" && model !== "";
          if (mode === "off") {
            return { effective: "off", reason: "mode", key: "settings.effective.off.mode" };
          }
          if (!configured) {
            return {
              effective: "off",
              reason: "unconfigured",
              key: "settings.effective.off.unconfigured",
            };
          }
          if (mode === "shadow") {
            return { effective: "shadow", reason: null, key: "settings.effective.shadow" };
          }
          return { effective: "on", reason: null, key: "settings.effective.on" };
        }

        /**
         * 宿主的命令节点 → 原始命令行（`/advisor status`）。
         * `node.args` 是宿主 `command/run.args` 原文（含分隔空白，管理员默认记录）。
         * @param {any} node
         * @returns {string}
         */
        function commandLineOf(node) {
          if (node === null || node === undefined) return "";
          const name = asString(node.name);
          const args = typeof node.args === "string" ? node.args.trim() : "";
          return args === "" ? `/${name}` : `/${name} ${args}`;
        }

        /**
         * 宿主的命令节点 → 插件命令卡片的展示数据。
         *
         * 宿主通用命令卡片只显示 `node.name`、单行 summary 被省略号截断、多行正文要点开第二层
         * 折叠（`GenericCommandCard.tsx`）。所以插件自己的卡片把「命令行 + 完整多行正文」一次
         * 给全（审计 USIM-U2-07）：正文不再省略、也不再要求用户猜到可以点开。
         * @param {any} node
         * @returns {{ line: string, state: "running" | "ok" | "error", body: string, hasEcho: boolean }}
         */
        function commandCardView(node) {
          const line = commandLineOf(node);
          const name = asString(node?.name);
          const outcome = node?.outcome;
          if (outcome === null || typeof outcome !== "object") {
            return { line: line, state: "running", body: "", hasEcho: false };
          }
          /** @type {"error" | "ok"} */
          const state = outcome.kind === "error" ? "error" : "ok";
          const text = asString(outcome.text).trim();
          if (text === "") return { line: line, state: state, body: "", hasEcho: false };
          const lines = text.split("\n");
          const first = lines[0].trim();
          // host 半的命令回执第一行就是原始命令行；卡片标头已经有同一行，正文去掉它。
          const hasEcho = name !== "" && first.startsWith(`/${name}`);
          const body = hasEcho ? lines.slice(1).join("\n").trim() : text;
          return { line: line, state: state, body: body, hasEcho: hasEcho };
        }

        /**
         * 本地命令执行回执（宿主 client 事件 `command/executed`）：只处理 advisor。
         * 事件只在本浏览器本地提交时触发（换 tab / 另一客户端不会收到），所以不会把
         * 别人的历史命令弹出来。
         * @param {unknown} name
         * @param {any} result
         * @returns {{ tone: "ok" | "error", text: string } | null}
         */
        function receiptOf(name, result) {
          if (name !== "advisor") return null;
          /** @type {"ok" | "error"} */
          const tone = result?.kind === "error" ? "error" : "ok";
          const text = asString(result?.text).trim();
          return text === "" ? null : { tone: tone, text: text };
        }

        /**
         * 命令节点观察器（#469 兜底）：宿主不广播 `command/executed` 时，从**新增**的
         * `[data-chat-flow-kind="command"]` 节点上认领回执。纯逻辑：DOM/观察器由调用方注入。
         * @param {{ Observer?: any, doc?: any, onText: (text: string) => void }} deps
         * @returns {{ start: () => void, stop: () => void }}
         */
        function createCommandNodeWatcher(deps) {
          const Observer = deps.Observer;
          const doc = deps.doc;
          const seen = new WeakSet();
          /** @param {any} node @returns {any} */
          const asCommandNode = (node) => {
            if (node?.nodeType !== 1) return null;
            const el = /** @type {any} */ (node);
            if (typeof el.matches === "function" && el.matches('[data-chat-flow-kind="command"]'))
              return el;
            return el.querySelector?.('[data-chat-flow-kind="command"]') ?? null;
          };
          /** @param {any} el */
          const handle = (el) => {
            if (seen.has(el)) return;
            seen.add(el);
            deps.onText(String(el.textContent ?? ""));
          };
          /** @type {any} */
          let observer = null;
          return {
            start: () => {
              if (typeof Observer !== "function" || !doc?.body) return;
              observer = new Observer((/** @type {any} */ records) => {
                for (const record of records) {
                  for (const added of Array.from(record.addedNodes || [])) {
                    const el = asCommandNode(added);
                    if (el !== null) handle(el);
                  }
                }
              });
              try {
                observer.observe(doc.body, { childList: true, subtree: true });
              } catch (_error) {
                observer = null;
              }
            },
            stop: () => {
              try {
                observer?.disconnect?.();
              } catch (_error) {
                /* ignore */
              }
              observer = null;
            },
          };
        }

        /**
         * 命令节点正文 → 回执（#469）。宿主渲染的命令节点带提示符前缀（实测形如
         * `>_/advisor status\n模式：…`），不能直接 `^/advisor`；先剥行首 `>`/`_`/`$`/空白。
         * @param {unknown} raw
         * @returns {{ tone: "ok" | "error", text: string } | null}
         */
        function receiptOfCommandNodeText(raw) {
          const text = asString(raw).trim();
          if (text === "") return null;
          const firstLine = (text.split("\n")[0] || "").replace(/^[>_$\s]+/u, "").trim();
          if (!/^\/advisor(?:\s|$)/u.test(firstLine)) return null;
          return receiptOf("advisor", { kind: "success", text: text });
        }

        /**
         * 只保留卡片关心的字段，并把畸形值夹回默认区间。
         * @param {any} raw
         * @returns {any}
         */
        function normalizeSettingsView(raw) {
          const input = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
          /** @type {any} */
          const out = {
            mode: SETTINGS_MODES.indexOf(input.mode) >= 0 ? input.mode : "off",
            provider: asString(input.provider).trim(),
            model: asString(input.model).trim(),
            reasoningEffort: asString(input.reasoningEffort).trim(),
            privacyScope:
              SETTINGS_SCOPES.indexOf(input.privacyScope) >= 0 ? input.privacyScope : "summary",
            redact: input.redact !== false,
            dedupe: input.dedupe !== false,
            temperature: null,
            postAnswer: input.postAnswer === "card" ? "card" : "off",
            advisorTools: input.advisorTools === true,
            tracePrompt: input.tracePrompt === "off" ? "off" : "preview",
            currency: input.currency === "CNY" ? "CNY" : "USD",
            usdToCny: 7.2,
            allowedModels: normalizeStringList(input.allowedModels),
            confirmedHosts: normalizeStringList(input.confirmedHosts),
          };
          const rawRate = Number(input.usdToCny);
          out.usdToCny =
            Number.isFinite(rawRate) && rawRate > 0
              ? clampMoney(rawRate, SETTINGS_DEFAULTS.usdToCny, 0.1, 100, 4)
              : SETTINGS_DEFAULTS.usdToCny;
          for (let index = 0; index < SETTINGS_INT_FIELDS.length; index += 1) {
            const key = SETTINGS_INT_FIELDS[index];
            out[key] = clampInt(
              input[key],
              SETTINGS_DEFAULTS[key],
              SETTINGS_LIMITS[key][0],
              SETTINGS_LIMITS[key][1],
            );
          }
          for (const key of Object.keys(SETTINGS_MONEY_FIELDS)) {
            if (key === "usdToCny") continue;
            out[key] = clampMoney(
              input[key],
              SETTINGS_DEFAULTS[key],
              SETTINGS_LIMITS[key][0],
              SETTINGS_LIMITS[key][1],
              SETTINGS_MONEY_FIELDS[key],
            );
          }
          out.temperature =
            input.temperature === null ||
            input.temperature === undefined ||
            input.temperature === ""
              ? null
              : clampFloat(input.temperature, null, 0, 2);
          return out;
        }

        /**
         * 非负计数（totals / counters），畸形一律当 0。
         * @param {any} value
         * @returns {number}
         */
        function countOf(value) {
          const n = Number(value);
          if (!Number.isFinite(n) || n < 0) return 0;
          return Math.round(n);
        }

        /**
         * 非负金额，畸形当 0。
         * @param {any} value
         * @returns {number}
         */
        function moneyOf(value) {
          const n = Number(value);
          if (!Number.isFinite(n) || n < 0) return 0;
          return n;
        }

        /**
         * 币种规整：未知值按 USD。
         * @param {any} value
         * @returns {"USD"|"CNY"}
         */
        function currencyOf(value) {
          return value === "CNY" ? "CNY" : "USD";
        }

        /**
         * USD → 设置币种金额；汇率非法时回落 7.2。
         * @param {any} amountUsd
         * @param {any} currency
         * @param {any} rate
         * @returns {number}
         */
        function fromUsd(amountUsd, currency, rate) {
          const n = Number(amountUsd);
          if (!Number.isFinite(n)) return 0;
          if (currencyOf(currency) === "USD") return n;
          let r = Number(rate);
          if (!Number.isFinite(r) || r <= 0) r = 7.2;
          return n * r;
        }

        /**
         * 金额显示：USD 用 $，CNY 用 ¥。
         * @param {any} amount
         * @param {any} currency
         * @param {number} [digits]
         * @returns {string}
         */
        function formatMoney(amount, currency, digits) {
          const n = Number(amount);
          const value = Number.isFinite(n) ? n : 0;
          const places =
            typeof digits === "number" && Number.isFinite(digits)
              ? Math.max(0, Math.min(8, Math.round(digits)))
              : 4;
          return `${currencyOf(currency) === "CNY" ? "¥" : "$"}${value.toFixed(places)}`;
        }

        /**
         * 把草稿里的金额字段从当前币种换到目标币种，保持真实价值不变。
         * 汇率是 1 USD = ? CNY；切换时用当前草稿里的汇率。
         * @param {any} source
         * @param {any} nextCurrency
         * @returns {any}
         */
        function convertCurrency(source, nextCurrency) {
          const from = currencyOf(source.currency);
          const to = currencyOf(nextCurrency);
          const next = Object.assign({}, source, { currency: to });
          if (from === to) return next;
          let rate = Number(source.usdToCny);
          if (!Number.isFinite(rate) || rate <= 0) rate = 7.2;
          const factor = to === "CNY" ? rate : 1 / rate;
          /** @type {Record<string, number>} */
          const fields = {
            maxCostPerDay: 2,
            workspaceMaxCostPerDay: 2,
            priceInputPerMTok: 4,
            priceOutputPerMTok: 4,
            priceCacheReadPerMTok: 4,
            priceCacheWritePerMTok: 4,
          };
          for (const key of Object.keys(fields)) {
            let n = Number(source[key]);
            if (!Number.isFinite(n)) n = 0;
            const digits = fields[key];
            const scale = 10 ** digits;
            next[key] = Math.round(n * factor * scale) / scale;
          }
          return next;
        }

        /**
         * 校验 `advisor/options`：settings 必须可用，其余字段缺失时降级为空。
         * 畸形一律 null（调用方显示内联错误 + 重试）。
         * @param {any} raw
         * @returns {any}
         */
        function normalizeOptions(raw) {
          if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
          if (raw.ok === false && (raw.settings === undefined || raw.settings === null))
            return null;
          const settingsRaw = raw.settings;
          if (
            settingsRaw === null ||
            typeof settingsRaw !== "object" ||
            Array.isArray(settingsRaw)
          ) {
            return null;
          }
          /** @type {any[]} */
          const routes = [];
          /** @type {Set<string>} */
          const seenRoutes = new Set();
          const sourceRoutes = Array.isArray(raw.routes) ? raw.routes : [];
          for (let index = 0; index < sourceRoutes.length; index += 1) {
            const route = sourceRoutes[index];
            if (!route || typeof route !== "object") continue;
            const provider = asString(route.provider).trim();
            if (provider === "" || seenRoutes.has(provider)) continue;
            seenRoutes.add(provider);
            const displayName = asString(route.displayName).trim();
            routes.push({
              provider: provider,
              displayName: displayName === "" ? provider : displayName,
              source: route.source === "declared" ? "declared" : "catalog",
            });
          }
          const totalsRaw = raw.totals !== null && typeof raw.totals === "object" ? raw.totals : {};
          const countersRaw =
            raw.counters !== null && typeof raw.counters === "object" ? raw.counters : {};
          const poolRaw = raw.pool !== null && typeof raw.pool === "object" ? raw.pool : {};
          const priceRaw = raw.price !== null && typeof raw.price === "object" ? raw.price : {};
          const lastRaw = raw.last;
          return {
            settings: normalizeSettingsView(settingsRaw),
            routes: routes,
            totals: {
              calls: countOf(totalsRaw.calls),
              inputTokens: countOf(totalsRaw.inputTokens),
              outputTokens: countOf(totalsRaw.outputTokens),
              cacheReadTokens: countOf(totalsRaw.cacheReadTokens),
              cacheWriteTokens: countOf(totalsRaw.cacheWriteTokens),
              costUsd: moneyOf(totalsRaw.costUsd),
            },
            pool: {
              calls: countOf(poolRaw.calls),
              costUsd: moneyOf(poolRaw.costUsd),
            },
            price: {
              source:
                priceRaw.source === "builtin" || priceRaw.source === "settings"
                  ? priceRaw.source
                  : "none",
              cacheSource: priceRaw.cacheSource === "settings" ? "settings" : "none",
              input: moneyOf(priceRaw.input),
              output: moneyOf(priceRaw.output),
              cacheRead: moneyOf(priceRaw.cacheRead),
              cacheWrite: moneyOf(priceRaw.cacheWrite),
            },
            counters: {
              calls: countOf(countersRaw.calls),
              failures: countOf(countersRaw.failures),
              skipped: countOf(countersRaw.skipped),
              shadow: countOf(countersRaw.shadow),
            },
            last:
              lastRaw !== null && typeof lastRaw === "object"
                ? {
                    status: asString(lastRaw.status),
                    code: asString(lastRaw.code),
                    reason: asString(lastRaw.reason),
                  }
                : null,
            lastSkip: asString(raw.lastSkip).trim(),
            ledgerPath: asString(raw.ledgerPath).trim(),
            settingsPath: asString(raw.settingsPath).trim(),
          };
        }

        /**
         * 校验 `advisor/models`：返回 `[{ id, name }]`，畸形 null。
         * @param {any} raw
         * @returns {any[] | null}
         */
        function normalizeModels(raw) {
          if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
          if (raw.ok === false && !Array.isArray(raw.models)) return null;
          if (!Array.isArray(raw.models)) return null;
          /** @type {any[]} */
          const out = [];
          /** @type {Set<string>} */
          const seen = new Set();
          for (let index = 0; index < raw.models.length; index += 1) {
            const item = raw.models[index];
            if (!item || typeof item !== "object") continue;
            const id = asString(item.id).trim();
            if (id === "" || seen.has(id)) continue;
            seen.add(id);
            const name = asString(item.name).trim();
            out.push({ id: id, name: name === "" ? id : name });
          }
          return out;
        }

        /**
         * 校验 `advisor/modelInfo`：efforts 缺失时返回空列表（卡片显示「未声明思考档」），畸形 null。
         * @param {any} raw
         * @returns {{ efforts: string[], defaultEffort: string } | null}
         */
        function normalizeModelInfo(raw) {
          if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
          const info = raw.info !== null && typeof raw.info === "object" ? raw.info : null;
          /** @type {string[]} */
          const efforts = [];
          const sourceEfforts = info !== null && Array.isArray(info.efforts) ? info.efforts : [];
          for (let index = 0; index < sourceEfforts.length; index += 1) {
            const effort = sourceEfforts[index];
            const id = asString(
              effort !== null && typeof effort === "object" ? effort.id : effort,
            ).trim();
            if (id !== "" && efforts.indexOf(id) < 0) efforts.push(id);
          }
          return {
            efforts: efforts,
            defaultEffort: info !== null ? asString(info.defaultEffort).trim() : "",
          };
        }

        /**
         * 校验 `advisor/doctor`：只保留 status + message，畸形 null。
         * @param {any} raw
         * @returns {Array<{ status: string, message: string }> | null}
         */
        function normalizeDoctor(raw) {
          if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
          if (!Array.isArray(raw.checks)) return null;
          /** @type {Array<{ status: string, message: string }>} */
          const out = [];
          for (let index = 0; index < raw.checks.length; index += 1) {
            const check = raw.checks[index];
            if (!check || typeof check !== "object") continue;
            const message = asString(check.message).trim();
            if (message === "") continue;
            const status =
              check.status === "pass" || check.status === "warn" || check.status === "fail"
                ? check.status
                : "warn";
            out.push({ status: status, message: message });
          }
          return out;
        }

        /**
         * 校验 `advisor/preview`：只接受带 text 的成功结果，畸形 / `ok:false` 一律 null。
         * @param {any} raw
         * @returns {string | null}
         */
        function normalizePreview(raw) {
          if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
          if (raw.ok === false) return null;
          if (typeof raw.text !== "string") return null;
          return raw.text;
        }

        /**
         * 保存时只发改过的字段（temperature 的 null 与数字分开比较）。
         * @param {any} base
         * @param {any} draft
         * @returns {Record<string, any>}
         */
        function diffSettings(base, draft) {
          /** @type {Record<string, any>} */
          const patch = {};
          if (!base || !draft) return patch;
          for (let index = 0; index < SETTINGS_EDITABLE_FIELDS.length; index += 1) {
            const key = SETTINGS_EDITABLE_FIELDS[index];
            const before = base[key];
            const after = draft[key];
            if (key === "temperature") {
              const same =
                before === null || before === undefined
                  ? after === null || after === undefined
                  : after !== null && after !== undefined && Number(before) === Number(after);
              if (!same) patch[key] = after === undefined ? null : after;
              continue;
            }
            // 数组字段每次解析都是新实例：按内容比较，避免「没改也发一次」。
            if (key === "allowedModels") {
              const beforeList = normalizeStringList(before);
              const afterList = normalizeStringList(after);
              if (beforeList.join("\u0000") !== afterList.join("\u0000")) patch[key] = afterList;
              continue;
            }
            if (!Object.is(before, after)) patch[key] = after;
          }
          return patch;
        }

        /**
         * 解释 `advisor/updateSettings` 的返回；失败保留宿主 message 给调用方展示。
         * @param {any} raw
         * @returns {{ ok: boolean, settings: any, message: string }}
         */
        function interpretUpdate(raw) {
          if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
            return { ok: false, settings: null, message: "" };
          }
          if (raw.ok === false) {
            let message = asString(raw.message).trim();
            if (message === "" && raw.error !== null && typeof raw.error === "object") {
              message = asString(raw.error.message).trim();
            }
            return { ok: false, settings: null, message: message };
          }
          const settings =
            raw.settings !== null && typeof raw.settings === "object" ? raw.settings : null;
          if (raw.ok === true || settings !== null) {
            return { ok: true, settings: settings, message: "" };
          }
          return { ok: false, settings: null, message: "" };
        }

        // ------------------------------------------------------------------
        // 顾问线（conversation.chat.turnTail）：纯函数
        // ------------------------------------------------------------------

        /** 严重度白名单：宿主给不认识的值时按 nit 处理。 */

        /**
         * 回合号：容忍数字字符串，非有限值一律 -1（调用方不渲染）。
         * @param {any} value
         * @returns {number}
         */
        function turnNumberOf(value) {
          const n = typeof value === "number" ? value : Number(value);
          if (!Number.isFinite(n)) return -1;
          return Math.round(n);
        }

        /**
         * 槽的 owner props 是 `{ turn, seq, openFile }`，其中 turn 就是回合号。
         * @param {any} turn
         * @returns {number}
         */
        function slotTurnNumber(turn) {
          if (!turn || typeof turn !== "object") return -1;
          return turnNumberOf(turn.turn);
        }

        /**
         * 槽的渲染门槛：宿主只在 `turn/end` 之后渲染 turn-tail，但 `closing === null`（Stop / 报错 /
         * 无最终文本）时仍然会渲染，插件必须自己放弃（见 runtime §9.14）。
         * @param {any} turn
         * @returns {boolean}
         */
        function isAdviceTurnReady(turn) {
          if (!turn || typeof turn !== "object") return false;
          if (turn.end === undefined || turn.end === null) return false;
          const data = turn.data;
          if (!data || typeof data.get !== "function") return true;
          let tail;
          try {
            tail = data.get("turn-tail");
          } catch (_error) {
            return true;
          }
          if (!tail || typeof tail !== "object") return true;
          return tail.closing !== null && tail.closing !== undefined;
        }

        /**
         * 截断到 max 个字符（按码点切，不劈开代理对）；中间空白折叠成单空格。
         * @param {any} value
         * @param {number} max
         * @returns {string}
         */
        function truncateText(value, max) {
          const text = asString(value).replace(/\s+/gu, " ").trim();
          const chars = Array.from(text);
          if (chars.length <= max) return text;
          return `${chars.slice(0, Math.max(1, max - 1)).join("")}…`;
        }

        /**
         * 校验 `advisor/advice` 的返回：`{ ok: true, items: [...] }` → 规整后的一行一条。
         * 畸形 / ok:false 返回 null（组件安静不渲染，不弹错）。
         * @param {any} raw
         * @returns {any[] | null}
         */
        function normalizeAdviceItems(raw) {
          if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
          if (raw.ok === false) return null;
          if (!Array.isArray(raw.items)) return null;
          /** @type {any[]} */
          const out = [];
          for (let index = 0; index < raw.items.length; index += 1) {
            const item = raw.items[index];
            if (!item || typeof item !== "object" || Array.isArray(item)) continue;
            const turn = turnNumberOf(item.turn);
            if (turn < 0) continue;
            const severity = ADVICE_SEVERITIES.indexOf(item.severity) >= 0 ? item.severity : "nit";
            const anchorsRaw =
              item.anchors !== null &&
              typeof item.anchors === "object" &&
              !Array.isArray(item.anchors)
                ? item.anchors
                : null;
            out.push({
              turn: turn,
              adviceId: asString(item.adviceId).trim(),
              severity: severity,
              status: item.status === "declined" ? "declined" : "reviewed",
              advice: asString(item.advice),
              summary: asString(item.summary),
              model: asString(item.model).trim(),
              usage: asString(item.usage).trim(),
              at: countOf(item.at),
              trigger: asString(item.trigger).trim(),
              requestChars: countOf(item.requestChars),
              requestPreview: asString(item.requestPreview),
              requestPreviewTruncated: item.requestPreviewTruncated === true,
              anchors:
                anchorsRaw === null
                  ? null
                  : {
                      checked: countOf(anchorsRaw.checked),
                      verified: countOf(anchorsRaw.verified),
                      unverified: countOf(anchorsRaw.unverified),
                      downgraded: anchorsRaw.downgraded === true,
                    },
            });
          }
          // 一个回合最多一条（宿主保证）；真出现重复时保留最后一条，避免同一行抖动。
          /** @type {Map<number, any>} */
          const byTurn = new Map();
          for (let index = 0; index < out.length; index += 1) {
            byTurn.set(out[index].turn, out[index]);
          }
          return Array.from(byTurn.values());
        }

        /**
         * 千分位计数（不依赖运行环境 locale）。
         * @param {any} value
         * @returns {string}
         */
        function formatCount(value) {
          const n = Number(value);
          if (!Number.isFinite(n)) return "0";
          return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        }

        /** 触发方式白名单；未知值归到 other。 */

        /**
         * 触发方式的本地化标签。
         * @param {(key: string) => string} t
         * @param {string} trigger
         * @returns {string}
         */
        function triggerLabel(t, trigger) {
          const key =
            trigger === "post-answer"
              ? "postAnswer"
              : ADVICE_TRIGGERS.indexOf(trigger) >= 0
                ? trigger
                : "other";
          return t(`tail.trigger.${key}`);
        }

        /**
         * 本地时间 HH:mm；无效/缺失返回空串。
         * @param {any} epochMs
         * @returns {string}
         */
        function formatClock(epochMs) {
          const n = Number(epochMs);
          if (!Number.isFinite(n) || n <= 0) return "";
          const date = new Date(n);
          const hours = String(date.getHours()).padStart(2, "0");
          const minutes = String(date.getMinutes()).padStart(2, "0");
          return `${hours}:${minutes}`;
        }

        /**
         * 顾问线展开后的「本次征询」摘要：触发方式 · 时间 · 模型 · 字符数 · 用量/成本。
         * @param {any} record
         * @param {(key: string) => string} t
         * @returns {string}
         */
        function traceTextOf(record, t) {
          const parts = [];
          const trigger = asString(record.trigger).trim();
          if (trigger !== "") parts.push(triggerLabel(t, trigger));
          const clock = formatClock(record.at);
          if (clock !== "") parts.push(clock);
          const model = asString(record.model).trim();
          if (model !== "") parts.push(model);
          const chars = countOf(record.requestChars);
          if (chars > 0) parts.push(t("tail.trace.chars").replace("{chars}", formatCount(chars)));
          const usage = asString(record.usage).trim();
          if (usage !== "") parts.push(usage);
          return parts.join(" · ");
        }

        /**
         * 极简 store：组件用 useSyncExternalStore 订阅，写入方直接 set。
         * @param {any} initial
         * @returns {any}
         */
        function createStore(initial) {
          let value = initial;
          const listeners = new Set();
          return {
            getSnapshot: () => value,
            subscribe: (/** @type {any} */ listener) => {
              listeners.add(listener);
              return () => {
                listeners.delete(listener);
              };
            },
            set: (/** @type {any} */ next) => {
              value = typeof next === "function" ? next(value) : next;
              listeners.forEach((/** @type {any} */ listener) => {
                listener();
              });
            },
          };
        }

        // ------------------------------------------------------------------
        // toast 组件（属于 shell.overlay；没有提示时返回 null）
        // ------------------------------------------------------------------

        /**
         * 槽位 props 不一定带 `t`（命令卡片、Toast、设置节都是 keyed slot，props 由宿主按 key 传）。
         * 兜底是「原样返回键」：宁可界面上出现 `receipt.title` 这样的键名，也不假装翻译过。
         * @param {{ t?: unknown }} props
         * @returns {(key: string) => string}
         */
        function tOf(props) {
          return typeof props.t === "function"
            ? /** @type {(key: string) => string} */ (props.t)
            : (/** @type {string} */ key) => key;
        }

        return {
          asString,
          finiteNumberOrNull,
          toastBottomOffset,
          toastMaxHeight,
          toastBodyMaxHeight,
          measureToastLayout,
          parseRouteId,
          routeOfItem,
          normalizeItem,
          normalizeExtra,
          normalizeCurrent,
          normalizeCandidates,
          unwrapEnvelope,
          isRpcFailure,
          interpretSetModel,
          clampInt,
          clampMoney,
          clampFloat,
          formatMoneyInput,
          normalizeStringList,
          effectiveState,
          commandLineOf,
          commandCardView,
          receiptOf,
          receiptOfCommandNodeText,
          createCommandNodeWatcher,
          normalizeSettingsView,
          countOf,
          moneyOf,
          currencyOf,
          fromUsd,
          formatMoney,
          convertCurrency,
          normalizeOptions,
          normalizeModels,
          normalizeModelInfo,
          normalizeDoctor,
          normalizePreview,
          diffSettings,
          interpretUpdate,
          turnNumberOf,
          slotTurnNumber,
          isAdviceTurnReady,
          truncateText,
          normalizeAdviceItems,
          formatCount,
          triggerLabel,
          formatClock,
          traceTextOf,
          createStore,
          tOf,
        };
      }

      return buildAdvisorModel;
    };
  },
});
