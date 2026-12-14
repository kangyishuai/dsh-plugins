// @ts-check
// client 半的**详情页右栏**（chunk）：指令 / 记忆 / 上下文三段（值行 + 右侧小动作），
// 以及模板 / 预算 / 目录 / 提醒 / 库入口等 RailSection。
//
// 为什么独立成文件（ADR 0030 Stage 4e）：右栏是 `ProjectDetail` 里最大的一块连续 UI（816 行）。
// 切分方法：把这块当**一个表达式**（`const x = <block>`）用 `node --check` 验证能解析，
// 再搬进 chunk —— 之前按括号计数切分被模板字符串打乱过，这条路是可靠的。
//
//   deps（chunk 创建时一次的稳定依赖）：h / styles / T / text
//   ctx （每次渲染新建）：816 行里引用到的局部量与回调，由 client.js 组装
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.project-rail.js",
  factory() {
    /**
     * @param {{ h: Function, styles: Record<string, any>, T: Record<string, any>,
     *   text: (t: any, key: string, params?: Record<string, unknown>) => string }} deps
     * @returns {(ctx: Record<string, any>) => any}
     */
    return function createProjectRail(deps) {
      var h = deps.h;
      var styles = deps.styles;
      var T = deps.T;
      var text = deps.text;
      // 组件类型跟随右栏工厂存活。每帧重新创建会让 React 丢掉刚加载的会话和在编草稿。
      var settingsCardComponent = /** @type {any} */ (null);
      var memoryViews = /** @type {any} */ (null);

      /**
       * @param {Record<string, any>} ctx 本帧的局部量与回调（见 client.js 的组装处）
       * @returns {any}
       */
      function projectRail(ctx) {
        var baseName = ctx.baseName;
        var isImeConfirmKey = ctx.isImeConfirmKey;
        var stackColumn6 = ctx.stackColumn6;
        var useCallback = ctx.useCallback;
        var useEffect = ctx.useEffect;
        var useRef = ctx.useRef;
        var useState = ctx.useState;
        var api = ctx.api;
        var appendMemoryLine = ctx.appendMemoryLine;
        var autoResolveLocal = ctx.autoResolveLocal;
        var budgetText = ctx.budgetText;
        var call = ctx.call;
        var closePanelSettings = ctx.closePanelSettings;
        var content = ctx.content;
        var DangerSwitches = ctx.DangerSwitches;
        var data = ctx.data;
        var deleteEntry = ctx.deleteEntry;
        var dirInfo = ctx.dirInfo;
        var dirList = ctx.dirList;
        var dirSummary = ctx.dirSummary;
        var emptyAll = ctx.emptyAll;
        var formatBytes = ctx.formatBytes;
        var grants = ctx.grants;
        var libraryRailSummary = ctx.libraryRailSummary;
        var load = ctx.load;
        var mem = ctx.mem;
        var memoryEntries = ctx.memoryEntries;
        var memoryModule = ctx.memoryModule;
        var narrow = ctx.narrow;
        var panelPane = ctx.panelPane;
        var panelSettingsOpen = ctx.panelSettingsOpen;
        var pendingDelete = ctx.pendingDelete;
        var previewPurge = ctx.previewPurge;
        var project = ctx.project;
        var projectStateText = ctx.projectStateText;
        var props = ctx.props;
        var purge = ctx.purge;
        var RailRow = ctx.RailRow;
        var RailSection = ctx.RailSection;
        var relativeLabel = ctx.relativeLabel;
        var restoreEntry = ctx.restoreEntry;
        var rowGap6 = ctx.rowGap6;
        var rowGap8 = ctx.rowGap8;
        var runPurge = ctx.runPurge;
        var saveInstructions = ctx.saveInstructions;
        var setAutoResolveLocal = ctx.setAutoResolveLocal;
        var setData = ctx.setData;
        var setDirDraft = ctx.setDirDraft;
        var setDirEditing = ctx.setDirEditing;
        var setDirPending = ctx.setDirPending;
        var setGrantsEditing = ctx.setGrantsEditing;
        var setMem = ctx.setMem;
        var setPanelPane = ctx.setPanelPane;
        var setPanelSettingsOpen = ctx.setPanelSettingsOpen;
        var setTab = ctx.setTab;
        var settingsCardModule = ctx.settingsCardModule;
        var smallButton = ctx.smallButton;
        var t = ctx.t;
        var tab = ctx.tab;
        var tabListKeyDown = ctx.tabListKeyDown;
        var trash = ctx.trash;
        return h(
          "aside",
          {
            // 关着时仍挂载（锚点/冒烟照旧），但不可见；打开时是 fixed 抽屉
            style: panelSettingsOpen ? styles.settingsDrawer : { ...styles.rail, display: "none" },
            "data-panel-settings-drawer": panelSettingsOpen ? "open" : "closed",
            ...(panelSettingsOpen
              ? {
                  role: "dialog",
                  "aria-modal": "true",
                  "aria-label": text(t, "detail.settingsTitle"),
                  tabIndex: -1,
                }
              : {}),
            "data-projects-config": "",
            "data-projects-rail": "",
          },
          h(
            "div",
            {
              style: {
                ...rowGap8,
                paddingBottom: "8px",
              },
            },
            h(
              "span",
              { style: { ...styles.name, fontSize: "14px", fontWeight: 600, flex: "1 1 auto" } },
              text(t, "detail.settingsTitle"),
            ),
            h(
              "button",
              {
                type: "button",
                style: { ...styles.iconButton, flex: "none" },
                "data-panel-settings-close": "",
                "aria-label": text(t, "detail.settingsClose"),
                onClick: closePanelSettings,
              },
              "✕",
            ),
          ),
          // Claude 的 Project settings 有 5 个分区；这里先做骨架导航
          h(
            "div",
            {
              style: {
                display: "flex",
                gap: "4px",
                flexWrap: "wrap",
                paddingBottom: "10px",
                borderBottom: `1px solid ${T.borderSoft}`,
                marginBottom: "4px",
              },
              role: "tablist",
              "aria-label": text(t, "detail.settingsTabsLabel"),
              "data-panel-settings-nav": "",
            },
            ...["general", "memory", "environment"].map((id) =>
              h(
                "button",
                {
                  type: "button",
                  key: id,
                  role: "tab",
                  "aria-selected": panelPane === id ? "true" : "false",
                  tabIndex: panelPane === id ? 0 : -1,
                  onKeyDown: tabListKeyDown(
                    ["general", "memory", "environment"],
                    panelPane,
                    setPanelPane,
                    "data-panel-settings-pane",
                  ),
                  "data-panel-settings-pane": id,
                  style: {
                    background: "transparent",
                    border: "none",
                    borderBottom: `2px solid ${panelPane === id ? T.accentText : "transparent"}`,
                    borderRadius: "6px 6px 0 0",
                    padding: "5px 8px",
                    fontSize: "12px",
                    color: panelPane === id ? T.text : T.dim,
                    fontWeight: panelPane === id ? 600 : 400,
                    cursor: "pointer",
                  },
                  onClick: () => setPanelPane(id),
                },
                text(t, `detail.settingsPane.${id}`),
              ),
            ),
          ),
          // 记忆面板（从页签迁入）：只在「记忆」分区显示
          h(
            "div",
            {
              style: {
                display: panelPane === "memory" ? "block" : "none",
                paddingTop: "6px",
              },
              "data-projects-memory-pane": "",
            },
            (() => {
              // chunk 未就绪时该面板留空（用户切到「记忆」分区再切回即可）；
              // 就绪后惰性创建一次，组件身份保持稳定。
              if (memoryModule === null) return null;
              if (memoryViews === null) {
                memoryViews = memoryModule({
                  h,
                  useState,
                  call,
                  text,
                  styles,
                  T,
                  isImeConfirmKey,
                });
              }
              return h(memoryViews.MemoryPane, {
                key: project.id,
                api: api,
                t: t,
                projectId: project.id,
                content: data.content,
                mem: mem,
                setMem: setMem,
                load: load,
                saveInstructions: saveInstructions,
                appendMemoryLine: appendMemoryLine,
              });
            })(),
          ),
          // 环境/调试的分区内容还在宿主设置里（后续批次搬进来）
          panelPane === "environment"
            ? h(
                "div",
                {
                  style: {
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                    padding: "10px 2px",
                    color: T.dim,
                    fontSize: "12.5px",
                  },
                  "data-panel-settings-host-hint": panelPane,
                },
                text(
                  t,
                  panelPane === "environment"
                    ? "detail.settingsEnvHint"
                    : "detail.settingsDebugHint",
                ),
                h(
                  "span",
                  { style: { color: T.dim, fontSize: "11.5px" } },
                  text(t, "detail.settingsEnvDirect"),
                ),
                h(
                  "div",
                  { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
                  h(
                    "button",
                    {
                      type: "button",
                      style: {
                        ...styles.secondaryButton,
                        fontSize: "11.5px",
                        padding: "2px 8px",
                      },
                      "data-panel-settings-goto": "memory",
                      onClick: () => setPanelPane("memory"),
                    },
                    text(t, "detail.settingsEnvInstructions"),
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      style: {
                        ...styles.secondaryButton,
                        fontSize: "11.5px",
                        padding: "2px 8px",
                      },
                      "data-panel-settings-goto": "library",
                      onClick: () => {
                        setTab("library");
                        setPanelSettingsOpen(false);
                      },
                    },
                    text(t, "detail.settingsEnvLibrary"),
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      style: {
                        ...styles.secondaryButton,
                        fontSize: "11.5px",
                        padding: "2px 8px",
                      },
                      "data-panel-settings-goto": "routines",
                      onClick: () => {
                        setTab("routines");
                        setPanelSettingsOpen(false);
                      },
                    },
                    text(t, "detail.settingsEnvRoutines"),
                  ),
                ),
                h(
                  "span",
                  { style: { color: T.faint, fontSize: "11px" } },
                  text(t, "detail.settingsEnvNote"),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    style: { ...styles.secondaryButton, alignSelf: "flex-start" },
                    "data-panel-settings-host-link": "",
                    onClick: () => {
                      if (typeof api.openSettings === "function") api.openSettings();
                    },
                  },
                  text(t, "detail.settingsOpenFull"),
                ),
              )
            : null,
          h(RailSection, {
            t: t,
            id: "instructions",
            pane: "general",
            activePane: panelPane,
            title: text(t, "detail.section.instructions"),
            collapsible: narrow,
            summary: String(content.instructions ?? "") || text(t, "detail.instructionsEmpty"),
            attrs: { "data-projects-rail-instructions": "" },
            action: h(
              "button",
              {
                type: "button",
                style: styles.iconButton,
                "data-projects-instructions-edit": "",
                "aria-label": text(t, "detail.instructionsEdit"),
                onClick: () => {
                  setPanelPane("memory");
                  setPanelSettingsOpen(true);
                  setMem((/** @type {any} */ prev) => ({
                    ...prev,
                    editing: true,
                    draft: String(data.content?.instructions ?? ""),
                    message: "",
                  }));
                },
              },
              "✎",
            ),
            body: h(
              "div",
              {
                style: styles.railBody,
                "data-projects-instructions": "",
                title: String(content.instructions ?? ""),
              },
              content.instructions || text(t, "detail.instructionsEmpty"),
            ),
          }),
          h(RailSection, {
            t: t,
            id: "memory",
            pane: "memory",
            activePane: panelPane,
            title: text(t, "detail.section.memory"),
            collapsible: narrow,
            summary: text(t, "detail.memoryCount", { count: memoryEntries }),
            attrs: { "data-projects-rail-memory": "" },
            action: h(
              "button",
              {
                type: "button",
                style: { ...styles.secondaryButton, padding: "2px 10px", fontSize: "12px" },
                "data-projects-memory-open": "",
                onClick: () => {
                  setPanelPane("memory");
                  setPanelSettingsOpen(true);
                },
              },
              `${text(t, "detail.section.open")} ›`,
            ),
            body: h(
              "div",
              { style: { display: "flex", flexDirection: "column", gap: "2px" } },
              h(
                "div",
                { style: styles.railBodyFull, "data-projects-memory-count": "" },
                text(t, "detail.memoryCount", { count: memoryEntries }),
              ),
              h(
                "div",
                { style: styles.railBodyFull, "data-projects-memory-status": "" },
                data.content?.memoryIndex
                  ? text(t, "detail.memoryIndexHint")
                  : text(t, "detail.memoryEmptyHint"),
              ),
            ),
          }),
          h(RailSection, {
            t: t,
            id: "library",
            pane: "environment",
            activePane: panelPane,
            title: text(t, "library.title"),
            collapsible: narrow,
            summary: libraryRailSummary,
            attrs: { "data-projects-rail-library": "" },
            // Library 从页签外迁成右栏一行入口（§7.3 页签 ≤3）：点开在主列渲染，
            // 再点一次同一行收起回线程列表。
            action: h(
              "button",
              {
                type: "button",
                style: { ...styles.secondaryButton, padding: "2px 10px", fontSize: "12px" },
                "data-projects-library-open": "",
                "aria-pressed": tab === "library" ? "true" : "false",
                onClick: () => setTab(tab === "library" ? "threads" : "library"),
              },
              tab === "library"
                ? `‹ ${text(t, "library.railBack")}`
                : `${text(t, "library.railOpen")} ›`,
            ),
            body: h(
              "div",
              { style: styles.railBodyFull, "data-projects-library-rail-summary": "" },
              libraryRailSummary,
            ),
          }),
          h(RailSection, {
            t: t,
            id: "routines",
            pane: "environment",
            activePane: panelPane,
            title: text(t, "routines.railTitle"),
            collapsible: narrow,
            summary: data.routines?.summary || text(t, "routines.railOpen"),
            attrs: { "data-projects-rail-routines": "" },
            action: h(
              "button",
              {
                type: "button",
                style: { ...styles.secondaryButton, padding: "2px 10px", fontSize: "12px" },
                "data-projects-rail-routines-open": "",
                onClick: () => setTab("routines"),
              },
              "+",
            ),
            body: h(
              "div",
              { style: { display: "flex", flexDirection: "column", gap: "2px" } },
              h(
                "div",
                { style: styles.railBodyFull, "data-projects-rail-routines-count": "" },
                text(t, "routines.railCounts", {
                  routines: String(data.routines?.count ?? 0),
                  reminders: String(data.reminders?.pendingCount ?? 0),
                }),
              ),
              h("div", { style: styles.railBodyFull }, text(t, "routines.billingHint")),
              h(
                "button",
                {
                  type: "button",
                  style: smallButton,
                  "data-projects-rail-reminder-open": "",
                  onClick: () => setTab("routines"),
                },
                text(t, "routines.openRail"),
              ),
            ),
          }),
          h(RailSection, {
            t: t,
            id: "context",
            // 该段内混装 general/environment/debug 三组行，父段常驻、由内层行按 pane 过滤
            pane: "",
            activePane: panelPane,
            title: text(t, "detail.section.context"),
            collapsible: narrow,
            summary: dirSummary,
            attrs: { "data-projects-rail-context": "" },
            action: h("span", { style: styles.meta, "data-projects-budget": "" }, budgetText),
            body: h(
              "div",
              { style: { display: "flex", flexDirection: "column", gap: "8px" } },
              // B3：授权卡 / 线程默认模型 / 从会话开线程 / @ 源状态（设置页禁用时仍可达）
              (() => {
                // 设置卡住在 chunk 里（ADR 0030 Stage 3c）：未就绪时留空，就绪后惰性创建一次。
                if (settingsCardModule === null) return null;
                if (settingsCardComponent === null) {
                  settingsCardComponent = settingsCardModule({
                    h,
                    useState,
                    useEffect,
                    useCallback,
                    useRef,
                    text,
                    call,
                    styles,
                    T,
                    rowGap6,
                    rowGap8,
                    stackColumn6,
                    baseName,
                  });
                }
                return h(settingsCardComponent, {
                  key: project.id,
                  api: api,
                  t: t,
                  activePane: panelPane,
                  onAddDir: () => setDirEditing(true),
                  project: data.liveProject || project,
                  fragments: data.content?.fragments || [],
                  entries: data.content?.entries || [],
                  onChanged: load,
                });
              })(),
              // 项目状态：值 + 暂停/恢复
              h(RailRow, {
                pane: "general",
                activePane: panelPane,
                label: text(t, "detail.projectState"),
                value: projectStateText,
                attrs: { "data-projects-rail-state": "" },
                action: h(
                  "button",
                  {
                    type: "button",
                    style: smallButton,
                    "data-projects-toggle-pause": "",
                    onClick: () => {
                      const next =
                        data.projectState === "paused" ? "resumeProject" : "pauseProject";
                      call(api.ctx, next, { id: project.id }).then(
                        () => load(),
                        (/** @type {any} */ error) => {
                          setData((/** @type {any} */ prev) => ({
                            ...prev,
                            error: String(error?.message ?? error),
                          }));
                        },
                      );
                    },
                  },
                  data.projectState === "paused"
                    ? text(t, "detail.resume")
                    : text(t, "detail.pause"),
                ),
              }),
              // F29：自动 resolve（N 天无活动）。设置页可能被宿主禁用，
              // 所以同时在这里给一个真能写的入口（同一个 RPC，写审计 + 回读）。
              (() => {
                const days = autoResolveLocal ?? project.autoResolveDays ?? null;
                const options = [
                  ["", text(t, "detail.autoResolveOff")],
                  ["3", text(t, "detail.autoResolveDays", { days: 3 })],
                  ["7", text(t, "detail.autoResolveDays", { days: 7 })],
                  ["14", text(t, "detail.autoResolveDays", { days: 14 })],
                  ["30", text(t, "detail.autoResolveDays", { days: 30 })],
                ];
                return h(RailRow, {
                  pane: "general",
                  activePane: panelPane,
                  label: text(t, "detail.autoResolve"),
                  value:
                    days === null
                      ? text(t, "detail.autoResolveOff")
                      : text(t, "detail.autoResolveDays", { days }),
                  attrs: {
                    "data-projects-auto-resolve": days === null ? "off" : String(days),
                  },
                  action: h(
                    "select",
                    {
                      style: {
                        ...styles.input,
                        flex: "0 0 auto",
                        width: "auto",
                        padding: "2px 6px",
                        fontSize: "12px",
                      },
                      value: days === null ? "" : String(days),
                      "data-projects-auto-resolve-select": "",
                      "aria-label": text(t, "detail.autoResolve"),
                      onChange: (/** @type {any} */ event) => {
                        const next = String(event.target.value);
                        call(api.ctx, "setAutoResolveDays", {
                          projectId: project.id,
                          days: next === "" ? null : Number(next),
                        }).then(
                          (/** @type {any} */ result) => {
                            setAutoResolveLocal(result?.autoResolveDays ?? null);
                            load(true);
                          },
                          (/** @type {any} */ error) => {
                            setData((/** @type {any} */ prev) => ({
                              ...prev,
                              error: String(error?.message ?? error),
                            }));
                          },
                        );
                      },
                    },
                    options.map(([value, label]) => h("option", { key: value, value }, label)),
                  ),
                });
              })(),
              // F1：归档时间只对归档项目显示（不伪造未归档的时间）
              data.projectState === "archived"
                ? h(RailRow, {
                    pane: "general",
                    activePane: panelPane,
                    label: text(t, "detail.archivedLabel"),
                    value: project.archivedAt
                      ? relativeLabel(t, project.archivedAt)
                      : text(t, "detail.none"),
                    attrs: { "data-projects-archived-at": "" },
                  })
                : null,
              // F2：关联仓库（owner/repo）；没有就不显示这一行
              Array.isArray(project.repos) && project.repos.length > 0
                ? h(RailRow, {
                    pane: "environment",
                    activePane: panelPane,
                    label: text(t, "detail.reposLabel"),
                    value: project.repos.join(" · "),
                    title: project.repos.join(" · "),
                    attrs: { "data-projects-repos": "" },
                  })
                : null,
              // 项目目录：值行（单行截断）+ 编辑按钮 → 模态里出输入框
              h(
                "div",
                { style: { display: "flex", flexDirection: "column", gap: "2px" } },
                h(RailRow, {
                  pane: "environment",
                  activePane: panelPane,
                  label: text(t, "detail.dirLabel"),
                  value: dirList.length > 0 ? dirList.join(" · ") : text(t, "detail.none"),
                  title: dirList.join(" · "),
                  attrs: { "data-projects-rail-dir": "" },
                  action: h(
                    "button",
                    {
                      type: "button",
                      style: smallButton,
                      "data-projects-dir-edit": "",
                      onClick: () => {
                        // 打开时把现有目录装进 pending：删除/新增都在这一次保存里生效
                        setDirPending([...dirList]);
                        setDirDraft("");
                        setDirEditing(true);
                      },
                    },
                    text(t, "detail.edit"),
                  ),
                }),
                dirInfo.path !== ""
                  ? h(
                      "div",
                      {
                        style: {
                          ...styles.meta,
                          color: dirInfo.invalid ? T.danger : dirInfo.isGit ? T.text : T.accentText,
                        },
                        "data-projects-dir-info": dirInfo.invalid
                          ? "invalid"
                          : dirInfo.isGit
                            ? "git"
                            : "shared",
                      },
                      dirInfo.invalid
                        ? text(t, "detail.dirInvalidHint")
                        : dirInfo.isGit
                          ? text(t, "detail.dirGitHint")
                          : text(t, "detail.dirSharedHint"),
                    )
                  : null,
              ),
              // 仓库授权：值行 + ＋（点开才出输入与删除）
              h(RailRow, {
                pane: "environment",
                activePane: panelPane,
                label: text(t, "detail.grantsLabel"),
                value: grants.length > 0 ? grants.join(" · ") : text(t, "detail.none"),
                title: grants.join(" · "),
                attrs: { "data-projects-grants": "" },
                action: h(
                  "button",
                  {
                    type: "button",
                    style: smallButton,
                    "data-projects-grant-edit": "",
                    onClick: () => setGrantsEditing(true),
                  },
                  "+",
                ),
              }),
              // 回收站清理：值行 + 预览/确认（两个都是动作，不是输入）
              h(RailRow, {
                pane: "environment",
                activePane: panelPane,
                label: text(t, "detail.purgeLabel"),
                value: purge.message !== "" ? purge.message : text(t, "detail.purgeNothing"),
                attrs: { "data-projects-purge": "" },
                action: h(
                  "span",
                  { style: { display: "inline-flex", gap: "4px", flex: "none" } },
                  h(
                    "button",
                    {
                      type: "button",
                      style: smallButton,
                      disabled: purge.phase === "loading",
                      "data-projects-purge-preview": "",
                      onClick: previewPurge,
                    },
                    text(t, "detail.purgePreview"),
                  ),
                  purge.phase === "confirm"
                    ? h(
                        "button",
                        {
                          type: "button",
                          style: { ...smallButton, color: T.danger, borderColor: T.danger },
                          "data-projects-purge-confirm": "",
                          onClick: runPurge,
                        },
                        text(t, "detail.purgeConfirm", { count: purge.eligible }),
                      )
                    : null,
                ),
              }),
              purge.message !== ""
                ? h("div", { style: styles.meta, "data-projects-purge-result": "" }, purge.message)
                : null,
              // 回收站（可恢复）：值行 + 条目列表（列表本来就是行）
              h(
                "div",
                {
                  style: {
                    display: panelPane === "general" || panelPane === "" ? "flex" : "none",
                    flexDirection: "column",
                    gap: "4px",
                  },
                },
                h(RailRow, {
                  label: text(t, "detail.trashLabel"),
                  value:
                    trash.entries.length > 0
                      ? text(t, "detail.trashCount", { count: trash.entries.length })
                      : text(t, "detail.trashNone"),
                  attrs: { "data-projects-trash-count": "" },
                }),
                h(
                  "div",
                  {
                    "data-projects-trash": "",
                    style: { display: "flex", flexDirection: "column", gap: "4px" },
                  },
                  trash.entries.length === 0
                    ? h(
                        "div",
                        { style: styles.meta, "data-projects-trash-empty": "" },
                        text(t, "detail.trashEmpty"),
                      )
                    : h(
                        "div",
                        { style: { display: "flex", flexDirection: "column", gap: "4px" } },
                        trash.entries.slice(0, 8).map((/** @type {any} */ entry) =>
                          h(
                            "div",
                            {
                              key: entry.entryId,
                              "data-projects-trash-row": entry.entryId,
                              style: {
                                ...rowGap6,
                                justifyContent: "space-between",
                                flexWrap: "wrap",
                              },
                            },
                            h(
                              "span",
                              {
                                style: {
                                  ...styles.meta,
                                  minWidth: 0,
                                  flex: "1 1 120px",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                },
                                title: text(t, "panel.trashRow", {
                                  name: entry.name,
                                  threads: entry.threadCount,
                                  size: formatBytes(entry.sizeBytes),
                                }),
                              },
                              text(t, "panel.trashRow", {
                                name: entry.name,
                                threads: entry.threadCount,
                                size: formatBytes(entry.sizeBytes),
                              }),
                            ),
                            h(
                              "button",
                              {
                                type: "button",
                                style: { ...smallButton, fontSize: "11px" },
                                "data-projects-trash-restore": entry.entryId,
                                onClick: () => restoreEntry(entry.entryId),
                                disabled: entry.restorable !== true,
                              },
                              text(t, "detail.trashRestore"),
                            ),
                            h(
                              "button",
                              {
                                type: "button",
                                style: {
                                  ...smallButton,
                                  fontSize: "11px",
                                  borderColor: T.danger,
                                  color: T.danger,
                                },
                                "data-projects-trash-delete": entry.entryId,
                                "data-projects-danger": "",
                                onClick: () => deleteEntry(entry),
                              },
                              pendingDelete.entryId === entry.entryId
                                ? text(t, "detail.trashDeleteConfirm", {
                                    size: formatBytes(entry.sizeBytes),
                                  })
                                : text(t, "detail.trashDelete"),
                            ),
                          ),
                        ),
                        trash.entries.length > 0
                          ? h(
                              "div",
                              { style: { display: "flex", justifyContent: "flex-end" } },
                              h(
                                "button",
                                {
                                  type: "button",
                                  style: {
                                    ...smallButton,
                                    fontSize: "11px",
                                    borderColor: T.danger,
                                    color: T.danger,
                                  },
                                  "data-projects-trash-empty": "",
                                  "data-projects-danger": "",
                                  onClick: emptyAll,
                                },
                                pendingDelete.confirmAll
                                  ? text(t, "detail.trashEmptyConfirm", {
                                      count: trash.entries.length,
                                      size: formatBytes(
                                        trash.entries.reduce(
                                          (/** @type {number} */ sum, /** @type {any} */ item) =>
                                            sum + Number(item.sizeBytes ?? 0),
                                          0,
                                        ),
                                      ),
                                    })
                                  : text(t, "detail.trashEmptyAll"),
                              ),
                            )
                          : null,
                      ),
                ),
                trash.message !== ""
                  ? h(
                      "div",
                      { style: styles.meta, "data-projects-trash-result": "" },
                      trash.message,
                    )
                  : null,
              ),
              // 危险动作开关：本来就是「一行 + 展开」，保留 details 语义
              h(DangerSwitches, {
                pane: "environment",
                activePane: panelPane,
                t: t,
                policy: project.policy,
                onChange: (/** @type {any} */ patch) =>
                  call(api.ctx, "updateProject", {
                    id: project.id,
                    patch: { policy: { ...project.policy, ...patch } },
                  }).then(() => {
                    load();
                    // 复选框的 checked 来自 props.project.policy（父级列表数据），
                    // 不刷新父级就会「勾了又弹回」——用户以为没生效（走查发现）
                    if (typeof props.onChanged === "function") props.onChanged();
                  }),
              }),
            ),
          }),
        );
      }

      return projectRail;
    };
  },
});
