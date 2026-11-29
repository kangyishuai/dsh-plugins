// @ts-check
// **征询流程**：一次 runAdvisor 从「该不该问」到「问完怎么记账 / 怎么回灌」的完整编排。
//
// 为什么从 service.js 抽出来：这是插件最核心的一段业务逻辑（557 行），却因为挂在依赖宿主包的
// service 类上而**无法被 node --test 直接覆盖**——只能靠集成测试与真机观察。抽成 host-free 模块后，
// 输入是「宿主会话 + 触发方式」，依赖是显式端口，可以单测。
//
// 状态所有权：所有可变的运行态（inflight / seen / lastResult / counters …）都住在调用方传入的
// **一个** `state` 容器里（service 的 `adviceState`）。注意 `lastResult` / `seen` 会被**整体重新赋值**，
// 所以这里只能持有容器引用，不能解构字段后再写回。

import { randomBytes } from "node:crypto";

import { applyAnchorVerdict, buildIndex, verifyAnchors } from "./anchors.js";
import { checkPool } from "./budget.js";
import { callAdvisor } from "./call.js";
import { checkAllowlist, effectivePrice } from "./catalog.js";
import {
  checkBudget,
  estimateCostUsd,
  fingerprint,
  immuneActive,
  isHollowAdvice,
  rememberFingerprint,
} from "./guard.js";
import { formatMoney, fromUsd } from "./money.js";
import { parseAdvice, summarizeAdvice } from "./prompt.js";
import { pairingCheck, resolveRoute } from "./route.js";
import { isConfigured } from "./settings.js";
import { exposeSkip } from "./tool-result.js";
import { buildTracePreview } from "./trace.js";
import { buildTranscript } from "./transcript.js";
import { runEvidencePass } from "./twopass.js";

/** 会话里「顾问线」的记录类型（turnTail 与 /advisor report 都读它）。 */
export const ADVICE_RECORD = "plugin:advisor/advice";

/** @param {number} value */
function formatTokens(value) {
  const n = Number(value) || 0;
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

/** @param {number} ms */
function formatMs(ms) {
  const n = Number(ms) || 0;
  return n >= 1000 ? `${(n / 1000).toFixed(1)}s` : `${n}ms`;
}

/**
 * @param {{
 *   state: any,
 *   currentSettings: () => Promise<any>,
 *   mainModelOf: (session: any) => any,
 *   sessionCwd: (session: any) => string,
 *   llm: () => any,
 *   localeName: () => string,
 *   logger: any,
 *   warn: (message: string, error?: any) => void,
 *   pool: { read: () => Promise<any>, add: (input: any) => Promise<any> },
 *   ledger: any,
 *   decisionTracker: any,
 *   turnOf: Map<string, number>,
 *   recordAdvice: (session: any, payload: Record<string, any>) => void,
 * }} deps
 */
export function createRunAdvisor(deps) {
  const {
    state,
    currentSettings,
    mainModelOf,
    sessionCwd,
    llm,
    localeName,
    logger,
    warn,
    pool,
    ledger,
    decisionTracker,
    turnOf,
    recordAdvice,
  } = deps;

  /**
   * 一次征询：判定 → 调用 → 校验 → 回灌 → 记账。
   * @param {{ session: any, trigger?: string, focus?: string, signal?: any }} input
   * @returns {Promise<any>}
   */
  async function runAdvisor(input) {
    const { session, trigger } = input;
    const settings = await currentSettings();
    const sessionId = typeof session?.id === "string" ? session.id : "";

    /**
     * 记一条内部跳过：`lastSkip` 留真实原因（状态面板/诊断用），
     * 返回给调用方的 code/reason 走 {@link exposeSkip} —— 工具触发时内部开关状态
     * 不进模型上下文（审计 USIM-U1-11）。
     * @param {string} reason @param {string} [code]
     */
    const skip = (reason, code = "skipped") => {
      if (sessionId !== "") state.lastSkip.set(sessionId, reason);
      state.counters.skipped += 1;
      const exposed = exposeSkip({ trigger, code, reason });
      return {
        status: "skipped",
        code: exposed.code,
        reason: exposed.reason,
        advice: "",
        severity: "nit",
        risks: [],
        acceptance: [],
        evidence: [],
      };
    };

    if (settings.mode === "off") return skip("顾问已关闭（/advisor on 打开）", "disabled");
    if (!isConfigured(settings)) return skip("还没配置顾问模型（/advisor 选择）", "not_configured");
    // shadow 的语义是「只记账、不回灌」。模型主动征询时同样不给建议，
    // 否则它照样会把建议吃进上下文，shadow 就名不副实。
    if (trigger === "tool" && settings.mode === "shadow") {
      return skip(
        "shadow 模式只记账，不把建议回灌给模型（/advisor on 切到 advisory）",
        "shadow_mode",
      );
    }

    const mainModel = mainModelOf(session);
    const resolved = resolveRoute({ settings, mainModel });
    if (resolved.route.provider === "" || resolved.route.model === "") {
      return skip("没有可用的模型路由", "no_route");
    }

    const pairing = pairingCheck({
      tiers: settings.tiers,
      main: mainModel ?? { provider: "unknown", model: "unknown" },
      advisor: resolved.route,
      enforcement: settings.pairingEnforcement,
    });
    if (!pairing.allowed) return skip(`配对校验未通过：${pairing.message}`, "pairing_rejected");

    const allow = checkAllowlist(settings.allowedModels, resolved.route);
    if (!allow.allowed) return skip(`白名单拦截：${allow.reason}`, "not_allowed");

    // 跨 provider 首次征询需要显式确认（数据会离开本机去另一家）。
    const mainProvider = typeof mainModel?.provider === "string" ? mainModel.provider : "";
    if (mainProvider !== "" && mainProvider !== resolved.route.provider) {
      const confirmed =
        Array.isArray(settings.confirmedHosts) &&
        settings.confirmedHosts.includes(resolved.route.provider);
      if (!confirmed) {
        return {
          status: "skipped",
          code: "needs_confirmation",
          reason: `跨 provider 首次征询需要确认：会话内容会发送到「${resolved.route.provider}」。运行 /advisor confirm 允许，或 /advisor preview 先看会发什么`,
          advice: "",
          severity: "nit",
          risks: [],
          acceptance: [],
          evidence: [],
        };
      }
    }

    const turn = turnOf.get(sessionId) ?? 0;
    const now = Date.now();
    const counters = ledger.counters(sessionId, now);

    // 上下文：包含工具调用与结果（这是与「只发文本」的关键区别）。
    const messages = typeof session?.deriveMessages === "function" ? session.deriveMessages() : [];
    const transcript = buildTranscript(messages, {
      scope: settings.privacyScope,
      redactSecrets: settings.redact,
      maxChars: settings.maxInputChars,
    });
    if (transcript.text.trim() === "") return skip("会话里还没有可发送的内容", "empty_transcript");

    // 有效单价（用户声明 > 内置表 > 不算钱）与本次**预计**花费：日预算与工作区池都用它做
    // 「这笔会不会顶到」的预判，而不是等超了才拦（审计 AUD-ADV-11）。
    const price = effectivePrice(settings, resolved.route.model);
    const estimatedCost = estimateCostUsd({
      inputTokens: Math.ceil(transcript.text.length / 3),
      outputTokens: settings.maxTokens / 2,
      priceInputPerMTok: price.input,
      priceOutputPerMTok: price.output,
      priceCacheReadPerMTok: price.cacheRead,
      priceCacheWritePerMTok: price.cacheWrite,
    });

    /** 预算金额按设置币种显示；内部账本始终是 USD。 @param {number} usd @param {number} digits */
    const money = (usd, digits) =>
      formatMoney(fromUsd(usd, settings.currency, settings.usdToCny), settings.currency, digits);

    const budget = checkBudget({ settings, counters, now, estimatedCostUsd: estimatedCost });
    if (!budget.ok) {
      state.counters.skipped += 1;
      // 拒绝可能来自「已花完」也可能是「这一笔会顶到」：后者报 used < limit，不能再说
      // 「今日预算已用完」（复审 F4 —— 否则用户看到 $0.01/$0.10 会以为账本错了）。
      /** @type {string} */
      let reason;
      if (budget.code === "day_budget") {
        // 分开写是为了拿到 only-on-day_budget 的 estimatedCostUsd（钱花完了 vs 这一笔会顶到）。
        reason =
          budget.used >= budget.limit
            ? `今日预算已用完（${money(budget.used, 4)}/${money(budget.limit, 2)}）`
            : `本次调用预计超出今日预算（已花 ${money(budget.used, 4)} / 上限 ${money(
                budget.limit,
                2,
              )} / 预计 ${money(budget.estimatedCostUsd, 4)}），已取消发送`;
      } else if (budget.code === "turn_limit") {
        reason = `本回合已达上限（${budget.used}/${budget.limit}）`;
      } else if (budget.code === "session_limit") {
        reason = `本会话已达上限（${budget.used}/${budget.limit}）`;
      } else {
        reason = `本小时已达上限（${budget.used}/${budget.limit}）`;
      }
      if (sessionId !== "") state.lastSkip.set(sessionId, reason);
      return {
        status: "skipped",
        code: "budget_exhausted",
        reason,
        advice: "",
        severity: "nit",
        risks: [],
        acceptance: [],
        evidence: [],
      };
    }

    // 工作区级共享预算池（跨会话累计，按本地日滚动；写入串行，见 budget.js）。
    const poolState = await pool.read();
    const poolCheck = checkPool(poolState, settings, estimatedCost);
    if (!poolCheck.ok) {
      const reason =
        poolCheck.code === "workspace_calls"
          ? `工作区今日调用已达上限（${poolCheck.used}/${poolCheck.limit}）`
          : poolCheck.used >= poolCheck.limit
            ? `工作区今日预算已用完（${money(poolCheck.used, 4)}/${money(poolCheck.limit, 2)}）`
            : `本次调用预计超出工作区今日预算（已花 ${money(
                poolCheck.used,
                4,
              )} / 上限 ${money(poolCheck.limit, 2)} / 预计 ${money(
                poolCheck.estimatedCostUsd,
                4,
              )}），已取消发送`;
      if (sessionId !== "") state.lastSkip.set(sessionId, reason);
      state.counters.skipped += 1;
      return {
        status: "skipped",
        code: poolCheck.code,
        reason,
        advice: "",
        severity: "nit",
        risks: [],
        acceptance: [],
        evidence: [],
      };
    }

    // 只存首尾预览；tracePrompt=off 时连预览都不落盘（requestChars 仍记）。
    const trace = settings.tracePrompt === "preview" ? buildTracePreview(transcript.text) : null;

    const controller = new AbortController();
    if (sessionId !== "") state.inflight.set(sessionId, controller);
    const signal =
      input.signal === undefined
        ? controller.signal
        : typeof AbortSignal.any === "function"
          ? AbortSignal.any([input.signal, controller.signal])
          : controller.signal;

    const started = Date.now();
    let call;
    try {
      call = await callAdvisor({
        llm: llm(),
        route: resolved.route,
        settings,
        transcript: transcript.text,
        canRequestEvidence: settings.advisorTools === true,
        focus: input.focus,
        locale: localeName(),
        sessionId,
        signal,
        logger: logger,
      });
    } finally {
      if (sessionId !== "" && state.inflight.get(sessionId) === controller)
        state.inflight.delete(sessionId);
    }

    /** @param {any} usage @returns {number} */
    const costOf = (usage) =>
      call.ok && usage !== undefined
        ? estimateCostUsd({
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cacheReadTokens: usage.cacheReadTokens,
            cacheWriteTokens: usage.cacheWriteTokens,
            priceInputPerMTok: price.input,
            priceOutputPerMTok: price.output,
            priceCacheReadPerMTok: price.cacheRead,
            priceCacheWritePerMTok: price.cacheWrite,
          })
        : 0;

    /**
     * @param {any} usage
     * @param {number} cost
     * @param {number} ms
     * @returns {string}
     */
    const usageLineOf = (usage, cost, ms) => {
      const parts = [
        `${formatTokens(usage?.inputTokens ?? 0)} in`,
        `${formatTokens(usage?.outputTokens ?? 0)} out`,
      ];
      if ((usage?.cacheReadTokens ?? 0) > 0) {
        parts.push(`${formatTokens(usage.cacheReadTokens)} cache read`);
      }
      if ((usage?.cacheWriteTokens ?? 0) > 0) {
        parts.push(`${formatTokens(usage.cacheWriteTokens)} cache write`);
      }
      parts.push(formatMs(ms));
      if (cost > 0) {
        parts.push(
          `≈${formatMoney(fromUsd(cost, settings.currency, settings.usdToCny), settings.currency, 4)}`,
        );
      }
      if (
        ((usage?.cacheReadTokens ?? 0) > 0 || (usage?.cacheWriteTokens ?? 0) > 0) &&
        price.cacheSource === "none"
      ) {
        parts.push("缓存未计价");
      }
      return parts.join(" / ");
    };

    let costUsd = costOf(call.usage);
    let usageLine = call.ok
      ? usageLineOf(call.usage, costUsd, call.ms)
      : `${formatMs(Date.now() - started)}`;

    const baseResult = {
      status: /** @type {string} */ ("unavailable"),
      code: call.code ?? "error",
      reason: call.message ?? "",
      advice: "",
      severity: "nit",
      risks: [],
      acceptance: [],
      evidence: [],
      model: `${resolved.route.provider}/${resolved.route.model}`,
      effort: call.effort ?? "",
      usage: usageLine,
      pairing: { kind: pairing.kind, message: pairing.message },
      sameAsMain: resolved.sameAsMain,
      truncated: transcript.stats.truncated,
      redactions: transcript.stats.redactions,
    };

    if (!call.ok) {
      state.counters.failures += 1;
      state.lastResult = baseResult;
      await ledger.record({
        at: new Date().toISOString(),
        sessionId,
        trigger,
        provider: resolved.route.provider,
        model: resolved.route.model,
        effort: call.effort ?? "",
        verdict: "unavailable",
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0,
        ms: Date.now() - started,
        code: baseResult.code,
      });
      return baseResult;
    }

    const parsed = parseAdvice(call.text ?? "");
    let usage = call.usage;

    // 记一次调用（调用数与最终成本）：两阶段取证的额外 usage 合并后再记，避免只记第一轮。
    // 预算池的 add 是读-改-写，必须 await：并发会话各自 fire-and-forget 会互相覆盖丢更新
    // （审计 AUD-ADV-02）。
    const charge = async () => {
      ledger.noteCall(sessionId, { turn, costUsd, at: Date.now() });
      await pool.add({ calls: 1, costUsd });
      state.counters.calls += 1;
    };

    if (!parsed.ok) {
      await charge();
      const result = { ...baseResult, status: "unavailable", code: `advice_${parsed.reason}` };
      state.counters.failures += 1;
      state.lastResult = result;
      await ledger.record({
        at: new Date().toISOString(),
        sessionId,
        trigger,
        provider: resolved.route.provider,
        model: resolved.route.model,
        effort: call.effort ?? "",
        verdict: "unavailable",
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        cacheReadTokens: usage?.cacheReadTokens ?? 0,
        cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
        costUsd,
        ms: Date.now() - started,
        code: result.code,
      });
      return result;
    }

    let advice = parsed.advice;
    let verification = null;
    if (settings.advisorTools === true) {
      const pass = await runEvidencePass({
        advice,
        root: sessionCwd(session),
        settings: { advisorTools: true },
        parseAdvice,
        callSecond: async (block) =>
          callAdvisor({
            llm: llm(),
            route: resolved.route,
            settings,
            transcript: transcript.text,
            extra: block,
            canRequestEvidence: false,
            locale: localeName(),
            sessionId,
            signal,
            logger: logger,
          }),
      });
      advice = pass.advice;
      verification = pass.verification;
      if (pass.extraUsage !== null && call.usage !== undefined) {
        call.usage = {
          inputTokens: call.usage.inputTokens + pass.extraUsage.inputTokens,
          outputTokens: call.usage.outputTokens + pass.extraUsage.outputTokens,
          cacheReadTokens: call.usage.cacheReadTokens + pass.extraUsage.cacheReadTokens,
          cacheWriteTokens: call.usage.cacheWriteTokens + pass.extraUsage.cacheWriteTokens,
          reasoningTokens: call.usage.reasoningTokens + pass.extraUsage.reasoningTokens,
        };
      }
    }

    // 两阶段可能追加了 usage：用合并后的 token 重算成本/展示，再记这一次调用。
    usage = call.usage;
    costUsd = costOf(usage);
    usageLine = usageLineOf(usage, costUsd, call.ms);
    baseResult.usage = usageLine;
    await charge();

    const hollow = advice.verdict === "reviewed" && isHollowAdvice(advice.advice);

    // 证据锚点校验：顾问说「刚才那次失败/这个文件」时，回头核对它引用的东西是否真的存在。
    const index = buildIndex(messages);
    const anchors = verifyAnchors(advice.evidence, index, transcript.text);
    const verdict = applyAnchorVerdict(
      { severity: advice.severity, advice: advice.advice },
      anchors,
    );
    advice.severity = verdict.severity;
    advice.advice = verdict.advice;

    // 被动投递（shadow / post-answer）才需要「别重复、别连着烦」；模型主动征询永远放行。
    const passive = trigger === "shadow" || trigger === "post-answer";
    if (passive && advice.verdict === "reviewed" && !hollow) {
      const fingerprintId = fingerprint(advice.advice);
      const lastTurn = state.lastDeliveryTurn.get(sessionId);
      if (
        lastTurn !== undefined &&
        immuneActive({
          lastDeliveryTurn: lastTurn,
          currentTurn: turn,
          immuneTurns: settings.immuneTurns,
        })
      ) {
        state.counters.skipped += 1;
        if (sessionId !== "") state.lastSkip.set(sessionId, "免疫窗口内（上一条建议刚投递过）");
        return {
          ...baseResult,
          status: "skipped",
          code: "immune",
          reason: `免疫窗口：上一条建议在第 ${lastTurn} 轮投递，${settings.immuneTurns} 轮内不再打扰`,
        };
      }
      if (settings.dedupe === true) {
        const remembered = rememberFingerprint(state.seen, fingerprintId, Date.now());
        state.seen = remembered.table;
        if (remembered.duplicate) {
          state.counters.skipped += 1;
          if (sessionId !== "") state.lastSkip.set(sessionId, "重复建议（24h 内说过）");
          return {
            ...baseResult,
            status: "skipped",
            code: "duplicate",
            reason: "同一建议 24h 内已投递过",
          };
        }
      }
    }

    // 会话级投递上限：到顶后只放 blocker（长任务真出大事时仍然能说话）。
    const delivered = state.delivered.get(sessionId) ?? 0;
    if (
      advice.verdict === "reviewed" &&
      !hollow &&
      settings.sessionCap > 0 &&
      delivered >= settings.sessionCap &&
      advice.severity !== "blocker"
    ) {
      await ledger.record({
        at: new Date().toISOString(),
        sessionId,
        trigger,
        provider: resolved.route.provider,
        model: resolved.route.model,
        effort: call.effort ?? "",
        verdict: "declined",
        severity: advice.severity,
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        cacheReadTokens: usage?.cacheReadTokens ?? 0,
        cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
        costUsd,
        ms: Date.now() - started,
        code: "session_cap",
      });
      const capped = {
        ...baseResult,
        status: "skipped",
        code: "session_cap",
        reason: `本会话已投递 ${delivered} 条建议（上限 ${settings.sessionCap}），仅 blocker 会继续投递`,
      };
      state.lastResult = capped;
      if (sessionId !== "") state.lastSkip.set(sessionId, "已达会话投递上限");
      state.counters.skipped += 1;
      return capped;
    }
    const adviceId = `adv_${randomBytes(4).toString("hex")}`;
    const result = {
      ...baseResult,
      adviceId,
      status: advice.verdict === "declined" || hollow ? "declined" : "reviewed",
      code: "ok",
      advice: advice.advice,
      severity: advice.severity,
      risks: advice.risks,
      acceptance: advice.acceptance,
      evidence: advice.evidence,
      ...(verification === null ? {} : { verification }),
      anchors: {
        checked: anchors.checks.length,
        verified: anchors.verified,
        unverified: anchors.unverified,
        downgraded: verdict.downgraded,
      },
      summary: summarizeAdvice(advice),
    };
    state.lastResult = result;

    // 决策日志：本回合确实征询了，记下结果（回合结束时消费，用来算征询率与采纳率）。
    if (state.lastResult === result && result.status === "reviewed") {
      decisionTracker.noteAdvice(sessionId, {
        adviceId,
        severity: result.severity,
        trigger,
        costUsd,
        adviceText: result.advice,
        // 证据 ref 也是可追踪信号：模型回头读了同一处，就算「照着建议做了」。
        evidence: result.evidence,
      });
    }

    // 落一条 plugin record：turnTail 的「顾问线」与 /advisor report 都读它（不占模型可见 surface）。
    try {
      recordAdvice(session, {
        adviceId,
        turn,
        at: Date.now(),
        status: result.status,
        severity: result.severity,
        advice: result.advice,
        summary: result.summary ?? "",
        model: result.model,
        usage: result.usage,
        trigger,
        requestChars: transcript.text.length,
        ...(trace === null
          ? {}
          : {
              requestPreview: trace.preview,
              requestPreviewTruncated: trace.truncated,
            }),
        anchors: result.anchors,
        ...(verification === null ? {} : { verification }),
      });
    } catch (error) {
      warn("cannot append advice record", error);
    }
    void ledger.recordAdvice({
      at: new Date().toISOString(),
      sessionId,
      adviceId,
      turn,
      severity: result.severity,
      status: result.status,
      model: result.model,
      trigger,
      anchors: result.anchors,
    });

    await ledger.record({
      at: new Date().toISOString(),
      sessionId,
      trigger,
      provider: resolved.route.provider,
      model: resolved.route.model,
      effort: call.effort ?? "",
      verdict: result.status === "reviewed" ? "reviewed" : "declined",
      severity: result.severity,
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      cacheReadTokens: usage?.cacheReadTokens ?? 0,
      cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
      costUsd,
      ms: Date.now() - started,
    });
    if (result.status === "reviewed" && settings.sessionCap > 0 && sessionId !== "") {
      state.delivered.set(sessionId, (state.delivered.get(sessionId) ?? 0) + 1);
    }
    if (result.status === "reviewed" && passive && sessionId !== "") {
      state.lastDeliveryTurn.set(sessionId, turn);
    }
    if (trigger === "shadow") state.counters.shadow += 1;
    return result;
  }

  return { runAdvisor };
}
