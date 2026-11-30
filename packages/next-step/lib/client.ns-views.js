// @ts-check
// client 半的**下一步 UI 组件**（chunk）：决策卡（NextStepTail）、幽灵卡（NextStepGhost）、
// 设置分节（NextStepSettings）与诊断文本。
//
// 为什么独立成文件（ADR 0030 Stage 5e，next-step）：这三个组件占 client.js 1,574 行，
// 依赖 props + 模块级纯函数（卡片归一化 / 阶段判定 / 文案）。方法沿用 Stage 5a/5c/5d：
// 工厂 + 依赖注入，client 侧保留同名转发包装（chunk 未就绪渲染 null）。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-next-step/client.ns-views.js",
  factory() {
    /**
     * @param {Record<string, any>} deps 模块级工具（见 client.js 的调用点）
     * @returns {Record<string, Function>}
     */
    return function createNsViews(deps) {
      var React = deps.React;
      var h = deps.h;
      var answerTextOf = deps.answerTextOf;
      var cardEntries = deps.cardEntries;
      var cardOf = deps.cardOf;
      var decisionOf = deps.decisionOf;
      var emptyKeyedHook = deps.emptyKeyedHook;
      var emptySelectorHook = deps.emptySelectorHook;
      var errorKeyOf = deps.errorKeyOf;
      var fallbackTranslate = deps.fallbackTranslate;
      var firstSentenceOf = deps.firstSentenceOf;
      var formatBytes = deps.formatBytes;
      var GHOST_SUPPRESS_MS = deps.GHOST_SUPPRESS_MS;
      var ghostEntries = deps.ghostEntries;
      var ghostKeyOf = deps.ghostKeyOf;
      var isTurnTailReady = deps.isTurnTailReady;
      var latestCardTurnOf = deps.latestCardTurnOf;
      var now = deps.now;
      var phaseOf = deps.phaseOf;
      var retryFailureOf = deps.retryFailureOf;
      var retryTimeoutOf = deps.retryTimeoutOf;
      var revealedOf = deps.revealedOf;
      var TIMINGS = deps.TIMINGS;
      var turnNumberOf = deps.turnNumberOf;
      /** @param {any} props */
      function NextStepTail(props) {
        const api = props.api;
        const t = typeof props.t === "function" ? props.t : fallbackTranslate;
        const useProjection =
          typeof props.useProjection === "function" ? props.useProjection : emptyKeyedHook;
        const useChat = typeof props.useChat === "function" ? props.useChat : emptySelectorHook;
        const useInput = typeof props.useInput === "function" ? props.useInput : emptySelectorHook;
        const inputActions = props.inputActions;

        const turn = props.turn;
        const turnNumber = turnNumberOf(turn);
        const sessionId = typeof props.sessionId === "string" ? props.sessionId : "";

        const view = useProjection("nextStep");
        const isLastTurn = useChat((/** @type {any} */ snapshot) => {
          const order = snapshot?.timeline?.turnOrder;
          return Array.isArray(order) && order.length > 0
            ? order[order.length - 1] === turnNumber
            : false;
        });
        const useSession =
          typeof props.useSession === "function" ? props.useSession : emptySelectorHook;
        const inputDraft = useInput((/** @type {any} */ input) =>
          input && typeof input.draft === "string" ? input.draft : "",
        );
        const draft = typeof inputDraft === "string" ? inputDraft : "";
        // ⌘/Ctrl+Enter 的门：输入框必须干净（与幽灵提示同一套条件），会话必须空闲。
        const attachmentCount = useInput((/** @type {any} */ input) =>
          input && Array.isArray(input.attachmentIds) ? input.attachmentIds.length : 0,
        );
        const occurrenceCount = useInput((/** @type {any} */ input) =>
          Array.isArray(input?.occurrences) ? input.occurrences.length : 0,
        );
        const inputPhase = useInput((/** @type {any} */ input) =>
          input && typeof input.phase === "string" ? input.phase : "",
        );
        const hasClaim = useInput((/** @type {any} */ input) => Boolean(input?.claim));
        const idle = useSession(
          (/** @type {any} */ session) =>
            Boolean(session) && session.running !== true && !session.removed && !session.subagent,
        );

        // 发送流程要拿「最新」草稿（façade 缺失时的兜底信号），不能读渲染期的旧值。
        const draftRef = React.useRef(draft);
        draftRef.current = draft;

        const pendingState = React.useState(-1);
        const pendingIndex = pendingState[0];
        const setPendingIndex = pendingState[1];
        // 点过之后要回显的那一粒（投影追上之前先记在这里；投影里的 decision.index 优先）。
        const chosenState = React.useState(-1);
        const chosenIndex = chosenState[0];
        const setChosenIndex = chosenState[1];
        const optimisticState = React.useState("");
        const optimistic = optimisticState[0];
        const setOptimistic = optimisticState[1];
        const errorState = React.useState("");
        const errorKey = errorState[0];
        const setErrorKey = errorState[1];
        const expandedState = React.useState(false);
        const expanded = expandedState[0];
        const setExpanded = expandedState[1];
        const moreState = React.useState(false);
        const showMore = moreState[0];
        const setShowMore = moreState[1];
        const summaryRef = React.useRef(/** @type {any} */ (null));
        const cardRef = React.useRef(/** @type {any} */ (null));

        // 「没出卡时」的补生成入口：设置只从宿主 RPC 读（投影里没有 settings）。
        const settingsState = React.useState(/** @type {any} */ (null));
        const settings = settingsState[0];
        const setSettings = settingsState[1];
        // 补生成入口的状态机（USIM-U2-04）：
        //   ""（idle）→ 普通「生成下一步建议」；"loading" → 点了按钮、等 RPC；
        //   "waiting" → 后台还有同回合生成，轮询 generateState 等它结束；"error" → 失败，按钮变「重试」。
        const retryState = React.useState("");
        const retryPhase = retryState[0];
        const setRetryPhase = retryState[1];
        const retryErrorState = React.useState(/** @type {any} */ (null));
        const retryError = retryErrorState[0];
        const setRetryError = retryErrorState[1];
        const retryDetailState = React.useState(false);
        const retryDetailOpen = retryDetailState[0];
        const setRetryDetailOpen = retryDetailState[1];
        const graceState = React.useState(false);
        const grace = graceState[0];
        const setGrace = graceState[1];
        // 每次点「生成 / 重试」的序号：超时或卸载之后晚到的 RPC 回执不能覆盖更新的状态。
        const retryAttemptRef = React.useRef(0);
        const retryTimerRef = React.useRef(/** @type {any} */ (null));
        const retryMountedRef = React.useRef(true);

        const card = cardOf(view, turnNumber);
        const decision = decisionOf(view, turnNumber);
        const revealed = revealedOf(view, turnNumber);
        // 被档位抑制、用户还没要求显示的候选：不渲染卡片，只渲染「生成下一步建议」。
        const hiddenCard = card !== undefined && card !== null && card.shown === false && !revealed;
        // 真正的可见卡（被抑制且未揭示的不算）。放在 effect 之前，补生成入口的 effect 要用它。
        const visibleCard = card !== undefined && card !== null && !hiddenCard ? card : null;

        // 只有「最新一轮且没有卡」才需要读设置（决定要不要画补生成按钮），
        // 历史轮次不读，避免一个长会话里每个 turn-tail 都发一次 RPC。
        React.useEffect(() => {
          if (!api || typeof api.settings !== "function") return undefined;
          if (!isLastTurn) return undefined;
          if (card !== undefined && card !== null && !hiddenCard) return undefined;
          let alive = true;
          Promise.resolve(api.settings())
            .then((value) => {
              if (alive) setSettings(value || null);
            })
            .catch(() => undefined);
          return () => {
            alive = false;
          };
        }, [api, card, hiddenCard, isLastTurn]);

        // 留 2.5s 给自动生成：期间按钮不出现，避免「按钮闪一下又被卡片顶掉」。
        React.useEffect(() => {
          if (!isLastTurn || (card !== undefined && card !== null && !hiddenCard)) {
            setGrace(false);
            return undefined;
          }
          const timer = setTimeout(() => setGrace(true), TIMINGS.retryGraceMs);
          return () => clearTimeout(timer);
        }, [turnNumber, card, hiddenCard, sessionId, isLastTurn]);

        // 换会话 / 换轮次时清掉上一张的补生成状态：否则「重试 + 上一轮的原因」会串到新一轮
        // （组件实例可能被复用来渲染新的 turn-tail）。同时作废在途 RPC 回执。
        React.useEffect(() => {
          retryAttemptRef.current += 1;
          if (retryTimerRef.current !== null) {
            clearTimeout(retryTimerRef.current);
            retryTimerRef.current = null;
          }
          setRetryPhase("");
          setRetryError(null);
          setRetryDetailOpen(false);
        }, [sessionId, turnNumber]);

        // USIM-U2-04：补生成入口挂载时先查一次「这个会话现在的生成状态」。
        // 自动生成（turn/end 之后那次调用）失败**不写会话日志**，客户端只能靠这条记录把
        // 「重试 + 原因」显示出来；在途时进入等待态（不把一次 `inflight` 回执当成永久状态）。
        // 旧宿主没有 generateState 时静默降级成原来的首生成按钮。
        React.useEffect(() => {
          if (visibleCard !== null) return undefined;
          if (!isLastTurn || sessionId === "" || turnNumber < 0) return undefined;
          if (!api || typeof api.generateState !== "function") return undefined;
          let alive = true;
          Promise.resolve(api.generateState(sessionId, turnNumber))
            .then((result) => {
              if (!alive || !result || typeof result !== "object" || result.ok === false) return;
              // 同一回合还有生成在跑 → 等待，不要显示「生成下一步建议」让用户点出一个 inflight。
              if (result.inflight === true && result.turn === turnNumber) {
                setRetryPhase((/** @type {string} */ phase) => (phase === "" ? "waiting" : phase));
                return;
              }
              // 刚失败过（自动生成或上次手动生成）→ 直接进错误态，按钮变「重试」。
              const last = result.last;
              if (last && last.turn === turnNumber && last.ok === false) {
                setRetryError(retryFailureOf(last));
                setRetryPhase((/** @type {string} */ phase) => (phase === "" ? "error" : phase));
              }
            })
            .catch(() => undefined);
          return () => {
            alive = false;
          };
        }, [api, isLastTurn, sessionId, turnNumber, visibleCard === null]);

        // 等待态：后台仍在生成（同回合）时每隔 pollIntervalMs 查一次 generateState，直到
        // ① 卡片从投影进来（本 effect 随 visibleCard 变化被清掉）；② 后台失败 → 显示原因 + 重试；
        // ③ 到达客户端超时 → 取消服务端在途生成，结束等待并显示「生成超时，可重试」。
        React.useEffect(() => {
          if (retryPhase !== "waiting") return undefined;
          if (sessionId === "" || turnNumber < 0) return undefined;
          let alive = true;
          /** @type {any} */
          let timer = null;
          const deadline = Date.now() + retryTimeoutOf(settings);
          const finishWithTimeout = () => {
            // 先让服务端停下来，再结束 UI 等待：不能「界面说超时了、后台还在跑」。
            if (api && typeof api.cancelGenerate === "function") {
              Promise.resolve(api.cancelGenerate(sessionId, turnNumber)).catch(() => undefined);
            }
            setRetryError({ key: "error.timeout", detail: "" });
            setRetryPhase("error");
          };
          /** @type {() => void} */
          const probe = () => {
            if (!alive) return;
            if (Date.now() >= deadline) {
              alive = false;
              finishWithTimeout();
              return;
            }
            Promise.resolve(
              api && typeof api.generateState === "function"
                ? api.generateState(sessionId, turnNumber)
                : undefined,
            )
              .then((result) => {
                if (!alive) return;
                if (!result || typeof result !== "object" || result.ok === false) {
                  timer = setTimeout(probe, TIMINGS.pollIntervalMs);
                  return;
                }
                if (result.inflight === true && result.turn === turnNumber) {
                  timer = setTimeout(probe, TIMINGS.pollIntervalMs);
                  return;
                }
                const last = result.last;
                if (last && last.turn === turnNumber && last.ok === false) {
                  alive = false;
                  setRetryError(retryFailureOf(last));
                  setRetryPhase("error");
                  return;
                }
                // 生成成功了：卡片会从投影进来（visibleCard 变化会清掉本 effect）；没有候选时
                // 回到普通入口，让用户再点一次（揭示/重新生成由宿主判断）。
                alive = false;
                setRetryPhase("");
              })
              .catch(() => {
                if (alive) timer = setTimeout(probe, TIMINGS.pollIntervalMs);
              });
          };
          timer = setTimeout(probe, TIMINGS.pollIntervalMs);
          return () => {
            alive = false;
            if (timer !== null) clearTimeout(timer);
          };
        }, [retryPhase, api, sessionId, turnNumber, settings]);

        // 卸载后不再落状态；顺手清掉 loading 的兜底定时器（否则真机/单测都会留下悬空 timer）。
        React.useEffect(() => {
          retryMountedRef.current = true;
          return () => {
            retryMountedRef.current = false;
            if (retryTimerRef.current !== null) {
              clearTimeout(retryTimerRef.current);
              retryTimerRef.current = null;
            }
          };
        }, []);

        // 投影一旦追上，乐观态就退场（投影是唯一事实来源）。
        React.useEffect(() => {
          if (decision && optimistic !== "") setOptimistic("");
        }, [decision, optimistic]);

        // 摘要超过 2 行才出「展开 / 收起」；折叠状态才测量，展开状态保留按钮。
        React.useLayoutEffect(() => {
          const element = summaryRef.current;
          if (!element || expanded) return;
          const overflowing = element.scrollHeight > element.clientHeight + 1;
          setShowMore(overflowing);
        });

        const options =
          visibleCard && Array.isArray(visibleCard.options) ? visibleCard.options : [];
        const summary =
          visibleCard && typeof visibleCard.summary === "string" ? visibleCard.summary : "";
        const question =
          visibleCard && typeof visibleCard.question === "string" ? visibleCard.question : "";
        const status = phaseOf(decision, optimistic, pendingIndex, isLastTurn);
        const busy = status === "sending";
        const showPills = (status === "interactive" || status === "sending") && options.length > 0;
        const draftBusy = draft !== "";
        const canCall = Boolean(api) && typeof api.act === "function";
        const keycap = api && typeof api.keycap === "string" ? api.keycap : "⌘↵";
        const retryTimeoutMs = retryTimeoutOf(settings);

        /**
         * 「生成下一步建议 / 重试」：loading → 结果。三条出口都落到用户看得见的地方（USIM-U2-04）：
         * - `ok: true`：回到 idle（卡片会从投影进来）；
         * - `inflight`：进入等待态轮询 generateState，后台结束后出卡 / 显示失败原因；
         * - 失败：按钮变「重试」+ 一行原因摘要，detail 放「查看详情」；
         * - 客户端超时：**先取消服务端在途生成**再结束 loading，显示「生成超时，可重试」。
         */
        const startGenerate = () => {
          if (retryPhase === "loading" || retryPhase === "waiting") return;
          if (!api || typeof api.generate !== "function") {
            setRetryError({ key: "error.failed", detail: "" });
            setRetryPhase("error");
            return;
          }
          retryAttemptRef.current += 1;
          const attempt = retryAttemptRef.current;
          let settled = false;
          setRetryError(null);
          setRetryDetailOpen(false);
          setRetryPhase("loading");
          const clearTimer = () => {
            if (retryTimerRef.current !== null) {
              clearTimeout(retryTimerRef.current);
              retryTimerRef.current = null;
            }
          };
          const finish = (/** @type {() => void} */ fn) => {
            if (settled || !retryMountedRef.current || retryAttemptRef.current !== attempt) return;
            settled = true;
            clearTimer();
            fn();
          };
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null;
            if (settled || !retryMountedRef.current || retryAttemptRef.current !== attempt) return;
            settled = true;
            // 客户端兜底：先让服务端停下来，再结束 loading——不能「UI 说超时了、后台还在跑」。
            if (typeof api.cancelGenerate === "function") {
              Promise.resolve(api.cancelGenerate(sessionId, turnNumber)).catch(() => undefined);
            }
            setRetryError({ key: "error.timeout", detail: "" });
            setRetryPhase("error");
          }, retryTimeoutMs);
          Promise.resolve(api.generate(sessionId, turnNumber))
            .then((result) => {
              finish(() => {
                if (result && typeof result === "object" && result.ok === true) {
                  setRetryPhase("");
                  return;
                }
                const reason =
                  result && typeof result === "object" && typeof result.reason === "string"
                    ? result.reason
                    : "failed";
                if (reason === "inflight") {
                  // 同回合还有一笔在跑：等它结束（成功出卡 / 失败给原因），别留一句永久「正在生成」。
                  setRetryPhase("waiting");
                  return;
                }
                setRetryError(retryFailureOf(result));
                setRetryPhase("error");
              });
            })
            .catch(() => {
              finish(() => {
                setRetryError({ key: "error.failed", detail: "" });
                setRetryPhase("error");
              });
            });
        };

        /**
         * 点击胶囊：RPC → 立刻切只读态 → 写草稿、等落定、提交。
         * @param {number} index
         */
        const sendPill = (index) => {
          if (busy || pendingIndex >= 0 || optimistic !== "") return;
          if (draftBusy) return;
          if (!canCall || !api || typeof api.sendText !== "function") {
            setErrorKey("error.failed");
            return;
          }
          setErrorKey("");
          setPendingIndex(index);
          setChosenIndex(index);
          Promise.resolve(api.act(sessionId, turnNumber, index))
            .then((result) => {
              const text = answerTextOf(result);
              setPendingIndex(-1);
              if (text === "") {
                setErrorKey(errorKeyOf(result));
                return undefined;
              }
              // RPC 一返回就切只读态，不等发送完成（发送慢时不至于卡在 sending）。
              setOptimistic("sent");
              return Promise.resolve(
                api.sendText(sessionId, text, inputActions, () => draftRef.current),
              ).then((outcome) => {
                if (outcome !== "ok") setErrorKey("error.send");
              });
            })
            .catch(() => {
              setPendingIndex(-1);
              setErrorKey("error.failed");
            });
        };

        /** ✕：dismiss RPC → 只读态。 */
        const dismissCard = () => {
          if (busy || !api || typeof api.dismiss !== "function") return;
          setErrorKey("");
          Promise.resolve(api.dismiss(sessionId, turnNumber))
            .then((result) => {
              if (result?.ok !== true) {
                setErrorKey(errorKeyOf(result));
                return;
              }
              setOptimistic("dismissed");
            })
            .catch(() => {
              setErrorKey("error.failed");
            });
        };

        // 卡片快捷键桥：只有「这一步真的能点」时才登记，键盘观察者据此决定是否接管 ⌘/Ctrl+Enter。
        // 注意：登记的时机与「卡片是否已经到达」无关——卡片是**投影晚到**的（宿主在回合结束后
        // 才生成），回合尾部先挂载、status 先变成 interactive，卡片数据随后才进来。若登记只在
        // status/sessionId 变化时重跑，晚到的卡片永远登记不上，⌘↵ 会静默失效（点击仍然正常）。
        const sendPillRef = React.useRef(/** @type {(index: number) => void} */ (() => {}));
        sendPillRef.current = sendPill;
        const gateRef = React.useRef({ ready: false });
        gateRef.current = {
          ready:
            sessionId !== "" &&
            draft === "" &&
            attachmentCount === 0 &&
            occurrenceCount === 0 &&
            inputPhase === "plain" &&
            !hasClaim &&
            idle === true &&
            !busy &&
            pendingIndex < 0 &&
            optimistic === "",
        };

        React.useEffect(() => {
          if (
            sessionId === "" ||
            status !== "interactive" ||
            !visibleCard ||
            options.length === 0
          ) {
            return undefined;
          }
          const entry = {
            ready: () => gateRef.current.ready,
            accept: () => sendPillRef.current(0),
          };
          cardEntries.set(sessionId, entry);
          return () => {
            if (cardEntries.get(sessionId) === entry) cardEntries.delete(sessionId);
          };
          // 可见性（而不是卡片对象本身）必须进依赖：卡片晚到时这个 effect 要再跑一次。
        }, [sessionId, status, visibleCard === null, options.length]);

        // 曝光：卡片**真正进入视口**才上报（挂载 ≠ 被看见）。只在最新一轮的可交互卡上观察，
        // 历史卡滚动回来不上报（它们的曝光在第一眼就该记过一次了）。
        React.useEffect(() => {
          if (!api || typeof api.impress !== "function") return undefined;
          if (isLastTurn !== true || visibleCard === null) return undefined;
          const element = cardRef.current;
          if (!element) return undefined;
          let sent = false;
          let total = 0;
          let started = 0;
          let ratio = 0;
          const send = (/** @type {number} */ visibleMs) => {
            if (sent) return;
            sent = true;
            Promise.resolve(api.impress(sessionId, turnNumber, visibleMs, ratio)).catch(
              () => undefined,
            );
          };
          // 没有 IntersectionObserver 的宿主：给 ratio=-1（报表单列"未知"，不混进曝光率分母）
          if (typeof IntersectionObserver !== "function") {
            ratio = -1;
            send(0);
            return undefined;
          }
          const observer = new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
                  if (started === 0) started = now();
                  ratio = entry.intersectionRatio;
                } else if (started !== 0) {
                  total += now() - started;
                  started = 0;
                }
              }
            },
            { threshold: [0, 0.5, 1] },
          );
          observer.observe(element);
          const ticker = setInterval(() => {
            if (sent) return;
            if (started !== 0 && total + (now() - started) >= 300) send(total + (now() - started));
          }, 250);
          // 5s 内一次都没进视口 → 记一条 visibleMs=0（"挂载了但没看见"，与"看见但没点"要分开）
          const unseen = setTimeout(() => {
            if (!sent && total === 0 && started === 0) send(0);
          }, 5000);
          return () => {
            observer.disconnect();
            clearInterval(ticker);
            clearTimeout(unseen);
          };
        }, [api, isLastTurn, sessionId, turnNumber, visibleCard === null]);

        if (turnNumber < 0 || !isTurnTailReady(turn)) return null;
        if (visibleCard === null) {
          // 只在最新一轮、且卡面开着的时候给「补生成」入口。
          const retryEnabled =
            sessionId !== "" &&
            isLastTurn &&
            grace &&
            settings !== null &&
            settings.enabled === true &&
            settings.card === true &&
            Boolean(api) &&
            typeof api.generate === "function";
          if (!retryEnabled) return null;
          const working = retryPhase === "loading" || retryPhase === "waiting";
          const label = working
            ? t("retry.generating")
            : retryPhase === "error"
              ? t("retry.retry")
              : t("retry.generate");
          const detail =
            retryError && typeof retryError.detail === "string" ? retryError.detail : "";
          // 相位与原因都带 data-* 锚点：web 冒烟与桌面回归可以只读断言「失败后按钮真的变成重试」。
          return h(
            "section",
            {
              className: "ns_retry",
              "data-next-step-retry": "",
              "data-next-step-turn": String(turnNumber),
              "data-next-step-retry-phase": retryPhase === "" ? "idle" : retryPhase,
            },
            h(
              "button",
              {
                type: "button",
                className: "ns_retryBtn",
                "data-next-step-generate": "",
                disabled: working,
                "aria-busy": working ? "true" : undefined,
                onClick: startGenerate,
              },
              label,
            ),
            retryPhase === "waiting"
              ? h(
                  "span",
                  {
                    className: "ns_retryError",
                    role: "status",
                    "data-next-step-retry-waiting": "",
                  },
                  t("retry.waiting"),
                )
              : null,
            retryError === null
              ? null
              : h(
                  "div",
                  { className: "ns_retryError", role: "alert", "data-next-step-retry-error": "" },
                  h(
                    "span",
                    { "data-next-step-retry-reason": "" },
                    t(typeof retryError.key === "string" ? retryError.key : "error.failed"),
                  ),
                  detail === ""
                    ? null
                    : h(
                        "button",
                        {
                          type: "button",
                          className: "ns_retryMore",
                          "data-next-step-retry-detail-toggle": "",
                          "aria-expanded": retryDetailOpen ? "true" : "false",
                          onClick: () => setRetryDetailOpen((/** @type {boolean} */ open) => !open),
                        },
                        retryDetailOpen ? t("retry.hideDetail") : t("retry.detail"),
                      ),
                  retryDetailOpen && detail !== ""
                    ? h(
                        "span",
                        { className: "ns_retryDetail", "data-next-step-retry-detail": "" },
                        detail,
                      )
                    : null,
                ),
          );
        }

        // AUD-NS-02：更早轮次、没被决策过的卡默认折叠成一行（摘要首句）。
        // 真实数据里 82% 的卡没有任何决策、单会话最多 80 张，旧卡全铺开就是「只能靠关掉功能来止损」。
        // 折叠行不提供点击改写：完整摘要仍在会话日志里，悬停（title）也能看到全文。
        if (status === "readonly") {
          const folded = firstSentenceOf(summary);
          return h(
            "section",
            {
              ref: cardRef,
              className: "ns_card ns_cardFolded",
              "data-next-step-card": "",
              "data-next-step-turn": String(turnNumber),
              "data-next-step-state": status,
              "data-next-step-collapsed": "true",
              "data-ns-expanded": "false",
              "aria-label": t("card.aria"),
              title: summary === "" ? undefined : summary,
            },
            h(
              "p",
              { className: "ns_folded" },
              h(
                "span",
                { className: "ns_foldedTag", "data-next-step-expired": "", "aria-hidden": "true" },
                t("card.expired"),
              ),
              // data-next-step-summary 给桌面只读回归取文本用（与可交互卡同一个锚点）；
              // 只放摘要首句，完整摘要在 title 与会话日志里。
              h("span", { className: "ns_foldedText", "data-next-step-summary": "" }, folded),
            ),
          );
        }

        /**
         * 一粒胶囊：第 0 条是 primary（带纯视觉键帽），第 1 条是 secondary。
         * @param {any} option
         * @param {number} index
         * @returns {any}
         */
        const renderPill = (option, index) => {
          const isPrimary = index === 0;
          const label = option && typeof option.label === "string" ? option.label : "";
          const stance = option && typeof option.stance === "string" ? option.stance : "";
          const disabled = busy || draftBusy;
          const title = draftBusy ? t("pill.draftBusy") : undefined;
          const children = [];
          if (busy && pendingIndex === index) {
            children.push(
              h("span", { key: "spinner", className: "ns_spinner", "aria-hidden": "true" }),
            );
          }
          children.push(h("span", { key: "label", className: "ns_label" }, label));
          if (isPrimary) {
            children.push(
              h("span", { key: "key", className: "ns_key", "aria-hidden": "true" }, keycap),
            );
          }
          return h(
            "button",
            {
              key: `pill-${String(index)}`,
              type: "button",
              className: `ns_pill ${isPrimary ? "ns_pillPrimary" : "ns_pillSecondary"}`,
              "data-next-step-pill": "",
              "data-stance": stance,
              "data-index": String(index),
              "data-text": label,
              disabled: disabled,
              title: title,
              "aria-label": t("pill.aria", { label: label }),
              onClick: () => {
                sendPill(index);
              },
            },
            children,
          );
        };

        const body = [];
        if (summary !== "") {
          body.push(
            h(
              "p",
              {
                key: "summary",
                ref: summaryRef,
                className: "ns_summary",
                "data-next-step-summary": "",
              },
              summary,
            ),
          );
          if (showMore) {
            body.push(
              h(
                "button",
                {
                  key: "more",
                  type: "button",
                  className: "ns_more",
                  "data-next-step-more": "",
                  "aria-expanded": expanded ? "true" : "false",
                  onClick: () => {
                    setExpanded(!expanded);
                  },
                },
                t(expanded ? "summary.collapse" : "summary.expand"),
              ),
            );
          }
        }
        // 提问段任何状态都保留（只读 / 已发出 / 已关闭）。
        if (question !== "") {
          body.push(
            h(
              "p",
              { key: "question", className: "ns_question", "data-next-step-question": "" },
              question,
            ),
          );
        }
        if (showPills) {
          body.push(
            h(
              "div",
              { key: "pills", className: "ns_pills", "data-next-step-pills": "" },
              options.map(renderPill),
            ),
          );
        }
        if (status === "sent") {
          // 回显被点的那一粒：投影里的 decision.index 优先，投影追上之前用本轮乐观态。
          const sentIndex =
            decision && Number.isSafeInteger(decision.index) ? decision.index : chosenIndex;
          const sentOption = sentIndex >= 0 ? options[sentIndex] : undefined;
          const sentLabel =
            sentOption && typeof sentOption.label === "string" ? sentOption.label : "";
          body.push(
            h(
              "p",
              {
                key: "sent",
                className: "ns_sentRow",
                role: "status",
                "data-next-step-sent": "",
                "data-next-step-sent-label": sentLabel,
                "aria-label": sentLabel === "" ? t("sent") : t("sentLabel", { label: sentLabel }),
              },
              sentLabel === ""
                ? h("span", { key: "word", className: "ns_sent" }, t("sent"))
                : [
                    h(
                      "span",
                      { key: "chip", className: "ns_sentChip" },
                      h("span", { className: "ns_sentMark", "aria-hidden": "true" }, "✓"),
                      h("span", { className: "ns_label" }, sentLabel),
                    ),
                    h("span", { key: "word", className: "ns_sent" }, t("sent")),
                  ],
            ),
          );
        }
        if (errorKey !== "") {
          body.push(h("p", { key: "error", className: "ns_error", role: "alert" }, t(errorKey)));
        }

        const children = [h("div", { key: "body", className: "ns_body" }, body)];
        if (showPills) {
          children.push(
            h(
              "button",
              {
                key: "dismiss",
                type: "button",
                className: "ns_close",
                "data-next-step-dismiss": "",
                "aria-label": t("dismiss"),
                disabled: busy,
                onClick: () => {
                  dismissCard();
                },
              },
              "✕",
            ),
          );
        }

        return h(
          "section",
          {
            ref: cardRef,
            className: "ns_card",
            "data-next-step-card": "",
            "data-next-step-turn": String(turnNumber),
            "data-next-step-state": status,
            "data-ns-expanded": expanded ? "true" : "false",
            "aria-label": t("card.aria"),
          },
          children,
        );
      }

      // ------------------------------------------------------------------
      // B. 幽灵提示
      // ------------------------------------------------------------------

      /**
       * 幽灵提示组件：默认关闭（settings.ghost），只在输入框干净且会话空闲时显示最新卡的 nextPrompt。
       * @param {any} props slot 注入的 props
       * @returns {any}
       */
      function NextStepGhost(props) {
        const api = props.api;
        const t = typeof props.t === "function" ? props.t : fallbackTranslate;
        const useProjection =
          typeof props.useProjection === "function" ? props.useProjection : emptyKeyedHook;
        const useInput = typeof props.useInput === "function" ? props.useInput : emptySelectorHook;
        const useSession =
          typeof props.useSession === "function" ? props.useSession : emptySelectorHook;
        const inputActions = props.inputActions;
        const sessionId = typeof props.sessionId === "string" ? props.sessionId : "";

        const view = useProjection("nextStep");
        const draft = useInput((/** @type {any} */ input) =>
          input && typeof input.draft === "string" ? input.draft : "",
        );
        const phase = useInput((/** @type {any} */ input) =>
          input && typeof input.phase === "string" ? input.phase : "",
        );
        const attachmentCount = useInput((/** @type {any} */ input) =>
          input && Array.isArray(input.attachmentIds) ? input.attachmentIds.length : 0,
        );
        const occurrenceCount = useInput((/** @type {any} */ input) =>
          Array.isArray(input?.occurrences) ? input.occurrences.length : 0,
        );
        const hasClaim = useInput((/** @type {any} */ input) => Boolean(input?.claim));
        const idle = useSession(
          (/** @type {any} */ session) =>
            Boolean(session) && session.running !== true && !session.removed && !session.subagent,
        );

        const suppressState = React.useState(0);
        const suppressUntil = suppressState[0];
        const setSuppressUntil = suppressState[1];
        const clearedState = React.useState("");
        const clearedKey = clearedState[0];
        const setClearedKey = clearedState[1];
        const settingsState = React.useState(/** @type {any} */ (null));
        const settings = settingsState[0];
        const setSettings = settingsState[1];
        const ghostRef = React.useRef(/** @type {any} */ (null));

        const latestTurn = latestCardTurnOf(view);
        const card = cardOf(view, latestTurn);
        const decided = decisionOf(view, latestTurn) !== undefined;
        // 原样显示（不截断）：桌面端只读回归会拿 textContent 和投影里的 nextPrompt 对比。
        const rawPrompt = card && typeof card.nextPrompt === "string" ? card.nextPrompt : "";
        const prompt = rawPrompt.trim() === "" ? "" : rawPrompt;
        const promptKey = ghostKeyOf(latestTurn, prompt);
        const suppressed = suppressUntil > Date.now();
        const enabled = Boolean(settings) && settings.ghost === true;
        // `/` 与 `@` 的候选菜单是 composer 卡片里的 role="listbox"（宿主 input-trigger / commands）。
        // 菜单打开时不能画幽灵：它会和候选列表抢同一块位置（phase 只在斜杠命令下变 claimed，
        // `@` 引用菜单打开时 phase 仍是 plain，所以这里补一层 DOM 观察）。
        const menuState = React.useState(false);
        const menuOpen = menuState[0];
        const setMenuOpen = menuState[1];
        React.useEffect(() => {
          if (typeof document === "undefined" || typeof MutationObserver !== "function") {
            return undefined;
          }
          /** @type {any} */
          let observer = null;
          /** @type {any} */
          let timer = null;
          const attach = () => {
            const card = document.querySelector("[data-composer-card]");
            if (!card) {
              timer = setTimeout(attach, 300);
              return;
            }
            const update = () => setMenuOpen(card.querySelector('[role="listbox"]') !== null);
            update();
            observer = new MutationObserver(update);
            observer.observe(card, { childList: true, subtree: true });
          };
          attach();
          return () => {
            if (timer !== null) clearTimeout(timer);
            if (observer !== null) observer.disconnect();
          };
        }, []);

        const visible =
          sessionId !== "" &&
          enabled &&
          prompt !== "" &&
          !decided &&
          clearedKey !== promptKey &&
          !suppressed &&
          draft === "" &&
          phase === "plain" &&
          !hasClaim &&
          !menuOpen &&
          attachmentCount === 0 &&
          occurrenceCount === 0 &&
          idle === true;

        // 设置只从宿主 RPC 读（投影里没有 settings）；失败就静默当关闭。
        React.useEffect(() => {
          if (!api || typeof api.settings !== "function") return undefined;
          let alive = true;
          Promise.resolve(api.settings())
            .then((value) => {
              if (alive) setSettings(value || null);
            })
            .catch(() => undefined);
          return () => {
            alive = false;
          };
        }, [api]);

        // 登记到键盘桥：只有可见时登记，Tab / → 才会被接管。
        React.useEffect(() => {
          if (!visible) return undefined;
          const actions = inputActions;
          const entry = {
            insert: () => {
              if (!actions) return false;
              if (typeof actions.captureInsertion !== "function") return false;
              if (typeof actions.insertText !== "function") return false;
              try {
                const span = actions.captureInsertion();
                return actions.insertText(prompt, span) === true;
              } catch (_error) {
                return false;
              }
            },
            typed: () => {
              setSuppressUntil(Date.now() + GHOST_SUPPRESS_MS);
            },
            clear: () => {
              setClearedKey(promptKey);
            },
          };
          ghostEntries.set(sessionId, entry);
          return () => {
            if (ghostEntries.get(sessionId) === entry) ghostEntries.delete(sessionId);
          };
        }, [visible, prompt, promptKey, sessionId, inputActions]);

        // 抑制到期自动解除（2s 内不闪回）。
        React.useEffect(() => {
          if (suppressUntil === 0) return undefined;
          const remaining = suppressUntil - Date.now();
          if (remaining <= 0) {
            setSuppressUntil(0);
            return undefined;
          }
          const timer = setTimeout(() => setSuppressUntil(0), remaining + 30);
          return () => clearTimeout(timer);
        }, [suppressUntil]);

        // 对齐宿主 placeholder：同基线、同字号（查不到就用 CSS 的兜底值）。
        React.useLayoutEffect(() => {
          const element = ghostRef.current;
          if (!element || typeof element.closest !== "function") return;
          const cardElement = element.closest("[data-composer-card]");
          if (!cardElement || typeof cardElement.querySelector !== "function") return;
          const placeholder = cardElement.querySelector("[data-composer-placeholder]");
          if (!placeholder) return;
          const cardBox = cardElement.getBoundingClientRect();
          const placeholderBox = placeholder.getBoundingClientRect();
          if (!placeholderBox || placeholderBox.width <= 0) return;
          element.style.top = `${placeholderBox.top - cardBox.top}px`;
          element.style.left = `${placeholderBox.left - cardBox.left}px`;
          element.style.maxWidth = `${placeholderBox.width}px`;
          try {
            const computed =
              typeof window === "undefined" ? null : window.getComputedStyle(placeholder);
            if (computed) {
              element.style.fontSize = computed.fontSize;
              element.style.lineHeight = computed.lineHeight;
            }
          } catch (_error) {
            /* 取不到计算样式就沿用 CSS 兜底 */
          }
        });

        if (!visible) {
          // 诊断用：ghost 面已打开但没显示时，留一个隐藏标记说明是哪条门挡住了。
          // 不参与视觉、不影响可访问性，但让「幽灵不出现」可定位（冒烟/桌面/升级排障都用它）。
          if (!enabled) return null;
          let reason = "unknown";
          if (sessionId === "") reason = "no-session";
          else if (prompt === "") reason = "no-prompt";
          else if (decided) reason = "decided";
          else if (clearedKey === promptKey) reason = "cleared";
          else if (suppressed) reason = "suppressed";
          else if (draft !== "") reason = "draft";
          else if (phase !== "plain") reason = `phase:${phase}`;
          else if (hasClaim) reason = "claim";
          else if (menuOpen) reason = "menu";
          else if (attachmentCount !== 0) reason = "attachments";
          else if (occurrenceCount !== 0) reason = "refs";
          else if (idle !== true) reason = "not-idle";
          return h("span", {
            "data-next-step-ghost-off": reason,
            style: { display: "none" },
          });
        }

        return h(
          "span",
          {
            ref: ghostRef,
            className: "ns_ghost",
            "data-next-step-ghost": "",
            "data-next-step-ghost-text": prompt,
            "aria-label": t("ghost.aria"),
            title: t("ghost.aria"),
          },
          prompt,
        );
      }

      // ------------------------------------------------------------------
      // 插件主体
      // ------------------------------------------------------------------

      /**
       * 诊断文本（设置页「诊断」块）。**纯函数**：`stats` 来自 `nextStep/diagnostics` 的 `stats`，
       * `t` 是宿主注入的文案函数。抽出来是为了让「每一行是否存在 / 计数口径」能在 `node --test`
       * 里用真实 client 源码钉住（`test/diagnostics-budget-escalations.test.js`），不必渲染 React。
       *
       * 行序（排障时的阅读顺序）：计数摘要 → **预算升级次数** → 最近错误 → 最近跳过 → 版本/提示词
       * → 采集文件。预算升级行放在计数旁边：它解释「为什么这次生成多花了 token」，和 failed /
       * skipped 属于同一层信息。
       * @param {any} stats diagnostics() 返回的 stats（缺字段按 0 / 空处理，不崩）
       * @param {(key: string, params?: Record<string, unknown>) => string} t 文案函数
       * @returns {string} 多行文本（放进 `white-space: pre-wrap` 的块）
       */
      function diagnosticsText(stats, t) {
        let text = t("settings.stats", {
          generated: String(stats.generated || 0),
          hidden: String(stats.hidden || 0),
          failed: String(stats.failed || 0),
          aborted: String(stats.aborted || 0),
          skipped: String(stats.skipped || 0),
          inflight: String(stats.inflight || 0),
        });
        // 空输出预算升级的次数：老宿主没有这个字段时按 0 显示（不显示成 undefined / NaN / 字符串）。
        const escalations = Number(stats.budgetEscalations);
        text += `\n${t("settings.budgetEscalations", {
          count: String(
            Number.isFinite(escalations) && escalations > 0 ? Math.round(escalations) : 0,
          ),
        })}`;
        const lastError = typeof stats.lastError === "string" ? stats.lastError : "";
        text +=
          "\n" +
          (lastError === ""
            ? t("settings.noError")
            : t("settings.lastError", { message: lastError }));
        // 「最近为什么没出卡」：模型判断不需要 / 排队 / 暂停 / 预算，都写在这里。
        const lastSkip = stats.lastSkip;
        if (
          lastSkip &&
          typeof lastSkip === "object" &&
          typeof lastSkip.reason === "string" &&
          lastSkip.reason !== ""
        ) {
          text += `\n${t("settings.lastSkip", {
            kind: typeof lastSkip.kind === "string" ? lastSkip.kind : "",
            reason: lastSkip.reason,
          })}`;
        }
        if (typeof stats.version === "string" && stats.version !== "") {
          const buildHash = typeof stats.buildHash === "string" ? stats.buildHash.slice(0, 8) : "";
          text += `\n${t("settings.version", { version: stats.version, hash: buildHash })}`;
          if (typeof stats.promptVersion === "number") {
            text += `\n${t("settings.promptVersion", {
              version: String(stats.promptVersion),
              scheme: typeof stats.scheme === "string" ? stats.scheme : "—",
            })}`;
          }
        }
        const telemetry = stats.telemetry;
        if (telemetry && typeof telemetry === "object") {
          text += `\n${t("settings.telemetryStats", {
            events: String(telemetry.lines || 0),
            size: formatBytes(telemetry.bytes || 0),
          })}`;
          if (typeof telemetry.path === "string" && telemetry.path !== "") {
            text += `\n${telemetry.path}`;
          }
        }
        return text;
      }

      /**
       * 设置页 → 「下一步建议」分节。
       *
       * v0.4 按 [plugin-conventions §7.2] 收敛：**首屏 3 行**（启用 / 出卡频率 / 决策卡），
       * 其余（幽灵、暂停、预算、诊断、回顾）收进「更多设置」折叠，默认收起。
       * 总开关关闭时只留总开关 + 一行说明（关闭 = 不发请求，别的项不该看起来还在跑）。
       * @param {any} props
       * @returns {any}
       */
      function NextStepSettings(props) {
        const api = props.api;
        const t = typeof props.t === "function" ? props.t : fallbackTranslate;
        const settingsState = React.useState(/** @type {any} */ (null));
        const settings = settingsState[0];
        const setSettings = settingsState[1];
        const statsState = React.useState(/** @type {any} */ (null));
        const stats = statsState[0];
        const setStats = statsState[1];
        /**
         * 保存状态（[plugin-conventions §7.2.6]）：设置项都是自动保存，改完必须能确认
         * 「已保存 / 保存失败（原因）」，失败还能重试。state: clean | saving | saved | error。
         */
        const saveStateHook = React.useState({
          state: "clean",
          errorText: "",
          retryable: false,
        });
        const saveState = saveStateHook[0];
        const setSaveState = saveStateHook[1];
        const saveTimerRef = React.useRef(/** @type {any} */ (null));
        const lastPatchRef = React.useRef(/** @type {any} */ (null));
        const busyState = React.useState("");
        const busy = busyState[0];
        const setBusy = busyState[1];
        const budgetState = React.useState("");
        const budgetDraft = budgetState[0];
        const setBudgetDraft = budgetState[1];
        const advancedState = React.useState(false);
        const advanced = advancedState[0];
        const setAdvanced = advancedState[1];
        const reviewState = React.useState(/** @type {any} */ (null));
        const review = reviewState[0];
        const setReview = reviewState[1];
        const reportState = React.useState("");
        const reportState2 = reportState[0];
        const setReportState = reportState[1];
        const reportPathState = React.useState("");
        const reportPath = reportPathState[0];
        const setReportPath = reportPathState[1];

        const refresh = React.useCallback(() => {
          if (!api) return;
          if (typeof api.settings === "function") {
            Promise.resolve(api.settings())
              .then((value) => {
                if (value) setSettings(value);
              })
              .catch(() => undefined);
          }
          if (typeof api.diagnostics === "function") {
            Promise.resolve(api.diagnostics())
              .then((value) => {
                if (value) setStats(value);
              })
              .catch(() => undefined);
          }
          // 回顾块只要指标，不落盘（落盘是「生成报告」按钮的事）
          if (typeof api.report === "function") {
            Promise.resolve(api.report(false))
              .then((value) => {
                if (value) setReview(value);
              })
              .catch(() => undefined);
          }
        }, [api]);

        React.useEffect(() => {
          refresh();
        }, [refresh]);

        /** 保存成功：短暂显示「已保存」，之后回落「· 已保存」。 */
        const markSettingsSaved = () => {
          if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
          setSaveState({ state: "saved", errorText: "", retryable: false });
          saveTimerRef.current = setTimeout(() => {
            saveTimerRef.current = null;
            setSaveState({ state: "clean", errorText: "", retryable: false });
          }, TIMINGS.settingsSaveResetMs);
        };

        /**
         * 自动保存一档设置：写盘结果如实反映到状态行；失败保留最后一次 patch，可重试。
         * @param {any} value
         * @param {string} label
         */
        const patch = (/** @type {any} */ value, /** @type {string} */ label) => {
          if (!api || typeof api.updateSettings !== "function") {
            setSaveState({
              state: "error",
              errorText: t("settings.updateFailed"),
              retryable: false,
            });
            return;
          }
          setBusy(label);
          setSaveState({ state: "saving", errorText: "", retryable: false });
          lastPatchRef.current = { value: value, label: label };
          Promise.resolve(api.updateSettings(value))
            .then((result) => {
              setBusy("");
              if (result?.ok !== true) {
                const reason =
                  typeof result?.error?.message === "string" && result.error.message !== ""
                    ? `：${result.error.message}`
                    : "";
                setSaveState({
                  state: "error",
                  errorText: `${t("settings.updateFailed")}${reason}`,
                  retryable: true,
                });
                return;
              }
              markSettingsSaved();
              if (result.settings) setSettings(result.settings);
              if (typeof api.diagnostics === "function") {
                Promise.resolve(api.diagnostics())
                  .then((value) => {
                    if (value) setStats(value);
                  })
                  .catch(() => undefined);
              }
            })
            .catch((reason) => {
              setBusy("");
              const detail =
                reason && typeof reason.message === "string" ? `：${reason.message}` : "";
              setSaveState({
                state: "error",
                errorText: `${t("settings.updateFailed")}${detail}`,
                retryable: true,
              });
            });
        };

        /** 重试最后一次没保存成功的改动。 */
        const retryPatch = () => {
          const last = lastPatchRef.current;
          if (last === null) return;
          patch(last.value, last.label);
        };

        if (settings === null) {
          return h(
            "div",
            { className: "ns_settings", "data-next-step-settings": "" },
            h("div", { className: "ns_setTitle" }, t("settings.title")),
            h("div", { className: "ns_setDesc" }, "…"),
          );
        }

        const switchRow = (/** @type {string} */ key, /** @type {string} */ labelKey) => {
          const on = settings[key] === true;
          return h("div", { className: "ns_setRow", key: key }, [
            h("span", { className: "ns_setLabel", key: "label" }, t(labelKey)),
            h(
              "button",
              {
                key: "switch",
                type: "button",
                role: "switch",
                "aria-checked": on ? "true" : "false",
                "data-next-step-switch": key,
                className: "ns_switch",
                disabled: busy === key,
                onClick: () => patch({ [key]: !on }, key),
              },
              h(
                "span",
                { className: "ns_track", "data-on": on ? "true" : "false", "aria-hidden": "true" },
                h("span", { className: "ns_thumb" }),
              ),
            ),
          ]);
        };

        /** 出卡频率：三档分段控件，点了立刻写盘（不藏进折叠里——这是本次最主要的旋钮）。 */
        const tierRow = () => {
          const current =
            typeof settings.cardThreshold === "string" ? settings.cardThreshold : "could";
          const tiers = ["must", "could", "any"];
          return h("div", { className: "ns_setRow", key: "tier" }, [
            h("span", { className: "ns_setLabel", key: "label" }, t("settings.tier")),
            h(
              "div",
              {
                key: "group",
                className: "ns_tiers",
                role: "radiogroup",
                "aria-label": t("settings.tier"),
              },
              tiers.map((/** @type {string} */ tier) =>
                h(
                  "button",
                  {
                    key: tier,
                    type: "button",
                    role: "radio",
                    "aria-checked": current === tier ? "true" : "false",
                    "data-next-step-tier": tier,
                    "data-on": current === tier ? "true" : "false",
                    className: "ns_tier",
                    title: t(`settings.tier.${tier}Hint`),
                    disabled: busy === "tier",
                    onClick: () => {
                      if (current === tier) return;
                      patch({ cardThreshold: tier }, "tier");
                    },
                  },
                  t(`settings.tier.${tier}`),
                ),
              ),
            ),
          ]);
        };

        const paused = typeof settings.pauseUntil === "number" && settings.pauseUntil > Date.now();
        const minutes = paused
          ? Math.max(1, Math.round((settings.pauseUntil - Date.now()) / 60000))
          : 0;

        const diagText = stats === null ? "" : diagnosticsText(stats, t);

        /** 回顾块：4 个数字 + 「生成报告」。样本不足时明写，不让人看一堆 0% 乱猜。 */
        const reviewRows = [];
        if (review !== null && typeof review === "object" && review.metrics) {
          const metrics = review.metrics;
          const rates = metrics.rates || {};
          const fmt = (/** @type {any} */ value) =>
            typeof value === "number" && Number.isFinite(value)
              ? `${Math.round(value * 100)}%`
              : "—";
          reviewRows.push(
            h(
              "div",
              { className: "ns_reviewStats", key: "stats", "data-next-step-review-stats": "" },
              review.insufficient === true
                ? t("settings.reviewInsufficient", {
                    turns: String(metrics.turns || 0),
                    shown: String(metrics.shown || 0),
                  })
                : t("settings.reviewMetrics", {
                    shown: fmt(rates.cardRate),
                    clicked: fmt(rates.ctr),
                    ignored: fmt(rates.ignoreRate),
                    missed: String(metrics.misses || 0),
                  }),
            ),
          );
          if (
            review.insufficient !== true &&
            Array.isArray(review.verdicts) &&
            review.verdicts.length > 0
          ) {
            reviewRows.push(
              h(
                "div",
                {
                  className: "ns_reviewVerdict",
                  key: "verdict",
                  "data-next-step-review-verdict": "",
                },
                String(review.verdicts[0].text || ""),
              ),
            );
          }
        }
        reviewRows.push(
          h("div", { className: "ns_setRow", key: "report" }, [
            h("span", { className: "ns_setLabel", key: "label" }, t("settings.review")),
            h(
              "button",
              {
                key: "btn",
                type: "button",
                className: "ns_setBtn",
                "data-next-step-report": "",
                disabled: reportState2 === "loading" || !api || typeof api.report !== "function",
                onClick: () => {
                  if (!api || typeof api.report !== "function") return;
                  setReportState("loading");
                  setReportPath("");
                  Promise.resolve(api.report(true))
                    .then((result) => {
                      setReportState("");
                      if (!result) {
                        setReportState("failed");
                        return;
                      }
                      const path = typeof result.path === "string" ? result.path : "";
                      setReportPath(path.split("/").pop() || path);
                      if (result.metrics) setReview(result);
                      if (typeof api.diagnostics === "function") {
                        Promise.resolve(api.diagnostics())
                          .then((value) => {
                            if (value) setStats(value);
                          })
                          .catch(() => undefined);
                      }
                    })
                    .catch(() => {
                      setReportState("failed");
                    });
                },
              },
              reportState2 === "loading" ? t("settings.reporting") : t("settings.report"),
            ),
          ]),
        );
        if (reportState2 === "failed") {
          reviewRows.push(
            h(
              "div",
              { className: "ns_setError", key: "reportError", role: "alert" },
              t("settings.reportFailed"),
            ),
          );
        }
        if (reportPath !== "") {
          reviewRows.push(
            h(
              "div",
              {
                className: "ns_setHint",
                key: "reportPath",
                "data-next-step-report-path": "",
                title: reportPath,
              },
              t("settings.reportDone", { file: reportPath }),
            ),
          );
        }

        const enabledOn = settings.enabled === true;
        const rows = [
          h("div", { key: "head" }, [
            h("div", { className: "ns_setTitle", key: "title" }, t("settings.title")),
            h("div", { className: "ns_setDesc", key: "desc" }, t("settings.desc")),
          ]),
          switchRow("enabled", "settings.enabled"),
        ];
        if (!enabledOn) {
          rows.push(
            h(
              "div",
              { key: "off", className: "ns_setHint", "data-next-step-off": "" },
              t("settings.offHint"),
            ),
          );
        } else {
          // 首屏 3 行：启用 / 出卡频率 / 决策卡
          rows.push(tierRow(), switchRow("card", "settings.card"));
          rows.push(
            h(
              "div",
              { className: "ns_setRow", key: "advanced" },
              h(
                "button",
                {
                  type: "button",
                  className: "ns_advBtn",
                  "data-next-step-advanced": "",
                  "aria-expanded": advanced ? "true" : "false",
                  onClick: () => setAdvanced(!advanced),
                },
                h("span", { key: "chevron", "aria-hidden": "true" }, advanced ? "▾ " : "▸ "),
                h("span", { key: "label" }, t("settings.advanced")),
              ),
            ),
          );
          if (advanced) {
            rows.push(
              h(
                "div",
                { className: "ns_advBody", key: "advBody", "data-next-step-advanced-body": "" },
                [
                  switchRow("ghost", "settings.ghost"),
                  switchRow("telemetry", "settings.telemetry"),
                  h("div", { className: "ns_setRow", key: "pause" }, [
                    h(
                      "span",
                      { className: "ns_setLabel", key: "label" },
                      paused
                        ? t("settings.paused", { time: `${String(minutes)}m` })
                        : t("settings.pauseLabel"),
                    ),
                    h(
                      "button",
                      {
                        key: "btn",
                        type: "button",
                        className: "ns_setBtn",
                        "data-next-step-pause": "",
                        disabled: busy === "pause",
                        onClick: () =>
                          patch({ pauseUntil: paused ? 0 : Date.now() + 3600000 }, "pause"),
                      },
                      paused ? t("settings.resume") : t("settings.pause"),
                    ),
                  ]),
                  h("div", { className: "ns_setRow", key: "budget" }, [
                    h(
                      "span",
                      { className: "ns_setLabel", key: "label" },
                      `${t("settings.budget")} ${t("settings.budgetUnit")}`,
                    ),
                    h("input", {
                      key: "input",
                      type: "number",
                      min: "0",
                      max: "1000",
                      className: "ns_setInput",
                      "data-next-step-budget": "",
                      "aria-label": `${t("settings.budget")} ${t("settings.budgetUnit")}`,
                      value: budgetDraft === "" ? String(settings.maxCardsPerSession) : budgetDraft,
                      onChange: (/** @type {any} */ event) =>
                        setBudgetDraft(String(event.target.value)),
                      onBlur: () => {
                        if (budgetDraft === "") return;
                        patch({ maxCardsPerSession: Number(budgetDraft) }, "budget");
                        setBudgetDraft("");
                      },
                    }),
                  ]),
                  h("div", { className: "ns_setRow", key: "diag" }, [
                    h(
                      "span",
                      { className: "ns_setLabel", key: "label" },
                      t("settings.diagnostics"),
                    ),
                    h(
                      "button",
                      {
                        key: "refresh",
                        type: "button",
                        className: "ns_setBtn",
                        "data-next-step-refresh": "",
                        onClick: () => refresh(),
                      },
                      t("settings.refresh"),
                    ),
                  ]),
                  diagText === ""
                    ? null
                    : h(
                        "div",
                        { className: "ns_diag", key: "diagText", "data-next-step-diag": "" },
                        diagText,
                      ),
                  h(
                    "div",
                    { className: "ns_review", key: "review", "data-next-step-review": "" },
                    reviewRows,
                  ),
                  h(
                    "div",
                    { className: "ns_setHint", key: "hint", "data-next-step-hint": "" },
                    t("settings.generateHint"),
                  ),
                ],
              ),
            );
          }
        }
        // 保存状态行固定在本分节底部（[plugin-conventions §7.2.6]）：
        // 开关/分档都是自动保存，改完必须能确认「已保存」，失败给原因并可重试。
        const saveText =
          saveState.state === "error"
            ? saveState.errorText || t("settings.updateFailed")
            : saveState.state === "saved"
              ? t("settings.saved")
              : saveState.state === "saving"
                ? t("settings.saving")
                : `· ${t("settings.saved")}`;
        rows.push(
          h(
            "div",
            {
              className: "ns_setSave",
              key: "save-status",
              "data-next-step-settings-status": saveState.state,
              "data-state": saveState.state,
              role: "status",
              "aria-live": "polite",
            },
            [
              h("span", { key: "text", className: "ns_setSaveText" }, saveText),
              saveState.state === "error" && saveState.retryable === true
                ? h(
                    "button",
                    {
                      key: "retry",
                      type: "button",
                      className: "ns_setBtn",
                      "data-next-step-settings-retry": "",
                      onClick: retryPatch,
                    },
                    t("settings.retry"),
                  )
                : null,
            ],
          ),
        );
        return h("div", { className: "ns_settings", "data-next-step-settings": "" }, rows);
      }

      return {
        NextStepTail,
        NextStepGhost,
        diagnosticsText,
        NextStepSettings,
      };
    };
  },
});
