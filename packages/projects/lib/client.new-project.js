// @ts-check
// client 半的**新建项目弹窗**（chunk）：只在用户点「新建项目」之后才用到，所以不占 client.js 的行数预算。
//
// 为什么独立成文件（ADR 0030 Stage 2）：这是第一块「整组件」搬迁，依赖全部通过 `deps` 显式注入
// （`h` / hooks / `text` / `styles` / `T`），**不引用 client.js 的闭包**；`client.js` 侧只留
// 「chunk 就绪后创建一次组件」的接线与降级（未就绪时不渲染弹窗，用户再点一次即可）。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.new-project.js",
  factory() {
    /**
     * @param {{
     *   h: Function,
     *   useRef: Function,
     *   useEffect: Function,
     *   text: (t: any, key: string, params?: Record<string, unknown>) => string,
     *   styles: Record<string, any>,
     *   T: Record<string, any>,
     *   MAX_CONTEXT_DIRS: number,
     *   isSafeDirPath: (value: unknown) => boolean,
     *   baseName: (path: string) => string,
     *   uiIcon: (kind: string, fallback: string, size?: number) => any,
     *   isImeConfirmKey: (event: any, ime?: any) => boolean,
     * }} deps
     * @returns {Function} React 组件
     */
    return function createNewProjectModal(deps) {
      var h = deps.h;
      var useRef = deps.useRef;
      var useEffect = deps.useEffect;
      var text = deps.text;
      var styles = deps.styles;
      var T = deps.T;
      var MAX_CONTEXT_DIRS = deps.MAX_CONTEXT_DIRS;
      var isSafeDirPath = deps.isSafeDirPath;
      var baseName = deps.baseName;
      var uiIcon = deps.uiIcon;
      var isImeConfirmKey = deps.isImeConfirmKey;
      /** F2：关联仓库上限（本弹窗专用；原在 client.js）。 */
      var MAX_CONTEXT_REPOS = 10;

      /** @param {any} props */
      function NewProjectModal(props) {
        var t = props.t;
        var form = props.form;
        var setForm = props.setForm;
        var onSubmit = props.onSubmit;
        var nameRef = useRef(null);
        // 第一步（从零开始 / 已有文件夹）没有输入框：以前 focus 落在 display:none 的项目名输入上
        // 静默失败，焦点留在背景，Tab 会游走背景控件、Esc 也收不到。第一步聚焦第一个选项。
        useEffect(() => {
          if (!form.open) return;
          if (form.mode === "") {
            const first = /** @type {any} */ (
              document.querySelector("[data-projects-new-scratch]")
            );
            if (first && typeof first.focus === "function") first.focus();
            return;
          }
          if (nameRef.current && typeof nameRef.current.focus === "function") {
            nameRef.current.focus();
          }
        }, [form.open, form.mode]);
        var patch = (/** @type {any} */ next) =>
          setForm((/** @type {any} */ prev) => ({ ...prev, ...next }));
        var close = () => patch({ open: false, mode: "" });
        var submit = () => onSubmit();
        var nameValue = String(form.name ?? "");
        // —— F2 Context 多选：目录（≤10）+ 仓库 owner/repo（≤10）——
        var dirs = Array.isArray(form.dirs) ? form.dirs : [];
        var repos = Array.isArray(form.repos) ? form.repos : [];
        var addDir = () => {
          var value = String(form.dirDraft ?? "").trim();
          if (value === "") return;
          // USIM-U2-09：非法路径以前只写进 chips，创建时又被丢掉；这里当场拒绝并说明原因。
          if (!isSafeDirPath(value)) {
            patch({ error: text(t, "panel.new.invalidDir") });
            return;
          }
          if (dirs.includes(value)) {
            patch({ dirDraft: "" });
            return;
          }
          if (dirs.length >= MAX_CONTEXT_DIRS) {
            patch({ error: text(t, "panel.new.contextLimit", { count: MAX_CONTEXT_DIRS }) });
            return;
          }
          patch({ dirs: [...dirs, value], dirDraft: "", error: "" });
        };
        var addRepo = () => {
          var value = String(form.repoDraft ?? "")
            .trim()
            .replace(/^https?:\/\/github\.com\//u, "")
            .replace(/\/+$/u, "");
          if (value === "") return;
          if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(value)) {
            patch({ error: text(t, "panel.new.invalidRepo") });
            return;
          }
          if (repos.includes(value)) {
            patch({ repoDraft: "" });
            return;
          }
          if (repos.length >= MAX_CONTEXT_REPOS) {
            patch({ error: text(t, "panel.new.contextLimit", { count: MAX_CONTEXT_REPOS }) });
            return;
          }
          patch({ repos: [...repos, value], repoDraft: "", error: "" });
        };
        var chips = (/** @type {string[]} */ list, /** @type {string} */ kind) =>
          h(
            "div",
            {
              style: { display: "flex", flexWrap: "wrap", gap: "4px", minWidth: 0 },
              "data-projects-new-context-items": kind,
            },
            list.map((item) =>
              h(
                "span",
                {
                  key: `${kind}:${item}`,
                  style: { ...styles.dirBadge, gap: "4px" },
                  "data-projects-new-context-item": `${kind}:${item}`,
                },
                kind === "dir" ? baseName(item) : item,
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
                      fontSize: "12px",
                    },
                    "aria-label": text(t, "detail.remove"),
                    "data-projects-new-context-remove": `${kind}:${item}`,
                    onClick: () =>
                      patch(
                        kind === "dir"
                          ? { dirs: dirs.filter((/** @type {string} */ dir) => dir !== item) }
                          : { repos: repos.filter((/** @type {string} */ repo) => repo !== item) },
                      ),
                  },
                  "×",
                ),
              ),
            ),
          );
        var title = text(t, "panel.new.title");
        return h(
          "div",
          {
            style: form.open ? styles.backdrop : styles.backdropHidden,
            "data-projects-new-modal": form.open ? "open" : "closed",
            onMouseDown: (/** @type {any} */ event) => {
              if (event.target === event.currentTarget) close();
            },
            onKeyDownCapture: (/** @type {any} */ event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                close();
                return;
              }
              // Tab 环 clamp 在对话框内：50% 遮罩下不能让焦点跑到背景的「彻底删除」上
              if (event.key === "Tab") {
                const dialog = event.currentTarget?.querySelector?.("[data-projects-new-dialog]");
                if (!dialog) return;
                const focusables = [
                  ...dialog.querySelectorAll("button, input, select, textarea, [tabindex]"),
                ].filter((node) => {
                  const element = /** @type {any} */ (node);
                  return element.disabled !== true && element.tabIndex !== -1;
                });
                if (focusables.length === 0) return;
                const firstEl = focusables[0];
                const lastEl = focusables[focusables.length - 1];
                if (event.shiftKey && document.activeElement === firstEl) {
                  event.preventDefault();
                  lastEl.focus();
                } else if (!event.shiftKey && document.activeElement === lastEl) {
                  event.preventDefault();
                  firstEl.focus();
                }
              }
            },
          },
          h(
            "div",
            {
              ...(form.open ? { role: "dialog", "aria-modal": "true" } : { "aria-hidden": "true" }),
              "aria-label": title,
              "aria-labelledby": "",
              "data-projects-new-dialog": "",
              tabIndex: -1,
              style: styles.dialog,
            },
            h(
              "div",
              { style: styles.dialogHead },
              h("span", { style: styles.dialogTitle }, title),
              h(
                "button",
                {
                  type: "button",
                  style: styles.iconButton,
                  "data-projects-new-close": "",
                  "aria-label": text(t, "panel.new.cancel"),
                  onClick: close,
                },
                "✕",
              ),
            ),
            h(
              "div",
              {
                style: {
                  display: form.mode === "" ? "flex" : "none",
                  flexDirection: "column",
                  gap: "8px",
                },
              },
              h(
                "span",
                {
                  style: {
                    ...styles.meta,
                    whiteSpace: "normal",
                    overflow: "visible",
                    lineHeight: 1.5,
                  },
                },
                text(t, "panel.new.description"),
              ),
              h(
                "button",
                {
                  type: "button",
                  "data-projects-new-scratch": "",
                  style: styles.entryCard,
                  onClick: () => patch({ mode: "scratch" }),
                },
                h(
                  "span",
                  { style: styles.entryIcon },
                  h("span", { style: { fontSize: "16px", lineHeight: 1 } }, "+"),
                ),
                h(
                  "span",
                  {
                    style: {
                      minWidth: 0,
                      flex: "1 1 auto",
                      display: "flex",
                      flexDirection: "column",
                      gap: "2px",
                    },
                  },
                  h("span", { style: styles.name }, text(t, "panel.new.scratch")),
                  h("span", { style: styles.meta }, text(t, "panel.new.scratchHint")),
                ),
                h("span", { style: styles.meta }, "›"),
              ),
              h(
                "button",
                {
                  type: "button",
                  "data-projects-new-folder": "",
                  style: styles.entryCard,
                  onClick: () =>
                    patch({
                      mode: "folder",
                      // 宿主目录选择器只对会话/工作区暴露；插件面板没有注册点，
                      // 这里如实降级成手输绝对路径，不伪造系统选择器。
                    }),
                },
                h("span", { style: styles.entryIcon }, uiIcon("folder", "🗂", 16)),
                h(
                  "span",
                  {
                    style: {
                      minWidth: 0,
                      flex: "1 1 auto",
                      display: "flex",
                      flexDirection: "column",
                      gap: "2px",
                    },
                  },
                  h("span", { style: styles.name }, text(t, "panel.new.folder")),
                  h("span", { style: styles.meta }, text(t, "panel.new.folderHint")),
                ),
                h("span", { style: styles.meta }, "›"),
              ),
            ),
            h(
              "div",
              {
                style: {
                  display: form.mode === "" ? "none" : "flex",
                  flexDirection: "column",
                  gap: "8px",
                },
                "data-projects-new-form": form.mode === "" ? undefined : form.mode,
              },
              form.mode === "folder"
                ? h(
                    "span",
                    { style: { ...styles.meta, color: T.accentText } },
                    text(t, "panel.new.folderUnavailable"),
                  )
                : null,
              h(
                "label",
                { style: styles.fieldLabel },
                h("span", { style: styles.meta }, text(t, "panel.new.nameLabel")),
                h("input", {
                  ref: nameRef,
                  style: styles.input,
                  value: nameValue,
                  placeholder: text(t, "panel.new.namePlaceholder"),
                  "data-projects-create-input": "",
                  "data-modal-autofocus": "",
                  onChange: (/** @type {any} */ event) => patch({ name: event.target.value }),
                  onKeyDown: (/** @type {any} */ event) => {
                    // IME 组字中的 Enter 是「上词」，不是提交（复审 A4：其余提交输入框也要守卫）。
                    if (isImeConfirmKey(event)) return;
                    if (event.key === "Enter") submit();
                  },
                }),
              ),
              h(
                "label",
                { style: styles.fieldLabel },
                h("span", { style: styles.meta }, text(t, "panel.new.goalLabel")),
                h("input", {
                  style: styles.input,
                  value: String(form.goal ?? ""),
                  placeholder: text(t, "panel.new.goalPlaceholder"),
                  maxLength: 8000,
                  "data-projects-new-goal": "",
                  onChange: (/** @type {any} */ event) => patch({ goal: event.target.value }),
                }),
                // F39：≤8,000 与字数提示（对齐 Claude 的 `28 / 8,000`）
                h(
                  "span",
                  {
                    style: {
                      ...styles.meta,
                      color:
                        String(form.goal ?? "").length > 8000
                          ? (T.danger ?? T.accentText)
                          : T.faint,
                    },
                    "data-projects-goal-counter": String(String(form.goal ?? "").length),
                  },
                  text(t, "detail.goalCounter", { count: String(form.goal ?? "").length }),
                ),
              ),
              // —— F2 Context 多选：目录 ≤10（逐个 workspaceRoot）+ 仓库 owner/repo ——
              h(
                "div",
                { style: styles.fieldLabel },
                h(
                  "div",
                  { style: { display: "flex", alignItems: "center", gap: "6px" } },
                  h("span", { style: styles.meta }, text(t, "panel.new.contextLabel")),
                  h(
                    "span",
                    {
                      style: { ...styles.meta, marginLeft: "auto" },
                      "data-projects-new-context-count": "",
                    },
                    text(t, "panel.new.contextCount", { dirs: dirs.length, repos: repos.length }),
                  ),
                ),
                chips(dirs, "dir"),
                h(
                  "div",
                  { style: { display: "flex", gap: "6px" } },
                  h("input", {
                    style: styles.input,
                    value: String(form.dirDraft ?? ""),
                    placeholder: text(t, "panel.new.dirPlaceholder"),
                    "data-projects-new-dir": "",
                    onChange: (/** @type {any} */ event) => patch({ dirDraft: event.target.value }),
                    onKeyDown: (/** @type {any} */ event) => {
                      if (isImeConfirmKey(event)) return; // 复审 A4：IME 上词不提交
                      if (event.key === "Enter") {
                        event.preventDefault();
                        addDir();
                      }
                    },
                  }),
                  h(
                    "button",
                    {
                      type: "button",
                      style: styles.secondaryButton,
                      "data-projects-new-dir-add": "",
                      onClick: addDir,
                    },
                    text(t, "panel.new.dirAdd"),
                  ),
                ),
                chips(repos, "repo"),
                h(
                  "div",
                  { style: { display: "flex", gap: "6px" } },
                  h("input", {
                    style: styles.input,
                    value: String(form.repoDraft ?? ""),
                    placeholder: text(t, "panel.new.repoPlaceholder"),
                    "aria-label": text(t, "detail.reposLabel"),
                    "data-projects-new-repo": "",
                    onChange: (/** @type {any} */ event) =>
                      patch({ repoDraft: event.target.value }),
                    onKeyDown: (/** @type {any} */ event) => {
                      if (isImeConfirmKey(event)) return; // 复审 A4：IME 上词不提交
                      if (event.key === "Enter") {
                        event.preventDefault();
                        addRepo();
                      }
                    },
                  }),
                  h(
                    "button",
                    {
                      type: "button",
                      style: styles.secondaryButton,
                      "data-projects-new-repo-add": "",
                      onClick: addRepo,
                    },
                    text(t, "panel.new.repoAdd"),
                  ),
                ),
              ),
              h(
                "label",
                { style: styles.fieldLabel },
                h("span", { style: styles.meta }, text(t, "panel.new.iconLabel")),
                h("input", {
                  style: styles.input,
                  value: String(form.icon ?? ""),
                  placeholder: "🚀",
                  maxLength: 8,
                  "data-projects-new-icon": "",
                  onChange: (/** @type {any} */ event) => patch({ icon: event.target.value }),
                }),
              ),
              h(
                "label",
                { style: styles.fieldLabel },
                h("span", { style: styles.meta }, text(t, "panel.new.instructionsLabel")),
                h("textarea", {
                  style: { ...styles.input, minHeight: "64px", resize: "vertical" },
                  value: String(form.instructions ?? ""),
                  placeholder: text(t, "panel.new.instructionsPlaceholder"),
                  "data-projects-new-instructions": "",
                  onChange: (/** @type {any} */ event) =>
                    patch({ instructions: event.target.value }),
                }),
              ),
              form.error ? h("span", { style: styles.error }, form.error) : null,
              h(
                "div",
                {
                  style: { display: "flex", gap: "8px", alignItems: "center", marginTop: "4px" },
                },
                // 说明放页脚左侧（主行动在右侧）：按 Claude 表单的分工
                h(
                  "span",
                  { style: { ...styles.meta, color: T.accentText, minWidth: 0, flex: "1 1 auto" } },
                  text(t, "panel.new.memoryHint"),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    style: styles.secondaryButton,
                    "data-projects-new-back": "",
                    onClick: () => patch({ mode: "", error: "" }),
                  },
                  text(t, "panel.new.back"),
                ),
                h("span", { style: { flex: "1 1 auto" } }),
                h(
                  "button",
                  {
                    type: "button",
                    style:
                      nameValue.trim() === "" || form.busy
                        ? { ...styles.primaryButton, opacity: 0.5, cursor: "default" }
                        : styles.primaryButton,
                    "data-projects-create": "",
                    "data-projects-create-ready": nameValue.trim() === "" ? "no" : "yes",
                    disabled: nameValue.trim() === "" || form.busy,
                    onClick: submit,
                  },
                  form.busy ? text(t, "panel.new.creating") : text(t, "panel.new.create"),
                ),
              ),
            ),
          ),
        );
      }

      return NewProjectModal;
    };
  },
});
