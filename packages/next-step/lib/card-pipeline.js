// @ts-check
// **卡片生成流水线**：一次补全调用 → 宽容解析 → 落地校验（必须讲得到这段对话）→ 返回建议或失败原因。
//
// 为什么单独一个模块：这段 130 余行含多层重试（推理块预算升级 → 空输出修复），原先是 service 的一个
// 方法；它**不碰 service 的任何状态**，只依赖注入的能力（llm / diag / warn / 路由 / 语言）。搬出后：
// ① service 只剩 RPC 与编排；② 重试与校验规则可脱离宿主实例阅读；③ 失败原因是返回值的一部分
// （不再经实例字段中转，见第 144 轮）。
import { BlockAssembler, createUserMessage } from "@deepseek-ai/dsh-llm";

import {
  countBudgetEscalation,
  failureDetailOf,
  failureSummaryOf,
  runWithRecovery,
} from "./generation-recovery.js";
import {
  buildMessages,
  buildRepairMessage,
  buildSystemPrompt,
  groundableText,
  identityTokens,
  isGroundedIn,
  parseSuggestion,
} from "./prompt.js";

/**
 * 生成一次建议/卡片（失败原因随返回值带回）。
 * @param {{
 *   llm: any,
 *   diag: any,
 *   warn: (message: string) => void,
 *   setLastError: (reason: string) => void,
 *   routeFor: (session: any, settings: any) => { provider: string, model: string },
 *   localeName: () => string,
 * }} deps
 * @returns {(session: any, settings: any, signal: AbortSignal, context: any) => Promise<any>}
 */
export function createCardGenerator(deps) {
  return async function generate(session, settings, signal, context) {
    const llm = deps.llm;
    if (llm === undefined || typeof llm.prepareCall !== "function") {
      throw new Error("host llm service is unavailable");
    }
    const route = deps.routeFor(session, settings);
    const maxTokens = settings.maxTokens;
    const locale = deps.localeName();
    const system = buildSystemPrompt({ locale });
    const transcript = context.transcript;

    const startedAt = Date.now();

    /**
     * 跑一次补全（真实宿主调用），返回文本 + finish / usage / 实际预算。
     * @param {{ role: string, content: any[] }[]} messages
     * @param {number} [budget]
     * @returns {Promise<{ text: string, finish: string | null, usage: any, budget: number }>}
     */
    const run = async (messages, budget = maxTokens) => {
      /**
       * @param {boolean} withReasoning
       * @param {number} [attemptBudget]
       * @returns {Promise<{ text: string, finish: string | null, usage: any, budget: number }>}
       */
      const attempt = async (withReasoning, attemptBudget = budget) => {
        const call = await llm.prepareCall(
          {
            provider: route.provider,
            model: route.model,
            maxTokens: attemptBudget,
            ...(withReasoning ? { reasoningEffort: "off" } : {}),
          },
          signal,
          /** @param {any} controls */
          (controls) => ({ ...controls }),
        );
        const assembler = new BlockAssembler();
        /** 这一次调用的 usage（不要沿用上一次调用的值）。 @type {any} */
        let usage = null;
        for await (const chunk of call.stream({
          ...call.config,
          messages: messages.map((message) =>
            createUserMessage({
              content: message.content,
              source: { kind: "next-step" },
            }),
          ),
          system,
          sessionId: session.id,
          purpose: "next-step",
          signal,
        })) {
          signal.throwIfAborted();
          if (chunk?.type === "usage") usage = chunk.usage;
          assembler.push(chunk);
        }
        const finish = assembler.finish;
        if (finish?.kind === "error") {
          throw new Error(`model finished with error: ${finish.failure?.message ?? "unknown"}`);
        }
        if (finish?.kind === "aborted") throw new Error("model call was aborted");
        let text = "";
        for (const block of assembler.blocks()) {
          if (block?.type === "text" && typeof block.text === "string") text += block.text;
        }
        return {
          text,
          finish: typeof finish?.kind === "string" ? finish.kind : null,
          usage,
          // 回报**实际**预算：provider 不支持 reasoningEffort=off 时下面会抬高它，失败诊断要如实。
          budget: attemptBudget,
        };
      };
      try {
        return await attempt(true);
      } catch (error) {
        const code = /** @type {any} */ (error)?.code;
        if (code === "UNSUPPORTED_REASONING_EFFORT" || code === "INVALID_MODEL_REASONING") {
          // 不支持 reasoningEffort=off 时，推理会重新打开；给推理留出预算，避免文本块为 0。
          return attempt(false, Math.min(4000, Math.max(budget, 2000)));
        }
        throw error;
      }
    };

    // 首次 → 空输出升级预算重试 → 仍失败才带对话 JSON-only 修复（编排见 generation-recovery.js）。
    const outcome = await runWithRecovery({
      callModel: run,
      messages: buildMessages({ transcript, locale }),
      transcript,
      buildRepairMessages: buildRepairMessage,
      parse: parseSuggestion,
      baseMaxTokens: maxTokens,
      warn: (/** @type {string} */ message) => deps.warn(message),
      // 诊断计数：真正发起升级预算请求时 +1（中途超时/取消也算；预算已是上限时不涨预算、不计）。
      onEscalate: () => countBudgetEscalation(deps.diag.counters, { escalated: true }),
    });
    const parsed = outcome.parsed;
    const recovery = outcome.recovery;
    if (parsed.suggestion === null) {
      const detail = failureDetailOf(parsed);
      deps.diag.counters.failed += 1;
      const schemaFailure = `model output did not match the card schema (${detail})`;
      deps.setLastError(schemaFailure);
      deps.diag.markFailure(schemaFailure);
      deps.warn(
        `model output did not match the card schema: ${detail} (${failureSummaryOf(outcome)})`,
      );
      return { ok: false, failure: "schema", detail: schemaFailure };
    }
    if (typeof parsed.detail === "string" && parsed.detail !== "") {
      // 宽容解析里被容忍的问题（截断/丢弃单条），留在日志里便于复盘提示词
      deps.warn(`card normalized with tolerated problems: ${parsed.detail}`);
    }
    // 落地校验：结构合法但讲不到这段对话（自述生成过程 / 凭空想象）的卡，一律不写进会话。
    if (!isGroundedIn(groundableText(parsed.suggestion), context.material)) {
      const detail = `identityTokens=${identityTokens(groundableText(parsed.suggestion)).size} matched=0 recovery=${recovery}`;
      deps.warn(`discarded a card that is not grounded in this conversation (${detail})`);
      deps.setLastError("generated card is not grounded in this conversation");
      return { ok: false, failure: "ungrounded", detail };
    }
    return {
      ok: true,
      suggestion: parsed.suggestion,
      route: `${route.provider}/${route.model}`,
      latencyMs: Date.now() - startedAt,
      repaired: recovery === "repair",
      recovery,
      escalated: outcome.escalated,
      ...(outcome.lastUsage == null ? {} : { usage: outcome.lastUsage }),
    };
  };
}
