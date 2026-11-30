// @ts-check
// client 半的**详情页 tab 内容渲染**（chunk）：线程列表 / 库 / 例程 / 视图 / 协调者 … 按 tab 分发。
//
// 为什么独立成文件（ADR 0030 Stage 4b）：它是 `ProjectDetail` 里第二大的块（530 行），
// 依赖全是「这一帧的局部量」（data / tab / project / 各种回调），所以沿用 Stage 4a 的切法：
//
//   deps（chunk 创建时一次的稳定依赖）：h / styles / T / text / call
//   ctx （每次渲染新建）：530 行里引用到的局部量与回调，由 client.js 组装
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.project-body.js",
  factory() {
    /**
     * @param {{ h: Function, styles: Record<string, any>, T: Record<string, any>,
     *   text: (t: any, key: string, params?: Record<string, unknown>) => string,
     *   call: Function }} deps
     * @returns {(ctx: Record<string, any>) => any}
     */
    return function createProjectBody(deps) {
      var h = deps.h;
      var styles = deps.styles;
      var T = deps.T;
      var text = deps.text;

      /**
       * @param {Record<string, any>} ctx 本帧的局部量与回调（见 client.js 的组装处）
       * @returns {any}
       */
      function projectBody(ctx) {
        var api = ctx.api;
        var carousel = ctx.carousel;
        var chipButton = ctx.chipButton;
        var cleanThreadTitle = ctx.cleanThreadTitle;
        var collapseAllGroups = ctx.collapseAllGroups;
        var collapsedGroups = ctx.collapsedGroups;
        var colorScheme = ctx.colorScheme;
        var data = ctx.data;
        var deleteView = ctx.deleteView;
        var ensureViews = ctx.ensureViews;
        var filter = ctx.filter;
        var groupHover = ctx.groupHover;
        var groupLabel = ctx.groupLabel;
        var groupMenu = ctx.groupMenu;
        var load = ctx.load;
        var menuItemProps = ctx.menuItemProps;
        var moveCarousel = ctx.moveCarousel;
        var panelQuery = ctx.panelQuery;
        var Popover = ctx.Popover;
        var project = ctx.project;
        var rowGap8 = ctx.rowGap8;
        var saveView = ctx.saveView;
        var setFilter = ctx.setFilter;
        var setGroupCollapsed = ctx.setGroupCollapsed;
        var setGroupHover = ctx.setGroupHover;
        var setGroupMenu = ctx.setGroupMenu;
        var setPanelQuery = ctx.setPanelQuery;
        var setTab = ctx.setTab;
        var setViewName = ctx.setViewName;
        var t = ctx.t;
        var tab = ctx.tab;
        var threadRowView = ctx.threadRowView;
        var toggleVisibleView = ctx.toggleVisibleView;
        var uiIcon = ctx.uiIcon;
        var viewName = ctx.viewName;
        var views = ctx.views;
        var visibleTabs = ctx.visibleTabs;
        // 只有"从未加载过"才显示整页 loading：否则每次静默刷新都会把内容（含诊断行）整块换掉，
        // 页面高度跟着跳（审查实测 30px 抖动）
        if (data.loading && !data.progress)
          return h("p", { style: styles.empty }, text(t, "detail.loading"));
        if (data.error !== "")
          return h(
            "div",
            {
              style: { ...styles.error, display: "flex", alignItems: "center", gap: "8px" },
              "data-projects-detail-error": "",
            },
            h("span", { style: { flex: "1 1 auto" } }, data.error),
            h(
              "button",
              {
                type: "button",
                style: { ...styles.secondaryButton, fontSize: "11.5px", padding: "1px 8px" },
                "data-projects-retry": "detail",
                onClick: () => load(),
              },
              text(t, "panel.retry"),
            ),
          );
        if (tab === "library") {
          // Library 不再是页签（§7.3 页签 ≤3）：右栏入口打开后**在主列**渲染，
          // 主列顶部给「返回线程列表」，再点同一 rail 行也能收起。
          return h(
            "div",
            {
              style: { display: "flex", flexDirection: "column", gap: "10px" },
              "data-projects-library-main": "",
            },
            h(
              "div",
              {
                style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
                "data-projects-library-breadcrumb": "",
              },
              h(
                "button",
                {
                  type: "button",
                  style: { ...styles.secondaryButton, padding: "2px 10px", fontSize: "12px" },
                  "data-projects-library-back": "",
                  onClick: () => setTab("threads"),
                },
                `‹ ${text(t, "library.railBack")}`,
              ),
              h(
                "span",
                { style: styles.meta, "data-projects-library-rail-hint": "" },
                text(t, "library.railHint"),
              ),
            ),
            (() => {
              var views = ensureViews();
              if (views === null) return null;
              return h(views.LibraryView, {
                api: api,
                t: t,
                project: project,
                library: data.library,
                onChanged: load,
              });
            })(),
          );
        }
        // B4 · F36：Routines 视图（六档频率 + Run now + History + 成本提示）+ F30 提醒
        if (tab === "routines") {
          return (() => {
            var routinesViews = ensureViews();
            if (routinesViews === null) return null;
            return h(routinesViews.RoutinesView, {
              api: api,
              t: t,
              project: project,
              onChanged: load,
            });
          })();
        }
        if (tab === "views") {
          // Claude 的 Views：控制右栏显示哪些视图 + 管理已保存的筛选视图
          return h(
            "div",
            {
              style: { display: "flex", flexDirection: "column", gap: "12px" },
              "data-projects-views-pane": "",
            },
            h("span", { style: styles.name }, text(t, "views.title")),
            h("span", { style: { ...styles.meta, whiteSpace: "normal" } }, text(t, "views.hint")),
            h(
              "div",
              {
                style: { display: "flex", flexDirection: "column", gap: "4px" },
                "data-projects-view-toggles": "",
              },
              [
                [
                  "threads",
                  text(t, "detail.tab.threads", {
                    count: data.progress?.total ?? data.threads.length,
                  }),
                ],
                ["library", text(t, "detail.tab.library")],
                ["routines", text(t, "detail.tab.routines")],
              ].map(([id, label]) =>
                (() => {
                  const on = visibleTabs[id] !== false;
                  // 用 switch 按钮而不是 checkbox：本轮实测受控 checkbox 的 onChange
                  // 在这套 classic-script 渲染器里收不到（真实点击后 DOM 变了、state 不更新）。
                  return h(
                    "button",
                    {
                      key: id,
                      type: "button",
                      role: "switch",
                      "aria-checked": on ? "true" : "false",
                      "data-projects-view-toggle": id,
                      "data-projects-view-toggle-on": on ? "true" : "false",
                      style: {
                        display: "flex",
                        gap: "8px",
                        alignItems: "center",
                        border: "none",
                        background: "transparent",
                        padding: "2px 0",
                        cursor: "pointer",
                        fontSize: "12.5px",
                        color: on ? T.text : T.dim,
                        textAlign: "left",
                      },
                      onClick: () => toggleVisibleView(id, !on),
                    },
                    h(
                      "span",
                      {
                        style: {
                          width: "14px",
                          height: "14px",
                          borderRadius: "4px",
                          border: `1px solid ${on ? T.accentText : T.borderSoft}`,
                          background: on ? T.accentText : "transparent",
                          color: on ? T.onPrimary : "transparent",
                          fontSize: "10px",
                          lineHeight: "14px",
                          textAlign: "center",
                          flex: "none",
                        },
                        "aria-hidden": "true",
                      },
                      "✓",
                    ),
                    label,
                  );
                })(),
              ),
            ),
            h("span", { style: styles.name }, text(t, "views.savedTitle")),
            views.length === 0
              ? h(
                  "span",
                  { style: { ...styles.meta, whiteSpace: "normal", lineHeight: 1.5 } },
                  text(t, "views.savedEmpty"),
                )
              : h(
                  "div",
                  {
                    style: { display: "flex", flexDirection: "column", gap: "4px" },
                    "data-projects-saved-views": "",
                  },
                  views.map((/** @type {any} */ view) =>
                    h(
                      "div",
                      {
                        key: view.id,
                        style: {
                          ...rowGap8,
                          fontSize: "12.5px",
                        },
                        "data-projects-saved-view": view.id,
                      },
                      h("span", { style: { flex: "1 1 auto", minWidth: 0 } }, String(view.name)),
                      h(
                        "button",
                        {
                          type: "button",
                          style: {
                            ...chipButton,
                          },
                          "data-projects-saved-view-apply": view.id,
                          onClick: () => {
                            setFilter(String(view.filter ?? ""));
                            setPanelQuery(String(view.query ?? ""));
                            setTab("threads");
                          },
                        },
                        text(t, "views.apply"),
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          style: {
                            ...chipButton,
                          },
                          "data-projects-saved-view-delete": view.id,
                          onClick: () => deleteView(view.id),
                        },
                        text(t, "views.delete"),
                      ),
                    ),
                  ),
                ),
            h(
              "div",
              {
                style: { display: "flex", gap: "6px", alignItems: "center" },
                "data-projects-view-add": "",
              },
              h("input", {
                style: { ...styles.input, fontSize: "12px", padding: "3px 8px" },
                value: viewName,
                placeholder: text(t, "detail.viewNamePlaceholder"),
                "data-projects-view-add-name": "",
                onChange: (/** @type {any} */ event) => setViewName(event.target.value),
              }),
              h(
                "button",
                {
                  type: "button",
                  style: { ...styles.primaryButton, padding: "3px 10px", fontSize: "12px" },
                  "data-projects-view-add-save": "",
                  onClick: saveView,
                },
                text(t, "detail.viewSave"),
              ),
            ),
            h(
              "span",
              { style: { ...styles.meta, whiteSpace: "normal" } },
              text(t, "views.addHint"),
            ),
          );
        }
        if (tab === "threads") {
          const rows = data.progress?.rows ?? [];
          const query = panelQuery.trim().toLowerCase();
          const matchesQuery = (/** @type {any} */ row) => {
            if (query === "") return true;
            const haystack = [
              cleanThreadTitle(row.title),
              cleanThreadTitle(row.subtitle),
              String(row.sessionId ?? ""),
            ]
              .join(" ")
              .toLowerCase();
            return haystack.indexOf(query) >= 0;
          };
          const visibleRows = (
            filter === ""
              ? rows
              : rows.filter((/** @type {any} */ row) => row.view.state === filter)
          ).filter(matchesQuery);
          const visibleIds = new Set(
            /** @type {any[]} */ (visibleRows).map((row) => String(row.sessionId)),
          );
          const groups = (Array.isArray(data.progress?.groups) ? data.progress.groups : [])
            .map((/** @type {any} */ group) => ({
              ...group,
              rows: (Array.isArray(group.rows) ? group.rows : []).filter((/** @type {any} */ row) =>
                visibleIds.has(String(row.sessionId)),
              ),
            }))
            .filter((/** @type {any} */ group) => group.rows.length > 0);
          if (rows.length === 0) {
            // U23 空态：一句解释 + 下一步 CTA（不再只有一句话）
            return h(
              "div",
              { "data-projects-threads": "", "data-projects-attention": "0" },
              h(
                "div",
                { style: styles.emptyCta, "data-projects-threads-empty": "" },
                h("span", { style: styles.emptyHint }, text(t, "detail.threadsEmpty")),
              ),
            );
          }
          if (visibleRows.length === 0) {
            // 药丸过滤后为空：仍然给一句 Claude 原文结构的空态 + 清除过滤的出口
            return h(
              "div",
              {
                "data-projects-threads": "",
                "data-projects-attention": String(data.progress?.attention ?? 0),
                "data-projects-filter": filter,
              },
              h(
                "div",
                { style: styles.emptyCta, "data-projects-empty-overview": "" },
                h(
                  "span",
                  { style: styles.name },
                  text(t, query === "" ? "detail.emptyOverview" : "detail.emptySearch"),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    style: styles.secondaryButton,
                    "data-projects-empty-overview-clear": "",
                    onClick: () => {
                      setFilter("");
                      setPanelQuery("");
                    },
                  },
                  text(t, "detail.pillClear"),
                ),
              ),
            );
          }
          return h(
            "div",
            {
              "data-projects-threads": "",
              "data-projects-attention": String(data.progress?.attention ?? 0),
              "data-projects-filter": filter,
            },
            groups.map((/** @type {any} */ group) => {
              const collapsed = collapsedGroups[group.id] === true;
              const position = Math.min(
                Number(carousel[group.id] ?? 0),
                Math.max(0, group.rows.length - 1),
              );
              const focusedId = group.rows[position]?.sessionId;
              return h(
                "div",
                { key: `group:${group.id}`, "data-projects-group-section": group.id },
                // U11 分组头：▾ + 名称 + 计数 + 菜单；U14 轮播在右侧
                h(
                  "div",
                  {
                    style:
                      colorScheme === "light"
                        ? {
                            ...styles.groupHead,
                            background:
                              groupHover === group.id ? "rgba(0,0,0,0.07)" : "rgba(0,0,0,0.045)",
                            padding: "3px 8px",
                          }
                        : {
                            ...styles.groupHead,
                            background:
                              groupHover === group.id ? "rgba(127,127,127,0.09)" : T.panel,
                            padding: "3px 8px",
                          },
                    onMouseEnter: () => setGroupHover(group.id),
                    onMouseLeave: () => setGroupHover(""),
                    "data-projects-group": group.id,
                    "data-projects-group-hover": groupHover === group.id ? "true" : "false",
                    "data-projects-group-count": String(group.rows.length),
                    "data-projects-group-collapsed": collapsed ? "true" : "false",
                  },
                  h(
                    "button",
                    {
                      type: "button",
                      style: styles.groupToggle,
                      "data-projects-group-toggle": group.id,
                      "aria-expanded": collapsed ? "false" : "true",
                      "aria-label": text(
                        t,
                        collapsed ? "detail.groupExpand" : "detail.groupCollapse",
                      ),
                      onClick: () => setGroupCollapsed(group.id, !collapsed),
                    },
                    h(
                      "span",
                      {
                        style: {
                          color: T.dim,
                          width: "12px",
                          display: "inline-block",
                          fontSize: "12px",
                          lineHeight: 1,
                        },
                      },
                      collapsed ? "›" : "⌄",
                    ),
                    h("span", { style: { fontSize: "12px", color: T.dim } }, groupLabel(group.id)),
                    h(
                      "span",
                      { style: styles.groupCount, "data-projects-group-badge": group.id },
                      ` · ${String(group.rows.length)}`,
                    ),
                  ),
                  h("span", { style: { flex: "1 1 auto" } }),
                  // 拖拽柄（Claude 的分组头右端有 ⠿；排序本身留待后续，这里只给视觉锚点）
                  h(
                    "span",
                    {
                      style: {
                        color: T.faint,
                        fontSize: "11px",
                        cursor: "default",
                        paddingTop: "2px",
                        opacity: groupHover === group.id || groupMenu === group.id ? 1 : 0,
                        transition: "opacity 120ms",
                      },
                      "data-panel-group-handle": group.id,
                      title: text(t, "detail.groupReorderHint"),
                    },
                    "⠿",
                  ),
                  // 轮播只在组内条目多的时候才出现：2 条时「1–2 of 2 预览 ⋯」
                  // 只是噪音（真机截图里整行控件都比线程内容显眼）
                  group.rows.length > 3
                    ? h(
                        "span",
                        {
                          style: {
                            ...styles.carousel,
                            opacity: groupHover === group.id || groupMenu === group.id ? 1 : 0,
                            transition: "opacity 120ms",
                          },
                          "data-projects-carousel": group.id,
                        },
                        h(
                          "button",
                          {
                            type: "button",
                            style: styles.iconButton,
                            "data-projects-carousel-prev": group.id,
                            "aria-label": text(t, "detail.carouselPrev"),
                            onClick: () => moveCarousel(group.id, -1, group.rows.length),
                          },
                          "‹",
                        ),
                        h(
                          "span",
                          { "data-projects-carousel-position": group.id },
                          `${position + 1}/${group.rows.length}`,
                        ),
                        h(
                          "button",
                          {
                            type: "button",
                            style: styles.iconButton,
                            "data-projects-carousel-next": group.id,
                            "aria-label": text(t, "detail.carouselNext"),
                            onClick: () => moveCarousel(group.id, 1, group.rows.length),
                          },
                          "›",
                        ),
                        // 不渲染「预览」文字按钮：407px 宽下会把分组头挤爆；点行本身即可展开
                      )
                    : null,
                  h(Popover, {
                    open: groupMenu === group.id,
                    onClose: () => setGroupMenu(""),
                    anchor: h(
                      "button",
                      {
                        type: "button",
                        style: styles.iconButton,
                        "data-projects-group-menu": group.id,
                        "aria-label": text(t, "detail.groupMenu"),
                        "aria-haspopup": "menu",
                        "aria-expanded": groupMenu === group.id ? "true" : "false",
                        onClick: () => setGroupMenu(groupMenu === group.id ? "" : group.id),
                      },
                      uiIcon("more", "⋯", 14),
                    ),
                    menu: h(
                      "div",
                      { style: { display: "flex", flexDirection: "column", gap: "2px" } },
                      h(
                        "button",
                        {
                          ...menuItemProps,
                          "data-projects-group-collapse-all": "",
                          onClick: () => {
                            setGroupMenu("");
                            collapseAllGroups(true);
                          },
                        },
                        text(t, "detail.groupCollapseAll"),
                      ),
                      h(
                        "button",
                        {
                          ...menuItemProps,
                          "data-projects-group-expand-all": "",
                          onClick: () => {
                            setGroupMenu("");
                            collapseAllGroups(false);
                          },
                        },
                        text(t, "detail.groupExpandAll"),
                      ),
                      h(
                        "button",
                        {
                          ...menuItemProps,
                          "data-projects-group-only": group.id,
                          onClick: () => {
                            setGroupMenu("");
                            setFilter(filter === group.id ? "" : group.id);
                          },
                        },
                        text(t, "detail.groupOnly"),
                      ),
                    ),
                  }),
                ),
                collapsed
                  ? null
                  : h(
                      "div",
                      { style: styles.groupBody, "data-projects-group-body": group.id },
                      group.rows.map((/** @type {any} */ row) =>
                        threadRowView(row, group.rows.length > 3 && row.sessionId === focusedId),
                      ),
                    ),
              );
            }),
          );
        }
        // 审计已外迁到设置分节 Debug 区（§7.3：审计/诊断这类进设置页），详情页不再有审计视图。
        return null;
      }

      return projectBody;
    };
  },
});
