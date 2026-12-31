// @ts-check
// Typert Remote 包装层：把 operations 的方法暴露给浏览器，一条 /api 通道。
// declareRemote 的写法参考 Jaylor-Wang/dsh-tool-session-delete（MIT），见根目录 NOTICE。
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import {
  createAgentToolController,
  normalizeToolError,
  summarizePlanForModel,
} from "./agent-tool.js";
import { createOperations } from "./operations.js";
import { resolveDataRoot } from "./paths.js";
import { initializePrivateStorage } from "./private-storage.js";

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
 * @param {unknown} error
 * @returns {never}
 */
function rethrow(error) {
  if (error instanceof RemoteError) throw error;
  const code = /** @type {any} */ (error)?.code;
  const message = error instanceof Error ? error.message : String(error);
  throw new RemoteError(typeof code === "string" ? code : "session-delete/failed", message, {
    details: /** @type {any} */ (error)?.details ?? null,
  });
}

/**
 * 把一次业务调用包成「异常一律翻译成 RemoteError」的形式。
 *
 * 为什么需要：宿主只认 `RemoteError`（普通 Error 会被网关吞成 `internal`，界面看不到 code）。
 * 以前每个方法都写一遍 try/catch 样板——17 份拷贝，漏写一份就让那个端点的错误不可诊断。
 * 现在收敛成一个包装。
 * @template T
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
function asRemote(run) {
  return run().catch((error) => rethrow(error));
}

export class SessionDeleteService extends TypertRemoteService {
  /**
   * @param {any} ctx host 上下文
   * @param {{ dataRoot?: unknown }} [config]
   */
  constructor(ctx, config) {
    super(ctx, "sessionDelete");
    this.config = config ?? {};
    /** @type {any} */
    this._ops = null;
    /** @type {boolean} */
    this.agentToolRegistered = false;
    /** 启动对账只跑一次（宿主服务重建时 ctx.inject 可能重复触发）。 */
    this.recoveryRequested = false;
    /** 补跑一轮的开关：宿主晚挂载的服务在首轮对账时还探不到。 */
    this.recoveryRetried = false;
    // 启动时收紧 <dataRoot>/session-trash 私有元数据（0700/0600）；只 warn、不阻断注册/
    // 启动对账，也绝不产生未处理 rejection（Promise 始终 resolve 为 boolean，可 await 验证）。
    /** @type {Promise<boolean>} */
    this.privateStorageReady = initializePrivateStorage(
      resolveDataRoot(this.config),
      this.ctx?.logger ?? console,
    ).catch(() => false);
    this.installAgentTool();
    this.installStartupRecovery();
  }

  /**
   * 启动对账（AUD-SD-01）：扫 journal 里昨天中断的操作，按落盘事实补做或回滚。
   *
   * 必须等宿主服务挂载后再建操作层——ops 是惰性创建的，过早创建会把能力探测结果
   * 固化在「服务还没挂上」那一刻。恢复本身幂等，重复触发没有副作用。
   */
  installStartupRecovery() {
    const run = () => {
      if (this.recoveryRequested) return;
      this.recoveryRequested = true;
      void this.ops
        .recoverPending({ operator: "system" })
        .then((/** @type {any} */ summary) => {
          if (summary.examined > 0) {
            this.ctx.logger?.info?.(
              `session-delete: startup recovery examined ${summary.examined} record(s) ` +
                `(${summary.completed} completed, ${summary.rolledBack} rolled back, ` +
                `${summary.unresolved} unresolved, ${summary.failed} failed)`,
            );
          }
          this.scheduleRecoveryRetry();
        })
        .catch((/** @type {any} */ error) => {
          this.recoveryRequested = false;
          this.ctx.logger?.warn?.(
            "session-delete: startup recovery failed: " +
              (error instanceof Error ? error.message : String(error)),
          );
        });
    };
    try {
      if (typeof this.ctx?.inject === "function") {
        this.ctx.inject(["sessionPersistence"], run);
        return;
      }
      // 没有 ctx.inject 的老宿主：等宿主把服务挂上再跑（ops 的能力探测也才准）。
      const timer = setTimeout(run, 2000);
      /** @type {any} */ (timer).unref?.();
    } catch (error) {
      this.ctx?.logger?.warn?.(
        "session-delete: cannot schedule startup recovery: " +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /**
   * 启动对账补跑一轮（USIM-U3-02 的宿主侧根因）：
   * 桌面组合里 `workspaceRegistry` / `agents` 比 `sessionPersistence` 晚挂载，
   * 首轮对账探不到它们，可能漏掉归档闸门与工作区收尾。对账本身幂等，补跑没有副作用。
   *
   * 覆盖范围（复审 N5）：补跑只能救 **trash 现场**——「已移动但引用未摘」的记录会以
   * state=failed 留在 journal 里，第二轮会重跑；而 restore 收尾在首轮就已经 finalize
   * 条目，第二轮只会走「恢复此前已完成」的捷径。restore 的引用补做靠设置页
   * `recheckRestore`（回执里的 expected 快照），不是这里。
   */
  scheduleRecoveryRetry() {
    if (this.recoveryRetried) return;
    this.recoveryRetried = true;
    const timer = setTimeout(() => {
      void this.ops
        .recoverPending({ operator: "system" })
        .then((/** @type {any} */ summary) => {
          if (summary.examined > 0) {
            this.ctx.logger?.info?.(
              `session-delete: recovery re-check examined ${summary.examined} record(s) ` +
                `after host services settled (${summary.completed} completed, ` +
                `${summary.rolledBack} rolled back, ${summary.unresolved} unresolved, ` +
                `${summary.failed} failed)`,
            );
          }
        })
        .catch((/** @type {any} */ error) => {
          this.ctx.logger?.warn?.(
            "session-delete: recovery re-check failed: " +
              (error instanceof Error ? error.message : String(error)),
          );
        });
    }, 2500);
    /** @type {any} */ (timer).unref?.();
  }

  /**
   * 惰性创建操作层：能力探测必须发生在宿主服务挂载之后，不能在构造函数里固化。
   * @returns {any}
   */
  get ops() {
    if (this._ops === null) {
      this._ops = createOperations({
        ctx: this.ctx,
        dataRoot: resolveDataRoot(this.config),
        logger: this.ctx.logger ?? console,
      });
    }
    return this._ops;
  }

  /** 能力快照、数据根、待恢复的操作数。 */
  async health() {
    return this.ops.health();
  }

  /**
   * 注册模型工具：两段式 plan → token → delete。
   * 必须等 ctx.tools 就绪：插件构造时 tools 运行时可能还没挂载，
   * 用 ctx.inject 延迟到服务可用（并在服务重建时重新注册）。
   */
  installAgentTool() {
    const register = (/** @type {any} */ scopedCtx) => {
      void this.registerAgentTool(scopedCtx);
    };
    try {
      if (typeof this.ctx?.inject === "function") {
        this.ctx.inject(["tools"], register);
        return;
      }
      register(this.ctx);
    } catch (error) {
      this.ctx?.logger?.warn?.(
        "session-delete: cannot schedule agent tool registration: " +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /**
   * @param {any} scopedCtx 注入 tools 之后的上下文
   */
  async registerAgentTool(scopedCtx) {
    try {
      const tools = scopedCtx?.tools;
      if (!tools || typeof tools.register !== "function") return;
      const module = await import("@deepseek-ai/dsh-tools");
      const defineTool = module.defineTool;
      if (typeof defineTool !== "function") return;
      const controller = createAgentToolController({
        ops: {
          plan: (/** @type {string} */ sessionId) => this.ops.plan(sessionId),
          trash: (/** @type {string} */ sessionId, /** @type {any} */ request) =>
            this.ops.trash(sessionId, request),
        },
        // AUD-SD-04：模型工具的拒绝（token / stale-plan / caller-session）也写审计。
        onRefusal: (/** @type {any} */ event) => this.ops.recordRefusal(event),
      });
      tools.register(
        defineTool({
          name: "session_delete",
          description:
            "Delete a DSH session permanently but recoverably (moves it to the local trash). " +
            "Two steps are mandatory: call with action=plan to preview what will be removed and obtain a single-use token, " +
            "then call again with action=delete and that token. Never delete the caller's own session. " +
            "The token expires in 2 minutes and becomes invalid if the session changes.",
          parameters: {
            action: {
              type: "string",
              required: true,
              enum: ["plan", "delete"],
              description: "plan = read-only preview and token; delete = execute with the token",
            },
            sessionId: { type: "string", required: true, description: "Target session id" },
            token: { type: "string", description: "Required for action=delete; from action=plan" },
            cascade: {
              type: "boolean",
              description: "Also delete child (subagent) sessions; default false",
            },
          },
          output: {
            schema: { type: "object", additionalProperties: true },
            render: (/** @type {any} */ _args, /** @type {any} */ value) => [
              { type: "text", text: JSON.stringify(value, null, 2) },
            ],
          },
          async execute(/** @type {any} */ args, /** @type {any} */ exec) {
            const agent = exec?.agent;
            const callerSessionId =
              agent?.session?.id ?? agent?.session?.header?.id ?? agent?.sessionId ?? undefined;
            try {
              if (args.action === "plan") {
                const result = await controller.plan({
                  sessionId: args.sessionId,
                  cascade: args.cascade,
                });
                return Object.assign({}, result, { summary: summarizePlanForModel(result) });
              }
              return await controller.remove({
                sessionId: args.sessionId,
                token: args.token,
                cascade: args.cascade,
                callerSessionId: typeof callerSessionId === "string" ? callerSessionId : undefined,
              });
            } catch (error) {
              return normalizeToolError(error);
            }
          },
        }),
      );
      this.agentToolRegistered = true;
      this.ctx.logger?.info?.("session-delete: agent tool registered: session_delete");
    } catch (error) {
      this.ctx.logger?.warn?.(
        "session-delete: agent tool unavailable: " +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /**
   * 界面偏好：确认框里「同时删除子会话」的初值。
   * 存宿主侧而不是 localStorage —— Web 的 origin 带随机端口，换端口就丢。
   */
  async getPrefs() {
    return asRemote(() => this.ops.getPrefs());
  }

  /**
   * 合并写入界面偏好。
   * @param {{ cascadeChildren?: boolean }} [request]
   */
  async setPrefs(request) {
    return asRemote(() =>
      this.ops.setPrefs({
        ...(typeof request?.cascadeChildren === "boolean"
          ? { cascadeChildren: request.cascadeChildren }
          : {}),
      }),
    );
  }

  /**
   * 只读：返回完整影响面（plan/dry-run 的数据源）。
   * @param {{ sessionId: string }} request
   */
  async plan(request) {
    return asRemote(() => this.ops.plan(request?.sessionId));
  }

  /**
   * 工作区级影响面：一次返回该工作区全部会话的体积/活体/子会话与聚合 digest。
   * @param {{ workspaceId: string }} request
   */
  async planWorkspace(request) {
    return asRemote(() => this.ops.planWorkspace(request?.workspaceId));
  }

  /**
   * 把整个工作区的会话逐条移入回收站（汇总部分失败）。
   * @param {{ workspaceId: string, digest?: string, cascade?: boolean }} request
   */
  async trashWorkspace(request) {
    return asRemote(() =>
      this.ops.trashWorkspace(request?.workspaceId, {
        digest: request?.digest,
        cascade: request?.cascade === true,
        operator: "ui",
      }),
    );
  }

  /**
   * 把会话移入回收站。
   * @param {{ sessionId: string, digest?: string, title?: string | null, cascade?: boolean }} request
   */
  async trash(request) {
    return asRemote(() =>
      this.ops.trash(request?.sessionId, {
        digest: request?.digest,
        title: request?.title,
        cascade: request?.cascade === true,
        operator: "ui",
      }),
    );
  }

  async list() {
    return asRemote(() => this.ops.list());
  }

  /**
   * 从回收站恢复。
   * @param {{ entryId: string }} request
   */
  async restore(request) {
    return asRemote(() => this.ops.restore(request?.entryId, { operator: "ui" }));
  }

  /**
   * 重检一次已完成的恢复：重放失败的引用并重新校验（USIM-U3-05）。
   * @param {{ sessionId?: string, receiptId?: string }} [request]
   */
  async recheckRestore(request) {
    return asRemote(() =>
      this.ops.recheckRestore({
        sessionId: typeof request?.sessionId === "string" ? request.sessionId : undefined,
        receiptId: typeof request?.receiptId === "string" ? request.receiptId : undefined,
      }),
    );
  }

  /**
   * 彻底删除一个回收站条目。
   * @param {{ entryId: string }} request
   */
  async purge(request) {
    return asRemote(() => this.ops.purge(request?.entryId, { operator: "ui" }));
  }

  /**
   * @param {{ limit?: number }} [request]
   */
  async audit(request) {
    return asRemote(() => this.ops.auditLog(request?.limit ?? 100));
  }

  /**
   * 批量恢复回收站条目。
   * @param {{ entryIds?: string[] }} request
   */
  async restoreMany(request) {
    return asRemote(() => this.ops.restoreMany({ entryIds: request?.entryIds, operator: "ui" }));
  }

  /**
   * 批量彻底删除回收站条目。
   * @param {{ entryIds?: string[] }} request
   */
  async purgeMany(request) {
    return asRemote(() => this.ops.purgeMany({ entryIds: request?.entryIds, operator: "ui" }));
  }

  /**
   * 最近的操作回执。
   * @param {{ limit?: number }} [request]
   */
  async receipts(request) {
    return asRemote(() => this.ops.receipts(request?.limit ?? 50));
  }

  /** 全库体检：只读。 */
  async healthScan() {
    return asRemote(async () => {
      const report = await this.ops.scanHealth();
      return Object.assign({}, report, { agentTool: this.agentToolRegistered === true });
    });
  }

  /**
   * 清理体检发现的失效引用（只动登记表）。
   * @param {{ classes?: string[] }} [request]
   */
  async cleanHealth(request) {
    return asRemote(() => this.ops.cleanHealth({ classes: request?.classes, operator: "ui" }));
  }

  /**
   * @param {{ sessionId: string }} request
   */
  async reconcile(request) {
    return asRemote(async () => ({ checks: await this.ops.reconcile(request?.sessionId) }));
  }
}

declareRemote(SessionDeleteService, "health");
declareRemote(SessionDeleteService, "getPrefs");
declareRemote(SessionDeleteService, "setPrefs");
declareRemote(SessionDeleteService, "plan");
declareRemote(SessionDeleteService, "planWorkspace");
declareRemote(SessionDeleteService, "trashWorkspace");
declareRemote(SessionDeleteService, "trash");
declareRemote(SessionDeleteService, "list");
declareRemote(SessionDeleteService, "restore");
declareRemote(SessionDeleteService, "recheckRestore");
declareRemote(SessionDeleteService, "purge");
declareRemote(SessionDeleteService, "audit");
declareRemote(SessionDeleteService, "restoreMany");
declareRemote(SessionDeleteService, "purgeMany");
declareRemote(SessionDeleteService, "receipts");
declareRemote(SessionDeleteService, "healthScan");
declareRemote(SessionDeleteService, "cleanHealth");
declareRemote(SessionDeleteService, "reconcile");
