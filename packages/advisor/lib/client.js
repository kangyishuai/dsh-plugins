// @ts-check
// client 半：classic script，以 window.__ModuleLoader__.load 注册 factory，不能使用 import / JSX。
// 功能：
// A. 装饰 `/advisor` 命令：popupSelect 列出「宿主已配置」的顾问候选（当前 / 各路由模型 / off / 去配置），
//    每次打开都重新走 advisor/candidates RPC，绝不跨次缓存路由或模型。
// B. 选中反馈：advisor/setModel 的结果（成功或结构化的失败原因）通过 shell.overlay 里右下角的
//    一行轻量提示显示，4 秒后自动消失；默认不渲染任何东西。
// C. 所有宿主调用都走 ctx.connection.rpc.call("/api", "advisor/<method>", { args: { request } })，
//    client 不直连 llm 服务。任何一路失败（服务缺失、RPC 抛错、返回畸形）都降级成一个引导选项，
//    options 永远 resolve 数组、onSelect 永不抛错。
// 参考：packages/session-rewind/lib/client.js（commandUi.decorate + popupSelect 样本）、
// packages/next-step/lib/client.js（callRemote 信封解包）、packages/session-delete/lib/client.js（toast）。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-advisor",
  factory(require) {
    const module = { exports: /** @type {any} */ ({}) };
    const exports = module.exports;

    /** @type {any} */
    let React = require("react");
    // chunk 就绪版本：惰性包装在 chunk 到达后必须**主动触发一次重渲染**，否则会永远停在 null
    // （真机冒烟实测：设置分节在 chunk 就绪后仍不出现）。
    let chunkReadyVersion = 0;
    /** @type {Set<() => void>} */
    const chunkReadyListeners = new Set();

    function markChunkReady() {
      chunkReadyVersion += 1;
      for (const listener of chunkReadyListeners) listener();
    }

    /** 订阅「chunk 已就绪」；包装组件里调用，chunk 到达后触发重渲染。 */
    function useChunkReady() {
      React.useSyncExternalStore(
        (/** @type {() => void} */ onChange) => {
          chunkReadyListeners.add(onChange);
          return () => chunkReadyListeners.delete(onChange);
        },
        () => chunkReadyVersion,
      );
    }

    // ADR 0030 Stage 5a：设置分节住在 chunk 里（`lib/client.advisor-settings.js`）。
    /** @type {any} */
    let advisorSettingsModule = null;
    /** @type {any} */
    let advisorFieldsModule = null;
    /** @type {any} */
    let buildAdvisorFields = null;
    /** @type {any} */
    let advisorSettingsComponent = null;

    let h = React.createElement;

    /** locale 命名空间：必须与 locale/*.json 顶层键、slot descriptor 的 locale 一致。 */
    let NS = "advisor";
    /** 插件标识：样式标签的归属，桌面端只读回归靠 style[data-plugin] 判断 client 半已加载。 */
    let PLUGIN_ID = "@kangyishuai/dsh-advisor";
    /** 命令名：与 host 半 `commands.register()` 的 name 一致（commandview 的 entryKey）。 */
    let COMMAND_NAME = "advisor";
    /**
     * 最近一条命令回执（只给 `__test` 断言用；不参与渲染，也不跨会话累积）。
     * @type {{ tone: "ok" | "error", text: string } | null}
     */
    let lastCommandReceipt = null;
    /** 轻量提示停留时间；到点后把自己清掉。 */
    let TOAST_MS = 4000;
    /**
     * toast / 命令回执的定位常量（见 `toastBottomOffset`）。
     *
     * 真机 bug（发版后 1280×820）：toast 原来固定 `bottom:24px`，正好盖住 composer 的
     * 输入区（y=700–736）和发送按钮（y=748–782），回执一出现就点不到发送。改成贴着
     * composer 上沿摆放；窗口太矮时收缩回执，而不是整块顶出视口。
     */
    const TOAST_LAYOUT = {
      /** 量不到 composer 时的回退底距（与 CSS 的 bottom:24px 一致）。 */
      baseBottom: 24,
      /**
       * 回执底边与 `[data-composer-input]`（输入框）顶部的间距。
       *
       * 视觉目标是和 **composer 卡片上沿**留 8px。卡片自身在输入框上方还有一层内边距/边框
       * （0.2.2-rc.5 实测约 8px，见 docs/runtime/0.2.2-rc.5.md §23.9），量的是输入框而不是卡片，
       * 所以常量取 `8 + 8 = 16`：底边落在卡片顶上沿下方 8px。复审 nit（user-visible-nits §5.2）：
       * 原值 12 让卡片视觉间距只剩 4px，看起来像贴在输入框上。
       */
      gap: 16,
      /** 距视口上沿的最小留白。 */
      edge: 8,
      /** 窗口很矮时至少给回执留的可见高度（更矮就只能少遮一点算一点）。 */
      minVisible: 120,
      /** 回执头部 + 内边距预留（算正文可用高度用）。 */
      headReserve: 48,
      /** 正文高度下限，避免矮窗口里正文被压成一条线。 */
      bodyFloor: 60,
      /** 正文最大高度占视口的比例（与 CSS 的 42vh 一致）。 */
      bodyViewportRatio: 0.42,
    };
    /**
     * 设置分节「已保存」短暂态保留时长（ms）。生产 2500；单测通过
     * `__test.settingsSaveTiming.resetMs` 改短（[plugin-conventions §7.2.6]）。
     */
    const SETTINGS_SAVE_TIMING = { resetMs: 2500 };
    /**
     * 顾问线缓存：同一个 sessionId 的 in-flight Promise 与结果（带时间戳）。
     * 失败不进缓存（下一次挂载可以重试），页面刷新时整体失效；切会话是新的 key。
     * **必须带 TTL**：影子/答后建议在回合结束后才落盘，永久缓存会让顾问线永不出现。
     * @type {Map<string, { at: number, promise: Promise<any[]> }>}
     */
    let adviceCache = new Map();
    /** 缓存 TTL（毫秒）。 */
    let ADVICE_CACHE_TTL_MS = 3000;

    /** 简体中文字典（键集的事实来源）。 */
    /** @type {Record<string, string>} */
    let zh = {
      title: "让主模型在关键时刻咨询一个更强的顾问模型",
      "notReady.label": "顾问尚未就绪 · 打开 /advisor doctor",
      "notReady.detail": "宿主没有返回候选路由：插件可能未启用，或宿主 RPC 暂不可用",
      "group.current": "当前",
      "group.extras": "开关与配置",
      "current.detail": "本会话正在使用",
      "toast.current": "已经是当前顾问",
      "blocked.detail": "该路由当前不可用",
      "off.label": "不使用顾问（off）",
      "off.detail": "随时可用 /advisor 重新开启",
      "settings.label": "+ 添加或配置 provider…",
      "settings.detail": "打开 设置 → 模型",
      "settings.hint": "已把 /advisor doctor 放进输入框，回车查看下一步",
      "toast.settings": "请打开 设置 → 模型 添加或配置 provider",
      "search.placeholder": "搜索顾问模型…",
      "search.empty": "还没有可选的顾问模型",
      "search.noResults": "没有匹配的模型",
      "effort.auto": "自动",
      "toast.applied": "顾问已设为 {route}（思考档 {effort}），下一次征询生效",
      "toast.off": "顾问已关闭，随时可用 /advisor 重新开启",
      "toast.stale": "这项选择已过期，请重新打开 /advisor",
      "error.failed": "设置失败，请重试",
      "error.unreachable": "连不上宿主，稍后重试或运行 /advisor doctor",
      "error.malformed": "宿主返回了无法识别的结果，运行 /advisor doctor 查看诊断",
      "settings.title": "顾问",
      "settings.aria": "顾问设置",
      "settings.loading": "正在读取宿主设置…",
      "settings.retry": "重试",
      "settings.reload": "重新加载",
      "settings.save": "保存",
      "settings.saving": "保存中…",
      "settings.saved": "已保存",
      "settings.noChanges": "没有改动",
      "settings.group.privacy": "隐私",
      "settings.group.more": "更多设置",
      "settings.nav": "顾问",
      "settings.summary.mode": "模式",
      "settings.summary.route": "路由",
      "settings.summary.budget": "预算",
      "settings.route.unset": "还没选",
      "settings.budget.unlimited": "不限",
      "settings.mode": "模式",
      "settings.mode.offHint": "不发起任何征询，也不产生费用。",
      "settings.provider.empty": "（未选择）",
      "settings.provider.declared": "自定义",
      "settings.provider.none": "宿主没有返回任何路由（llm 服务不可用？）",
      "settings.provider.stale": "（当前值不在路由清单）",
      "settings.model.empty": "（未选择）",
      "settings.model.manual": "手填 model id",
      "settings.model.manualHint": "列表里没有时可直接手填；手填不校验是否在目录中。",
      "settings.model.loading": "正在读取模型…",
      "settings.model.pickProvider": "先选 provider",
      "settings.model.none": "该路由没有列出模型，可手填",
      "settings.model.stale": "（当前值不在模型清单）",
      "settings.effort": "思考档",
      "settings.effort.auto": "自动（模型默认）",
      "settings.effort.none": "该模型未声明思考档",
      "settings.effort.pickModel": "先选 model",
      "settings.effort.count": "模型声明了 {count} 个思考档",
      "settings.effort.stale": "（当前值不在模型声明里）",
      "settings.budget.range": "默认 {default} · 范围 {min}–{max}",
      "settings.budget.rangeUnlimited": "默认 {default} · 范围 {min}–{max}（0 = 不限）",
      "settings.budget.priceHint": "0 = 不算钱，只统计 token",
      "settings.scope": "发送范围",
      "settings.scope.offHint": "不发送任何会话内容。",
      "settings.advanced.temperatureEmpty": "不传",
      "settings.status.title": "状态摘要",
      "settings.status.calls": "累计调用 {count} 次",
      "settings.status.tokens": "in {input} / out {output} token",
      "settings.status.cost": "估算金额",
      "settings.status.costUnset": "未配置单价",
      "settings.status.last": "最近一次结果",
      "settings.status.skip": "最近跳过原因",
      "settings.status.ledger": "账本",
      "settings.status.none": "暂无",
      "settings.status.sep": "：",
      "settings.doctor": "诊断",
      "settings.doctor.run": "运行诊断",
      "settings.doctor.running": "诊断中…",
      "settings.doctor.empty": "没有返回检查项",
      "settings.error.unreachable": "宿主未响应，稍后重试",
      "settings.error.malformed": "宿主返回了无法识别的设置",
      "settings.error.models": "读取模型列表失败",
      "settings.error.modelInfo": "读取模型思考档失败",
      "settings.error.doctor": "诊断失败",
      "settings.error.save": "保存失败",
      "settings.error.saveHost": "保存失败：{message}",
      "tail.title": "顾问",
      "tail.severity.nit": "轻微",
      "tail.severity.concern": "关注",
      "tail.severity.blocker": "阻塞",
      "tail.declined": "顾问认为无需建议",
      "tail.empty": "（这条建议没有正文）",
      "tail.anchors": "证据锚点未对上（{checked} 条）",
      "tail.downgraded": "严重度已降级",
      "tail.aria": "顾问建议（点击展开或收起）",
      "tail.trace.label": "本次征询",
      "tail.trace.sep": "：",
      "tail.trace.chars": "{chars} 字符",
      "tail.trigger.tool": "模型发起",
      "tail.trigger.shadow": "影子",
      "tail.trigger.manual": "手动",
      "tail.trigger.postAnswer": "答后复查",
      "tail.trigger.other": "其他",
      "settings.postAnswer": "回合结束后自动复查",
      "settings.postAnswer.off": "不跑",
      "settings.postAnswer.card": "只记录一行",
      "settings.postAnswer.hint":
        "每轮回答后自动复查一次；只记录建议，不插回对话。会产生额外调用和费用。",
      "settings.advisorTools": "允许顾问读文件核实",
      "settings.advisorToolsHint":
        "允许顾问读取工作目录里的文件来核实结论（最多 5 个、只读）；会多一次模型调用。",
      "settings.budget.workspaceMaxCallsPerDay": "工作区每日调用上限",
      "settings.budget.workspaceHint": "工作区级，跨会话累计、按本地日重置",
      "settings.budget.poolLine": "工作区今日：{calls} 次 · ≈{cost}",
      "settings.budget.priceSource.builtin": "单价来源：内置参考价",
      "settings.budget.priceSource.settings": "单价来源：你设置的",
      "settings.budget.priceSource.none": "单价来源：未配置（只记 token）",
      "settings.advanced.allowedModels": "模型白名单",
      "settings.advanced.allowedModelsHint": "留空=不限制；可写 provider/model 或裸 model id",
      "settings.advanced.allowedModelsPlaceholder": "例如 deepseek/deepseek-chat, gpt-4o",
      "settings.preview": "发送预览",
      "settings.preview.run": "预览会发什么",
      "settings.preview.running": "预览中…",
      "settings.preview.title": "预览内容",
      "settings.preview.expand": "展开",
      "settings.preview.collapse": "收起",
      "settings.confirm": "跨 provider 发送",
      "settings.confirm.run": "确认跨 provider 发送",
      "settings.confirm.running": "确认中…",
      "settings.confirm.hint": "把当前 provider 加进确认名单；跨 provider 征询不再中断。",
      "settings.confirm.done": "已确认 {provider}",
      "settings.effective.aria": "生效状态",
      "settings.effective.on": "已生效",
      "settings.effective.shadow": "影子：只记账",
      "settings.effective.off": "已关闭",
      "settings.effective.off.unconfigured": "已关闭：未选择顾问模型",
      "settings.effective.off.mode": "已关闭：模式为 off",
      "settings.effective.note": "设置里保存的是偏好；这里显示的是真实生效状态。",
      "command.running": "正在运行…",
      "command.failed": "执行失败",
      "command.card.aria": "顾问命令输出",
      "receipt.title": "顾问命令回执",
      "receipt.close": "关闭回执",
      "settings.error.preview": "预览失败，稍后重试",
      "settings.error.confirm": "确认失败，稍后重试",
      "settings.tracePrompt": "记录发送内容",
      "settings.tracePrompt.preview": "首尾预览",
      "settings.tracePrompt.off": "不记录",
      "settings.tracePrompt.hint":
        "在会话记录里保留本次实际发送文本的首尾各 2,000 字符（脱敏后）；关掉后只记元数据。发送前脱敏关闭时，预览也会包含原文。",
      "settings.help.defaultPreview": "默认：首尾预览",
      "settings.currency": "币种",
      "settings.currency.USD": "美元（USD）",
      "settings.currency.CNY": "人民币（CNY）",
      "settings.currencyHint": "金额和单价按此币种填写；切换时会按汇率折算金额，保持真实价值不变。",
      "settings.currency.converted": "已按 1 USD = {rate} CNY 折算金额（尚未保存）。",
      "settings.usdToCny": "人民币汇率",
      "settings.usdToCnyHint":
        "1 USD = ? CNY；只在币种为人民币时用于换算。插件不联网取汇率，请手动维护。",
      "settings.unit.cny": "元",
      "settings.unit.cnyPerMTok": "元 / 百万 token",
      "settings.unit.cnyPerUsd": "元 / USD",
      "settings.budget.maxCostPerDay": "每日预算",
      "settings.budget.workspaceMaxCostPerDay": "工作区每日预算",
      "settings.budget.priceCacheReadPerMTok": "缓存读取单价",
      "settings.budget.priceCacheWritePerMTok": "缓存写入单价",
      "settings.budget.cachePriceHint":
        "缓存读取/写入的输入 token 单价（按当前币种 / 百万 token）；0 = 不计缓存部分。宿主只提供缓存读/写 token，没有缓存输出 token。",
      "settings.budget.cachePriceSource": "缓存单价",
      "settings.budget.cachePriceSource.settings": "用户设置",
      "settings.budget.cachePriceSource.none": "未配置（缓存 token 不计）",
      "settings.status.cache": "缓存 token：{read} read / {write} write",
      "settings.status.cacheUnpriced": "账本里有缓存 token，但缓存单价为 0：缓存部分没有计价。",
      "tail.trace.preview": "查看发送内容",
      "tail.trace.previewHide": "收起发送内容",
      "tail.trace.previewTruncated": "实际发送（脱敏后，首尾各 2,000 字符；共 {chars} 字符）",
      "tail.trace.previewFull": "实际发送（脱敏后，共 {chars} 字符）",
      "tail.trace.previewNone":
        "这条记录没有保存发送内容（可能是旧记录，或已在高级设置里关闭记录）。",
      "settings.desc": "基础设置开箱即用；高级项默认折叠。保存后的改动对下一次征询生效。",
      "settings.group.basic": "基础设置",
      "settings.group.budget": "预算与限额",
      "settings.group.advanced": "高级设置",
      "settings.mode.off": "关闭",
      "settings.mode.shadow": "影子",
      "settings.mode.advisory": "顾问",
      "settings.mode.shadowHint": "会调用顾问并记账，但不会把建议放进对话；适合先观察。",
      "settings.mode.advisoryHint": "会征询顾问，并把建议交给模型；模型可以采纳或忽略。",
      "settings.provider": "服务商",
      "settings.model": "模型",
      "settings.budget.maxCallsPerTurn": "每回合调用上限",
      "settings.budget.maxCallsPerSession": "每会话调用上限",
      "settings.budget.maxCallsPerHour": "每小时调用上限",
      "settings.budget.priceInputPerMTok": "输入单价",
      "settings.budget.priceOutputPerMTok": "输出单价",
      "settings.scope.off": "不发送",
      "settings.scope.summary": "摘要",
      "settings.scope.full": "完整",
      "settings.scope.summaryHint": "只发一段约 300 字的会话摘要，不发文件全文。",
      "settings.scope.fullHint": "发送完整上下文，按输入上限截断。",
      "settings.privacy.redact": "发送前脱敏",
      "settings.privacy.redactHint": "自动遮掉常见的密钥格式；不能保证全部遮住。",
      "settings.privacy.dedupe": "影子模式去重",
      "settings.privacy.dedupeHint": "影子模式下，相同的建议只记一次。",
      "settings.advanced.maxTokens": "输出上限",
      "settings.advanced.temperature": "随机性",
      "settings.advanced.temperatureHint": "留空 = 由模型决定；范围 0–2。",
      "settings.advanced.maxInputChars": "输入上限",
      "settings.advanced.sessionCap": "建议条数上限",
      "settings.off.title": "顾问已关闭",
      "settings.off.desc": "不会调用顾问，也不产生费用。",
      "settings.off.unconfigured": "还没有选择顾问模型。点「配置顾问」选择服务商和模型。",
      "settings.off.configured": "已配置：{provider} / {model}。启用后生效。",
      "settings.off.configure": "配置顾问",
      "settings.off.collapse": "收起配置",
      "settings.dirty": "有未保存的改动",
      "settings.advanced.intro": "以下都有合理默认值，通常不用改；改过的项会显示在标题上。",
      "settings.advanced.defaults": "默认值",
      "settings.advanced.changed": "{count} 项已修改",
      "settings.advanced.reset": "恢复默认",
      "settings.advanced.resetHint": "只重置高级字段，不影响模式、服务商、模型和隐私。",
      "settings.advanced.resetDone": "高级设置已恢复默认（尚未保存）。",
      "settings.advanced.more": "还有 {fields} 等冷门项；需要时可直接编辑设置文件。",
      "settings.advanced.moreFields": "tiers、pairingEnforcement、timeoutMs、immuneTurns",
      "settings.advanced.copyPath": "复制路径",
      "settings.advanced.copied": "已复制",
      "settings.advanced.copyFailed": "复制失败，请手动复制。",
      "settings.advanced.pathUnknown": "宿主没有返回设置文件路径。",
      "settings.advanced.dailyBudgetNote": "每日预算在基础设置里；这里是调用次数和工作区级限额。",
      "settings.group.model": "顾问模型",
      "settings.group.spend": "预算",
      "settings.group.limits": "调用限额",
      "settings.group.money": "单价",
      "settings.group.generation": "生成参数",
      "settings.group.delivery": "投递与行为",
      "settings.group.status": "状态与诊断",
      "settings.basic.budgetHint":
        "0 = 不限；默认 0，范围 0–10000（按当前币种）。切换币种会按汇率折算；更细的限额在高级设置里。",
      "settings.budget.maxCostHint": "每天最多花多少钱；0 = 不限。只有填了单价才会计算金额。",
      "settings.advanced.maxTokensHint": "单次回答最多生成多少 token；越大越贵。",
      "settings.advanced.maxInputCharsHint":
        "一次最多发送多少字符的会话内容；超出会保留首尾、省略中间。",
      "settings.advanced.sessionCapHint": "一个会话最多展示几条建议；到顶后只保留 blocker 级。",
      "settings.help.calls": "超过上限就跳过本次征询；0 = 不限。",
      "settings.help.tech": "技术名：{key}",
      "settings.help.open": "查看 {field} 的说明",
      "settings.help.defaultOn": "默认：开",
      "settings.help.defaultOff": "默认：关",
      "settings.help.defaultOffOption": "默认：不跑",
      "settings.help.defaultEmpty": "默认：不限制",
      "settings.help.defaultNotSent": "默认：不传（由模型决定）",
      "settings.unit.usd": "USD",
      "settings.unit.usdPerMTok": "USD / 百万 token",
      "settings.unit.tokens": "token",
      "settings.unit.chars": "字符",
      "settings.unit.calls": "次",
      "settings.unit.items": "条",
      "settings.paths.settings": "设置文件：{path}",
      "settings.paths.ledger": "账本：{path}",
    };

    /** 英文字典（键集必须与 zh 完全一致，locale/*.json 同步）。 */
    /** @type {Record<string, string>} */
    let en = {
      title: "Pair the main model with a stronger advisor model it can consult at key moments",
      "notReady.label": "Advisor is not ready · run /advisor doctor",
      "notReady.detail":
        "The host returned no candidate routes: the plugin may be disabled, or host RPC is unavailable",
      "group.current": "Current",
      "group.extras": "Toggle & configure",
      "current.detail": "In use in this session",
      "toast.current": "This is already the current advisor",
      "blocked.detail": "This route is unavailable right now",
      "off.label": "Turn the advisor off",
      "off.detail": "Reopen with /advisor at any time",
      "settings.label": "+ Add or configure a provider…",
      "settings.detail": "Open Settings → Models",
      "settings.hint": "Put /advisor doctor in the composer — press Enter to see the next step",
      "toast.settings": "Open Settings → Models to add or configure a provider",
      "search.placeholder": "Search advisor models…",
      "search.empty": "No advisor models are available yet",
      "search.noResults": "No matching models",
      "effort.auto": "auto",
      "toast.applied":
        "Advisor set to {route} (reasoning effort {effort}); effective on the next consultation",
      "toast.off": "Advisor turned off — reopen with /advisor at any time",
      "toast.stale": "This choice is stale — reopen /advisor",
      "error.failed": "Could not save the advisor; try again",
      "error.unreachable": "Cannot reach the host — try again later or run /advisor doctor",
      "error.malformed": "The host returned an unrecognized result — run /advisor doctor",
      "settings.title": "Advisor",
      "settings.aria": "Advisor settings",
      "settings.loading": "Reading host settings…",
      "settings.retry": "Retry",
      "settings.reload": "Reload",
      "settings.save": "Save",
      "settings.saving": "Saving…",
      "settings.saved": "Saved",
      "settings.noChanges": "No changes",
      "settings.group.privacy": "Privacy",
      "settings.group.more": "More settings",
      "settings.nav": "Advisor",
      "settings.summary.mode": "Mode",
      "settings.summary.route": "Route",
      "settings.summary.budget": "Budget",
      "settings.route.unset": "not chosen",
      "settings.budget.unlimited": "Unlimited",
      "settings.mode": "Mode",
      "settings.mode.offHint": "Never consult the advisor and never spend.",
      "settings.provider.empty": "(none)",
      "settings.provider.declared": "custom",
      "settings.provider.none": "The host returned no routes (llm service unavailable?)",
      "settings.provider.stale": "(current value is not in the route list)",
      "settings.model.empty": "(none)",
      "settings.model.manual": "Type a model id",
      "settings.model.manualHint":
        "Type an id if it is not listed; manual ids are not checked against the catalog.",
      "settings.model.loading": "Loading models…",
      "settings.model.pickProvider": "Pick a provider first",
      "settings.model.none": "This route lists no models — type one manually",
      "settings.model.stale": "(current value is not in the model list)",
      "settings.effort": "Reasoning effort",
      "settings.effort.auto": "Auto (model default)",
      "settings.effort.none": "This model declares no reasoning efforts",
      "settings.effort.pickModel": "Pick a model first",
      "settings.effort.count": "The model declares {count} reasoning efforts",
      "settings.effort.stale": "(current value is not declared by the model)",
      "settings.budget.range": "default {default} · range {min}–{max}",
      "settings.budget.rangeUnlimited": "default {default} · range {min}–{max} (0 = unlimited)",
      "settings.budget.priceHint": "0 = do not price tokens",
      "settings.scope": "Send scope",
      "settings.scope.offHint": "Send no conversation content.",
      "settings.advanced.temperatureEmpty": "not sent",
      "settings.status.title": "Status",
      "settings.status.calls": "{count} calls so far",
      "settings.status.tokens": "in {input} / out {output} tokens",
      "settings.status.cost": "Estimated cost",
      "settings.status.costUnset": "no prices configured",
      "settings.status.last": "Last result",
      "settings.status.skip": "Last skip reason",
      "settings.status.ledger": "Ledger",
      "settings.status.none": "none",
      "settings.status.sep": ": ",
      "settings.doctor": "Diagnostics",
      "settings.doctor.run": "Run diagnostics",
      "settings.doctor.running": "Running…",
      "settings.doctor.empty": "No checks returned",
      "settings.error.unreachable": "The host did not respond — try again later",
      "settings.error.malformed": "The host returned unrecognized settings",
      "settings.error.models": "Could not load the model list",
      "settings.error.modelInfo": "Could not load the model's reasoning efforts",
      "settings.error.doctor": "Diagnostics failed",
      "settings.error.save": "Could not save",
      "settings.error.saveHost": "Could not save: {message}",
      "tail.title": "Advisor",
      "tail.severity.nit": "nit",
      "tail.severity.concern": "concern",
      "tail.severity.blocker": "blocker",
      "tail.declined": "The advisor found nothing worth flagging",
      "tail.empty": "(this advice has no body)",
      "tail.anchors": "Evidence anchors did not match ({checked} checked)",
      "tail.downgraded": "Severity downgraded",
      "tail.aria": "Advisor advice (click to expand or collapse)",
      "tail.trace.label": "Consultation",
      "tail.trace.sep": ": ",
      "tail.trace.chars": "{chars} chars",
      "tail.trigger.tool": "model",
      "tail.trigger.shadow": "shadow",
      "tail.trigger.manual": "manual",
      "tail.trigger.postAnswer": "post-answer",
      "tail.trigger.other": "other",
      "settings.postAnswer": "Auto-review after each turn",
      "settings.postAnswer.off": "Do not run",
      "settings.postAnswer.card": "Record one line",
      "settings.postAnswer.hint":
        "Runs the advisor once after each answer; records advice only, never inserts it into the conversation. Costs an extra call.",
      "settings.advisorTools": "Let the advisor read files",
      "settings.advisorToolsHint":
        "Lets the advisor read files in the working directory to verify conclusions (up to 5 files, read-only); costs one extra model call.",
      "settings.budget.workspaceMaxCallsPerDay": "Workspace calls per day",
      "settings.budget.workspaceHint":
        "Workspace-wide: shared across sessions, resets on the local day",
      "settings.budget.poolLine": "Workspace today: {calls} calls · ≈{cost}",
      "settings.budget.priceSource.builtin": "Price source: built-in reference",
      "settings.budget.priceSource.settings": "Price source: yours",
      "settings.budget.priceSource.none": "Price source: not set (tokens only)",
      "settings.advanced.allowedModels": "Model allowlist",
      "settings.advanced.allowedModelsHint":
        "Empty = no limit; accepts provider/model or a bare model id",
      "settings.advanced.allowedModelsPlaceholder": "e.g. deepseek/deepseek-chat, gpt-4o",
      "settings.preview": "Send preview",
      "settings.preview.run": "Preview what will be sent",
      "settings.preview.running": "Previewing…",
      "settings.preview.title": "Preview",
      "settings.preview.expand": "Expand",
      "settings.preview.collapse": "Collapse",
      "settings.confirm": "Cross-provider send",
      "settings.confirm.run": "Confirm cross-provider send",
      "settings.confirm.running": "Confirming…",
      "settings.confirm.hint":
        "Add the current provider to the confirmed list so cross-provider consultations stop being interrupted.",
      "settings.confirm.done": "Confirmed {provider}",
      "settings.effective.aria": "Effective status",
      "settings.effective.on": "In effect",
      "settings.effective.shadow": "Shadow: log only",
      "settings.effective.off": "Off",
      "settings.effective.off.unconfigured": "Off: no advisor model selected",
      "settings.effective.off.mode": "Off: mode is off",
      "settings.effective.note":
        "Settings save a preference; this shows what actually takes effect.",
      "command.running": "Running…",
      "command.failed": "Failed",
      "command.card.aria": "Advisor command output",
      "receipt.title": "Advisor command receipt",
      "receipt.close": "Dismiss receipt",
      "settings.error.preview": "Preview failed — try again later",
      "settings.error.confirm": "Confirmation failed — try again later",
      "settings.tracePrompt": "Keep sent content",
      "settings.tracePrompt.preview": "Head/tail preview",
      "settings.tracePrompt.off": "Do not record",
      "settings.tracePrompt.hint":
        "Stores the first and last 2,000 characters of the text actually sent (after redaction) in the session record; off stores metadata only. If redaction is off, the preview contains raw text.",
      "settings.help.defaultPreview": "Default: head/tail preview",
      "settings.currency": "Currency",
      "settings.currency.USD": "US dollars (USD)",
      "settings.currency.CNY": "Chinese yuan (CNY)",
      "settings.currencyHint":
        "Amounts and prices are entered in this currency; switching converts them at the configured rate so the real value stays the same.",
      "settings.currency.converted": "Converted amounts at 1 USD = {rate} CNY (not saved yet).",
      "settings.usdToCny": "CNY per USD",
      "settings.usdToCnyHint":
        "1 USD = ? CNY; only used when the currency is CNY. The plugin never fetches rates; maintain it manually.",
      "settings.unit.cny": "CNY",
      "settings.unit.cnyPerMTok": "CNY / 1M tokens",
      "settings.unit.cnyPerUsd": "CNY / USD",
      "settings.budget.maxCostPerDay": "Daily budget",
      "settings.budget.workspaceMaxCostPerDay": "Workspace daily budget",
      "settings.budget.priceCacheReadPerMTok": "Cache-read price",
      "settings.budget.priceCacheWritePerMTok": "Cache-write price",
      "settings.budget.cachePriceHint":
        "Input-token price for cache reads/writes (selected currency per 1M tokens); 0 = cache tokens are not priced. The host exposes cache-read/write tokens only; there is no cache-output token.",
      "settings.budget.cachePriceSource": "Cache prices",
      "settings.budget.cachePriceSource.settings": "user settings",
      "settings.budget.cachePriceSource.none": "unset (cache tokens not priced)",
      "settings.status.cache": "Cache tokens: {read} read / {write} write",
      "settings.status.cacheUnpriced":
        "The ledger has cache tokens, but cache prices are 0: that part is not priced.",
      "tail.trace.preview": "View sent content",
      "tail.trace.previewHide": "Hide sent content",
      "tail.trace.previewTruncated": "Sent (redacted; first/last 2,000 of {chars} chars)",
      "tail.trace.previewFull": "Sent (redacted; {chars} chars)",
      "tail.trace.previewNone":
        "No sent content saved for this record (older record, or disabled in Advanced).",
      "settings.desc":
        "The basics work out of the box; advanced knobs stay folded. Saved changes apply to the next consultation.",
      "settings.group.basic": "Basics",
      "settings.group.budget": "Budgets & limits",
      "settings.group.advanced": "Advanced",
      "settings.mode.off": "Off",
      "settings.mode.shadow": "Shadow",
      "settings.mode.advisory": "Advisory",
      "settings.mode.shadowHint":
        "Calls the advisor and records it, but never puts advice into the conversation — useful for observing first.",
      "settings.mode.advisoryHint":
        "Calls the advisor and hands the advice to the model; the model may take it or ignore it.",
      "settings.provider": "Provider",
      "settings.model": "Model",
      "settings.budget.maxCallsPerTurn": "Calls per turn",
      "settings.budget.maxCallsPerSession": "Calls per session",
      "settings.budget.maxCallsPerHour": "Calls per hour",
      "settings.budget.priceInputPerMTok": "Input price",
      "settings.budget.priceOutputPerMTok": "Output price",
      "settings.scope.off": "None",
      "settings.scope.summary": "Summary",
      "settings.scope.full": "Full",
      "settings.scope.summaryHint":
        "Sends a ~300-character conversation summary; no file contents.",
      "settings.scope.fullHint": "Sends the full context, truncated to the input limit.",
      "settings.privacy.redact": "Redact before sending",
      "settings.privacy.redactHint":
        "Masks common key formats; it cannot guarantee every secret is caught.",
      "settings.privacy.dedupe": "Dedupe in shadow mode",
      "settings.privacy.dedupeHint": "In shadow mode, the same advice is recorded only once.",
      "settings.advanced.maxTokens": "Output limit",
      "settings.advanced.temperature": "Randomness",
      "settings.advanced.temperatureHint": "Empty = let the model decide; range 0–2.",
      "settings.advanced.maxInputChars": "Input limit",
      "settings.advanced.sessionCap": "Advice items per session",
      "settings.off.title": "Advisor is off",
      "settings.off.desc": "It never calls the advisor and never spends.",
      "settings.off.unconfigured":
        "No advisor model selected yet. Choose “Configure advisor” to pick a provider and model.",
      "settings.off.configured": "Configured: {provider} / {model}. Takes effect when enabled.",
      "settings.off.configure": "Configure advisor",
      "settings.off.collapse": "Hide configuration",
      "settings.dirty": "Unsaved changes",
      "settings.advanced.intro":
        "Sensible defaults; you normally do not need to change these. Modified items show on the heading.",
      "settings.advanced.defaults": "Defaults",
      "settings.advanced.changed": "{count} changed",
      "settings.advanced.reset": "Reset to defaults",
      "settings.advanced.resetHint":
        "Only resets advanced fields; mode, provider, model and privacy stay.",
      "settings.advanced.resetDone": "Advanced settings restored to defaults (not saved yet).",
      "settings.advanced.more":
        "Rarely changed keys such as {fields} can be edited directly in the settings file.",
      "settings.advanced.moreFields": "tiers, pairingEnforcement, timeoutMs, immuneTurns",
      "settings.advanced.copyPath": "Copy path",
      "settings.advanced.copied": "Copied",
      "settings.advanced.copyFailed": "Copy failed — copy it manually.",
      "settings.advanced.pathUnknown": "The host did not return the settings file path.",
      "settings.advanced.dailyBudgetNote":
        "The daily budget is under Basics; this section has call and workspace-level limits.",
      "settings.group.model": "Advisor model",
      "settings.group.spend": "Budget",
      "settings.group.limits": "Call limits",
      "settings.group.money": "Prices",
      "settings.group.generation": "Generation",
      "settings.group.delivery": "Delivery & behavior",
      "settings.group.status": "Status & diagnostics",
      "settings.basic.budgetHint":
        "0 = unlimited; default 0, range 0–10000. Finer limits are under Advanced.",
      "settings.budget.maxCostHint":
        "Maximum spend per day; 0 = unlimited. Only counted when prices are set.",
      "settings.advanced.maxTokensHint": "Maximum output tokens per answer; higher costs more.",
      "settings.advanced.maxInputCharsHint":
        "Maximum characters of conversation sent per call; excess in the middle is elided, head and tail kept.",
      "settings.advanced.sessionCapHint":
        "Maximum advice items shown per session; once reached only blocker items get through.",
      "settings.help.calls": "Above the limit, the consultation is skipped; 0 = unlimited.",
      "settings.help.tech": "Key: {key}",
      "settings.help.open": "Show help for {field}",
      "settings.help.defaultOn": "Default: on",
      "settings.help.defaultOff": "Default: off",
      "settings.help.defaultOffOption": "Default: off",
      "settings.help.defaultEmpty": "Default: no limit",
      "settings.help.defaultNotSent": "Default: not sent (model default)",
      "settings.unit.usd": "USD",
      "settings.unit.usdPerMTok": "USD / 1M tokens",
      "settings.unit.tokens": "tokens",
      "settings.unit.chars": "chars",
      "settings.unit.calls": "calls",
      "settings.unit.items": "items",
      "settings.paths.settings": "Settings file: {path}",
      "settings.paths.ledger": "Ledger: {path}",
    };

    /** 提示条样式：只用宿主 CSS 变量，深浅色自动跟随；同时充当「client 半已加载」的标记。 */
    let CSS = [
      ".dsh-advisor-toast{position:fixed;right:24px;bottom:24px;z-index:2147000000;display:flex;align-items:flex-start;gap:10px;max-width:min(440px,86vw);padding:10px 14px;border-radius:10px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base,Canvas));color:var(--dsw-alias-label-primary,CanvasText);border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));box-shadow:0 10px 30px rgba(0,0,0,.28);font-size:13px;line-height:1.5;cursor:pointer;transition:opacity .18s ease,transform .18s ease;}",
      ".dsh-advisor-toast-mark{font-weight:600;line-height:1.4;}",
      ".dsh-advisor-toast-text{flex:1;min-width:0;word-break:break-word;white-space:pre-wrap;}",
      ".dsh-advisor-receipt{display:flex;flex-direction:column;gap:6px;max-width:min(520px,90vw);}",
      ".dsh-advisor-receipt-head{display:flex;align-items:center;gap:8px;}",
      ".dsh-advisor-receipt-title{flex:1 1 auto;min-width:0;font-weight:600;}",
      ".dsh-advisor-receipt-close{flex:none;border:none;background:transparent;color:var(--dsw-alias-label-secondary,#a4a4a4);font-size:13px;line-height:18px;cursor:pointer;padding:2px 4px;border-radius:4px;}",
      ".dsh-advisor-receipt-body{margin:0;max-height:42vh;overflow:auto;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.6;}",
      ".dsh-advisor-settings{display:flex;flex-direction:column;gap:12px;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary,CanvasText);}",
      // 设置分节的首屏摘要：三行只读信息 + 一个紧凑的模式下拉。
      ".dsh-advisor-summary{display:flex;flex-direction:column;gap:0;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.22));border-radius:8px;overflow:hidden;}",
      ".dsh-advisor-summary-row{display:flex;align-items:center;gap:12px;padding:9px 12px;min-height:38px;}",
      ".dsh-advisor-summary-row+.dsh-advisor-summary-row{border-top:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.16));}",
      ".dsh-advisor-summary-label{flex:none;width:4.5em;color:var(--dsw-alias-label-secondary,#a4a4a4);}",
      ".dsh-advisor-summary-value{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".dsh-advisor-summary-mode{display:flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;flex-wrap:wrap;}",
      ".dsh-advisor-effective{flex:0 0 auto;max-width:100%;font-size:12px;line-height:18px;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));color:var(--dsw-alias-label-secondary,#a4a4a4);word-break:break-word;}",
      ".dsh-advisor-effective[data-advisor-effective=on]{color:var(--dsw-alias-state-success-primary,#2f9e63);border-color:var(--dsw-alias-state-success-primary,#2f9e63);}",
      ".dsh-advisor-effective[data-advisor-effective=off]{color:var(--dsw-alias-state-warn-label,#b8860b);border-color:var(--dsw-alias-state-warn-label,#b8860b);}",
      ".dsh-advisor-command{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.22));background:var(--dsw-alias-bg-layer-2,transparent);}",
      ".dsh-advisor-command[data-state=error]{border-color:var(--dsw-alias-state-error-primary,#d9534f);}",
      ".dsh-advisor-command-head{display:flex;align-items:center;gap:8px;min-width:0;}",
      ".dsh-advisor-command-icon{flex:none;color:var(--dsw-alias-label-secondary,#a4a4a4);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}",
      ".dsh-advisor-command-line{flex:1 1 auto;min-width:0;font-weight:600;word-break:break-word;}",
      ".dsh-advisor-command-state{flex:none;color:var(--dsw-alias-label-secondary,#a4a4a4);}",
      ".dsh-advisor-command-body{margin:0;max-height:40vh;overflow:auto;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-primary,CanvasText);}",
      ".dsh-advisor-select-compact{max-width:min(320px,100%);}",
      ".dsh-advisor-head{display:flex;flex-direction:column;gap:2px;}",
      ".dsh-advisor-title{font-size:14px;font-weight:600;}",
      ".dsh-advisor-desc{font-size:12px;color:var(--dsw-alias-label-secondary,GrayText);}",
      ".dsh-advisor-group{display:flex;flex-direction:column;gap:8px;}",
      ".dsh-advisor-group + .dsh-advisor-group{margin-top:2px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));}",
      ".dsh-advisor-group-title{font-size:12px;font-weight:600;letter-spacing:.04em;color:var(--dsw-alias-label-secondary,GrayText);}",
      ".dsh-advisor-subgroup{display:flex;flex-direction:column;gap:6px;}",
      ".dsh-advisor-subgroup-title{font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary,GrayText);}",
      ".dsh-advisor-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;}",
      ".dsh-advisor-row--stack{flex-direction:column;align-items:flex-start;gap:4px;}",
      ".dsh-advisor-field{display:flex;flex-direction:column;gap:2px;}",
      ".dsh-advisor-label-wrap{display:flex;align-items:center;gap:6px;flex:0 0 auto;}",
      ".dsh-advisor-label{flex:0 0 auto;min-width:120px;color:var(--dsw-alias-label-primary,CanvasText);}",
      ".dsh-advisor-help-btn{flex:0 0 auto;width:16px;height:16px;padding:0;border-radius:50%;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.45));background:transparent;color:var(--dsw-alias-label-secondary,GrayText);font-size:11px;line-height:14px;text-align:center;cursor:pointer;}",
      ".dsh-advisor-help-btn:hover{background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.12));color:var(--dsw-alias-label-primary,CanvasText);}",
      ".dsh-advisor-help-btn:focus-visible{outline:2px solid var(--dsw-alias-label-primary,CanvasText);outline-offset:1px;}",
      ".dsh-advisor-help-body{padding:6px 10px;border-left:2px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-secondary,GrayText);}",
      ".dsh-advisor-help-body p{margin:0;}",
      ".dsh-advisor-help-body .dsh-advisor-help-meta{margin-top:2px;color:var(--dsw-alias-label-secondary,GrayText);}",
      ".dsh-advisor-help-body .dsh-advisor-help-tech{margin-top:2px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;opacity:.85;}",
      ".dsh-advisor-controls{display:flex;flex:1 1 220px;flex-wrap:wrap;gap:6px;min-width:0;}",
      ".dsh-advisor-input,.dsh-advisor-select{flex:1 1 140px;min-width:0;padding:4px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.4));background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base,Canvas));color:inherit;font:inherit;}",
      ".dsh-advisor-input[type=number]{flex:0 0 120px;}",
      ".dsh-advisor-input[type=checkbox]{flex:0 0 auto;width:16px;height:16px;}",
      ".dsh-advisor-hint{flex:1 1 100%;font-size:11.5px;color:var(--dsw-alias-label-secondary,GrayText);word-break:break-word;}",
      ".dsh-advisor-unit{flex:0 0 auto;font-size:11.5px;color:var(--dsw-alias-label-secondary,GrayText);white-space:nowrap;}",
      ".dsh-advisor-off{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));border-radius:8px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base,Canvas));}",
      ".dsh-advisor-off-title{font-weight:600;}",
      ".dsh-advisor-dirty{font-size:12px;color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary));}",
      // 统一保存状态（§7.2.6）：clean/dirty/saving/saved/error 都有可见文案与配色。
      ".dsh-advisor-save-status{font-size:12px;color:var(--dsw-alias-label-secondary);}",
      '.dsh-advisor-save-status[data-state="dirty"]{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary));}',
      '.dsh-advisor-save-status[data-state="saved"]{color:var(--dsw-alias-state-success-primary);}',
      '.dsh-advisor-save-status[data-state="error"]{color:var(--dsw-alias-state-error-primary);}',
      ".dsh-advisor-disclosure{display:flex;flex-direction:column;gap:4px;}",
      ".dsh-advisor-disclosure-toggle{display:flex;align-items:center;gap:6px;width:100%;padding:4px 0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;}",
      ".dsh-advisor-disclosure-toggle:hover{color:var(--dsw-alias-label-primary,CanvasText);}",
      ".dsh-advisor-caret{flex:0 0 auto;width:12px;font-size:11px;color:var(--dsw-alias-label-secondary,GrayText);}",
      ".dsh-advisor-disclosure-title{font-size:12px;font-weight:600;letter-spacing:.04em;color:var(--dsw-alias-label-secondary,GrayText);}",
      ".dsh-advisor-badge{flex:0 0 auto;padding:0 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.14));color:var(--dsw-alias-label-secondary,GrayText);font-size:10.5px;line-height:16px;font-weight:400;}",
      ".dsh-advisor-disclosure-body{display:flex;flex-direction:column;gap:10px;padding:4px 0 2px 16px;border-left:2px solid var(--dsw-alias-border-l2,rgba(128,128,128,.22));}",
      ".dsh-advisor-paths{display:flex;flex-direction:column;gap:2px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;color:var(--dsw-alias-label-secondary,GrayText);word-break:break-all;}",
      ".dsh-advisor-more{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--dsw-alias-label-secondary,GrayText);}",
      ".dsh-advisor-more p{margin:0;}",
      ".dsh-advisor-path{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;word-break:break-all;}",
      ".dsh-advisor-choices{display:flex;flex:1 1 100%;flex-direction:column;gap:6px;}",
      ".dsh-advisor-choice{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;cursor:pointer;}",
      ".dsh-advisor-choice-label{font-weight:500;}",
      ".dsh-advisor-choice-hint{flex:1 1 100%;font-size:11.5px;color:var(--dsw-alias-label-secondary,GrayText);}",
      ".dsh-advisor-note{font-size:12px;color:var(--dsw-alias-label-secondary,GrayText);}",
      ".dsh-advisor-error{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:6px 10px;border:1px solid var(--dsw-alias-state-error-primary,#d9534f);border-radius:8px;font-size:12px;color:var(--dsw-alias-state-error-primary,#d9534f);}",
      ".dsh-advisor-error-text{flex:1 1 180px;word-break:break-word;}",
      ".dsh-advisor-saved{font-size:12px;color:var(--dsw-alias-state-success-primary,#2f9e63);}",
      ".dsh-advisor-actions{display:flex;flex-wrap:wrap;gap:8px;}",
      ".dsh-advisor-btn{padding:4px 12px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.4));background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base,Canvas));color:inherit;font:inherit;cursor:pointer;}",
      ".dsh-advisor-btn:disabled{opacity:.6;cursor:default;}",
      ".dsh-advisor-btn--primary{border-color:var(--dsw-alias-label-primary,CanvasText);font-weight:600;}",
      ".dsh-advisor-divider{height:1px;margin:2px 0;background:var(--dsw-alias-border-l2,rgba(128,128,128,.28));}",
      ".dsh-advisor-subtitle{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,GrayText);}",
      ".dsh-advisor-summary{display:flex;flex-direction:column;gap:2px;font-size:12px;color:var(--dsw-alias-label-secondary,GrayText);word-break:break-word;}",
      ".dsh-advisor-checklist{display:flex;flex-direction:column;gap:3px;font-size:12px;white-space:pre-wrap;word-break:break-word;}",
      ".dsh-advisor-check[data-status=fail]{color:var(--dsw-alias-state-error-primary,#d9534f);}",
      ".dsh-advisor-readout{font-size:12px;color:var(--dsw-alias-label-secondary,GrayText);word-break:break-word;}",
      ".dsh-advisor-preview{display:flex;flex-direction:column;gap:6px;}",
      ".dsh-advisor-pre{margin:0;padding:8px 10px;max-height:320px;overflow:auto;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));border-radius:8px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base,Canvas));font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word;}",
      ".dsh-advisor-turn{display:flex;flex-direction:column;gap:4px;margin-top:2px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,GrayText);}",
      ".dsh-advisor-turn-head{display:inline-flex;align-items:baseline;gap:6px;max-width:100%;padding:2px 6px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;}",
      ".dsh-advisor-turn-head:hover{background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.12));}",
      ".dsh-advisor-turn-sev{flex:0 0 auto;font-weight:600;color:var(--dsw-alias-label-primary,CanvasText);}",
      ".dsh-advisor-turn-sum{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".dsh-advisor-turn-time{flex:0 0 auto;font-size:11px;color:var(--dsw-alias-label-secondary,GrayText);opacity:.75;}",
      ".dsh-advisor-turn-body{display:flex;flex-direction:column;gap:3px;padding:4px 8px;border-left:2px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));}",
      ".dsh-advisor-turn-advice{white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary,CanvasText);}",
      ".dsh-advisor-turn-meta{font-size:11.5px;color:var(--dsw-alias-label-secondary,GrayText);word-break:break-word;}",
      ".dsh-advisor-turn-preview{display:flex;flex-direction:column;gap:4px;}",
      ".dsh-advisor-turn-preview-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;}",
      ".dsh-advisor-turn-pre{margin:0;padding:8px 10px;max-height:260px;overflow:auto;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));border-radius:6px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base,Canvas));font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.5;white-space:pre-wrap;word-break:break-word;}",
      ".dsh-advisor-turn-warn{font-size:11.5px;color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary));word-break:break-word;}",
    ].join("\n");

    // ------------------------------------------------------------------
    // 纯函数（可被 node:vm 单测直接调用；挂在 __test 上）
    // ------------------------------------------------------------------

    /**
     * @param {any} value
     * @returns {string}
     */
    function asString(value) {
      return typeof value === "string" ? value : "";
    }

    /**
     * @param {any} value
     * @returns {number | null}
     */
    function finiteNumberOrNull(value) {
      return typeof value === "number" && Number.isFinite(value) ? value : null;
    }

    /**
     * toast / 命令回执的底部偏移（px，从视口底边算）。
     *
     * 目标是放在 composer **上方**：`bottom = viewportHeight - composerTop + gap`，
     * 其中 `composerTop` 是 `[data-composer-input]` 顶部；`gap`（16）含卡片自身的 8px 内边距，
     * 视觉上回执底边与 composer 卡片上沿隔 8px，不再压住输入区和发送按钮。
     * - 没有 composer（或量不到）→ 回退 `baseBottom`（24px，与 CSS 一致）。
     * - 窗口很矮时右下界用 `minVisible` 兜住：宁可少量重叠，也不让整块回执顶出视口。
     * @param {{ composerTop?: any, viewportHeight?: any }} [input]
     * @returns {number}
     */
    function toastBottomOffset(input) {
      let viewportHeight = finiteNumberOrNull(input?.viewportHeight);
      let composerTop = finiteNumberOrNull(input?.composerTop);
      let base = TOAST_LAYOUT.baseBottom;
      if (viewportHeight === null || viewportHeight <= 0 || composerTop === null) return base;
      let target = viewportHeight - composerTop + TOAST_LAYOUT.gap;
      let upper = Math.max(base, viewportHeight - TOAST_LAYOUT.minVisible - TOAST_LAYOUT.edge);
      return Math.round(Math.max(base, Math.min(target, upper)));
    }

    /**
     * 回执整块的可用高度（px）：视口顶部留白到回执底边之间。
     * 量不到视口时返回 null，让 CSS 的 `42vh` 继续生效。
     * @param {{ bottom?: any, viewportHeight?: any }} [input]
     * @returns {number | null}
     */
    function toastMaxHeight(input) {
      let viewportHeight = finiteNumberOrNull(input?.viewportHeight);
      let bottom = finiteNumberOrNull(input?.bottom);
      if (viewportHeight === null || viewportHeight <= 0 || bottom === null) return null;
      return Math.max(0, Math.round(viewportHeight - bottom - TOAST_LAYOUT.edge));
    }

    /**
     * 回执正文的可用高度（px）：取「整块可用高度减头部预留」与「视口 42%」里的较小者。
     * 返回 null 时沿用 CSS 的 `max-height:42vh`。
     * @param {{ bottom?: any, viewportHeight?: any }} [input]
     * @returns {number | null}
     */
    function toastBodyMaxHeight(input) {
      let viewportHeight = finiteNumberOrNull(input?.viewportHeight);
      let sectionMax = toastMaxHeight(input);
      if (viewportHeight === null || viewportHeight <= 0 || sectionMax === null) return null;
      let viewportCap = Math.floor(viewportHeight * TOAST_LAYOUT.bodyViewportRatio);
      let sectionCap = sectionMax - TOAST_LAYOUT.headReserve;
      return Math.max(TOAST_LAYOUT.bodyFloor, Math.min(viewportCap, sectionCap));
    }

    /**
     * 渲染期量一次 composer 顶部与视口高度，得到回执定位。
     * 只做一次 `querySelector` + 一次 `getBoundingClientRect`，代价可忽略；在渲染期调用
     * 是为了 toast 出现的那一帧就到位（放到 effect 里会先按回退值闪一帧再跳）。
     * @returns {{ bottom: number, maxHeight: number | null, bodyMaxHeight: number | null, viewportHeight: number }}
     */
    function measureToastLayout() {
      let composerTop = null;
      let viewportHeight = 0;
      try {
        if (typeof document !== "undefined" && typeof document.querySelector === "function") {
          let composer = document.querySelector("[data-composer-input]");
          if (composer && typeof composer.getBoundingClientRect === "function") {
            composerTop = composer.getBoundingClientRect().top;
          }
        }
      } catch (_error) {
        composerTop = null;
      }
      try {
        if (typeof window !== "undefined" && typeof window.innerHeight === "number") {
          viewportHeight = window.innerHeight;
        } else if (typeof document !== "undefined" && document.documentElement) {
          viewportHeight = Number(document.documentElement.clientHeight) || 0;
        }
      } catch (_error) {
        viewportHeight = 0;
      }
      let bottom = toastBottomOffset({ composerTop: composerTop, viewportHeight: viewportHeight });
      return {
        bottom: bottom,
        maxHeight: toastMaxHeight({ bottom: bottom, viewportHeight: viewportHeight }),
        bodyMaxHeight: toastBodyMaxHeight({ bottom: bottom, viewportHeight: viewportHeight }),
        viewportHeight: viewportHeight,
      };
    }

    /**
     * 从候选 id 里解析路由：`provider/model[#effort]`。
     * provider 按第一段 `/` 切分，model 允许再包含 `/`；`#effort` 是可选后缀。
     * @param {any} id
     * @returns {{ provider: string, model: string, reasoningEffort: string } | null}
     */
    function parseRouteId(id) {
      let text = asString(id).trim();
      if (text === "") return null;
      let body = text;
      let effort = "";
      let hash = body.lastIndexOf("#");
      if (hash > 0) {
        effort = body.slice(hash + 1).trim();
        body = body.slice(0, hash);
      }
      let slash = body.indexOf("/");
      if (slash <= 0 || slash === body.length - 1) return null;
      let provider = body.slice(0, slash).trim();
      let model = body.slice(slash + 1).trim();
      if (provider === "" || model === "") return null;
      return { provider: provider, model: model, reasoningEffort: effort };
    }

    /**
     * 候选行的路由：宿主直接给 provider/model/reasoningEffort 时优先用它，否则解析 id。
     * @param {any} item
     * @returns {{ provider: string, model: string, reasoningEffort: string } | null}
     */
    function routeOfItem(item) {
      if (!item || typeof item !== "object") return null;
      let provider = asString(item.provider).trim();
      let model = asString(item.model).trim();
      if (provider !== "" && model !== "") {
        let rawEffort = item.reasoningEffort !== undefined ? item.reasoningEffort : item.effort;
        return { provider: provider, model: model, reasoningEffort: asString(rawEffort).trim() };
      }
      return parseRouteId(item.id);
    }

    /**
     * @param {any} item
     * @returns {{ id: string, label: string, detail: string, reason: string, disabled: boolean, route: any } | null}
     */
    function normalizeItem(item) {
      if (!item || typeof item !== "object") return null;
      let id = asString(item.id).trim();
      if (id === "") return null;
      let label = asString(item.label).trim();
      return {
        id: id,
        label: label === "" ? id : label,
        detail: asString(item.detail).trim(),
        reason: asString(item.reason).trim(),
        disabled: item.disabled === true,
        route: routeOfItem(item),
      };
    }

    /**
     * @param {any} extra
     * @returns {{ id: "off" | "settings", label: string, detail: string } | null}
     */
    function normalizeExtra(extra) {
      if (!extra || typeof extra !== "object") return null;
      let id = asString(extra.id).trim();
      if (id !== "off" && id !== "settings") return null;
      return { id: id, label: asString(extra.label).trim(), detail: asString(extra.detail).trim() };
    }

    /**
     * @param {any} current
     * @returns {{ id: string, label: string, detail: string, route: any } | null}
     */
    function normalizeCurrent(current) {
      if (!current || typeof current !== "object") return null;
      let id = asString(current.id).trim();
      let label = asString(current.label).trim();
      if (id === "" && label === "") return null;
      return {
        id: id === "" ? label : id,
        label: label === "" ? id : label,
        detail: asString(current.detail).trim(),
        route: routeOfItem(current),
      };
    }

    /**
     * 把宿主 `advisor/candidates` 的返回整理成结构化数据；畸形返回一律 null（调用方降级）。
     * @param {any} raw
     * @returns {{ groups: { label: string, items: any[] }[], extras: any[], current: any } | null}
     */
    function normalizeCandidates(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      if (raw.ok === false && raw.groups === undefined && raw.extras === undefined) return null;
      let groups = [];
      let sourceGroups = Array.isArray(raw.groups) ? raw.groups : [];
      for (let index = 0; index < sourceGroups.length; index += 1) {
        let group = sourceGroups[index];
        if (!group || typeof group !== "object") continue;
        let items = [];
        let sourceItems = Array.isArray(group.items) ? group.items : [];
        for (let j = 0; j < sourceItems.length; j += 1) {
          let normalized = normalizeItem(sourceItems[j]);
          if (normalized !== null) items.push(normalized);
        }
        groups.push({ label: asString(group.label).trim(), items: items });
      }
      let extras = [];
      let sourceExtras = Array.isArray(raw.extras) ? raw.extras : [];
      for (let k = 0; k < sourceExtras.length; k += 1) {
        let extra = normalizeExtra(sourceExtras[k]);
        if (extra !== null) extras.push(extra);
      }
      return { groups: groups, extras: extras, current: normalizeCurrent(raw.current) };
    }

    /**
     * 解 Typert 的 `{ ok, value }` 信封；没有 value 字段时按原样返回（可能是宿主直接给的结果）。
     * @param {any} result
     * @returns {any}
     */
    function unwrapEnvelope(result) {
      if (result === null || typeof result !== "object") return result;
      if (Object.hasOwn(result, "value")) return result.value;
      return result;
    }

    /**
     * 网关失败是 `{ ok:false, error:{ code, message } }`（普通 resolve，不是 reject），
     * 与业务失败（`{ ok:false, code, message }`）要分开处理。
     * @param {any} value
     * @returns {boolean}
     */
    function isRpcFailure(value) {
      return Boolean(
        value &&
          typeof value === "object" &&
          value.ok === false &&
          value.error &&
          typeof value.error === "object",
      );
    }

    /**
     * 把 `advisor/setModel` 的返回翻成人话；永远返回结构化结论。
     * @param {any} result
     * @param {(key: string) => string} translate
     * @returns {{ ok: boolean, message: string, route: any }}
     */
    function interpretSetModel(result, translate) {
      if (result === undefined || result === null) {
        return { ok: false, message: translate("error.unreachable"), route: null };
      }
      if (typeof result !== "object") {
        return { ok: false, message: translate("error.malformed"), route: null };
      }
      if (result.ok === true) {
        return {
          ok: true,
          message: "",
          route: result.route && typeof result.route === "object" ? result.route : null,
        };
      }
      let code = asString(result.code).trim();
      if (code === "" && result.error && typeof result.error === "object") {
        code = asString(result.error.code).trim();
      }
      // 网关层的参数/签名问题对用户是噪音：只留「哪里去看诊断」。
      if (code.startsWith("gateway/") || code === "remote-access/denied") {
        return { ok: false, message: translate("error.malformed"), route: null };
      }
      let message = asString(result.message).trim();
      if (message === "" && result.error && typeof result.error === "object") {
        message = asString(result.error.message).trim();
      }
      if (message === "") message = translate("error.failed");
      return { ok: false, message: message, route: null };
    }

    // ------------------------------------------------------------------
    // 设置页卡片：字段、默认值与夹紧区间
    // 默认值与 lib/settings.js 的 DEFAULT_SETTINGS 一致；前端只用于显示和二次夹紧，
    // 真正的校验仍在宿主（不复制宿主写入逻辑）。
    // ------------------------------------------------------------------

    /** 与 host 的 DEFAULT_SETTINGS 对齐；数值字段缺失时用它回落。 @type {Record<string, any>} */
    let SETTINGS_DEFAULTS = {
      mode: "off",
      provider: "",
      model: "",
      reasoningEffort: "",
      maxTokens: 4096,
      temperature: null,
      maxCallsPerTurn: 1,
      maxCallsPerSession: 32,
      maxCallsPerHour: 12,
      currency: "USD",
      usdToCny: 7.2,
      maxCostPerDay: 0,
      priceInputPerMTok: 0,
      priceOutputPerMTok: 0,
      priceCacheReadPerMTok: 0,
      priceCacheWritePerMTok: 0,
      privacyScope: "summary",
      redact: true,
      dedupe: true,
      sessionCap: 24,
      allowedModels: [],
      workspaceMaxCallsPerDay: 200,
      workspaceMaxCostPerDay: 0,
      postAnswer: "off",
      advisorTools: false,
      tracePrompt: "preview",
      maxInputChars: 60000,
    };

    /** 与 settings.js 的 INT_LIMITS / MONEY_LIMITS 逐项一致；越界在前端先夹一次。 @type {Record<string, number[]>} */
    let SETTINGS_LIMITS = {
      maxTokens: [256, 32000],
      maxCallsPerTurn: [0, 8],
      maxCallsPerSession: [0, 1000],
      maxCallsPerHour: [0, 500],
      maxCostPerDay: [0, 10000],
      priceInputPerMTok: [0, 1000],
      priceOutputPerMTok: [0, 1000],
      priceCacheReadPerMTok: [0, 1000],
      priceCacheWritePerMTok: [0, 1000],
      workspaceMaxCallsPerDay: [0, 100000],
      workspaceMaxCostPerDay: [0, 10000],
      usdToCny: [0.1, 100],
      sessionCap: [0, 200],
      maxInputChars: [4000, 400000],
    };

    /** 金额字段的小数位；与 settings.js 的 MONEY_LIMITS 一致。 @type {Record<string, number>} */
    let SETTINGS_MONEY_FIELDS = {
      maxCostPerDay: 2,
      workspaceMaxCostPerDay: 2,
      priceInputPerMTok: 4,
      priceOutputPerMTok: 4,
      priceCacheReadPerMTok: 4,
      priceCacheWritePerMTok: 4,
      usdToCny: 4,
    };

    /** 所有整数输入字段（temperature 单独处理：可为空、可小数）。 */
    let SETTINGS_INT_FIELDS = Object.keys(SETTINGS_LIMITS).filter(function isIntField(key) {
      return Object.hasOwn(SETTINGS_MONEY_FIELDS, key) === false;
    });

    /** 高级区字段：用于「N 项已修改」徽标与「恢复默认」。 */
    let SETTINGS_ADVANCED_FIELDS = [
      "maxCallsPerTurn",
      "maxCallsPerSession",
      "maxCallsPerHour",
      "workspaceMaxCallsPerDay",
      "workspaceMaxCostPerDay",
      "priceInputPerMTok",
      "priceOutputPerMTok",
      "priceCacheReadPerMTok",
      "priceCacheWritePerMTok",
      "usdToCny",
      "maxTokens",
      "temperature",
      "maxInputChars",
      "sessionCap",
      "allowedModels",
      "postAnswer",
      "advisorTools",
      "tracePrompt",
      "dedupe",
    ];

    /** 0 表示「不限」的预算字段；只影响提示文案。 */
    let SETTINGS_UNLIMITED_FIELDS = [
      "maxCallsPerTurn",
      "maxCallsPerSession",
      "maxCallsPerHour",
      "maxCostPerDay",
      "workspaceMaxCallsPerDay",
      "workspaceMaxCostPerDay",
    ];

    /** 模式与发送范围的白名单，与 settings.js 一致。 */
    let SETTINGS_MODES = ["off", "shadow", "advisory"];
    let SETTINGS_SCOPES = ["off", "summary", "full"];

    /** 回合结束后的自动征询方式，与 settings.js 一致。 */
    let SETTINGS_POST_ANSWER = ["off", "card"];

    /** 「记录发送内容」的取值，与 settings.js 一致。 */
    let SETTINGS_TRACE_PROMPT = ["preview", "off"];

    /** 卡片读写的字段：保存时只 diff 这些键，绝不把整个设置对象发回去。 */
    let SETTINGS_EDITABLE_FIELDS = [
      "mode",
      "provider",
      "model",
      "reasoningEffort",
      "maxTokens",
      "temperature",
      "maxCallsPerTurn",
      "maxCallsPerSession",
      "maxCallsPerHour",
      "currency",
      "usdToCny",
      "maxCostPerDay",
      "priceInputPerMTok",
      "priceOutputPerMTok",
      "priceCacheReadPerMTok",
      "priceCacheWritePerMTok",
      "workspaceMaxCallsPerDay",
      "workspaceMaxCostPerDay",
      "privacyScope",
      "redact",
      "dedupe",
      "sessionCap",
      "maxInputChars",
      "postAnswer",
      "advisorTools",
      "tracePrompt",
      "allowedModels",
    ];

    /**
     * 整数夹紧：与 settings.js 的 clampInt 同语义（取整、非有限值回落）。
     * @param {any} value
     * @param {number} fallback
     * @param {number} min
     * @param {number} max
     * @returns {number}
     */
    function clampInt(value, fallback, min, max) {
      let n = typeof value === "number" ? value : Number(value);
      if (!Number.isFinite(n)) return fallback;
      return Math.min(max, Math.max(min, Math.round(n)));
    }

    /**
     * 金额夹紧：与 settings.js 的 clampMoney 同语义（按固定小数位收口）。
     * @param {any} value
     * @param {number} fallback
     * @param {number} min
     * @param {number} max
     * @param {number} digits
     * @returns {number}
     */
    function clampMoney(value, fallback, min, max, digits) {
      let n = typeof value === "number" ? value : Number(value);
      if (!Number.isFinite(n)) return fallback;
      let bounded = Math.min(max, Math.max(min, n));
      let factor = 10 ** digits;
      return Math.round(bounded * factor) / factor;
    }

    /**
     * 可空小数夹紧（temperature）：空 / 非数字 → null。
     * @param {any} value
     * @param {number|null} fallback
     * @param {number} min
     * @param {number} max
     * @returns {number|null}
     */
    function clampFloat(value, fallback, min, max) {
      if (value === null || value === undefined || value === "") return fallback;
      let n = typeof value === "number" ? value : Number(value);
      if (!Number.isFinite(n)) return fallback;
      return Math.min(max, Math.max(min, n));
    }

    /**
     * 金额输入框的规范文本：去掉多余的尾零，0 显示成 "0"。
     * @param {any} value
     * @param {number} digits
     * @returns {string}
     */
    function formatMoneyInput(value, digits) {
      let n = Number(value);
      if (!Number.isFinite(n)) return "0";
      let text = n.toFixed(digits);
      if (text.indexOf(".") >= 0) text = text.replace(/0+$/, "").replace(/\.$/, "");
      return text === "" || text === "-0" ? "0" : text;
    }

    /**
     * 规整字符串数组（allowedModels / confirmedHosts）：去空、去重、截断条数。
     * 与 settings.js 的 normalizeStringList 同语义，前端只用它来显示。
     * @param {any} raw
     * @returns {string[]}
     */
    function normalizeStringList(raw) {
      if (!Array.isArray(raw)) return [];
      /** @type {string[]} */
      let out = [];
      for (let index = 0; index < raw.length; index += 1) {
        let value = asString(raw[index]).trim();
        if (value === "" || out.indexOf(value) >= 0) continue;
        out.push(value);
        if (out.length >= 50) break;
      }
      return out;
    }

    /**
     * 保存态 → 真实生效态（与 host 半 `lib/command-text.js` 的 `effectiveStateOf` 同语义）。
     * 设置页摘要必须显示这个，而不是只显示保存的 mode（审计 USIM-U2-08）。
     * @param {any} settings
     * @returns {{ effective: "on" | "shadow" | "off", reason: "mode" | "unconfigured" | null, key: string }}
     */
    function effectiveState(settings) {
      let mode =
        settings?.mode === "advisory" || settings?.mode === "shadow" ? settings.mode : "off";
      let provider = asString(settings?.provider).trim();
      let model = asString(settings?.model).trim();
      let configured = provider !== "" && model !== "";
      if (mode === "off") {
        return { effective: "off", reason: "mode", key: "settings.effective.off.mode" };
      }
      if (!configured) {
        return {
          effective: "off",
          reason: "unconfigured",
          key: "settings.effective.off.unconfigured",
        };
      }
      if (mode === "shadow") {
        return { effective: "shadow", reason: null, key: "settings.effective.shadow" };
      }
      return { effective: "on", reason: null, key: "settings.effective.on" };
    }

    /**
     * 宿主的命令节点 → 原始命令行（`/advisor status`）。
     * `node.args` 是宿主 `command/run.args` 原文（含分隔空白，管理员默认记录）。
     * @param {any} node
     * @returns {string}
     */
    function commandLineOf(node) {
      if (node === null || node === undefined) return "";
      let name = asString(node.name);
      let args = typeof node.args === "string" ? node.args.trim() : "";
      return args === "" ? `/${name}` : `/${name} ${args}`;
    }

    /**
     * 宿主的命令节点 → 插件命令卡片的展示数据。
     *
     * 宿主通用命令卡片只显示 `node.name`、单行 summary 被省略号截断、多行正文要点开第二层
     * 折叠（`GenericCommandCard.tsx`）。所以插件自己的卡片把「命令行 + 完整多行正文」一次
     * 给全（审计 USIM-U2-07）：正文不再省略、也不再要求用户猜到可以点开。
     * @param {any} node
     * @returns {{ line: string, state: "running" | "ok" | "error", body: string, hasEcho: boolean }}
     */
    function commandCardView(node) {
      let line = commandLineOf(node);
      let name = asString(node?.name);
      let outcome = node?.outcome;
      if (outcome === null || typeof outcome !== "object") {
        return { line: line, state: "running", body: "", hasEcho: false };
      }
      /** @type {"error" | "ok"} */
      let state = outcome.kind === "error" ? "error" : "ok";
      let text = asString(outcome.text).trim();
      if (text === "") return { line: line, state: state, body: "", hasEcho: false };
      let lines = text.split("\n");
      let first = lines[0].trim();
      // host 半的命令回执第一行就是原始命令行；卡片标头已经有同一行，正文去掉它。
      let hasEcho = name !== "" && first.startsWith(`/${name}`);
      let body = hasEcho ? lines.slice(1).join("\n").trim() : text;
      return { line: line, state: state, body: body, hasEcho: hasEcho };
    }

    /**
     * 本地命令执行回执（宿主 client 事件 `command/executed`）：只处理 advisor。
     * 事件只在本浏览器本地提交时触发（换 tab / 另一客户端不会收到），所以不会把
     * 别人的历史命令弹出来。
     * @param {unknown} name
     * @param {any} result
     * @returns {{ tone: "ok" | "error", text: string } | null}
     */
    function receiptOf(name, result) {
      if (name !== "advisor") return null;
      /** @type {"ok" | "error"} */
      let tone = result?.kind === "error" ? "error" : "ok";
      let text = asString(result?.text).trim();
      return text === "" ? null : { tone: tone, text: text };
    }

    /**
     * 只保留卡片关心的字段，并把畸形值夹回默认区间。
     * @param {any} raw
     * @returns {any}
     */
    function normalizeSettingsView(raw) {
      let input = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
      /** @type {any} */
      let out = {
        mode: SETTINGS_MODES.indexOf(input.mode) >= 0 ? input.mode : "off",
        provider: asString(input.provider).trim(),
        model: asString(input.model).trim(),
        reasoningEffort: asString(input.reasoningEffort).trim(),
        privacyScope:
          SETTINGS_SCOPES.indexOf(input.privacyScope) >= 0 ? input.privacyScope : "summary",
        redact: input.redact !== false,
        dedupe: input.dedupe !== false,
        temperature: null,
        postAnswer: input.postAnswer === "card" ? "card" : "off",
        advisorTools: input.advisorTools === true,
        tracePrompt: input.tracePrompt === "off" ? "off" : "preview",
        currency: input.currency === "CNY" ? "CNY" : "USD",
        usdToCny: 7.2,
        allowedModels: normalizeStringList(input.allowedModels),
        confirmedHosts: normalizeStringList(input.confirmedHosts),
      };
      let rawRate = Number(input.usdToCny);
      out.usdToCny =
        Number.isFinite(rawRate) && rawRate > 0
          ? clampMoney(rawRate, SETTINGS_DEFAULTS.usdToCny, 0.1, 100, 4)
          : SETTINGS_DEFAULTS.usdToCny;
      for (let index = 0; index < SETTINGS_INT_FIELDS.length; index += 1) {
        let key = SETTINGS_INT_FIELDS[index];
        out[key] = clampInt(
          input[key],
          SETTINGS_DEFAULTS[key],
          SETTINGS_LIMITS[key][0],
          SETTINGS_LIMITS[key][1],
        );
      }
      for (let key of Object.keys(SETTINGS_MONEY_FIELDS)) {
        if (key === "usdToCny") continue;
        out[key] = clampMoney(
          input[key],
          SETTINGS_DEFAULTS[key],
          SETTINGS_LIMITS[key][0],
          SETTINGS_LIMITS[key][1],
          SETTINGS_MONEY_FIELDS[key],
        );
      }
      out.temperature =
        input.temperature === null || input.temperature === undefined || input.temperature === ""
          ? null
          : clampFloat(input.temperature, null, 0, 2);
      return out;
    }

    /**
     * 非负计数（totals / counters），畸形一律当 0。
     * @param {any} value
     * @returns {number}
     */
    function countOf(value) {
      let n = Number(value);
      if (!Number.isFinite(n) || n < 0) return 0;
      return Math.round(n);
    }

    /**
     * 非负金额，畸形当 0。
     * @param {any} value
     * @returns {number}
     */
    function moneyOf(value) {
      let n = Number(value);
      if (!Number.isFinite(n) || n < 0) return 0;
      return n;
    }

    /**
     * 币种规整：未知值按 USD。
     * @param {any} value
     * @returns {"USD"|"CNY"}
     */
    function currencyOf(value) {
      return value === "CNY" ? "CNY" : "USD";
    }

    /**
     * USD → 设置币种金额；汇率非法时回落 7.2。
     * @param {any} amountUsd
     * @param {any} currency
     * @param {any} rate
     * @returns {number}
     */
    function fromUsd(amountUsd, currency, rate) {
      let n = Number(amountUsd);
      if (!Number.isFinite(n)) return 0;
      if (currencyOf(currency) === "USD") return n;
      let r = Number(rate);
      if (!Number.isFinite(r) || r <= 0) r = 7.2;
      return n * r;
    }

    /**
     * 金额显示：USD 用 $，CNY 用 ¥。
     * @param {any} amount
     * @param {any} currency
     * @param {number} [digits]
     * @returns {string}
     */
    function formatMoney(amount, currency, digits) {
      let n = Number(amount);
      let value = Number.isFinite(n) ? n : 0;
      let places =
        typeof digits === "number" && Number.isFinite(digits)
          ? Math.max(0, Math.min(8, Math.round(digits)))
          : 4;
      return `${currencyOf(currency) === "CNY" ? "¥" : "$"}${value.toFixed(places)}`;
    }

    /**
     * 把草稿里的金额字段从当前币种换到目标币种，保持真实价值不变。
     * 汇率是 1 USD = ? CNY；切换时用当前草稿里的汇率。
     * @param {any} source
     * @param {any} nextCurrency
     * @returns {any}
     */
    function convertCurrency(source, nextCurrency) {
      let from = currencyOf(source.currency);
      let to = currencyOf(nextCurrency);
      let next = Object.assign({}, source, { currency: to });
      if (from === to) return next;
      let rate = Number(source.usdToCny);
      if (!Number.isFinite(rate) || rate <= 0) rate = 7.2;
      let factor = to === "CNY" ? rate : 1 / rate;
      /** @type {Record<string, number>} */
      let fields = {
        maxCostPerDay: 2,
        workspaceMaxCostPerDay: 2,
        priceInputPerMTok: 4,
        priceOutputPerMTok: 4,
        priceCacheReadPerMTok: 4,
        priceCacheWritePerMTok: 4,
      };
      for (let key of Object.keys(fields)) {
        let n = Number(source[key]);
        if (!Number.isFinite(n)) n = 0;
        let digits = fields[key];
        let scale = 10 ** digits;
        next[key] = Math.round(n * factor * scale) / scale;
      }
      return next;
    }

    /**
     * 校验 `advisor/options`：settings 必须可用，其余字段缺失时降级为空。
     * 畸形一律 null（调用方显示内联错误 + 重试）。
     * @param {any} raw
     * @returns {any}
     */
    function normalizeOptions(raw) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
      if (raw.ok === false && (raw.settings === undefined || raw.settings === null)) return null;
      let settingsRaw = raw.settings;
      if (settingsRaw === null || typeof settingsRaw !== "object" || Array.isArray(settingsRaw)) {
        return null;
      }
      /** @type {any[]} */
      let routes = [];
      /** @type {Set<string>} */
      let seenRoutes = new Set();
      let sourceRoutes = Array.isArray(raw.routes) ? raw.routes : [];
      for (let index = 0; index < sourceRoutes.length; index += 1) {
        let route = sourceRoutes[index];
        if (!route || typeof route !== "object") continue;
        let provider = asString(route.provider).trim();
        if (provider === "" || seenRoutes.has(provider)) continue;
        seenRoutes.add(provider);
        let displayName = asString(route.displayName).trim();
        routes.push({
          provider: provider,
          displayName: displayName === "" ? provider : displayName,
          source: route.source === "declared" ? "declared" : "catalog",
        });
      }
      let totalsRaw = raw.totals !== null && typeof raw.totals === "object" ? raw.totals : {};
      let countersRaw =
        raw.counters !== null && typeof raw.counters === "object" ? raw.counters : {};
      let poolRaw = raw.pool !== null && typeof raw.pool === "object" ? raw.pool : {};
      let priceRaw = raw.price !== null && typeof raw.price === "object" ? raw.price : {};
      let lastRaw = raw.last;
      return {
        settings: normalizeSettingsView(settingsRaw),
        routes: routes,
        totals: {
          calls: countOf(totalsRaw.calls),
          inputTokens: countOf(totalsRaw.inputTokens),
          outputTokens: countOf(totalsRaw.outputTokens),
          cacheReadTokens: countOf(totalsRaw.cacheReadTokens),
          cacheWriteTokens: countOf(totalsRaw.cacheWriteTokens),
          costUsd: moneyOf(totalsRaw.costUsd),
        },
        pool: {
          calls: countOf(poolRaw.calls),
          costUsd: moneyOf(poolRaw.costUsd),
        },
        price: {
          source:
            priceRaw.source === "builtin" || priceRaw.source === "settings"
              ? priceRaw.source
              : "none",
          cacheSource: priceRaw.cacheSource === "settings" ? "settings" : "none",
          input: moneyOf(priceRaw.input),
          output: moneyOf(priceRaw.output),
          cacheRead: moneyOf(priceRaw.cacheRead),
          cacheWrite: moneyOf(priceRaw.cacheWrite),
        },
        counters: {
          calls: countOf(countersRaw.calls),
          failures: countOf(countersRaw.failures),
          skipped: countOf(countersRaw.skipped),
          shadow: countOf(countersRaw.shadow),
        },
        last:
          lastRaw !== null && typeof lastRaw === "object"
            ? {
                status: asString(lastRaw.status),
                code: asString(lastRaw.code),
                reason: asString(lastRaw.reason),
              }
            : null,
        lastSkip: asString(raw.lastSkip).trim(),
        ledgerPath: asString(raw.ledgerPath).trim(),
        settingsPath: asString(raw.settingsPath).trim(),
      };
    }

    /**
     * 校验 `advisor/models`：返回 `[{ id, name }]`，畸形 null。
     * @param {any} raw
     * @returns {any[] | null}
     */
    function normalizeModels(raw) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
      if (raw.ok === false && !Array.isArray(raw.models)) return null;
      if (!Array.isArray(raw.models)) return null;
      /** @type {any[]} */
      let out = [];
      /** @type {Set<string>} */
      let seen = new Set();
      for (let index = 0; index < raw.models.length; index += 1) {
        let item = raw.models[index];
        if (!item || typeof item !== "object") continue;
        let id = asString(item.id).trim();
        if (id === "" || seen.has(id)) continue;
        seen.add(id);
        let name = asString(item.name).trim();
        out.push({ id: id, name: name === "" ? id : name });
      }
      return out;
    }

    /**
     * 校验 `advisor/modelInfo`：efforts 缺失时返回空列表（卡片显示「未声明思考档」），畸形 null。
     * @param {any} raw
     * @returns {{ efforts: string[], defaultEffort: string } | null}
     */
    function normalizeModelInfo(raw) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
      let info = raw.info !== null && typeof raw.info === "object" ? raw.info : null;
      /** @type {string[]} */
      let efforts = [];
      let sourceEfforts = info !== null && Array.isArray(info.efforts) ? info.efforts : [];
      for (let index = 0; index < sourceEfforts.length; index += 1) {
        let effort = sourceEfforts[index];
        let id = asString(
          effort !== null && typeof effort === "object" ? effort.id : effort,
        ).trim();
        if (id !== "" && efforts.indexOf(id) < 0) efforts.push(id);
      }
      return {
        efforts: efforts,
        defaultEffort: info !== null ? asString(info.defaultEffort).trim() : "",
      };
    }

    /**
     * 校验 `advisor/doctor`：只保留 status + message，畸形 null。
     * @param {any} raw
     * @returns {Array<{ status: string, message: string }> | null}
     */
    function normalizeDoctor(raw) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
      if (!Array.isArray(raw.checks)) return null;
      /** @type {Array<{ status: string, message: string }>} */
      let out = [];
      for (let index = 0; index < raw.checks.length; index += 1) {
        let check = raw.checks[index];
        if (!check || typeof check !== "object") continue;
        let message = asString(check.message).trim();
        if (message === "") continue;
        let status =
          check.status === "pass" || check.status === "warn" || check.status === "fail"
            ? check.status
            : "warn";
        out.push({ status: status, message: message });
      }
      return out;
    }

    /**
     * 校验 `advisor/preview`：只接受带 text 的成功结果，畸形 / `ok:false` 一律 null。
     * @param {any} raw
     * @returns {string | null}
     */
    function normalizePreview(raw) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
      if (raw.ok === false) return null;
      if (typeof raw.text !== "string") return null;
      return raw.text;
    }

    /**
     * 保存时只发改过的字段（temperature 的 null 与数字分开比较）。
     * @param {any} base
     * @param {any} draft
     * @returns {Record<string, any>}
     */
    function diffSettings(base, draft) {
      /** @type {Record<string, any>} */
      let patch = {};
      if (!base || !draft) return patch;
      for (let index = 0; index < SETTINGS_EDITABLE_FIELDS.length; index += 1) {
        let key = SETTINGS_EDITABLE_FIELDS[index];
        let before = base[key];
        let after = draft[key];
        if (key === "temperature") {
          let same =
            before === null || before === undefined
              ? after === null || after === undefined
              : after !== null && after !== undefined && Number(before) === Number(after);
          if (!same) patch[key] = after === undefined ? null : after;
          continue;
        }
        // 数组字段每次解析都是新实例：按内容比较，避免「没改也发一次」。
        if (key === "allowedModels") {
          let beforeList = normalizeStringList(before);
          let afterList = normalizeStringList(after);
          if (beforeList.join("\u0000") !== afterList.join("\u0000")) patch[key] = afterList;
          continue;
        }
        if (!Object.is(before, after)) patch[key] = after;
      }
      return patch;
    }

    /**
     * 解释 `advisor/updateSettings` 的返回；失败保留宿主 message 给调用方展示。
     * @param {any} raw
     * @returns {{ ok: boolean, settings: any, message: string }}
     */
    function interpretUpdate(raw) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        return { ok: false, settings: null, message: "" };
      }
      if (raw.ok === false) {
        let message = asString(raw.message).trim();
        if (message === "" && raw.error !== null && typeof raw.error === "object") {
          message = asString(raw.error.message).trim();
        }
        return { ok: false, settings: null, message: message };
      }
      let settings =
        raw.settings !== null && typeof raw.settings === "object" ? raw.settings : null;
      if (raw.ok === true || settings !== null) {
        return { ok: true, settings: settings, message: "" };
      }
      return { ok: false, settings: null, message: "" };
    }

    // ------------------------------------------------------------------
    // 顾问线（conversation.chat.turnTail）：纯函数
    // ------------------------------------------------------------------

    /** 严重度白名单：宿主给不认识的值时按 nit 处理。 */
    let ADVICE_SEVERITIES = ["nit", "concern", "blocker"];

    /**
     * 回合号：容忍数字字符串，非有限值一律 -1（调用方不渲染）。
     * @param {any} value
     * @returns {number}
     */
    function turnNumberOf(value) {
      let n = typeof value === "number" ? value : Number(value);
      if (!Number.isFinite(n)) return -1;
      return Math.round(n);
    }

    /**
     * 槽的 owner props 是 `{ turn, seq, openFile }`，其中 turn 就是回合号。
     * @param {any} turn
     * @returns {number}
     */
    function slotTurnNumber(turn) {
      if (!turn || typeof turn !== "object") return -1;
      return turnNumberOf(turn.turn);
    }

    /**
     * 槽的渲染门槛：宿主只在 `turn/end` 之后渲染 turn-tail，但 `closing === null`（Stop / 报错 /
     * 无最终文本）时仍然会渲染，插件必须自己放弃（见 runtime §9.14）。
     * @param {any} turn
     * @returns {boolean}
     */
    function isAdviceTurnReady(turn) {
      if (!turn || typeof turn !== "object") return false;
      if (turn.end === undefined || turn.end === null) return false;
      let data = turn.data;
      if (!data || typeof data.get !== "function") return true;
      let tail;
      try {
        tail = data.get("turn-tail");
      } catch (_error) {
        return true;
      }
      if (!tail || typeof tail !== "object") return true;
      return tail.closing !== null && tail.closing !== undefined;
    }

    /**
     * 截断到 max 个字符（按码点切，不劈开代理对）；中间空白折叠成单空格。
     * @param {any} value
     * @param {number} max
     * @returns {string}
     */
    function truncateText(value, max) {
      let text = asString(value).replace(/\s+/gu, " ").trim();
      let chars = Array.from(text);
      if (chars.length <= max) return text;
      return `${chars.slice(0, Math.max(1, max - 1)).join("")}…`;
    }

    /**
     * 校验 `advisor/advice` 的返回：`{ ok: true, items: [...] }` → 规整后的一行一条。
     * 畸形 / ok:false 返回 null（组件安静不渲染，不弹错）。
     * @param {any} raw
     * @returns {any[] | null}
     */
    function normalizeAdviceItems(raw) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
      if (raw.ok === false) return null;
      if (!Array.isArray(raw.items)) return null;
      /** @type {any[]} */
      let out = [];
      for (let index = 0; index < raw.items.length; index += 1) {
        let item = raw.items[index];
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        let turn = turnNumberOf(item.turn);
        if (turn < 0) continue;
        let severity = ADVICE_SEVERITIES.indexOf(item.severity) >= 0 ? item.severity : "nit";
        let anchorsRaw =
          item.anchors !== null && typeof item.anchors === "object" && !Array.isArray(item.anchors)
            ? item.anchors
            : null;
        out.push({
          turn: turn,
          adviceId: asString(item.adviceId).trim(),
          severity: severity,
          status: item.status === "declined" ? "declined" : "reviewed",
          advice: asString(item.advice),
          summary: asString(item.summary),
          model: asString(item.model).trim(),
          usage: asString(item.usage).trim(),
          at: countOf(item.at),
          trigger: asString(item.trigger).trim(),
          requestChars: countOf(item.requestChars),
          requestPreview: asString(item.requestPreview),
          requestPreviewTruncated: item.requestPreviewTruncated === true,
          anchors:
            anchorsRaw === null
              ? null
              : {
                  checked: countOf(anchorsRaw.checked),
                  verified: countOf(anchorsRaw.verified),
                  unverified: countOf(anchorsRaw.unverified),
                  downgraded: anchorsRaw.downgraded === true,
                },
        });
      }
      // 一个回合最多一条（宿主保证）；真出现重复时保留最后一条，避免同一行抖动。
      /** @type {Map<number, any>} */
      let byTurn = new Map();
      for (let index = 0; index < out.length; index += 1) {
        byTurn.set(out[index].turn, out[index]);
      }
      return Array.from(byTurn.values());
    }

    /**
     * 千分位计数（不依赖运行环境 locale）。
     * @param {any} value
     * @returns {string}
     */
    function formatCount(value) {
      let n = Number(value);
      if (!Number.isFinite(n)) return "0";
      return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    }

    /** 触发方式白名单；未知值归到 other。 */
    let ADVICE_TRIGGERS = ["tool", "shadow", "manual", "post-answer"];

    /**
     * 触发方式的本地化标签。
     * @param {(key: string) => string} t
     * @param {string} trigger
     * @returns {string}
     */
    function triggerLabel(t, trigger) {
      let key =
        trigger === "post-answer"
          ? "postAnswer"
          : ADVICE_TRIGGERS.indexOf(trigger) >= 0
            ? trigger
            : "other";
      return t(`tail.trigger.${key}`);
    }

    /**
     * 本地时间 HH:mm；无效/缺失返回空串。
     * @param {any} epochMs
     * @returns {string}
     */
    function formatClock(epochMs) {
      let n = Number(epochMs);
      if (!Number.isFinite(n) || n <= 0) return "";
      let date = new Date(n);
      let hours = String(date.getHours()).padStart(2, "0");
      let minutes = String(date.getMinutes()).padStart(2, "0");
      return `${hours}:${minutes}`;
    }

    /**
     * 顾问线展开后的「本次征询」摘要：触发方式 · 时间 · 模型 · 字符数 · 用量/成本。
     * @param {any} record
     * @param {(key: string) => string} t
     * @returns {string}
     */
    function traceTextOf(record, t) {
      let parts = [];
      let trigger = asString(record.trigger).trim();
      if (trigger !== "") parts.push(triggerLabel(t, trigger));
      let clock = formatClock(record.at);
      if (clock !== "") parts.push(clock);
      let model = asString(record.model).trim();
      if (model !== "") parts.push(model);
      let chars = countOf(record.requestChars);
      if (chars > 0) parts.push(t("tail.trace.chars").replace("{chars}", formatCount(chars)));
      let usage = asString(record.usage).trim();
      if (usage !== "") parts.push(usage);
      return parts.join(" · ");
    }

    /**
     * 极简 store：组件用 useSyncExternalStore 订阅，写入方直接 set。
     * @param {any} initial
     * @returns {any}
     */
    function createStore(initial) {
      let value = initial;
      let listeners = new Set();
      return {
        getSnapshot: () => value,
        subscribe: (/** @type {any} */ listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        set: (/** @type {any} */ next) => {
          value = typeof next === "function" ? next(value) : next;
          listeners.forEach((/** @type {any} */ listener) => {
            listener();
          });
        },
      };
    }

    // ------------------------------------------------------------------
    // toast 组件（属于 shell.overlay；没有提示时返回 null）
    // ------------------------------------------------------------------

    /**
     * 槽位 props 不一定带 `t`（命令卡片、Toast、设置节都是 keyed slot，props 由宿主按 key 传）。
     * 兜底是「原样返回键」：宁可界面上出现 `receipt.title` 这样的键名，也不假装翻译过。
     * @param {{ t?: unknown }} props
     * @returns {(key: string) => string}
     */
    function tOf(props) {
      return typeof props.t === "function"
        ? /** @type {(key: string) => string} */ (props.t)
        : (/** @type {string} */ key) => key;
    }

    /**
     * shell.overlay 里的轻提示 + 命令回执面板。
     *
     * - 普通 toast（选中模型、设置成功等）：一行、4 秒后自动消失（旧的反馈路径不动）。
     * - **命令回执**（`mode: "receipt"`）：`/advisor status|doctor` 这类多行输出一次给全，
     *   不自动消失（长文本 4 秒读不完），保留到用户关闭或下一条回执替换它。
     *   这是审计 USIM-U2-07 允许的「宿主的命令回执/toast」通道：命令节点在宿主 Chat 里
     *   被折叠进 process 分组，插件无法展开分组，所以输出必须另有一条立即可见的通路。
     * @param {any} props slot props：`store` + locale 的 `t`
     * @returns {any}
     */
    function AdvisorToast(props) {
      let t = tOf(props);
      let toast = React.useSyncExternalStore(props.store.subscribe, props.store.getSnapshot);
      let entryId = toast ? toast.id : null;
      let receipt = toast !== null && toast.mode === "receipt";
      // 渲染前先量一次几何：hooks 里的「位置同步」effect 要拿当前的 bottom 当基线，
      // 且回执出现的那一帧就用真实 composer 位置，避免先闪一下回退位。
      let layout = toast ? measureToastLayout() : null;
      let shownState = React.useState(false);
      let shown = shownState[0];
      let setShown = shownState[1];

      React.useEffect(() => {
        if (entryId === null) {
          setShown(false);
          return undefined;
        }
        let raise = setTimeout(() => {
          setShown(true);
        }, 10);
        if (receipt) {
          // 回执不自动消失（多行输出要留到用户读完/复制完）；只清理淡入定时器。
          return () => {
            clearTimeout(raise);
          };
        }
        let timer = setTimeout(() => {
          props.store.set(null);
        }, TOAST_MS);
        return () => {
          clearTimeout(raise);
          clearTimeout(timer);
        };
      }, [entryId, props.store, receipt]);

      // 位置：回执/轻提示的底距由 composer 顶部决定。回执常驻且要能选文本，
      // 所以这里不依赖单一事件，而是：
      //   1) 出现时立刻同步一次——回执出现的那一帧 composer 可能还没挂上（切视图/首屏）；
      //   2) 每 1s 复核一次——切视图后 composer 消失/回来、换了 DOM 节点都能重新量到；
      //   3) resize + ResizeObserver 让窗口缩放/多行输入立即跟手。
      // sync 只在「算出来的 bottom 变了」时 bump，不产生空重渲染。
      let layoutTickState = React.useState(0);
      let bumpLayoutTick = layoutTickState[1];
      React.useEffect(() => {
        if (entryId === null) return undefined;
        let disposed = false;
        // 基线 = 本次渲染已经应用的 bottom；sync 只在几何变化时触发重渲染。
        let lastBottom = layout === null ? 24 : layout.bottom;
        /** @type {any} */
        let observedComposer = null;
        /** @type {any} */
        let observer = null;
        let bump = () => {
          bumpLayoutTick(function nextTick(/** @type {number} */ count) {
            return count + 1;
          });
        };
        /** @returns {any} 当前 composer 节点（没有就 null）。 */
        function readComposer() {
          try {
            if (typeof document !== "undefined" && typeof document.querySelector === "function") {
              let node = document.querySelector("[data-composer-input]");
              return node && typeof node.getBoundingClientRect === "function" ? node : null;
            }
          } catch (_error) {
            /* 量不到就当没有 */
          }
          return null;
        }
        /** 把 ResizeObserver 重新挂到当前 composer（节点会随视图切换变化）。 */
        function observe(/** @type {any} */ node) {
          if (node === observedComposer) return;
          if (observer !== null && typeof observer.disconnect === "function") observer.disconnect();
          observedComposer = node;
          if (node === null || typeof ResizeObserver !== "function") return;
          try {
            observer = new ResizeObserver(() => sync());
            observer.observe(node);
          } catch (_error) {
            observer = null;
          }
        }
        /** 量一次几何；bottom 变了才重渲染。 */
        function sync() {
          if (disposed) return;
          let composer = readComposer();
          observe(composer);
          let composerTop = null;
          let viewportHeight = 0;
          try {
            composerTop = composer === null ? null : composer.getBoundingClientRect().top;
          } catch (_error) {
            composerTop = null;
          }
          try {
            viewportHeight =
              typeof window !== "undefined" && typeof window.innerHeight === "number"
                ? window.innerHeight
                : 0;
          } catch (_error) {
            viewportHeight = 0;
          }
          let next = toastBottomOffset({
            composerTop: composerTop,
            viewportHeight: viewportHeight,
          });
          if (next === lastBottom) return;
          lastBottom = next;
          bump();
        }
        sync();
        let timer = null;
        try {
          timer = setInterval(sync, 1000);
        } catch (_error) {
          timer = null;
        }
        try {
          if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
            window.addEventListener("resize", sync);
          }
        } catch (_error) {
          /* ignore */
        }
        return () => {
          disposed = true;
          if (timer !== null) clearInterval(timer);
          try {
            if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
              window.removeEventListener("resize", sync);
            }
          } catch (_error) {
            /* ignore */
          }
          if (observer !== null && typeof observer.disconnect === "function") observer.disconnect();
        };
      }, [entryId, bumpLayoutTick]);

      if (!toast || layout === null) return null;
      let tone = toast.tone === "error" ? "error" : toast.tone === "ok" ? "ok" : "info";
      let color =
        tone === "error"
          ? "var(--dsw-alias-state-error-primary,#d9534f)"
          : tone === "ok"
            ? "var(--dsw-alias-state-success-primary,#2f9e63)"
            : "var(--dsw-alias-label-secondary,GrayText)";

      if (receipt) {
        return h(
          "section",
          {
            className: "dsh-advisor-toast dsh-advisor-receipt",
            role: "status",
            "aria-label": t("receipt.title"),
            "data-advisor-receipt": "",
            "data-tone": tone,
            style: {
              borderLeft: `3px solid ${color}`,
              // 贴 composer 上沿；可用高度不够时整块收缩（正文再按 42vh 收缩一次）。
              bottom: `${layout.bottom}px`,
              maxHeight: layout.maxHeight === null ? undefined : `${layout.maxHeight}px`,
              overflow: "hidden",
              opacity: shown ? 1 : 0,
              transform: shown ? "translateY(0)" : "translateY(8px)",
            },
          },
          h(
            "div",
            { className: "dsh-advisor-receipt-head", key: "head" },
            h("span", { className: "dsh-advisor-receipt-title", key: "title" }, t("receipt.title")),
            h(
              "button",
              {
                className: "dsh-advisor-receipt-close",
                "aria-label": t("receipt.close"),
                key: "close",
                onClick: () => {
                  props.store.set(null);
                },
                type: "button",
              },
              "✕",
            ),
          ),
          h(
            "pre",
            {
              className: "dsh-advisor-receipt-body",
              key: "body",
              "data-advisor-receipt-body": "",
              style:
                layout.bodyMaxHeight === null
                  ? undefined
                  : { maxHeight: `${layout.bodyMaxHeight}px` },
            },
            asString(toast.message),
          ),
        );
      }

      return h(
        "div",
        {
          className: "dsh-advisor-toast",
          role: "status",
          "data-tone": tone,
          title: asString(toast.message),
          onClick: () => {
            props.store.set(null);
          },
          style: {
            borderLeft: `3px solid ${color}`,
            // 轻提示同样贴 composer 上沿，避免压住输入区；矮窗口里也按可用空间收缩，
            // 不然一条长提示会向上顶出视口（与回执同一套 clamp）。
            bottom: `${layout.bottom}px`,
            maxHeight: layout.maxHeight === null ? undefined : `${layout.maxHeight}px`,
            overflow: "auto",
            opacity: shown ? 1 : 0,
            transform: shown ? "translateY(0)" : "translateY(8px)",
          },
        },
        h(
          "span",
          { className: "dsh-advisor-toast-mark", style: { color: color } },
          tone === "error" ? "!" : tone === "ok" ? "✓" : "i",
        ),
        h("span", { className: "dsh-advisor-toast-text" }, asString(toast.message)),
      );
    }

    // ------------------------------------------------------------------
    // 命令卡片（conversation.chat.commandview，key = advisor）
    // ------------------------------------------------------------------

    /**
     * `/advisor` 命令卡片：原始命令行 + 完整多行输出。
     *
     * 宿主 `CommandNodeView` 把 command 节点渲染成 `GenericCommandCard`：只显示
     * `node.name`（看不到用户敲了 status 还是 doctor）、单行 summary 被省略号截断、
     * 多行正文要点开第二层折叠。宿主的 `conversation.chat.commandview` 是 keyed 子 slot
     * （按命令名分发），插件在这里一次把这两件事做好（审计 USIM-U2-07）。
     *
     * 注意：命令节点仍会被宿主 Chat 折叠进 process 分组（「已完成分析」标题），插件没有
     * 能力改变分组；所以立刻可见的输出另走 shell.overlay 的命令回执。
     * @param {any} props slot props：owner `{ node }` + locale 的 `t`
     * @returns {any}
     */
    function AdvisorCommandCard(props) {
      let t = tOf(props);
      let view = commandCardView(props?.node);
      let running = view.state === "running";
      let body = running ? "" : view.body;
      let children = [
        h(
          "div",
          { className: "dsh-advisor-command-head", key: "head" },
          h("span", { className: "dsh-advisor-command-icon", key: "icon" }, ">_"),
          h("span", { className: "dsh-advisor-command-line", key: "line" }, view.line),
          running
            ? h(
                "span",
                { className: "dsh-advisor-command-state", key: "state" },
                t("command.running"),
              )
            : null,
        ),
      ];
      if (body !== "") {
        children.push(
          h(
            "pre",
            {
              className: "dsh-advisor-command-body",
              key: "body",
              "data-advisor-command-body": "",
            },
            body,
          ),
        );
      }
      return h(
        "div",
        {
          className: "dsh-advisor-command",
          role: "group",
          "aria-label": t("command.card.aria"),
          "data-advisor-command-card": "",
          "data-command-line": view.line,
          "data-state": view.state,
        },
        children,
      );
    }

    // ------------------------------------------------------------------
    // 顾问线（conversation.chat.turnTail）
    // ------------------------------------------------------------------

    /**
     * 回合尾部的「顾问线」：一行紧凑摘要，点击展开完整建议。
     *
     * 渲染条件（缺一不可）：槽已就绪（turn/end 之后、closing 非 null）、该回合号有效、
     * 顾问记录已拉到且确实存在 turn 相同的一条。否则一律 return null——绝不渲染空壳。
     *
     * @param {any} props slot props：owner `{ turn, seq, openFile }` + 注入的 sessionId / t / api
     * @returns {any}
     */
    function AdvisorTurnLine(props) {
      let t = tOf(props);
      let api = props.api;
      let turn = props.turn;
      let turnNumber = slotTurnNumber(turn);
      let sessionId = "";
      if (typeof props.sessionId === "string") sessionId = props.sessionId;
      else if (
        props.session !== null &&
        props.session !== undefined &&
        typeof props.session.sessionId === "string"
      ) {
        sessionId = props.session.sessionId;
      }

      let recordsState = React.useState(/** @type {any[] | null} */ (null));
      let records = recordsState[0];
      let setRecords = recordsState[1];
      let expandedState = React.useState(false);
      let expanded = expandedState[0];
      let setExpanded = expandedState[1];
      let previewState = React.useState(false);
      let previewOpen = previewState[0];
      let setPreviewOpen = previewState[1];

      // 一次拉全量并按 sessionId 缓存；props.turn 变化不重拉。失败静默（不 toast、不弹错）。
      React.useEffect(
        function loadAdviceOnce() {
          if (sessionId === "") return undefined;
          if (!api || typeof api.advice !== "function") return undefined;
          let alive = true;
          let pending;
          try {
            pending = Promise.resolve(api.advice(sessionId));
          } catch (_error) {
            return undefined;
          }
          // 本回合还没有记录时（影子建议稍后才落盘），延迟强制重取两次。
          /** @type {any[]} */
          let timers = [];
          /** @param {number} delay */
          let schedule = function scheduleRetry(delay) {
            timers.push(
              setTimeout(function retry() {
                if (!alive) return;
                let again;
                try {
                  again = Promise.resolve(api.advice(sessionId, true));
                } catch (_error) {
                  return;
                }
                again.then(
                  function onRetry(value) {
                    if (!alive) return;
                    let items = Array.isArray(value) ? value : [];
                    setRecords(items);
                    let hit = items.some(function matches(item) {
                      return item && item.turn === slotTurnNumber(turn);
                    });
                    if (!hit) schedule(4000);
                  },
                  function onRetryFailed() {
                    /* 静默 */
                  },
                );
              }, delay),
            );
          };
          pending.then(
            function onItems(value) {
              if (!alive) return;
              let items = Array.isArray(value) ? value : [];
              setRecords(items);
              let hit = items.some(function matches(item) {
                return item && item.turn === slotTurnNumber(turn);
              });
              if (!hit) schedule(2500);
            },
            function onFailure() {
              if (alive) setRecords([]);
            },
          );
          return function cleanup() {
            alive = false;
            for (let index = 0; index < timers.length; index += 1) clearTimeout(timers[index]);
          };
        },
        [api, sessionId],
      );

      if (!isAdviceTurnReady(turn)) return null;
      if (turnNumber < 0 || records === null) return null;
      /** @type {any} */
      let record = null;
      for (let index = 0; index < records.length; index += 1) {
        let candidate = records[index];
        if (candidate && typeof candidate === "object" && candidate.turn === turnNumber) {
          record = candidate;
          break;
        }
      }
      if (record === null) return null;

      let declined = record.status === "declined";
      let severity = ADVICE_SEVERITIES.indexOf(record.severity) >= 0 ? record.severity : "nit";
      let summaryText = truncateText(
        asString(record.summary) !== "" ? record.summary : record.advice,
        60,
      );
      let severityLabel = t(`tail.severity.${severity}`);
      let clock = formatClock(record.at);

      /** @type {any[]} */
      let headChildren = [];
      if (declined) {
        headChildren.push(
          h("span", { className: "dsh-advisor-turn-sev", key: "declined" }, t("tail.declined")),
        );
      } else {
        headChildren.push(
          h(
            "span",
            { className: "dsh-advisor-turn-sev", key: "sev" },
            `${t("tail.title")} · ${severityLabel}`,
          ),
        );
        if (summaryText !== "") {
          headChildren.push(
            h("span", { className: "dsh-advisor-turn-sum", key: "sum" }, summaryText),
          );
        }
      }
      if (clock !== "") {
        headChildren.push(
          h(
            "span",
            {
              className: "dsh-advisor-turn-time",
              key: "time",
              title: new Date(record.at).toLocaleString(),
            },
            clock,
          ),
        );
      }

      /** @type {any[]} */
      let bodyChildren = [
        h(
          "div",
          { className: "dsh-advisor-turn-advice", key: "advice" },
          asString(record.advice) === "" ? t("tail.empty") : record.advice,
        ),
      ];
      let traceText = traceTextOf(record, t);
      if (traceText !== "") {
        bodyChildren.push(
          h(
            "div",
            { className: "dsh-advisor-turn-meta", "data-advisor-trace": "", key: "trace" },
            `${t("tail.trace.label")}${t("tail.trace.sep")}${traceText}`,
          ),
        );
      }
      let requestPreview = asString(record.requestPreview);
      if (requestPreview !== "") {
        let previewChars = countOf(record.requestChars);
        let previewNote =
          record.requestPreviewTruncated === true
            ? t("tail.trace.previewTruncated").replace("{chars}", formatCount(previewChars))
            : t("tail.trace.previewFull").replace("{chars}", formatCount(previewChars));
        bodyChildren.push(
          h("div", { className: "dsh-advisor-turn-preview", key: "preview" }, [
            h("div", { className: "dsh-advisor-turn-preview-row", key: "row" }, [
              h("span", { className: "dsh-advisor-turn-meta", key: "note" }, previewNote),
              h(
                "button",
                {
                  className: "dsh-advisor-btn",
                  "data-advisor-preview-toggle": "",
                  key: "toggle",
                  onClick: function togglePreview() {
                    setPreviewOpen(function flip(/** @type {boolean} */ prev) {
                      return !prev;
                    });
                  },
                  type: "button",
                },
                previewOpen ? t("tail.trace.previewHide") : t("tail.trace.preview"),
              ),
            ]),
            previewOpen
              ? h(
                  "pre",
                  { className: "dsh-advisor-turn-pre", "data-advisor-preview": "", key: "pre" },
                  requestPreview,
                )
              : null,
          ]),
        );
      } else if (countOf(record.requestChars) > 0) {
        bodyChildren.push(
          h(
            "div",
            { className: "dsh-advisor-turn-meta", key: "previewNone" },
            t("tail.trace.previewNone"),
          ),
        );
      }
      let anchors = record.anchors;
      if (anchors && typeof anchors === "object") {
        if (countOf(anchors.checked) > 0 && countOf(anchors.verified) === 0) {
          bodyChildren.push(
            h(
              "div",
              { className: "dsh-advisor-turn-warn", key: "anchors" },
              t("tail.anchors").replace("{checked}", String(countOf(anchors.checked))),
            ),
          );
        }
        if (anchors.downgraded === true) {
          bodyChildren.push(
            h(
              "div",
              { className: "dsh-advisor-turn-warn", key: "downgraded" },
              t("tail.downgraded"),
            ),
          );
        }
      }

      return h(
        "div",
        {
          className: "dsh-advisor-turn",
          "data-advisor-turn": String(turnNumber),
          "data-advisor-status": declined ? "declined" : "reviewed",
          "data-advisor-trigger": asString(record.trigger).trim(),
        },
        [
          h(
            "div",
            {
              "aria-expanded": expanded ? "true" : "false",
              "aria-label": t("tail.aria"),
              className: "dsh-advisor-turn-head",
              key: "head",
              role: "button",
              tabIndex: 0,
              title: declined ? t("tail.declined") : summaryText,
              onClick: function toggleExpanded() {
                setExpanded(function flip(/** @type {boolean} */ prev) {
                  return !prev;
                });
              },
              onKeyDown: function onKeyDown(/** @type {any} */ event) {
                if (!event) return;
                if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
                if (typeof event.preventDefault === "function") event.preventDefault();
                setExpanded(function flip(/** @type {boolean} */ prev) {
                  return !prev;
                });
              },
            },
            headChildren,
          ),
          expanded
            ? h("div", { className: "dsh-advisor-turn-body", key: "body" }, bodyChildren)
            : null,
        ],
      );
    }

    // ------------------------------------------------------------------
    // 设置页卡片（settings.general.item）
    // ------------------------------------------------------------------

    /**
     * 设置卡折叠/帮助的 UI 状态。放在组件外：宿主重渲染设置槽位时组件可能重挂，
     * 但用户已经展开的高级区不应该被悄悄收起；页面刷新才复位。
     * @type {Record<string, any>}
     */
    let settingsUiState = { advanced: false, status: false, off: false, help: "" };

    /**
     * 设置页 → 通用 的「顾问」卡片。`settings.general.item` 是无 owner props 的 list 槽，
     * sessionId 拿不到时传空串（宿主只跳过按会话的字段）；数据全部经 props.api 现取。
     * 任何 RPC 失败/畸形都只落成一行内联错误 + 重试，绝不抛错。
     * @param {any} props
     * @returns {any}
     */

    exports.inject = ["slots", "locale", "connection"];

    /** @param {any} ctx */
    exports.apply = function apply(ctx) {
      // 新增文案集中在这里合并进内嵌字典：locale/*.json 是「给人看的清单 + 宿主侧文案」，
      // 而 slot 的 t() 只认这里注册的字典。两处必须同步（`test/locale-parity.test.js` 会守住）。

      ctx.effect(
        () =>
          ctx.locale.register(NS, {
            zh,
            en,
          }),
        "advisor: dictionaries",
      );

      /** @type {any} */
      let t;
      try {
        t = ctx.locale.bind(NS);
      } catch (_error) {
        t = function fallbackT(/** @type {string} */ key) {
          return key;
        };
      }

      // 注入样式；判重让 HMR / 重复挂载不会插第二份。
      ctx.effect(() => {
        if (typeof document === "undefined" || !document.head) return undefined;
        let selector = `style[data-plugin=${JSON.stringify(PLUGIN_ID)}]`;
        if (document.querySelector(selector) !== null) return undefined;
        let tag = document.createElement("style");
        tag.dataset.plugin = PLUGIN_ID;
        tag.textContent = CSS;
        document.head.appendChild(tag);
        return () => {
          tag.remove();
        };
      }, "advisor: styles");

      let toastStore = createStore(null);
      let toastSeq = 0;

      /**
       * @param {string} message
       * @param {"ok" | "error" | "info"} [tone]
       */
      function showToast(message, tone) {
        let text = asString(message).trim();
        if (text === "") return;
        toastSeq += 1;
        toastStore.set({
          id: toastSeq,
          message: text,
          tone: tone === "error" || tone === "ok" ? tone : "info",
        });
      }

      /**
       * 命令回执（多行、常驻到关闭）。与 toast 共用同一个 overlay 槽：
       * 后一条替换前一条，避免右下角堆叠。
       * @param {string} message
       * @param {"ok" | "error" | "info"} [tone]
       */
      function showReceipt(message, tone) {
        let text = asString(message).trim();
        if (text === "") return;
        toastSeq += 1;
        toastStore.set({
          id: toastSeq,
          message: text,
          mode: "receipt",
          tone: tone === "error" || tone === "ok" ? tone : "info",
        });
      }

      /**
       * 宿主的本地命令回执事件（`command/executed`，见
       * `dsh-client-ui-commands/src/client/service.ts` 的 `notifyExecuted`）。
       *
       * **参数顺序必须是宿主声明 `(sessionId, name, result)`**：监听器是被
       * `listener(sessionId, name, result)` 直接调用的；写成 `(name, result)` 会把
       * sessionId 当命令名，结果永远收不到回执（审计 USIM-U2-07 修复里最隐蔽的一处）。
       * 只有本浏览器实际提交成功才触发，因此不会把历史/别的客户端的命令弹出来。
       * @param {any} _sessionId
       * @param {any} name
       * @param {any} result
       */
      function onCommandExecuted(_sessionId, name, result) {
        let receipt = receiptOf(name, result);
        if (receipt === null) return;
        // 测试观测点（`__test.lastCommandReceipt` 读取）；生产路径没有额外副作用。
        lastCommandReceipt = receipt;
        showReceipt(receipt.text, receipt.tone);
      }

      /**
       * 取宿主服务（可能缺席，绝不抛）。
       * @param {string} name
       * @returns {any}
       */
      function serviceOf(name) {
        try {
          if (ctx && typeof ctx.get === "function") {
            let found = ctx.get(name);
            if (found !== undefined && found !== null) return found;
          }
        } catch (_error) {
          /* 服务未挂载 */
        }
        try {
          return ctx ? ctx[name] : undefined;
        } catch (_error) {
          return undefined;
        }
      }

      /**
       * Typert Remote 调用：统一解 `{ ok, value }` 信封，失败返回 undefined（调用方决定降级）。
       * @param {string} method
       * @param {any} [request]
       * @returns {Promise<any>}
       */
      function callRemote(method, request) {
        return new Promise((resolve) => {
          let channel;
          try {
            let connection = serviceOf("connection");
            channel = connection ? connection.rpc : undefined;
          } catch (_error) {
            channel = undefined;
          }
          if (!channel || typeof channel.call !== "function") {
            resolve(undefined);
            return;
          }
          try {
            let payload = request === undefined ? { args: {} } : { args: { request: request } };
            Promise.resolve(channel.call("/api", `advisor/${method}`, payload)).then(
              (result) => {
                resolve(unwrapEnvelope(result));
              },
              () => {
                resolve(undefined);
              },
            );
          } catch (_error) {
            resolve(undefined);
          }
        });
      }

      /** 本次打开选择器的候选行缓存：id → 行（用于 onSelect 拿回 route/reason）。 */
      /** @type {Map<string, any>} */
      let lastRows = new Map();

      /** 「顾问尚未就绪」引导项：RPC 缺失/畸形/空目录时的唯一降级出口。 */
      function notReadyOption() {
        return {
          id: "advisor:not-ready",
          label: t("notReady.label"),
          detail: t("notReady.detail"),
          kind: "not-ready",
          reason: "",
          route: null,
        };
      }

      /**
       * 把 RPC 数据摊平成宿主 popupSelect 需要的行；空 / 畸形时退回引导项。
       * @param {any} raw
       * @returns {any[]}
       */
      function buildOptions(raw) {
        let data = normalizeCandidates(raw);
        /** @type {any[]} */
        let rows = [];
        /** @type {Set<string>} */
        let seen = new Set();
        /** @param {any} row */
        let push = (row) => {
          if (!row || typeof row.id !== "string" || row.id === "" || seen.has(row.id)) return;
          seen.add(row.id);
          rows.push(row);
        };

        if (data !== null && data.current !== null) {
          push({
            id: `current:${data.current.id}`,
            label: data.current.label,
            detail: data.current.detail || t("current.detail"),
            group: { name: "current", label: t("group.current") },
            active: true,
            kind: "current",
            reason: "",
            route: data.current.route,
          });
        }

        if (data !== null) {
          for (let index = 0; index < data.groups.length; index += 1) {
            let group = data.groups[index];
            let groupField =
              group.label === "" ? undefined : { name: `group:${index}`, label: group.label };
            for (let j = 0; j < group.items.length; j += 1) {
              let item = group.items[j];
              let blocked = item.disabled === true;
              push({
                id: `model:${item.id}`,
                label: blocked ? `${item.label} ⚠` : item.label,
                detail: blocked ? item.reason || item.detail || t("blocked.detail") : item.detail,
                group: groupField,
                kind: blocked ? "blocked" : "model",
                reason: item.reason,
                route: item.route,
                disabled: blocked,
              });
            }
          }
          for (let k = 0; k < data.extras.length; k += 1) {
            let extra = data.extras[k];
            if (extra.id === "off") {
              push({
                id: "off",
                label: extra.label || t("off.label"),
                detail: extra.detail || t("off.detail"),
                group: { name: "extras", label: t("group.extras") },
                kind: "off",
                reason: "",
                route: null,
              });
            } else {
              push({
                id: "settings",
                label: extra.label || t("settings.label"),
                detail: extra.detail || t("settings.detail"),
                group: { name: "extras", label: t("group.extras") },
                kind: "settings",
                reason: "",
                route: null,
              });
            }
          }
        }

        let hasChoice = rows.some((row) => row.kind === "model" || row.kind === "current");
        if (!hasChoice) return [notReadyOption()].concat(rows);
        return rows;
      }

      /**
       * 取候选列表。宿主的 SRC 派发按方法参数名做严格校验：宿主方法没有声明参数时
       * 传 `request` 会被判 "unexpected request"；声明了 `request` 时又必须传。
       * 两种形状都兼容：先按无参数调用，失败再带空 request 重试一次。
       * @returns {Promise<any>}
       */
      async function fetchCandidates() {
        let raw = await callRemote("candidates", undefined);
        if (raw === undefined || isRpcFailure(raw)) raw = await callRemote("candidates", {});
        return raw;
      }

      /**
       * 每次打开选择器都重新 RPC（宿主的路由/模型随时可能被用户改），绝不跨次缓存。
       * @returns {Promise<any[]>}
       */
      async function optionsFor() {
        /** @type {any[]} */
        let rows;
        try {
          let raw = await fetchCandidates();
          rows = buildOptions(raw);
        } catch (_error) {
          rows = [notReadyOption()];
        }
        if (!Array.isArray(rows) || rows.length === 0) rows = [notReadyOption()];
        lastRows = new Map();
        for (let index = 0; index < rows.length; index += 1) {
          lastRows.set(rows[index].id, rows[index]);
        }
        return rows;
      }

      /**
       * 尽力把 `/advisor doctor` 写进会话输入框草稿；拿不到输入框就返回 false（绝不报错）。
       * @param {any} sessionId
       * @param {string} text
       * @returns {boolean}
       */
      function writeDraft(sessionId, text) {
        try {
          if (typeof sessionId !== "string" || sessionId === "") return false;
          let conversation = serviceOf("conversation");
          let input = conversation ? conversation.input : undefined;
          if (!input) return false;
          /** @type {any} */
          let facade;
          if (typeof input.shell === "function") {
            try {
              facade = input.shell(sessionId);
            } catch (_error) {
              facade = undefined;
            }
          }
          if (!facade && typeof input.for === "function") {
            let sessions = serviceOf("sessions");
            let scope =
              sessions && typeof sessions.scope === "function"
                ? sessions.scope(sessionId)
                : undefined;
            if (scope !== undefined) facade = input.for(scope);
          }
          if (!facade) return false;
          let actions =
            facade.actions && typeof facade.actions === "object" ? facade.actions : facade;
          if (typeof actions.setDraft !== "function") return false;
          actions.setDraft(text);
          return true;
        } catch (_error) {
          return false;
        }
      }

      /**
       * 「去配置」的降级路径：0.2.2 的设置面板是 slot 壳，宿主没有向业务包暴露「打开设置页」
       * 的客户端导航 API，所以退化成把 /advisor doctor 塞进输入框草稿（拿不到输入框就只提示）。
       * @param {any} sessionId
       */
      function openSettingsBestEffort(sessionId) {
        if (writeDraft(sessionId, "/advisor doctor")) {
          showToast(t("settings.hint"), "info");
          return;
        }
        showToast(t("toast.settings"), "info");
      }

      /**
       * 选中回调：成功/失败都必须有反馈；永不抛错（宿主会把它当命令失败弹错误）。
       * @param {any} option
       * @param {any} session
       */
      async function onSelect(option, session) {
        try {
          let sessionId = session && typeof session.sessionId === "string" ? session.sessionId : "";
          let optionId = option && typeof option.id === "string" ? option.id : "";
          let row = optionId === "" ? null : lastRows.get(optionId);
          if (!row && option && typeof option === "object") row = option;
          if (!row) {
            showToast(t("toast.stale"), "error");
            return;
          }

          if (row.kind === "current") {
            showToast(t("toast.current"), "info");
            return;
          }
          if (row.kind === "blocked") {
            showToast(row.reason || t("blocked.detail"), "error");
            return;
          }
          if (row.kind === "not-ready") {
            openSettingsBestEffort(sessionId);
            return;
          }
          if (row.kind === "settings") {
            openSettingsBestEffort(sessionId);
            return;
          }
          if (row.kind === "off") {
            let result = await callRemote("setModel", {
              provider: "",
              model: "",
              reasoningEffort: "",
            });
            let outcome = interpretSetModel(result, t);
            showToast(outcome.ok ? t("toast.off") : outcome.message, outcome.ok ? "info" : "error");
            return;
          }

          let route = row.route || parseRouteId(row.id);
          if (!route || route.provider === "" || route.model === "") {
            showToast(t("toast.stale"), "error");
            return;
          }
          let request = {
            provider: route.provider,
            model: route.model,
            reasoningEffort: asString(route.reasoningEffort),
          };
          let applied = await callRemote("setModel", request);
          let outcome = interpretSetModel(applied, t);
          if (!outcome.ok) {
            showToast(outcome.message, "error");
            return;
          }
          let appliedRoute = outcome.route || request;
          let provider = asString(appliedRoute.provider) || request.provider;
          let model = asString(appliedRoute.model) || request.model;
          let rawEffort =
            appliedRoute.reasoningEffort !== undefined
              ? appliedRoute.reasoningEffort
              : appliedRoute.effort;
          let effort = asString(rawEffort) || request.reasoningEffort;
          showToast(
            t("toast.applied")
              .replace("{route}", `${provider}/${model}`)
              .replace("{effort}", effort === "" ? t("effort.auto") : effort),
            "ok",
          );
        } catch (_error) {
          showToast(t("error.failed"), "error");
        }
      }

      // ------------------------------------------------------------------
      // 注册：toast（shell.overlay）+ `/advisor` 命令装饰（popupSelect）
      // ------------------------------------------------------------------

      // shell.overlay 是常驻浮层：默认渲染 null，只有 showToast 之后才出现一行提示。
      ctx.effect(
        () =>
          ctx.slots.inject("shell.overlay", () =>
            ctx.slots.register(
              { name: "shell.overlay", id: "advisor", order: 860, locale: NS },
              function AdvisorOverlay(/** @type {any} */ props) {
                return h(AdvisorToast, Object.assign({}, props, { store: toastStore }));
              },
            ),
          ),
        "advisor: overlay toast",
      );

      /**
       * 设置卡片的 api：全部经 callRemote，形状固定为宿主声明的 request 字段。
       * 组件只负责渲染与降级，RPC 顺序由组件触发（options → models → modelInfo → updateSettings / doctor）。
       */
      let settingsApi = {
        options: (/** @type {string} */ sessionId) =>
          callRemote("options", { sessionId: sessionId }),
        models: (/** @type {string} */ provider) => callRemote("models", { provider: provider }),
        modelInfo: (/** @type {string} */ provider, /** @type {string} */ model) =>
          callRemote("modelInfo", { provider: provider, model: model }),
        updateSettings: (/** @type {any} */ patch) =>
          callRemote("updateSettings", { patch: patch }),
        doctor: (/** @type {string} */ sessionId) => callRemote("doctor", { sessionId: sessionId }),
        preview: (/** @type {string} */ sessionId) =>
          callRemote("preview", { sessionId: sessionId }),
        notify: (/** @type {string} */ message, /** @type {string} */ tone) =>
          showToast(message, tone === "error" || tone === "ok" ? tone : "info"),
      };

      // 设置页 → 通用：顾问的模式、路由、预算、隐私与状态摘要。
      ctx.effect(
        () =>
          ctx.slots.inject("settings.section", () =>
            ctx.slots.register(
              {
                name: "settings.section",
                id: "advisor",
                order: 92,
                label: () => t("settings.nav"),
                locale: NS,
                // 同时注入 apply 里绑定的 t：宿主没给 props.t 时也不会退化成裸 key。
                inject: () => ({ api: settingsApi, t: t }),
              },
              AdvisorSettingsLazy,
            ),
          ),
        "advisor: settings card",
      );

      /**
       * 拉某会话的顾问记录：同一 sessionId 只发一次 RPC（in-flight Promise 也进缓存），
       * 失败/畸形一律退化成空数组并清掉缓存（下次挂载可重试），绝不弹错。
       * @param {string} sessionId
       * @returns {Promise<any[]>}
       * @param {string} sessionId @param {boolean} [force]
       */
      function loadAdvice(sessionId, force) {
        if (typeof sessionId !== "string" || sessionId === "") return Promise.resolve([]);
        if (force === true) adviceCache.delete(sessionId);
        let cached = adviceCache.get(sessionId);
        // 缓存带 TTL：影子/答后建议是在回合**结束之后**才落盘的，
        // 永远命中旧 Promise 会让顾问线永远不出现（真机踩过）。
        if (cached !== undefined) {
          if (Date.now() - cached.at < ADVICE_CACHE_TTL_MS) return cached.promise;
          adviceCache.delete(sessionId);
        }
        let pending = callRemote("advice", { sessionId: sessionId }).then(
          function onAdvice(raw) {
            let items = normalizeAdviceItems(raw);
            if (items === null) {
              adviceCache.delete(sessionId);
              return [];
            }
            return items;
          },
          function onAdviceFailed() {
            adviceCache.delete(sessionId);
            return [];
          },
        );
        adviceCache.set(sessionId, { at: Date.now(), promise: pending });
        return pending;
      }

      /** 顾问线的 api：只有一个方法，失败已在 loadAdvice 里降级。 */
      let tailApi = {
        advice: (/** @type {string} */ sessionId, /** @type {boolean} [force] */ force) =>
          loadAdvice(sessionId, force === true),
      };

      // 顾问线：每轮答案尾部一行（与 next-step 的决策卡并存，order 排在其后）。
      ctx.effect(
        () =>
          ctx.slots.inject("conversation.chat.turnTail", () =>
            ctx.slots.register(
              {
                name: "conversation.chat.turnTail",
                id: "advisor-turn-line",
                order: 1100,
                locale: NS,
                inject: () => ({ api: tailApi, t: t }),
              },
              AdvisorTurnLine,
            ),
          ),
        "advisor: turn line",
      );

      /**
       * `/advisor` 命令卡片：宿主 command 节点的 keyed 子 slot（`CommandNodeView` 用
       * `entryKey: node.name` 分发）。key 必须是命令名，否则永远落到宿主的通用卡片上。
       * 槽不存在时宿主自己的 fallback 仍然生效（只是回到单行省略号），不影响插件激活。
       */
      ctx.effect(
        () =>
          ctx.slots.inject("conversation.chat.commandview", () =>
            ctx.slots.register(
              {
                name: "conversation.chat.commandview",
                id: "advisor-command",
                key: COMMAND_NAME,
                locale: NS,
              },
              AdvisorCommandCard,
            ),
          ),
        "advisor: command card",
      );

      // 命令回执：宿主的本地执行确认事件（缺失时静默降级）。
      try {
        if (typeof ctx.on === "function") {
          ctx.effect(
            () => ctx.on("command/executed", onCommandExecuted),
            "advisor: command receipt",
          );
        }
      } catch (_error) {
        /* 旧宿主没有这个事件：卡片仍可读，只是少了即时回执 */
      }

      /**
       * 装饰 `/advisor`：宿主 popupSelect 打开模型选择器。
       * 必须等 commandUi 服务就绪（它不一定在 apply 时已挂载），否则装饰会被静默跳过。
       * @param {any} scope
       * @param {any} commandUi
       */
      function installCommandDecoration(scope, commandUi) {
        scope.effect(
          () =>
            commandUi.decorate({
              name: "advisor",
              // 缺了 available，不同宿主的菜单/回车路径会直接跳过装饰（表现为回车没反应）。
              available: (/** @type {any} */ session) =>
                Boolean(session && typeof session.sessionId === "string"),
              ui: {
                kind: "popupSelect",
                searchMode: "substring",
                searchLabels: () => ({
                  placeholder: t("search.placeholder"),
                  empty: t("search.empty"),
                  noResults: t("search.noResults"),
                }),
                options: () => optionsFor(),
                onSelect: (/** @type {any} */ option, /** @type {any} */ session) =>
                  onSelect(option, session),
              },
            }),
          "advisor: command decoration",
        );
      }

      try {
        if (typeof ctx.inject === "function") {
          ctx.inject(["commandUi"], (/** @type {any} */ scope) => {
            let commandUi =
              (scope ? scope.commandUi : undefined) ||
              (scope && typeof scope.get === "function" ? scope.get("commandUi") : undefined) ||
              serviceOf("commandUi");
            if (commandUi && typeof commandUi.decorate === "function") {
              installCommandDecoration(scope || ctx, commandUi);
            }
          });
        } else {
          let commandUi = serviceOf("commandUi");
          if (commandUi && typeof commandUi.decorate === "function") {
            installCommandDecoration(ctx, commandUi);
          }
        }
      } catch (_error) {
        /* commandUi 缺失：不装饰；宿主命令本身仍然可用 */
      }
    };

    // 供 node:vm 单测读取的纯函数出口（非枚举，不影响运行时）。
    Object.defineProperty(exports, "__test", {
      value: Object.freeze({
        parseRouteId: parseRouteId,
        normalizeCandidates: normalizeCandidates,
        interpretSetModel: interpretSetModel,
        clampInt: clampInt,
        // 命令回执/轻提示定位（发版后真机 bug：固定在右下角会盖住 composer 与发送按钮）。
        toastBottomOffset: toastBottomOffset,
        toastMaxHeight: toastMaxHeight,
        toastBodyMaxHeight: toastBodyMaxHeight,
        clampFloat: clampFloat,
        clampMoney: clampMoney,
        formatMoneyInput: formatMoneyInput,
        convertCurrency: convertCurrency,
        normalizeSettingsView: normalizeSettingsView,
        effectiveState: effectiveState,
        commandLineOf: commandLineOf,
        commandCardView: commandCardView,
        receiptOf: receiptOf,
        lastCommandReceipt: () => lastCommandReceipt,
        normalizeOptions: normalizeOptions,
        normalizeModels: normalizeModels,
        normalizeModelInfo: normalizeModelInfo,
        normalizeDoctor: normalizeDoctor,
        normalizePreview: normalizePreview,
        normalizeStringList: normalizeStringList,
        diffSettings: diffSettings,
        interpretUpdate: interpretUpdate,
        normalizeAdviceItems: normalizeAdviceItems,
        formatClock: formatClock,
        traceTextOf: traceTextOf,
        triggerLabel: triggerLabel,
        truncateText: truncateText,
        turnNumberOf: turnNumberOf,
        slotTurnNumber: slotTurnNumber,
        isAdviceTurnReady: isAdviceTurnReady,
        // 注入的样式表文本：给「只用宿主真实存在的主题 token」这条回归用例读。
        clientCss: () => CSS,
        // 单测把「已保存」短暂态改短，避免真等 2.5s（生产值不变）。
        settingsSaveTiming: SETTINGS_SAVE_TIMING,
      }),
    });

    try {
      if (typeof require.async === "function") {
        require.async("./client.advisor-fields.js").then(
          (mod) => {
            advisorFieldsModule = mod;
            markChunkReady();
            buildAdvisorFields = advisorFieldsModule({ h });
            /** @type {any} */ (window).__dshClientChunks = Object.assign(
              /** @type {any} */ (window).__dshClientChunks || {},
              { advisorFields: true },
            );
          },
          (error) => {
            /** @type {any} */ (window).__dshClientChunks = Object.assign(
              /** @type {any} */ (window).__dshClientChunks || {},
              { advisorFields: String(/** @type {any} */ (error)?.message || error).slice(0, 200) },
            );
          },
        );
      }
    } catch (error) {
      /** @type {any} */ (window).__dshClientChunks = Object.assign(
        /** @type {any} */ (window).__dshClientChunks || {},
        { advisorFields: String(/** @type {any} */ (error)?.message || error).slice(0, 200) },
      );
    }

    /**
     * 设置分节（chunk）的惰性工厂：未就绪返回 null，就绪后创建一次并复用。
     * @returns {any}
     */
    function ensureAdvisorSettings() {
      if (advisorSettingsModule === null) return null;
      if (advisorSettingsComponent === null) {
        advisorSettingsComponent = advisorSettingsModule({
          React,
          h,
          SETTINGS_ADVANCED_FIELDS,
          SETTINGS_DEFAULTS,
          SETTINGS_INT_FIELDS,
          SETTINGS_LIMITS,
          SETTINGS_MODES,
          SETTINGS_MONEY_FIELDS,
          SETTINGS_POST_ANSWER,
          SETTINGS_SAVE_TIMING,
          SETTINGS_SCOPES,
          SETTINGS_TRACE_PROMPT,
          SETTINGS_UNLIMITED_FIELDS,
          asString,
          clampFloat,
          clampInt,
          clampMoney,
          convertCurrency,
          currencyOf,
          diffSettings,
          effectiveState,
          formatCount,
          formatMoney,
          formatMoneyInput,
          fromUsd,
          interpretUpdate,
          normalizeDoctor,
          normalizeModelInfo,
          normalizeModels,
          normalizeOptions,
          normalizePreview,
          normalizeSettingsView,
          normalizeStringList,
          settingsUiState,
          tOf,
          buildAdvisorFields,
        });
      }
      return advisorSettingsComponent;
    }

    try {
      if (typeof require.async === "function") {
        require.async("./client.advisor-settings.js").then(
          (mod) => {
            advisorSettingsModule = mod;
            markChunkReady();
            /** @type {any} */ (window).__dshClientChunks = Object.assign(
              /** @type {any} */ (window).__dshClientChunks || {},
              { advisorSettings: true },
            );
          },
          (error) => {
            /** @type {any} */ (window).__dshClientChunks = Object.assign(
              /** @type {any} */ (window).__dshClientChunks || {},
              {
                advisorSettings: String(/** @type {any} */ (error)?.message || error).slice(0, 200),
              },
            );
          },
        );
      }
    } catch (error) {
      /** @type {any} */ (window).__dshClientChunks = Object.assign(
        /** @type {any} */ (window).__dshClientChunks || {},
        { advisorSettings: String(/** @type {any} */ (error)?.message || error).slice(0, 200) },
      );
    }

    /** 设置分节的惰性包装：组件身份稳定，内部按需取 chunk（hooks 归属本组件）。 */
    /** @param {any} props */
    function AdvisorSettingsLazy(props) {
      useChunkReady(); // chunk 到达后触发一次重渲染（否则会永远停在 null）
      const impl = ensureAdvisorSettings();
      if (impl === null) return null;
      return h(impl, props);
    }

    return module.exports;
  },
});
