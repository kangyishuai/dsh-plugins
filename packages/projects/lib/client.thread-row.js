// @ts-check
// client 半的**线程行渲染**（chunk）：一条线程的整行（状态点 / 标题 / 副标题 / 动作条 / PR 卡 / 补丁面板…）。
//
// 为什么独立成文件（ADR 0030 Stage 4a）：它是 `ProjectDetail`（约 6,000 行单函数）里最大的一块
// （1,599 行），也是整条拆分路线上最后一块硬骨头。它不调用 hooks（纯渲染函数），但闭包引用极多，
// 所以按「**每次渲染传 ctx**」的方式搬：
//
//   deps（稳定，chunk 创建时注入）：h / styles / T / text / call
//   ctx （每次渲染新建，client.js 侧组装）：本组件这一帧用到的一切局部量与回调
//
// 这样函数体可以**逐字不动**，只在顶部把 ctx 里的名字解出来。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.thread-row.js",
  factory() {
    /**
     * @param {{ h: Function, styles: Record<string, any>, T: Record<string, any>,
     *   text: (t: any, key: string, params?: Record<string, unknown>) => string,
     *   call: Function }} deps
     * @returns {(row: any, focused: boolean, ctx: Record<string, any>) => any}
     */
    return function createThreadRowView(deps) {
      var h = deps.h;
      var styles = deps.styles;
      var T = deps.T;
      var text = deps.text;
      var call = deps.call;

      /**
       * @param {any} row
       * @param {boolean} focused
       * @param {Record<string, any>} ctx 本帧的局部量与回调（见 client.js 的组装处）
       * @returns {any}
       */
      function threadRowView(row, focused, ctx) {
        var api = ctx.api;
        var applyModel = ctx.applyModel;
        var artifactCardFor = ctx.artifactCardFor;
        var autofixFor = ctx.autofixFor;
        var busyAction = ctx.busyAction;
        var chipButton = ctx.chipButton;
        var cleanThreadTitle = ctx.cleanThreadTitle;
        var colorScheme = ctx.colorScheme;
        var createPrFor = ctx.createPrFor;
        var data = ctx.data;
        var durationLabel = ctx.durationLabel;
        var EmptyComponent = ctx.EmptyComponent;
        var ensureMisc = ctx.ensureMisc;
        var expandedThread = ctx.expandedThread;
        var glyph = ctx.glyph;
        var inlineCenter = ctx.inlineCenter;
        var inlineRowGap4 = ctx.inlineRowGap4;
        var isImeConfirmKey = ctx.isImeConfirmKey;
        var load = ctx.load;
        var markUnread = ctx.markUnread;
        var menuItemProps = ctx.menuItemProps;
        var menuItemStyle = ctx.menuItemStyle;
        var mergeArm = ctx.mergeArm;
        var minWidthStack = ctx.minWidthStack;
        var modelEffortPick = ctx.modelEffortPick;
        var modelOptions = ctx.modelOptions;
        var modelPick = ctx.modelPick;
        var modelSelection = ctx.modelSelection;
        var Popover = ctx.Popover;
        var prBarClosed = ctx.prBarClosed;
        var prInfo = ctx.prInfo;
        var project = ctx.project;
        var props = ctx.props;
        var reclaimDir = ctx.reclaimDir;
        var removeThread = ctx.removeThread;
        var resolveRow = ctx.resolveRow;
        var rowGap6 = ctx.rowGap6;
        var rowGap8 = ctx.rowGap8;
        var setArtifactViewer = ctx.setArtifactViewer;
        var setExpandedThread = ctx.setExpandedThread;
        var setMergeArm = ctx.setMergeArm;
        var setModelEffortPick = ctx.setModelEffortPick;
        var setModelPick = ctx.setModelPick;
        var setPrBarClosed = ctx.setPrBarClosed;
        var setSteerDraft = ctx.setSteerDraft;
        var setStepsHoverId = ctx.setStepsHoverId;
        var setThreadAction = ctx.setThreadAction;
        var setThreadHover = ctx.setThreadHover;
        var setThreadMenu = ctx.setThreadMenu;
        var setThreadOk = ctx.setThreadOk;
        var steerDraft = ctx.steerDraft;
        var steerThreadNow = ctx.steerThreadNow;
        var stepRing = ctx.stepRing;
        var stepsHoverId = ctx.stepsHoverId;
        var t = ctx.t;
        var threadAction = ctx.threadAction;
        var threadHover = ctx.threadHover;
        var threadMenu = ctx.threadMenu;
        var uiIcon = ctx.uiIcon;
        const state = String(row.view?.state ?? "idle");
        const stateColor =
          state === "failed"
            ? T.danger
            : state === "working"
              ? T.dim
              : state === "waiting-user"
                ? // 深色下 accentText 近白，和 working 抢色；改用品牌紫
                  colorScheme === "light"
                  ? T.accentText
                  : T.brand
                : state === "resolved"
                  ? T.success
                  : T.faint;
        // 行标题用人话（Claude 是"任务/主题"当标题）：title → 副标题/任务 → 线程短 id；
        // 不再暴露 turn 号与 session id（真机走查里最"脏"的一处）。
        const rawTitle = cleanThreadTitle(row.title);
        const taskHint = cleanThreadTitle(row.subtitle);
        const title =
          rawTitle !== ""
            ? rawTitle
            : taskHint !== ""
              ? taskHint
              : text(t, "detail.threadId", {
                  id: String(row.sessionId)
                    .replace(/^session-/u, "")
                    .slice(0, 6),
                });
        // 副标题统一逻辑：kind 语义 → 旧宿主 fallback → working 的「动词 + 秒数」
        const pickVerb = () => {
          const verbs = text(t, "detail.working.verbs").split("|");
          const began =
            Number(row.view?.firstActivityAt ?? 0) || Number(row.view?.lastActivityAt ?? 0);
          const secs = began > 0 ? Math.max(0, Math.round((Date.now() - began) / 1000)) : null;
          const seed =
            String(row.sessionId ?? "")
              .split("")
              .reduce(
                (/** @type {number} */ sum, /** @type {string} */ ch) => sum + ch.charCodeAt(0),
                0,
              ) % verbs.length;
          const verb = verbs[seed] || verbs[0] || "";
          return secs === null ? verb : `${verb} ${secs}s`;
        };
        const subtitleText = () => {
          const kind = String(row.subtitleKind || "");
          const detail = cleanThreadTitle(row.subtitleDetail || row.subtitle);
          if (kind === "question") {
            return text(t, "detail.rowSub.question", { text: detail.slice(0, 48) });
          }
          if (kind === "action" || state === "working") {
            // M3：工具态优先（Claude 的 `✓✓✓ Using X`）；没有工具名再退回动词+秒数
            const tool = String(row.currentTool || "").trim();
            if (tool !== "") return text(t, "detail.rowSub.using", { tool });
            return detail !== ""
              ? text(t, "detail.rowSub.action", { text: detail.slice(0, 48) })
              : pickVerb();
          }
          if (kind === "failed") return text(t, "detail.rowSub.failed");
          if (kind === "review") return detail !== "" ? detail : text(t, "detail.rowSub.review");
          if (kind === "archived") return text(t, "detail.rowSub.archived");
          if (kind === "result") {
            const summary = String(row.summary || "").trim();
            // 摘要只含真实观测到的量；一条都没有时回退到"已完成"，不写 0 步 / n/a 这种调试串
            return summary !== "" ? summary : text(t, "detail.rowSub.result");
          }
          if (rawTitle === "" && taskHint !== "" && taskHint !== title) return taskHint;
          if (state === "working") return pickVerb();
          return text(t, `detail.state.${state}`);
        };
        const rowSubtitle = subtitleText();
        const steps = row.steps && Number(row.steps.total) > 0 ? row.steps : null;
        // M2.2：行尾 `n/m` 悬停弹层（状态在 ProjectDetail 顶层，threadRowView 只是普通函数）
        const stepHoverOpen = stepsHoverId === String(row.sessionId);
        const tickNow = () => Date.now();
        const duration = durationLabel(row.durationMs);
        const notifications = Array.isArray(row.view?.pendingInput)
          ? row.view.pendingInput.length
          : 0;
        // U18：宿主右键菜单（注册在 `projects.thread` target 族）。服务缺失时返回 false，
        // 右键不拦截，自绘「⋯」菜单仍在。
        /** @param {any} event */
        const openHostThreadMenu = (event) => {
          const menus = api.contextMenus;
          if (!menus || typeof menus.open !== "function") return false;
          try {
            const rect = event?.currentTarget?.getBoundingClientRect?.();
            const point =
              rect && Number(event?.clientX) === 0 && Number(event?.clientY) === 0
                ? { x: rect.left, y: rect.bottom }
                : { x: Number(event?.clientX) || 0, y: Number(event?.clientY) || 0 };
            menus.open(
              {
                kind: "projects.thread",
                value: {
                  sessionId: String(row.sessionId),
                  title: title,
                  resolved: state === "resolved",
                },
              },
              point,
            );
            return true;
          } catch (_error) {
            return false;
          }
        };
        return h(
          "div",
          {
            key: row.sessionId,
            style: {
              ...styles.row,
              position: "relative",
              padding: "8px 6px",
              cursor: "pointer",
              alignItems: "flex-start",
              flexWrap: "wrap",
              background: threadHover === row.sessionId ? T.hover : "transparent",
              borderRadius: "8px",
              boxShadow: focused ? `inset 2px 0 0 ${T.accentText}` : "none",
            },
            "data-projects-thread-row": row.sessionId,
            "data-projects-thread-state": state,
            "data-projects-row-artifact-count": String(
              Array.isArray(row.artifacts) ? row.artifacts.length : "none",
            ),
            // F29 回读锚点：resolve 写进去的 resolvedAt 必须能在 UI 上读回来（冒烟比同一份值）
            "data-projects-thread-resolved-at": String(row.resolvedAt ?? ""),
            "data-projects-thread-unread": row.unread === true ? "true" : "false",
            "data-projects-thread-focused": focused ? "true" : "false",
            "data-projects-thread-host-menu": api.contextMenuReady === true ? "yes" : "no",
            // 可访问性：行可聚焦，Enter/Space 展开（行内按钮各自处理，不受影响）
            tabIndex: 0,
            role: "button",
            "aria-expanded": expandedThread === String(row.sessionId) ? "true" : "false",
            "aria-label": `${title} · ${rowSubtitle}`,
            onKeyDown: (/** @type {any} */ event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              if (event.target !== event.currentTarget) return;
              event.preventDefault();
              setExpandedThread(
                expandedThread === String(row.sessionId) ? "" : String(row.sessionId),
              );
            },
            onMouseEnter: () => setThreadHover(String(row.sessionId)),
            onMouseLeave: () => setThreadHover(""),
            onClick: (/** @type {any} */ event) => {
              // 行内按钮/菜单自己处理点击：只把"空白处点击"当作展开/收起
              if (event.target.closest("button, input, textarea, a, select, label")) return;
              setExpandedThread(
                expandedThread === String(row.sessionId) ? "" : String(row.sessionId),
              );
            },
            onContextMenu: (/** @type {any} */ event) => {
              if (openHostThreadMenu(event)) event.preventDefault();
            },
          },
          // 状态点：颜色只表达状态；未读时加一圈光晕（F31）
          h(
            "span",
            {
              style: {
                ...styles.dot,
                marginTop: "5px",
                ...inlineCenter,
                background:
                  state === "working" || state === "resolved" ? "transparent" : stateColor,
                boxShadow: row.unread === true ? `0 0 0 3px ${T.accent}` : "none",
                color: state === "resolved" ? T.success : stateColor,
              },
              "data-projects-thread-dot": state,
              "aria-hidden": "true",
            },
            state === "working"
              ? glyph("arc", 12)
              : state === "resolved"
                ? glyph("check", 12)
                : null,
          ),
          h(
            "div",
            {
              style: {
                ...styles.rowMain,
                ...(expandedThread === row.sessionId ? { flex: "1 1 100%" } : {}),
              },
            },
            h(
              "span",
              { style: { display: "flex", alignItems: "center", gap: "8px", minWidth: 0 } },
              h(
                "span",
                {
                  style: styles.rowTitle,
                  title: String(row.sessionId),
                  "data-projects-thread-title": row.sessionId,
                },
                title,
              ),
              h(
                "span",
                { style: { display: "none" }, "data-projects-thread-pill": state },
                text(t, `detail.state.${state}`),
              ),
              row.manualUnread === true
                ? h(
                    "span",
                    {
                      style: { ...styles.badge, minWidth: "14px", height: "14px" },
                      title: text(t, "panel.rowUnread"),
                      "data-projects-thread-unread-badge": row.sessionId,
                    },
                    "•",
                  )
                : null,
            ),
            // 副标题 = 最近一条 tool/call 的可读摘要；没有就留空（不编）
            rowSubtitle !== ""
              ? h(
                  "span",
                  { style: styles.rowSub, "data-projects-thread-subtitle": row.sessionId },
                  rowSubtitle,
                )
              : null,
            // Claude 的嵌套 PR 行：标题下方 `└ #409`（绿色 PR 图标 + 白字，无底无边）
            row.prNumber
              ? h(
                  "span",
                  {
                    style: {
                      ...inlineRowGap4,
                      color: T.text,
                      fontSize: "12px",
                      paddingLeft: "10px",
                    },
                    "data-panel-thread-pr-line": row.sessionId,
                  },
                  h("span", { style: { color: T.dim } }, "└"),
                  h(
                    "span",
                    { style: { color: T.success, display: "inline-flex" } },
                    glyph("pr", 13),
                  ),
                  h("span", {}, text(t, "detail.prBadge", { number: row.prNumber })),
                  h("span", { style: { color: T.faint } }, text(t, "detail.prOpen")),
                )
              : null,
            // 可观测摘要（规格 §7.7.3）：步骤/工具/diff/tokens，缺失显式 n/a
            row.summary
              ? h(
                  "span",
                  {
                    // 视觉隐藏：Claude 行内不铺 "diff n/a · tokens n/a" 这类实现层信息，
                    // 但冒烟/排障仍要能读文本，所以保留 DOM 只做 sr-only。
                    style: {
                      position: "absolute",
                      width: "1px",
                      height: "1px",
                      overflow: "hidden",
                      clip: "rect(0 0 0 0)",
                      whiteSpace: "nowrap",
                    },
                    "data-projects-thread-stats": "",
                    // P0-3：真实 diff 单独给一个锚点，冒烟不用解析自然语言文案
                    "data-projects-thread-diff": row.diff
                      ? `${row.diff.files}:${row.diff.added}:${row.diff.removed}`
                      : "",
                  },
                  String(row.summary),
                )
              : null,
            row.worktree
              ? h(
                  "span",
                  {
                    style: {
                      ...styles.meta,
                      minWidth: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    },
                    "data-projects-thread-worktree": row.sessionId,
                    title: String(row.worktree),
                  },
                  text(t, "detail.threadWorktree", { path: String(row.worktree) }),
                )
              : null,
            // M2.3：折叠行露产物（Claude 的行会把线程产物以小缩略卡露出来）
            Array.isArray(row.artifacts) && row.artifacts.length > 0
              ? h(
                  "div",
                  {
                    style: {
                      display: "flex",
                      flexWrap: "wrap",
                      gap: "6px",
                      marginTop: "2px",
                    },
                    "data-projects-row-artifacts": row.sessionId,
                  },
                  row.artifacts.slice(0, 3).map((/** @type {any} */ item) =>
                    h(
                      "span",
                      {
                        key: String(item?.id ?? ""),
                        style: {
                          ...styles.inlineChip,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "5px",
                          maxWidth: "180px",
                          cursor: "pointer",
                        },
                        "data-projects-row-artifact-chip": String(item?.id ?? ""),
                        title: String(item?.title ?? ""),
                        onClick: () => setExpandedThread(String(row.sessionId)),
                      },
                      h("img", {
                        src:
                          String(item?.coverUrl ?? "") !== ""
                            ? String(item.coverUrl)
                            : `/artifacts/${encodeURIComponent(String(item?.id ?? ""))}/cover.svg`,
                        alt: "",
                        style: {
                          width: "20px",
                          height: "15px",
                          objectFit: "cover",
                          borderRadius: "3px",
                        },
                      }),
                      h(
                        "span",
                        {
                          style: {
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          },
                        },
                        String(item?.title ?? item?.id ?? ""),
                      ),
                    ),
                  ),
                  row.artifacts.length > 3
                    ? h(
                        "span",
                        { style: { ...styles.meta, fontSize: "11px", alignSelf: "center" } },
                        text(t, "detail.rowArtifactsMore", {
                          count: row.artifacts.length - 3,
                        }),
                      )
                    : null,
                )
              : null,
            // —— U5/U6/U7/F17/F19/F24/F12/F20：展开后的线程面板 ——
            expandedThread === row.sessionId
              ? h(
                  "div",
                  { style: styles.threadDetail, "data-projects-thread-detail": row.sessionId },
                  // U5 thread 起始卡（○ + 标题 + 副标题）
                  h(
                    "div",
                    { style: styles.startCard, "data-projects-thread-start-card": row.sessionId },
                    h(
                      "span",
                      {
                        style: {
                          display: "inline-flex",
                          alignItems: "center",
                          marginTop: "3px",
                          color: stateColor,
                        },
                        "data-projects-thread-start-dot": state,
                      },
                      // Claude 的起始卡左侧是空心圆（进行中/已解决用弧与勾区分）
                      state === "working"
                        ? glyph("arc", 13)
                        : state === "resolved"
                          ? glyph("check", 13)
                          : h("span", {
                              style: {
                                width: "9px",
                                height: "9px",
                                borderRadius: "999px",
                                border: `1.5px solid ${stateColor}`,
                              },
                            }),
                    ),
                    h(
                      "div",
                      {
                        style: {
                          ...minWidthStack,
                          gap: "1px",
                        },
                      },
                      h("span", { style: styles.name }, title),
                      h(
                        "span",
                        { style: styles.meta },
                        (() => {
                          // M2.1：副标题按状态语义渲染（host 未提供 subtitleKind 时退回旧逻辑）
                          const kind = String(row.subtitleKind || "");
                          const detail = cleanThreadTitle(row.subtitleDetail || row.subtitle);
                          if (kind === "question") {
                            return text(t, "detail.rowSub.question", {
                              text: detail.slice(0, 48),
                            });
                          }
                          if (kind === "action") {
                            if (detail !== "") {
                              return text(t, "detail.rowSub.action", { text: detail.slice(0, 48) });
                            }
                            // Claude 的生成态：拟人化动词 + 秒数（Ruminating 4s）
                            const verbs = text(t, "detail.working.verbs").split("|");
                            const last = Number(row.view?.lastActivityAt ?? 0);
                            const began = Number(row.view?.firstActivityAt ?? 0) || last;
                            const elapsedMs = began > 0 ? Math.max(0, tickNow() - began) : NaN;
                            const secs = Number.isFinite(elapsedMs)
                              ? Math.max(0, Math.round(elapsedMs / 1000))
                              : null;
                            const seed =
                              String(row.sessionId ?? "")
                                .split("")
                                .reduce(
                                  (/** @type {number} */ sum, /** @type {string} */ ch) =>
                                    sum + ch.charCodeAt(0),
                                  0,
                                ) % verbs.length;
                            const verb = verbs[seed] || verbs[0] || "";
                            return secs === null ? verb : `${verb} ${secs}s`;
                          }
                          if (kind === "failed") return text(t, "detail.rowSub.failed");
                          if (kind === "review")
                            return detail !== "" ? detail : text(t, "detail.rowSub.review");
                          if (kind === "archived") return text(t, "detail.rowSub.archived");
                          if (kind === "result") {
                            const summary = String(row.summary || "").trim();
                            if (summary !== "") return summary;
                          }
                          const sub = cleanThreadTitle(row.subtitle);
                          if (sub !== "" && sub !== title) return sub;
                          // host 还没给 subtitleKind（旧宿主）时，working 也走「动词 + 秒数」
                          if (state === "working") {
                            const verbs = text(t, "detail.working.verbs").split("|");
                            const began =
                              Number(row.view?.firstActivityAt ?? 0) ||
                              Number(row.view?.lastActivityAt ?? 0);
                            const secs =
                              began > 0
                                ? Math.max(0, Math.round((Date.now() - began) / 1000))
                                : null;
                            const seed =
                              String(row.sessionId ?? "")
                                .split("")
                                .reduce(
                                  (/** @type {number} */ sum, /** @type {string} */ ch) =>
                                    sum + ch.charCodeAt(0),
                                  0,
                                ) % verbs.length;
                            const verb = verbs[seed] || verbs[0] || "";
                            return secs === null ? verb : `${verb} ${secs}s`;
                          }
                          return text(t, `detail.state.${state}`);
                        })(),
                      ),
                    ),
                  ),
                  // 线程的原始任务（行标题/展开面板都要能回看"我当初让它做什么"）
                  row.task
                    ? h(
                        "div",
                        {
                          style: { ...styles.meta, lineHeight: 1.5 },
                          "data-projects-thread-task": row.sessionId,
                        },
                        text(t, "detail.threadTask", { task: String(row.task).slice(0, 160) }),
                      )
                    : null,
                  // U7 行内 chip（分支 / 参数 / 引用）
                  h(
                    "div",
                    {
                      style: { display: "flex", flexWrap: "wrap", gap: "6px" },
                      "data-projects-thread-chips": row.sessionId,
                    },
                    row.branch
                      ? h(
                          "span",
                          {
                            style: styles.inlineChip,
                            "data-projects-thread-branch": row.sessionId,
                          },
                          text(t, "detail.prBranch", { branch: String(row.branch) }),
                        )
                      : null,
                    row.diff && Number(row.diff.files ?? 0) > 0
                      ? h(
                          "span",
                          {
                            style: {
                              ...styles.inlineChip,
                              display: "inline-flex",
                              gap: "4px",
                              fontVariantNumeric: "tabular-nums",
                            },
                            "data-projects-thread-diff-chip": row.sessionId,
                          },
                          h(
                            "span",
                            { style: { color: T.success } },
                            `+${Number(row.diff.added ?? 0)}`,
                          ),
                          h(
                            "span",
                            { style: { color: T.danger } },
                            `−${Number(row.diff.removed ?? 0)}`,
                          ),
                        )
                      : null,
                    h(
                      "span",
                      { style: styles.inlineChip, "data-projects-thread-params": row.sessionId },
                      `${row.isolated === true ? text(t, "detail.paramIsolated") : text(t, "detail.paramShared")} · ${
                        String(row.dir ?? "") !== ""
                          ? String(row.dir).split("/").pop()
                          : text(t, "detail.paramNoDir")
                      }`,
                    ),
                    row.prNumber
                      ? h(
                          "span",
                          {
                            style: styles.inlineChip,
                            "data-projects-thread-pr-chip": row.sessionId,
                          },
                          text(t, "detail.prCi", {
                            state: text(t, `detail.ci.${String(row.ciState ?? "none")}`),
                          }),
                        )
                      : null,
                  ),
                  // M2.3：折叠行里的产物 chips（Claude 的行会把线程产物露出来）
                  Array.isArray(row.artifacts) && row.artifacts.length > 0
                    ? h(
                        "div",
                        {
                          style: { display: "flex", flexWrap: "wrap", gap: "6px" },
                          "data-projects-thread-artifact-chips": row.sessionId,
                        },
                        h(
                          "span",
                          { style: { ...styles.meta, fontSize: "11px", alignSelf: "center" } },
                          text(t, "detail.rowArtifacts"),
                        ),
                        row.artifacts.slice(0, 3).map((/** @type {any} */ item) =>
                          h(
                            "span",
                            {
                              key: String(item?.id ?? ""),
                              style: {
                                ...styles.inlineChip,
                                ...inlineRowGap4,
                                maxWidth: "160px",
                              },
                              "data-projects-thread-artifact-chip": String(item?.id ?? ""),
                              title: String(item?.title ?? ""),
                              onClick: () => {
                                const kind = String(item?.kind ?? "");
                                if (["markdown", "json", "csv"].indexOf(kind) >= 0) {
                                  setArtifactViewer(item);
                                } else {
                                  setExpandedThread(String(row.sessionId));
                                }
                              },
                            },
                            String(item?.id ?? "") !== ""
                              ? h("img", {
                                  // 同 artifactCardFor：宿主没透传 coverUrl 时按路由约定兜底
                                  src:
                                    String(item?.coverUrl ?? "") !== ""
                                      ? String(item.coverUrl)
                                      : `/artifacts/${encodeURIComponent(String(item.id))}/cover.svg`,
                                  alt: "",
                                  style: {
                                    width: "22px",
                                    height: "16px",
                                    objectFit: "cover",
                                    borderRadius: "3px",
                                    display: "block",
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
                              String(item?.title ?? item?.kind ?? ""),
                            ),
                          ),
                        ),
                        row.artifacts.length > 3
                          ? h(
                              "span",
                              { style: { ...styles.meta, fontSize: "11px", alignSelf: "center" } },
                              text(t, "detail.rowArtifactsMore", {
                                count: row.artifacts.length - 3,
                              }),
                            )
                          : null,
                      )
                    : null,
                  // F17 Tasks 清单（✓/◌ + n/m，来自 todo/write）
                  h(
                    "div",
                    {
                      style: { display: "flex", flexDirection: "column", gap: "2px" },
                      "data-projects-thread-tasks": row.sessionId,
                      "data-projects-thread-tasks-source":
                        Array.isArray(row.tasks) && row.tasks.length > 0 ? "todo/write" : "none",
                    },
                    h(
                      "span",
                      { style: styles.meta, "data-projects-thread-tasks-count": row.sessionId },
                      Array.isArray(row.tasks) && row.tasks.length > 0
                        ? `${text(t, "detail.tasks")} · ${text(t, "detail.tasksCount", {
                            done: Number(row.steps?.done ?? 0),
                            total: Number(row.steps?.total ?? 0),
                          })}`
                        : `${text(t, "detail.tasks")} · ${text(t, "detail.stepsNone")}`,
                    ),
                    Array.isArray(row.tasks) && row.tasks.length > 0
                      ? row.tasks.map((/** @type {any} */ task, /** @type {number} */ index) => {
                          const done =
                            task?.done === true || String(task?.status ?? "") === "completed";
                          return h(
                            "span",
                            {
                              key: String(index),
                              style: styles.taskItem,
                              "data-projects-thread-task": row.sessionId,
                              "data-projects-task-status": done ? "done" : "open",
                            },
                            `${done ? "✓" : "◌"} ${String(task?.content ?? "").slice(0, 120)}`,
                          );
                        })
                      : h("span", { style: styles.meta }, text(t, "detail.tasksNone")),
                  ),
                  // F19 steering（`mode:'steer'`）
                  h(
                    "div",
                    { style: { display: "flex", gap: "6px", alignItems: "center" } },
                    h("input", {
                      style: styles.input,
                      value: steerDraft,
                      placeholder: text(t, "detail.steerPlaceholder"),
                      "data-projects-thread-steer-input": row.sessionId,
                      disabled: busyAction !== "",
                      onChange: (/** @type {any} */ event) => setSteerDraft(event.target.value),
                      onKeyDown: (/** @type {any} */ event) => {
                        // 复审 A4：这里发出去的是一条消息（真的跑模型回合），IME 上词绝不能触发。
                        if (isImeConfirmKey(event)) return;
                        if (event.key === "Enter") steerThreadNow(String(row.sessionId));
                      },
                    }),
                    h(
                      "button",
                      {
                        type: "button",
                        style: { ...styles.secondaryButton, padding: "2px 10px", fontSize: "12px" },
                        "data-projects-thread-steer": row.sessionId,
                        disabled: busyAction !== "" || String(steerDraft).trim() === "",
                        onClick: () => steerThreadNow(String(row.sessionId)),
                      },
                      text(t, "detail.steer"),
                    ),
                  ),
                  // F24 每线程模型（下拉来自 modelCatalog）
                  h(
                    "div",
                    {
                      // 右栏只有 400px：模型/档位/应用一行放不下时要能换行，不能把「模型」裁成「模…」
                      style: {
                        ...rowGap6,
                        flexWrap: "wrap",
                      },
                      "data-projects-thread-model-row": row.sessionId,
                      "data-projects-thread-model-available":
                        modelOptions.length > 0 ? "yes" : "no",
                    },
                    h("span", { style: { ...styles.meta, flex: "none" } }, text(t, "detail.model")),
                    modelOptions.length > 0
                      ? h(
                          "select",
                          {
                            style: styles.input,
                            "data-projects-thread-model": row.sessionId,
                            value:
                              modelPick[row.sessionId] ??
                              `${modelOptions[0].provider}:${modelOptions[0].model}`,
                            onChange: (/** @type {any} */ event) =>
                              setModelPick((/** @type {any} */ prev) => ({
                                ...prev,
                                [row.sessionId]: event.target.value,
                              })),
                          },
                          modelOptions.map((/** @type {any} */ option) =>
                            h("option", { key: option.key, value: option.key }, option.label),
                          ),
                        )
                      : h(
                          "span",
                          { style: styles.meta, "data-projects-thread-model-none": "" },
                          text(t, "detail.modelNone"),
                        ),
                    // F24/P1-3：effort 下拉**无条件**渲染——模型目录没暴露时也要有明确的
                    // 「继承默认」降级（否则这条能力在无目录部署里既不可用也不可见）。
                    (() => {
                      const pickedKey =
                        modelOptions.length > 0
                          ? (modelPick[row.sessionId] ??
                            `${modelOptions[0].provider}:${modelOptions[0].model}`)
                          : "";
                      const picked = modelOptions.find(
                        (/** @type {any} */ option) => option.key === pickedKey,
                      );
                      const efforts = Array.isArray(picked?.efforts) ? picked.efforts : [];
                      const effortValue = String(modelEffortPick[row.sessionId] ?? "");
                      return h(
                        "select",
                        {
                          style: styles.input,
                          "data-projects-thread-effort": row.sessionId,
                          "data-projects-thread-effort-available":
                            efforts.length > 0 ? "yes" : "no",
                          "aria-label": text(t, "detail.effort"),
                          value: effortValue,
                          onChange: (/** @type {any} */ event) =>
                            setModelEffortPick((/** @type {any} */ prev) => ({
                              ...prev,
                              [row.sessionId]: event.target.value,
                            })),
                        },
                        [
                          h(
                            "option",
                            { key: "inherit", value: "" },
                            text(t, "detail.effortInherit"),
                          ),
                          ...efforts.map((/** @type {string} */ effort) =>
                            h("option", { key: effort, value: effort }, effort),
                          ),
                        ],
                      );
                    })(),
                    modelOptions.length > 0
                      ? (() => {
                          const pickedKey =
                            modelPick[row.sessionId] ??
                            `${modelOptions[0].provider}:${modelOptions[0].model}`;
                          return [
                            h(
                              "button",
                              {
                                key: `save-${row.sessionId}`,
                                type: "button",
                                style: {
                                  ...styles.secondaryButton,
                                  padding: "2px 10px",
                                  fontSize: "12px",
                                },
                                "data-projects-thread-model-save": row.sessionId,
                                disabled: busyAction !== "",
                                onClick: () =>
                                  applyModel(
                                    String(row.sessionId),
                                    modelOptions.find(
                                      (/** @type {any} */ option) => option.key === pickedKey,
                                    ),
                                    String(modelEffortPick[row.sessionId] ?? ""),
                                  ),
                              },
                              text(t, "detail.modelSave"),
                            ),
                            modelSelection[row.sessionId]
                              ? h(
                                  "span",
                                  {
                                    key: `sel-${row.sessionId}`,
                                    style: styles.meta,
                                    "data-projects-thread-model-selection": row.sessionId,
                                  },
                                  text(t, "detail.modelSelection", {
                                    selection: JSON.stringify(modelSelection[row.sessionId]).slice(
                                      0,
                                      120,
                                    ),
                                  }),
                                )
                              : null,
                          ];
                        })()
                      : null,
                  ),
                  // F12/U16：Create PR 条（对齐参考图 13：分支名输入条 + Create PR + ✕）
                  row.prNumber
                    ? null
                    : prBarClosed === String(row.sessionId)
                      ? h(
                          "div",
                          {
                            style: { display: "flex", gap: "6px", alignItems: "center" },
                            "data-projects-branch-bar": row.sessionId,
                          },
                          h(
                            "button",
                            {
                              type: "button",
                              style: {
                                ...styles.secondaryButton,
                                padding: "2px 10px",
                                fontSize: "12px",
                              },
                              "data-projects-create-pr": row.sessionId,
                              disabled: busyAction !== "" || !row.branch,
                              onClick: () => createPrFor(String(row.sessionId)),
                            },
                            text(t, "detail.prCreate"),
                          ),
                        )
                      : h(
                          "div",
                          {
                            style: {
                              ...rowGap6,
                              border: `1px solid ${T.borderSoft}`,
                              borderRadius: "10px",
                              padding: "3px 6px 3px 10px",
                              background: T.field,
                            },
                            "data-projects-branch-bar": row.sessionId,
                          },
                          h(
                            "span",
                            {
                              style: {
                                ...styles.meta,
                                fontFamily: "ui-monospace, monospace",
                                flex: "1 1 auto",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              },
                              "data-projects-branch-label": row.sessionId,
                            },
                            row.branch ? String(row.branch) : text(t, "detail.noBranch"),
                          ),
                          // F21/P1-2：auto-fix 手动触发入口（只在 CI 失败时可点）
                          h(
                            "button",
                            {
                              type: "button",
                              style: {
                                ...styles.secondaryButton,
                                padding: "2px 8px",
                                fontSize: "11.5px",
                              },
                              "data-projects-thread-autofix": row.sessionId,
                              "data-projects-thread-autofix-state": row.ciState ?? "none",
                              disabled: busyAction !== "" || row.ciState !== "failing",
                              title:
                                row.ciState === "failing"
                                  ? text(t, "detail.autofixHint")
                                  : text(t, "detail.autofixDisabled"),
                              onClick: () => autofixFor(String(row.sessionId)),
                            },
                            busyAction === `fix:${row.sessionId}`
                              ? text(t, "detail.autofixRunning")
                              : text(t, "detail.autofix"),
                          ),
                          h(
                            "button",
                            {
                              type: "button",
                              style: {
                                ...styles.primaryButton,
                                padding: "2px 10px",
                                fontSize: "12px",
                              },
                              "data-projects-create-pr": row.sessionId,
                              disabled: busyAction !== "" || !row.branch,
                              onClick: () => createPrFor(String(row.sessionId)),
                            },
                            busyAction === `pr:${row.sessionId}`
                              ? text(t, "detail.prCreating")
                              : text(t, "detail.prCreate"),
                          ),
                          h(
                            "button",
                            {
                              type: "button",
                              style: styles.iconButton,
                              "data-projects-pr-bar-dismiss": row.sessionId,
                              "aria-label": text(t, "detail.prBarDismiss"),
                              title: text(t, "detail.prBarDismiss"),
                              onClick: () => setPrBarClosed(String(row.sessionId)),
                            },
                            "✕",
                          ),
                        ),
                  // F18：审批在**线程里**产生；这里的按钮只是把"申请"入口暴露给用户
                  h(
                    "div",
                    { style: { display: "flex", gap: "6px", alignItems: "center" } },
                    h(
                      "span",
                      { style: styles.meta, "data-projects-thread-approval-hint": "" },
                      text(t, "detail.approvalHint"),
                    ),
                  ),
                  // M4：PR 三段式卡（状态 / 标题 / 动作）。Review/Merge 需要宿主 seam，
                  // 现在只给「复制链接」这个真动作，其余如实标注未实现。
                  row.prNumber
                    ? (() => {
                        const info = prInfo[String(row.sessionId)];
                        const pr = info?.ok ? info.pr : null;
                        const stateLabel = text(t, `detail.ci.${String(row.ciState ?? "none")}`);
                        return h(
                          "div",
                          {
                            style: {
                              display: "flex",
                              flexDirection: "column",
                              gap: "4px",
                              border: `1px solid ${T.borderSoft}`,
                              borderRadius: "8px",
                              padding: "8px",
                            },
                            "data-projects-thread-pr-card": row.sessionId,
                            "data-projects-thread-pr-card-ok": info?.ok ? "true" : "false",
                          },
                          h(
                            "div",
                            {
                              style: {
                                ...rowGap8,
                                minWidth: 0,
                              },
                            },
                            h("span", { style: { color: T.success } }, glyph("pr", 13)),
                            h(
                              "span",
                              {
                                style: {
                                  ...styles.name,
                                  fontSize: "12.5px",
                                  flex: "1 1 auto",
                                  minWidth: 0,
                                },
                              },
                              `#${row.prNumber}`,
                              pr && pr.title !== "" ? ` · ${pr.title}` : "",
                            ),
                            h("span", { style: styles.meta }, stateLabel),
                          ),
                          h(
                            "div",
                            {
                              style: {
                                ...rowGap6,
                                flexWrap: "wrap",
                              },
                            },
                            pr && pr.url !== ""
                              ? h(
                                  "button",
                                  {
                                    type: "button",
                                    style: {
                                      ...chipButton,
                                    },
                                    "data-projects-thread-pr-copy": row.sessionId,
                                    onClick: () => {
                                      try {
                                        navigator.clipboard?.writeText?.(String(pr.url));
                                        setThreadOk(text(t, "detail.prCard.copied"));
                                      } catch {
                                        /* 剪贴板不可用就什么都不承诺 */
                                      }
                                    },
                                  },
                                  text(t, "detail.prCard.copy"),
                                )
                              : h(
                                  "span",
                                  { style: styles.meta },
                                  info?.ok === false
                                    ? `${text(t, "detail.prCard.unavailable")} · ${String(info?.reason ?? "")}`
                                    : text(t, "detail.prCard.loading"),
                                ),
                            // 复审 F4：`nextPrAction` 的 merge 决策只在 `openPr` 里产生，而 UI
                            // 以前在「已有 PR 号」时把 Create PR 整条隐藏 → auto-merge 档永远
                            // 触发不到审批队列。这里给一个稳定入口：重跑一次 PR 流程
                            // （需要合并时它会生成一张 merge 审批，而不是直接合并）。
                            h(
                              "button",
                              {
                                type: "button",
                                style: {
                                  ...chipButton,
                                },
                                "data-projects-thread-pr-continue": row.sessionId,
                                disabled: busyAction !== "",
                                title: text(t, "detail.prCard.continueHint"),
                                onClick: () => createPrFor(String(row.sessionId)),
                              },
                              text(t, "detail.prCard.continue"),
                            ),
                            (() => {
                              // B-1b：**点击即授权**。按钮不再依赖项目级 `danger.autoMerge`
                              //（那个开关仍然守「模型发起」的合并审批），但保留了「点两次」的
                              // 二段确认；armed 时额外给一个「以后不再询问」的入口。
                              const sid = String(row.sessionId);
                              const armed = mergeArm === sid;
                              const quiet =
                                prInfo?.[sid]?.mergeQuiet === true ||
                                (data.liveProject ?? props.project)?.policy?.merge?.quietFolders?.[
                                  String(prInfo?.[sid]?.repoRoot ?? "")
                                ] !== undefined;
                              const runMerge = (/** @type {boolean} */ quietFolder) =>
                                call(api.ctx, "mergePr", {
                                  projectId: project.id,
                                  sessionId: sid,
                                  confirm: true,
                                  options: quietFolder ? { quietFolder: true } : undefined,
                                }).then(
                                  (/** @type {any} */ result) => {
                                    setThreadAction({
                                      pending: "",
                                      ok: result?.ok === true,
                                      message:
                                        result?.ok === true
                                          ? text(t, "detail.prCard.mergeOk", {
                                              number: Number(row.prNumber),
                                            })
                                          : text(t, "detail.prCard.mergeFail", {
                                              reason: String(result?.reason ?? "unknown"),
                                            }),
                                    });
                                    setMergeArm("");
                                    load();
                                  },
                                  (/** @type {any} */ error) =>
                                    setThreadAction({
                                      pending: "",
                                      ok: false,
                                      message: String(error?.message ?? error).slice(0, 160),
                                    }),
                                );
                              return h(
                                "span",
                                {
                                  style: {
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "4px",
                                  },
                                },
                                h(
                                  "button",
                                  {
                                    type: "button",
                                    style: { ...chipButton },
                                    "data-projects-thread-pr-merge": sid,
                                    "data-projects-thread-pr-merge-state": armed
                                      ? "armed"
                                      : quiet
                                        ? "quiet"
                                        : "ready",
                                    disabled: busyAction !== "",
                                    title: armed
                                      ? text(t, "detail.prCard.mergeArmedHint")
                                      : quiet
                                        ? text(t, "detail.prCard.mergeQuietHint")
                                        : text(t, "detail.prCard.mergeHint"),
                                    onClick: () => {
                                      if (!armed && quiet) {
                                        runMerge(false);
                                        return;
                                      }
                                      if (!armed) {
                                        setMergeArm(sid);
                                        return;
                                      }
                                      runMerge(false);
                                    },
                                  },
                                  armed
                                    ? text(t, "detail.prCard.mergeArmed")
                                    : text(t, "detail.prCard.merge"),
                                ),
                                armed
                                  ? h(
                                      "button",
                                      {
                                        type: "button",
                                        style: { ...chipButton },
                                        "data-projects-thread-pr-merge-quiet": sid,
                                        disabled: busyAction !== "",
                                        title: text(t, "detail.prCard.mergeQuietActionHint"),
                                        onClick: () => runMerge(true),
                                      },
                                      text(t, "detail.prCard.mergeQuietAction"),
                                    )
                                  : null,
                              );
                            })()(),
                            h(
                              "span",
                              { style: { ...styles.meta, color: T.faint } },
                              text(t, "detail.prCard.actionsMissing"),
                            ),
                          ),
                        );
                      })()
                    : null,
                  // B5 · F34：线程内嵌产物缩略卡（标题 + 类型 + 版本 + 时间）
                  // 数据来自 Library 视图：artifacts 行 + 我们自存映射，按 sessionId 命中这条线程。
                  (() => {
                    // 数据优先用 progress 行里带的 `row.artifacts`（服务端按 source.sessionId 归属，
                    // 不需要额外拉 Library 数据）；退化时再看 Library 视图。
                    const rowItems = Array.isArray(row.artifacts) ? row.artifacts : [];
                    const libraryData = data.library;
                    const artifactsData = libraryData ? libraryData.artifacts || {} : {};
                    const available = rowItems.length > 0 || artifactsData.available === true;
                    const rowsList = Array.isArray(artifactsData.rows) ? artifactsData.rows : [];
                    const storedList = Array.isArray(artifactsData.stored)
                      ? artifactsData.stored
                      : [];
                    /** @type {Record<string, boolean>} */
                    const seenIds = {};
                    /** @type {any[]} */
                    const items = [];
                    rowItems.forEach((/** @type {any} */ item) => {
                      const id = String(item?.id ?? "");
                      if (id === "" || seenIds[id]) return;
                      seenIds[id] = true;
                      items.push(item);
                    });
                    rowsList.concat(storedList).forEach((/** @type {any} */ item) => {
                      const id = String(item?.id ?? "");
                      const sid = String(item?.sessionId ?? item?.source?.sessionId ?? "");
                      if (id === "" || seenIds[id] || sid !== String(row.sessionId)) return;
                      seenIds[id] = true;
                      items.push(item);
                    });
                    if (items.length === 0) return null;
                    return h(
                      "div",
                      {
                        style: { display: "flex", flexDirection: "column", gap: "6px" },
                        "data-projects-thread-artifacts": row.sessionId,
                        "data-projects-thread-artifacts-available": available ? "true" : "false",
                        "data-projects-thread-artifacts-count": String(items.length),
                      },
                      h("span", { style: styles.meta }, `${text(t, "library.threadArtifacts")} ⌄`),
                      available
                        ? null
                        : h(
                            "span",
                            { style: { ...styles.meta, color: T.faint } },
                            text(t, "library.threadArtifactsMissing"),
                          ),
                      items
                        .slice(0, 5)
                        .map((item) =>
                          artifactCardFor(
                            t,
                            item,
                            available,
                            `thr:${String(row.sessionId)}:`,
                            (/** @type {any} */ target) => setArtifactViewer(target),
                          ),
                        ),
                    );
                  })(),
                )
              : null,
          ),
          // 右侧元信息（U12）：步进 n/m → PR 徽章 → 通知数 → 时长
          h(
            "div",
            {
              style: {
                ...styles.rowRight,
                alignSelf: "flex-start",
                ...(expandedThread === row.sessionId
                  ? { position: "absolute", top: "6px", right: "4px", maxWidth: "45%" }
                  : {}),
                justifyContent: "flex-end",
                flexWrap: "wrap",
                gap: "8px",
                paddingTop: "2px",
                // 给行尾 ⋯ 留位：右侧元信息不能压在菜单按钮下面
                paddingRight: "26px",
                flex: "0 0 auto",
              },
              "data-projects-thread-meta": row.sessionId,
            },
            // U5/U6/U7 展开：起始卡 / 内联 chip / Tasks 清单 / steer / 模型 / Create PR
            h(
              "button",
              {
                type: "button",
                style: {
                  ...styles.secondaryButton,
                  padding: "1px 8px",
                  fontSize: "11px",
                  opacity: threadHover === row.sessionId ? 1 : 0.6,
                  transition: "opacity 120ms ease",
                },
                "data-projects-thread-expand": row.sessionId,
                "aria-label":
                  expandedThread === row.sessionId
                    ? text(t, "detail.threadCollapse")
                    : text(t, "detail.threadExpand"),
                "data-projects-thread-expanded":
                  expandedThread === row.sessionId ? "true" : "false",
                "aria-expanded": expandedThread === row.sessionId ? "true" : "false",
                onClick: () =>
                  setExpandedThread(expandedThread === row.sessionId ? "" : String(row.sessionId)),
              },
              expandedThread === row.sessionId ? "⌃" : "⌄",
            ),
            h(
              "span",
              {
                style: {
                  ...inlineRowGap4,
                  border: `1px solid ${steps === null ? "transparent" : T.borderSoft}`,
                  borderRadius: "999px",
                  padding: steps === null ? "0" : "1px 7px 1px 5px",
                  fontSize: "11.5px",
                  position: "relative",
                },
                "data-projects-thread-steps": row.sessionId,
                "data-projects-thread-steps-state": steps === null ? "none" : "count",
                "data-projects-thread-steps-hover": stepHoverOpen ? "open" : "closed",
                title: steps === null ? text(t, "detail.stepsHint") : undefined,
                onMouseEnter: () => setStepsHoverId(String(row.sessionId)),
                onMouseLeave: () =>
                  setStepsHoverId((/** @type {string} */ prev) =>
                    prev === String(row.sessionId) ? "" : prev,
                  ),
              },
              steps === null ? null : stepRing(steps.done, steps.total),
              h(
                "span",
                {
                  style: {
                    fontVariantNumeric: "tabular-nums",
                    fontSize: "11.5px",
                    color: steps === null ? T.faint : T.dim,
                  },
                },
                // 没有 todo 时 Claude 行尾是空的（不摆 "—" 占位）；锚点仍在，冒烟靠 steps-state 判
                steps === null
                  ? ""
                  : text(t, "detail.steps", { done: steps.done, total: steps.total }),
              ),
              stepHoverOpen && Array.isArray(row.tasks) && row.tasks.length > 0
                ? h(
                    "div",
                    {
                      style: {
                        position: "absolute",
                        right: 0,
                        // 面板是滚动容器：向下弹会被底边裁掉（截图实测只剩一角），改为向上
                        bottom: "calc(100% + 8px)",
                        zIndex: 12,
                        minWidth: "220px",
                        maxWidth: "320px",
                        background: T.card,
                        border: `1px solid ${T.border}`,
                        borderRadius: "8px",
                        boxShadow: "0 8px 24px rgba(0,0,0,0.28)",
                        padding: "8px",
                        display: "flex",
                        flexDirection: "column",
                        gap: "4px",
                      },
                      "data-projects-thread-tasks-popover": row.sessionId,
                    },
                    h(
                      "span",
                      { style: { ...styles.meta, fontSize: "11px" } },
                      text(t, "detail.tasksPopover", {
                        done: Number(row.steps?.done ?? 0),
                        total: Number(row.steps?.total ?? 0),
                      }),
                    ),
                    row.tasks
                      .slice(0, 5)
                      .map((/** @type {any} */ task, /** @type {number} */ index) => {
                        const done =
                          task?.done === true || String(task?.status ?? "") === "completed";
                        return h(
                          "span",
                          {
                            key: String(index),
                            style: { ...styles.taskItem, fontSize: "11.5px" },
                          },
                          `${done ? "✓" : "◌"} ${String(task?.content ?? "").slice(0, 60)}`,
                        );
                      }),
                    row.tasks.length > 5
                      ? h(
                          "span",
                          { style: { ...styles.meta, fontSize: "11px" } },
                          text(t, "detail.tasksPopoverMore", { count: row.tasks.length - 5 }),
                        )
                      : null,
                  )
                : null,
            ),
            row.prNumber
              ? h(
                  "span",
                  {
                    // 参考图 22：行内 PR 徽章是「绿色分支符号 + #编号」（不带状态词，状态看颜色点）
                    style: {
                      ...styles.inlineChip,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "3px",
                      color: T.success,
                      fontVariantNumeric: "tabular-nums",
                    },
                    title: text(t, `detail.ci.${String(row.ciState ?? "none")}`),
                    "data-projects-thread-pr": row.sessionId,
                  },
                  "⎇",
                  text(t, "detail.prBadge", { number: row.prNumber }),
                )
              : null,
            // U16：PR 徽章的 CI 状态点（F21 轮询写回；没有就是 "none"，不编颜色）
            row.prNumber
              ? h("span", {
                  style: {
                    ...styles.chipDot,
                    background:
                      String(row.ciState) === "passing"
                        ? T.success
                        : String(row.ciState) === "failing"
                          ? T.danger
                          : String(row.ciState) === "pending"
                            ? T.accentText
                            : T.faint,
                  },
                  title: text(t, `detail.ci.${String(row.ciState ?? "none")}`),
                  "data-projects-thread-pr-ci": row.sessionId,
                  "data-projects-thread-pr-ci-state": String(row.ciState ?? "none"),
                })
              : null,
            notifications > 0
              ? h(
                  "span",
                  {
                    style: styles.badge,
                    title: text(t, "detail.notificationCount", { count: notifications }),
                    "data-projects-thread-notifications": row.sessionId,
                  },
                  String(notifications),
                )
              : null,
            duration !== ""
              ? h(
                  "span",
                  { style: styles.meta, "data-projects-thread-duration": row.sessionId },
                  duration,
                )
              : null,
          ),
          h(
            "span",
            {
              style: {
                position: "absolute",
                top: "4px",
                right: "4px",
                display: "inline-flex",
              },
            },
            h(Popover, {
              open: threadMenu === row.sessionId,
              onClose: () => setThreadMenu(""),
              anchor: h(
                "button",
                {
                  type: "button",
                  style: {
                    ...styles.iconButton,
                    flex: "none",
                    // Claude 的行内操作是 hover 才出现（常驻会显得脏）
                    opacity:
                      threadHover === row.sessionId || threadMenu === row.sessionId ? 1 : 0.35,
                    transition: "opacity 120ms ease",
                  },
                  "data-projects-thread-menu": row.sessionId,
                  "aria-label": text(t, "detail.moreActions"),
                  "aria-haspopup": "menu",
                  "aria-expanded": threadMenu === row.sessionId ? "true" : "false",
                  onClick: () =>
                    setThreadMenu(threadMenu === row.sessionId ? "" : String(row.sessionId)),
                  onKeyDown: (/** @type {any} */ event) => {
                    // U18：Shift+F10 打开宿主菜单（键盘用户与右键等价；宿主菜单自己管焦点）。
                    if (event.key === "F10" && event.shiftKey && openHostThreadMenu(event)) {
                      event.preventDefault();
                    }
                  },
                },
                uiIcon("more", "⋯", 16),
              ),
              menu: h(
                "div",
                {
                  style: { display: "flex", flexDirection: "column", gap: "2px" },
                  // 菜单键盘导航：↑↓ 在 menuitem 之间移动焦点（Esc 由 Popover 处理）
                  onKeyDown: (/** @type {any} */ event) => {
                    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                    const items = [
                      ...event.currentTarget.querySelectorAll('[role="menuitem"]:not([disabled])'),
                    ];
                    if (items.length === 0) return;
                    event.preventDefault();
                    const index = items.indexOf(document.activeElement);
                    const delta = event.key === "ArrowDown" ? 1 : -1;
                    const next =
                      index < 0
                        ? delta > 0
                          ? 0
                          : items.length - 1
                        : (index + delta + items.length) % items.length;
                    items[next]?.focus();
                  },
                },
                // F29：手动 resolve / 重开（自动 resolve 是 B6）
                h(
                  "button",
                  {
                    ...menuItemProps,
                    "data-projects-thread-resolve": row.sessionId,
                    "data-projects-thread-resolve-target":
                      state === "resolved" ? "reopen" : "resolve",
                    onClick: () => resolveRow(row.sessionId, state !== "resolved"),
                  },
                  state === "resolved" ? text(t, "detail.reopen") : text(t, "detail.resolve"),
                ),
                // Claude ref 31 的「Add a reminder」：给这条线程加一个 30 分钟后的提醒
                h(
                  "button",
                  {
                    ...menuItemProps,
                    "data-projects-thread-remind": row.sessionId,
                    onClick: () => {
                      setThreadMenu("");
                      const at = new Date(Date.now() + 30 * 60 * 1000).toISOString();
                      call(api.ctx, "createReminder", {
                        projectId: project.id,
                        input: {
                          at,
                          text: text(t, "detail.threadReminderText", {
                            title: String(title).slice(0, 40),
                          }),
                        },
                      }).then(
                        (/** @type {any} */ result) => {
                          setThreadAction({
                            pending: "",
                            ok: result?.ok !== false,
                            message:
                              result?.ok === false
                                ? text(t, "detail.threadReminderFailed", {
                                    reason: String(result?.reason ?? ""),
                                  })
                                : text(t, "detail.threadReminderAdded"),
                          });
                          load();
                        },
                        (/** @type {any} */ error) =>
                          setThreadAction({
                            pending: "",
                            ok: false,
                            message: text(t, "detail.threadReminderFailed", {
                              reason: String(error?.message ?? error),
                            }),
                          }),
                      );
                    },
                  },
                  text(t, "detail.threadRemind"),
                ),
                // F31：标记未读 / 已读
                h(
                  "button",
                  {
                    ...menuItemProps,
                    "data-projects-thread-unread-toggle": row.sessionId,
                    onClick: () => markUnread(row.sessionId, row.manualUnread !== true),
                  },
                  row.manualUnread === true
                    ? text(t, "detail.markRead")
                    : text(t, "detail.markUnread"),
                ),
                // 危险组：回收目录 / 移除追踪（与"正常操作"之间加一条分隔线）
                h("div", {
                  key: `menu-divider`,
                  role: "separator",
                  style: {
                    height: "1px",
                    margin: "4px 2px",
                    background: T.borderSoft,
                    flex: "none",
                  },
                  "data-projects-menu-divider": "",
                }),
                row.worktree
                  ? h(
                      "button",
                      {
                        ...menuItemProps,
                        "data-projects-thread-reclaim": row.sessionId,
                        onClick: () => {
                          setThreadMenu("");
                          reclaimDir(row.sessionId);
                        },
                        disabled: threadAction.pending === row.sessionId,
                      },
                      text(t, "detail.threadReclaim"),
                    )
                  : null,
                // F23：重命名（内联输入）+ 复制 ID
                h(ensureMisc()?.ThreadRename ?? EmptyComponent, {
                  api: api,
                  t: t,
                  row: row,
                  onChanged: load,
                  onDone: () => setThreadMenu(""),
                }),
                h(
                  "button",
                  {
                    ...menuItemProps,
                    "data-projects-thread-copy": row.sessionId,
                    onClick: () => {
                      try {
                        if (
                          navigator.clipboard &&
                          typeof navigator.clipboard.writeText === "function"
                        ) {
                          navigator.clipboard.writeText(String(row.sessionId));
                        }
                      } catch {
                        /* 剪贴板不可用不影响其它动作 */
                      }
                      setThreadMenu("");
                    },
                  },
                  text(t, "b3.actionCopy"),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    role: "menuitem",
                    style: { ...menuItemStyle, color: T.danger },
                    "data-projects-thread-remove": row.sessionId,
                    onClick: () => {
                      // 两段确认：第一次点只把标签换成「确认移除？」，菜单不关，
                      // 否则用户看不到自己点的是哪一步（锚点语义与旧 UI 一致）
                      if (threadAction.pending === row.sessionId) setThreadMenu("");
                      removeThread(row.sessionId);
                    },
                  },
                  threadAction.pending === row.sessionId
                    ? text(t, "detail.threadRemoveConfirm")
                    : text(t, "detail.threadRemove"),
                ),
              ),
            }),
          ),
        );
      }

      return threadRowView;
    };
  },
});
