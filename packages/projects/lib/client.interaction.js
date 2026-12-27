// @ts-check
// client 半的**交互期辅助**（chunk）：只在用户交互之后才用到，所以不占 `client.js` 的行数预算。
//
// 为什么独立成文件（ADR 0030）：`client.js` 是单文件 classic script，受 ARCH006 约束只许变小；
// 宿主支持包内动态 chunk（`require.async("./client.<name>.js")`，见 docs/runtime §24），
// 于是「交互后才用到」的纯函数可以搬到这里。约束：不能引用 `client.js` 的闭包（`h`/`styles`/`t`），
// 需要的东西一律当参数传进来；`client.js` 侧用 `interactionReady` 守卫做降级。
window.__ModuleLoader__.load({
  id: "@kangyishuai/dsh-projects/client.interaction.js",
  factory() {
    /**
     * 弹层里可聚焦的元素（焦点陷阱用）。
     * @param {any} root
     * @returns {any[]}
     */
    function modalFocusables(root) {
      if (!root || typeof root.querySelectorAll !== "function") return [];
      return Array.prototype.slice
        .call(
          root.querySelectorAll(
            'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])',
          ),
        )
        .filter((node) => {
          var element = /** @type {any} */ (node);
          return element.disabled !== true && element.tabIndex !== -1;
        });
    }

    /**
     * 弹层的 document 级键盘处理：Esc 关闭、Tab / Shift+Tab 在弹层内循环。
     * `client.js` 在 chunk 就绪后以 capture 注册，cleanup 时移除；闭包只带 root/doc/onEscape。
     * @param {any} root
     * @param {any} doc
     * @param {() => void} onEscape
     * @returns {(event: any) => void}
     */
    function modalKeyHandler(root, doc, onEscape) {
      return (event) => {
        if (!event) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (typeof onEscape === "function") onEscape();
          return;
        }
        if (event.key !== "Tab") return;
        var items = modalFocusables(root);
        if (items.length === 0) {
          event.preventDefault();
          return;
        }
        var firstItem = /** @type {any} */ (items[0]);
        var lastItem = /** @type {any} */ (items[items.length - 1]);
        var active = doc.activeElement;
        var inside = false;
        try {
          inside = typeof root.contains === "function" && root.contains(active) === true;
        } catch (_error) {
          inside = false;
        }
        if (!inside) {
          event.preventDefault();
          (event.shiftKey ? lastItem : firstItem).focus();
          return;
        }
        if (!event.shiftKey && active === lastItem) {
          event.preventDefault();
          firstItem.focus();
        } else if (event.shiftKey && active === firstItem) {
          event.preventDefault();
          lastItem.focus();
        }
      };
    }

    /**
     * ARIA tabs 的键盘行为（AUD-projects-ui-10）：roving tabindex 下左右方向键在页签间移动。
     * @param {string[]} ids @param {string} currentId
     * @param {(next: string) => void} select @param {string} attribute
     */
    function tabListKeyDown(ids, currentId, select, attribute) {
      return (/** @type {any} */ event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        if (ids.length === 0) return;
        event.preventDefault();
        var index = ids.indexOf(currentId);
        var delta = event.key === "ArrowRight" ? 1 : -1;
        var nextId = ids[(index + delta + ids.length) % ids.length];
        select(nextId);
        setTimeout(() => {
          var doc = typeof document === "undefined" ? null : document;
          var node = /** @type {any} */ (
            doc ? doc.querySelector(`[${attribute}="${nextId}"]`) : null
          );
          if (node && typeof node.focus === "function") node.focus();
        }, 0);
      };
    }

    /**
     * 删除例程确认框里的「影响面」一行（纯函数；`text` 由调用方传入，避免把 locale 拷贝搬过来）。
     * @param {any} routine
     * @param {(key: string, params?: Record<string, unknown>) => string} text
     * @returns {string}
     */
    function routineDeleteImpact(routine, text) {
      const item = routine && typeof routine === "object" ? routine : {};
      const parts = [];
      const name = String(item.name || item.id || "");
      if (name !== "") parts.push(name);
      const frequency = String(item.frequency || "");
      parts.push(
        frequency === "" ? text("routines.freqUnknown") : text(`routines.freq.${frequency}`),
      );
      const scheduleId = String(item.scheduleId || "");
      parts.push(
        scheduleId === ""
          ? text("routines.deleteNoSchedule")
          : text("routines.deleteSchedule", { scheduleId: scheduleId }),
      );
      const status = String(item.status?.status || item.hostStatus || "");
      parts.push(
        status === "active"
          ? text("routines.deleteDelivering")
          : text("routines.deleteNotDelivering"),
      );
      // 手动档没有宿主定时任务：措辞不能再写「宿主任务与历史一起移除」。
      parts.push(
        scheduleId === "" ? text("routines.deleteRecoveryManual") : text("routines.deleteRecovery"),
      );
      return parts.join(" · ");
    }

    return { modalFocusables, modalKeyHandler, routineDeleteImpact, tabListKeyDown };
  },
});
