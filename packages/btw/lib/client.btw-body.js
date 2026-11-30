// @ts-check
// client 半的**旁白面板主体**（chunk）：`BtwBody`（答案渲染 / 草稿同步 / 工具栏 / 折叠，850 行）。
//
// 为什么独立成文件（ADR 0030 Stage 5f，btw）：它是 `apply()` 里最大的一块闭包 UI。
// 搬法沿用 Stage 4 的「env 每次注入」：
//
//   deps（chunk 创建时一次的稳定依赖）：React / h
//   env （`apply()` 里组装一次）：这一块引用到的局部量与回调
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-btw/client.btw-body.js",
  factory() {
    /**
     * @param {Record<string, any>} deps
     * @returns {(env: Record<string, any>) => Function}
     */
    return function createBtwBody(deps) {
      var React = deps.React;
      var h = deps.h;

      /**
       * @param {Record<string, any>} env apply() 里的局部量与回调
       * @returns {Function}
       */
      function buildBtwBody(env) {
        var callRemote = env.callRemote;
        var composerDraftLines = env.composerDraftLines;
        var fitDraftToLines = env.fitDraftToLines;
        var fmt = env.fmt;
        var formatDuration = env.formatDuration;
        var formatTokens = env.formatTokens;
        var langOf = env.langOf;
        var lastRpcError = env.lastRpcError;
        var LIMITS_CLIENT_THREADS = env.LIMITS_CLIENT_THREADS;
        var LIVE_ACTIVE_MS = env.LIVE_ACTIVE_MS;
        var LIVE_IDLE_MS = env.LIVE_IDLE_MS;
        var LIVE_IDLE_REFRESH_EVERY = env.LIVE_IDLE_REFRESH_EVERY;
        var MarkdownBody = env.MarkdownBody;
        var panelVisibleCount = env.panelVisibleCount;
        var PROMOTE_MAX_LINES = env.PROMOTE_MAX_LINES;
        var promoteCharsPerLine = env.promoteCharsPerLine;
        var REFRESH_INTERVAL_MS = env.REFRESH_INTERVAL_MS;
        var REFRESH_MAX_MS = env.REFRESH_MAX_MS;
        var renderBlocks = env.renderBlocks;
        var sendText = env.sendText;
        var shellDraftOf = env.shellDraftOf;
        var shellOf = env.shellOf;
        var shouldSubmitOnKey = env.shouldSubmitOnKey;
        var t = env.t;
        var waitDraftSettled = env.waitDraftSettled;
        function BtwBody(/** @type {any} */ props) {
          const sessionId = typeof props?.sessionId === "string" ? props.sessionId : "";
          const mode = props?.mode === "tab" ? "tab" : "drawer";
          const onCollapse = typeof props?.onCollapse === "function" ? props.onCollapse : () => {};
          const onClose = typeof props?.onClose === "function" ? props.onClose : onCollapse;
          const visible = props?.visible !== false;
          const [threads, setThreads] = React.useState(/** @type {any[] | null} */ (null));
          const [liveRuns, setLiveRuns] = React.useState(/** @type {any[]} */ ([]));
          const [failed, setFailed] = React.useState(false);
          const [activeId, setActiveId] = React.useState("");
          const [question, setQuestion] = React.useState("");
          const [followQuestion, setFollowQuestion] = React.useState("");
          const [busy, setBusy] = React.useState(false);
          const [notice, setNotice] = React.useState("");
          const [costHint, setCostHint] = React.useState(/** @type {any} */ (null));
          const [badge, setBadge] = React.useState("");
          const [echoAnswer, setEchoAnswer] = React.useState(true);
          const [echoSaving, setEchoSaving] = React.useState(false);
          const [scope, setScope] = React.useState("");
          const [expandedAnswers, setExpandedAnswers] = React.useState(
            /** @type {Record<string, boolean>} */ ({}),
          );
          const aliveRef = React.useRef(true);
          const liveRef = React.useRef(/** @type {any[]} */ ([]));
          const scrollRef = React.useRef(/** @type {any} */ (null));
          const pinnedRef = React.useRef(true);
          const questionRef = React.useRef(/** @type {any} */ (null));
          // 组字期间的标记（复审 B2）：合成事件的 isComposing 不一定有值，靠 composition
          // 事件维护一份 ref，两个输入框共用（同一时刻只有一个在组字）。
          const compositionRef = React.useRef({ active: false });

          React.useEffect(
            () => () => {
              aliveRef.current = false;
            },
            [],
          );

          // 面板真实挂载计数：回执侧据此判断「用户已经在看面板」，不重复弹 toast。
          React.useEffect(() => {
            if (!visible) return undefined;
            panelVisibleCount += 1;
            return () => {
              panelVisibleCount = Math.max(0, panelVisibleCount - 1);
            };
          }, [visible]);

          // 面板底部直接暴露「只在面板显示答案」开关：不用进设置页，减少主对话重复答案。
          React.useEffect(() => {
            callRemote("settings", undefined)
              .then((/** @type {any} */ value) => {
                if (aliveRef.current && value) setEchoAnswer(value.echoAnswer !== false);
              })
              .catch(() => {});
          }, []);

          const toggleEcho = async (/** @type {boolean} */ checked) => {
            if (echoSaving) return;
            setEchoSaving(true);
            setNotice("");
            try {
              const saved = await callRemote("updateSettings", { echoAnswer: !checked });
              if (!aliveRef.current) return;
              setEchoAnswer(saved?.echoAnswer !== false);
            } catch {
              if (aliveRef.current) setNotice(t("echoFailed"));
            } finally {
              if (aliveRef.current) setEchoSaving(false);
            }
          };

          // 切会话：清空上一会话的列表与流式现场。
          React.useEffect(() => {
            setThreads(null);
            setLiveRuns([]);
            liveRef.current = [];
            setActiveId("");
            setFollowQuestion("");
            setNotice("");
            pinnedRef.current = true;
          }, [sessionId]);

          // 面板可见且没开追问输入时，自动聚焦「新旁问」输入框，省一次点击。
          React.useEffect(() => {
            if (!visible || sessionId === "" || activeId !== "") return undefined;
            const timer = setTimeout(() => {
              try {
                questionRef.current?.focus();
              } catch {
                /* 忽略焦点失败 */
              }
            }, 0);
            return () => clearTimeout(timer);
          }, [visible, sessionId, activeId]);

          /**
           * 拉线程列表。quiet = 后台轮询：失败不把界面打红。
           * @param {boolean} [quiet]
           * @returns {Promise<any[] | null>}
           */
          const loadThreads = React.useCallback(
            (quiet = false) =>
              callRemote("threads", { sessionId, limit: LIMITS_CLIENT_THREADS }).then(
                (/** @type {any} */ value) => {
                  if (!aliveRef.current) return null;
                  if (Array.isArray(/** @type {any} */ (value))) {
                    setThreads(value);
                    setFailed(false);
                    return /** @type {any[]} */ (value);
                  }
                  if (!quiet) {
                    setThreads([]);
                    setFailed(true);
                  }
                  return null;
                },
              ),
            [sessionId],
          );

          /** 成本粗估（Phase 1：只提示不阻断；超大压力会话才显示）。 */
          const loadCostHint = React.useCallback(
            () =>
              callRemote("costHint", { sessionId }).then((/** @type {any} */ value) => {
                if (aliveRef.current && value !== null && typeof value === "object") {
                  setCostHint(value);
                }
                return value;
              }),
            [sessionId],
          );

          /** 重新拉徽章（记录数/范围）。提交完成、live 结束、切范围时都要刷新，避免计数落后。 */
          const refreshBadge = React.useCallback(() => {
            const scopeLabel =
              scope === ""
                ? ""
                : t(
                    scope === "session"
                      ? "scopeSession"
                      : scope === "recent"
                        ? "scopeRecent"
                        : "scopeSelection",
                  ).replace(/^范围：|^Scope:\s*/i, "");
            return callRemote("stats", { sessionId, scope: scopeLabel, lang: langOf() }).then(
              (/** @type {any} */ value) => {
                if (!aliveRef.current) return;
                if (value && typeof value.badge === "string") setBadge(value.badge);
              },
            );
          }, [sessionId, scope, t]);

          React.useEffect(() => {
            void refreshBadge();
          }, [refreshBadge]);

          // 面板挂载（tab 打开 / 抽屉展开）时先读一次历史。
          React.useEffect(() => {
            void loadThreads();
          }, [loadThreads]);

          // 成本提示随会话变化刷新；切换会话先清空，避免拿上一个会话的压力吓人。
          React.useEffect(() => {
            setCostHint(null);
            if (sessionId !== "") void loadCostHint();
          }, [sessionId, loadCostHint]);

          // 流式与后台刷新：面板打开期间常驻。有 run 时 350ms 一次、空闲 1s 一次；
          // 空闲时每 4 次才刷一次线程列表，避免无谓 RPC。
          React.useEffect(() => {
            if (sessionId === "" || !visible) return undefined;
            let cancelled = false;
            /** @type {any} */
            let timer;
            let ticks = 0;
            const tick = async () => {
              if (cancelled) return;
              /** @type {any[]} */
              let runs = [];
              try {
                const value = await callRemote("live", { sessionId });
                if (Array.isArray(value?.runs)) runs = value.runs;
              } catch {
                runs = [];
              }
              if (cancelled) return;
              const hadLive = liveRef.current.length > 0;
              const hasLive = runs.length > 0;
              liveRef.current = runs;
              // 空闲轮询（无 run）不重复 set 空数组，省掉每秒一次无意义的重渲染。
              if (hasLive || hadLive) setLiveRuns(runs);
              // 只在 live 结束后刷一次历史（run 进行中 threads 不会变，少传大 payload）。
              if (hadLive && !hasLive) {
                void loadThreads(true);
                void refreshBadge();
              } else if (!hasLive && ticks % LIVE_IDLE_REFRESH_EVERY === 0) void loadThreads(true);
              ticks += 1;
              if (!cancelled)
                timer = setTimeout(tick, runs.length > 0 ? LIVE_ACTIVE_MS : LIVE_IDLE_MS);
            };
            timer = setTimeout(tick, 200);
            return () => {
              cancelled = true;
              clearTimeout(timer);
            };
          }, [sessionId, visible, loadThreads, refreshBadge]);

          // Esc 关闭面板（tab 与回退抽屉同一手感）。用捕获阶段先于宿主/菜单处理，
          // 否则宿主会把 Esc preventDefault 掉，面板永远收不到。
          React.useEffect(() => {
            const onKey = (/** @type {any} */ event) => {
              if (event?.key !== "Escape") return;
              // 焦点在面板或主输入框时都关闭；设置对话框拥有焦点时不抢它的 Esc。
              const active = document.activeElement;
              const inSettings =
                active !== null &&
                typeof active.closest === "function" &&
                active.closest('[role="dialog"]') !== null &&
                active.closest("[data-btw-panel]") === null;
              if (inSettings) return;
              onClose();
            };
            document.addEventListener("keydown", onKey, true);
            return () => document.removeEventListener("keydown", onKey, true);
          }, [onClose]);

          // 自动滚到底：只有用户本来就在底部时才跟随（向上翻历史时不抢滚动条）。
          const onScroll = () => {
            const el = scrollRef.current;
            if (!el) return;
            pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          };
          React.useEffect(() => {
            const el = scrollRef.current;
            if (!el || !pinnedRef.current) return;
            el.scrollTop = el.scrollHeight;
          }, [threads, liveRuns]);

          const metaTextOf = (
            /** @type {any} */ cost,
            /** @type {number} */ ms,
            /** @type {string} */ mode,
          ) => {
            const bounded = mode === "bounded" ? " · bounded" : "";
            if (cost && typeof cost === "object") {
              return `${fmt(t("cost"), {
                newTokens: formatTokens(cost.inputTokens),
                cachedTokens: formatTokens(cost.cacheReadTokens),
                ms: formatDuration(ms),
              })}${bounded}`;
            }
            const duration = ms > 0 ? formatDuration(ms) : "";
            return duration === "" ? "" : `${duration}${bounded}`;
          };

          /**
           * 发问 / 追问：新线程走 `/btw <q>`；追问走 `/btw --thread <id> <q>`，
           * 并在提交前把参数登记到 host（这样 composer 里只出现裸 `/btw`）。
           * @param {string} threadId
           */
          const submit = async (threadId) => {
            const text = (threadId === "" ? question : followQuestion).trim();
            if (text === "" || busy) return;
            setBusy(true);
            setNotice(t("sending"));
            const beforeThreads = Array.isArray(threads) ? threads : [];
            // 用「最近一条记录的时间」判断完成，而不是线程数：
            // 线程数受 20 条上限约束，满额时新问题不会让数量增加，旧逻辑会白等到 120s。
            const beforeAt = beforeThreads.reduce(
              (latest, /** @type {any} */ entry) => Math.max(latest, Number(entry?.at ?? 0)),
              0,
            );
            const flags = [
              threadId === "" ? "" : `--thread ${threadId}`,
              scope === "" ? "" : `--scope ${scope}`,
            ]
              .filter(Boolean)
              .join(" ");
            let line = flags === "" ? `/btw ${text}` : `/btw ${flags} ${text}`;
            if (threadId !== "") {
              const queued = await callRemote("queueFollowUp", {
                sessionId,
                threadId,
                question: text,
                scope,
              }).catch(() => undefined);
              if (queued?.ok === true) line = "/btw";
            }
            try {
              const result = await sendText(sessionId, line);
              if (result !== "ok") {
                setNotice(t("sendFailed"));
                return;
              }
              if (threadId === "") setQuestion("");
              else {
                setFollowQuestion("");
                setActiveId("");
              }
              setNotice(t("sent"));
              // 轮询到「线程数增加 / 轮数增加」为止，最长 REFRESH_MAX_MS；单次失败不中断。
              const deadline = Date.now() + REFRESH_MAX_MS;
              let refreshed = false;
              while (Date.now() < deadline && aliveRef.current) {
                await new Promise((resolve) => setTimeout(resolve, REFRESH_INTERVAL_MS));
                if (!aliveRef.current) break;
                /** @type {any[] | null} */
                let next = null;
                try {
                  next = await loadThreads(true);
                } catch {
                  next = null;
                }
                if (next === null) continue;
                if (next.some((/** @type {any} */ entry) => Number(entry?.at ?? 0) > beforeAt)) {
                  refreshed = true;
                  break;
                }
              }
              void refreshBadge();
              void loadCostHint();
              setNotice(refreshed ? "" : t("sentPending"));
            } finally {
              if (aliveRef.current) setBusy(false);
            }
          };

          /**
           * 一键转正：取 host 生成的 Markdown 草稿，**只插进 composer，不发送**。
           * 输入框已有内容时拒绝，避免覆盖用户正在写的东西。
           * @param {any} thread
           */
          const promote = async (thread) => {
            if (busy) return;
            setBusy(true);
            setNotice("");
            const shell = shellOf(sessionId);
            const actions = shell?.actions;
            if (!actions || typeof actions.setDraft !== "function") {
              setBusy(false);
              setNotice(t("sendFailed"));
              return;
            }
            const existing = shellDraftOf(shell);
            if (typeof existing === "string" && existing.trim() !== "") {
              setBusy(false);
              setNotice(t("promoteBlocked"));
              return;
            }
            const result = await callRemote("promote", {
              sessionId,
              // 线程级转正：host 用首问 + 最后一轮答案组四节草稿。
              threadId: String(thread?.threadId ?? ""),
              lang: langOf(),
            });
            if (result?.ok !== true || typeof result?.text !== "string") {
              setBusy(false);
              setNotice(t("promoteFailed"));
              return;
            }
            const full = result.text;
            const charsPerLine = promoteCharsPerLine();
            const fitted = fitDraftToLines(full, {
              maxLines: PROMOTE_MAX_LINES,
              charsPerLine,
              footer: t("promoteFooter"),
            });
            let shortened = fitted.truncated;
            try {
              actions.setDraft(fitted.text);
            } catch {
              setBusy(false);
              setNotice(t("promoteFailed"));
              return;
            }
            // 估算可能偏乐观（粗体/英文混排字形更宽）：量一次实际行数，超了就按比例
            // 把每行字数收窄再切一次（只重试一次，避免草稿抖动）。
            await waitDraftSettled(() => shellDraftOf(shell), fitted.text);
            const lines = composerDraftLines();
            if (lines !== undefined && lines > PROMOTE_MAX_LINES) {
              const tighter = Math.max(
                4,
                Math.floor(charsPerLine * (PROMOTE_MAX_LINES / lines) * 0.9),
              );
              const second = fitDraftToLines(full, {
                maxLines: PROMOTE_MAX_LINES,
                charsPerLine: tighter,
                footer: t("promoteFooter"),
              });
              if (second.text.length < fitted.text.length) {
                shortened = true;
                try {
                  actions.setDraft(second.text);
                } catch {
                  /* 保留已经插入的那一版，提示语仍按摘要处理 */
                }
                await waitDraftSettled(() => shellDraftOf(shell), second.text);
              }
            }
            setBusy(false);
            setNotice(shortened ? t("promotedShort") : t("promoted"));
          };

          // 折叠按钮：展开/收起单条长答案。展开后保持被点答案的视口位置，避免列表跳回顶部。
          const answerAnchorRef = React.useRef(/** @type {any} */ (null));
          const toggleAnswer = (/** @type {string} */ key) => {
            const list = scrollRef.current;
            /** @type {any} */
            const el =
              list === null || list === undefined
                ? null
                : list.querySelector(`[data-btw-answer-id="${key}"]`);
            answerAnchorRef.current = {
              key,
              top: el === null || el === undefined ? null : el.getBoundingClientRect().top,
            };
            setExpandedAnswers((/** @type {any} */ previous) => ({
              ...previous,
              [key]: !previous[key],
            }));
          };
          React.useLayoutEffect(() => {
            const pending = answerAnchorRef.current;
            if (pending === null || pending === undefined) return;
            answerAnchorRef.current = null;
            const list = scrollRef.current;
            if (list === null || list === undefined || pending.top === null) return;
            const el = list.querySelector(`[data-btw-answer-id="${pending.key}"]`);
            if (el === null || el === undefined) return;
            list.scrollTop += el.getBoundingClientRect().top - pending.top;
          }, [expandedAnswers]);

          /** 范围档位选择器：底部「新旁问」和线程内追问共用同一个 scope 状态。 */
          const renderScopeSelect = (/** @type {string} */ key) =>
            h(
              "select",
              {
                key,
                className: "dsh-btw-select",
                "data-btw-scope": "true",
                value: scope,
                onChange: (/** @type {any} */ event) =>
                  setScope(String(event?.target?.value ?? "")),
              },
              h("option", { value: "" }, t("scopeAny")),
              h("option", { value: "session" }, t("scopeSession")),
              h("option", { value: "recent" }, t("scopeRecent")),
              h("option", { value: "selection" }, t("scopeSelection")),
            );

          /** @param {any} thread @param {number} index */
          const renderThread = (thread, index) => {
            const threadId = String(thread?.threadId ?? "");
            const items = Array.isArray(thread?.items) ? thread.items : [];
            const expanded = activeId === threadId;
            return h(
              "div",
              {
                className: "dsh-btw-thread",
                key: threadId === "" ? String(index) : threadId,
                "data-btw-thread": "true",
                "data-btw-thread-id": threadId,
              },
              ...items.map((/** @type {any} */ item, /** @type {number} */ itemIndex) => {
                const itemKey = `${threadId}:${String(item?.id ?? itemIndex)}`;
                const isLast = itemIndex === items.length - 1;
                const longAnswer = Number(item?.chars ?? 0) > 400;
                const isExpanded = expandedAnswers[itemKey] === true;
                const clamped = !isExpanded && longAnswer;
                return h(
                  "div",
                  { className: "dsh-btw-turn", key: itemKey, "data-btw-turn": "true" },
                  String(item?.question ?? "") === ""
                    ? null
                    : h(
                        "div",
                        { className: "dsh-btw-q", "data-btw-question": "true" },
                        itemIndex === 0
                          ? null
                          : h("span", { className: "dsh-btw-q-label" }, t("followUpLabel")),
                        String(item.question),
                      ),
                  h(MarkdownBody, {
                    blocks: item?.blocks,
                    streaming: false,
                    clamped,
                    answerId: itemKey,
                  }),
                  longAnswer || isExpanded
                    ? h(
                        "button",
                        {
                          type: "button",
                          className: "dsh-btw-btn",
                          "data-btw-expand": "true",
                          ...(isExpanded ? { "data-btw-collapse": "true" } : {}),
                          onClick: () => toggleAnswer(itemKey),
                        },
                        isExpanded ? t("collapseAnswer") : t("expandAnswer"),
                      )
                    : null,
                  (() => {
                    const meta = metaTextOf(
                      item?.cost,
                      Number(item?.ms ?? 0),
                      String(item?.mode ?? ""),
                    );
                    return meta === ""
                      ? null
                      : h("div", { className: "dsh-btw-meta", "data-btw-meta": "true" }, meta);
                  })(),
                  isLast
                    ? h(
                        "div",
                        { className: "dsh-btw-row" },
                        h(
                          "button",
                          {
                            type: "button",
                            className: "dsh-btw-btn",
                            "data-btw-followup": "true",
                            onClick: () => {
                              setActiveId(expanded ? "" : threadId);
                              setFollowQuestion("");
                            },
                          },
                          expanded ? t("followCancel") : t("followUp"),
                        ),
                        h(
                          "button",
                          {
                            type: "button",
                            className: "dsh-btw-btn",
                            "data-btw-promote": "true",
                            title: t("promoteHint"),
                            disabled: busy,
                            onClick: () => void promote(thread),
                          },
                          t("promote"),
                        ),
                      )
                    : null,
                  expanded && isLast
                    ? h(
                        "div",
                        { className: "dsh-btw-composer", "data-btw-thread-input": "true" },
                        h("span", { className: "dsh-btw-composer-label" }, t("followInputLabel")),
                        h("textarea", {
                          className: "dsh-btw-input",
                          "data-btw-input": "true",
                          "data-btw-follow-input": "true",
                          placeholder: t("followPlaceholder"),
                          value: followQuestion,
                          rows: 2,
                          onChange: (/** @type {any} */ event) =>
                            setFollowQuestion(String(event?.target?.value ?? "")),
                          onCompositionStart: () => {
                            compositionRef.current = { active: true };
                          },
                          onCompositionEnd: () => {
                            compositionRef.current = { active: false };
                          },
                          // Enter 发送、Shift+Enter 换行（USIM-U2-13）；输入法组字中不发送。
                          onKeyDown: (/** @type {any} */ event) => {
                            if (!shouldSubmitOnKey(event, compositionRef.current)) return;
                            event.preventDefault();
                            if (busy || followQuestion.trim() === "") return;
                            void submit(threadId);
                          },
                        }),
                        h(
                          "div",
                          { className: "dsh-btw-meta", "data-btw-input-hint": "true" },
                          t("inputHint"),
                        ),
                        h(
                          "div",
                          { className: "dsh-btw-row" },
                          h(
                            "button",
                            {
                              type: "button",
                              className: "dsh-btw-btn",
                              "data-btw-send": "true",
                              disabled: busy || followQuestion.trim() === "",
                              onClick: () => void submit(threadId),
                            },
                            t("followSend"),
                          ),
                          renderScopeSelect("follow-scope"),
                        ),
                      )
                    : null,
                );
              }),
            );
          };

          /** 流式卡片：固定追加在列表最底部（最新一条），结束后由真实线程替换。 */
          const renderLive = (/** @type {any} */ run) => {
            const questionText = String(run?.question ?? "");
            const isFollowUp = (Array.isArray(threads) ? threads : []).some(
              (/** @type {any} */ thread) => thread?.threadId === run?.threadId,
            );
            return h(
              "div",
              {
                className: "dsh-btw-thread dsh-btw-live",
                key: `live:${String(run?.threadId ?? "")}`,
                "data-btw-live": "true",
                "data-btw-thread-id": String(run?.threadId ?? ""),
              },
              questionText === ""
                ? null
                : h(
                    "div",
                    { className: "dsh-btw-q", "data-btw-question": "true" },
                    isFollowUp
                      ? h("span", { className: "dsh-btw-q-label" }, t("followUpLabel"))
                      : null,
                    questionText,
                  ),
              (() => {
                const blocks = Array.isArray(run?.blocks) ? run.blocks : [];
                return blocks.length === 0
                  ? h("div", { className: "dsh-btw-dim", "data-btw-stream-text": "true" }, "…")
                  : h(
                      "div",
                      {
                        className: "dsh-btw-a",
                        "data-btw-stream-text": "true",
                        "data-btw-md": "true",
                      },
                      h("div", { className: "dsh-btw-md" }, ...renderBlocks(blocks, true)),
                    );
              })(),
              h(
                "div",
                { className: "dsh-btw-meta", "data-btw-elapsed": "true" },
                `${
                  Array.isArray(run?.blocks) && run.blocks.length > 0
                    ? t("streaming")
                    : t("thinking")
                } · ${formatDuration(run?.ms)}`,
              ),
            );
          };

          const known = threads ?? [];
          const list =
            threads === null && liveRuns.length === 0
              ? h("div", { className: "dsh-btw-dim" }, "…")
              : known.length === 0 && liveRuns.length === 0
                ? h("div", { className: "dsh-btw-dim", "data-btw-empty": "true" }, t("empty"))
                : [
                    ...known.map(renderThread),
                    ...liveRuns.map((/** @type {any} */ run) => renderLive(run)),
                  ];

          // 成本提示（Phase 1）：只有压力超过阈值才出现；给区间不给精确账单。
          const costHintLast =
            costHint?.level === "warn" && Number(costHint.lastActualPromptTokens) > 0
              ? fmt(t("costLast"), { tokens: formatTokens(costHint.lastActualPromptTokens) })
              : "";
          const costHintText =
            costHint?.level === "warn"
              ? [
                  fmt(t("costHint"), {
                    pressure: formatTokens(costHint.pressureTokens),
                    low: formatTokens(costHint.estimatedLow),
                    high: formatTokens(costHint.estimatedHigh),
                  }),
                  costHintLast,
                ]
                  .filter((part) => part !== "")
                  .join(" ")
              : "";

          // 有 live 卡片时不显示状态条：卡片里已经有「正在生成回答 · 12s」，不需要重复。
          const statusBusy = busy;
          const statusText = busy ? `${t("sending")}（${t("waitHint")}）` : notice;
          // 有 live 卡片时不必重复「正在等待」，但**失败/提示**必须仍然可见
          // （否则面板里提交失败时会静默，USIM-U2-13）。
          const statusVisible = notice !== "" || (statusBusy && liveRuns.length === 0);

          return h(
            "div",
            {
              className: `dsh-btw-panel${mode === "tab" ? " is-tab" : ""}`,
              "data-btw-panel": "true",
              ...(mode === "tab"
                ? { "data-btw-tab": "true" }
                : { "data-btw-overlay": "true", "data-btw-drawer": "true" }),
              role: mode === "tab" ? "region" : "dialog",
              "aria-label": t("title"),
            },
            h(
              "div",
              { className: "dsh-btw-head" },
              h("span", { className: "dsh-btw-head-title" }, t("subtitle")),
              threads !== null && threads.length > 0
                ? h(
                    "span",
                    { className: "dsh-btw-dim", "data-btw-count": "true" },
                    fmt(t("threadCount"), { count: threads.length }),
                  )
                : null,
              mode === "tab"
                ? null
                : h(
                    "button",
                    {
                      type: "button",
                      className: "dsh-btw-btn",
                      "data-btw-collapse": "true",
                      title: t("collapse"),
                      onClick: () => onCollapse(),
                    },
                    t("collapseShort"),
                  ),
              h(
                "button",
                {
                  type: "button",
                  className: "dsh-btw-btn",
                  "data-btw-close": "true",
                  onClick: () => onClose(),
                },
                t("close"),
              ),
            ),
            costHintText === ""
              ? null
              : h(
                  "div",
                  {
                    className: "dsh-btw-cost-hint",
                    "data-btw-cost-hint": "warn",
                    title: t("costHintTitle"),
                  },
                  costHintText,
                ),
            statusVisible
              ? h(
                  "div",
                  {
                    className: `dsh-btw-status${statusBusy ? " is-busy" : ""}`,
                    "data-btw-notice": "true",
                  },
                  statusBusy ? h("span", { className: "dsh-btw-spinner" }, "⟳") : null,
                  h("span", null, statusText),
                )
              : null,
            failed
              ? h(
                  "div",
                  { className: "dsh-btw-err", "data-btw-error": "history_unavailable" },
                  `${t("failed")} — ${lastRpcError}`,
                )
              : h(
                  "div",
                  {
                    className: "dsh-btw-scroll",
                    "data-btw-list": "true",
                    ref: scrollRef,
                    onScroll,
                  },
                  ...(Array.isArray(list) ? list : [list]),
                ),
            activeId === ""
              ? h(
                  "div",
                  { className: "dsh-btw-composer" },
                  h("span", { className: "dsh-btw-composer-label" }, t("newQuestionLabel")),
                  h("textarea", {
                    className: "dsh-btw-input",
                    "data-btw-input": "true",
                    placeholder: t("placeholder"),
                    value: question,
                    rows: 2,
                    ref: questionRef,
                    onChange: (/** @type {any} */ event) =>
                      setQuestion(String(event?.target?.value ?? "")),
                    onCompositionStart: () => {
                      compositionRef.current = { active: true };
                    },
                    onCompositionEnd: () => {
                      compositionRef.current = { active: false };
                    },
                    onKeyDown: (/** @type {any} */ event) => {
                      // 与线程内追问同一套 Enter 语义：Enter 发送、Shift+Enter 换行。
                      if (!shouldSubmitOnKey(event, compositionRef.current)) return;
                      event.preventDefault();
                      if (busy || question.trim() === "") return;
                      void submit("");
                    },
                  }),
                  h(
                    "div",
                    { className: "dsh-btw-meta", "data-btw-input-hint": "true" },
                    t("inputHint"),
                  ),
                  h(
                    "div",
                    { className: "dsh-btw-row" },
                    h(
                      "button",
                      {
                        type: "button",
                        className: "dsh-btw-btn is-primary",
                        "data-btw-send": "true",
                        disabled: busy || question.trim() === "",
                        onClick: () => void submit(""),
                      },
                      t("send"),
                    ),
                    renderScopeSelect("new-scope"),
                  ),
                )
              : null,
            h(
              "div",
              { className: "dsh-btw-footer", "data-btw-hint": "true" },
              h(
                "label",
                { className: "dsh-btw-echo", "data-btw-echo-toggle": "true" },
                h("input", {
                  type: "checkbox",
                  checked: !echoAnswer,
                  disabled: echoSaving,
                  onChange: (/** @type {any} */ event) =>
                    void toggleEcho(event?.target?.checked === true),
                }),
                t("panelOnlyToggle"),
              ),
              mode === "tab"
                ? h(
                    "span",
                    { className: "dsh-btw-meta", "data-btw-resize-hint": "true" },
                    t("resizeHint"),
                  )
                : null,
            ),
            badge === ""
              ? null
              : h("div", { className: "dsh-btw-meta", "data-btw-badge": "true" }, badge),
          );
        }

        /**
         * 自绘 toast（`shell.overlay`）：`/btw` 的执行回执。
         * - 进行中常驻（等待期间不能自己消失）；完成/失败自动消失；
         * - 点击 = 打开旁问面板并收起提示（标题栏也有同样的提示）；
         * - 顶部居中，不盖 composer 与右侧栏按钮。
         */
        return BtwBody;
      }

      return buildBtwBody;
    };
  },
});
