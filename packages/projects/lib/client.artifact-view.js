// @ts-check
// client 半的**产物内容查看器**（chunk）：Markdown 块解析 / 块渲染 / 产物缩略卡 / 进度环。
//
// 为什么独立成文件（ADR 0030 Stage 4j）：M4 是 `client.js` 里最后一块「与详情页状态无关的纯渲染」
// （约 470 行）。搬法与其他 chunk 相同：注册 id → factory(deps) 返回函数表 → 主文件惰性代理，
// chunk 到达后由 `markChunkReady()` 触发一次重渲染（未就绪时返回安全空值）。
//
// 依赖只有四个模块级工具（`h` / 主题 `T` / `styles` / `formatWhen`）；`artifactCardFor` 的 `t`
// 由调用方按次传入（与主文件签名一致）。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.artifact-view.js",
  factory() {
    /**
     * @param {Record<string, any>} deps
     * @returns {{ parseArtifactBlocks: Function, renderArtifactBlocks: Function, artifactCardFor: Function, stepRing: Function }}
     */
    return function createArtifactView(deps) {
      var h = deps.h;
      var T = deps.T;
      var styles = deps.styles;
      var formatWhen = deps.formatWhen;
      var text = deps.text;
      var inlineRowGap4 = deps.inlineRowGap4;
      var uiIcon = deps.uiIcon;

      /**
       * 极简 Markdown 块解析（与 lib/artifact-render.js 同语义，客户端是 classic script
       * 不能 import，所以这里有一份精简副本；两边都有单测/真机兜着，改动要同步）。
       * @param {string} text
       * @returns {any[]}
       */
      function parseArtifactBlocks(text) {
        var lines = String(text || "")
          .replace(/\r\n?/g, "\n")
          .split("\n");
        var blocks = [];
        /** @type {string[]} */
        var para = [];
        /** @type {any[]} */
        var list = [];
        /** @type {string[]|null} */
        var code = null;
        var flushPara = () => {
          if (para.length) blocks.push({ type: "paragraph", text: para.join(" ") });
          para = [];
        };
        var flushList = () => {
          if (list.length) blocks.push({ type: "list", items: list });
          list = [];
        };
        for (let i = 0; i < lines.length; i += 1) {
          const raw = lines[i];
          const line = raw.trim();
          if (line.indexOf("```") === 0) {
            if (code !== null) {
              blocks.push({ type: "code", text: code.join("\n") });
              code = null;
            } else {
              flushPara();
              flushList();
              code = [];
            }
            continue;
          }
          if (code !== null) {
            code.push(raw);
            continue;
          }
          const h = /^(#{1,6})\s+(.*)/.exec(line);
          if (h) {
            flushPara();
            flushList();
            blocks.push({ type: "heading", level: h[1].length, text: h[2].trim() });
            continue;
          }
          if (
            line.charAt(0) === "|" &&
            i + 1 < lines.length &&
            /^[\s:|-]+$/.test(lines[i + 1].trim()) &&
            lines[i + 1].indexOf("---") >= 0
          ) {
            flushPara();
            flushList();
            const cells = (/** @type {string} */ row) =>
              row
                .trim()
                .replace(/^\|/u, "")
                .replace(/\|$/u, "")
                .split("|")
                .map((c) => c.trim());
            const header = cells(line);
            const rows = [];
            i += 2;
            while (i < lines.length && lines[i].trim().charAt(0) === "|") {
              rows.push(cells(lines[i]));
              i += 1;
            }
            i -= 1;
            blocks.push({ type: "table", header: header, rows: rows });
            continue;
          }
          const check = /^-\s*\[(x|X| )\]\s*(.*)/.exec(line);
          if (check) {
            flushPara();
            list.push({ text: check[2].trim(), checked: check[1] !== " " });
            continue;
          }
          const bullet = /^-\s+(.*)/.exec(line);
          if (bullet) {
            flushPara();
            list.push({ text: bullet[1].trim(), checked: false });
            continue;
          }
          if (line === "") {
            flushPara();
            flushList();
            continue;
          }
          flushList();
          para.push(line);
        }
        flushPara();
        flushList();
        if (code?.length) blocks.push({ type: "code", text: code.join("\n") });
        return blocks;
      }

      /**
       * 把解析后的块渲染成界面：标题 / 段落 / 勾选清单 / 表格 / 代码。
       * @param {any[]} blocks
       */
      function renderArtifactBlocks(blocks) {
        return h(
          "div",
          {
            style: { display: "flex", flexDirection: "column", gap: "8px" },
            "data-projects-artifact-body": "",
          },
          (blocks || []).map((block, index) => {
            const key = String(index);
            if (block.type === "heading") {
              const size = block.level <= 1 ? "18px" : block.level === 2 ? "16px" : "14px";
              return h(
                "span",
                { key, style: { fontSize: size, fontWeight: 600, color: T.text } },
                String(block.text || ""),
              );
            }
            if (block.type === "paragraph") {
              return h(
                "span",
                { key, style: { ...styles.meta, lineHeight: "1.6", whiteSpace: "pre-wrap" } },
                String(block.text || ""),
              );
            }
            if (block.type === "list") {
              return h(
                "div",
                { key, style: { display: "flex", flexDirection: "column", gap: "2px" } },
                (block.items || []).map(
                  (/** @type {any} */ item, /** @type {number} */ itemIndex) =>
                    h(
                      "span",
                      { key: String(itemIndex), style: { ...styles.meta, lineHeight: "1.5" } },
                      `${item.checked ? "✓" : "○"} ${String(item.text || "")}`,
                    ),
                ),
              );
            }
            if (block.type === "table") {
              return h(
                "div",
                { key, "data-projects-artifact-table": "", style: { overflowX: "auto" } },
                h(
                  "table",
                  { style: { borderCollapse: "collapse", fontSize: "12px" } },
                  h(
                    "thead",
                    null,
                    h(
                      "tr",
                      null,
                      (block.header || []).map(
                        (/** @type {any} */ cell, /** @type {number} */ cellIndex) =>
                          h(
                            "th",
                            {
                              key: String(cellIndex),
                              style: {
                                textAlign: "left",
                                padding: "3px 8px",
                                borderBottom: `1px solid ${T.borderSoft}`,
                                color: T.dim,
                                fontWeight: 600,
                              },
                            },
                            String(cell || ""),
                          ),
                      ),
                    ),
                  ),
                  h(
                    "tbody",
                    null,
                    (block.rows || []).map(
                      (/** @type {any} */ row, /** @type {number} */ rowIndex) =>
                        h(
                          "tr",
                          { key: String(rowIndex) },
                          (row || []).map(
                            (/** @type {any} */ cell, /** @type {number} */ cellIndex) =>
                              h(
                                "td",
                                {
                                  key: String(cellIndex),
                                  style: {
                                    padding: "3px 8px",
                                    borderBottom: `1px solid ${T.borderSoft}`,
                                    color: T.text,
                                  },
                                },
                                String(cell || ""),
                              ),
                          ),
                        ),
                    ),
                  ),
                ),
              );
            }
            return h(
              "pre",
              {
                key,
                style: {
                  ...styles.meta,
                  whiteSpace: "pre-wrap",
                  fontFamily: "ui-monospace, monospace",
                  background: T.bg,
                  padding: "6px 8px",
                  borderRadius: "6px",
                },
              },
              String(block.text || ""),
            );
          }),
        );
      }

      /**
       * @param {any} t
       * @param {any} item
       * @param {boolean} available
       * @param {string} keyPrefix
       * @param {(item: any) => void} [onOpen]
       */
      function artifactCardFor(t, item, available, keyPrefix, onOpen) {
        var id = String(item?.id ?? "");
        var kind = String(item?.kind ?? "html");
        var known = ["html", "markdown", "json", "csv", "image"];
        var kindLabel = known.indexOf(kind) >= 0 ? text(t, `library.kind.${kind}`) : kind;
        var version = Number(item?.version ?? 1);
        var when = formatWhen(t, item?.updatedAt ?? item?.at);
        var source = item?.source ?? null;
        // 封面：优先用 artifacts 服务给的真实封面地址；旧宿主没透传时按路由约定兜底拼一个
        // （GET /artifacts/<id>/cover.svg，重名/中文 id 都已 URL 编码）。
        var coverUrl = String(item?.coverUrl ?? "");
        if (coverUrl === "" && id !== "") {
          coverUrl = `/artifacts/${encodeURIComponent(id)}/cover.svg`;
        }
        var provenance = source?.sessionId ? String(source.sessionId).slice(0, 8) : "";
        return h(
          "div",
          {
            key: `${keyPrefix}${id}`,
            style: {
              display: "flex",
              gap: "8px",
              alignItems: "flex-start",
              border: `1px solid ${T.borderSoft}`,
              borderRadius: "10px",
              padding: "8px 10px",
              background: T.panel,
              minWidth: 0,
            },
            "data-projects-artifact-card": id,
            "data-projects-artifact-kind": kind,
            "data-projects-artifact-version": String(version),
            "data-projects-artifact-available": available === true ? "true" : "false",
            "data-projects-artifact-time": when || "",
          },
          h(
            "span",
            {
              style: {
                position: "relative",
                width: "38px",
                height: "44px",
                flex: "0 0 38px",
                borderRadius: "6px",
                border: `1px solid ${T.borderSoft}`,
                background: T.card,
                display: "flex",
                flexDirection: "column",
                gap: "3px",
                padding: "7px 6px",
                overflow: "hidden",
              },
              "data-projects-artifact-cover": "",
              title: kindLabel,
            },
            coverUrl !== ""
              ? h("img", {
                  src: coverUrl,
                  alt: "",
                  style: {
                    position: "absolute",
                    inset: 0,
                    width: "100%",
                    height: "100%",
                    objectFit: "cover",
                  },
                  "data-projects-artifact-cover-img": id,
                })
              : // 没有封面时回退成迷你文档预览（三行灰线）
                h(
                  "span",
                  {
                    style: {
                      display: "flex",
                      flexDirection: "column",
                      gap: "3px",
                      position: "absolute",
                      inset: "7px 6px",
                    },
                  },
                  h("span", {
                    style: {
                      height: "2px",
                      borderRadius: "1px",
                      background: T.border,
                      width: "100%",
                    },
                  }),
                  h("span", {
                    style: {
                      height: "2px",
                      borderRadius: "1px",
                      background: T.borderSoft,
                      width: "70%",
                    },
                  }),
                  h("span", {
                    style: {
                      height: "2px",
                      borderRadius: "1px",
                      background: T.borderSoft,
                      width: "85%",
                    },
                  }),
                ),
          ),
          h(
            "div",
            { style: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 } },
            h(
              "span",
              {
                style: {
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  minWidth: 0,
                },
              },
              h(
                "span",
                {
                  style: {
                    ...styles.name,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    minWidth: 0,
                    flex: "1 1 auto",
                  },
                  title: String(item?.title || id),
                },
                String(item?.title || id),
              ),
              h(
                "span",
                {
                  style: {
                    ...inlineRowGap4,
                    color: T.faint,
                    fontSize: "11px",
                    flex: "none",
                  },
                },
                h(
                  "button",
                  {
                    type: "button",
                    style: { ...styles.iconButton, padding: "0 2px", color: T.faint },
                    "data-projects-artifact-pin": id,
                    title: text(t, "library.artifactPinHint"),
                    disabled: true,
                  },
                  uiIcon("pin", "📌", 12),
                ),
                h(
                  "span",
                  { "data-projects-artifact-menu": id, title: text(t, "library.artifactMenuHint") },
                  "⋯",
                ),
              ),
            ),
            h(
              "span",
              { style: { ...styles.meta, fontVariantNumeric: "tabular-nums" } },
              text(t, when === "" ? "library.artifactMetaNoTime" : "library.artifactMeta", {
                kind: kindLabel,
                version: version,
                when: when,
              }),
            ),
            provenance !== "" || source?.toolCallId
              ? h(
                  "span",
                  { style: { ...styles.meta, color: T.faint } },
                  text(t, "library.provenance", {
                    session: provenance || "—",
                    call: source?.toolCallId ? String(source.toolCallId).slice(0, 8) : "—",
                  }),
                )
              : null,
            typeof onOpen === "function" && ["markdown", "json", "csv"].indexOf(kind) >= 0
              ? h(
                  "button",
                  {
                    type: "button",
                    style: {
                      ...styles.secondaryButton,
                      padding: "1px 8px",
                      fontSize: "11px",
                      alignSelf: "flex-start",
                    },
                    "data-projects-artifact-view": id,
                    onClick: (/** @type {any} */ event) => {
                      if (event?.stopPropagation) event.stopPropagation();
                      onOpen(item);
                    },
                  },
                  text(t, "artifacts.viewerOpen"),
                )
              : null,
          ),
        );
      }

      /** 进度小圆环（SVG 环形 done/total）。纯渲染，P7 第一个试点：先提无状态块、用快照证明结构没变。没有 todo 时调用方**不传**进来——不画 0/0 的空环（没有数据就说没有）。 @param {number} done @param {number} total @returns {any} */
      function stepRing(done, total) {
        const size = 18;
        const stroke = 2;
        const radius = (size - stroke) / 2;
        const circumference = 2 * Math.PI * radius;
        const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
        return h(
          "svg",
          {
            width: size,
            height: size,
            viewBox: `0 0 ${size} ${size}`,
            style: { display: "block" },
            "data-projects-step-ring": `${done}/${total}`,
            "aria-hidden": "true",
          },
          h("circle", {
            cx: size / 2,
            cy: size / 2,
            r: radius,
            fill: "none",
            stroke: T.border,
            strokeWidth: stroke,
          }),
          h("circle", {
            cx: size / 2,
            cy: size / 2,
            r: radius,
            fill: "none",
            stroke: T.accentText,
            strokeWidth: stroke,
            strokeLinecap: "round",
            strokeDasharray: `${(circumference * ratio).toFixed(2)} ${circumference.toFixed(2)}`,
            transform: `rotate(-90 ${size / 2} ${size / 2})`,
          }),
        );
      }

      return {
        parseArtifactBlocks: parseArtifactBlocks,
        renderArtifactBlocks: renderArtifactBlocks,
        artifactCardFor: artifactCardFor,
        stepRing: stepRing,
      };
    };
  },
});
