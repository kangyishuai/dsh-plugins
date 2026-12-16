// @ts-check
// 这些函数通过 toString() 注入浏览器或 Electron 渲染进程，不能捕获模块变量。

/**
 * 只有未指定目标的普通操作才取首个已命名会话。切换会话后 DOM 可能重建，
 * 此时要按原来的 key 重新找行，不能打开另一行的菜单。
 * @template {{ textContent: string | null, getAttribute: (name: string) => string | null }} T
 * @param {T[]} rows
 * @param {string | null} [key]
 */
export function sessionMenuRow(rows, key) {
  return rows.find((row) => {
    if (key != null) return row.getAttribute("data-row-key") === key;
    return !["", "新会话", "New chat", "未命名"].includes((row.textContent ?? "").trim());
  });
}

/**
 * 用只读 plan 独立判断是否应有级联勾选框，避免把界面缺陷误判为没有测试数据。
 * @param {string[]} keys
 * @param {(id: string) => Promise<{sessionId: string, children: unknown[]}>} readPlan
 */
export async function findCascadeParent(keys, readPlan) {
  for (const key of keys) {
    const id = key.slice("session:".length);
    if (!key.startsWith("session:") || !id) throw new Error("无法识别会话行");
    const plan = await readPlan(id);
    if (plan?.sessionId !== id || !Array.isArray(plan.children)) {
      throw new Error("删除预览未返回目标会话及其子会话列表");
    }
    if (plan.children.length > 0) return { key, count: plan.children.length };
  }
  return null;
}

/**
 * React 提交展开状态和异步回执列表可能分两次渲染。只有已展开、按钮报出计数
 * 且行数一致才能判定列表就绪，不能把点击当帧的空 DOM 算作无数据。
 * @param {Document} page
 * @param {number} [attempts]
 */
export async function openReceipts(page, attempts = 40) {
  let clicked = false;
  let expanded = false;
  let count = null;
  let rows = 0;
  for (let i = 0; i < attempts; i++) {
    const box = page.querySelector("[data-session-delete-settings] [data-session-delete-receipts]");
    const toggle = /** @type {HTMLButtonElement | null} */ (
      box?.querySelector('[data-session-delete-disclosure="receipts"]')
    );
    if (!box || !toggle) return { status: "missing" };
    expanded = toggle.getAttribute("aria-expanded") === "true";
    const badge = toggle.lastElementChild?.textContent?.trim() ?? "";
    count = /^\d+$/u.test(badge) ? Number(badge) : null;
    rows = box.querySelectorAll("[data-session-delete-receipt]").length;
    if (expanded && rows === count) {
      const detailItems = box.querySelectorAll("[data-session-delete-receipt-item]").length;
      return { status: "ok", rows, detailItems };
    }
    if (!expanded && !clicked) {
      toggle.click();
      clicked = true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { status: "timeout", expanded, count, rows };
}
