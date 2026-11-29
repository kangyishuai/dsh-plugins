// @ts-check
// **`/advisor` 命令处理**：解析子命令 → 改设置 / 跑顾问 / 出报告 / 体检 → 拼回执文本。
//
// 为什么单独一个模块（ADR 0028 判据 1）：这 120 行分支原先长在 `AdvisorService` 里，和 RPC 声明、
// 构造逻辑挤在一起；它**不碰服务的内部状态**，只依赖注入进来的能力（设置读写、台账、顾问调用、
// 文案、结果描述）。搬出来之后：① service 只剩 RPC 与装配；② 子命令分支能脱离宿主实例阅读；
// ③ 新增子命令时改动收敛在这一个文件。
//
// 依赖由调用方显式传入：不 import 服务的任何东西，也不碰 `this`。
import { commandReply } from "./command-text.js";
import { isConfigured } from "./settings.js";

/** 体检结果的状态图标（纯展示，无状态）。 @param {string} status */
function iconOf(status) {
  return status === "pass" ? "✅" : status === "warn" ? "⚠️" : "❌";
}

/**
 * 构造 `/advisor` 命令处理函数。
 * @param {{ deps: any }} input
 * @returns {(invocation: any) => Promise<any>}
 */
export function createCommandHandler(input) {
  const deps = input.deps;
  return async function handleCommand(invocation) {
    const raw = typeof invocation?.rawInput === "string" ? invocation.rawInput.trim() : "";
    const session = invocation?.agent?.session;
    const sessionId = typeof session?.id === "string" ? session.id : "";
    const settings = await deps.currentSettings();
    /**
     * 所有回执的第一行都是**原始命令行**（审计 USIM-U2-07）：宿主的通用命令卡片只显示
     * 命令名（`advisor`）、不显示用户敲的子命令；单行 summary 还会被 CSS 省略号截断。
     * 所以文本本身必须自带「我敲了什么」，插件自己的命令卡片再把正文完整展开。
     * @param {"success" | "error"} kind
     * @param {string} text
     * @returns {{ kind: "success" | "error", text: string }}
     */
    const reply = (kind, text) => ({ kind, text: commandReply(raw, text) });

    if (raw === "" || raw === "status") {
      return reply("success", await deps.statusText(settings, sessionId));
    }
    if (raw === "on") {
      // 没配模型时**不写 mode**：旧实现先把保存值改成 advisory 再报错，结果是设置页
      // 显示「模式：顾问」、实际生效是 off（审计 USIM-U2-08 的根因）。
      if (!isConfigured(settings)) {
        return reply(
          "error",
          "还没有选顾问模型。用 /advisor 打开选择器，或 /advisor <provider>/<model> 直接指定。",
        );
      }
      const next = await deps.writeSettings({ mode: "advisory" });
      return reply("success", `顾问已开启（${next.provider}/${next.model}）。`);
    }
    if (raw === "off") {
      await deps.writeSettings({ mode: "off" });
      return reply("success", "顾问已关闭（/advisor on 重新开启）。");
    }
    if (raw === "shadow") {
      await deps.writeSettings({ mode: "shadow" });
      return reply("success", "已切到 shadow 模式：照常调用并记账，但不把建议回灌给模型。");
    }
    if (raw === "ask") {
      if (session === undefined) return reply("error", "当前没有会话。");
      const result = await deps.runAdvisor({ session, trigger: "manual" });
      return reply(result.status === "reviewed" ? "success" : "error", deps.describeResult(result));
    }
    if (raw === "cancel") {
      const controller = deps.adviceState.inflight.get(sessionId);
      if (controller === undefined) return reply("error", "没有在途的顾问征询。");
      try {
        controller.abort(new Error("user cancelled"));
      } catch (_error) {
        /* 已中止 */
      }
      return reply("success", "已取消本次顾问征询。");
    }
    if (raw === "confirm") {
      if (!isConfigured(settings)) return reply("error", "还没选顾问模型。");
      const list = Array.isArray(settings.confirmedHosts) ? settings.confirmedHosts : [];
      const next = list.includes(settings.provider) ? list : [...list, settings.provider];
      await deps.writeSettings({ confirmedHosts: next });
      return reply(
        "success",
        `已允许把会话内容发送到「${settings.provider}」（可随时在设置里清空 confirmedHosts）。`,
      );
    }
    if (raw === "preview") {
      const preview = await deps.previewText(session, settings);
      return reply("success", preview);
    }
    if (raw === "report all") {
      const totals = await deps.ledger.adviceTotals();
      if (totals.total === 0) return reply("success", "还没有任何建议记录。");
      /** @param {Record<string, number>} map */
      const fmt = (map) =>
        Object.entries(map)
          .map(([key, value]) => `${key} ${value}`)
          .join(" · ");
      const days = Object.entries(totals.byDay)
        .sort((a, b) => (a[0] < b[0] ? 1 : -1))
        .slice(0, 7);
      return reply(
        "success",
        [
          "顾问报告（跨会话）",
          `累计 ${totals.total} 条建议`,
          `严重度：${fmt(totals.bySeverity)}`,
          `模型：${fmt(totals.byModel)}`,
          `最近 7 天：${days.map(([day, count]) => `${day} ${count}`).join(" · ")}`,
          `账本：${deps.ledger.advicePath}`,
        ].join("\n"),
      );
    }
    if (raw === "report") {
      return reply("success", await deps.reportText(session));
    }
    if (raw === "doctor") {
      const checks = await deps.doctorChecks(sessionId);
      return reply(
        "success",
        checks
          .map((/** @type {any} */ check) => `${iconOf(check.status)} ${check.message}`)
          .join("\n"),
      );
    }

    // <provider>/<model> [effort]
    const parts = raw.split(/\s+/u);
    const routePart = parts[0] ?? "";
    const slash = routePart.indexOf("/");
    if (slash <= 0) {
      return reply(
        "error",
        `无法识别的参数：${raw}。可用：status / on / off / shadow / ask / cancel / report / doctor / confirm / preview / <provider>/<model>`,
      );
    }
    const provider = routePart.slice(0, slash);
    const model = routePart.slice(slash + 1);
    const effort = parts[1] ?? "";
    const saved = await deps.setModel({ provider, model, reasoningEffort: effort });
    if (!saved.ok) return reply("error", saved.message);
    return reply(
      "success",
      `顾问已设为 ${provider}/${model}${effort === "" ? "" : ` · 思考档 ${effort}`}（下一次征询生效）。`,
    );
  };
}
