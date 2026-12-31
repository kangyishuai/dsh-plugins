// @ts-check
// **线程 / 协调者创建**：把「建会话 + 隔离 worktree + 应用 preset + 挂上下文」收成两个入口。
//
// 为什么从 service.js 抽出来：这两条路径是「用户点一下新建」背后的全部编排——建会话、选模型、
// 建隔离工作区、应用 preset、挂协调者工具；失败要尽量回滚（会话建了但 preset 失败时不能留半成品）。
// 抽出来之后，「创建」的失败语义与回滚顺序集中在一处，service 只做 Remote 转发。
//
// 依赖面显式注入（全部是端口）：取 store、数据根、等宿主就绪、会话控制器、工作区注册表、
// 协调者工具挂载、以及 preset 应用/warmup 两个动作。

import {
  checkThreadBudget,
  checkTokenBudget,
  checkWeeklyTokenBudget,
  startOfWeek,
} from "./budget.js";
import { runCommand } from "./exec.js";
import { projectCwd } from "./paths.js";
import { ensureProjectWorkspaceDirSync } from "./private-storage.js";
import { createIsolatedThread } from "./thread.js";
import { selectModelParams, selectThreadModelCore } from "./write-paths.js";

/** 跑一次 git（失败由调用方降级，不在这里抛）。 */
async function runGit(/** @type {string[]} */ args, /** @type {string} */ cwd) {
  return runCommand("git", args, { cwd });
}

/**
 * @param {{
 *   getStore: () => any,
 *   dataRoot: string,
 *   waitServices: () => Promise<void>,
 *   sessionController: () => any,
 *   workspaceRegistry: () => any,
 *   applyPresetToSession: (projectId: string, sessionId: string, preset: any) => Promise<any>,
 *   warmUpCoordinator: (projectId: string, sessionId: string) => Promise<any>,
 * }} input
 */
export function createThreadProvisioning(input) {
  const {
    getStore,
    dataRoot,
    waitServices,
    sessionController,
    workspaceRegistry,
    applyPresetToSession,
    warmUpCoordinator,
  } = input;

  /**
   * F24：给一个线程换模型 / effort（转 `session/selectModel`），**回读** `modelSelection`。
   * @param {string} projectId
   * @param {string} sessionId
   * @param {{ provider?: string, model?: string, reasoningEffort?: string }} input
   */
  async function selectThreadModel(projectId, sessionId, input) {
    await waitServices();
    return selectThreadModelCore({
      store: getStore(),
      sessionController: sessionController,
      projectId,
      sessionId,
      input,
    });
  }

  /**
   * 建一个线程（尽力隔离到独立 worktree）。
   * @param {string} projectId
   * @param {string} task
   */
  async function createThread(projectId, task) {
    await waitServices();
    const store = getStore();
    // 预算闸：暂停/归档、每日线程数、并发数。拒绝时给可读原因，不静默降级。
    const project = store.getProject(projectId);
    if (!project) throw new Error(`projects: unknown project ${projectId}`);
    const nowMs = Date.now();
    const tokenVerdict = checkTokenBudget({
      dailyTokens: project.budget?.dailyTokens,
      usedTokens: store.tokenUsageToday(projectId, nowMs),
    });
    // 周预算（规格 §7.7.4）：按自然周（周一 00:00 起）聚合
    const weekVerdict = checkWeeklyTokenBudget({
      weeklyTokens: project.budget?.weeklyTokens,
      usedTokens: store.tokenUsageSince(projectId, startOfWeek(nowMs)),
    });
    if (!tokenVerdict.ok) {
      store.appendAudit({ action: "thread/rejected", projectId, reason: tokenVerdict.reason });
      store.save();
      throw new Error(
        `projects: ${tokenVerdict.reason} (used=${tokenVerdict.used}, limit=${tokenVerdict.limit})`,
      );
    }
    if (!weekVerdict.ok) {
      store.appendAudit({ action: "thread/rejected", projectId, reason: weekVerdict.reason });
      store.save();
      throw new Error(
        `projects: ${weekVerdict.reason} (used=${weekVerdict.used}, limit=${weekVerdict.limit})`,
      );
    }
    const verdict = checkThreadBudget({
      project,
      threads: store.listThreads(projectId),
      now: nowMs,
    });
    if (!verdict.ok) {
      store.appendAudit({ action: "thread/rejected", projectId, reason: verdict.reason });
      store.save();
      throw new Error(
        `projects: ${verdict.reason} (today=${verdict.used.today}, running=${verdict.used.running})`,
      );
    }
    const sc = sessionController();
    if (!sc) throw new Error("projects: session controller unavailable");
    const thread = await createIsolatedThread({
      store,
      dataRoot: dataRoot,
      projectId,
      deps: {
        runGit: runGit,
        createSession: async (/** @type {{cwd: string}} */ request) => {
          const created = await sc.create({ cwd: request.cwd });
          // 成功也要留痕：面板建线程不写审计的话，"可审计"就只是句口号（走查发现）
          store.appendAudit({
            action: "thread/created",
            projectId,
            sessionId: String(created.sessionId),
            isolated: created.isolated === true,
            task: String(task ?? "").slice(0, 120),
          });
          store.save();
          return { sessionId: String(created.sessionId) };
        },
      },
    });
    // 行标题优先展示用户写的任务：宿主投影标题可能是首个工具名（真机审查抓到的 P1）
    store.setThreadTask(thread.sessionId, String(task ?? ""));
    store.save();
    // F52：新线程会话套用项目权限档位（默认 null = 继承宿主，什么都不做）
    if (typeof project.preset === "string" && project.preset !== "") {
      try {
        await applyPresetToSession(projectId, thread.sessionId, "thread");
      } catch (error) {
        store.appendAudit({
          action: "preset/pending",
          projectId,
          sessionId: thread.sessionId,
          reason: String(/** @type {any} */ (error)?.message ?? error).slice(0, 160),
        });
        store.save();
      }
    }
    // F42：新线程套用项目级默认模型 / effort（空串 = 继承宿主默认，不强行 selectModel）
    const defaults = project.threadDefaults ?? { provider: "", model: "" };
    if (String(defaults.provider ?? "") !== "" && String(defaults.model ?? "") !== "") {
      try {
        await selectThreadModel(projectId, thread.sessionId, {
          provider: defaults.provider,
          model: defaults.model,
          reasoningEffort: defaults.reasoningEffort || undefined,
        });
      } catch (error) {
        const reason = String(/** @type {any} */ (error)?.message ?? error).slice(0, 160);
        store.appendAudit({
          action: "thread/model-default-failed",
          projectId,
          sessionId: thread.sessionId,
          reason,
        });
        store.save();
        // AUD-PROJ-24：以前只写审计——用户以为「项目默认模型」生效了，实际跑宿主默认。
        // 把失败原因带到回执上，面板据此提示（真实数据里这件事发生过 5 次）。
        /** @type {any} */ (thread).modelWarning = reason;
      }
    }
    if (typeof task === "string" && task.trim() !== "") {
      try {
        await sc.prompt(
          {
            requestId: `projects-thread-${Date.now()}`,
            sessionId: thread.sessionId,
            mode: "queue",
            content: [{ type: "text", text: task }],
          },
          new AbortController().signal,
        );
      } catch (error) {
        // 线程建成功、任务从没送达：以前完全静默，用户看到一条永远 idle 的线程
        const reason = String(/** @type {any} */ (error)?.message ?? error).slice(0, 160);
        store.appendAudit({
          action: "thread/prompt-failed",
          projectId,
          sessionId: thread.sessionId,
          reason,
        });
        store.save();
        /** @type {any} */ (thread).promptFailed = true;
        // 结构化原因与「人类可读的 warning」分开：**界面按 flag + 原因字段判断**，
        // `warning` 只给工具/日志用（以前客户端靠 `"prompt-failed:"` 前缀反解，等于把文案当协议）。
        /** @type {any} */ (thread).promptFailureReason = reason;
        thread.warning = `prompt-failed: ${reason}`;
      }
    }
    return thread;
  }

  /**
   * 真正的协调器创建逻辑（只由 ensureCoordinator 调用，保证单飞）。
   * @param {string} projectId
   */
  async function createCoordinator(projectId) {
    const store = getStore();
    const project = store.getProject(projectId);
    if (!project) throw new Error(`projects: unknown project ${projectId}`);
    if (typeof project.coordinatorSessionId === "string" && project.coordinatorSessionId !== "") {
      return { sessionId: project.coordinatorSessionId, created: false };
    }
    const sc = sessionController();
    if (!sc) throw new Error("projects: session controller unavailable");
    // AUD-PROJ-01：无目录项目以前把 **插件数据根** 当协调者 cwd（projects.json / trash/ /
    // 其它项目的记忆与规则都在那儿，默认档案又是 danger-full-access）。统一走 projectCwd：
    // 绑了目录用 dirs[0]，没绑就用该项目的专用工作区 `<dataRoot>/workspaces/<id>`。
    const cwd = projectCwd(project, dataRoot);
    if (cwd === dataRoot) {
      // 兜底短路：真出现「专用工作区等于数据根」的异常输入，宁可不建也不把数据根交出去。
      throw new Error("projects: refusing to use the plugin data root as a session cwd");
    }
    // 无目录项目才需要建目录（专用工作区不会预先存在）；绑了目录就用用户的目录，不动它。
    if (!Array.isArray(project.dirs) || project.dirs.length === 0) {
      ensureProjectWorkspaceDirSync(dataRoot, projectId);
    }
    const created = await sc.create({ cwd });
    const sessionId = String(created.sessionId);

    // 把协调器会话挂进对应目录的 workspace，让它成为「正常工作区会话」。
    // 依据 runtime §11.21：裸会话拿不到运行时上下文提醒，于是项目上下文/人格都进不去。
    // 失败不阻断（协调器仍可用，只是暂时没有上下文）。
    try {
      const registry = workspaceRegistry();
      if (registry && typeof registry.create === "function") {
        const ws = await registry.create(cwd, project.name);
        if (ws && typeof ws.attachSession === "function") {
          await ws.attachSession(sessionId);
          store.appendAudit({
            action: "coordinator/workspace",
            projectId,
            sessionId,
            result: "attached",
          });
        }
      }
    } catch (error) {
      store.appendAudit({
        action: "coordinator/workspace",
        projectId,
        sessionId,
        result: "skipped",
        reason: String(/** @type {any} */ (error)?.message ?? error).slice(0, 160),
      });
    }

    store.updateProject(projectId, { coordinatorSessionId: sessionId });
    store.appendAudit({ action: "coordinator/created", projectId, sessionId });
    store.save();
    // F52：协调器会话同样套用项目档位（句柄拿不到就标 pending，等 agent/created 或「应用」按钮补）
    if (typeof project.preset === "string" && project.preset !== "") {
      try {
        await applyPresetToSession(projectId, sessionId, "coordinator");
      } catch (error) {
        store.appendAudit({
          action: "preset/pending",
          projectId,
          sessionId,
          reason: String(/** @type {any} */ (error)?.message ?? error).slice(0, 160),
        });
        store.save();
      }
    }
    // F42：协调器会话也要套用项目级默认模型 / effort（空串 = 继承宿主默认）。
    // 少了这一步，宿主默认模型若是严格校验的供应商，协调者一开会话就 400
    // （真机：deepseek-official 拒绝 REA MCP 的 pattern 里孤立代理项转义）。
    // 协调者用**自己的**默认模型（与线程分开），没设就继承宿主默认。
    const coordinatorDefaults = project.coordinatorDefaults ?? { provider: "", model: "" };
    if (
      String(coordinatorDefaults.provider ?? "") !== "" &&
      String(coordinatorDefaults.model ?? "") !== ""
    ) {
      try {
        // 直接调宿主 selectModel：协调者不是「线程」，走 selectThreadModel 会找不到线程记录
        // （真机审计原文：projects: unknown thread session-…）。
        await sc.selectModel(
          selectModelParams(
            sessionId,
            coordinatorDefaults.provider,
            coordinatorDefaults.model,
            coordinatorDefaults.reasoningEffort || "",
          ),
          new AbortController().signal,
        );
        store.appendAudit({
          action: "coordinator/model-default",
          projectId,
          sessionId,
          provider: coordinatorDefaults.provider,
          model: coordinatorDefaults.model,
        });
        store.save();
      } catch (error) {
        store.appendAudit({
          action: "coordinator/model-default-failed",
          projectId,
          sessionId,
          reason: String(/** @type {any} */ (error)?.message ?? error).slice(0, 120),
        });
        store.save();
      }
    }
    // 显式挂人格：agent 是懒创建的，靠 agent/created 钩子会受时序影响。
    // 这里主动预热一轮（轻量文本）并在几秒内重试挂载；失败只记审计，不阻断。
    const attached = await warmUpCoordinator(projectId, sessionId);
    return { sessionId, created: true, personaAttached: attached };
  }

  return { createThread, createCoordinator, selectThreadModel };
}
