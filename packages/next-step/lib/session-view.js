// @ts-check
// **纯适配层**：把「模型路由 / 界面语言」这些宿主侧概念翻译成本插件内部需要的形状。
// （「取 live 会话」留在 service 里：它要抛 `RemoteError`，属于 RPC 界面的一部分。）
//
// 这两个函数原本长在 service 类上（夹在几百行 RPC 转发中间），却**不碰本类任何状态**——只依赖
// 「宿主能力」与「配置」。这里进一步把能力显式传进来（`services` / `config`），于是本模块**不 import
// 任何东西**，可以直接单测。
/**
 * 选路：设置显式指定 > 会话当前模型 > 全局默认。
 * @param {{ agents?: any, agentDefaultModel?: any }} services
 * @param {any} session
 * @param {any} settings
 * @returns {{ provider: string, model: string }}
 */
export function routeFor(services, session, settings) {
  if (settings.provider !== "" && settings.model !== "") {
    return { provider: settings.provider, model: settings.model };
  }
  const agents = services.agents;
  const current = agents?.get?.(session.id)?.model?.current?.();
  if (typeof current?.provider === "string" && typeof current?.model === "string") {
    return { provider: current.provider, model: current.model };
  }
  const fallback = services.agentDefaultModel?.currentSelection?.();
  if (typeof fallback?.provider === "string" && typeof fallback?.model === "string") {
    return { provider: fallback.provider, model: fallback.model };
  }
  throw new Error("no model route is available for the suggestion call");
}

/** 界面语言（只用来自解释提示词，不参与校验）。 @param {any} config @returns {string} */
export function localeName(config) {
  const configured = typeof config.locale === "string" ? config.locale : "";
  return configured === "" ? "auto" : configured;
}
