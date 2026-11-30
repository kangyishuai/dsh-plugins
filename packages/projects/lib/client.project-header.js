// @ts-check
// client 半的**详情页头部区**（chunk）：返回 / 标题 / 收藏 / ⋯ 菜单 / 下一步 / 协调者区。
//
// 为什么独立成文件（ADR 0030 Stage 4g）：这是 `ProjectDetail` 渲染参数列表**开头的一组兄弟元素**
// （329 行）。切分沿用 Stage 4e/4f 的方法：先把候选块当「参数列表的一段」交给 `node --check` 验证，
// 再搬进 chunk；chunk 返回**数组**，client 侧用 `...headerElements` 摊平。
//
//   deps（chunk 创建时的稳定依赖）：h / styles / T / text
//   ctx （每次渲染新建）：这一组里引用到的局部量与回调，由 client.js 组装
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.project-header.js",
  factory() {
    /**
     * @param {{ h: Function, styles: Record<string, any>, T: Record<string, any>,
     *   text: (t: any, key: string, params?: Record<string, unknown>) => string }} deps
     * @returns {(ctx: Record<string, any>) => any[]}
     */
    return function createProjectHeader(deps) {
      var h = deps.h;
      var styles = deps.styles;
      var T = deps.T;
      var text = deps.text;

      /**
       * @param {Record<string, any>} ctx 本帧的局部量与回调（见 client.js 的组装处）
       * @returns {any[]}
       */
      function projectHeader(ctx) {
        var askDelete = ctx.askDelete;
        var collapseAllGroups = ctx.collapseAllGroups;
        var data = ctx.data;
        var del = ctx.del;
        var filter = ctx.filter;
        var glyph = ctx.glyph;
        var menuItemProps = ctx.menuItemProps;
        var menuItemStyle = ctx.menuItemStyle;
        var menuOpen = ctx.menuOpen;
        var narrow = ctx.narrow;
        var narrowPane = ctx.narrowPane;
        var oneLineEllipsis = ctx.oneLineEllipsis;
        var pinned = ctx.pinned;
        var Popover = ctx.Popover;
        var project = ctx.project;
        var props = ctx.props;
        var setCarousel = ctx.setCarousel;
        var setFilter = ctx.setFilter;
        var setMenuOpen = ctx.setMenuOpen;
        var setNarrowPane = ctx.setNarrowPane;
        var setPanelSettingsOpen = ctx.setPanelSettingsOpen;
        var setSwitcherOpen = ctx.setSwitcherOpen;
        var stateIsArchived = ctx.stateIsArchived;
        var switcherOpen = ctx.switcherOpen;
        var t = ctx.t;
        var tabListKeyDown = ctx.tabListKeyDown;
        var threadInputRef = ctx.threadInputRef;
        var toggleArchive = ctx.toggleArchive;
        var togglePin = ctx.togglePin;
        var uiIcon = ctx.uiIcon;
        return [
          h(
            "div",
            {
              style: narrow ? styles.detailGridNarrow : styles.detailGrid,
              "data-projects-detail-head": "",
              "data-projects-state-actions": "",
            },
            h(
              "div",
              { style: styles.headMain, "data-projects-detail-head-main": "" },
              h(
                "button",
                {
                  type: "button",
                  style: styles.iconButton,
                  "data-projects-detail-back": "",
                  "aria-label": text(t, "detail.back"),
                  onClick: () => props.onBack(),
                },
                "‹",
              ),
              // F7/U2：标题即项目切换器（下拉换项目，不用先回列表）
              h(Popover, {
                open: switcherOpen,
                onClose: () => setSwitcherOpen(false),
                anchor: h(
                  "button",
                  {
                    type: "button",
                    style: {
                      ...styles.detailTitle,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      border: "none",
                      background: "transparent",
                      color: T.text,
                      cursor: "pointer",
                      padding: 0,
                      minWidth: 0,
                    },
                    "data-projects-switcher": "",
                    "data-projects-detail-title": "",
                    "aria-haspopup": "menu",
                    "aria-expanded": switcherOpen ? "true" : "false",
                    "aria-label": text(t, "detail.switch"),
                    title: text(t, "detail.switch"),
                    onClick: () => setSwitcherOpen(!switcherOpen),
                  },
                  project.icon
                    ? h("span", { "data-projects-detail-icon": "" }, String(project.icon))
                    : null,
                  h(
                    "span",
                    {
                      style: {
                        ...oneLineEllipsis,
                      },
                    },
                    project.name,
                  ),
                  h("span", { style: { color: T.dim, fontSize: "12px" } }, "▾"),
                ),
                menu: h(
                  "div",
                  { style: styles.switchList, "data-projects-switcher-menu": "" },
                  (Array.isArray(props.projects) ? props.projects : []).map(
                    (/** @type {any} */ candidate) =>
                      h(
                        "button",
                        {
                          type: "button",
                          key: candidate.id,
                          role: "menuitem",
                          style: {
                            ...styles.switchRow,
                            background: candidate.id === project.id ? T.hover : "transparent",
                          },
                          "data-projects-switcher-option": candidate.id,
                          onClick: () => {
                            setSwitcherOpen(false);
                            if (
                              candidate.id !== project.id &&
                              typeof props.onSwitchProject === "function"
                            ) {
                              props.onSwitchProject(candidate.id);
                            }
                          },
                        },
                        candidate.icon ? h("span", {}, String(candidate.icon)) : null,
                        h(
                          "span",
                          {
                            style: {
                              ...oneLineEllipsis,
                            },
                          },
                          String(candidate.name),
                        ),
                        candidate.id === project.id
                          ? h("span", { style: { marginLeft: "auto", color: T.accentText } }, "✓")
                          : null,
                      ),
                  ),
                  (Array.isArray(props.projects) ? props.projects : []).length === 0
                    ? h("span", { style: styles.meta }, text(t, "detail.switchEmpty"))
                    : null,
                ),
              }),
              // U2：Overview（清过滤/展开分组，回到总览）
              h(
                "button",
                {
                  type: "button",
                  style: { ...styles.secondaryButton, padding: "2px 10px", fontSize: "12px" },
                  "data-projects-overview": "",
                  onClick: () => {
                    setFilter("");
                    setCarousel({});
                    collapseAllGroups(false);
                    if (
                      threadInputRef.current &&
                      typeof threadInputRef.current.scrollIntoView === "function"
                    ) {
                      threadInputRef.current.scrollIntoView({ block: "start", behavior: "smooth" });
                    }
                  },
                },
                text(t, "detail.overview"),
              ),
              // 通知铃铛：数量 = 需要你处理（等你 + 失败）。点一下直接筛到「等你」。
              h(
                "button",
                {
                  type: "button",
                  style: { ...styles.iconButton, position: "relative" },
                  "data-projects-bell": String(Number(data.progress?.attention ?? 0) || 0),
                  "aria-label": text(t, "detail.bellTitle", {
                    count: Number(data.progress?.attention ?? 0) || 0,
                  }),
                  title: text(t, "detail.bellTitle", {
                    count: Number(data.progress?.attention ?? 0) || 0,
                  }),
                  onClick: () => {
                    const attention = Number(data.progress?.attention ?? 0) || 0;
                    setFilter(attention > 0 && filter !== "waiting-user" ? "waiting-user" : "");
                  },
                },
                h(
                  "span",
                  {
                    style: {
                      display: "inline-flex",
                      color: Number(data.progress?.attention ?? 0) > 0 ? T.text : T.faint,
                    },
                  },
                  glyph("bell", 15),
                ),
                Number(data.progress?.attention ?? 0) > 0
                  ? h(
                      "span",
                      {
                        style: {
                          position: "absolute",
                          top: "0px",
                          right: "0px",
                          minWidth: "13px",
                          height: "13px",
                          borderRadius: "999px",
                          background: T.brand,
                          color: T.onBrand,
                          fontSize: "9.5px",
                          lineHeight: "13px",
                          textAlign: "center",
                          padding: "0 3px",
                        },
                        "data-projects-bell-count": "",
                      },
                      String(Number(data.progress?.attention ?? 0)),
                    )
                  : null,
              ),
              // U2：⚙。宿主没有暴露"打开插件设置"的 client API（未验证），拿不到就明说去哪里找。
              h(
                "button",
                {
                  type: "button",
                  style: styles.iconButton,
                  // 与设置面板根 `data-projects-settings` 区分开：否则"设置是否打开"会误判（桌面回归踩过）
                  "data-projects-header-settings": "",
                  "aria-label": text(t, "detail.settings"),
                  title: text(t, "detail.settings"),
                  onClick: () => {
                    // 这个 ⚙ 的 aria-label 就是「项目设置」：打开本项目的设置抽屉。
                    // 以前只调宿主设置页（可能被禁用），失败时给一句 toast，入口与行为不符。
                    setPanelSettingsOpen(true);
                  },
                },
                "⚙",
              ),
              h("span", { style: { flex: "1 1 auto" } }),
              h(
                "button",
                {
                  type: "button",
                  style: { ...styles.iconButton, color: pinned ? T.accentText : T.dim },
                  "data-projects-pin": "",
                  "data-pinned": pinned ? "true" : "false",
                  "aria-label": text(t, pinned ? "panel.unpin" : "panel.pin"),
                  "aria-pressed": pinned ? "true" : "false",
                  onClick: togglePin,
                },
                uiIcon(pinned ? "pin" : "unpin", "📌", 15),
              ),
              h(Popover, {
                open: menuOpen,
                onClose: () => setMenuOpen(false),
                anchor: h(
                  "button",
                  {
                    type: "button",
                    style: styles.iconButton,
                    "data-projects-row-menu": "",
                    "aria-label": text(t, "detail.moreActions"),
                    "aria-haspopup": "menu",
                    "aria-expanded": menuOpen ? "true" : "false",
                    onClick: () => setMenuOpen(!menuOpen),
                  },
                  uiIcon("more", "⋯", 16),
                ),
                menu: h(
                  "div",
                  {
                    style: { display: "flex", flexDirection: "column", gap: "2px" },
                    "data-projects-row-menu-list": project.id,
                  },
                  h(
                    "button",
                    {
                      ...menuItemProps,
                      "data-projects-row-menu-edit": "",
                      onClick: () => {
                        setMenuOpen(false);
                        if (typeof props.onEditDetails === "function") props.onEditDetails(project);
                      },
                    },
                    text(t, "panel.rowEdit"),
                  ),
                  h(
                    "button",
                    {
                      ...menuItemProps,
                      "data-projects-toggle-archive": "",
                      onClick: toggleArchive,
                    },
                    stateIsArchived ? text(t, "detail.unarchive") : text(t, "panel.rowArchive"),
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      role: "menuitem",
                      style: { ...menuItemStyle, color: T.danger },
                      "data-projects-delete": "",
                      disabled: del.busy,
                      onClick: () => {
                        setMenuOpen(false);
                        askDelete();
                      },
                    },
                    text(t, "detail.delete"),
                  ),
                ),
              }),
            ),
            narrow
              ? null
              : h("span", { style: { minWidth: 0 }, "data-projects-detail-head-rail": "" }),
          ),
          project.goal
            ? h(
                "span",
                { style: { ...styles.meta, display: "block" }, "data-projects-detail-goal": "" },
                project.goal,
              )
            : null,
          narrow
            ? h(
                "div",
                {
                  role: "tablist",
                  "aria-label": text(t, "detail.narrowTabsLabel"),
                  style: { display: "flex", gap: "4px", marginBottom: "4px" },
                  "data-projects-narrow-tabs": "",
                },
                ...[
                  ["chat", text(t, "detail.narrowChat")],
                  ["threads", text(t, "detail.narrowThreads")],
                ].map(([id, label]) =>
                  h(
                    "button",
                    {
                      key: id,
                      type: "button",
                      role: "tab",
                      id: `projects-narrow-tab-${id}`,
                      "aria-selected": narrowPane === id ? "true" : "false",
                      "aria-controls": `projects-narrow-panel-${id}`,
                      tabIndex: narrowPane === id ? 0 : -1,
                      onKeyDown: tabListKeyDown(
                        ["chat", "threads"],
                        narrowPane,
                        setNarrowPane,
                        "data-projects-narrow-pane",
                      ),
                      "data-projects-narrow-pane": id,
                      style: {
                        ...styles.secondaryButton,
                        fontSize: "12px",
                        padding: "2px 10px",
                        background: narrowPane === id ? T.hover : "transparent",
                      },
                      onClick: () => setNarrowPane(id),
                    },
                    label,
                  ),
                ),
              )
            : null,
        ];
      }

      return projectHeader;
    };
  },
});
