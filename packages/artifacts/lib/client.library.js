// @ts-check
// client 半的**工件库视图**（chunk）：列表 / 搜索 / 类型筛选 / 回收站浮层。
//
// 为什么可以异步（ADR 0030 约束 2）：库视图只在用户打开工件页签时渲染，属于「首帧之外」；
// chunk 到达前返回 null，到达后由 `__dshClientChunks.artifactsLibrary` 记录就绪。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-artifacts/client.library.js",
  factory() {
    /**
     * @param {Record<string, any>} deps 模块级工具（见 client.js 的调用点）
     * @returns {{ ArtifactLibrary: (props: any) => any }}
     */
    return function createLibraryView(deps) {
      var React = deps.React;
      var h = deps.h;
      var BUTTON = deps.BUTTON;
      var KINDS = deps.KINDS;
      var formatBytes = deps.formatBytes;
      var formatTime = deps.formatTime;
      var tOf = deps.tOf;
      var emptyState = deps.emptyState;

      /**
       * 工件库：列表视图。`projectId` 非空时只显示该项目的产物（项目级 Library 的入口形态）；
       * 顶部给条数与体积汇总（宿主 `artifacts/list` 的 summary），搜索/类型过滤走宿主过滤。
       * @param {any} props
       */
      function ArtifactLibrary(props) {
        const t = tOf(props);
        const projectId = typeof props.projectId === "string" ? props.projectId : "";
        const [rows, setRows] = React.useState(/** @type {any[]} */ ([]));
        const [summary, setSummary] = React.useState({ count: 0, bytes: 0 });
        const [query, setQuery] = React.useState("");
        const [kind, setKind] = React.useState("");
        const [error, setError] = React.useState("");
        const [lastHasMore, setLastHasMore] = React.useState(false);
        // v0.3：回收站入口（ADR 0002 要求破坏性操作有"查看/清空"的界面入口）
        const [trashOpen, setTrashOpen] = React.useState(false);
        /** @type {any[]} */
        const [trashRows, setTrashRows] = React.useState([]);
        const [trashMessage, setTrashMessage] = React.useState("");
        const [purgeArmed, setPurgeArmed] = React.useState(false);
        /** @type {[Set<string>, any]} 回收站里勾选的 trashKey 集合（批量恢复/删除用） */
        const [trashSelected, setTrashSelected] = React.useState(/** @type {any} */ (new Set()));
        const rpc = props.rpc;

        const load = React.useCallback(
          /** @returns {Promise<void>} */
          async () => {
            /** @type {any} */
            const request = {};
            if (projectId !== "") request.projectId = projectId;
            if (query.trim() !== "") request.title = query.trim();
            if (kind !== "") request.kind = kind;
            const result = await rpc("list", request);
            if (result?.ok !== true) {
              setError(t("library.loadError"));
              return;
            }
            const listed = Array.isArray(result.artifacts) ? result.artifacts : [];
            setRows(listed);
            setSummary({
              count: Number(result.summary?.count ?? listed.length) || 0,
              bytes: Number(result.summary?.bytes ?? 0) || 0,
            });
            setLastHasMore(result.hasMore === true);
            setError("");
          },
          [projectId, query, kind, rpc],
        );

        const loadTrash = React.useCallback(async () => {
          setTrashMessage("");
          const result = await rpc("trash");
          if (result?.ok !== true) {
            setTrashMessage(t("trash.loadError"));
            return;
          }
          setTrashRows(Array.isArray(result.artifacts) ? result.artifacts : []);
        }, [rpc]);

        const openTrash = React.useCallback(async () => {
          setPurgeArmed(false);
          setTrashOpen(true);
          await loadTrash();
        }, [loadTrash]);

        const restoreTrashEntry = React.useCallback(
          async (/** @type {string} */ trashKey) => {
            const result = await rpc("restore", { ids: [trashKey] });
            setTrashMessage(
              result?.ok === true
                ? t("trash.restored", { count: Number(result.count ?? 0) })
                : t("trash.restoreFailed"),
            );
            await loadTrash();
            await load();
          },
          [load, loadTrash, rpc],
        );

        const purgeTrash = React.useCallback(async () => {
          // 两步确认：先 dryRun 拿到影响面，再真正清空（ADR 0002）。
          const preview = await rpc("purge", { dryRun: true });
          if (preview?.ok !== true) {
            setTrashMessage(t("trash.purgeNoPreview"));
            return;
          }
          if (purgeArmed !== true) {
            setPurgeArmed(true);
            setTrashMessage(
              t("trash.purgePreview", {
                count: Number(preview.count ?? 0),
                bytes: formatBytes(Number(preview.bytes ?? 0)),
              }),
            );
            return;
          }
          const purged = await rpc("purge", {});
          setPurgeArmed(false);
          setTrashMessage(
            purged?.ok === true
              ? t("trash.purged", { count: Number(purged.count ?? 0) })
              : t("trash.purgeFailed"),
          );
          await loadTrash();
          await load();
        }, [load, loadTrash, purgeArmed, rpc]);

        /** 勾选/取消一行。 @param {string} key */
        const toggleTrashRow = (key) => {
          setTrashSelected((/** @type {Set<string>} */ previous) => {
            const next = new Set(previous);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          });
          setPurgeArmed(false);
        };

        /** 全选 / 取消全选。 */
        const toggleTrashAll = () => {
          setTrashSelected((/** @type {Set<string>} */ previous) => {
            const all = trashRows.map((/** @type {any} */ row) => String(row.trashKey ?? ""));
            const every =
              all.length > 0 && all.every((/** @type {string} */ key) => previous.has(key));
            return new Set(every ? [] : all);
          });
          setPurgeArmed(false);
        };

        const selectedKeys = () => [...trashSelected].filter((key) => key !== "");

        /** 恢复选中项（保持单项恢复不动）。 */
        const restoreSelectedTrash = React.useCallback(async () => {
          const ids = selectedKeys();
          if (ids.length === 0) return;
          const result = await rpc("restore", { ids });
          setTrashMessage(
            result?.ok === true
              ? t("trash.restoredSelected", { count: Number(result.count ?? 0) })
              : t("trash.restoreFailed"),
          );
          setTrashSelected(/** @type {any} */ (new Set()));
          await loadTrash();
          await load();
        }, [load, loadTrash, rpc, trashSelected, t]);

        /** 删除选中项：两步确认（先 dryRun 报影响面）。 */
        const purgeSelectedTrash = React.useCallback(async () => {
          const ids = selectedKeys();
          if (ids.length === 0) return;
          if (purgeArmed !== true) {
            const preview = await rpc("purge", { ids, dryRun: true });
            if (preview?.ok !== true) {
              setTrashMessage(t("trash.purgeNoPreview"));
              return;
            }
            setPurgeArmed(true);
            setTrashMessage(
              t("trash.purgeSelectedPreview", { count: Number(preview.count ?? ids.length) }),
            );
            return;
          }
          const purged = await rpc("purge", { ids });
          setPurgeArmed(false);
          setTrashSelected(/** @type {any} */ (new Set()));
          setTrashMessage(
            purged?.ok === true
              ? t("trash.purged", { count: Number(purged.count ?? 0) })
              : t("trash.purgeFailed"),
          );
          await loadTrash();
          await load();
        }, [load, loadTrash, purgeArmed, rpc, trashSelected, t]);

        React.useEffect(() => {
          // 输入框用 200ms 去抖：搜索是宿主过滤，每敲一个字就 RPC 一次没必要。
          const timer = setTimeout(() => void load(), query.trim() === "" ? 0 : 200);
          return () => clearTimeout(timer);
        }, [load, query]);

        // 焦点契约（§7.4.2）：回收站浮层打开时焦点落在关闭按钮，避免回车误触删除。
        React.useEffect(() => {
          if (!trashOpen) return;
          const node = document.querySelector("[data-dsh-artifact-trash-close]");
          const close = /** @type {{ focus?: () => void } | null} */ (node);
          if (close && typeof close.focus === "function") close.focus();
        }, [trashOpen]);

        /** @type {any} */
        let trashOverlay = null;
        if (trashOpen) {
          /** @type {any[]} */
          const content = [];
          if (trashMessage !== "") {
            content.push(
              h(
                "div",
                { "data-dsh-artifact-trash-message": "", style: { opacity: 0.8 } },
                trashMessage,
              ),
            );
          }
          if (trashRows.length === 0) {
            content.push(
              h(
                "div",
                { "data-dsh-artifact-trash-empty": "" },
                h("div", null, t("trash.empty")),
                h(
                  "div",
                  {
                    "data-dsh-artifact-trash-empty-hint": "1",
                    style: { marginTop: "6px", fontSize: "11.5px", opacity: 0.75, lineHeight: 1.6 },
                  },
                  t("trash.emptyHint"),
                ),
              ),
            );
          }
          for (const row of trashRows) {
            content.push(
              h(
                "div",
                {
                  key: String(row.trashKey ?? row.id ?? ""),
                  "data-dsh-artifact-trash-row": String(row.id ?? ""),
                  style: { display: "flex", gap: "8px", alignItems: "center", marginTop: "4px" },
                },
                h("input", {
                  type: "checkbox",
                  "data-dsh-artifact-trash-select": String(row.trashKey ?? ""),
                  checked: trashSelected.has(String(row.trashKey ?? "")),
                  onChange: () => toggleTrashRow(String(row.trashKey ?? "")),
                  style: { flex: "0 0 auto" },
                }),
                h(
                  "span",
                  { style: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" } },
                  `${row.title ?? row.id} · v${row.latest ?? 0} · ${formatBytes(row.bytes ?? 0)}`,
                ),
                h(
                  "button",
                  {
                    type: "button",
                    "data-dsh-artifact-trash-restore": String(row.trashKey ?? ""),
                    onClick: () => void restoreTrashEntry(String(row.trashKey ?? "")),
                    style: BUTTON,
                  },
                  t("trash.restore"),
                ),
              ),
            );
          }
          if (trashRows.length > 0) {
            content.push(
              h(
                "div",
                { style: { display: "flex", gap: "8px", alignItems: "center", marginTop: "10px" } },
                h("input", {
                  type: "checkbox",
                  "data-dsh-artifact-trash-select-all": "",
                  checked: trashRows.length > 0 && selectedKeys().length === trashRows.length,
                  onChange: () => toggleTrashAll(),
                }),
                h(
                  "span",
                  { "data-dsh-artifact-trash-selected-count": "", style: { opacity: 0.8 } },
                  selectedKeys().length === 0
                    ? t("trash.selectAll")
                    : t("trash.selectedCount", { count: selectedKeys().length }),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    "data-dsh-artifact-trash-restore-selected": "",
                    onClick: () => void restoreSelectedTrash(),
                    disabled: selectedKeys().length === 0,
                    style: BUTTON,
                  },
                  t("trash.restoreSelected"),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    "data-dsh-artifact-trash-purge-selected": "",
                    onClick: () => void purgeSelectedTrash(),
                    disabled: selectedKeys().length === 0,
                    style: { ...BUTTON, color: "var(--dsw-alias-state-error-primary,#d9534f)" },
                  },
                  purgeArmed ? t("trash.purgeSelectedConfirm") : t("trash.purgeSelected"),
                ),
              ),
            );
          }
          content.push(
            h(
              "div",
              { style: { display: "flex", gap: "8px", marginTop: "10px" } },
              h(
                "button",
                {
                  type: "button",
                  "data-dsh-artifact-trash-purge": "",
                  onClick: () => void purgeTrash(),
                  style: { ...BUTTON, color: "var(--dsw-alias-state-error-primary,#d9534f)" },
                },
                purgeArmed ? t("trash.purgeConfirm") : t("trash.purge"),
              ),
            ),
          );
          trashOverlay = h(
            "div",
            {
              "data-dsh-artifact-dialog": "trash",
              style: {
                position: "absolute",
                inset: "0",
                background: "rgba(0,0,0,0.55)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                zIndex: 20,
              },
              onClick: (/** @type {any} */ event) => {
                if (event.target === event.currentTarget) setTrashOpen(false);
              },
            },
            h(
              "div",
              {
                style: {
                  background: "var(--dsw-alias-bg-base,#171a21)",
                  border: "1px solid rgba(128,128,128,0.35)",
                  borderRadius: "10px",
                  padding: "14px",
                  width: "min(560px, 92%)",
                  maxHeight: "80%",
                  overflow: "auto",
                  fontSize: "12px",
                },
              },
              h(
                "div",
                { style: { display: "flex", alignItems: "center", gap: "8px" } },
                h("strong", null, t("trash.title")),
                h("span", { style: { flex: 1 } }),
                h(
                  "button",
                  {
                    type: "button",
                    "data-dsh-artifact-trash-close": "",
                    onClick: () => setTrashOpen(false),
                    style: BUTTON,
                  },
                  t("panel.close"),
                ),
              ),
              ...content,
            ),
          );
        }
        return h(
          "div",
          {
            "data-dsh-artifact-library": "1",
            "data-dsh-artifact-library-scope": projectId === "" ? "all" : projectId,
            style: {
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
              height: "100%",
              position: "relative",
            },
          },
          h(
            "div",
            {
              style: {
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "8px 12px",
                borderBottom: "1px solid rgba(128,128,128,0.28)",
                fontSize: "12px",
                minWidth: 0,
              },
            },
            h(
              "strong",
              { style: { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } },
              projectId === "" ? t("library.all") : t("library.project", { id: projectId }),
            ),
            h(
              "span",
              { "data-dsh-artifact-summary": String(summary.count), style: { opacity: 0.65 } },
              t("library.summary", {
                count: summary.count,
                bytes: formatBytes(summary.bytes),
              }),
            ),
            h("span", { style: { flex: 1 } }),
            h(
              "button",
              {
                type: "button",
                "data-dsh-artifact-trash-open": "1",
                onClick: () => void openTrash(),
                style: BUTTON,
              },
              t("trash.open"),
            ),
            h(
              "button",
              {
                type: "button",
                "data-dsh-artifact-refresh": "1",
                onClick: () => void load(),
                style: BUTTON,
              },
              t("library.refresh"),
            ),
          ),
          h(
            "div",
            {
              style: {
                display: "flex",
                alignItems: "center",
                gap: "6px",
                // 窄窗口/窄右栏下类型筛选会溢出视口（USIM-U3-12）：允许换行，不把按钮推出屏幕。
                flexWrap: "wrap",
                rowGap: "6px",
                padding: "6px 12px",
                borderBottom: "1px solid rgba(128,128,128,0.18)",
                fontSize: "12px",
                minWidth: 0,
              },
            },
            h("input", {
              "data-dsh-artifact-search": "1",
              "aria-label": t("library.searchAria"),
              type: "search",
              value: query,
              placeholder: t("library.searchPlaceholder"),
              onChange: (/** @type {any} */ event) => setQuery(event.target.value),
              style: {
                font: "inherit",
                flex: 1,
                minWidth: 0,
                padding: "2px 6px",
                borderRadius: "6px",
                border: "1px solid rgba(128,128,128,0.35)",
                background: "transparent",
                color: "inherit",
              },
            }),
            h(
              "button",
              {
                type: "button",
                "data-dsh-artifact-kind-filter": "all",
                "aria-pressed": kind === "" ? "true" : "false",
                "aria-label": t("library.kindAllAria"),
                onClick: () => setKind(""),
                style: { ...BUTTON, opacity: kind === "" ? 1 : 0.6 },
              },
              t("library.kindAll"),
            ),
            ...KINDS.map((/** @type {any} */ value) =>
              h(
                "button",
                {
                  key: value,
                  type: "button",
                  "data-dsh-artifact-kind-filter": value,
                  "aria-pressed": kind === value ? "true" : "false",
                  "aria-label": t("library.kindOnly", { kind: value }),
                  onClick: () => setKind(kind === value ? "" : value),
                  style: { ...BUTTON, opacity: kind === value ? 1 : 0.6 },
                },
                value,
              ),
            ),
          ),
          error === ""
            ? null
            : h(
                "div",
                {
                  "data-dsh-artifact-list-error": "1",
                  style: { padding: "8px 12px", fontSize: "12px", opacity: 0.7 },
                },
                error,
              ),
          // 契约 artifacts/3：默认只回前 200 条；还有更多时明确告诉用户（不静默截断）。
          lastHasMore === true
            ? h(
                "div",
                {
                  "data-dsh-artifact-has-more": "1",
                  style: { padding: "6px 12px", fontSize: "11.5px", opacity: 0.65 },
                },
                t("library.hasMore", { count: summary.count }),
              )
            : null,
          rows.length === 0
            ? h(
                "div",
                {
                  "data-dsh-artifact-empty": "1",
                  style: { padding: "16px 12px", fontSize: "12px", opacity: 0.65 },
                },
                // 空态不能只报「没有」：工件是什么、怎么让 AI 发布一个（USIM-U1-20），否则第一次
                // 打开右栏的普通用户无从下手——入口本来就在右上角图标后面。
                // 搜索没有结果 ≠ 还没有工件（用同一句会误导），所以走统一的 emptyState 判定。
                error === ""
                  ? (() => {
                      const state = emptyState(t, query, projectId);
                      const parts = [
                        h("div", { key: "empty" }, state.title),
                        h(
                          "div",
                          {
                            key: "hint",
                            "data-dsh-artifact-empty-hint": "1",
                            style: { marginTop: "6px", lineHeight: 1.6, opacity: 0.9 },
                          },
                          state.hint,
                        ),
                      ];
                      if (state.clear) {
                        parts.push(
                          h(
                            "button",
                            {
                              key: "clear",
                              type: "button",
                              "data-dsh-artifact-clear-search": "1",
                              onClick: () => setQuery(""),
                              style: { ...BUTTON, marginTop: "8px" },
                            },
                            t("library.clearSearch"),
                          ),
                        );
                      }
                      return parts;
                    })()
                  : "",
              )
            : h(
                "div",
                {
                  "data-dsh-artifact-list": "1",
                  style: {
                    display: "flex",
                    flexDirection: "column",
                    gap: "2px",
                    padding: "6px",
                    overflow: "auto",
                    minHeight: 0,
                  },
                },
                rows.map((/** @type {any} */ row) =>
                  h(
                    "button",
                    {
                      key: row.id,
                      type: "button",
                      "data-dsh-artifact-card": row.id,
                      "data-dsh-artifact-card-kind": row.kind ?? "html",
                      onClick: () => props.open(row.id, projectId === "" ? undefined : projectId),
                      title: row.title,
                      style: {
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        padding: "6px",
                        border: "1px solid rgba(128,128,128,0.25)",
                        borderRadius: "8px",
                        background: "transparent",
                        color: "inherit",
                        cursor: "pointer",
                        textAlign: "left",
                        minWidth: 0,
                      },
                    },
                    h("img", {
                      "data-dsh-artifact-cover": row.id,
                      src: row.coverUrl,
                      alt: "",
                      width: 320,
                      height: 200,
                      style: {
                        display: "block",
                        width: "64px",
                        height: "40px",
                        objectFit: "cover",
                        borderRadius: "4px",
                        flex: "none",
                      },
                    }),
                    h(
                      "div",
                      { style: { display: "flex", flexDirection: "column", minWidth: 0, flex: 1 } },
                      h(
                        "div",
                        {
                          style: {
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            fontSize: "12px",
                          },
                        },
                        row.title,
                      ),
                      h(
                        "div",
                        {
                          style: {
                            opacity: 0.6,
                            marginTop: "2px",
                            fontSize: "11px",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          },
                        },
                        [
                          row.kind ?? "html",
                          `v${row.latest}`,
                          formatBytes(row.bytes),
                          row.projectId ? row.projectId : null,
                          formatTime(row.updatedAt),
                        ]
                          .filter((part) => part !== null && part !== "")
                          .join(" · "),
                      ),
                    ),
                  ),
                ),
              ),
          trashOverlay,
        );
      }

      return { ArtifactLibrary };
    };
  },
});
