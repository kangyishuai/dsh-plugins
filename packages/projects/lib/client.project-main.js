// @ts-check
// client 半的**详情页主内容容器**（chunk）：页签条 + tabpanel + 窄窗切换 + 右栏挂载位。
//
// 为什么独立成文件（ADR 0030 Stage 4h）：这是 `ProjectDetail` 渲染参数列表里最大的一块（1,677 行）。
// 切分仍用「先证明是表达式」的方法（`const x = <block>` 交给 `node --check`）。
//
//   deps（chunk 创建时的稳定依赖）：h / styles / T / text
//   ctx （每次渲染新建）：这一块引用到的局部量、回调，以及上游 chunk 产出的 `rail` / `body`
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.project-main.js",
  factory() {
    /**
     * @param {{ h: Function, styles: Record<string, any>, T: Record<string, any>,
     *   text: (t: any, key: string, params?: Record<string, unknown>) => string }} deps
     * @returns {(ctx: Record<string, any>) => any}
     */
    return function createProjectMain(deps) {
      var h = deps.h;
      var styles = deps.styles;
      var T = deps.T;
      var text = deps.text;

      /**
       * @param {Record<string, any>} ctx 本帧的局部量与回调（见 client.js 的组装处）
       * @returns {any}
       */
      function projectMain(ctx) {
        var body = ctx.body;
        var busy = ctx.busy;
        var chipButton = ctx.chipButton;
        var colorScheme = ctx.colorScheme;
        var composerEfforts = ctx.composerEfforts;
        var composerKeyIntent = ctx.composerKeyIntent;
        var composerModelLabel = ctx.composerModelLabel;
        var composerModelOpen = ctx.composerModelOpen;
        var composerPicked = ctx.composerPicked;
        var composerTarget = ctx.composerTarget;
        var coordFoldOpen = ctx.coordFoldOpen;
        var coordinatorBusy = ctx.coordinatorBusy;
        var coordinatorDraft = ctx.coordinatorDraft;
        var coordinatorMsg = ctx.coordinatorMsg;
        var coordPicked = ctx.coordPicked;
        var coordPillLabel = ctx.coordPillLabel;
        var coordPillOpen = ctx.coordPillOpen;
        var createThread = ctx.createThread;
        var data = ctx.data;
        var dispatchRoute = ctx.dispatchRoute;
        var draft = ctx.draft;
        var exec = ctx.exec;
        var executeApproval = ctx.executeApproval;
        var filter = ctx.filter;
        var glyph = ctx.glyph;
        var gridRef = ctx.gridRef;
        var hasDir = ctx.hasDir;
        var imeStateRef = ctx.imeStateRef;
        var inlineCenter = ctx.inlineCenter;
        var inlineRowGap4 = ctx.inlineRowGap4;
        var isImeConfirmKey = ctx.isImeConfirmKey;
        var minWidthStack = ctx.minWidthStack;
        var modelOptions = ctx.modelOptions;
        var narrow = ctx.narrow;
        var narrowPane = ctx.narrowPane;
        var oneLineEllipsis = ctx.oneLineEllipsis;
        var panelQuery = ctx.panelQuery;
        var pills = ctx.pills;
        var rail = ctx.rail;
        var resolveApproval = ctx.resolveApproval;
        var routeBusy = ctx.routeBusy;
        var routeResult = ctx.routeResult;
        var routeText = ctx.routeText;
        var rowGap6 = ctx.rowGap6;
        var rowGap8 = ctx.rowGap8;
        var runSlashCommand = ctx.runSlashCommand;
        var saveComposerModel = ctx.saveComposerModel;
        var saveCoordinatorModel = ctx.saveCoordinatorModel;
        var sendCoordinator = ctx.sendCoordinator;
        var setArtifactViewer = ctx.setArtifactViewer;
        var setCarousel = ctx.setCarousel;
        var setComposerModelOpen = ctx.setComposerModelOpen;
        var setComposerPick = ctx.setComposerPick;
        var setComposerTarget = ctx.setComposerTarget;
        var setCoordFoldOpen = ctx.setCoordFoldOpen;
        var setCoordinatorConfirm = ctx.setCoordinatorConfirm;
        var setCoordinatorDraft = ctx.setCoordinatorDraft;
        var setCoordPick = ctx.setCoordPick;
        var setCoordPillOpen = ctx.setCoordPillOpen;
        var setDraft = ctx.setDraft;
        var setExpandedThread = ctx.setExpandedThread;
        var setFilter = ctx.setFilter;
        var setPanelQuery = ctx.setPanelQuery;
        var setPanelSettingsOpen = ctx.setPanelSettingsOpen;
        var setRouteText = ctx.setRouteText;
        var setShowDiagnostics = ctx.setShowDiagnostics;
        var setShowRouteRow = ctx.setShowRouteRow;
        var setSlashIndex = ctx.setSlashIndex;
        var setTab = ctx.setTab;
        var showDiagnostics = ctx.showDiagnostics;
        var showRouteRow = ctx.showRouteRow;
        var slashIndex = ctx.slashIndex;
        var slashMatches = ctx.slashMatches;
        var slashOpen = ctx.slashOpen;
        var stackColumn6 = ctx.stackColumn6;
        var t = ctx.t;
        var tab = ctx.tab;
        var tabListKeyDown = ctx.tabListKeyDown;
        var tabs = ctx.tabs;
        var threadAction = ctx.threadAction;
        var threadInputRef = ctx.threadInputRef;
        var toggleFilter = ctx.toggleFilter;
        var userName = ctx.userName;
        var visibleTabs = ctx.visibleTabs;
        var Z = ctx.Z;
        return h(
          "div",
          {
            ref: gridRef,
            style: narrow ? styles.detailGridNarrow : styles.detailGrid,
            "data-projects-detail-grid": "",
            "data-narrow-pane": narrow ? narrowPane : "",
            ...(narrow
              ? {
                  role: "tabpanel",
                  id: `projects-narrow-panel-${narrowPane}`,
                  "aria-labelledby": `projects-narrow-tab-${narrowPane}`,
                }
              : {}),
          },
          // —— 左列：项目对话（thread 操作条 / 协调者 / composer / 按规则派活 / 审批）——
          h(
            "div",
            {
              // 宽窗让 composer 贴左列底部（Claude 形状）；窄窗单列时不撑高，避免中间一大段空白
              // 单列（窄窗）也要撑高：否则 composer 紧跟在内容后面、悬在页面中部，
              // 线程栏还得往下滚（UI 复审实测）。spacer 的 flex:1 会把它推到底部。
              style: narrow
                ? { ...styles.mainCol, minHeight: "calc(100vh - 200px)" }
                : {
                    ...styles.mainCol,
                    minHeight: "calc(100vh - 160px)",
                    display: "flex",
                    flexDirection: "column",
                  },
              "data-projects-detail-main": "",
            },
            // 诊断摘要：一行说清"工作区/协调者/轮询"三件事，点「详情」才展开原始行
            h(
              "div",
              {
                style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
                "data-projects-diagnostics": "",
              },
              // USIM-U1-02：首屏先给人话「下一步」，行话（工作区/协调者/轮询）降到第二行，
              // 每个术语带 title 说明——能力一个不少，但新用户不用先学生词。
              h(
                "span",
                {
                  style: { ...styles.meta, fontSize: "12px", whiteSpace: "normal" },
                  "data-projects-diag-human": "",
                },
                text(
                  t,
                  hasDir === false
                    ? "detail.diag.nextNoDir"
                    : data.coordinator?.available === true
                      ? "detail.diag.nextReady"
                      : "detail.diag.nextNoCoordinator",
                ),
              ),
              h(
                "span",
                {
                  style: { ...styles.meta, fontSize: "11.5px", color: T.faint },
                  "data-projects-diag-tech": "",
                },
                h(
                  "span",
                  { title: text(t, "detail.diag.workspaceHint") },
                  hasDir
                    ? text(t, "detail.diag.workspaceBound")
                    : text(t, "detail.diag.workspaceUnbound"),
                ),
                " · ",
                h(
                  "span",
                  { title: text(t, "detail.diag.coordinatorHint") },
                  data.coordinator?.available === true
                    ? text(t, "detail.diag.coordinatorReady")
                    : text(t, "detail.diag.coordinatorEmpty"),
                ),
                " · ",
                h(
                  "span",
                  { title: text(t, "detail.diag.pollHint") },
                  data.poll?.running === true
                    ? text(t, "detail.diag.pollRunning")
                    : text(t, "detail.diag.pollStopped"),
                ),
              ),
              h("span", { style: { flex: "1 1 auto" } }),
              h(
                "button",
                {
                  type: "button",
                  style: { ...styles.secondaryButton, fontSize: "11px", padding: "0 8px" },
                  "data-projects-diagnostics-toggle": showDiagnostics ? "open" : "closed",
                  onClick: () => setShowDiagnostics(!showDiagnostics),
                },
                text(t, "detail.diag.details"),
              ),
            ),
            // 主列空态：Claude 的项目主页有一段"欢迎 + 怎么用"的文字，不是纯空白
            // 右栏已经有「欢迎回来」，这里再放一块会像两个页面拼在一起（审查 UI P2）
            null,
            threadAction.message !== ""
              ? h(
                  "div",
                  {
                    style: {
                      ...styles.meta,
                      color: threadAction.ok === false ? T.danger : T.text,
                    },
                    "data-projects-thread-action-result": "",
                    // F20/P1-4：冒烟要点按钮验结果态，ok 也要能读（成功条/失败条）
                    "data-projects-thread-action-ok": String(threadAction.ok),
                  },
                  threadAction.message,
                )
              : null,
            !hasDir && (Array.isArray(data.threads) ? data.threads.length : 0) === 0
              ? h(
                  "div",
                  {
                    // 默认也收进「详情」里：主列顶部只留一行摘要（参考图顶部没有排障段落）
                    style: showDiagnostics
                      ? { ...styles.meta, whiteSpace: "nowrap" }
                      : { ...styles.meta, whiteSpace: "nowrap", display: "none" },
                    title: text(t, "detail.noDirHint"),
                    "data-projects-no-dir-hint": "",
                  },
                  text(t, "detail.noDirHint"),
                )
              : null,
            // —— U4/F9/F10/F11/F13：协调者区（**不是**宿主 composer）——
            // 一个长期会话：你只跟它说话；它在线程跑完后汇报（结论上浮 + thread chip）。
            // 没有会话时显示"建协调者"；compaction 缺失时如实说明（F10 的判空兜底）。
            (() => {
              const coordinator = data.coordinator || null;
              const available = coordinator?.available === true;
              const messages = Array.isArray(coordinator?.messages)
                ? coordinator.messages.slice(-4)
                : [];
              const chips = (Array.isArray(coordinator?.threads) ? coordinator.threads : []).slice(
                0,
                6,
              );
              const compaction = coordinator?.compaction || null;
              return h(
                "div",
                {
                  style: styles.coordinator,
                  "data-projects-coordinator": available ? "ready" : "empty",
                  "data-projects-coordinator-available": available ? "yes" : "no",
                  "data-projects-coordinator-session": String(coordinator?.sessionId ?? ""),
                },
                h(
                  "div",
                  { style: { display: "flex", alignItems: "center", gap: "8px", minWidth: 0 } },
                  h(
                    "span",
                    { style: styles.name, "data-projects-coordinator-title": "" },
                    text(t, "detail.coordinator"),
                  ),
                  available
                    ? h(
                        "span",
                        {
                          style:
                            colorScheme === "light"
                              ? { ...styles.pill, background: "rgba(0,0,0,0.045)" }
                              : styles.pill,
                          "data-projects-coordinator-state": "ready",
                        },
                        String(coordinator.sessionId).slice(0, 10),
                      )
                    : null,
                  h("span", { style: { flex: "1 1 auto" } }),
                  available
                    ? h(
                        "button",
                        {
                          type: "button",
                          style: {
                            ...styles.secondaryButton,
                            padding: "2px 10px",
                            fontSize: "12px",
                          },
                          "data-projects-coordinator-restart": "",
                          disabled: coordinatorBusy,
                          onClick: () => setCoordinatorConfirm("restart"),
                        },
                        text(t, "detail.coordinatorRestart"),
                      )
                    : h(
                        "button",
                        {
                          type: "button",
                          style: {
                            ...styles.secondaryButton,
                            padding: "2px 10px",
                            fontSize: "12px",
                          },
                          "data-projects-coordinator-create": "",
                          disabled: coordinatorBusy,
                          onClick: () => setCoordinatorConfirm("create"),
                        },
                        text(t, "detail.coordinatorCreate"),
                      ),
                ),
                // AUD-HIST-06：明确告诉用户「没配协调者 = 线程结束不会唤醒任何人」，
                // 否则用户会以为自动汇报坏了（真实数据里 154 条 no-coordinator 都来自这种项目）。
                available
                  ? null
                  : h(
                      "div",
                      {
                        style: { ...styles.meta, color: T.faint },
                        "data-projects-coordinator-wake-hint": "",
                      },
                      text(t, "detail.coordinatorNoWake"),
                    ),
                compaction
                  ? h(
                      "div",
                      {
                        // 窄窗隐藏：这是部署能力说明（无 compaction），不属于对话内容
                        style:
                          narrow || !showDiagnostics
                            ? { ...styles.meta, display: "none" }
                            : styles.meta,
                        "data-projects-coordinator-compaction": compaction.available ? "yes" : "no",
                        title: String(compaction.note || compaction.mode || ""),
                      },
                      compaction.available
                        ? text(t, "detail.coordinatorCompactionYes", {
                            mode: String(compaction.mode ?? ""),
                          })
                        : text(t, "detail.coordinatorCompactionNo"),
                    )
                  : null,
                messages.length > 0
                  ? h(
                      "div",
                      { style: styles.dayDivider, "data-projects-day-divider": "" },
                      h("span", {
                        style: { flex: "1 1 auto", height: "1px", background: T.borderSoft },
                      }),
                      text(t, "detail.today"),
                      h("span", {
                        style: { flex: "1 1 auto", height: "1px", background: T.borderSoft },
                      }),
                    )
                  : null,
                messages.length === 0
                  ? h(
                      "div",
                      { style: styles.meta, "data-projects-coordinator-empty": "" },
                      text(t, "detail.coordinatorEmpty"),
                    )
                  : h(
                      "div",
                      { style: { display: "flex", flexDirection: "column", gap: "4px" } },
                      messages.length > 3
                        ? h(
                            "button",
                            {
                              type: "button",
                              style: {
                                ...styles.meta,
                                textAlign: "left",
                                background: "transparent",
                                border: "none",
                                padding: "0 0 2px",
                                cursor: "pointer",
                                color: T.dim,
                              },
                              "data-projects-coordinator-folded": "",
                              "data-projects-coordinator-folded-open": coordFoldOpen
                                ? "true"
                                : "false",
                              onClick: () => setCoordFoldOpen(!coordFoldOpen),
                            },
                            coordFoldOpen
                              ? text(t, "detail.coordinatorFoldHide")
                              : text(t, "detail.coordinatorFold", {
                                  count: messages.length - 3,
                                }),
                          )
                        : null,
                      messages.length > 3 && coordFoldOpen
                        ? messages
                            .slice(0, messages.length - 3)
                            .map((/** @type {any} */ item, /** @type {number} */ index) =>
                              h(
                                "div",
                                {
                                  key: `fold-${String(index)}`,
                                  style:
                                    item.role === "assistant"
                                      ? styles.coordinatorBubble
                                      : colorScheme === "light"
                                        ? {
                                            ...styles.coordinatorBubbleUser,
                                            background: "rgba(0,0,0,0.045)",
                                          }
                                        : styles.coordinatorBubbleUser,
                                  "data-projects-coordinator-message": String(item.role),
                                  "data-projects-coordinator-message-folded": "",
                                },
                                String(item.text ?? "").slice(0, 400),
                              ),
                            )
                        : null,
                      messages
                        .slice(Math.max(0, messages.length - 3))
                        // 结论已在上面单独成块：列表里剔除同一条，避免同一句话出现两次
                        .filter(
                          (/** @type {any} */ item) =>
                            !(
                              item.role === "assistant" &&
                              String(item.text ?? "").trim() ===
                                String(coordinator?.conclusion ?? "").trim() &&
                              String(coordinator?.conclusion ?? "").trim() !== ""
                            ),
                        )
                        .map((/** @type {any} */ item, /** @type {number} */ index) =>
                          h(
                            "div",
                            {
                              key: String(index),
                              style:
                                item.role === "assistant"
                                  ? styles.coordinatorBubble
                                  : styles.coordinatorBubbleUser,
                              "data-projects-coordinator-message": String(item.role),
                            },
                            String(item.text ?? "").slice(0, 400),
                          ),
                        ),
                    ),
                String(coordinator?.conclusion ?? "") !== ""
                  ? h(
                      "div",
                      { style: styles.conclusion, "data-projects-coordinator-report": "" },
                      text(t, "detail.conclusionLine", {
                        label: text(t, "detail.coordinatorConclusion"),
                        text: String(coordinator.conclusion).slice(0, 400),
                      }),
                    )
                  : null,
                // M6：结论旁的产物 chip（Claude 的「结论 + 产物」）
                Array.isArray(coordinator?.artifacts) && coordinator.artifacts.length > 0
                  ? h(
                      "div",
                      {
                        style: { display: "flex", flexWrap: "wrap", gap: "6px" },
                        "data-projects-coordinator-artifacts": "",
                      },
                      coordinator.artifacts.map((/** @type {any} */ item) =>
                        h(
                          "span",
                          {
                            key: String(item.id),
                            style: {
                              ...styles.inlineChip,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "5px",
                              maxWidth: "200px",
                              cursor: "pointer",
                            },
                            "data-projects-coordinator-artifact": String(item.id),
                            title: String(item.title || item.id),
                            onClick: () => setArtifactViewer(item),
                          },
                          String(item.kind ?? "") === "markdown" ||
                            String(item.kind ?? "") === "json" ||
                            String(item.kind ?? "") === "csv"
                            ? h("img", {
                                src:
                                  String(item.coverUrl ?? "") !== ""
                                    ? String(item.coverUrl)
                                    : `/artifacts/${encodeURIComponent(String(item.id))}/cover.svg`,
                                alt: "",
                                style: {
                                  width: "20px",
                                  height: "15px",
                                  objectFit: "cover",
                                  borderRadius: "3px",
                                },
                              })
                            : null,
                          h(
                            "span",
                            {
                              style: {
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              },
                            },
                            String(item.title || item.id),
                          ),
                        ),
                      ),
                    )
                  : null,
                chips.length > 0
                  ? h(
                      "div",
                      {
                        style: {
                          display: "flex",
                          flexDirection: "column",
                          gap: "1px",
                          marginTop: "2px",
                          "data-projects-coordinator-refs": "",
                        },
                      },
                      chips.map((/** @type {any} */ chip) => {
                        var chipState = String(chip.state ?? "idle");
                        return h(
                          "div",
                          {
                            key: String(chip.sessionId),
                            style: styles.refRow,
                            title: String(chip.title || chip.sessionId),
                            "data-projects-coordinator-ref": String(chip.sessionId),
                            "data-projects-coordinator-chip": String(chip.sessionId),
                            "data-projects-chip-branch": String(chip.branch ?? ""),
                            "data-projects-chip-pr":
                              Number(chip.prNumber) > 0 ? String(Number(chip.prNumber)) : "",
                            onClick: () => setExpandedThread(String(chip.sessionId)),
                          },
                          h("span", { style: { color: T.dim, fontSize: "12px" } }, "└"),
                          h(
                            "span",
                            {
                              style: {
                                display: "inline-flex",
                                color:
                                  chipState === "resolved"
                                    ? T.success
                                    : chipState === "working"
                                      ? T.accentText
                                      : chipState === "failed"
                                        ? T.danger
                                        : T.dim,
                              },
                              "data-projects-chip-dot": chipState,
                            },
                            chipState === "working"
                              ? glyph("arc", 12)
                              : chipState === "resolved"
                                ? glyph("check", 12)
                                : h("span", { style: styles.chipDot, background: T.faint }),
                          ),
                          h(
                            "span",
                            {
                              style: {
                                ...oneLineEllipsis,
                                fontSize: "12.5px",
                              },
                            },
                            String(chip.title || chip.sessionId).slice(0, 48),
                          ),
                          Number(chip.prNumber) > 0
                            ? h(
                                "span",
                                {
                                  style: {
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "3px",
                                    color: T.success,
                                    fontSize: "11.5px",
                                  },
                                },
                                glyph("pr", 12),
                                `#${Number(chip.prNumber)}`,
                              )
                            : null,
                          h("span", { style: { flex: "1 1 auto" } }),
                          h(
                            "span",
                            {
                              style: { color: T.dim, fontSize: "12px", paddingLeft: "4px" },
                              "data-projects-coordinator-ref-menu": String(chip.sessionId),
                            },
                            "⋯",
                          ),
                        );
                      }),
                    )
                  : null,
                // F21：轮询状态 + 实验性实时监听开关（**默认关**，说明会建临时 webhook）
                h(
                  "div",
                  {
                    // 窄窗隐藏：这一行是排障信息（"PR 轮询·上次·间隔"），Claude 的窄屏不摆它
                    style: {
                      display: narrow || !showDiagnostics ? "none" : "flex",
                      gap: "8px",
                      alignItems: "center",
                      flexWrap: "wrap",
                    },
                    "data-projects-detail-poll-row": "",
                  },
                  h(
                    "span",
                    {
                      style: styles.meta,
                      "data-projects-poll-state":
                        data.poll?.running === true ? "running" : "stopped",
                    },
                    text(t, "settings.pollState", {
                      state:
                        data.poll?.running === true
                          ? text(t, "settings.pollRunning")
                          : text(t, "settings.pollStopped"),
                      at: data.poll?.lastAt
                        ? new Date(Number(data.poll.lastAt)).toLocaleTimeString()
                        : "—",
                      delay: String(Math.round(Number(data.poll?.nextDelayMs ?? 30000) / 1000)),
                    }),
                  ),
                  h(
                    "label",
                    {
                      style: {
                        ...rowGap6,
                        fontSize: "11.5px",
                        color: T.dim,
                        marginLeft: "auto",
                      },
                      title: text(t, "settings.realtimeCiHint"),
                      "data-projects-detail-realtime-ci-row": "",
                      "aria-disabled": "true",
                    },
                    h("input", {
                      type: "checkbox",
                      // B2 复审 P1-2：实时监听**未实现**（要 gh webhook forward + 管理员 + 验签），
                      // 以前开关能点能存却什么也不启动，属于假承诺；现在 disabled 并写明原因。
                      checked: false,
                      disabled: true,
                      "data-projects-detail-realtime-ci": "",
                      "data-projects-detail-realtime-ci-implemented": "no",
                    }),
                    text(t, "settings.realtimeCi"),
                  ),
                ),
                Number(pills.working ?? 0) > 0
                  ? h(
                      "div",
                      { style: styles.workingRow, "data-projects-working-row": "" },
                      h("span", { style: { color: "#c2703e", fontSize: "13px" } }, "✳"),
                      h(
                        "span",
                        {},
                        text(t, "detail.workingLine", { count: Number(pills.working ?? 0) }),
                      ),
                    )
                  : null,
                // 协调者输入已并入底部 composer（目标切换）；这里只留模型药丸，且只在有会话时显示
                h(
                  "div",
                  {
                    style: {
                      display: coordinator?.available === true ? "flex" : "none",
                      gap: "6px",
                      alignItems: "center",
                    },
                  },
                  h(
                    "div",
                    { style: { position: "relative", flex: "none" } },
                    h(
                      "button",
                      {
                        type: "button",
                        style: {
                          ...chipButton,
                          whiteSpace: "nowrap",
                        },
                        "data-projects-coordinator-model-pill": "",
                        "data-projects-coordinator-model-pill-label": coordPillLabel,
                        "data-projects-coordinator-model-open": coordPillOpen ? "true" : "false",
                        title: text(t, "detail.coordinatorModelHint"),
                        onClick: () => setCoordPillOpen(!coordPillOpen),
                      },
                      `${coordPillLabel} ▾`,
                    ),
                    coordPillOpen
                      ? h(
                          "div",
                          {
                            style: {
                              position: "absolute",
                              right: 0,
                              top: "calc(100% + 8px)",
                              zIndex: 14,
                              minWidth: "250px",
                              background: T.card,
                              border: `1px solid ${T.border}`,
                              borderRadius: "8px",
                              boxShadow: "0 8px 24px rgba(0,0,0,0.3)",
                              padding: "8px",
                              ...stackColumn6,
                              color: T.text,
                            },
                            "data-projects-coordinator-model-menu": "",
                          },
                          h(
                            "span",
                            { style: { ...styles.meta, fontSize: "11px" } },
                            text(t, "detail.coordinatorModelMenuTitle"),
                          ),
                          modelOptions.length > 0
                            ? h(
                                "select",
                                {
                                  style: styles.input,
                                  value: `${String(coordPicked.provider ?? "")}:${String(coordPicked.model ?? "")}`,
                                  "data-projects-coordinator-model-select": "",
                                  onChange: (/** @type {any} */ event) => {
                                    const key = String(event.target.value || "");
                                    const sep = key.indexOf(":");
                                    setCoordPick({
                                      provider: sep >= 0 ? key.slice(0, sep) : "",
                                      model: sep >= 0 ? key.slice(sep + 1) : key,
                                      effort: "",
                                    });
                                  },
                                },
                                [""].map((/** @type {string} */ value) =>
                                  h(
                                    "option",
                                    { key: "inherit", value: value },
                                    text(t, "detail.composerModelInherit"),
                                  ),
                                ),
                                modelOptions.map((/** @type {any} */ option) =>
                                  h(
                                    "option",
                                    { key: option.key, value: option.key },
                                    String(option.label),
                                  ),
                                ),
                              )
                            : h(
                                "div",
                                {
                                  style: { display: "flex", flexDirection: "column", gap: "4px" },
                                  "data-projects-coordinator-model-manual-menu": "",
                                },
                                h("input", {
                                  style: styles.input,
                                  value: `${String(coordPicked.provider ?? "")}|${String(coordPicked.model ?? "")}`,
                                  placeholder: "provider|model",
                                  "data-projects-coordinator-model-manual": "",
                                  onChange: (/** @type {any} */ event) =>
                                    setCoordPick((/** @type {any} */ prev) => {
                                      const text = String(event.target.value || "");
                                      const sep = text.indexOf("|");
                                      return {
                                        ...(prev ?? {}),
                                        provider: sep >= 0 ? text.slice(0, sep) : "",
                                        model: sep >= 0 ? text.slice(sep + 1) : text,
                                      };
                                    }),
                                }),
                              ),
                          h("input", {
                            style: styles.input,
                            value: String(coordPicked.effort ?? ""),
                            placeholder: text(t, "detail.effortPlaceholder"),
                            "data-projects-coordinator-model-effort": "",
                            onChange: (/** @type {any} */ event) =>
                              setCoordPick((/** @type {any} */ prev) => ({
                                ...(prev ?? {}),
                                effort: String(event.target.value || ""),
                              })),
                          }),
                          h(
                            "div",
                            { style: { display: "flex", gap: "6px" } },
                            h(
                              "button",
                              {
                                type: "button",
                                style: {
                                  ...styles.primaryButton,
                                  padding: "2px 10px",
                                  fontSize: "12px",
                                },
                                "data-projects-coordinator-model-save": "",
                                onClick: saveCoordinatorModel,
                              },
                              text(t, "detail.composerModelSave"),
                            ),
                          ),
                        )
                      : null,
                  ),
                ),
                coordinatorMsg !== ""
                  ? h(
                      "div",
                      { style: styles.meta, "data-projects-coordinator-result": "" },
                      coordinatorMsg,
                    )
                  : null,
              );
            })(),
            // 按规则派活：保留既有语义（一句话决定怎么做），锚点与旧 UI 一致；
            // 窄窗隐藏（三行输入框堆叠太吵），入口仍在「项目设置 → 通用」的指令里
            h(
              "div",
              {
                style: {
                  display: narrow || !showRouteRow ? "none" : "flex",
                  gap: "8px",
                  alignItems: "center",
                },
                "data-projects-route-row": "",
              },
              h("input", {
                style: styles.input,
                value: routeText,
                placeholder: text(t, "detail.routePlaceholder"),
                "data-projects-route-input": "",
                onChange: (/** @type {any} */ event) => setRouteText(event.target.value),
                onKeyDown: (/** @type {any} */ event) => {
                  // 复审 A4：派单会真的起协调者回合，IME 上词绝不能触发。
                  if (isImeConfirmKey(event)) return;
                  if (event.key === "Enter") dispatchRoute();
                },
                disabled: routeBusy,
              }),
              h(
                "button",
                {
                  type: "button",
                  style: styles.secondaryButton,
                  "data-projects-route-dispatch": "",
                  "data-projects-route-run": "",
                  onClick: dispatchRoute,
                  disabled: routeBusy,
                },
                routeBusy ? text(t, "detail.routeBusy") : text(t, "detail.routeDispatch"),
              ),
            ),
            routeResult
              ? h(
                  "div",
                  {
                    style: styles.meta,
                    "data-projects-route-result": "",
                    "data-projects-route-executed": routeResult.executed ? "yes" : "no",
                    title: routeResult.decision
                      ? `by=${String(routeResult.decision.by)} action=${String(routeResult.decision.action)}${routeResult.decision.ruleId ? ` rule=${String(routeResult.decision.ruleId)}` : ""}${routeResult.decision.blockedReason ? ` reason=${String(routeResult.decision.blockedReason)}` : ""}`
                      : "",
                  },
                  (() => {
                    const decision = routeResult.decision;
                    if (!decision) return routeResult.reason ? String(routeResult.reason) : "";
                    const action = String(decision.action);
                    const actionText = text(t, `detail.routeAction.${action}`);
                    const how =
                      decision.ruleId && decision.by !== "fallback"
                        ? text(t, "detail.routeBy.rule", { rule: String(decision.ruleId) })
                        : text(t, "detail.routeBy.fallback");
                    if (routeResult.executed)
                      return text(t, "detail.routeOk", { how, action: actionText });
                    // 被拦下的情况：说清"想做什么、为什么没做、可以怎么办"
                    const level = String(decision.blockedReason ?? "").replace(/^autonomy\//u, "");
                    const head = text(t, "detail.routeBlocked", {
                      how,
                      action: actionText,
                      level: level || "?",
                    });
                    return text(t, "detail.routeBlockedLine", {
                      head,
                      reason: text(t, "detail.routeBlockedHint"),
                    });
                  })(),
                )
              : null,
            (() => {
              const all = Array.isArray(data.approvals) ? data.approvals : [];
              const pending = all.filter((/** @type {any} */ item) => item.status === "pending");
              // 已批准但还没执行：这才是「批准 ≠ 可执行」里那独立的一步，必须有入口
              const runnable = all.filter(
                (/** @type {any} */ item) =>
                  item.status === "approved" &&
                  !(typeof item.executedAt === "string" && item.executedAt !== ""),
              );
              if (pending.length === 0 && runnable.length === 0) return null;
              // AUD-PROJ-07：不可逆动作的确认界面必须写清影响面（ADR 0002 第 2 条）。
              // 影响面由服务端投影（`listApprovals` 附上 item.impact：白名单 + 截断），
              // 这里只拼**纯文本**节点——绝不把 args 当 HTML 塞进 DOM。
              const impactNode = (/** @type {any} */ item) => {
                const impact = item.impact;
                if (!impact || !Array.isArray(impact.rows) || impact.rows.length === 0) return null;
                return h(
                  "div",
                  {
                    style: { ...styles.meta, color: T.faint, fontSize: "11.5px", minWidth: 0 },
                    "data-projects-approval-impact": item.requestId,
                    "data-projects-approval-impact-rows": String(impact.rows.length),
                  },
                  impact.rows.map((/** @type {any} */ part, /** @type {number} */ index) => [
                    index > 0 ? h("span", { key: `sep-${part.key}` }, " · ") : null,
                    h(
                      "span",
                      { key: `k-${part.key}`, "data-projects-approval-impact-key": part.key },
                      `${part.label}=${part.value}`,
                    ),
                  ]),
                );
              };
              const row = (/** @type {any} */ item, /** @type {any} */ actions) =>
                h(
                  "div",
                  {
                    key: item.requestId,
                    style: { display: "flex", gap: "8px", alignItems: "center" },
                    "data-projects-approval-row": item.requestId,
                  },
                  h(
                    "span",
                    {
                      style: {
                        ...styles.meta,
                        flex: 1,
                        ...minWidthStack,
                        gap: "1px",
                      },
                    },
                    h("span", { style: { minWidth: 0 } }, `${item.action} · ${item.reason}`),
                    impactNode(item),
                  ),
                  ...actions,
                );
              return h(
                "div",
                {
                  "data-projects-approvals": "",
                  style: {
                    border: `1px solid ${T.borderSoft}`,
                    borderRadius: "10px",
                    padding: "10px",
                    ...stackColumn6,
                  },
                },
                h("div", { style: styles.name }, text(t, "detail.approvalsTitle")),
                pending.map((/** @type {any} */ item) =>
                  row(item, [
                    h(
                      "button",
                      {
                        key: "approve",
                        type: "button",
                        style: styles.secondaryButton,
                        "data-projects-approval-approve": item.requestId,
                        onClick: () => resolveApproval(item.requestId, "approved"),
                      },
                      text(t, "detail.approve"),
                    ),
                    h(
                      "button",
                      {
                        key: "reject",
                        type: "button",
                        style: { ...styles.secondaryButton, color: T.danger },
                        "data-projects-approval-reject": item.requestId,
                        onClick: () => resolveApproval(item.requestId, "rejected"),
                      },
                      text(t, "detail.reject"),
                    ),
                  ]),
                ),
                runnable.map((/** @type {any} */ item) =>
                  row(item, [
                    h(
                      "button",
                      {
                        key: "execute",
                        type: "button",
                        style: styles.secondaryButton,
                        disabled: exec.busy === item.requestId,
                        "data-projects-approval-execute": item.requestId,
                        onClick: () => executeApproval(item.requestId),
                      },
                      text(t, "detail.execute"),
                    ),
                  ]),
                ),
              );
            })(),
            exec.message !== ""
              ? h(
                  "div",
                  {
                    style: { ...styles.meta, color: exec.ok === false ? T.danger : T.text },
                    "data-projects-approval-exec-result": "",
                  },
                  exec.message,
                )
              : null,
            // 把对话内容留在上方，composer 贴左列底部（Claude 形状）
            h("div", {
              style: { flex: "1 1 auto", minHeight: "12px" },
              "data-projects-composer-spacer": "",
            }),
            h(
              "div",
              {
                style: colorScheme === "light" ? styles.composerCardLight : styles.composerCard,
                "data-projects-composer": "",
              },
              slashOpen && slashMatches.length > 0
                ? h(
                    "div",
                    {
                      style: {
                        display: "flex",
                        flexDirection: "column",
                        gap: "1px",
                        marginBottom: "4px",
                        border: `1px solid ${T.borderSoft}`,
                        borderRadius: "10px",
                        padding: "4px",
                        background: T.panel,
                      },
                      "data-panel-slash-menu": "",
                    },
                    slashMatches.map((/** @type {any} */ command) =>
                      h(
                        "button",
                        {
                          type: "button",
                          key: command.key,
                          "data-panel-slash": command.key,
                          "data-panel-slash-active":
                            slashMatches[slashIndex]?.key === command.key ? "true" : "false",
                          style: {
                            ...rowGap8,
                            border: "none",
                            background:
                              slashMatches[slashIndex]?.key === command.key
                                ? T.hover
                                : "transparent",
                            color: T.text,
                            fontSize: "12.5px",
                            textAlign: "left",
                            padding: "4px 6px",
                            borderRadius: "6px",
                            cursor: "pointer",
                          },
                          onClick: () => runSlashCommand(command),
                        },
                        h("span", { style: { color: T.faint, width: "44px" } }, `/${command.key}`),
                        h("span", {}, command.label),
                      ),
                    ),
                  )
                : null,
              // 目标切换：协调者 / 新线程（同一个输入框，Claude 只有一个 composer）
              h("input", {
                ref: threadInputRef,
                style: {
                  ...styles.input,
                  border: "none",
                  background: "transparent",
                  padding: "2px 0",
                  fontSize: "14px",
                },
                value: composerTarget === "coordinator" ? coordinatorDraft : draft,
                placeholder: text(
                  t,
                  composerTarget === "coordinator"
                    ? "detail.coordinatorPlaceholder"
                    : "detail.threadPlaceholder",
                ),
                "aria-label":
                  composerTarget === "coordinator"
                    ? text(t, "detail.coordinatorInputLabel")
                    : text(t, "detail.threadInputLabel"),
                "data-projects-thread-input": "",
                "data-projects-coordinator-input": "",
                "data-projects-composer-target-value": composerTarget,
                onChange: (/** @type {any} */ event) => {
                  if (composerTarget === "coordinator") setCoordinatorDraft(event.target.value);
                  else setDraft(event.target.value);
                },
                // AUD-projects-ui-01：中文/日文 IME 用 Enter 上词时不能发送。
                // React 合成事件的 isComposing 在部分浏览器上缺失，所以三条判据
                // （isComposing / keyCode 229 / composition 期间的 ref）都走 isImeConfirmKey。
                onCompositionStart: () => {
                  imeStateRef.current = { active: true };
                },
                onCompositionEnd: () => {
                  imeStateRef.current = { active: false };
                },
                onKeyDown: (/** @type {any} */ event) => {
                  const intent = composerKeyIntent(event.key, {
                    composing: isImeConfirmKey(event, imeStateRef.current),
                    slashOpen: slashOpen,
                    slashCount: slashMatches.length,
                  });
                  if (intent === "noop") return;
                  if (intent === "slashClose") {
                    setDraft("");
                    return;
                  }
                  if (intent === "slashPrev" || intent === "slashNext") {
                    event.preventDefault();
                    const total = slashMatches.length;
                    if (total > 0) {
                      const delta = intent === "slashNext" ? 1 : -1;
                      setSlashIndex((/** @type {number} */ prev) => (prev + delta + total) % total);
                    }
                    return;
                  }
                  if (intent === "slashRun") {
                    runSlashCommand(slashMatches[slashIndex] ?? slashMatches[0]);
                    return;
                  }
                  if (composerTarget === "coordinator") sendCoordinator();
                  else createThread();
                },
                disabled: busy,
              }),
              h(
                "div",
                { style: { display: "flex", alignItems: "center", gap: "8px" } },
                h("span", { style: { flex: "1 1 auto" } }),
                h(
                  "button",
                  {
                    type: "button",
                    style: { ...styles.secondaryButton, fontSize: "11.5px", padding: "1px 8px" },
                    "data-projects-route-toggle": showRouteRow ? "open" : "closed",
                    onClick: () => setShowRouteRow(!showRouteRow),
                  },
                  text(t, "detail.routeToggle"),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    style: {
                      width: "30px",
                      height: "30px",
                      borderRadius: "999px",
                      border: "none",
                      background: busy || coordinatorBusy ? T.hover : T.brand,
                      // 品牌紫是常量色（两主题同色）→ 配 onBrand 白字（4.78:1）；
                      // onPrimary 是「反色表面」的前景，深色下会变成深色前景（对比度只有 4.04）
                      color: busy || coordinatorBusy ? T.dim : T.onBrand,
                      fontSize: "13px",
                      lineHeight: 1,
                      cursor: busy || coordinatorBusy ? "default" : "pointer",
                      flex: "none",
                    },
                    title:
                      composerTarget === "coordinator"
                        ? text(t, "detail.coordinatorSend")
                        : text(t, "detail.threadCreate"),
                    "aria-label":
                      composerTarget === "coordinator"
                        ? text(t, "detail.coordinatorSend")
                        : text(t, "detail.threadCreate"),
                    // 双锚点：旧冒烟/桌面回归按这两个名字找入口；行为按当前目标分流
                    "data-projects-thread-create": "",
                    "data-projects-coordinator-send": "",
                    "data-projects-composer-send": composerTarget,
                    onClick: () => {
                      if (composerTarget === "coordinator") sendCoordinator();
                      else createThread();
                    },
                    disabled:
                      busy ||
                      coordinatorBusy ||
                      (composerTarget === "coordinator"
                        ? String(coordinatorDraft).trim() === ""
                        : String(draft).trim() === ""),
                  },
                  busy || coordinatorBusy ? "…" : "↵",
                ),
              ),
            ),
            // composer 控件行（Claude 输入框下方那一行）：+ / 🎤 / 模型 / effort。
            // 现阶段是**读回显 + 占位**：模型与 effort 真源在「项目设置」，这里只显示继承值。
            h(
              "div",
              {
                style: {
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  paddingTop: "2px",
                  color: T.faint,
                  fontSize: "12px",
                },
                "data-composer-controls": "",
              },
              // 目标切换（Claude 只有一个 composer）：新线程 / 协调者
              ...[
                { id: "thread", label: text(t, "detail.composer.targetThread") },
                { id: "coordinator", label: text(t, "detail.composer.targetCoordinator") },
              ].map((item) =>
                h(
                  "button",
                  {
                    key: item.id,
                    type: "button",
                    "data-projects-composer-target": item.id,
                    "aria-selected": composerTarget === item.id ? "true" : "false",
                    style: {
                      border: "none",
                      background: composerTarget === item.id ? T.hover : "transparent",
                      color: composerTarget === item.id ? T.text : T.dim,
                      fontSize: "11.5px",
                      padding: "1px 7px",
                      borderRadius: "999px",
                      cursor: "pointer",
                    },
                    onClick: () => setComposerTarget(item.id),
                  },
                  item.label,
                ),
              ),
              h(
                "span",
                {
                  style: { ...styles.meta, paddingLeft: "2px" },
                  "data-projects-composer-hint": "",
                },
                text(
                  t,
                  composerTarget === "coordinator"
                    ? "detail.composerHintCoordinator"
                    : "detail.composerHint",
                ),
              ),
              h("span", { style: { flex: "1 1 auto" } }),
              h(
                "button",
                {
                  type: "button",
                  style: {
                    width: "26px",
                    height: "26px",
                    borderRadius: "999px",
                    border: `1px solid ${T.borderSoft}`,
                    background: "transparent",
                    color: T.dim,
                    cursor: "default",
                    lineHeight: 1,
                  },
                  "data-composer-attach": "",
                  title: text(t, "detail.composerAttach"),
                  disabled: true,
                },
                "+",
              ),
              h(
                "span",
                {
                  "data-composer-mic": "",
                  title: text(t, "detail.composerMic"),
                  style: {
                    display: "inline-flex",
                    color: T.faint,
                    width: "24px",
                    height: "24px",
                    alignItems: "center",
                    justifyContent: "center",
                  },
                },
                glyph("mic", 14),
              ),
              h("span", { style: { flex: "1 1 auto" } }),
              h(
                "div",
                { style: { position: "relative" } },
                h(
                  "button",
                  {
                    type: "button",
                    style: {
                      ...chipButton,
                      minHeight: "24px",
                      ...inlineRowGap4,
                    },
                    "data-composer-model": "",
                    "data-composer-model-label": composerModelLabel,
                    "data-composer-model-open": composerModelOpen ? "true" : "false",
                    title: text(t, "detail.composerModelHint"),
                    onClick: () => setComposerModelOpen(!composerModelOpen),
                  },
                  composerModelLabel,
                  h("span", { style: { color: T.dim } }, "▾"),
                ),
                composerModelOpen
                  ? h(
                      "div",
                      {
                        style: {
                          position: "absolute",
                          right: 0,
                          bottom: "calc(100% + 8px)",
                          zIndex: 14,
                          minWidth: "240px",
                          background: T.card,
                          border: `1px solid ${T.border}`,
                          borderRadius: "8px",
                          boxShadow: "0 8px 24px rgba(0,0,0,0.3)",
                          padding: "8px",
                          ...stackColumn6,
                          color: T.text,
                        },
                        "data-composer-model-menu": "",
                      },
                      h(
                        "span",
                        { style: { ...styles.meta, fontSize: "11px" } },
                        text(t, "detail.composerModelMenuTitle"),
                      ),
                      h(
                        "select",
                        {
                          style: styles.input,
                          value: composerPicked.model,
                          "data-composer-model-select": "",
                          onChange: (/** @type {any} */ event) =>
                            setComposerPick({
                              model: String(event.target.value || ""),
                              effort: "",
                            }),
                        },
                        [""]
                          .concat(modelOptions.map((/** @type {any} */ option) => option.key))
                          .map((/** @type {string} */ value, /** @type {number} */ index) => {
                            const option = modelOptions[index - 1];
                            return h(
                              "option",
                              { key: value || "inherit", value: value },
                              value === ""
                                ? text(t, "detail.composerModelInherit")
                                : String(option?.label ?? value),
                            );
                          }),
                      ),
                      composerEfforts.length > 0
                        ? h(
                            "select",
                            {
                              style: styles.input,
                              value: composerPicked.effort,
                              "data-composer-effort-select": "",
                              onChange: (/** @type {any} */ event) =>
                                setComposerPick((/** @type {any} */ prev) => ({
                                  model: String((prev ?? composerPicked).model ?? ""),
                                  effort: String(event.target.value || ""),
                                })),
                            },
                            [""]
                              .concat(composerEfforts)
                              .map((/** @type {string} */ value) =>
                                h(
                                  "option",
                                  { key: value || "inherit", value: value },
                                  value === "" ? text(t, "detail.composerModelInherit") : value,
                                ),
                              ),
                          )
                        : null,
                      h(
                        "div",
                        { style: { display: "flex", gap: "6px" } },
                        h(
                          "button",
                          {
                            type: "button",
                            style: {
                              ...styles.primaryButton,
                              padding: "2px 10px",
                              fontSize: "12px",
                            },
                            "data-composer-model-save": "",
                            onClick: saveComposerModel,
                          },
                          text(t, "detail.composerModelSave"),
                        ),
                      ),
                    )
                  : null,
              ),
            ),
          ),
          // —— 右列：Threads 面板（页签 + Welcome + 药丸条 + 列表/记忆/Routines）——
          h(
            "div",
            {
              style: {
                ...(narrow
                  ? styles.panelColNarrow
                  : colorScheme === "light"
                    ? styles.panelColLight
                    : styles.panelCol),
                // 宽窗：面板自己滚动，头部（页签+搜索）粘住
                ...(narrow ? {} : styles.panelColScroll),
              },
              "data-panel-column": "",
              "data-panel-scheme": colorScheme,
            },
            h(
              "div",
              {
                style: {
                  display: "flex",
                  gap: "4px",
                  alignItems: "center",
                  flexWrap: "nowrap",
                  overflow: "hidden",
                  flexShrink: 0,
                  marginTop: "12px",
                  borderBottom:
                    colorScheme === "light"
                      ? "1px solid rgba(0,0,0,0.12)"
                      : `1px solid ${T.borderSoft}`,
                  position: "sticky",
                  top: 0,
                  zIndex: Z.panel,
                  // 与面板底色一致：透明时 sticky 滚动内容会从页签后面透出来（叠字）
                  background: colorScheme === "light" ? "#FAFAFB" : T.panel,
                  paddingTop: "2px",
                },
                role: "tablist",
                "aria-label": text(t, "detail.tabsLabel"),
              },
              tabs
                .filter(
                  (/** @type {any} */ item) =>
                    item.id === "threads" || item.id === "views" || visibleTabs[item.id] !== false,
                )
                .map(
                  (
                    /** @type {any} */ item,
                    /** @type {number} */ _itemIndex,
                    /** @type {any[]} */ list,
                  ) =>
                    h(
                      "button",
                      {
                        type: "button",
                        key: item.id,
                        role: "tab",
                        id: `projects-tab-${item.id}`,
                        "aria-selected": tab === item.id ? "true" : "false",
                        "aria-controls": `projects-tabpanel-${item.id}`,
                        // roving tabindex：只有选中页签在 Tab 顺序里，左右键切页签。
                        tabIndex: tab === item.id ? 0 : -1,
                        "data-projects-tab": item.id,
                        onKeyDown: tabListKeyDown(
                          list.map((/** @type {any} */ entry) => String(entry.id)),
                          tab,
                          setTab,
                          "data-projects-tab",
                        ),
                        style: {
                          background: tab === item.id ? T.hover : "transparent",
                          border: "none",
                          borderRadius: "6px",
                          padding: "0 7px",
                          height: "26px",
                          display: "inline-flex",
                          alignItems: "center",
                          fontSize: "12.5px",
                          lineHeight: 1,
                          whiteSpace: "nowrap",
                          flexShrink: 0,
                          color: tab === item.id ? T.text : T.dim,
                          fontWeight: tab === item.id ? 600 : 400,
                          cursor: "pointer",
                        },
                        onClick: () => setTab(item.id),
                      },
                      item.label,
                    ),
                ),
              h("span", { style: { flex: "1 1 auto" } }),
              h(
                "label",
                {
                  style: {
                    ...inlineRowGap4,
                    border:
                      colorScheme === "light"
                        ? "1px solid rgba(0,0,0,0.12)"
                        : `1px solid ${T.borderSoft}`,
                    borderRadius: "999px",
                    padding: "1px 8px",
                    color: T.faint,
                    flex: "1 1 70px",
                    minWidth: 0,
                    maxWidth: "160px",
                  },
                  "data-panel-search-box": "",
                },
                glyph("search", 12),
                h("input", {
                  style: {
                    border: "none",
                    background: "transparent",
                    outline: "none",
                    color: T.text,
                    fontSize: "12px",
                    width: "100%",
                    minWidth: 0,
                    padding: "2px 0",
                  },
                  value: panelQuery,
                  placeholder: text(t, "detail.panelSearch"),
                  "data-panel-search": "",
                  onChange: (/** @type {any} */ event) => setPanelQuery(event.target.value),
                  onKeyDown: (/** @type {any} */ event) => {
                    if (event.key === "Escape") setPanelQuery("");
                  },
                }),
              ),
              h(
                "button",
                {
                  type: "button",
                  style: {
                    background: "transparent",
                    border: "none",
                    color: T.dim,
                    fontSize: "14px",
                    padding: "2px 6px",
                    minWidth: "26px",
                    minHeight: "26px",
                    ...inlineCenter,
                    cursor: "pointer",
                  },
                  "data-panel-settings-open": "",
                  "aria-label": text(t, "detail.settingsOpen"),
                  title: text(t, "detail.settingsOpen"),
                  onClick: () => setPanelSettingsOpen(true),
                },
                glyph("gear", 14),
              ),
              // Claude 的「+ Add view」在本实现里落到「视图」页签（可见性 + 已保存视图）
              h(
                "button",
                {
                  type: "button",
                  style: {
                    ...styles.iconButton,
                    width: "26px",
                    height: "26px",
                    color: T.dim,
                  },
                  "data-panel-add-view": "",
                  "aria-label": text(t, "detail.addViewHint"),
                  title: text(t, "detail.addViewHint"),
                  onClick: () => setTab("views"),
                },
                "+",
              ),
            ),
            // —— F28/U10：Welcome 头（大字 + 状态句 + 7 日 token 迷你图）——
            (() => {
              const waiting = Number(pills["waiting-user"] ?? 0);
              const working = Number(pills.working ?? 0);
              const statusSentence =
                waiting > 0
                  ? text(t, "detail.welcomeWaiting", { count: waiting })
                  : working > 0
                    ? text(t, "detail.welcomeWorking", { count: working })
                    : Number(data.progress?.total ?? 0) === 0
                      ? text(t, "detail.welcomeEmpty")
                      : text(t, "detail.welcomeIdle");
              const usageDays = Array.isArray(data.progress?.usageDays)
                ? data.progress.usageDays
                : [];
              const peak = usageDays.reduce(
                (/** @type {number} */ max, /** @type {any} */ item) =>
                  Math.max(max, Number(item?.tokens) || 0),
                0,
              );
              return h(
                "div",
                {
                  style:
                    tab === "threads" ? styles.welcome : { ...styles.welcome, display: "none" },
                  "data-projects-welcome": "",
                },
                h(
                  "div",
                  { style: { minWidth: 0, flex: "1 1 auto" } },
                  h(
                    "div",
                    { style: styles.welcomeTitle, "data-projects-welcome-title": "" },
                    userName !== ""
                      ? text(t, "detail.welcome", { name: userName })
                      : text(t, "detail.welcomeAnon"),
                  ),
                  h(
                    "div",
                    { style: styles.welcomeSub, "data-projects-welcome-status": "" },
                    statusSentence,
                  ),
                ),
                usageDays.length > 0
                  ? h(
                      "div",
                      {
                        style: { display: "flex", flexDirection: "column", gap: "2px" },
                        "data-projects-spark": "",
                        title: text(t, "detail.sparkHint"),
                        ...(peak > 0
                          ? {
                              role: "img",
                              "aria-label": text(t, "detail.sparkLabel", {
                                tokens: usageDays.reduce(
                                  (/** @type {number} */ sum, /** @type {any} */ item) =>
                                    sum + (Number(item.tokens) || 0),
                                  0,
                                ),
                                peak,
                              }),
                            }
                          : {}),
                      },
                      // 有数据才显示 caption：空态已经有「近 7 天无活动」，两行并排会重复
                      peak > 0
                        ? h(
                            "span",
                            {
                              style: { ...styles.meta, fontSize: "10.5px" },
                              "data-projects-spark-caption": "",
                            },
                            text(t, "detail.sparkCaption"),
                          )
                        : null,
                      peak > 0
                        ? h(
                            "div",
                            { style: styles.spark },
                            usageDays.map((/** @type {any} */ item) =>
                              h("span", {
                                key: String(item.date),
                                "data-projects-spark-bar": String(item.date),
                                style: {
                                  ...styles.sparkBar,
                                  height:
                                    peak > 0
                                      ? `${Math.max(3, Math.round(((Number(item.tokens) || 0) / peak) * 22))}px`
                                      : "3px",
                                  // 零值柱用 accentText + 低透明度：T.border 在深色下只有 ~1.5:1，基本看不见
                                  background: T.accentText,
                                  opacity: Number(item.tokens) > 0 ? 1 : 0.35,
                                },
                              }),
                            ),
                          )
                        : h(
                            "span",
                            {
                              style: { ...styles.meta, fontSize: "10.5px" },
                              "data-projects-spark-empty": "",
                            },
                            text(t, "detail.sparkEmpty"),
                          ),
                    )
                  : null,
              );
            })(),
            // —— F26/U13 药丸条：5 类计数 + 在跑的时间估计；点击 = 过滤该状态 ——
            h(
              "div",
              {
                style:
                  tab !== "threads" || Number(data.progress?.total ?? 0) === 0
                    ? { ...styles.pillBar, display: "none" }
                    : styles.pillBar,
                "data-projects-pills": "",
                "data-projects-counts": "",
              },
              h(
                "button",
                {
                  type: "button",
                  style: {
                    ...styles.filterPill,
                    ...(filter === ""
                      ? styles.pillActive
                      : colorScheme === "light"
                        ? { background: "rgba(0,0,0,0.045)" }
                        : {}),
                  },
                  "data-projects-pill": "all",
                  "data-projects-pill-active": filter === "" ? "true" : "false",
                  "aria-pressed": filter === "" ? "true" : "false",
                  onClick: () => {
                    setFilter("");
                    setCarousel({});
                  },
                },
                text(t, "detail.pillAll"),
              ),
              (() => {
                const estimates = (Array.isArray(data.threads) ? data.threads : [])
                  .filter(
                    (/** @type {any} */ row) =>
                      row.view?.state === "working" && Number(row.estimateMs) > 0,
                  )
                  .map((/** @type {any} */ row) => Number(row.estimateMs));
                const eta = estimates.length > 0 ? Math.min(...estimates) : 0;
                return ["waiting-user", "failed", "working", "resolved", "idle"].map((state) => {
                  const count = Number(pills[state] ?? 0);
                  const active = filter === state;
                  return h(
                    "button",
                    {
                      type: "button",
                      key: state,
                      style: {
                        ...styles.filterPill,
                        ...(active
                          ? styles.pillActive
                          : colorScheme === "light"
                            ? { background: "rgba(0,0,0,0.045)" }
                            : {}),
                      },
                      "data-projects-pill": state,
                      "data-projects-pill-count": String(count),
                      "data-projects-pill-active": active ? "true" : "false",
                      "aria-pressed": active ? "true" : "false",
                      onClick: () => toggleFilter(state),
                    },
                    text(t, `detail.pill.${state}`),
                    h("span", { style: styles.pillCount }, String(count)),
                    state === "working" && eta > 0
                      ? h(
                          "span",
                          { style: { color: T.dim }, "data-projects-pill-eta": "" },
                          text(t, "detail.pillWorkingEta", {
                            minutes: Math.max(1, Math.round(eta / 60_000)),
                          }),
                        )
                      : null,
                  );
                });
              })(),
            ),
            // AUD-projects-ui-10：页签对应的面板要有 role=tabpanel + aria-labelledby。
            h(
              "div",
              {
                role: "tabpanel",
                id: `projects-tabpanel-${tab}`,
                "aria-labelledby": `projects-tab-${tab}`,
                "data-projects-tabpanel": tab,
              },
              body,
            ),
          ),
          // —— 右栏：指令 / 记忆 / 上下文 ——
          // 一律「值行 + 右侧小动作」：右栏不常驻 input，点动作才开编辑（Batch C）；
          // 窄窗（单列）时每段默认折叠成「标题 + 一行摘要 + ▸」，点开才展开。
          rail,
          // ↑ 右栏三段（ADR 0030 Stage 4e）：指令 / 记忆 / 上下文，已搬进 client.project-rail.js
        );
      }

      return projectMain;
    };
  },
});
