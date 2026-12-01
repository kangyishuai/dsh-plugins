// @ts-check
// **Preset 应用**：把「权限/工具/模型」预设真正作用到会话句柄上，并记录应用结果。
//
// 为什么从 service.js 抽出来：这条路径是「新建线程/协调者」的第二步（第一步在
// `thread-provisioning.js`），它的复杂度全在**句柄的获取与降级**——宿主句柄拿不到时要退回
// 会话级参数（fallback），失败要如实返回而不是假装应用成功。抽出来之后：
//   - 「怎么拿句柄、拿不到怎么降级」只在一处；
//   - `presetApplied` 的记账与 `permissionPresets` 的白名单同源，漂移面收敛。
//
// 依赖面全部是端口：取 store、宿主服务、会话控制器、句柄缓存、preset 应用状态与权限白名单。

import {
  fallbackSessionEvents,
  INHERIT_PRESET,
  planPresetApplication,
  verifyPresetApplication,
} from "./permission-narrow.js";

/**
 * 取宿主侧对某个会话的 override（拿不到就当没有）。
 * @param {any} service @param {string} method @param {any} session
 * @returns {string|undefined}
 */
function hostOverride(service, method, session) {
  if (!service || typeof service[method] !== "function") return undefined;
  try {
    const value = service[method](session);
    return typeof value === "string" && value !== "" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @param {{
 *   getStore: () => any,
 *   hostService: (name: string) => any,
 *   sessionController: () => any,
 *   sessionHandles: Map<string, any>,
 *   presetApplied: Map<string, any>,
 *   permissionPresets: () => any,
 * }} input
 */
export function createPresetApplication(input) {
  const {
    getStore,
    hostService,
    sessionController,
    sessionHandles,
    presetApplied,
    permissionPresets,
  } = input;

  /**
   * 取会话句柄：先缓存，再试 `sessions` 注册表，最后 `sessionController.resolveAgent`。
   * 三条路都不通就返回 undefined——调用方必须如实标「待应用」，不许假装已生效。
   * @param {string} sessionId
   * @returns {Promise<any|undefined>}
   */
  async function sessionHandleFor(sessionId) {
    const cached = sessionHandles.get(sessionId);
    if (cached) return cached;
    const sessions = hostService("sessions");
    if (sessions && typeof sessions === "object") {
      for (const method of ["get", "lookup", "resolve"]) {
        const fn = /** @type {any} */ (sessions)[method];
        if (typeof fn !== "function") continue;
        try {
          const found = await fn.call(sessions, sessionId);
          if (found && typeof found.append === "function") {
            sessionHandles.set(sessionId, found);
            return found;
          }
        } catch {
          /* 这条获取路径不通就试下一条 */
        }
      }
    }
    const sc = sessionController();
    const resolveAgent = /** @type {any} */ (sc)?.resolveAgent;
    if (typeof resolveAgent === "function") {
      try {
        const resolved = await resolveAgent.call(sc, sessionId);
        const session = resolved?.agent?.session;
        if (session && typeof session.append === "function") {
          sessionHandles.set(sessionId, session);
          return session;
        }
      } catch {
        /* agent 可能还是懒创建的：留给 agent/created 钩子或「应用」按钮重试 */
      }
    }
    return undefined;
  }

  /**
   * 兜底路径的回读：approval/sandbox 的 override（都收 Session，见 runtime §12）。
   * @param {any} session
   * @returns {{ sandbox: string, approval: string }|undefined}
   */
  function sessionOverrideSpec(session) {
    const approval = hostOverride(hostService("approval"), "overrideOf", session);
    const sandbox = hostOverride(hostService("sandboxPolicy"), "overrideOf", session);
    if (approval === undefined && sandbox === undefined) return undefined;
    return { approval: approval ?? "", sandbox: sandbox ?? "" };
  }

  /**
   * F52：给一个会话套用项目档位（并回读）。返回的结构就是证据：
   * `targetPreset` / `currentPreset` / `mode` / `ok` / `reason`。
   * @param {string} projectId @param {string} sessionId @param {string} kind
   * @returns {Promise<any>}
   */
  async function applyPresetToSession(projectId, sessionId, kind) {
    const store = getStore();
    const project = store.getProject(projectId);
    const targetPreset = typeof project?.preset === "string" ? project.preset : "";
    const record = {
      sessionId,
      kind,
      projectId,
      targetPreset,
      currentPreset: "",
      mode: "",
      ok: false,
      reason: "",
      at: new Date().toISOString(),
    };
    if (targetPreset === INHERIT_PRESET) {
      record.ok = true;
      record.mode = "inherit";
      record.reason = "inherit-host-default";
      presetApplied.set(sessionId, record);
      return record;
    }
    const presets = permissionPresets();
    if (!presets) {
      record.reason = "permission-presets-unavailable";
      presetApplied.set(sessionId, record);
      return record;
    }
    const session = await sessionHandleFor(sessionId);
    if (!session) {
      record.reason = "session-handle-unavailable";
      presetApplied.set(sessionId, record);
      store.appendAudit({
        action: "preset/pending",
        projectId,
        sessionId,
        kind,
        preset: targetPreset,
      });
      store.save();
      return record;
    }
    let names = [];
    try {
      const catalog = presets.catalog();
      names = (Array.isArray(catalog?.options) ? catalog.options : []).map(
        (/** @type {any} */ option) =>
          typeof option === "string" ? option : String(option?.value ?? ""),
      );
    } catch {
      names = [];
    }
    let spec;
    try {
      spec = typeof presets.resolve === "function" ? presets.resolve(targetPreset) : undefined;
    } catch {
      spec = undefined;
    }
    const plan = planPresetApplication({
      preset: targetPreset,
      catalogNames: names,
      fallbackSpec: spec,
    });
    try {
      if (plan.mode === "preset" && typeof presets.set === "function") {
        presets.set(session, plan.name);
        record.mode = "preset";
      } else if (plan.mode === "fallback") {
        // 没有匹配档位：用两个会话事件兜底（公开 Session API，不引宿主包）
        for (const event of fallbackSessionEvents(plan.spec))
          session.append(event.type, event.payload);
        record.mode = "fallback";
      } else {
        record.mode = "invalid";
        record.reason = plan.mode === "invalid" ? plan.reason : "preset/set-unavailable";
      }
    } catch (error) {
      record.mode = record.mode || "error";
      record.reason = String(/** @type {any} */ (error)?.message ?? error).slice(0, 160);
    }
    // 回读：preset 路径读 `current(session)`；兜底路径读 approval/sandbox 的 override
    try {
      const currentPreset = String(presets.current?.(session) ?? "");
      record.currentPreset = currentPreset;
      const currentSpec = record.mode === "fallback" ? sessionOverrideSpec(session) : undefined;
      const verdict = verifyPresetApplication({
        targetPreset,
        currentPreset,
        targetSpec: spec,
        currentSpec,
      });
      record.ok = verdict.ok;
      if (!verdict.ok && record.reason === "") record.reason = verdict.reason;
    } catch (error) {
      record.reason = `preset/readback-failed:${String(/** @type {any} */ (error)?.message ?? error).slice(0, 120)}`;
    }
    presetApplied.set(sessionId, record);
    store.appendAudit({
      action: record.ok ? "preset/applied" : "preset/apply-failed",
      projectId,
      sessionId,
      kind,
      preset: targetPreset,
      current: record.currentPreset,
      mode: record.mode,
      reason: record.reason,
    });
    store.save();
    return record;
  }

  return { applyPresetToSession, sessionHandleFor, sessionOverrideSpec };
}
