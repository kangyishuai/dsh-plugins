// @ts-check
// client 半的**记忆面板**（chunk）：碎片列表 + 指令编辑 / 追加 + 索引。
//
// 为什么独立成文件（ADR 0030 Stage 3）：这是 `ProjectDetail`（7,239 行单函数）里第一块被拆出来的视图。
// 它只依赖 props 与少量模块级工具（`styles`/`T`/`text`/`call`），所以按「工厂 + 依赖注入」搬：
// 两个组件由 `deps` 显式构造，`client.js` 侧只留接线与降级（chunk 未到时该面板不渲染）。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.memory.js",
  factory() {
    /**
     * @param {{
     *   h: Function,
     *   useState: Function,
     *   call: Function,
     *   text: (t: any, key: string, params?: Record<string, unknown>) => string,
     *   styles: Record<string, any>,
     *   T: Record<string, any>,
     *   isImeConfirmKey: (event: any, ime?: any) => boolean,
     * }} deps
     * @returns {{ MemoryFragments: Function, MemoryPane: Function }}
     */
    return function createMemoryViews(deps) {
      var h = deps.h;
      var useState = deps.useState;
      var call = deps.call;
      var text = deps.text;
      var styles = deps.styles;
      var T = deps.T;
      var isImeConfirmKey = deps.isImeConfirmKey;

      /** @param {any} props */
      function MemoryFragments(props) {
        var api = props.api;
        var t = props.t;
        var projectId = props.projectId;
        var content = props.content || {};
        var fragments = Array.isArray(content.fragments) ? content.fragments : [];
        var entries = Array.isArray(content.entries) ? content.entries : [];
        var st = useState({ title: "", text: "", message: "", preview: "", busy: "" });
        var view = st[0];
        var setView = st[1];
        var reload = props.onChanged;
        var patch = (/** @type {any} */ next) => {
          setView((/** @type {any} */ prev) => ({ ...prev, ...next }));
        };
        var fail = (/** @type {any} */ error) => {
          patch({ message: String(error?.message ? error.message : error).slice(0, 160) });
        };
        var add = () => {
          call(api.ctx, "addMemoryFragment", {
            projectId: projectId,
            title: view.title,
            text: view.text,
          }).then((/** @type {any} */ result) => {
            patch({
              title: "",
              text: "",
              message: text(t, "b3.fragAdded", { slug: String(result?.slug || "") }),
            });
            if (typeof reload === "function") reload();
          }, fail);
        };
        var forget = (/** @type {string} */ kind, /** @type {string} */ id) => {
          call(api.ctx, "forgetMemory", { projectId: projectId, kind: kind, id: id }).then(() => {
            patch({ message: text(t, "b3.actionDone"), preview: "" });
            if (typeof reload === "function") reload();
          }, fail);
        };
        var preview = (/** @type {string} */ slug) => {
          call(api.ctx, "readMemoryFragment", { projectId: projectId, slug: slug }).then(
            (/** @type {any} */ result) => {
              patch({ preview: String(result?.text || "") });
            },
            fail,
          );
        };
        return h(
          "div",
          {
            style: { display: "flex", flexDirection: "column", gap: "6px", margin: "10px 0 14px" },
            "data-projects-fragments": "",
          },
          h(
            "div",
            { style: { display: "flex", gap: "8px", alignItems: "center" } },
            h("h3", { style: styles.name }, text(t, "detail.fragmentsTitle")),
            h(
              "span",
              { style: { ...styles.meta, color: T.faint }, "data-projects-frag-count": "" },
              text(t, "b3.fragLimit", { count: fragments.length, limit: 100 }),
            ),
          ),
          h("input", {
            style: styles.input,
            value: view.title,
            placeholder: text(t, "b3.fragTitlePh"),
            "data-projects-frag-title": "",
            onChange: (/** @type {any} */ event) => {
              patch({ title: event.target.value });
            },
          }),
          h("textarea", {
            style: { ...styles.input, minHeight: "64px", fontFamily: "inherit" },
            value: view.text,
            placeholder: text(t, "b3.fragTextPh"),
            "data-projects-frag-text": "",
            onChange: (/** @type {any} */ event) => {
              patch({ text: event.target.value });
            },
          }),
          h(
            "div",
            { style: { display: "flex", gap: "8px", alignItems: "center" } },
            h(
              "button",
              { type: "button", style: styles.button, "data-projects-frag-add": "", onClick: add },
              text(t, "b3.fragAdd"),
            ),
            view.message !== ""
              ? h("span", { style: styles.meta, "data-projects-frag-message": "" }, view.message)
              : null,
          ),
          fragments.length === 0
            ? h(
                "span",
                { style: styles.meta, "data-projects-frag-empty": "" },
                text(t, "b3.fragEmpty"),
              )
            : fragments.map((/** @type {any} */ fragment) =>
                h(
                  "div",
                  {
                    key: fragment.slug,
                    style: {
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                      minWidth: 0,
                      flexWrap: "wrap",
                    },
                    "data-projects-frag": fragment.slug,
                  },
                  h(
                    "span",
                    { style: { ...styles.meta, minWidth: 0 }, title: fragment.slug },
                    fragment.title || fragment.slug,
                  ),
                  h(
                    "span",
                    { style: { ...styles.meta, color: T.faint } },
                    text(t, "memory.chars", { count: String(fragment.chars) }),
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      style: styles.secondaryButton,
                      "data-projects-frag-preview": fragment.slug,
                      onClick: () => {
                        preview(String(fragment.slug));
                      },
                    },
                    text(t, "b3.fragPreview"),
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      style: styles.secondaryButton,
                      "data-projects-frag-forget": fragment.slug,
                      onClick: () => {
                        forget("fragment", String(fragment.slug));
                      },
                    },
                    text(t, "b3.fragForget"),
                  ),
                ),
              ),
          view.preview !== ""
            ? h(
                "pre",
                {
                  style: {
                    ...styles.meta,
                    whiteSpace: "pre-wrap",
                    maxHeight: "180px",
                    overflow: "auto",
                  },
                  "data-projects-frag-preview-text": "",
                },
                view.preview,
              )
            : null,
          h("h4", { style: { ...styles.name, margin: "6px 0 0" } }, text(t, "b3.entriesTitle")),
          entries.length === 0
            ? h(
                "span",
                { style: styles.meta, "data-projects-entry-empty": "" },
                text(t, "b3.entriesEmpty"),
              )
            : entries.map((/** @type {any} */ entry) =>
                h(
                  "div",
                  {
                    key: entry.id,
                    style: { display: "flex", gap: "6px", alignItems: "center", minWidth: 0 },
                    "data-projects-entry": entry.id,
                  },
                  h(
                    "span",
                    {
                      style: {
                        ...styles.meta,
                        minWidth: 0,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      },
                    },
                    String(entry.text || "").slice(0, 90),
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      style: styles.secondaryButton,
                      "data-projects-entry-forget": entry.id,
                      onClick: () => {
                        forget("entry", String(entry.id));
                      },
                    },
                    text(t, "b3.entryForget"),
                  ),
                ),
              ),
        );
      }

      /**
       * 记忆面板（项目设置 › 记忆）：碎片列表 + 指令编辑 + 追加入口 + 索引。
       * 依赖全部经 props 传入；模块级工具（styles/text/isImeConfirmKey）来自工厂 deps。
       * @param {any} props
       */
      function MemoryPane(props) {
        var api = props.api;
        var t = props.t;
        var projectId = props.projectId;
        var content = props.content || {};
        var mem = props.mem;
        var setMem = props.setMem;
        var load = props.load;
        var saveInstructions = props.saveInstructions;
        var appendMemoryLine = props.appendMemoryLine;
        return h(
          "div",
          { "data-projects-memory": "" },
          // F37：碎片列表 + 索引条目（新增 / 预览 / 逐条忘掉）
          h(MemoryFragments, {
            api: api,
            t: t,
            projectId: projectId,
            content: content,
            onChanged: load,
          }),
          h("h3", { style: styles.name }, text(t, "detail.instructions")),
          // 走查发现这一页只读：用户看得到规则却写不进去。加编辑与追加两个入口。
          mem.editing
            ? h("textarea", {
                style: { ...styles.input, minHeight: "140px", fontFamily: "inherit" },
                value: mem.draft,
                placeholder: text(t, "detail.memoryAppendPlaceholder"),
                "data-projects-memory-editor": "",
                onChange: (/** @type {any} */ event) =>
                  setMem((/** @type {any} */ prev) => ({ ...prev, draft: event.target.value })),
              })
            : h(
                "pre",
                {
                  style: { ...styles.meta, whiteSpace: "pre-wrap", margin: "4px 0 12px" },
                  "data-projects-instructions-full": "",
                },
                content.instructions || text(t, "detail.emptyFile"),
              ),
          h(
            "div",
            { style: { display: "flex", gap: "8px", alignItems: "center", margin: "0 0 12px" } },
            h(
              "button",
              {
                type: "button",
                style: styles.button,
                "data-projects-memory-edit": "",
                onClick: () =>
                  setMem((/** @type {any} */ prev) => ({
                    ...prev,
                    editing: !prev.editing,
                    draft: prev.editing ? prev.draft : String(content.instructions ?? ""),
                    message: "",
                  })),
              },
              mem.editing ? text(t, "detail.cancel") : text(t, "detail.memoryEdit"),
            ),
            mem.editing
              ? h(
                  "button",
                  {
                    type: "button",
                    style: styles.button,
                    "data-projects-memory-save": "",
                    onClick: saveInstructions,
                    disabled: mem.busy,
                  },
                  mem.busy ? text(t, "detail.memorySaving") : text(t, "detail.memorySave"),
                )
              : null,
          ),
          h(
            "div",
            { style: { display: "flex", gap: "8px", margin: "0 0 12px" } },
            h("input", {
              style: styles.input,
              value: mem.append,
              placeholder: text(t, "detail.memoryAppendPlaceholder"),
              "data-projects-memory-append-input": "",
              onChange: (/** @type {any} */ event) =>
                setMem((/** @type {any} */ prev) => ({ ...prev, append: event.target.value })),
              onKeyDown: (/** @type {any} */ event) => {
                if (isImeConfirmKey(event)) return; // 复审 A4：IME 上词不追加
                if (event.key === "Enter") appendMemoryLine();
              },
            }),
            h(
              "button",
              {
                type: "button",
                style: styles.button,
                "data-projects-memory-append": "",
                onClick: appendMemoryLine,
              },
              text(t, "detail.memoryAppend"),
            ),
          ),
          mem.message !== ""
            ? h("div", { style: styles.meta, "data-projects-memory-result": "" }, mem.message)
            : null,
          h("h3", { style: styles.name }, text(t, "detail.memoryIndex")),
          h(
            "pre",
            {
              style: { ...styles.meta, whiteSpace: "pre-wrap", margin: "4px 0" },
              "data-projects-memory-index": "",
            },
            content.memoryIndex || text(t, "detail.emptyFile"),
          ),
        );
      }

      return { MemoryFragments, MemoryPane };
    };
  },
});
