// @ts-check
// host 半的 Service 形态：导出 TypertRemoteService 子类，供 client 半通过 RPC 取数据。
// 依据 packages/next-step/lib/service.js 的既有形态（约定 §2：Remote 方法必须声明在
// 被导出的类本人原型上，否则 /api/btw/* 会 404；运行时无装饰器语法，用 declareRemote 命令式登记）。
import { fileURLToPath } from "node:url";
import { Remote, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { renderBadge } from "./badge.js";
import { parseAllowedTools } from "./config.js";
import { buildCostHint, formatCostHintLine, lastPromptTokens } from "./cost-hint.js";
import { createFollowUpQueue } from "./followup-queue.js";
import { formatDuration, formatTokens } from "./format.js";
import { createCommandHandler } from "./handle.js";
import { lastRecord, listRecent } from "./history.js";
import { LIMITS } from "./limits.js";
import { createLiveTracker } from "./live.js";
import { parseMarkdown } from "./markdown.js";
import { FALLBACK, format, loadMessagesSync, pickLanguage } from "./messages.js";
import { createNoticeTracker } from "./notice.js";
import { btwRoot, historyFile, resolveDataRoot } from "./paths.js";
import { initializePrivateStorage } from "./private-storage.js";
import { buildSettingsPatch, loadSettings, readHistoryLimit, saveSettings } from "./settings.js";
import { observeUsage } from "./subagent.js";
import {
  listThreads,
  promoteRecordForThread,
  renderPromoteDraft,
  renderThreadDetails,
} from "./threads.js";

// >>> canonical:start declare-remote
/**
 * 手工登记 Remote 方法；背景与 8 包逐字节副本见 cross-cutting.md「declare-remote」。
 * 由 ARCH008 锁定：网关只认导出类自身原型上的声明，漏一条该端点 404、包子类全部 404。
 */
function declareRemote(/** @type {Function} */ Proto, /** @type {string} */ method) {
  /** @type {Function[]} */
  const initializers = [];
  Remote(method)(void 0, {
    name: method,
    static: false,
    private: false,
    addInitializer(/** @type {Function} */ initializer) {
      initializers.push(initializer);
    },
  });
  if (initializers.length !== 1) {
    throw new Error(`cannot declare Remote method ${method} on ${Proto.name}`);
  }
  initializers[0].call(Object.create(Proto.prototype));
}
// <<< canonical:end declare-remote

/**
 * locale 目录（包内，随 npm 包发布）。用 fileURLToPath 处理安装路径里的空格
 * （`new URL().pathname` 会留下 %20）。
 * @returns {string}
 */
function localeDirOf() {
  return fileURLToPath(new URL("../locale/", import.meta.url));
}

/**
 * 旁问服务：注册 `/btw` 命令，并对外暴露只读的历史查询。
 */
export class BtwService extends TypertRemoteService {
  /**
   * @param {any} ctx host 上下文
   * @param {any} [config] 插件配置
   */
  constructor(ctx, config) {
    super(ctx, "btw");
    this.ctx = ctx;
    this.config = config ?? {};
    this.logger = ctx?.logger ?? console;
    this.dataRoot = resolveDataRoot(this.config);
    // 激活即收紧插件私有存储（<dataRoot>/btw 0700、既有私有文件 0600）；失败由初始化函数
    // 内部记录 warn，绝不造成未处理的 rejection，也不阻断命令注册或宿主启动。
    void initializePrivateStorage(this.dataRoot, { logger: this.logger });
    // 白名单有且只有两个来源：**配置**（静态默认）与**设置文件**（动态覆盖，每次使用前重读）。
    // 于是这里只保存静态值；多缓存一份可变副本会让三者可能各自不同。
    this.configAllowedTools = parseAllowedTools(this.config);
    this.language = pickLanguage(this.config?.language);
    this.usageBySession = observeUsage(ctx);
    // 面板流式：按 childSessionId 旁听 text-delta，`btw/live` 轮询取快照。
    this.liveTracker = createLiveTracker(ctx);
    // `/btw` 的可见回执（内存态，按会话限界）：空白会话里宿主的命令卡片不渲染，
    // client 半轮询 `btw/notice` 用它画 toast / 自动开面板（USIM-U2-06）。
    this.notices = createNoticeTracker({ maxSessions: LIMITS.noticeSessions });
    // 抽屉追问借 composer 提交裸 `/btw`，真实参数从这里取（见 followup-queue.js）。
    this.followUps = createFollowUpQueue({});
    // locale 必须在注册命令**之前**同步读完：宿主没有 locale 服务，命令的 description /
    // hint / 结果 text 都是注册时/返回时的字面量（见 docs/runtime/0.2.2-rc.5.md §8），
    // 异步加载会让 `/btw` 的菜单文案永远停在英文 FALLBACK。文件只有几 KB，同步读可接受。
    /** @type {Record<string, string>} */
    this.messages = FALLBACK;
    try {
      this.messages = { ...FALLBACK, ...loadMessagesSync(localeDirOf(), this.language) };
    } catch {
      this.messages = FALLBACK;
    }

    // 命令注册：服务构造期就拿到 ctx，和 v0.1 的 apply() 等价。
    const inject = /** @type {any} */ (ctx).inject;
    if (typeof inject !== "function") {
      this.logger.warn("[btw] ctx.inject unavailable; /btw not registered");
      return;
    }
    inject.call(
      ctx,
      ["agents", "commands", "sessions", "subagents", "tokenMeter", "tools", "workspaceRegistry"],
      (/** @type {any} */ scoped) => {
        this.scoped = scoped;
        this.registerCommand(scoped);
      },
    );
  }

  /** @param {any} scoped */
  registerCommand(scoped) {
    const commands = scoped?.commands;
    if (typeof commands?.register !== "function") {
      this.logger.warn("[btw] commands service unavailable; /btw not registered");
      return;
    }
    commands.register({
      name: "btw",
      description: this.messages.description ?? FALLBACK.description,
      input: { hint: this.messages.hint ?? FALLBACK.hint },
      recordInput: false,
      /** @param {any} invocation */
      handler: (invocation) => this.handle(invocation),
    });
    this.logger.info(
      `[btw] /btw registered (read-only, ${this.configAllowedTools.size} configured tool(s))`,
    );

    // `/btw` 的命令流程搬进 handle.js（约 180 行分支逻辑与 RPC 转发分开）。
    // 显式注入它真正用到的能力：类不再把自己的字段当全局变量借给处理逻辑。
    /** @type {(invocation: any) => Promise<{ kind: 'success' | 'error', text: string }>} */
    this.commandHandler = createCommandHandler({
      deps: {
        messages: this.messages,
        notices: this.notices,
        liveTracker: this.liveTracker,
        followUps: this.followUps,
        configAllowedTools: this.configAllowedTools,
        scoped: this.scoped,
        dataRoot: this.dataRoot,
        usageBySession: this.usageBySession,
        observeAgentCreated:
          typeof this.ctx?.on === "function"
            ? (/** @type {any} */ listener) => this.ctx.on("agent/created", listener)
            : undefined,
        logger: this.logger,
        withCostHint: (/** @type {string} */ text, /** @type {any} */ hint) =>
          this.withCostHint(text, hint),
        pressureOf: (/** @type {string} */ sessionId) => this.pressureOf(sessionId),
        formatReopen: (/** @type {any} */ record) => this.formatReopen(record),
        formatAnswer: (/** @type {any} */ record) => this.formatAnswer(record),
      },
    });
  }

  /**
   * 命令处理：核心逻辑与 v0.1 一致，只是搬进类方法。
   * @param {any} invocation
   * @returns {Promise<{ kind: 'success' | 'error', text: string }>}
   */
  async handle(invocation) {
    return this.commandHandler(invocation);
  }

  /**
   * 只读历史查询（给 client 半用）。
   * 参数必须是单个标识符、**不能有默认值/解构/剩余参数**——网关注册时会做 SRC 签名校验
   * （dsh-api-gateway: "SRC method ... must use unique identifier parameters"）。
   * @param {{ sessionId?: string, limit?: number } | undefined} request
   * @returns {Promise<any[]>}
   */
  async history(request) {
    const input = request ?? {};
    // 读侧上限也来自设置：降低上限后不必等下一次落盘，面板立刻只展示最后 N 条。
    const historyLimit = await readHistoryLimit(this.dataRoot);
    const limit = Math.min(Number(input.limit) || LIMITS.replayRecords, historyLimit);
    return listRecent(
      historyFile(this.dataRoot, String(input.sessionId ?? "")),
      limit,
      btwRoot(this.dataRoot),
    );
  }

  /**
   * 徽章数据（抽屉底部展示用）：记录条数与范围说明。
   * @param {{ sessionId?: string, scope?: string, lang?: string } | undefined} request
   * @returns {Promise<{ records: number, badge: string }>}
   */
  async stats(request) {
    const input = request ?? {};
    const records = await listRecent(
      historyFile(this.dataRoot, String(input.sessionId ?? "")),
      await readHistoryLimit(this.dataRoot),
      btwRoot(this.dataRoot),
    );
    return {
      records: records.length,
      badge: renderBadge({
        records: records.length,
        scope: String(input.scope ?? ""),
        lang: String(input.lang ?? ""),
      }),
    };
  }

  /**
   * 线程列表（抽屉展示用）。参数必须是单一标识符（网关 SRC 校验）。
   * @param {{ sessionId?: string, limit?: number } | undefined} request
   * @returns {Promise<any[]>}
   */
  async threads(request) {
    const input = request ?? {};
    const historyLimit = await readHistoryLimit(this.dataRoot);
    const limit = Math.min(Number(input.limit) || historyLimit, historyLimit);
    const records = await listRecent(
      historyFile(this.dataRoot, String(input.sessionId ?? "")),
      limit,
      btwRoot(this.dataRoot),
    );
    return listThreads(records);
  }

  /**
   * 流式快照（面板轮询用）：该父会话里正在跑的旁问 + 已解析的 Markdown 块。
   *
   * 为什么走轮询而不是让 client 订阅子会话事件：子会话是 fork 出来的，
   * 它带着父会话当前日志（可含未完成回合事件与排队输入）作为种子；client 一旦 retain 它就会把整段历史
   * 拉到浏览器里。旁问只需要最后几 KB 的增量文本，host 缓冲 + 短轮询更省。
   * @param {{ sessionId?: string } | undefined} request
   * @returns {Promise<{ runs: any[] }>}
   */
  async live(request) {
    const input = request ?? {};
    return {
      runs: this.liveTracker.list(String(input.sessionId ?? "")).map((run) => ({
        threadId: run.threadId,
        question: run.question,
        childId: run.childId,
        ms: run.ms,
        blocks: parseMarkdown(run.text).blocks,
      })),
    };
  }

  /**
   * 最近一次 `/btw` 的可见回执（client 半轮询用；**纯内存**快照，不读写磁盘）。
   *
   * 为什么需要它：空白/首启会话里，宿主的命令卡片一个都不渲染（docs/runtime
   * 0.2.2-rc.5 §5.2 实测 log-only），`/btw` 的输出只能靠插件自己的 UI 面显示；
   * client 半拿不到 host 的命令生命周期，所以由 host 记一条内存通知供轮询。
   * @param {{ sessionId?: string } | undefined} request
   * @returns {Promise<any | null>}
   */
  async notice(request) {
    const input = request ?? {};
    return this.notices.latest(String(input.sessionId ?? ""));
  }

  /**
   * 生成「一键转正」草稿文本。**只返回文本，不插入、不发送**——
   * 语义已与用户确认：插入 composer 草稿，由用户自己决定发不发。
   * @param {{ sessionId?: string, threadId?: string, recordId?: string, lang?: string, details?: string, unresolved?: string } | undefined} request
   * @returns {Promise<{ ok: boolean, text?: string, reason?: string }>}
   */
  async promote(request) {
    const input = request ?? {};
    const records = await listRecent(
      historyFile(this.dataRoot, String(input.sessionId ?? "")),
      await readHistoryLimit(this.dataRoot),
      btwRoot(this.dataRoot),
    );
    const threadId = String(input.threadId ?? "");
    const wanted = String(input.recordId ?? "");
    const record =
      threadId !== ""
        ? promoteRecordForThread(records, threadId)
        : wanted === ""
          ? records[records.length - 1]
          : records
              .slice()
              .reverse()
              .find((entry) => String(entry?.id ?? "") === wanted);
    if (record === undefined) return { ok: false, reason: "no_record" };
    // 线程级转正：把每一轮追问的 Q/A 放进「关键细节」，避免首问标题 + 末答结论语义错位。
    const threadDetails =
      threadId === "" ? "" : renderThreadDetails(records, threadId, String(input.lang ?? ""));
    const requestedDetails = String(input.details ?? "").trim();
    const details = [threadDetails, requestedDetails].filter((part) => part !== "").join("\n\n");
    // host 只负责生成完整草稿（四节 Markdown，最多 promoteChars）；草稿会不会撑爆
    // composer 取决于输入框宽度，所以「按行数收进预算」放在 client 半按实测宽度做
    // （host 进程看不到浏览器宽度；也避免为了一个纯 UI 预算去改 host 协议）。
    const text = renderPromoteDraft(record, {
      lang: String(input.lang ?? ""),
      details,
      unresolved: String(input.unresolved ?? ""),
      maxChars: LIMITS.promoteChars,
    }).slice(0, LIMITS.promoteChars);
    if (text.trim() === "") return { ok: false, reason: "empty" };
    return { ok: true, text };
  }

  /**
   * 最近一条旁问（裸 `/btw` 重开用）。同上：单标识符参数，无默认值。
   * @param {{ sessionId?: string } | undefined} request
   * @returns {Promise<any | undefined>}
   */
  async last(request) {
    const input = request ?? {};
    return lastRecord(
      historyFile(this.dataRoot, String(input.sessionId ?? "")),
      btwRoot(this.dataRoot),
    );
  }

  /**
   * 登记一次待处理的追问。client 在提交裸 `/btw` **之前**调用，
   * 这样命令文本里不必出现 `--thread t_xxx`。
   * @param {{ sessionId?: string, threadId?: string, question?: string, scope?: string } | undefined} request
   * @returns {Promise<{ ok: boolean, size: number }>}
   */
  async queueFollowUp(request) {
    const input = request ?? {};
    this.followUps.push(String(input.sessionId ?? ""), {
      threadId: String(input.threadId ?? ""),
      question: String(input.question ?? ""),
      scope: String(input.scope ?? ""),
    });
    return { ok: true, size: this.followUps.size() };
  }

  /**
   * 读当前设置（client 设置面板用）。
   * @param {undefined} request 参数必须存在且是单一标识符（网关 SRC 校验）。
   * @returns {Promise<any>}
   */
  async settings(request) {
    void request;
    const stored = await loadSettings(this.dataRoot);
    return {
      ...stored,
      configAllowedTools: [...this.configAllowedTools],
      readOnly: stored.allowedTools.length === 0,
    };
  }

  /**
   * 更新设置（只接受已知字段，未知字段忽略）。
   * @param {{ allowedTools?: string, historyLimit?: number } | undefined} request
   * @returns {Promise<any>}
   */
  async updateSettings(request) {
    const input = request ?? {};
    const saved = await saveSettings(this.dataRoot, buildSettingsPatch(input));
    return { ...saved, readOnly: saved.allowedTools.length === 0 };
  }

  /**
   * 父会话最后一次请求的 prompt 压力（只读；拿不到就返回空对象）。
   * @param {string} sessionId
   * @returns {{ pressureTokens?: number, contextWindow?: number }}
   */
  pressureOf(sessionId) {
    try {
      const session = this.scoped?.sessions?.get?.(sessionId);
      if (session === undefined || session === null) return {};
      const pressure = this.scoped?.tokenMeter?.contextPressure?.(session);
      return pressure !== null && typeof pressure === "object" ? pressure : {};
    } catch {
      return {};
    }
  }

  /**
   * 成本粗估（client 面板用）：contextPressure + 本会话上一次真实 prompt 总量。
   * @param {{ sessionId?: string } | undefined} request
   * @returns {Promise<any>}
   */
  async costHint(request) {
    const input = request ?? {};
    const sessionId = String(input.sessionId ?? "");
    const pressure = this.pressureOf(sessionId);
    const records = await listRecent(
      historyFile(this.dataRoot, sessionId),
      await readHistoryLimit(this.dataRoot),
      btwRoot(this.dataRoot),
    ).catch(() => []);
    return buildCostHint({
      pressureTokens: Number(pressure?.pressureTokens),
      contextWindow: Number(pressure?.contextWindow),
      lastActualPromptTokens: lastPromptTokens(records),
    });
  }

  /**
   * 给 `/btw` 结果追加一行成本提示（只在高压力时出现，不阻断）。
   * @param {string} text
   * @param {import("./cost-hint.js").CostHint | null} hint null = 这次不提示（如 bounded 已封顶）
   * @returns {string}
   */
  withCostHint(text, hint) {
    const line = this.costHintLine(hint);
    return line === "" ? text : `${text}\n\n${line}`;
  }

  /**
   * @param {import("./cost-hint.js").CostHint | null} hint
   * @returns {string}
   */
  costHintLine(hint) {
    return formatCostHintLine(hint, this.messages);
  }

  /** @param {any} record */
  formatAnswer(record) {
    const usage = record.cost ?? {};
    const bounded = record.mode === "bounded" ? " · bounded" : "";
    const meta = `${format(this.messages.meta ?? FALLBACK.meta, {
      newTokens: formatTokens(usage.inputTokens),
      cachedTokens: formatTokens(usage.cacheReadTokens),
      ms: formatDuration(record.ms),
    })}${bounded}`;
    const lines = [record.answer, "", `— ${meta}`];
    if (record.status === "truncated")
      lines.push(this.messages.truncated ?? "The answer was cut off; ask again to retry.");
    return lines.join("\n");
  }

  /** @param {any} record */
  formatReopen(record) {
    const heading = format(this.messages.reopen ?? FALLBACK.reopen, {
      question: String(record.question ?? ""),
    });
    return [heading, "", String(record.answer ?? "")].join("\n");
  }
}

declareRemote(BtwService, "history");
declareRemote(BtwService, "last");
declareRemote(BtwService, "live");
declareRemote(BtwService, "notice");
declareRemote(BtwService, "stats");
declareRemote(BtwService, "queueFollowUp");
declareRemote(BtwService, "threads");
declareRemote(BtwService, "promote");
declareRemote(BtwService, "costHint");
declareRemote(BtwService, "settings");
declareRemote(BtwService, "updateSettings");
