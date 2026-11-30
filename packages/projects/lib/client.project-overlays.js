// @ts-check
// client 半的**详情页覆盖层**（chunk）：右栏值行编辑器（目录 / 指令 / 记忆）+ 删除确认 / 清空确认。
//
// 为什么独立成文件（ADR 0030 Stage 4f）：这是 `ProjectDetail` 渲染区尾部的**一组兄弟元素**（324 行）。
// 做法是把它们当作「参数列表的一段」切出来（用 `node --check` 验证可解析），chunk 返回**数组**，
// client 侧用 `...overlayElements` 摊平回参数位。
//
//   deps（chunk 创建时的稳定依赖）：h / styles / T / text
//   ctx （每次渲染新建）：这一组里引用到的局部量与回调，由 client.js 组装
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.project-overlays.js",
  factory() {
    /**
     * @param {{ h: Function, styles: Record<string, any>, T: Record<string, any>,
     *   text: (t: any, key: string, params?: Record<string, unknown>) => string }} deps
     * @returns {(ctx: Record<string, any>) => any[]}
     */
    return function createProjectOverlays(deps) {
      var h = deps.h;
      var styles = deps.styles;
      var T = deps.T;
      var text = deps.text;

      /**
       * @param {Record<string, any>} ctx 本帧的局部量与回调（见 client.js 的组装处）
       * @returns {any[]}
       */
      function projectOverlays(ctx) {
        var closeDeleteConfirm = ctx.closeDeleteConfirm;
        var confirmDelete = ctx.confirmDelete;
        var coordinatorConfirm = ctx.coordinatorConfirm;
        var createCoordinator = ctx.createCoordinator;
        var del = ctx.del;
        var deleteConfirmRef = ctx.deleteConfirmRef;
        var dirDraft = ctx.dirDraft;
        var dirEditing = ctx.dirEditing;
        var dirPending = ctx.dirPending;
        var grants = ctx.grants;
        var grantsDraft = ctx.grantsDraft;
        var grantsEditing = ctx.grantsEditing;
        var isImeConfirmKey = ctx.isImeConfirmKey;
        var MAX_CONTEXT_DIRS = ctx.MAX_CONTEXT_DIRS;
        var restartCoordinator = ctx.restartCoordinator;
        var setCoordinatorConfirm = ctx.setCoordinatorConfirm;
        var setDirDraft = ctx.setDirDraft;
        var setDirEditing = ctx.setDirEditing;
        var setDirPending = ctx.setDirPending;
        var setGrants = ctx.setGrants;
        var setGrantsDraft = ctx.setGrantsDraft;
        var setGrantsEditing = ctx.setGrantsEditing;
        var submitDir = ctx.submitDir;
        var t = ctx.t;
        var Z = ctx.Z;
        var RailEditor = ctx.RailEditor;
        return [
          h(RailEditor, {
            t: t,
            title: text(t, "detail.dirLabel"),
            open: dirEditing,
            attrs: { "data-projects-dir-editor": "" },
            onClose: () => setDirEditing(false),
            saveLabel: text(t, "detail.dirSave"),
            saveAttrs: { "data-projects-dir-save": "" },
            onSave: submitDir,
            children: h(
              "div",
              { style: { display: "flex", flexDirection: "column", gap: "6px" } },
              (Array.isArray(dirPending) ? dirPending : []).length > 0
                ? h(
                    "div",
                    {
                      style: { display: "flex", flexDirection: "column", gap: "2px" },
                      "data-projects-dir-list": "",
                    },
                    dirPending.map((/** @type {any} */ item) =>
                      h(
                        "span",
                        {
                          key: String(item),
                          style: {
                            ...styles.dirBadge,
                            maxWidth: "100%",
                            display: "flex",
                            alignItems: "center",
                            gap: "6px",
                          },
                          "data-projects-dir-item": String(item),
                        },
                        h(
                          "span",
                          { style: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" } },
                          String(item),
                        ),
                        h(
                          "button",
                          {
                            type: "button",
                            style: {
                              border: "none",
                              background: "transparent",
                              color: T.faint,
                              cursor: "pointer",
                              padding: "0 2px",
                            },
                            "aria-label": text(t, "detail.dirRemove"),
                            "data-projects-dir-remove": String(item),
                            onClick: () =>
                              setDirPending(
                                (Array.isArray(dirPending) ? dirPending : []).filter(
                                  (candidate) => candidate !== item,
                                ),
                              ),
                          },
                          "×",
                        ),
                      ),
                    ),
                  )
                : null,
              h("input", {
                style: styles.input,
                value: dirDraft,
                placeholder: text(t, "detail.dirPlaceholder"),
                "aria-label": text(t, "detail.dirLabel"),
                "data-projects-dir-input": "",
                onChange: (/** @type {any} */ event) => setDirDraft(event.target.value),
                onKeyDown: (/** @type {any} */ event) => {
                  if (isImeConfirmKey(event)) return; // 复审 A4：IME 上词不提交
                  if (event.key === "Enter") submitDir();
                },
              }),
              h(
                "span",
                { style: styles.meta, "data-projects-dir-limit": "" },
                text(t, "detail.dirLimit", {
                  count: MAX_CONTEXT_DIRS,
                  used: Array.isArray(dirPending) ? dirPending.length : 0,
                }),
              ),
            ),
          }),
          h(RailEditor, {
            t: t,
            title: text(t, "detail.grantsLabel"),
            open: grantsEditing,
            attrs: { "data-projects-grants-editor": "" },
            onClose: () => setGrantsEditing(false),
            saveLabel: text(t, "detail.grantAdd"),
            onSave: () => setGrantsEditing(false),
            children: h(
              "div",
              { style: { display: "flex", flexDirection: "column", gap: "8px" } },
              h(
                "div",
                { style: styles.meta },
                grants.length > 0 ? grants.join(" · ") : text(t, "detail.grantsEmpty"),
              ),
              h(
                "div",
                { style: { display: "flex", gap: "6px", alignItems: "center" } },
                h("input", {
                  style: styles.input,
                  value: grantsDraft,
                  placeholder: "owner/repo",
                  "data-projects-grant-input": "",
                  onInput: (/** @type {any} */ event) => setGrantsDraft(event.target.value),
                }),
                h(
                  "button",
                  {
                    type: "button",
                    style: styles.secondaryButton,
                    "data-projects-grant-add": "",
                    onClick: () => {
                      const slug = String(grantsDraft).trim();
                      if (!/^[\w.-]+\/[\w.-]+$/u.test(slug)) return;
                      setGrants([...grants, slug]);
                      setGrantsDraft("");
                    },
                  },
                  text(t, "detail.grantAdd"),
                ),
              ),
              grants.length > 0
                ? h(
                    "div",
                    { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
                    ...grants.map((/** @type {string} */ slug) =>
                      h(
                        "button",
                        {
                          key: slug,
                          type: "button",
                          style: { ...styles.button, fontSize: "11px" },
                          "data-projects-grant-remove": slug,
                          onClick: () =>
                            setGrants(grants.filter((/** @type {any} */ item) => item !== slug)),
                        },
                        `${slug} ✕`,
                      ),
                    ),
                  )
                : null,
            ),
          }),
          coordinatorConfirm !== ""
            ? h(
                "div",
                { style: styles.backdrop, "data-projects-coordinator-confirm": "" },
                h(
                  "div",
                  {
                    role: "alertdialog",
                    "aria-modal": "true",
                    "aria-labelledby": "projects-coordinator-confirm-title",
                    "aria-describedby": "projects-coordinator-confirm-impact",
                    "data-projects-coordinator-confirm-dialog": "",
                    style: { ...styles.dialog, maxWidth: "440px" },
                  },
                  h(
                    "div",
                    { style: styles.dialogTitle, id: "projects-coordinator-confirm-title" },
                    text(
                      t,
                      coordinatorConfirm === "create"
                        ? "detail.coordinatorCreateConfirmTitle"
                        : "detail.coordinatorRestartConfirmTitle",
                    ),
                  ),
                  h(
                    "div",
                    { style: { color: T.text }, id: "projects-coordinator-confirm-impact" },
                    text(
                      t,
                      coordinatorConfirm === "create"
                        ? "detail.coordinatorCreateConfirmImpact"
                        : "detail.coordinatorRestartConfirmImpact",
                    ),
                  ),
                  h(
                    "div",
                    { style: { display: "flex", gap: "8px", justifyContent: "flex-end" } },
                    h(
                      "button",
                      {
                        type: "button",
                        style: styles.secondaryButton,
                        "data-projects-coordinator-confirm-cancel": "",
                        onClick: () => setCoordinatorConfirm(""),
                      },
                      text(t, "detail.cancel"),
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        style: styles.primaryButton,
                        "data-projects-coordinator-confirm-go": "",
                        "data-modal-autofocus": "",
                        onClick: () => {
                          var action = coordinatorConfirm;
                          setCoordinatorConfirm("");
                          if (action === "create") createCoordinator();
                          else restartCoordinator();
                        },
                      },
                      text(
                        t,
                        coordinatorConfirm === "create"
                          ? "detail.confirmCreate"
                          : "detail.confirmRestart",
                      ),
                    ),
                  ),
                ),
              )
            : null,
          del.confirming
            ? h(
                // 破坏性确认要挡住整页：内联渲染会把详情顶出视口（审查实测标题 y=-48），
                // 而且背景仍可点。改成 fixed 覆盖层 + aria-modal；Esc/点遮罩 = 取消。
                "div",
                {
                  style: {
                    position: "fixed",
                    inset: 0,
                    background: "rgba(0, 0, 0, 0.38)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    padding: "20px",
                    zIndex: Z.modal,
                  },
                  "data-projects-delete-confirm-backdrop": "",
                  onClick: (/** @type {any} */ event) => {
                    if (event?.target === event?.currentTarget) closeDeleteConfirm();
                  },
                  onKeyDown: (/** @type {any} */ event) => {
                    if (event?.key === "Escape") {
                      event.preventDefault();
                      closeDeleteConfirm();
                    }
                  },
                },
                h(
                  "div",
                  {
                    role: "alertdialog",
                    "aria-modal": "true",
                    "aria-labelledby": "projects-delete-title",
                    "aria-describedby": "projects-delete-impact",
                    ref: deleteConfirmRef,
                    style: {
                      border: `1px solid ${T.danger}`,
                      borderRadius: "12px",
                      padding: "16px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "10px",
                      background: T.panel,
                      width: "100%",
                      maxWidth: "420px",
                      boxShadow: "0 18px 48px rgba(0, 0, 0, 0.35)",
                    },
                    "data-projects-delete-confirm-panel": "",
                  },
                  h(
                    "div",
                    { id: "projects-delete-title", style: styles.dialogTitle },
                    text(t, "detail.delete"),
                  ),
                  h(
                    "div",
                    {
                      id: "projects-delete-impact",
                      style: { color: T.text },
                      "data-projects-delete-impact": "",
                    },
                    del.impact?.impact?.summary ?? "",
                  ),
                  h(
                    "details",
                    { style: { ...styles.meta } },
                    h(
                      "summary",
                      { "data-projects-disclosure": "" },
                      text(t, "detail.deleteDetails"),
                    ),
                    h(
                      "code",
                      { style: { ...styles.meta, whiteSpace: "pre-wrap" } },
                      String(del.impact?.contentDir ?? ""),
                    ),
                  ),
                  h(
                    "div",
                    { style: { display: "flex", gap: "8px", justifyContent: "flex-end" } },
                    h(
                      "button",
                      {
                        type: "button",
                        style: styles.secondaryButton,
                        "data-projects-delete-cancel": "",
                        onClick: () => closeDeleteConfirm(),
                      },
                      text(t, "detail.deleteCancel"),
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        style: {
                          ...styles.secondaryButton,
                          borderColor: T.danger,
                          color: T.danger,
                        },
                        "data-projects-delete-confirm": "",
                        "data-projects-danger": "",
                        "data-modal-autofocus": "",
                        onClick: confirmDelete,
                        disabled: del.busy,
                      },
                      del.busy ? text(t, "detail.deleting") : text(t, "detail.deleteConfirm"),
                    ),
                  ),
                ),
              )
            : null,
        ];
      }

      return projectOverlays;
    };
  },
});
