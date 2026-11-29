// @ts-check
// **会话消息的纯文本提取**：把宿主消息（`{ content: [{ type: "text", text }] }`）拍成一段文本。
//
// 为什么单独一个模块：同一段 8 行逻辑原先在 `overview.js`（`assistantText`）与 `service.js`
// （`extractText`）各写一份，字节相同、名字不同。它编码的是**宿主消息形状**这一事实——
// 形状一变要改两处，且两处一起改错也不会报错（各自都有调用方，产出相同错误）。
//
// 与 `cross-cutting.md` 的 `message-text` 概念不同：那个规范的是**渲染**（assistant 文本块拼接规则），
// 这份是本包内「消息 → 文本」的读数器，不跨包锁，只在本包内唯一。

/**
 * 取消息里的纯文本（只认 `type: "text"` 的块，按行拼接后 trim）。
 * @param {any} message 宿主消息（缺字段/形状不符时返回空串，不抛）
 * @returns {string}
 */
export function messageText(message) {
  const content = Array.isArray(message?.content) ? message.content : [];
  const parts = [];
  for (const block of content) {
    if (block && block.type === "text" && typeof block.text === "string") parts.push(block.text);
  }
  return parts.join("\n").trim();
}
