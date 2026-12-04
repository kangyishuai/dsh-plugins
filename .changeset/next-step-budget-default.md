---
"@kangyishuai/dsh-next-step": patch
---

兜底生成预算与设置默认同源：`DEFAULT_BASE_TOKENS` 从 500 提到 2000（与 `DEFAULT_SETTINGS.maxTokens` 同一个常量），空输出兜底升级预算相应为 4000。500 在推理模型上会被推理块吃光、稳定产出空文本（2026-11-28 实测），这次把最后一个 500 字面量收掉。
