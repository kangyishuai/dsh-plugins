// @ts-check
// client 半：两个挂点
//   1) `tool.call.toolview` 的 keyed 行（按 wire 名 `artifact`）：一行摘要 + 「打开预览」；
//   2) 右栏页签类型 `artifact`：库视图（可按 projectId 过滤）+ 预览视图，轮询宿主 `artifacts/latest`。
//
// 关键机制：
//   - 时间线只放摘要行，不试图改写已渲染的工具行；
//   - 预览在右栏面板里原地刷新（html 用同一个 iframe 换 srcDoc；文本用 <pre>；图片用 <img>）；
//   - 旧行与最新行都指向**同一个 artifact 的最新版本**（面板永远读 latest）；
//   - 0.2 起库视图是"列表 + 缩略图"，并接受 `{ projectId }` 参数：项目页可以打开"本项目产物"，
//     不再只有全局封面网格。搜索/类型过滤走宿主过滤（不是前端假过滤）。
//
// 宿主没有兜底 CSP：隔离由两层自己焊——iframe `sandbox=""`（不含 `allow-scripts` /
// `allow-same-origin` 的不透明源，脚本不执行）+ 渲染前注入的文档级 CSP（自动请求/导航被拦；
// 用户点 `<a href>` 只会在预览 iframe 内自导航，碰不到宿主页面）。

window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-artifacts",
  factory(require) {
    const module = { exports: /** @type {any} */ ({}) };
    const exports = module.exports;
    const React = require("react");
    const h = React.createElement;

    const PLUGIN_ID = "@kangyishuai/dsh-artifacts";
    /** 界面文案的 locale 命名空间（`ctx.locale.register(NS, { zh, en })`）。 */
    const NS = "artifacts";
    const TAB_KIND = "artifact";
    const POLL_MS = 1000;
    const KINDS = ["html", "markdown", "json", "csv", "image"];

    /** 会话内最近打开的 artifact id：刷新/重启后恢复的页签没有 params，靠它回退（localStorage）。 */
    const RECENT_KEY = "dsh-artifacts:last-id:v1";

    /**
     * @param {any} value
     * @param {number} [depth]
     * @returns {string[]}
     */
    function collectStrings(value, depth = 0) {
      if (depth > 6 || value === null || value === undefined) return [];
      if (typeof value === "string") return [value];
      if (Array.isArray(value)) return value.flatMap((item) => collectStrings(item, depth + 1));
      if (typeof value === "object") {
        const out = [];
        for (const item of Object.values(value)) out.push(...collectStrings(item, depth + 1));
        return out;
      }
      return [];
    }

    /**
     * 从工具结果文本里认领 artifact id：结果文本第一行是
     * `artifact <id> · <title> · vN · B · kind`（`lib/tool.js` 的 renderToolOutput）。
     *
     * id 由 `slugify` 生成、**刻意保留中文**（`q3-报告-2026`），所以不能用 ASCII 正则
     * （AUD-ARTIFACTS-01：历史 14/14 个真实产物都解析失败）。这里按「行首 `artifact ` 到
     * ` · `」切片，再做一次 id 边界校验：生成侧保证 id 不含空白与路径分隔符、不以点开头。
     * @param {string} text
     * @returns {string | undefined}
     */
    function pickIdFromText(text) {
      for (const rawLine of String(text ?? "").split("\n")) {
        const line = rawLine.trim();
        // `(.+?)` 惰性匹配到第一个 ` · `：id 里若出现 `·`（无空格）也不会截错。
        const match = /^artifact (.+?) · /u.exec(line);
        if (match === null) continue;
        const id = match[1];
        // 与 store.js 的 id 生成/校验同源的保守边界：非空、无空白、无路径分隔符、不以点开头。
        if (id === "" || id.startsWith(".") || /[\s/\\]/u.test(id)) return undefined;
        return id;
      }
      return undefined;
    }

    /**
     * 从工具行的内容里认领 artifact id；认不出返回 undefined，由调用方回退到"最近一个 artifact"。
     * 优先只扫 result 的 content（argsRaw 里嵌着正文，正文里写 `artifact xx ·` 不应劫持本行）。
     * @param {any} props
     * @returns {string | undefined}
     */
    function pickId(props) {
      const block = props?.block;
      /** @type {any[] | undefined} */
      const content = Array.isArray(block?.content) ? block.content : undefined;
      const text =
        content === undefined
          ? collectStrings(block).join("\n")
          : content.map((item) => (typeof item?.text === "string" ? item.text : "")).join("\n");
      return pickIdFromText(text);
    }

    /**
     * 这次工具调用的 action（publish/append/list/read）。
     * 宿主在 start 阶段只给 `argsRaw`，result 阶段给 `call.argsRaw`（回填的 tool/call）。
     * 用轻量正则只取 `action` 字段：publish/append 的 argsRaw 可达 ~2 MiB（正文就在里面），
     * 行渲染阶段没必要整体 JSON.parse；解析失败也不抛。
     * @param {any} props
     * @returns {string | undefined}
     */
    function actionOf(props) {
      const block = props?.block;
      const raw =
        typeof block?.call?.argsRaw === "string"
          ? block.call.argsRaw
          : typeof block?.argsRaw === "string"
            ? block.argsRaw
            : "";
      const match = /"action"\s*:\s*"([a-z]+)"/u.exec(raw);
      return match === null ? undefined : match[1];
    }

    /**
     * list/read 的完整参数（只在要展示 id/version 时解析；这两类的 args 很小）。
     * @param {any} props
     * @returns {any}
     */
    function argsOf(props) {
      const block = props?.block;
      const raw =
        typeof block?.call?.argsRaw === "string"
          ? block.call.argsRaw
          : typeof block?.argsRaw === "string"
            ? block.argsRaw
            : "";
      if (raw === "") return undefined;
      try {
        return JSON.parse(raw);
      } catch {
        return undefined;
      }
    }

    /**
     * list/read 不是"写"：它们没有"打开这个产物"的语义，但**必须仍然渲染一行**。
     * 宿主 `tool.call.toolview` 是 keyed replacement point——组件返回 null 会让整张卡消失
     * （宿主 fallback 只在这个 key **没有**注册 entry 时生效），这两类调用（含失败信封）
     * 就会在时间线里完全不可见（复审 B2）。
     * @param {string | undefined} action
     * @returns {boolean}
     */
    function isInfoAction(action) {
      return action === "list" || action === "read";
    }

    /**
     * list/read 的中性行内容：`Artifact 列表 · 3 项` / `Artifact 读取 · <id> [vN]` /
     * `Artifact 列表失败 · <message>`。不拉 RPC、不给预览按钮（复审 B2）。
     * @param {any} props
     * @param {"list" | "read"} action
     * @param {(key: string, params?: Record<string, unknown>) => string} [t]
     * @returns {{ label: string, detail: string, error: string }}
     */
    function infoRowOf(props, action, t = tOf(props)) {
      const block = props?.block;
      /** @type {any[]} */
      const content = Array.isArray(block?.content) ? block.content : [];
      const text = content
        .map((item) => (typeof item?.text === "string" ? item.text : ""))
        .join("\n")
        .trim();
      // 工具失败走 `{ok:false}` 正常结果（不一定置 isError），正文首行是 `artifact failed: …`。
      const failure = /^artifact failed:\s*(.+)$/u.exec(text);
      const isError = block?.isError === true || failure !== null;
      const label = action === "list" ? t("row.list") : t("row.read");
      if (isError) {
        const message = failure === null ? "" : String(failure[1]).trim().split("\n")[0];
        return {
          label,
          detail: "",
          error:
            message === ""
              ? t("row.failed")
              : t("row.failedWith", { message: message.slice(0, 120) }),
        };
      }
      /** @type {string} */
      let detail = "";
      if (action === "read") {
        const args = argsOf(props);
        const id = typeof args?.id === "string" ? args.id : "";
        const version = typeof args?.version === "number" ? args.version : undefined;
        if (id !== "") detail = version === undefined ? id : `${id} v${version}`;
      } else {
        const count = /^(\d+) artifact\(s\)/u.exec(text);
        if (count !== null) detail = t("row.items", { count: count[1] });
        else if (/^No artifacts yet\./u.test(text)) detail = t("row.none");
      }
      return { label, detail, error: "" };
    }

    /**
     * 面板 iframe 的文档级 CSP（AUD-ARTIFACTS-03）。srcDoc 不继承宿主文档 CSP；脚本另有
     * **sandbox（无 allow-scripts）** 兜底，这里是第二道闸，不是唯一防线。
     * 与只读路由同口径（路由的 `frame-ancestors` 在 meta 里无效，面板本身就在 sandbox iframe 里）：
     *   - `default-src 'none'` + 显式 `script-src 'none'`：禁止脚本与外连；
     *   - `style-src 'unsafe-inline'` / `img-src data: blob:` / `font-src data:`：保留自包含页面的样式与图片；
     *   - `base-uri 'none'`：禁止 `<base href>` 改写相对链接/导航（default-src **不**覆盖 base-uri）；
     *   - `form-action 'none'`：表单提交同样掐掉（sandbox 也挡，双保险）。
     */
    const PANEL_CSP = [
      "default-src 'none'",
      "script-src 'none'",
      "style-src 'unsafe-inline'",
      "img-src data: blob:",
      "font-src data:",
      "base-uri 'none'",
      "form-action 'none'",
    ].join("; ");
    const PANEL_CSP_META = `<meta http-equiv="Content-Security-Policy" content="${PANEL_CSP}">`;

    /**
     * 把 CSP meta 放到**任何不可信字节之前**（复审 B1）：DOCTYPE 之后（有的话），否则文档开头
     * （只跳过 BOM/前导空白）。不要"找 `<head>` 再插"——产物只要在注释/属性值/脚本字符串里
     * 更早写一个 `<head`，meta 就会落进无效位置、策略完全不生效。
     *
     * **始终注入**：多份 CSP 是"同时强制"（取交集），作者自己写宽松 CSP 也绕不过。
     * @param {string} html
     * @returns {string}
     */
    function withPanelCsp(html) {
      const source = typeof html === "string" ? html : "";
      const doctype = /^(?:\uFEFF)?\s*<!doctype[^>]*>/iu.exec(source);
      const at = doctype === null ? (source.startsWith("\uFEFF") ? 1 : 0) : doctype[0].length;
      return `${source.slice(0, at)}${PANEL_CSP_META}${source.slice(at)}`;
    }

    /**
     * html 预览 iframe 的属性（抽出来是为了单测能直接断言 srcDoc/CSP/sandbox）。
     * `sandbox: ""` = 完全沙箱（不含 `allow-scripts` / `allow-same-origin`）：不透明源、
     * 脚本不执行，样式与图片不受影响。这是 AUD-ARTIFACTS-03 的硬保证，CSP meta 只是第二道闸。
     * @param {string} id
     * @param {string} title
     * @param {string} html
     * @returns {Record<string, any>}
     */
    function htmlFrameProps(id, title, html) {
      return {
        "data-dsh-artifact-frame": id,
        title: title || id,
        sandbox: "",
        srcDoc: withPanelCsp(html),
        style: { flex: 1, width: "100%", border: "0", background: "#fff", minHeight: 0 },
      };
    }

    /** UI 文案字典（键名「区域.用途」；zh/en 键集一致，由 test/client.test.js 断言）。 */
    const ZH = {
      "library.all": "全部工件",
      "library.project": "项目产物 · {id}",
      "library.summary": "{count} 条 · {bytes}",
      "library.searchPlaceholder": "按标题搜索",
      "library.searchAria": "按标题搜索工件",
      "library.kindAll": "全部",
      "library.kindAllAria": "显示全部类型",
      "library.kindOnly": "只看 {kind} 类型",
      "library.refresh": "刷新",
      "library.empty": "还没有工件。",
      "library.emptyProject": "这个项目还没有产物。",
      "library.emptyHint":
        "工件是 AI 发布、可在右栏预览的文件（html / markdown / json / csv / 图片）：让 AI 用 artifact 工具发布一个试试。",
      "library.emptyHintProject": "让 AI 在这个项目里用 artifact 工具发布一个，就会出现在这里。",
      "library.loadError": "读不到工件列表",
      "library.hasMore": "只显示前 {count} 条，还有更多（用搜索/类型筛选缩小范围）",
      "library.back": "返回工件库",
      "library.download": "下载",
      "library.openExternal": "浏览器打开",
      "row.artifact": "Artifact",
      "row.unknownId": "（未识别 id）",
      "row.latest": "最新 v{version}",
      "row.open": "打开预览",
      "row.list": "列表",
      "row.read": "读取",
      "row.failed": "失败",
      "row.failedWith": "失败 · {message}",
      "row.items": "{count} 项",
      "row.none": "0 项",
      "trash.title": "回收站",
      "trash.open": "回收站",
      "trash.loadError": "读不到回收站",
      "trash.empty": "回收站是空的",
      "trash.restore": "恢复",
      "trash.restored": "已恢复 {count} 项",
      "trash.restoreFailed": "恢复失败",
      "trash.purge": "清空回收站",
      "trash.purgeConfirm": "确认彻底删除",
      "trash.purgePreview": "将彻底删除 {count} 项（{bytes}），不可恢复；再点一次确认",
      "trash.purgeNoPreview": "无法统计影响面",
      "trash.purged": "已清空 {count} 项",
      "trash.purgeFailed": "清空失败",
      "panel.diff": "比较",
      "panel.diffTitle": "与上一版比较",
      "panel.diffHeading": "版本比较",
      "panel.notes": "批注",
      "panel.share": "分享",
      "panel.shareTitle": "导出加密分享文件",
      "panel.shareHeading": "加密分享",
      "panel.close": "关闭",
      "panel.busy": "处理中…",
      "panel.loadFailed": "读取失败",
      "diff.summary": "v{from} → v{to} · +{added} / −{removed}",
      "diff.truncated": "（已截断）",
      "diff.identical": "两版内容相同",
      "notes.empty": "还没有批注",
      "notes.placeholder": "写一句批注（≤500 字）",
      "notes.add": "添加批注",
      "notes.added": "已添加批注",
      "notes.addFailed": "批注失败",
      "notes.remove": "删除",
      "notes.removeFailed": "删除失败",
      "share.modeLink": "链接密钥（#k=…）",
      "share.modePassword": "口令",
      "share.passwordPlaceholder": "至少 8 个字符",
      "share.passwordTooShort": "口令至少 8 个字符",
      "share.honesty": "这是传输层的信封，不是访问控制：文件和钥匙一起给，等于没加密。",
      "share.download": "生成并下载加密文件",
      "share.downloaded": "已下载加密文件（用你设置的口令打开）",
      "share.exportFailed": "导出失败",
      "share.linkHint": "已下载。解密链接：文件地址后加 #k={key}",
      "guide.title": "Artifacts",
      "guide.description": "本地工件库：模型发布的页面与产物都在这里",
    };
    const EN = {
      "library.all": "All artifacts",
      "library.project": "Project artifacts · {id}",
      "library.summary": "{count} items · {bytes}",
      "library.searchPlaceholder": "Search by title",
      "library.searchAria": "Search artifacts by title",
      "library.kindAll": "All",
      "library.kindAllAria": "Show all kinds",
      "library.kindOnly": "Only {kind}",
      "library.refresh": "Refresh",
      "library.empty": "No artifacts yet.",
      "library.emptyProject": "This project has no artifacts yet.",
      "library.emptyHint":
        "Artifacts are files the AI publishes and you preview in the right sidebar (html / markdown / json / csv / images) — ask the AI to publish one with the artifact tool.",
      "library.emptyHintProject":
        "Ask the AI to publish one in this project with the artifact tool and it will show up here.",
      "library.loadError": "Cannot read the artifact list",
      "library.hasMore":
        "Showing the first {count} — more available (narrow it down with search or kind filters)",
      "library.back": "Back to library",
      "library.download": "Download",
      "library.openExternal": "Open in browser",
      "row.artifact": "Artifact",
      "row.unknownId": "(id not recognized)",
      "row.latest": "latest v{version}",
      "row.open": "Open preview",
      "row.list": "List",
      "row.read": "Read",
      "row.failed": "Failed",
      "row.failedWith": "Failed · {message}",
      "row.items": "{count} items",
      "row.none": "0 items",
      "trash.title": "Trash",
      "trash.open": "Trash",
      "trash.loadError": "Cannot read the trash",
      "trash.empty": "The trash is empty",
      "trash.restore": "Restore",
      "trash.restored": "Restored {count}",
      "trash.restoreFailed": "Restore failed",
      "trash.purge": "Empty trash",
      "trash.purgeConfirm": "Confirm permanent delete",
      "trash.purgePreview":
        "This permanently deletes {count} item(s) ({bytes}) and cannot be undone; click again to confirm",
      "trash.purgeNoPreview": "Cannot measure the impact",
      "trash.purged": "Deleted {count} item(s)",
      "trash.purgeFailed": "Empty failed",
      "panel.diff": "Compare",
      "panel.diffTitle": "Compare with previous version",
      "panel.diffHeading": "Version compare",
      "panel.notes": "Notes",
      "panel.share": "Share",
      "panel.shareTitle": "Export an encrypted share file",
      "panel.shareHeading": "Encrypted share",
      "panel.close": "Close",
      "panel.busy": "Working…",
      "panel.loadFailed": "Failed to load",
      "diff.summary": "v{from} → v{to} · +{added} / −{removed}",
      "diff.truncated": " (truncated)",
      "diff.identical": "Both versions are identical",
      "notes.empty": "No notes yet",
      "notes.placeholder": "Write a note (max 500 chars)",
      "notes.add": "Add note",
      "notes.added": "Note added",
      "notes.addFailed": "Failed to add the note",
      "notes.remove": "Delete",
      "notes.removeFailed": "Failed to delete",
      "share.modeLink": "Link key (#k=…)",
      "share.modePassword": "Password",
      "share.passwordPlaceholder": "At least 8 characters",
      "share.passwordTooShort": "Password must be at least 8 characters",
      "share.honesty":
        "This is a transport envelope, not access control: handing over both the file and the key means no encryption at all.",
      "share.download": "Generate and download the encrypted file",
      "share.downloaded": "Downloaded — open it with the password you set",
      "share.exportFailed": "Export failed",
      "share.linkHint": "Downloaded. Decryption link: append #k={key} to the file URL",
      "guide.title": "Artifacts",
      "guide.description": "Local artifact library: pages and files the model published",
    };

    /** 恢复的页签指向已删除工件时该不该回落到库视图（单测直接断言）。 */
    function shouldFallbackToLibrary(
      /** @type {any} */ result,
      /** @type {string} */ paramId,
      /** @type {string} */ restoredId,
    ) {
      return (
        paramId === "" &&
        restoredId !== "" &&
        result?.ok !== true &&
        result?.code === "artifacts/not-found"
      );
    }

    /** 取翻译函数：有宿主注入的 `t` 就用它，否则回退中文。 */
    function tOf(/** @type {any} */ props) {
      const injected = props?.t;
      if (typeof injected === "function") return injected;
      return function fallback(/** @type {string} */ key, /** @type {any} */ params) {
        const template = /** @type {Record<string, string>} */ (ZH)[key] ?? key;
        return formatTemplate(template, params);
      };
    }

    /** `{name}` 占位替换（不引 i18n 库）。 */
    function formatTemplate(
      /** @type {string} */ template,
      /** @type {Record<string, unknown>} */ params,
    ) {
      if (params === undefined) return template;
      return String(template).replace(/\{(\w+)\}/gu, (match, name) =>
        Object.hasOwn(params, name) ? String(params[name]) : match,
      );
    }

    /** @param {string} id @returns {string} */
    const previewUrlOf = (id) => `/artifacts/${encodeURIComponent(id)}`;

    /**
     * 字节数 → 人能读的单位（库汇总用）。
     * @param {number} bytes
     * @returns {string}
     */
    function formatBytes(bytes) {
      const value = Number(bytes);
      if (!Number.isFinite(value) || value <= 0) return "0 B";
      if (value < 1024) return `${Math.round(value)} B`;
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
      return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
    }

    /**
     * @param {number} at
     * @returns {string}
     */
    function formatTime(at) {
      if (!Number.isFinite(at) || at <= 0) return "";
      try {
        return new Date(at).toLocaleString();
      } catch {
        return "";
      }
    }

    /** 时间线行容器（写摘要行与 list/read 中性行共用）。 */
    const ROW_STYLE = {
      display: "flex",
      alignItems: "center",
      gap: "8px",
      padding: "4px 0",
      fontSize: "12px",
      minWidth: 0,
    };

    const BUTTON = {
      font: "inherit",
      padding: "1px 8px",
      borderRadius: "6px",
      border: "1px solid rgba(128,128,128,0.35)",
      background: "transparent",
      color: "inherit",
      cursor: "pointer",
    };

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

      React.useEffect(() => {
        // 输入框用 200ms 去抖：搜索是宿主过滤，每敲一个字就 RPC 一次没必要。
        const timer = setTimeout(() => void load(), query.trim() === "" ? 0 : 200);
        return () => clearTimeout(timer);
      }, [load, query]);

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
          content.push(h("div", { "data-dsh-artifact-trash-empty": "" }, t("trash.empty")));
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
          ...KINDS.map((value) =>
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
              error === ""
                ? [
                    h(
                      "div",
                      { key: "empty" },
                      projectId === "" ? t("library.empty") : t("library.emptyProject"),
                    ),
                    h(
                      "div",
                      {
                        key: "hint",
                        "data-dsh-artifact-empty-hint": "1",
                        style: { marginTop: "6px", lineHeight: 1.6, opacity: 0.9 },
                      },
                      projectId === "" ? t("library.emptyHint") : t("library.emptyHintProject"),
                    ),
                  ]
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

    /** 面板头部的小按钮样式（比较/批注/分享共用）。 */
    const headerButtonStyle = {
      font: "inherit",
      padding: "0 6px",
      borderRadius: "6px",
      border: "1px solid rgba(128,128,128,0.35)",
      background: "transparent",
      color: "inherit",
      cursor: "pointer",
      whiteSpace: "nowrap",
    };

    /**
     * 把文本存成文件（分享导出用）。Blob + 临时 a[download]，不碰宿主。
     * @param {string} filename
     * @param {string} text
     * @param {string} [mime]
     */
    function downloadText(filename, text, mime = "text/html") {
      const blob = new Blob([text], { type: `${mime};charset=utf-8` });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    /**
     * @param {any} args
     * @returns {any}
     */
    function PanelHeader(args) {
      const t = tOf(args);
      const { state, id, open, projectId } = args;
      return h(
        "div",
        {
          "data-dsh-artifact-header": id ?? "",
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
          "button",
          {
            "data-dsh-artifact-back": "1",
            type: "button",
            onClick: () => open("", projectId === "" ? undefined : projectId),
            title: t("library.back"),
            style: {
              font: "inherit",
              padding: "0 6px",
              borderRadius: "6px",
              border: "1px solid rgba(128,128,128,0.35)",
              background: "transparent",
              color: "inherit",
              cursor: "pointer",
            },
          },
          "‹",
        ),
        h(
          "strong",
          { style: { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } },
          state.title || "Artifact",
        ),
        h(
          "code",
          { "data-dsh-artifact-kind": state.kind ?? "html", style: { opacity: 0.8 } },
          state.kind ?? "html",
        ),
        h(
          "code",
          { "data-dsh-artifact-version": String(state.version), style: { opacity: 0.75 } },
          `v${state.version}`,
        ),
        h("span", { style: { opacity: 0.6 } }, formatBytes(state.bytes ?? 0)),
        h("span", { style: { flex: 1 } }),
        // v0.3：版本比较 / 批注 / 加密分享（面板内浮层，不打断 iframe）
        h(
          "button",
          {
            "data-dsh-artifact-diff-open": "",
            type: "button",
            onClick: args.onDiff,
            title: t("panel.diffTitle"),
            style: headerButtonStyle,
          },
          t("panel.diff"),
        ),
        h(
          "button",
          {
            "data-dsh-artifact-notes-open": "",
            type: "button",
            onClick: args.onNotes,
            title: t("panel.notes"),
            style: headerButtonStyle,
          },
          t("panel.notes"),
        ),
        h(
          "button",
          {
            "data-dsh-artifact-share-open": "",
            type: "button",
            onClick: args.onShare,
            title: t("panel.shareTitle"),
            style: headerButtonStyle,
          },
          t("panel.share"),
        ),
        state.previewUrl
          ? h(
              "a",
              {
                "data-dsh-artifact-download": id ?? "",
                href: `${state.previewUrl}?download=1`,
                rel: "noreferrer",
                style: { color: "inherit", textDecoration: "underline", whiteSpace: "nowrap" },
              },
              t("library.download"),
            )
          : null,
        h(
          "a",
          {
            "data-dsh-artifact-external": id ?? "",
            href: state.previewUrl ?? (id ? previewUrlOf(id) : "#"),
            target: "_blank",
            rel: "noreferrer",
            style: { color: "inherit", textDecoration: "underline", whiteSpace: "nowrap" },
          },
          t("library.openExternal"),
        ),
      );
    }

    /**
     * 右栏页签本体：轮询宿主，版本变了只换内容。
     * html → 同一个 iframe 换 srcDoc；文本类型 → <pre>；图片 → <img>（走只读路由，不把二进制搬进 RPC）。
     * @param {any} props
     */
    function ArtifactPanel(props) {
      const t = tOf(props);
      const info =
        typeof props.useTabInfo === "function" ? props.useTabInfo() : (props.tab ?? undefined);
      const params = info?.tab?.navigation?.params ?? {};
      const paramId = typeof params.id === "string" ? params.id : "";
      const projectId = typeof params.projectId === "string" ? params.projectId : "";
      // `{ projectId }` 不带 id 时也进库视图（项目页就这么开：只看本项目产物）。
      const wantsLibrary = params.view === "library" || (paramId === "" && projectId !== "");
      // 恢复的页签没有 params：回退到"上次打开的工件"，仍没有才显示库视图（不出现空白错误态）。
      const [restoredId, setRestoredId] = React.useState(() =>
        paramId === "" && !wantsLibrary ? (readLast() ?? "") : "",
      );
      const id = paramId !== "" ? paramId : wantsLibrary ? "" : restoredId;
      const visible = info?.tab?.visible !== false;

      const [state, setState] = React.useState({
        title: "",
        kind: "html",
        mime: "",
        version: 0,
        bytes: 0,
        html: "",
        text: "",
        previewUrl: "",
        error: "",
      });
      const versionRef = React.useRef(0);
      const frameRef = React.useRef(/** @type {any} */ (null));

      // 切换到另一个工件时清空版本游标与内容：否则两个工件都在 v1 时 `since` 会命中"没变"，
      // 面板还显示上一个工件的正文。
      React.useEffect(() => {
        versionRef.current = 0;
        setState({
          title: "",
          kind: "html",
          mime: "",
          version: 0,
          bytes: 0,
          html: "",
          text: "",
          previewUrl: "",
          error: "",
        });
      }, [id]);

      React.useEffect(() => {
        if (id === "") return undefined;
        let alive = true;
        /** @type {any} */
        let timer = null;
        const tick = async () => {
          const result = await props.rpc("latest", { id, since: versionRef.current });
          if (!alive || !result) return;
          if (result.ok !== true) {
            // 恢复的页签（没有 params）指向的工件已被删除时，别停在错误态：
            // 忘掉这个 id 并回落到库视图（否则用户会看到一个打不开的空白页签）。
            if (shouldFallbackToLibrary(result, paramId, restoredId)) {
              forgetLast();
              setRestoredId("");
              return;
            }
            setState((/** @type {any} */ prev) => ({
              ...prev,
              error: String(result.message ?? "not found"),
            }));
            return;
          }
          const kind = String(result.kind ?? "html");
          const text = String(result.text ?? result.html ?? "");
          if (result.changed !== true) {
            // 版本没变：只补一次类型/URL（恢复的页签首帧拿到的可能是 changed:false）。
            setState((/** @type {any} */ prev) =>
              prev.version === result.version && prev.kind === kind
                ? prev
                : {
                    ...prev,
                    title: String(result.title ?? prev.title),
                    kind,
                    mime: String(result.mime ?? ""),
                    version: result.version,
                    bytes: result.bytes ?? prev.bytes,
                    previewUrl: String(result.previewUrl ?? prev.previewUrl),
                  },
            );
            return;
          }
          versionRef.current = result.version;
          rememberLast(id);
          setState({
            title: String(result.title ?? ""),
            kind,
            mime: String(result.mime ?? ""),
            version: result.version,
            bytes: result.bytes ?? 0,
            html: kind === "html" ? text : "",
            text: kind === "html" ? "" : text,
            previewUrl: String(result.previewUrl ?? previewUrlOf(id)),
            error: "",
          });
        };
        void tick();
        if (visible) timer = setInterval(() => void tick(), POLL_MS);
        return () => {
          alive = false;
          if (timer !== null) clearInterval(timer);
        };
      }, [id, visible, props]);

      // —— v0.3 面板内浮层：比较 / 批注 / 分享 ——
      const [dialog, setDialog] = React.useState("");
      /** @type {any} */
      const [dialogData, setDialogData] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [message, setMessage] = React.useState("");
      const [noteDraft, setNoteDraft] = React.useState("");
      const [shareMode, setShareMode] = React.useState("link");
      const [sharePassword, setSharePassword] = React.useState("");

      const openDialog = React.useCallback(
        async (/** @type {string} */ next) => {
          setMessage("");
          setDialogData(null);
          setDialog(next);
          if (next === "") return;
          setBusy(true);
          try {
            const result =
              next === "diff"
                ? await props.rpc("diff", { id })
                : next === "notes"
                  ? await props.rpc("notes", { id })
                  : null;
            if (result && result.ok !== true)
              setMessage(String(result.message ?? t("panel.loadFailed")));
            else setDialogData(result);
          } finally {
            setBusy(false);
          }
        },
        [id, props],
      );

      const addNote = React.useCallback(async () => {
        const text = noteDraft.trim();
        if (text === "") return;
        setBusy(true);
        try {
          const result = await props.rpc("annotate", { id, text, version: state.version });
          if (result?.ok !== true) {
            setMessage(String(result?.message ?? t("notes.addFailed")));
            return;
          }
          setNoteDraft("");
          setMessage(t("notes.added"));
          await openDialog("notes");
        } finally {
          setBusy(false);
        }
      }, [id, noteDraft, openDialog, props, state.version]);

      const removeNote = React.useCallback(
        async (/** @type {number} */ index) => {
          setBusy(true);
          try {
            const result = await props.rpc("annotate", { id, action: "remove", index });
            if (result?.ok !== true) setMessage(String(result?.message ?? t("notes.removeFailed")));
            await openDialog("notes");
          } finally {
            setBusy(false);
          }
        },
        [id, openDialog, props],
      );

      const startShare = React.useCallback(async () => {
        if (shareMode === "password" && sharePassword.length < 8) {
          setMessage(t("share.passwordTooShort"));
          return;
        }
        setBusy(true);
        setMessage("");
        try {
          const result = await props.rpc("share", {
            id,
            mode: shareMode,
            password: shareMode === "password" ? sharePassword : undefined,
          });
          if (result?.ok !== true) {
            setMessage(String(result?.message ?? t("share.exportFailed")));
            return;
          }
          downloadText(
            String(result.filename ?? "artifact.encrypted.html"),
            String(result.html ?? ""),
          );
          setMessage(
            shareMode === "link" && typeof result.key === "string"
              ? t("share.linkHint", { key: result.key })
              : t("share.downloaded"),
          );
        } finally {
          setBusy(false);
        }
      }, [id, props, shareMode, sharePassword]);

      if (id === "") {
        return h(ArtifactLibrary, {
          rpc: props.rpc,
          open: props.open,
          projectId,
        });
      }
      if (state.error !== "" && state.html === "" && state.text === "") {
        return h(
          "div",
          {
            "data-dsh-artifact-error": state.error,
            style: { padding: "12px", fontSize: "12px", color: "inherit" },
          },
          `读不到这个 artifact：${state.error}`,
        );
      }
      /** @type {any} */
      let body = null;
      if (state.kind === "html") {
        body = h("iframe", { ref: frameRef, ...htmlFrameProps(id, state.title || id, state.html) });
      } else if (state.kind === "image") {
        body =
          state.previewUrl === ""
            ? null
            : h("img", {
                "data-dsh-artifact-image": id,
                src: state.previewUrl,
                alt: state.title || id,
                style: {
                  display: "block",
                  maxWidth: "100%",
                  objectFit: "contain",
                  alignSelf: "center",
                },
              });
      } else {
        body = h(
          "pre",
          {
            "data-dsh-artifact-text": state.kind,
            style: {
              flex: 1,
              margin: 0,
              padding: "10px 12px",
              overflow: "auto",
              fontSize: "12px",
              whiteSpace: "pre-wrap",
              minHeight: 0,
              color: "inherit",
            },
          },
          state.text,
        );
      }
      /** @type {any} */
      let overlay = null;
      if (dialog !== "") {
        /** @type {any[]} */
        const rows = [];
        if (busy) rows.push(h("div", { style: { opacity: 0.7 } }, t("panel.busy")));
        if (dialog === "diff") {
          const diff = dialogData;
          if (diff && diff.ok === true) {
            rows.push(
              h(
                "div",
                { "data-dsh-artifact-diff-summary": "", style: { opacity: 0.8 } },
                t("diff.summary", {
                  from: diff.from,
                  to: diff.to,
                  added: diff.added,
                  removed: diff.removed,
                }) + (diff.truncated ? t("diff.truncated") : ""),
              ),
            );
            if (diff.identical === true) {
              rows.push(h("div", { "data-dsh-artifact-diff-empty": "" }, t("diff.identical")));
            } else {
              for (const [index, hunk] of (diff.hunks ?? []).entries()) {
                rows.push(
                  h(
                    "div",
                    {
                      "data-dsh-artifact-diff-hunk": String(index),
                      style: {
                        marginTop: "6px",
                        fontSize: "11.5px",
                        fontFamily: "ui-monospace,SFMono-Regular,Menlo,monospace",
                        whiteSpace: "pre-wrap",
                      },
                    },
                    `@@ v${hunk.beforeStart}-${hunk.beforeEnd} / v${hunk.afterStart}-${hunk.afterEnd} @@`,
                    ...hunk.lines.map((/** @type {any} */ line, /** @type {number} */ lineIndex) =>
                      h(
                        "div",
                        {
                          key: String(lineIndex),
                          "data-dsh-artifact-diff-line": line.kind,
                          style: {
                            paddingLeft: "6px",
                            color:
                              line.kind === "+"
                                ? "var(--dsw-alias-state-success-primary,#2f9e63)"
                                : line.kind === "-"
                                  ? "var(--dsw-alias-state-error-primary,#d9534f)"
                                  : "inherit",
                            opacity: line.kind === " " ? 0.65 : 1,
                          },
                        },
                        `${line.kind} ${line.text}`,
                      ),
                    ),
                  ),
                );
              }
            }
          }
        } else if (dialog === "notes") {
          const list = Array.isArray(dialogData?.notes) ? dialogData.notes : [];
          if (list.length === 0) {
            rows.push(h("div", { "data-dsh-artifact-notes-empty": "" }, t("notes.empty")));
          }
          for (const [index, note] of list.entries()) {
            rows.push(
              h(
                "div",
                {
                  key: String(index),
                  "data-dsh-artifact-note": String(index),
                  style: {
                    display: "flex",
                    gap: "8px",
                    alignItems: "flex-start",
                    marginTop: "4px",
                    fontSize: "12px",
                  },
                },
                h(
                  "div",
                  { style: { flex: 1, minWidth: 0, whiteSpace: "pre-wrap" } },
                  h("code", { style: { opacity: 0.7 } }, `v${note.version} `),
                  note.text,
                ),
                h(
                  "button",
                  {
                    type: "button",
                    "data-dsh-artifact-note-remove": String(index),
                    onClick: () => void removeNote(index),
                    style: headerButtonStyle,
                  },
                  t("notes.remove"),
                ),
              ),
            );
          }
          rows.push(
            h("textarea", {
              "data-dsh-artifact-note-input": "",
              value: noteDraft,
              rows: 2,
              placeholder: t("notes.placeholder"),
              onChange: (/** @type {any} */ event) => setNoteDraft(String(event.target.value)),
              style: { width: "100%", marginTop: "8px", font: "inherit", padding: "6px" },
            }),
          );
          rows.push(
            h(
              "button",
              {
                type: "button",
                "data-dsh-artifact-note-add": "",
                onClick: () => void addNote(),
                style: headerButtonStyle,
              },
              t("notes.add"),
            ),
          );
        } else if (dialog === "share") {
          rows.push(
            h(
              "div",
              { style: { display: "flex", gap: "10px", alignItems: "center" } },
              h(
                "label",
                null,
                h("input", {
                  type: "radio",
                  name: "dsh-artifact-share-mode",
                  "data-dsh-artifact-share-mode": "link",
                  checked: shareMode === "link",
                  onChange: () => setShareMode("link"),
                }),
                ` ${t("share.modeLink")}`,
              ),
              h(
                "label",
                null,
                h("input", {
                  type: "radio",
                  name: "dsh-artifact-share-mode",
                  "data-dsh-artifact-share-mode": "password",
                  checked: shareMode === "password",
                  onChange: () => setShareMode("password"),
                }),
                ` ${t("share.modePassword")}`,
              ),
            ),
          );
          if (shareMode === "password") {
            rows.push(
              h("input", {
                type: "password",
                "data-dsh-artifact-share-password": "",
                value: sharePassword,
                placeholder: t("share.passwordPlaceholder"),
                onChange: (/** @type {any} */ event) =>
                  setSharePassword(String(event.target.value)),
                style: { width: "100%", marginTop: "6px", font: "inherit", padding: "6px" },
              }),
            );
          }
          rows.push(
            h(
              "div",
              { style: { marginTop: "8px", opacity: 0.8, fontSize: "11.5px" } },
              t("share.honesty"),
            ),
          );
          rows.push(
            h(
              "button",
              {
                type: "button",
                "data-dsh-artifact-share-download": "",
                onClick: () => void startShare(),
                style: headerButtonStyle,
              },
              t("share.download"),
            ),
          );
        }
        overlay = h(
          "div",
          {
            "data-dsh-artifact-dialog": dialog,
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
              if (event.target === event.currentTarget) setDialog("");
            },
          },
          h(
            "div",
            {
              style: {
                background: "var(--dsw-alias-bg-base,#171a21)",
                color: "inherit",
                border: "1px solid rgba(128,128,128,0.35)",
                borderRadius: "10px",
                padding: "14px",
                width: "min(560px, 92%)",
                maxHeight: "80%",
                overflow: "auto",
                display: "flex",
                flexDirection: "column",
                gap: "6px",
                fontSize: "12px",
              },
            },
            h(
              "div",
              { style: { display: "flex", alignItems: "center", gap: "8px" } },
              h(
                "strong",
                null,
                dialog === "diff"
                  ? t("panel.diffHeading")
                  : dialog === "notes"
                    ? t("panel.notes")
                    : t("panel.shareHeading"),
              ),
              h("span", { style: { flex: 1 } }),
              h(
                "button",
                {
                  type: "button",
                  "data-dsh-artifact-dialog-close": "",
                  onClick: () => setDialog(""),
                  style: headerButtonStyle,
                },
                t("panel.close"),
              ),
            ),
            ...rows,
            message === "" ? null : h("div", { "data-dsh-artifact-dialog-message": "" }, message),
          ),
        );
      }
      return h(
        "div",
        {
          "data-dsh-artifact-panel": id,
          style: {
            display: "flex",
            flexDirection: "column",
            height: "100%",
            minHeight: 0,
            minWidth: 0,
            position: "relative",
          },
        },
        h(PanelHeader, {
          state,
          id,
          open: props.open,
          projectId,
          onDiff: () => void openDialog("diff"),
          onNotes: () => void openDialog("notes"),
          onShare: () => void openDialog("share"),
        }),
        body,
        overlay,
      );
    }

    /**
     * 时间线摘要行：一行文字 + 一个按钮；按钮永远打开该 artifact 的最新版本。
     * @param {any} props
     */
    function ArtifactRow(props) {
      const t = tOf(props);
      const action = actionOf(props);
      // list/read 不认领 artifact id（正文是列表/整份内容，不是摘要行），也不拉 RPC。
      const id = isInfoAction(action) ? undefined : pickId(props);
      const [latest, setLatest] = React.useState(0);
      const [kind, setKind] = React.useState("html");
      const open = props.open;

      React.useEffect(() => {
        // list/read 的中性行不需要列表 RPC（复审 B2：保留可见性，但不放大 I/O）。
        if (isInfoAction(actionOf(props))) return undefined;
        let alive = true;
        const load = async () => {
          const result = await props.rpc("list");
          if (!alive || !result || result.ok !== true) return;
          const rows = Array.isArray(result.artifacts) ? result.artifacts : [];
          const target =
            id === undefined ? rows[0] : rows.find((/** @type {any} */ row) => row.id === id);
          if (target) {
            setLatest(Number(target.latest) || 0);
            setKind(String(target.kind ?? "html"));
          }
        };
        void load();
        return () => {
          alive = false;
        };
      }, [id, props]);

      // hooks 必须无条件调用（宿主可能在 start→result 阶段重渲染同一行），所以先跑完 hooks 再分支。
      if (isInfoAction(action)) {
        const info = infoRowOf(props, /** @type {"list" | "read"} */ (action), t);
        return h(
          "div",
          {
            "data-dsh-artifact-row-info": action,
            "data-dsh-artifact-row-info-state": info.error === "" ? "ok" : "error",
            style: ROW_STYLE,
          },
          h("span", { style: { opacity: 0.7, whiteSpace: "nowrap" } }, t("row.artifact")),
          h(
            "span",
            { "data-dsh-artifact-row-info-label": action, style: { opacity: 0.6 } },
            info.label,
          ),
          info.detail === ""
            ? null
            : h(
                "code",
                {
                  style: {
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    minWidth: 0,
                  },
                },
                info.detail,
              ),
          info.error === ""
            ? null
            : h(
                "span",
                {
                  "data-dsh-artifact-row-info-error": action,
                  style: { opacity: 0.6, whiteSpace: "nowrap" },
                },
                info.error,
              ),
        );
      }

      return h(
        "div",
        {
          "data-dsh-artifact-row": id ?? "",
          "data-dsh-artifact-row-version": String(latest),
          style: ROW_STYLE,
        },
        h("span", { style: { opacity: 0.7, whiteSpace: "nowrap" } }, "Artifact"),
        id === undefined
          ? h("span", { style: { opacity: 0.6 } }, t("row.unknownId"))
          : h(
              "code",
              {
                style: {
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  minWidth: 0,
                },
              },
              id,
            ),
        h("span", { "data-dsh-artifact-row-kind": kind, style: { opacity: 0.6 } }, kind),
        latest > 0
          ? h(
              "span",
              { "data-dsh-artifact-row-latest": String(latest), style: { opacity: 0.6 } },
              t("row.latest", { version: latest }),
            )
          : null,
        h(
          "button",
          {
            "data-dsh-artifact-open": id ?? "",
            type: "button",
            onClick: () => open(id),
            style: {
              marginLeft: "auto",
              font: "inherit",
              padding: "1px 8px",
              borderRadius: "6px",
              border: "1px solid rgba(128,128,128,0.4)",
              background: "transparent",
              color: "inherit",
              cursor: "pointer",
            },
          },
          t("row.open"),
        ),
      );
    }

    /** 记住本会话最近打开的 artifact id（刷新/重启后恢复的页签没有 params）。 @param {string} id */
    function rememberLast(id) {
      try {
        if (typeof id === "string" && id !== "") window.localStorage.setItem(RECENT_KEY, id);
      } catch {
        // 隐私模式/沙箱里不可写：忽略，面板退化为库视图。
      }
    }

    /**
     * 调试钩子开关：只有显式打开时才把 `window.__dshArtifactsOpenTab` 挂出去，
     * 发布包里默认**没有**任何 window 全局（与仓库其它插件一致）。
     * 打开方式二选一：`localStorage["dsh-artifacts:debug"] = "1"`，或页面 URL 带 `?debug=1`。
     * @returns {boolean}
     */
    function debugHookEnabled() {
      try {
        if (window.localStorage.getItem("dsh-artifacts:debug") === "1") return true;
      } catch {
        // 隐私模式/localStorage 不可读：看 URL。
      }
      try {
        return /[?&]debug=1(?:&|$)/u.test(String(window.location?.search ?? ""));
      } catch {
        return false;
      }
    }

    /** @returns {string | undefined} */
    /** Forget the remembered artifact id (a deleted artifact must not be retried). */
    function forgetLast() {
      try {
        window.localStorage.removeItem(RECENT_KEY);
      } catch {
        /* localStorage 不可用时忽略：只是少一次恢复 */
      }
    }

    function readLast() {
      try {
        const value = window.localStorage.getItem(RECENT_KEY);
        return typeof value === "string" && value !== "" ? value : undefined;
      } catch {
        return undefined;
      }
    }

    /**
     * @param {any} ctx
     */
    function apply(ctx) {
      // i18n（v0.4）：字典注册进宿主 locale；apply 作用域里的 t 用于非组件文案（如 guide.description）。
      ctx.effect(() => ctx.locale?.register?.(NS, { zh: ZH, en: EN }), "artifacts: dictionaries");
      const t =
        typeof ctx.locale?.bind === "function"
          ? ctx.locale.bind(NS)
          : (/** @type {string} */ key, /** @type {any} */ params) =>
              formatTemplate(/** @type {Record<string, string>} */ (ZH)[key] ?? key, params);

      /**
       * 统一解 `{ ok, value }` 信封；失败返回 undefined（调用方降级）。
       * @param {string} method
       * @param {any} [request]
       * @returns {Promise<any>}
       */
      async function rpc(method, request) {
        try {
          const channel = ctx.connection?.rpc;
          if (!channel || typeof channel.call !== "function") return undefined;
          const payload = request === undefined ? { args: {} } : { args: { request } };
          const result = await channel.call("/api", `artifacts/${method}`, payload);
          if (result && typeof result === "object" && Object.hasOwn(result, "value"))
            return result.value;
          return result;
        } catch {
          return undefined;
        }
      }

      /**
       * 打开（或聚焦）页签。`id` 为空 = 库视图；`projectId` 让库视图只显示该项目的产物。
       * 其它插件的 client 也能用同一形态：`ctx.sidebarRight.openTab("artifact", { params: { projectId } })`。
       * @param {string | undefined} id
       * @param {string} [projectId]
       */
      function open(id, projectId) {
        (async () => {
          /** @type {Record<string, string>} */
          const params = {};
          if (typeof projectId === "string" && projectId !== "") params.projectId = projectId;
          if (id !== undefined && id !== "") {
            params.id = id;
            rememberLast(id);
          } else {
            params.view = "library";
          }
          try {
            ctx.sidebarRight?.openTab?.(TAB_KIND, { params });
          } catch {
            if (typeof params.id === "string")
              window.open(previewUrlOf(params.id), "_blank", "noopener");
          }
        })();
      }

      /**
       * E2E 调试钩子：把「用参数打开页签」挂到 window（只暴露导航，不暴露数据/服务）。
       * 冒烟要断言"按 projectId 过滤的库视图"与多类型预览，而页面上下文没有别的入口能带 params
       * 打开页签。**默认不挂**，需 `debugHookEnabled()`：`dsh-artifacts:debug=1` 或 `?debug=1`。
       * 用法见 docs/testing/artifacts.md §1.3。
       */
      if (debugHookEnabled()) {
        try {
          /** @type {any} */ (window).__dshArtifactsOpenTab = (/** @type {any} */ params) =>
            open(params?.id, params?.projectId);
        } catch {
          // 只读/受限沙箱里挂不上：忽略（只有冒烟会用到）。
        }
      }

      ctx.effect(
        () =>
          ctx.slots.inject("tool.call.toolview", () =>
            ctx.slots.register(
              {
                name: "tool.call.toolview",
                key: "artifact",
                locale: NS,
                inject: () => ({ rpc, open }),
              },
              ArtifactRow,
            ),
          ),
        "artifacts: tool row",
      );

      ctx.effect(
        () =>
          ctx.sidebarRightTabs.register({
            id: PLUGIN_ID,
            kind: TAB_KIND,
            title: (/** @type {any} */ address) => (address ? "Artifact" : "Artifacts"),
            guide: [
              {
                id: "artifact",
                order: 40,
                title: () => "Artifacts",
                description: () => t("guide.description"),
              },
            ],
          }),
        "artifacts: sidebar tab type",
      );

      ctx.effect(
        () =>
          ctx.slots.inject("sidebar.right.pane.tab", () =>
            ctx.slots.register(
              {
                name: "sidebar.right.pane.tab",
                key: PLUGIN_ID,
                locale: NS,
                inject: () => ({ rpc, open }),
              },
              ArtifactPanel,
            ),
          ),
        "artifacts: sidebar panel",
      );
    }

    // 不注入 `locale`：这个插件的界面文案目前全在客户端内联（见 B-6，迁移后再加回来）。
    exports.inject = ["slots", "connection", "sidebarRightTabs", "sidebarRight", "locale"];
    exports.apply = apply;
    // 单测入口（test/client.test.js 用 node:vm 执行真实源码）：只暴露纯函数、行组件与库视图。
    // 仅测试用、生产无副作用：不挂 window 全局、不暴露服务/数据，宿主只消费 inject/apply；
    // 若将来要求发布包零测试面，可改为 debug 开关挂载（复审 F13，目前接受这点体积/暴露面）。
    exports.__test = {
      collectStrings,
      pickId,
      pickIdFromText,
      actionOf,
      argsOf,
      isInfoAction,
      infoRowOf,
      withPanelCsp,
      htmlFrameProps,
      ArtifactRow,
      ArtifactLibrary,
      PanelHeader,
      // i18n（v0.4）：字典与取词器给单测做 parity / 英文渲染断言
      ZH,
      EN,
      tOf,
      formatTemplate,
      shouldFallbackToLibrary,
    };
    return module.exports;
  },
});
