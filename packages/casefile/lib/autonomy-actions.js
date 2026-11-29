// @ts-check
// **自主度 / 构建者 / 构建循环**：把「案子推进到下一步」的自动化编排。
//
// 为什么从 actions.js 抽出来：这 9 个动作是**唯一会驱动宿主会话**的地方（起 builder、等 builder、
// 起构建、跑检查、推进循环），依赖的是 `sessions`（宿主会话服务）与 `checkers`（检查器工厂）
// 两个端口；与证据/结论/回收站的 CRUD 完全不相交。抽出来之后「什么条件下自动往下走、
// 什么时候要停下来等人」集中在一处。
//
// 依赖面：`store`（案子数据）、`requireProject`、`sessions`（宿主会话）、`checkers`（检查器）。

import { buildAttestation } from "./core/attestation.js";
import {
  evaluateBudget,
  evaluateUnlock,
  normalizeAutonomy,
  normalizeBudget,
} from "./core/autonomy.js";
import { buildSpecPack, redactPack, renderSpecMarkdown } from "./core/brief.js";
import { hashTree, shortDigest } from "./core/digest.js";
import { CasefileActionError } from "./core/errors.js";
import { CasefileInputError, newId, nowIso } from "./core/model.js";
import {
  evaluateStop,
  latestBuild,
  nextRound,
  normalizeBuildRun,
  summarizeRuns,
} from "./core/runs.js";
import { CaseStoreError } from "./core/store.js";

/**
 * @param {{
 *   store: import("./core/store.js").CaseStore,
 *   requireProject: (projectId: string) => any,
 *   sessions: any,
 *   checkers: any,
 *   closeObligation: (projectId: string, id: string, input: any) => Promise<any>,
 *   refreshStaleness: (projectId: string) => Promise<any>,
 *   readRunData: (projectId: string) => any,
 * }} input
 * @returns {{
 *   setAutonomy: (projectId: string, input: any) => Promise<any>,
 *   autonomyStatus: (projectId: string) => Promise<any>,
 *   advanceLoop: (projectId: string, input?: any) => Promise<any>,
 *   startBuilder: (projectId: string, input: any) => Promise<any>,
 *   awaitBuilder: (projectId: string, input: any) => Promise<any>,
 *   startBuild: (projectId: string, input: any) => Promise<any>,
 *   runCheck: (projectId: string, input: any) => Promise<any>,
 *   loopStatus: (projectId: string, stop?: any) => Promise<any>,
 *   runCycle: (projectId: string, input?: any) => Promise<any>,
 * }}
 */
export function createAutonomyActions(input) {
  const {
    store,
    requireProject,
    sessions,
    checkers,
    closeObligation,
    refreshStaleness,
    readRunData,
  } = input;

  /**
   * 解锁 / 降级自主性。L3 有硬条件，不满足就拒绝并列出 blocker。
   * @param {string} projectId
   * @param {{ level?: string, budget?: Record<string, any> | null }} input
   * @returns {Promise<Record<string, any>>}
   */
  async function setAutonomy(projectId, input) {
    const project = requireProject(projectId);
    const level = String(input?.level ?? "L3");
    if (!["L0", "L1", "L2", "L3"].includes(level)) {
      throw new CasefileInputError("invalid-input", `未知级别：${level}`);
    }
    if (level !== "L3") {
      // 降级永远允许且立即生效：这是"停"的开关。
      const next = store.updateProject(project.id, {
        autonomy: { level, unlockedAt: null, budget: null },
      });
      store.audit(project.id, {
        actor: "agent",
        action: "autonomy/lock",
        target: project.id,
        detail: { level },
      });
      return { project: next, autonomy: normalizeAutonomy(next.autonomy) };
    }
    const data = store.readAll(project.id);
    const unlock = evaluateUnlock({
      project,
      obligations: data.obligations,
      budget: input?.budget,
    });
    if (!unlock.ok) {
      throw Object.assign(new Error(`L3 解锁被拒绝：${unlock.blockers.join("、")}`), {
        code: "autonomy-blocked",
        blockers: unlock.blockers,
      });
    }
    const next = store.updateProject(project.id, {
      autonomy: {
        level: "L3",
        unlockedAt: nowIso(),
        budget: unlock.budget,
      },
    });
    store.audit(project.id, {
      actor: "agent",
      action: "autonomy/unlock",
      target: project.id,
      detail: { level, budget: unlock.budget, obligations: data.obligations.length },
    });
    return { project: next, autonomy: normalizeAutonomy(next.autonomy) };
  }

  /**
   * 当前自主性状态（含 L3 前置条件检查，便于面板展示"为什么不能升"）。
   * @param {string} projectId
   * @returns {Promise<Record<string, any>>}
   */
  async function autonomyStatus(projectId) {
    const project = requireProject(projectId);
    const data = store.readAll(project.id);
    const autonomy = normalizeAutonomy(project.autonomy);
    const unlock = evaluateUnlock({
      project,
      obligations: data.obligations,
      budget: autonomy.budget,
    });
    return { autonomy, unlock: { ok: unlock.ok, blockers: unlock.blockers } };
  }

  /**
   * 跑一轮自动循环：构建 → 对带 recipe 的未关闭义务逐个检查 → 通过就关闭 → 停止条件。
   * 不猜「像不像」：只跑义务自带的 check recipe，没有 recipe 的义务保持 open 并列入 needsRecipe。
   * @param {string} projectId
   * @param {{
   *   command: string, cwd?: string, round?: number, timeoutMs?: number,
   *   maxRounds?: number, stop?: Record<string, any>,
   * }} input
   * @returns {Promise<Record<string, any>>}
   */
  async function advanceLoop(projectId, input) {
    const project = requireProject(projectId);
    const requestedMax = Number(input?.maxRounds);
    const maxRounds = Number.isInteger(requestedMax) && requestedMax > 0 ? requestedMax : 1;
    /** @type {any[]} */
    const rounds = [];
    for (let index = 0; index < maxRounds; index += 1) {
      const build = await startBuild(project.id, {
        command: input?.command,
        cwd: input?.cwd,
        timeoutMs: input?.timeoutMs,
      });
      /** @type {any[]} */
      const opened = store
        .readRecords(project.id, "obligations")
        .filter((item) => item.status === "open");
      const withRecipe = opened.filter((item) => item.check != null);
      const needsRecipe = opened.filter((item) => item.check == null).map((item) => item.id);
      /** @type {any[]} */
      const checked = [];
      // 构建失败时不做检查：在坏实现上跑检查没有意义，也容易产生误导性的绿灯。
      if (build.build.status === "pass") {
        for (const obligation of withRecipe) {
          const recipe = obligation.check;
          const result = await runCheck(project.id, {
            obligationId: obligation.id,
            checker: recipe.checker,
            command: recipe.command,
            cwd: recipe.cwd ?? input?.cwd,
            expect: recipe.expect ?? {},
            timeoutMs: recipe.timeoutMs,
          });
          let closed = null;
          if (result.check.verdict === "pass") {
            closed = await closeObligation(project.id, obligation.id, {
              checkId: result.check.id,
              note: "advanceLoop",
            });
          }
          checked.push({
            obligationId: obligation.id,
            verdict: result.check.verdict,
            status: closed ? "pass" : "open",
          });
        }
      }
      const status = await loopStatus(project.id, input?.stop);
      rounds.push({
        round: build.build.round,
        buildStatus: build.build.status,
        checked,
        needsRecipe,
        openObligations: status.obligations.open,
        stop: status.stop,
      });
      if (status.stop.stop) break;
      if (status.obligations.open === 0) break;
    }
    const final = await loopStatus(project.id, input?.stop);
    return {
      rounds,
      closed: final.obligations.pass,
      open: final.obligations.open,
      stop: final.stop,
      openObligations: final.openObligations,
      summary: `跑了 ${rounds.length} 轮；关闭 ${final.obligations.pass} 条；停止条件 ${final.stop.reason}`,
    };
  }

  /**
   * 起一个 builder 会话：只把 spec pack 投喂给它，不让它拿到原件工具。
   * 说明：DSH 的 agent preset 目前无法用 bundle 名组合（见 runtime §10.7），
   * 因此这里用「独立会话 + 只投喂规格」做信息流隔离，而不是工具白名单。
   * @param {string} projectId
   * @param {{
   *   cwd: string, prompt?: string, featureIds?: string[], timeoutMs?: number,
   *   allowResearchTier?: boolean, reason?: string,
   * }} input
   * @returns {Promise<Record<string, any>>}
   */
  async function startBuilder(projectId, input) {
    const project = requireProject(projectId);
    if (!sessions) {
      throw new CasefileActionError(
        "builder-unavailable",
        "会话服务不可用：宿主里没有 sessionController（headless 组合可能没有）",
      );
    }
    const cwd = String(input?.cwd ?? "").trim();
    if (cwd === "") throw new CasefileInputError("invalid-input", "cwd 不能为空");
    // 授权档闸门：research 档默认不允许「复刻」这种高争议动作，必须显式覆盖并留审计。
    if (project.authTier === "research" && input?.allowResearchTier !== true) {
      throw new CasefileActionError(
        "auth-tier-blocked",
        `项目授权档是 research：默认不许起复刻构建。确认有权复刻后，用 allowResearchTier 显式覆盖（会写审计）。`,
      );
    }
    if (project.authTier === "research" && input?.allowResearchTier === true) {
      store.audit(project.id, {
        actor: "agent",
        action: "auth/research-override",
        target: project.id,
        detail: { reason: String(input?.reason ?? "").slice(0, 500) },
      });
    }
    const data = store.readAll(project.id);
    const pack = buildSpecPack({
      project,
      ...data,
      ...(Array.isArray(input?.featureIds) && input.featureIds.length > 0
        ? {
            claims: data.claims.filter((item) =>
              input.featureIds?.some((id) => (item.featureIds ?? []).includes(id)),
            ),
          }
        : {}),
    });
    if (pack.claims.length === 0) {
      throw new CasefileActionError(
        "nothing-selected",
        "没有选中的结论：builder 需要至少一条规格，先勾选结论",
      );
    }
    const prompt =
      typeof input?.prompt === "string" && input.prompt.trim() !== ""
        ? input.prompt
        : [
            "你在做一次「按规格复刻」的构建任务。",
            "",
            "只允许依据下面的规格包实现，不要读取或寻找原始目标；规格里没写的不要臆测。",
            "",
            "```markdown",
            renderSpecMarkdown(redactPack(pack)),
            "```",
            "",
            "完成后简述你实现了哪些功能、哪些做不到（以 UNKNOWN 记录原因）。",
          ].join("\n");
    const created = await sessions.create({ cwd });
    const sessionId = String(created.sessionId);
    // builder 只该收到规格包：把它登记为"只读会话"，写类工具会拒绝它。
    store.recordBuilderSession(sessionId);
    await sessions.prompt({ sessionId, text: prompt });
    const record = {
      id: newId("builder"),
      sessionId,
      cwd,
      round: nextRound(store.readRecords(project.id, "builds")),
      startedAt: nowIso(),
      featureIds: Array.isArray(input?.featureIds) ? input.featureIds.map(String) : [],
      claims: pack.claims.length,
    };
    store.appendRecord(project.id, "builds", {
      id: `builder-${record.id}`,
      round: record.round,
      command: `builder-session:${sessionId}`,
      cwd,
      status: "running",
      exitCode: null,
      implementationDigest: null,
      startedAt: record.startedAt,
      endedAt: null,
      detail: `投喂 ${pack.claims.length} 条结论`,
      artifacts: [],
      builderSessionId: sessionId,
    });
    const attestation = buildAttestation({
      project,
      prompt,
      pack,
      sessionId,
      builderId: record.id,
      override: input?.allowResearchTier === true,
      reason: input?.reason,
    });
    store.appendRecord(project.id, "attestations", attestation);
    await store.touch(project.id);
    store.audit(project.id, {
      actor: "agent",
      action: "builder/start",
      target: sessionId,
      detail: {
        round: record.round,
        claims: pack.claims.length,
        cleanRoomInstruction: attestation.cleanRoomInstruction,
        promptDigest: attestation.shortPromptDigest,
      },
    });
    return {
      builder: record,
      promptLength: prompt.length,
      attestation: {
        promptDigest: attestation.shortPromptDigest,
        cleanRoomInstruction: attestation.cleanRoomInstruction,
        toolIsolation: attestation.toolIsolation,
      },
    };
  }

  /**
   * 等 builder 会话停下（idle / 需要输入 / 超时）。
   * @param {string} projectId
   * @param {{ sessionId: string, timeoutMs?: number }} input
   * @returns {Promise<Record<string, any>>}
   */
  async function awaitBuilder(projectId, input) {
    requireProject(projectId);
    if (!sessions) {
      throw new CasefileActionError("builder-unavailable", "会话服务不可用");
    }
    const sessionId = String(input?.sessionId ?? "");
    if (sessionId === "") throw new CasefileInputError("invalid-input", "sessionId 不能为空");
    const result = await sessions.wait({ sessionId, timeoutMs: input?.timeoutMs });
    return {
      sessionId,
      reason: result.reason,
      output: result.output ?? null,
      stopped: result.reason === "idle" || result.reason === "input-required",
    };
  }

  /**
   * 起一轮构建：跑命令、算实现 digest、落 BuildRun，并按新 digest 重算 stale。
   * @param {string} projectId
   * @param {{ command: string, cwd?: string, round?: number, timeoutMs?: number }} input
   * @returns {Promise<Record<string, any>>}
   */
  async function startBuild(projectId, input) {
    const project = requireProject(projectId);
    const builds = store.readRecords(project.id, "builds");
    const requestedRound = Number(input?.round);
    const round =
      Number.isInteger(requestedRound) && requestedRound > 0 ? requestedRound : nextRound(builds);
    const startedAt = nowIso();
    const buildChecker = checkers.get("build");
    if (!buildChecker) throw new CasefileActionError("internal", "build checker 未注册");
    const result = await buildChecker.run({
      command: input?.command,
      cwd: input?.cwd,
      timeoutMs: input?.timeoutMs,
    });
    let implementationDigest = null;
    const implementationDir = input?.cwd == null ? null : String(input.cwd);
    if (implementationDir !== null) {
      try {
        implementationDigest = hashTree(implementationDir).digest;
      } catch (error) {
        /** @type {any} */
        const anyError = error;
        throw new CasefileInputError(
          "invalid-input",
          `无法计算实现 digest：${anyError?.message ?? String(error)}`,
        );
      }
    }
    const build = normalizeBuildRun({
      round,
      command: String(input.command),
      cwd: input?.cwd ?? null,
      status: result.verdict === "pass" ? "pass" : result.verdict === "unknown" ? "error" : "fail",
      exitCode: result.exitCode ?? null,
      implementationDigest,
      startedAt,
      endedAt: result.endedAt,
      detail: JSON.stringify(result.detail ?? {}),
    });
    store.appendRecord(project.id, "builds", build);
    await store.touch(project.id);
    store.audit(project.id, {
      actor: "agent",
      action: "build/run",
      target: build.id,
      detail: {
        round: build.round,
        status: build.status,
        digest: shortDigest(implementationDigest),
      },
    });
    const stale = await refreshStaleness(project.id);
    return { build, stale, ...summarizeRuns(readRunData(project.id)) };
  }

  /**
   * 跑一条 checker 并落 CheckResult（绑定当前构建的实现 digest）。
   * @param {string} projectId
   * @param {{
   *   obligationId: string, checker: string, command?: string, cwd?: string,
   *   expect?: Record<string, any>, timeoutMs?: number,
   *   reference?: string, candidate?: string, minSimilarity?: number, allowSizeMismatch?: boolean,
   *   jsonPath?: string,
   * }} input
   * @returns {Promise<Record<string, any>>}
   */
  async function runCheck(projectId, input) {
    const project = requireProject(projectId);
    const obligationId = String(input?.obligationId ?? "");
    const obligations = store.readRecords(project.id, "obligations");
    const obligation = obligations.find((item) => item.id === obligationId);
    if (!obligation) throw new CaseStoreError("not-found", `义务不存在：${obligationId}`);
    const checkerName = String(input?.checker ?? "cli");
    const checker = checkers.get(checkerName);
    if (!checker) {
      throw new CasefileInputError(
        "invalid-input",
        `未知 checker：${checkerName}（可用：${[...checkers.keys()].join("、")}）`,
      );
    }
    const builds = store.readRecords(project.id, "builds");
    const current = latestBuild(builds);
    if (!current) {
      throw new CasefileInputError(
        "invalid-input",
        "还没有构建记录：先 case_build 起一轮构建，检查结果才能绑定实现 digest",
      );
    }
    const result = await checker.run({
      command: input?.command,
      cwd: input?.cwd,
      timeoutMs: input?.timeoutMs,
      expect: input?.expect ?? {},
      reference: input?.reference,
      candidate: input?.candidate,
      minSimilarity: input?.minSimilarity,
      allowSizeMismatch: input?.allowSizeMismatch,
      jsonPath: input?.jsonPath,
    });
    const checkedAt = nowIso();
    const record = {
      id: newId("check"),
      obligationId,
      checker: checker.name,
      checkerVersion: checker.version,
      verdict: result.verdict,
      implementationDigest: current.implementationDigest ?? null,
      originalDigest: project.capabilityHash ?? null,
      evidenceFetchedAt: checkedAt,
      detail: JSON.stringify(result.detail ?? {}),
      exitCode: result.exitCode ?? null,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      at: checkedAt,
    };
    store.appendRecord(project.id, "checks", record);
    await store.touch(project.id);
    store.audit(project.id, {
      actor: "agent",
      action: "check/run",
      target: record.id,
      detail: { obligationId, checker: checkerName, verdict: record.verdict },
    });
    return { check: record, obligation: obligation.id };
  }

  /**
   * 循环状态：轮次、停止条件、未关闭义务。
   * @param {string} projectId
   * @param {Record<string, any>} [stop]
   * @returns {Promise<Record<string, any>>}
   */
  async function loopStatus(projectId, stop) {
    const project = requireProject(projectId);
    const data = store.readAll(project.id);
    const summary = summarizeRuns({
      builds: data.builds,
      checks: data.checks,
      obligations: data.obligations,
    });
    const verdict = evaluateStop({
      builds: data.builds,
      checks: data.checks,
      openObligations: summary.obligations.open,
      stop,
    });
    return {
      ...summary,
      stop: verdict,
      openObligations: data.obligations.filter((item) => item.status === "open"),
    };
  }

  /**
   * 端到端一轮：起 builder（可选）→ 等它停 → 构建 → 检查 → 关闭 → 报告停止条件。
   * 这是 spec 里「builder 停下 → 自动 build → 自动 check」的落点。
   * @param {string} projectId
   * @param {{
   *   builder?: {
   *     cwd: string, prompt?: string, featureIds?: string[], timeoutMs?: number,
   *     allowResearchTier?: boolean, reason?: string,
   *   },
   *   command?: string, cwd?: string, maxRounds?: number, timeoutMs?: number,
   *   stop?: Record<string, any>,
   * }} input
   * @returns {Promise<Record<string, any>>}
   */
  async function runCycle(projectId, input) {
    const project = requireProject(projectId);
    /** @type {Record<string, any> | null} */
    let builder = null;
    if (input?.builder != null) {
      const started = await startBuilder(project.id, {
        cwd: input.builder.cwd,
        prompt: input.builder.prompt,
        featureIds: input.builder.featureIds,
        allowResearchTier: input.builder.allowResearchTier,
        reason: input.builder.reason,
      });
      const awaited = await awaitBuilder(project.id, {
        sessionId: started.builder.sessionId,
        timeoutMs: input.builder.timeoutMs ?? 120_000,
      });
      builder = {
        sessionId: started.builder.sessionId,
        claims: started.builder.claims,
        reason: awaited.reason,
      };
    }
    const command = input?.command;
    if (typeof command !== "string" || command.trim() === "") {
      throw new CasefileInputError("invalid-input", "runCycle 需要 command（构建命令）");
    }
    // L3 无人值守：预算与"任一失败即停"在循环前/后强制生效，不可由调用方放宽。
    const autonomy = normalizeAutonomy(project.autonomy);
    /** @type {{ maxRounds: number, maxBuilds: number, maxWallClockMs: number } | null} */
    let budget = null;
    if (autonomy.level === "L3") {
      budget = normalizeBudget(autonomy.budget);
      const existing = store.readAll(project.id).builds;
      const preStop = evaluateBudget({
        builds: existing,
        startedAt: autonomy.unlockedAt,
        budget,
      });
      if (preStop.stop) {
        store.audit(project.id, {
          actor: "agent",
          action: "autonomy/stop",
          target: project.id,
          detail: { reason: preStop.reason, ...preStop.detail },
        });
        throw Object.assign(new Error(`L3 停止：${preStop.reason}`), {
          code: "autonomy-stop",
          reason: preStop.reason,
          detail: preStop.detail,
        });
      }
    }
    const loop = await advanceLoop(project.id, {
      command,
      cwd: input?.cwd,
      maxRounds: input?.maxRounds,
      timeoutMs: input?.timeoutMs,
      stop: input?.stop,
    });
    return {
      builder,
      loop,
      stop: loop.stop,
      summary: `${builder ? `builder ${builder.reason}；` : ""}${loop.summary}`,
    };
  }

  return {
    setAutonomy,
    autonomyStatus,
    advanceLoop,
    startBuilder,
    awaitBuilder,
    startBuild,
    runCheck,
    loopStatus,
    runCycle,
  };
}
