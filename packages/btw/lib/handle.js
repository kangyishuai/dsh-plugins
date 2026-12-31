import {
  buildBoundedDigest,
  buildBoundedPrompt,
  collectBoundedEvents,
  isBoundedEligible,
} from "./bounded.js";
import { buildCostHint, lastPromptTokens } from "./cost-hint.js";
import { appendRecord, lastRecord, listRecent } from "./history.js";
import { clip, LIMITS } from "./limits.js";
import { FALLBACK, format } from "./messages.js";
import { btwRoot, historyFile } from "./paths.js";
import { historyLimitOf, loadSettings } from "./settings.js";
import { runSideQuestion } from "./subagent.js";
import { newThreadId, parseCommandArgs, threadHistory } from "./threads.js";

/**
 * 构造 `/btw` 命令处理函数。
 * @param {{ deps: any }} input
 * @returns {(invocation: any) => Promise<{ kind: 'success' | 'error', text: string }>}
 */
export function createCommandHandler(input) {
  const deps = input.deps;
  return async function handle(invocation) {
    const agent = invocation?.agent;
    // 回执/历史都按父会话 id 归属；抽出来避免多处 `agent?.id ?? ""` 漂移。
    const parentSessionId = String(agent?.id ?? "");
    const privateRoot = btwRoot(deps.dataRoot);
    const file = historyFile(deps.dataRoot, parentSessionId);
    // 追问用 `/btw --thread <id> <问题>` 标记线程（见 threads.js 的 parseThreadFlag 说明）。
    const parsed = parseCommandArgs(String(invocation?.rawInput ?? ""));
    let threadId = parsed.threadId;
    let scope = parsed.scope;
    let rawQuestion = parsed.question;
    // 裸 `/btw`（无参数）时先看有没有抽屉登记的追问：
    // 有就当追问处理，没有才走「重开上一条」的老语义。
    if (threadId === "" && rawQuestion === "") {
      const queued = deps.followUps.take(parentSessionId);
      if (queued !== undefined) {
        threadId = queued.threadId;
        scope = queued.scope;
        rawQuestion = queued.question;
      }
    }
    const question = clip(rawQuestion, LIMITS.questionChars);

    if (question.text === "") {
      const previous = await lastRecord(file, privateRoot).catch(() => undefined);
      if (previous === undefined)
        return { kind: "error", text: deps.messages.noHistory ?? FALLBACK.noHistory };
      return { kind: "success", text: deps.formatReopen(previous) };
    }
    if (question.truncated) {
      return {
        kind: "error",
        text: format(deps.messages.tooLong ?? FALLBACK.tooLong, {
          length: String(invocation?.rawInput ?? "").trim().length,
          max: LIMITS.questionChars,
        }),
      };
    }

    const stored = await loadSettings(deps.dataRoot).catch(() => undefined);
    // 设置页的「每会话保留条数」在这里生效（1–200，默认 50）：落盘裁剪与读侧上限同源。
    const historyLimit = historyLimitOf(stored);
    // 没有设置文件时用**配置**里的静态白名单；有设置时以设置为准（唯一动态来源）。
    const allowedTools =
      stored === undefined ? deps.configAllowedTools : new Set(stored.allowedTools);
    // 回放给模型的历史也不超过保留上限（降低上限后不必等下一次落盘就一致）。
    const replayLimit = Math.min(LIMITS.replayRecords, historyLimit);
    const sessionHistory = await listRecent(file, replayLimit, privateRoot).catch(() => []);
    // 成本提示（Phase 1，只提示不阻断）：父会话 contextPressure 粗估 + 上次真实 prompt 总量。
    // 探针结论：fork prompt 约为 contextPressure 的 0.75–1.2 倍，见 notes/btw/fork-cost.md §5。
    const pressure = deps.pressureOf(parentSessionId);
    const costHint = buildCostHint({
      pressureTokens: Number(pressure?.pressureTokens),
      contextWindow: Number(pressure?.contextWindow),
      lastActualPromptTokens: lastPromptTokens(sessionHistory),
    });
    // 追问：把同线程的问答回放给模型（每轮重新 fork，靠上下文重建多轮语义）。
    const priorThread = threadId === "" ? [] : threadHistory(sessionHistory, threadId);
    if (threadId !== "" && priorThread.length >= LIMITS.threadTurns) {
      return {
        kind: "error",
        text: format(deps.messages.threadFull ?? FALLBACK.threadFull, {
          max: LIMITS.threadTurns,
        }),
      };
    }
    const history = [...sessionHistory, ...priorThread].slice(-replayLimit);
    // bounded-context（ADR-0022）：只有用户显式开启、且父会话压力超过阈值时才用
    // spawn（fresh context）+「最近 N 条消息 + 问题」替代 full fork。默认关，绝不静默切换。
    // 注意：**先判 eligible 再取事件**。旧版无条件 snapshotEvents() 把整棵事件数组物化一遍，
    // 哪怕 bounded 没开、最后只用到 12 条消息（AUD-BTW-07）。取到的事件是**全量**：
    // 真实事件流里消息之间夹着 step/tool/job 事件，尾部窗口凑不满 12 条消息（复审 BLK-1）。
    const boundedEligible = isBoundedEligible(stored, pressure?.pressureTokens);
    let mode = "fork";
    /** @type {{ type: "text", text: string }[] | undefined} */
    let boundedPrompt;
    if (boundedEligible) {
      let parentSession;
      try {
        parentSession = agent?.session;
      } catch {
        parentSession = undefined;
      }
      const collected = collectBoundedEvents(parentSession, true);
      const digest = buildBoundedDigest(collected.events);
      if (digest.messages > 0) {
        mode = "bounded";
        boundedPrompt = buildBoundedPrompt(question.text, digest, { history });
      } else {
        // 不静默降级：用户开了 bounded 却拿不到 digest 时，这次会退回 full fork
        // （一次可能几十万 tokens）。日志里留一条，README 的副作用一节也写明了。
        deps.logger?.warn?.(
          "[btw] bounded-context is enabled but the parent session has no digestible messages; falling back to a full fork",
        );
      }
    }
    // 线程 id 在 fork 之前就定下来：面板流式卡片和最终记录必须是同一个线程。
    const recordThreadId = threadId === "" ? newThreadId() : threadId;
    // 可见回执从这里开始：`/btw` 一旦真的开始跑，就给 client 一个「进行中」状态
    // （空白会话里宿主的命令卡片不渲染，用户否则完全看不到反馈）。
    deps.notices.begin(parentSessionId, { threadId: recordThreadId });
    // 面板流式：登记这次 run；fork 拿到 childId 后 onChild 会接上实时文本。
    const run = deps.liveTracker.begin(parentSessionId, {
      threadId: recordThreadId,
      question: question.text,
    });
    /** @type {Awaited<ReturnType<typeof runSideQuestion>>} */
    let outcome;
    try {
      outcome = await runSideQuestion({
        ctx: deps.scoped,
        workspaceRegistry: deps.scoped?.workspaceRegistry,
        agent,
        question: question.text,
        scope,
        history,
        provider: mode === "bounded" ? "spawn" : "fork",
        prompt: boundedPrompt,
        allowedTools,
        signal: invocation?.signal,
        usageBySession: deps.usageBySession,
        observeAgentCreated: deps.observeAgentCreated,
        onChild: (childId) => deps.liveTracker.attachChild(run, childId),
      });
    } catch (error) {
      // 运行体抛错（而不是返回错误码）时也要收掉回执，不能把 toast 永远停在「进行中」。
      deps.notices.fail(parentSessionId, {
        threadId: recordThreadId,
        text: deps.messages.forkFailed ?? FALLBACK.forkFailed,
      });
      throw error;
    } finally {
      deps.liveTracker.finish(run);
    }

    if (outcome.code === "subagents_unavailable") {
      const text = deps.messages.forkUnavailable ?? FALLBACK.forkUnavailable;
      deps.notices.fail(parentSessionId, { threadId: recordThreadId, text });
      return { kind: "error", text };
    }
    if (!outcome.ok) {
      const key =
        outcome.status === "timeout"
          ? "timeout"
          : outcome.status === "cancelled"
            ? "cancelled"
            : outcome.code === "empty_answer"
              ? "emptyAnswer"
              : "forkFailed";
      const text = deps.messages[key] ?? FALLBACK[key] ?? FALLBACK.forkFailed;
      deps.notices.fail(parentSessionId, { threadId: recordThreadId, text });
      return { kind: "error", text };
    }

    const recordId = `btw_${Date.now().toString(36)}`;
    const record = {
      id: recordId,
      // 线程：追问沿用传入的 threadId；首问用 fork 前就定下的新线程 id（v0.4 流式共用）
      threadId: recordThreadId,
      parentSessionId,
      childSessionId: outcome.childId ?? null,
      question: question.text,
      answer: outcome.text,
      // fork（全量父会话）或 bounded（spawn + 最近 N 条）；老记录没有该字段按 fork 处理。
      mode,
      status: outcome.status,
      cost: outcome.usage ?? null,
      ms: outcome.ms,
      at: Date.now(),
    };
    await appendRecord(file, record, historyLimit, privateRoot).catch(() => {});
    // 成功回执：只带答案预览与耗时（完整答案在面板/命令结果里）。
    deps.notices.done(parentSessionId, {
      threadId: recordThreadId,
      ms: record.ms,
      preview: outcome.text,
      answerChars: String(outcome.text ?? "").length,
    });
    // 设置里关掉「主对话显示完整答案」时，只回一行提示；面板历史里仍有完整答案。
    // bounded 已经把成本封顶；此时再贴「fork 可能花几十万 tokens」的警告会误导，所以跳过。
    const answerHint = mode === "bounded" ? null : costHint;
    if (stored !== undefined && stored.echoAnswer === false) {
      return {
        kind: "success",
        text: deps.withCostHint(deps.messages.panelOnly ?? FALLBACK.panelOnly, answerHint),
      };
    }
    return { kind: "success", text: deps.withCostHint(deps.formatAnswer(record), answerHint) };
  };
}
