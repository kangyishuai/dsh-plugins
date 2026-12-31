// @ts-check
// client 半的**回溯模型层**（chunk）：状态 store、cut 解析、草稿/召回、候选项与结果的归一化、
// 预览/影响面判定、格式化与审计/救援/回收站数据的形状收口（69 个纯函数与 2 个 store hook）。
//
// 为什么独立成文件（ADR 0030 Stage 6a，session-rewind 第二轮）：这一层 1,490 行，几乎全是
// 「输入 → 输出」的纯逻辑，只依赖 React（两个 store hook）与少量模块级常量。
// client 侧保留同名转发包装（chunk 未就绪返回空值），调用点一行不改。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-session-rewind/client.rewind-model.js",
  factory() {
    /**
     * @param {Record<string, any>} deps
     * @returns {Record<string, Function>}
     */
    return function createRewindModel(deps) {
      var PREF_DEFAULTS = deps.PREF_DEFAULTS;
      var PAGE_SIZE_MAX = deps.PAGE_SIZE_MAX;
      var RECALL_LIMIT = deps.RECALL_LIMIT;
      var RECALL_TTL_MS = deps.RECALL_TTL_MS;
      var CARET_LINE_RATIO = deps.CARET_LINE_RATIO;
      var DRAWER_TABS = deps.DRAWER_TABS;
      var DoubleEscape = deps.DoubleEscape;
      var useStore = deps.useStore;
      function createStore(/** @type {any} */ initial) {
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
      // 纯函数（顶部，vm 测试通过 exports.__test 覆盖）
      // ------------------------------------------------------------------

      /** 节点在顺序上的比较键：优先 anchorSeq，退化到 data.seq。 */
      function anchorOf(/** @type {any} */ node) {
        if (!node) return undefined;
        if (typeof node.anchorSeq === "number") return node.anchorSeq;
        const data = node.data;
        return data && typeof data.seq === "number" ? data.seq : undefined;
      }

      /**
       * 从一条 marker 节点还原一次裁剪：[targetSeq, markerSeq]。
       * marker = kind ∈ {user, steering} 且 data.source.kind === 'session-rewind'，
       * 且 data.source.targetSeq 是数字；markerSeq 取该节点自己的 data.seq。
       */
      function cutOfMarkerNode(/** @type {any} */ node) {
        if (!node || typeof node !== "object") return undefined;
        if (node.kind !== "user" && node.kind !== "steering") return undefined;
        const data = node.data;
        const source = data?.source;
        if (source?.kind !== "session-rewind") return undefined;
        if (typeof source.targetSeq !== "number") return undefined;
        const markerSeq = typeof data.seq === "number" ? data.seq : anchorOf(node);
        if (typeof markerSeq !== "number") return undefined;
        return { targetSeq: source.targetSeq, markerSeq: markerSeq };
      }

      function cutKey(/** @type {any} */ cut) {
        return `${cut.targetSeq}:${cut.markerSeq}`;
      }

      /** 合并去重两组 cut。 */
      function mergeCuts(/** @type {any} */ left, /** @type {any} */ right) {
        /** @type {Set<string>} */
        const seen = new Set();
        /** @type {any[]} */
        const out = [];
        /** @type {any[]} */
        let all = [];
        if (Array.isArray(left)) all = all.concat(left);
        if (Array.isArray(right)) all = all.concat(right);
        for (let i = 0; i < all.length; i += 1) {
          const cut = all[i];
          if (!cut || typeof cut.targetSeq !== "number" || typeof cut.markerSeq !== "number")
            continue;
          const key = cutKey(cut);
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ targetSeq: cut.targetSeq, markerSeq: cut.markerSeq });
        }
        return out;
      }

      /**
       * 扫描一组节点里所有 marker，得到全部 cut。
       *
       * 0.2.2-rc.1 的 Chat 只把 `surfaceOp: "append"` 的 user/message 渲染成节点，
       * 回溯 marker 是 `replace`，不会出现在这里——所以这条路径本版恒为空数组。
       * 真正的 cut 来自宿主 `sessionRewind/cuts`（cutsRef）。保留扫描是为了未来
       * Chat 开始渲染 replacement 节点时的前向兼容；两边合并去重。
       */
      function collectCuts(/** @type {any} */ nodes) {
        /** @type {any[]} */
        const out = [];
        const seen = new Set();
        if (!nodes) return out;
        const list = Array.isArray(nodes) ? nodes : Array.from(nodes);
        for (let i = 0; i < list.length; i += 1) {
          const cut = cutOfMarkerNode(list[i]);
          if (!cut) continue;
          const key = cutKey(cut);
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(cut);
        }
        return out;
      }

      /** 节点是否落在任一 cut 的闭区间内。 */
      function inCut(/** @type {any} */ node, /** @type {any} */ cuts) {
        if (!Array.isArray(cuts) || cuts.length === 0) return false;
        const anchor = anchorOf(node);
        if (typeof anchor !== "number") return false;
        for (let i = 0; i < cuts.length; i += 1) {
          const cut = cuts[i];
          if (cut && cut.targetSeq <= anchor && anchor <= cut.markerSeq) return true;
        }
        return false;
      }

      /** 浅拷贝并标记 hidden（已 hidden 则原样返回，避免无谓的新引用）。 */
      function hiddenNode(/** @type {any} */ node) {
        if (!node) return node;
        if (node.visibility === "hidden") return node;
        return Object.assign({}, node, { visibility: "hidden" });
      }

      /**
       * 解析一个 chat builder 当前应该绑定到哪个会话（USIM-U3-01）。
       *
       * 冷启动（宿主重启）时 view builder 可能在「当前会话未知」时创建（`initialSessionId`
       * 为 null）；之后 seedCuts 触发的 rebuild 会把 `activeSessionId` 设为正确会话，所以优先用
       * rebuild 时的会话 id，其次用已经记住的 id，最后回落到创建时的 id。
       * @param {string | null} rememberedSessionId
       * @param {string | null} activeSessionId
       * @param {string | null} initialSessionId
       * @returns {string | null}
       */
      function resolveCutSession(rememberedSessionId, activeSessionId, initialSessionId) {
        const candidates = [activeSessionId, rememberedSessionId, initialSessionId];
        for (let i = 0; i < candidates.length; i += 1) {
          const value = candidates[i];
          if (typeof value === "string" && value !== "") return value;
        }
        return null;
      }

      /**
       * 取某个 chat builder 应该用的宿主 cuts；返回空数组表示「此刻还不知道」。
       * @param {string | null} rememberedSessionId
       * @param {string | null} activeSessionId
       * @param {string | null} initialSessionId
       * @param {any} cutsRef
       * @returns {any[]}
       */
      function cutsForSession(rememberedSessionId, activeSessionId, initialSessionId, cutsRef) {
        const sessionId = resolveCutSession(rememberedSessionId, activeSessionId, initialSessionId);
        if (sessionId === null || !cutsRef || typeof cutsRef.get !== "function") return [];
        const list = cutsRef.get(sessionId);
        return Array.isArray(list) ? list : [];
      }

      /** cut 集合签名，用于判断是否需要全量重建。 */
      function signatureOfCuts(/** @type {any} */ cuts) {
        if (!Array.isArray(cuts)) return "[]";
        return JSON.stringify(cuts.map(cutKey).sort());
      }

      /** 一条消息节点的纯文本（所有 text block 连接）。 */
      function textOfMessage(/** @type {any} */ data) {
        if (!data || !Array.isArray(data.content)) return "";
        let out = "";
        for (let i = 0; i < data.content.length; i += 1) {
          const block = data.content[i];
          if (block && block.type === "text" && typeof block.text === "string") out += block.text;
        }
        return out;
      }

      /** 预览文本，默认截到 80 字符。 */
      function previewOf(/** @type {any} */ text, /** @type {any} */ max) {
        const limit = typeof max === "number" && max > 0 ? max : 80;
        const value = typeof text === "string" ? text : "";
        return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
      }

      /** 相对时间 → {key, params}，交给 t() 渲染。 */
      function relativeOf(/** @type {any} */ time, /** @type {any} */ now) {
        if (typeof time !== "number") return { key: "relative.justNow", params: {} };
        const current = typeof now === "number" ? now : Date.now();
        let diff = current - time;
        if (diff < 0) diff = 0;
        const minutes = Math.floor(diff / 60000);
        if (minutes < 1) return { key: "relative.justNow", params: {} };
        if (minutes < 60) return { key: "relative.minutes", params: { n: minutes } };
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return { key: "relative.hours", params: { n: hours } };
        const days = Math.floor(hours / 24);
        return { key: "relative.days", params: { n: days } };
      }

      /**
       * 宿主错误码 → locale 键。host 只给 code（可能带 session-rewind/ 前缀）。
       */
      function errorTextKey(/** @type {any} */ code) {
        const raw = typeof code === "string" ? code : "";
        const short =
          raw.indexOf("session-rewind/") === 0 ? raw.slice("session-rewind/".length) : raw;
        switch (short) {
          case "busy":
            return "error.busy";
          case "not-found":
            return "error.notFound";
          case "inert":
            return "error.inert";
          case "bad-target":
            return "error.badTarget";
          case "not-on-surface":
            return "error.notOnSurface";
          case "files-conflict":
            return "error.filesConflict";
          case "files-unavailable":
            return "error.filesUnavailable";
          case "files-rescue-failed":
            return "error.filesRescueFailed";
          case "files-failed":
            return "error.filesFailed";
          case "rescue-not-found":
            return "error.rescueNotFound";
          case "trash-not-found":
            return "error.trashNotFound";
          case "storage-unavailable":
            return "error.storageUnavailable";
          case "config-invalid":
            return "error.configInvalid";
          case "failed":
            return "error.failed";
          default:
            return "error.generic";
        }
      }

      /**
       * 从 `restoreTrash` 的部分失败错误里取出「已恢复 / 失败」数量。
       *
       * 服务端在部分文件恢复失败时抛 `files-failed`，把完整结果放在
       * `error.details.files = { restored, failed, safetyRescueId }`（service.js / files.js）。
       * 客户端原来在 catch 里只报通用错误、且不刷新列表，丢掉了「已恢复 N 个」（复审 N4）。
       * @param {any} error
       * @returns {{ restored: number, failed: number } | null}
       */
      function trashPartialOf(/** @type {any} */ error) {
        const files = error && typeof error === "object" ? error.details?.files : null;
        if (!files || typeof files !== "object") return null;
        const restored = Array.isArray(files.restored) ? files.restored.length : 0;
        const failed = Array.isArray(files.failed) ? files.failed.length : 0;
        if (restored === 0 && failed === 0) return null;
        return { restored: restored, failed: failed };
      }

      /** 双击（Esc Esc）状态机：同一会话、在 intervalMs 内的第二次按返回 true。 */
      function createDoubleEscape(/** @type {any} */ intervalMs) {
        return new DoubleEscape(intervalMs);
      }

      // ------------------------------------------------------------------
      // 客户端偏好 / 预览 / 抽屉数据的纯函数（vm 单测通过 exports.__test 覆盖）
      // ------------------------------------------------------------------

      /** localStorage 偏好键；版本化，方便未来迁移。 */
      /** 跨视图广播键：某个视图回溯成功后写入，其它视图据此重新拉宿主 cuts。 */
      /**
       * 解析跨视图广播载荷（脏数据一律返回 null）。
       * @param {any} raw localStorage 里的字符串
       * @returns {{sessionId: string, targetSeq: number|null, markerSeq: number|null, at: number} | null}
       */
      function parseCutBroadcast(raw) {
        if (typeof raw !== "string" || raw === "") return null;
        let value;
        try {
          value = JSON.parse(raw);
        } catch (_error) {
          return null;
        }
        if (!value || typeof value !== "object") return null;
        const sessionId = typeof value.sessionId === "string" ? value.sessionId : "";
        if (sessionId === "") return null;
        return {
          sessionId: sessionId,
          targetSeq: typeof value.targetSeq === "number" ? value.targetSeq : null,
          markerSeq: typeof value.markerSeq === "number" ? value.markerSeq : null,
          at: typeof value.at === "number" ? value.at : 0,
        };
      }

      const PAGE_SIZE_MIN = 20;
      /**
      // 设置已迁到独立设置分节（设置 → 会话回溯），抽屉只保留会话级数据。
      /** 图片 media type → 文件扩展名（与宿主 composer 的图片白名单一致）。 */
      /** @type {Record<string, string>} */
      const IMAGE_EXTENSIONS = {
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/webp": "webp",
        "image/gif": "gif",
      };

      /** 把任意值收成 [min, max] 内的整数；无效值用 fallback。 */
      function clampInt(
        /** @type {any} */ value,
        /** @type {any} */ min,
        /** @type {any} */ max,
        /** @type {any} */ fallback,
      ) {
        const n = typeof value === "number" ? value : Number(value);
        if (!Number.isFinite(n)) return fallback;
        const rounded = Math.round(n);
        if (rounded < min) return min;
        if (rounded > max) return max;
        return rounded;
      }

      /**
       * 规整客户端偏好（localStorage 里可能是旧版本、脏数据或非对象）。
       * @param {any} raw
       * @returns {{ defaultMode: "chat" | "both", pageSize: number, confirmOnList: boolean, recallEnabled: boolean }}
       */
      function sanitizePrefs(raw) {
        const source = raw && typeof raw === "object" ? raw : {};
        return {
          defaultMode: source.defaultMode === "both" ? "both" : "chat",
          pageSize: clampInt(source.pageSize, PAGE_SIZE_MIN, PAGE_SIZE_MAX, PREF_DEFAULTS.pageSize),
          confirmOnList: source.confirmOnList !== false,
          recallEnabled: source.recallEnabled !== false,
        };
      }

      // ------------------------------------------------------------------
      // 输入历史召回（非破坏性）：纯数据部分
      // ------------------------------------------------------------------

      /**
      /**
       * 把宿主 `sessionRewind/candidates` 的一页（新→旧）转成召回历史（旧→新）。
       * host 已经过滤掉非真人消息、已被 compaction 遮蔽的消息，这里只补两件事：
       * 丢掉空文本、截到 RECALL_LIMIT。
       * @param {any} candidates
       * @returns {Array<{seq: number, text: string}>}
       */
      function historyFromCandidates(candidates) {
        const source = Array.isArray(candidates) ? candidates : [];
        /** @type {Array<{seq: number, text: string}>} */
        const out = [];
        for (let i = 0; i < source.length; i += 1) {
          const item = source[i];
          if (!item || typeof item.seq !== "number") continue;
          const text = typeof item.text === "string" ? item.text : "";
          if (text.trim() === "") continue;
          out.push({ seq: item.seq, text: text });
        }
        /* host 给的是新→旧；召回要按时间升序（末尾最新） */
        out.reverse();
        return out.slice(-RECALL_LIMIT);
      }

      /**
       * 是否是召回手势：裸 ↑/↓、无组合键、非输入法组合、尚未被别的监听者消费。
       * 宿主在 fixed input 通道里已经算好 composing/defaultPrevented，这里只做判定。
       * @param {any} gesture
       * @returns {boolean}
       */
      function isRecallGesture(gesture) {
        if (!gesture || typeof gesture !== "object") return false;
        if (gesture.code !== "ArrowUp" && gesture.code !== "ArrowDown") return false;
        if (gesture.control || gesture.alt || gesture.shift || gesture.meta) return false;
        if (gesture.composing) return false;
        if (gesture.defaultPrevented) return false;
        return true;
      }

      /**
       * DSH 0.3.0 的空草稿 ↑ 在编辑器内先处理，原生历史包含已撤回的消息。
       * 只在该入口存在时把空草稿的起步键交给插件。普通编辑和菜单继续走宿主。
       * @param {any} event
       * @param {(id: string) => any} facadeOf
       * @param {string} modalSelector
       */
      function nativeRecallInput(event, facadeOf, modalSelector) {
        const target = event.target;
        if (
          event.code !== "ArrowUp" ||
          event.isComposing ||
          event.keyCode === 229 ||
          event.defaultPrevented ||
          event.ctrlKey ||
          event.altKey ||
          event.shiftKey ||
          event.metaKey ||
          !target?.matches?.("[data-composer-input]") ||
          target.closest("[inert]") ||
          target.ownerDocument.querySelector(modalSelector)
        )
          return null;
        const id = target
          .closest("[data-conversation-session]")
          ?.getAttribute("data-conversation-session");
        const facade = id && facadeOf(id);
        if (typeof facade?.recallHistory !== "function" || facade.snapshot?.draft !== "")
          return null;
        return {
          type: "keydown",
          gesture: { code: event.code },
          context: { target, region: "editable", modal: null },
          consume() {
            event.preventDefault();
            event.stopPropagation();
          },
        };
      }

      /**
       * 浏览一步（纯函数）：
       * - `index === -1` 表示停在「正在编辑的那一行」；
       * - `saved` 是开始浏览前用户自己的草稿，一路 ↓ 到底时原样还回去；
       * - `restore !== null` 表示这一步要写回的文本（live line），否则按 index 取历史。
       * @param {{index: number, saved: string}} state
       * @param {"ArrowUp" | "ArrowDown"} code
       * @param {number} total 历史条数
       * @param {string} draft 当前草稿
       * @returns {{index: number, saved: string, restore: string | null}}
       */
      function recallStep(state, code, total, draft) {
        const index = state ? state.index : -1;
        const saved = state ? state.saved : "";
        if (total <= 0) return { index: -1, saved: "", restore: null };
        if (code === "ArrowUp") {
          if (index < 0) return { index: total - 1, saved: draft || "", restore: null };
          return { index: Math.max(0, index - 1), saved: saved, restore: null };
        }
        if (index < 0) return { index: -1, saved: "", restore: null };
        const next = index + 1;
        if (next >= total) return { index: -1, saved: "", restore: saved };
        return { index: next, saved: saved, restore: null };
      }

      /**
       * 光标是否贴着输入框的首行 / 末行（只看矩形，便于单测）。
       *
       * 返回两个独立的布尔值而不是一个枚举：单行草稿的「首行」就是「末行」，
       * 用枚举会丢掉其中一个（↑ 能用、↓ 反而被挡住的经典 bug）。
       * @param {any} rect 光标的 getBoundingClientRect()
       * @param {any} box 输入框的 getBoundingClientRect()
       * @param {number} lineHeight 行高（px）
       * @returns {{first: boolean, last: boolean}}
       */
      function caretEdges(rect, box, lineHeight) {
        const none = { first: false, last: false };
        if (!rect || !box) return none;
        if (
          typeof rect.top !== "number" ||
          typeof rect.bottom !== "number" ||
          typeof box.top !== "number" ||
          typeof box.bottom !== "number"
        )
          return none;
        const line = typeof lineHeight === "number" && lineHeight > 0 ? lineHeight : 20;
        const tolerance = line * CARET_LINE_RATIO;
        return {
          first: rect.top - box.top <= tolerance,
          last: box.bottom - rect.bottom <= tolerance,
        };
      }

      /**
       * 每会话的召回历史缓存：`peek` 拿旧值（立刻可用），`fresh` 判断要不要后台刷新。
       * 宿主会话日志是唯一事实来源，这里只缓存它的投影。
       * @param {() => number} [now] 可注入的时钟，便于单测
       */
      function createRecallCache(now) {
        const clock = typeof now === "function" ? now : Date.now;
        /** @type {Map<string, {items: Array<{seq: number, text: string}>, at: number}>} */
        const entries = new Map();

        /** @param {any} sessionId */
        function keyOf(sessionId) {
          return typeof sessionId === "string" ? sessionId : "";
        }

        return {
          /** 最近一次读到的历史（可能已过期；没有时 undefined）。 */
          peek(/** @type {any} */ sessionId) {
            const entry = entries.get(keyOf(sessionId));
            return entry ? entry.items : undefined;
          },
          /** 是否还在保鲜期内。 */
          fresh(/** @type {any} */ sessionId) {
            const entry = entries.get(keyOf(sessionId));
            if (!entry) return false;
            return clock() - entry.at < RECALL_TTL_MS;
          },
          /** 写入一页历史。 */
          set(/** @type {any} */ sessionId, /** @type {any} */ items) {
            entries.set(keyOf(sessionId), {
              items: Array.isArray(items) ? items : [],
              at: clock(),
            });
          },
          /** 回溯/切换后丢弃缓存，下一次按键重新拉。 */
          forget(/** @type {any} */ sessionId) {
            entries.delete(keyOf(sessionId));
          },
        };
      }

      /** 千分位整数（token 估算展示用）。 */
      function formatCount(/** @type {any} */ value) {
        const n =
          typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
        const text = String(n);
        let out = "";
        for (let i = 0; i < text.length; i += 1) {
          const remaining = text.length - i;
          if (i > 0 && remaining % 3 === 0) out += ",";
          out += text[i];
        }
        return out;
      }

      /** 人类可读的字节数（1 位小数，>=10 时取整）。 */
      function formatBytes(/** @type {any} */ value) {
        const n = typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
        if (n < 1024) return `${Math.round(n)} B`;
        const units = ["KB", "MB", "GB", "TB"];
        let size = n / 1024;
        let index = 0;
        while (size >= 1024 && index < units.length - 1) {
          size /= 1024;
          index += 1;
        }
        return `${size >= 10 ? Math.round(size) : Math.round(size * 10) / 10} ${units[index]}`;
      }

      /** 时刻 → `HH:MM`（本地时区；无效值返回空串）。 */
      function formatClock(/** @type {any} */ time) {
        if (typeof time !== "number" || !Number.isFinite(time)) return "";
        const date = new Date(time);
        if (Number.isNaN(date.getTime())) return "";
        const hours = String(date.getHours()).padStart(2, "0");
        const minutes = String(date.getMinutes()).padStart(2, "0");
        return `${hours}:${minutes}`;
      }

      /** 时刻 → `MM-DD HH:MM`（本地时区；无效值返回空串）。 */
      function formatDateTime(/** @type {any} */ time) {
        if (typeof time !== "number" || !Number.isFinite(time)) return "";
        const date = new Date(time);
        if (Number.isNaN(date.getTime())) return "";
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        return `${month}-${day} ${formatClock(time)}`;
      }

      /** 统一 path 列表：接受字符串数组或 `{path, bytes, reason}` 对象数组。 */
      function normalizePathList(/** @type {any} */ raw) {
        /** @type {any[]} */
        const out = [];
        if (!Array.isArray(raw)) return out;
        for (let i = 0; i < raw.length; i += 1) {
          const item = raw[i];
          if (typeof item === "string") {
            out.push({ path: item, bytes: 0, reason: "" });
            continue;
          }
          if (item && typeof item === "object" && typeof item.path === "string") {
            out.push({
              path: item.path,
              bytes: typeof item.bytes === "number" ? item.bytes : 0,
              reason: typeof item.reason === "string" ? item.reason : "",
            });
          }
        }
        return out;
      }

      /**
       * 文件还原列表：在通用 path 形状上带 `deleted`（当前不存在、将按记录重建，AUD-REW-02）。
       * 其它列表（trash/skipped/conflicts/failed）保持通用形状不变。
       * @param {any} raw
       * @returns {any[]}
       */
      function normalizeRestoreList(raw) {
        const list = normalizePathList(raw);
        for (let i = 0; i < list.length; i += 1) list[i].deleted = false;
        if (!Array.isArray(raw)) return list;
        let index = 0;
        for (let i = 0; i < raw.length; i += 1) {
          const item = raw[i];
          if (typeof item === "string") {
            index += 1;
            continue;
          }
          if (!item || typeof item !== "object" || typeof item.path !== "string") continue;
          if (list[index]) list[index].deleted = item.deleted === true;
          index += 1;
        }
        return list;
      }

      /**
       * preview.files 的归一化形状（任何字段缺失都退化为空/0）。
       * @param {any} value
       * @returns {any}
       */
      function normalizeFiles(value) {
        const source = value && typeof value === "object" ? value : {};
        return {
          available: source.available === true,
          tracked: source.tracked === true,
          totalBytes: typeof source.totalBytes === "number" ? source.totalBytes : 0,
          restore: normalizeRestoreList(source.restore),
          trash: normalizePathList(source.trash),
          skipped: normalizePathList(source.skipped),
          conflicts: normalizePathList(source.conflicts),
        };
      }

      /**
       * `sessionRewind/preview` 响应 → 客户端使用的稳定形状。
       * 未知/缺字段一律退化，保证 RPC 升级期也渲染得出来。
       * @param {any} value
       * @returns {any}
       * 会话状态变更提示（plan/goal/todo/模型…）。 @param {any} value
       */
      function normalizeStateChanges(value) {
        /** @type {any[]} */
        const out = [];
        const source = Array.isArray(value) ? value : [];
        for (let i = 0; i < source.length; i += 1) {
          const item = source[i];
          if (!item || typeof item !== "object") continue;
          if (typeof item.labelKey !== "string") continue;
          out.push({
            type: typeof item.type === "string" ? item.type : "",
            labelKey: item.labelKey,
            count: typeof item.count === "number" && item.count > 0 ? item.count : 1,
          });
        }
        return out;
      }

      function normalizePreview(/** @type {any} */ value) {
        const source = value && typeof value === "object" ? value : {};
        const target = source.target && typeof source.target === "object" ? source.target : {};
        const chat = source.chat && typeof source.chat === "object" ? source.chat : {};
        const targetSeq =
          typeof target.seq === "number"
            ? target.seq
            : typeof source.targetSeq === "number"
              ? source.targetSeq
              : null;
        /** @type {any[]} */
        const warnings = [];
        if (Array.isArray(source.warnings)) {
          for (let i = 0; i < source.warnings.length; i += 1) {
            const warning = source.warnings[i];
            if (!warning || typeof warning !== "object") continue;
            const message = typeof warning.message === "string" ? warning.message : "";
            if (message === "") continue;
            warnings.push({
              code: typeof warning.code === "string" ? warning.code : "",
              message: message,
            });
          }
        }
        return {
          sessionId: typeof source.sessionId === "string" ? source.sessionId : null,
          targetSeq: targetSeq,
          target: {
            seq: targetSeq,
            time: typeof target.time === "number" ? target.time : null,
            preview: typeof target.preview === "string" ? target.preview : "",
            text: typeof target.text === "string" ? target.text : "",
            images: normalizeImages(target.images),
          },
          chat: {
            removedCount: typeof chat.removedCount === "number" ? chat.removedCount : 0,
            removedMessageCount:
              typeof chat.removedMessageCount === "number"
                ? chat.removedMessageCount
                : typeof chat.removedCount === "number"
                  ? chat.removedCount
                  : 0,
            tokens: typeof chat.tokens === "number" ? chat.tokens : 0,
            crossesOpenToolCall: chat.crossesOpenToolCall === true,
            reachable: chat.reachable !== false,
          },
          stateChanges: normalizeStateChanges(source.stateChanges ?? chat.stateChanges),
          files: normalizeFiles(source.files),
          warnings: warnings,
        };
      }

      /**
       * 文件模式的可用性：不可用时给出禁用的文案键与参数。
       * @param {any} preview 归一化后的 preview（null 表示还没拿到）
       * @returns {{ available: boolean, reasonKey: string | null, reasonParams: any }}
       */
      function fileModeState(preview) {
        if (!preview?.files) {
          return { available: false, reasonKey: "confirm.filesUnavailable", reasonParams: {} };
        }
        const files = preview.files;
        if (files.conflicts.length > 0) {
          return {
            available: false,
            reasonKey: "confirm.filesConflicts",
            reasonParams: { n: files.conflicts.length },
          };
        }
        if (!files.available) {
          const warnings = Array.isArray(preview.warnings) ? preview.warnings : [];
          const blocking = warnings.some((/** @type {any} */ warning) => {
            const code = warning && typeof warning.code === "string" ? warning.code : "";
            return (
              code === "tracking-disabled" ||
              code === "cwd-missing" ||
              code === "files-unavailable" ||
              code === "storage-unavailable"
            );
          });
          // 记录过文件改动、但全部已满足目标态（例如第二次回溯到同一目标）时，
          // 说明「无文件变更」，而不是「无法回退文件」；但「只有被跳过的文件」不能暗示没改过文件。
          return {
            available: false,
            reasonKey:
              blocking || files.skipped.length > 0
                ? "confirm.filesUnavailable"
                : "confirm.filesNone",
            reasonParams: {},
          };
        }
        if (files.restore.length + files.trash.length === 0) {
          return { available: false, reasonKey: "confirm.filesNone", reasonParams: {} };
        }
        return { available: true, reasonKey: null, reasonParams: {} };
      }

      /** 偏好里的默认模式 → 本次真正可用的模式（文件不可用时退回 chat）。 */
      function effectiveMode(/** @type {any} */ prefMode, /** @type {any} */ preview) {
        if (prefMode === "both" && fileModeState(preview).available) return "both";
        return "chat";
      }

      /** 从预览或错误 details 里取出冲突路径。 */
      function conflictPathsOf(/** @type {any} */ source) {
        if (!source || typeof source !== "object") return [];
        const raw = Array.isArray(source.conflicts)
          ? source.conflicts
          : source.files && Array.isArray(source.files.conflicts)
            ? source.files.conflicts
            : [];
        return normalizePathList(raw).map((item) => item.path);
      }

      /** 从错误 details 里取出失败路径（details.failed 或 details.files.failed）。 */
      function failedPathsOf(/** @type {any} */ details) {
        if (!details || typeof details !== "object") return [];
        const raw = Array.isArray(details.failed)
          ? details.failed
          : details.files && Array.isArray(details.files.failed)
            ? details.files.failed
            : [];
        return normalizePathList(raw).map((item) => item.path);
      }

      // ------------------------------------------------------------------
      // AUD-REW-06/07/08/16：确认框可恢复性 / 焦点陷阱 / 跳过原因 / 诊断文案（纯函数）
      // ------------------------------------------------------------------

      /** 已知的跳过原因 → locale 键（AUD-REW-04）。 */
      /** @type {Record<string, string>} */
      const SKIP_REASON_KEYS = Object.freeze({
        "too-large": "skip.reason.too-large",
        binary: "skip.reason.binary",
        symlink: "skip.reason.symlink",
        excluded: "skip.reason.excluded",
        "outside-cwd": "skip.reason.outside-cwd",
        "not-a-file": "skip.reason.not-a-file",
        unreadable: "skip.reason.unreadable",
        "invalid-path": "skip.reason.invalid-path",
        "invalid-cwd": "skip.reason.invalid-cwd",
        "storage-full": "skip.reason.storage-full",
      });

      /** 一条跳过原因的文案键（未知原因落到 other）。 */
      function skipReasonKey(/** @type {any} */ reason) {
        return typeof reason === "string" && SKIP_REASON_KEYS[reason] !== undefined
          ? SKIP_REASON_KEYS[reason]
          : "skip.reason.other";
      }

      /**
       * 按原因汇总被跳过的文件（AUD-REW-04：预览展示原因与数量，而不是一句「未追踪」）。
       * @param {any} files normalizeFiles 的结果
       * @returns {Array<{reason: string, key: string, count: number}>}
       */
      function skippedReasonSummary(files) {
        const list = files && Array.isArray(files.skipped) ? files.skipped : [];
        /** @type {Map<string, number>} */
        const counts = new Map();
        for (let i = 0; i < list.length; i += 1) {
          const reason =
            typeof list[i].reason === "string" && list[i].reason !== "" ? list[i].reason : "other";
          counts.set(reason, (counts.get(reason) ?? 0) + 1);
        }
        return [...counts.entries()]
          .map(([reason, count]) => ({ reason: reason, key: skipReasonKey(reason), count: count }))
          .sort((left, right) => right.count - left.count || (left.reason < right.reason ? -1 : 1));
      }

      /**
       * 确认框的「可恢复」说明（AUD-REW-06 / ADR 0002）：消息永远可找回；文件模式额外说明
       * 救援点与回收站。返回 locale 键数组（渲染成一行里的多段）。
       * @param {any} preview
       * @param {any} mode
       * @returns {string[]}
       */
      function recoverableHintKeys(preview, mode) {
        const keys = ["confirm.recoverable"];
        if (mode === "both" && preview?.files?.tracked === true)
          keys.push("confirm.recoverableFiles");
        return keys;
      }

      /** 模态里可聚焦的元素选择器（焦点陷阱用；与宿主 Modal 的约定保持一致）。 */
      /**
       * 焦点陷阱的「下一个目标」：在首/尾或焦点跑出容器时环绕（AUD-REW-07）。
       * @param {number} total 可聚焦元素数
       * @param {number} current 当前焦点下标（-1 = 不在容器里）
       * @param {boolean} shiftKey
       * @returns {number | null} 需要强制聚焦的下标；null 表示交给浏览器默认行为
       */
      function focusWrapIndex(total, current, shiftKey) {
        if (!Number.isSafeInteger(total) || total <= 0) return null;
        if (current === -1) return shiftKey ? total - 1 : 0;
        if (shiftKey && current === 0) return total - 1;
        if (!shiftKey && current === total - 1) return 0;
        return null;
      }

      /**
       * 诊断项标题：有 nameKey 就一律走 locale（host 与 client 同一个包版本，键集一致）；
       * 没有 nameKey（旧 host）时退回英文 name（AUD-REW-16）。
       */
      function healthCheckLabel(/** @type {any} */ check, /** @type {any} */ t) {
        if (check && typeof check.nameKey === "string" && check.nameKey !== "") {
          return t(check.nameKey);
        }
        return check && typeof check.name === "string" ? check.name : "";
      }

      /** 诊断项 detail：有 detailKey 走 locale + params；否则用 host 的 detail（路径/统计）。 */
      function healthCheckDetail(/** @type {any} */ check, /** @type {any} */ t) {
        if (check && typeof check.detailKey === "string" && check.detailKey !== "") {
          return t(check.detailKey, check.detailParams || {});
        }
        return check && typeof check.detail === "string" ? check.detail : "";
      }

      /** `sessionRewind/trash` 响应 → 回收站操作数组（AUD-REW-08）。 */
      function normalizeTrashOps(/** @type {any} */ value) {
        const source = value && typeof value === "object" ? value : {};
        /** @type {any[]} */
        const out = [];
        if (!Array.isArray(source.operations)) return out;
        for (let i = 0; i < source.operations.length; i += 1) {
          const item = source.operations[i];
          if (!item || typeof item !== "object") continue;
          const id =
            typeof item.id === "string"
              ? item.id
              : typeof item.id === "number"
                ? String(item.id)
                : "";
          if (id === "") continue;
          const paths = normalizePathList(item.paths).map((entry) => ({
            path: entry.path,
            bytes: entry.bytes,
          }));
          const totalBytes =
            typeof item.totalBytes === "number"
              ? item.totalBytes
              : paths.reduce(
                  (/** @type {number} */ sum, /** @type {any} */ entry) => sum + entry.bytes,
                  0,
                );
          out.push({
            id: id,
            time: typeof item.time === "number" ? item.time : null,
            targetSeq: typeof item.targetSeq === "number" ? item.targetSeq : null,
            rescueId: typeof item.rescueId === "string" ? item.rescueId : null,
            totalBytes: totalBytes,
            paths: paths,
          });
        }
        return out;
      }

      /** `sessionRewind/restoreTrash` 响应 → { restored, failed, safetyRescueId }。 */
      function normalizeTrashResult(/** @type {any} */ value) {
        const source = value && typeof value === "object" ? value : {};
        return {
          restored: normalizePathList(source.restored).map((item) => item.path),
          failed: normalizePathList(source.failed),
          safetyRescueId: typeof source.safetyRescueId === "string" ? source.safetyRescueId : null,
        };
      }

      /** `sessionRewind/clearTrash` 响应 → 影响面（dryRun 与正式清空同一形状）。 */
      function normalizeTrashImpact(/** @type {any} */ value) {
        const source = value && typeof value === "object" ? value : {};
        return {
          dryRun: source.dryRun === true,
          auditId: typeof source.auditId === "string" ? source.auditId : "",
          files: typeof source.files === "number" ? source.files : 0,
          bytes: typeof source.bytes === "number" ? source.bytes : 0,
          paths: normalizePathList(source.paths).map((item) => item.path),
        };
      }

      /**
       * `sessionRewind/candidates` 响应 → { sessionId, candidates, nextCursor }。
       * @param {any} value
       * @returns {any}
       */
      function normalizeCandidatePage(value) {
        const source = value && typeof value === "object" ? value : {};
        /** @type {any[]} */
        const candidates = [];
        if (Array.isArray(source.candidates)) {
          for (let i = 0; i < source.candidates.length; i += 1) {
            const item = source.candidates[i];
            if (!item || typeof item !== "object" || typeof item.seq !== "number") continue;
            candidates.push({
              seq: item.seq,
              index: typeof item.index === "number" ? item.index : i,
              time: typeof item.time === "number" ? item.time : null,
              preview: typeof item.preview === "string" ? item.preview : "",
              text: typeof item.text === "string" ? item.text : "",
              hasFiles: item.hasFiles === true,
              fileCount: typeof item.fileCount === "number" ? item.fileCount : 0,
              reachable: item.reachable !== false,
            });
          }
        }
        let cursor = null;
        if (typeof source.nextCursor === "number") cursor = source.nextCursor;
        else if (typeof source.nextCursor === "string" && source.nextCursor !== "")
          cursor = source.nextCursor;
        return {
          sessionId: typeof source.sessionId === "string" ? source.sessionId : null,
          candidates: candidates,
          nextCursor: cursor,
        };
      }

      /** 把更早一页合并进已有列表（按 seq 去重，保持原顺序）。 */
      function mergeCandidatePages(/** @type {any} */ existing, /** @type {any} */ page) {
        /** @type {any[]} */
        const out = Array.isArray(existing) ? existing.slice() : [];
        const seen = new Set();
        for (let i = 0; i < out.length; i += 1) seen.add(out[i].seq);
        const next = Array.isArray(page) ? page : [];
        for (let j = 0; j < next.length; j += 1) {
          const candidate = next[j];
          if (!candidate || seen.has(candidate.seq)) continue;
          seen.add(candidate.seq);
          out.push(candidate);
        }
        return out;
      }

      /** candidates RPC 的分页参数：limit 来自偏好，q 去掉空白并截断。 */
      function pageParamsOf(
        /** @type {any} */ prefs,
        /** @type {any} */ cursor,
        /** @type {any} */ q,
      ) {
        const safe = sanitizePrefs(prefs);
        /** @type {any} */
        const params = { limit: safe.pageSize };
        if (typeof cursor === "number") params.cursor = cursor;
        const query = typeof q === "string" ? q.trim().slice(0, 200) : "";
        if (query !== "") params.q = query;
        return params;
      }

      /** 已撤回消息条目。 */
      function normalizeGhostItem(/** @type {any} */ value) {
        const item = value && typeof value === "object" ? value : {};
        const kind = item.kind === "user" || item.kind === "assistant" ? item.kind : "tool";
        return {
          seq: typeof item.seq === "number" ? item.seq : null,
          kind: kind,
          time: typeof item.time === "number" ? item.time : null,
          text: typeof item.text === "string" ? item.text : "",
          messageId: typeof item.messageId === "string" ? item.messageId : "",
        };
      }

      /**
       * `sessionRewind/ghost` 响应 → { cuts, nextCursor }。
       * @param {any} value
       * @returns {any}
       */
      function normalizeGhost(value) {
        const source = value && typeof value === "object" ? value : {};
        /** @type {any[]} */
        const cuts = [];
        if (Array.isArray(source.cuts)) {
          for (let i = 0; i < source.cuts.length; i += 1) {
            const cut = source.cuts[i];
            if (!cut || typeof cut !== "object" || typeof cut.targetSeq !== "number") continue;
            /** @type {any[]} */
            const items = [];
            if (Array.isArray(cut.items)) {
              for (let j = 0; j < cut.items.length; j += 1)
                items.push(normalizeGhostItem(cut.items[j]));
            }
            cuts.push({
              targetSeq: cut.targetSeq,
              markerSeq: typeof cut.markerSeq === "number" ? cut.markerSeq : null,
              time: typeof cut.time === "number" ? cut.time : null,
              mode: cut.mode === "both" ? "both" : "chat",
              removedCount: typeof cut.removedCount === "number" ? cut.removedCount : items.length,
              items: items,
            });
          }
        }
        let cursor = null;
        if (typeof source.nextCursor === "number") cursor = source.nextCursor;
        else if (typeof source.nextCursor === "string" && source.nextCursor !== "")
          cursor = source.nextCursor;
        return { cuts: cuts, nextCursor: cursor };
      }

      /** ghost cut 的稳定键（markerSeq 缺失时退化为 targetSeq）。 */
      function ghostCutKey(/** @type {any} */ cut) {
        const marker = typeof cut.markerSeq === "number" ? cut.markerSeq : -1;
        return `${cut.targetSeq}:${marker}`;
      }

      /** 合并更早一页的已撤回分组（按 key 去重）。 */
      function mergeGhostCuts(/** @type {any} */ existing, /** @type {any} */ page) {
        /** @type {any[]} */
        const out = Array.isArray(existing) ? existing.slice() : [];
        const seen = new Set();
        for (let i = 0; i < out.length; i += 1) seen.add(ghostCutKey(out[i]));
        const next = Array.isArray(page) ? page : [];
        for (let j = 0; j < next.length; j += 1) {
          const cut = next[j];
          if (!cut || seen.has(ghostCutKey(cut))) continue;
          seen.add(ghostCutKey(cut));
          out.push(cut);
        }
        return out;
      }

      /** rewind / audit 里的文件回执；null 表示没有文件动作。 */
      function filesReceiptOf(/** @type {any} */ value) {
        if (!value || typeof value !== "object") return null;
        const restored = normalizePathList(value.restored).map((item) => item.path);
        const trashed = normalizePathList(value.trashed).map((item) => item.path);
        return {
          restored: restored,
          trashed: trashed,
          skipped: normalizePathList(value.skipped),
          failed: normalizePathList(value.failed),
          rescueId: typeof value.rescueId === "string" ? value.rescueId : null,
          // `trash-clear` 的审计行把「永久删除几个文件」放在 files.cleared（数字，不是路径数组）。
          cleared: typeof value.cleared === "number" && value.cleared >= 0 ? value.cleared : 0,
        };
      }

      /** 一条审计记录。 */
      function normalizeAuditEntry(/** @type {any} */ value) {
        const entry = value && typeof value === "object" ? value : {};
        const id =
          typeof entry.id === "string"
            ? entry.id
            : typeof entry.id === "number"
              ? String(entry.id)
              : "";
        const action = typeof entry.action === "string" ? entry.action : "";
        // 文件动作（复审 N1）：`rescue-restore` / `trash-restore` / `trash-clear` 这几类行没有
        // `removedMessageCount`（甚至没有 removedCount），动作也不是对话回溯。若按 `mode` 归一化成
        // chat，时间线会显示「对话 · 撤回 0 条上下文记录 · 约 0 token」——把动作本身作为 kind，
        // 渲染层据此换文件口径的徽章/meta。
        const kind =
          action === "rescue-restore" || action === "trash-restore" || action === "trash-clear"
            ? action
            : entry.mode === "both"
              ? "both"
              : "chat";
        return {
          id: id,
          action: action,
          kind: kind,
          time: typeof entry.time === "number" ? entry.time : null,
          targetSeq: typeof entry.targetSeq === "number" ? entry.targetSeq : null,
          markerSeq: typeof entry.markerSeq === "number" ? entry.markerSeq : null,
          mode: entry.mode === "both" ? "both" : "chat",
          removedCount: typeof entry.removedCount === "number" ? entry.removedCount : 0,
          // 0.7.0 及更早的 audit 行只有 removedCount（节点数），没有用户/助手消息口径的
          // removedMessageCount。渲染时要据此换中性文案，不能把节点数标成「用户/助手消息」
          // （复审 N11）。
          removedMessageCountKnown: typeof entry.removedMessageCount === "number",
          removedMessageCount:
            typeof entry.removedMessageCount === "number"
              ? entry.removedMessageCount
              : typeof entry.removedCount === "number"
                ? entry.removedCount
                : 0,
          tokens: typeof entry.tokens === "number" ? entry.tokens : 0,
          files: filesReceiptOf(entry.files),
          rescueId: typeof entry.rescueId === "string" ? entry.rescueId : null,
          // `trash-clear` 行把影响面放在顶层：bytes（实际占用）与 paths（被永久删除的路径）。
          bytes: typeof entry.bytes === "number" && entry.bytes >= 0 ? entry.bytes : 0,
          paths: normalizePathList(entry.paths).map((item) => item.path),
        };
      }

      /** `sessionRewind/audit` 响应 → 审计记录数组。 */
      function normalizeAuditEntries(/** @type {any} */ value) {
        const source = value && typeof value === "object" ? value : {};
        /** @type {any[]} */
        const out = [];
        if (!Array.isArray(source.entries)) return out;
        for (let i = 0; i < source.entries.length; i += 1) {
          const entry = normalizeAuditEntry(source.entries[i]);
          if (entry.id === "") continue;
          out.push(entry);
        }
        // 时间线按时间倒序（新在上）；缺时间戳的排最后。
        out.sort((/** @type {any} */ left, /** @type {any} */ right) => {
          const l = typeof left.time === "number" ? left.time : -1;
          const r = typeof right.time === "number" ? right.time : -1;
          return r - l;
        });
        return out;
      }

      /** 救援点里的单个路径。 */
      function normalizeRescuePaths(/** @type {any} */ raw) {
        /** @type {any[]} */
        const out = [];
        if (!Array.isArray(raw)) return out;
        for (let i = 0; i < raw.length; i += 1) {
          const item = raw[i];
          if (typeof item === "string") {
            out.push({ path: item, existed: true, bytes: 0 });
            continue;
          }
          if (item && typeof item === "object" && typeof item.path === "string") {
            out.push({
              path: item.path,
              existed: item.existed !== false,
              bytes: typeof item.bytes === "number" ? item.bytes : 0,
            });
          }
        }
        return out;
      }

      /** `sessionRewind/rescues` 响应 → 救援点数组。 */
      function normalizeRescues(/** @type {any} */ value) {
        const source = value && typeof value === "object" ? value : {};
        /** @type {any[]} */
        const out = [];
        if (!Array.isArray(source.rescues)) return out;
        for (let i = 0; i < source.rescues.length; i += 1) {
          const item = source.rescues[i];
          if (!item || typeof item !== "object") continue;
          const id =
            typeof item.id === "string"
              ? item.id
              : typeof item.id === "number"
                ? String(item.id)
                : "";
          if (id === "") continue;
          out.push({
            id: id,
            time: typeof item.time === "number" ? item.time : null,
            targetSeq: typeof item.targetSeq === "number" ? item.targetSeq : null,
            paths: normalizeRescuePaths(item.paths),
            completed: item.completed === true,
          });
        }
        return out;
      }

      /** `sessionRewind/restoreRescue` 响应 → { restored, failed }。 */
      function normalizeRescueResult(/** @type {any} */ value) {
        const source = value && typeof value === "object" ? value : {};
        return {
          restored: normalizePathList(source.restored).map((item) => item.path),
          failed: normalizePathList(source.failed),
        };
      }

      /** `sessionRewind/health` 响应 → 诊断视图模型。 */
      function normalizeHealth(/** @type {any} */ value) {
        const source = value && typeof value === "object" ? value : {};
        /** @type {any[]} */
        const checks = [];
        if (Array.isArray(source.checks)) {
          for (let i = 0; i < source.checks.length; i += 1) {
            const check = source.checks[i];
            if (!check || typeof check !== "object") continue;
            if (typeof check.name !== "string") continue;
            checks.push({
              name: check.name,
              nameKey: typeof check.nameKey === "string" ? check.nameKey : "",
              ok: check.ok === true,
              detail: typeof check.detail === "string" ? check.detail : "",
              detailKey: typeof check.detailKey === "string" ? check.detailKey : "",
              detailParams:
                check.detailParams && typeof check.detailParams === "object"
                  ? check.detailParams
                  : {},
            });
          }
        }
        const usage = source.usage && typeof source.usage === "object" ? source.usage : {};
        let version = "";
        if (typeof source.version === "string") version = source.version;
        else if (typeof source.version === "number") version = String(source.version);
        return {
          ok: source.ok === true,
          version: version,
          pluginVersion:
            typeof source.pluginVersion === "string" ? source.pluginVersion.trim() : "",
          // 旧 host 没有 usageAvailable：只在整体健康时信任 usage，失败时不让「0 B」冒充空数据。
          usageAvailable:
            typeof source.usageAvailable === "boolean" ? source.usageAvailable : source.ok === true,
          dataRoot: typeof source.dataRoot === "string" ? source.dataRoot : "",
          checks: checks,
          usage: {
            bytes: typeof usage.bytes === "number" ? usage.bytes : 0,
            entries: typeof usage.entries === "number" ? usage.entries : 0,
            sessions: typeof usage.sessions === "number" ? usage.sessions : 0,
            blobs: typeof usage.blobs === "number" ? usage.blobs : 0,
          },
        };
      }

      /** 图片引用数组（preview.target.images / rewind.target.images）。 */
      function normalizeImages(/** @type {any} */ value) {
        /** @type {any[]} */
        const out = [];
        if (!Array.isArray(value)) return out;
        for (let i = 0; i < value.length; i += 1) {
          const item = value[i];
          if (!item || typeof item !== "object") continue;
          if (typeof item.attachmentId !== "string") continue;
          const mediaType = typeof item.mediaType === "string" ? item.mediaType : "";
          if (mediaType === "") continue;
          out.push({
            attachmentId: item.attachmentId,
            mediaType: mediaType,
            bytes: typeof item.bytes === "number" ? item.bytes : 0,
            width: typeof item.width === "number" ? item.width : 0,
            height: typeof item.height === "number" ? item.height : 0,
            name: typeof item.name === "string" ? item.name : "",
          });
        }
        return out;
      }

      /** 从 rewind 响应里取目标消息的图片引用（新形状 target.images，旧形状 images）。 */
      function imageRefsOf(/** @type {any} */ value) {
        if (!value || typeof value !== "object") return [];
        const target = value.target && typeof value.target === "object" ? value.target : {};
        if (Array.isArray(target.images)) return normalizeImages(target.images);
        return normalizeImages(value.images);
      }

      /** media type → 扩展名；未知类型返回 undefined（跳过该图）。 */
      function mediaExtensionOf(/** @type {any} */ mediaType) {
        if (typeof mediaType !== "string") return undefined;
        const extension = IMAGE_EXTENSIONS[mediaType];
        return typeof extension === "string" ? extension : undefined;
      }

      /** 构造回填 composer 的 File 名（宿主按扩展名识别图片）。 */
      function imageFileName(/** @type {any} */ ref, /** @type {any} */ index) {
        if (ref && typeof ref.name === "string" && ref.name !== "") return ref.name;
        const extension = mediaExtensionOf(ref ? ref.mediaType : undefined) || "img";
        return `image-${(typeof index === "number" ? index : 0) + 1}.${extension}`;
      }

      /**
       * `sessionRewind/rewind` 响应 → 回执视图模型（新旧字段都兼容）。
       * @param {any} value
       * @returns {any}
       */
      function rewindSummaryOf(value) {
        const source = value && typeof value === "object" ? value : {};
        const target = source.target && typeof source.target === "object" ? source.target : {};
        const targetSeq =
          typeof source.targetSeq === "number"
            ? source.targetSeq
            : typeof target.seq === "number"
              ? target.seq
              : null;
        let text = typeof target.text === "string" ? target.text : "";
        if (text === "" && typeof source.text === "string") text = source.text;
        return {
          targetSeq: targetSeq,
          markerSeq: typeof source.markerSeq === "number" ? source.markerSeq : targetSeq,
          removedCount: typeof source.removedCount === "number" ? source.removedCount : 0,
          removedMessageCount:
            typeof source.removedMessageCount === "number"
              ? source.removedMessageCount
              : typeof source.removedCount === "number"
                ? source.removedCount
                : 0,
          tokens: typeof source.tokens === "number" ? source.tokens : 0,
          text: text,
          images: imageRefsOf(source),
          files: filesReceiptOf(source.files),
          cancelledTurn: source.cancelledTurn === true,
          droppedSteering:
            typeof source.droppedSteering === "number" && source.droppedSteering > 0
              ? source.droppedSteering
              : 0,
        };
      }

      /** 抽屉 tab 名归一化（未知值落到「已撤回」）。 */
      function normalizeTab(/** @type {any} */ value) {
        return typeof value === "string" && DRAWER_TABS.indexOf(value) !== -1 ? value : "ghost";
      }

      /** 回溯模式的文案键。 */
      function modeLabelKey(/** @type {any} */ mode) {
        return mode === "both" ? "ghost.mode.both" : "ghost.mode.chat";
      }

      // ------------------------------------------------------------------
      // 可见性层：包装已注册的 chat view builder
      // ------------------------------------------------------------------

      return {
        createStore,
        useStore,
        anchorOf,
        cutOfMarkerNode,
        cutKey,
        mergeCuts,
        collectCuts,
        inCut,
        hiddenNode,
        resolveCutSession,
        cutsForSession,
        signatureOfCuts,
        textOfMessage,
        previewOf,
        relativeOf,
        errorTextKey,
        trashPartialOf,
        createDoubleEscape,
        parseCutBroadcast,
        clampInt,
        sanitizePrefs,
        historyFromCandidates,
        isRecallGesture,
        nativeRecallInput,
        recallStep,
        caretEdges,
        createRecallCache,
        formatCount,
        formatBytes,
        formatClock,
        formatDateTime,
        normalizePathList,
        normalizeRestoreList,
        normalizeFiles,
        normalizeStateChanges,
        normalizePreview,
        fileModeState,
        effectiveMode,
        conflictPathsOf,
        failedPathsOf,
        skipReasonKey,
        skippedReasonSummary,
        recoverableHintKeys,
        focusWrapIndex,
        healthCheckLabel,
        healthCheckDetail,
        normalizeTrashOps,
        normalizeTrashResult,
        normalizeTrashImpact,
        normalizeCandidatePage,
        mergeCandidatePages,
        pageParamsOf,
        normalizeGhostItem,
        normalizeGhost,
        ghostCutKey,
        mergeGhostCuts,
        filesReceiptOf,
        normalizeAuditEntry,
        normalizeAuditEntries,
        normalizeRescuePaths,
        normalizeRescues,
        normalizeRescueResult,
        normalizeHealth,
        normalizeImages,
        imageRefsOf,
        mediaExtensionOf,
        imageFileName,
        rewindSummaryOf,
        normalizeTab,
        modeLabelKey,
      };
    };
  },
});
