#!/usr/bin/env node
// @ts-check
// 用法：
//   # 1) 带调试端口启动桌面版
//   open -a "DeepSeek Harness" --args --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1
//   # 2) 跑（发版门禁加 --require：连不上端口时失败而不是跳过）
//   pnpm smoke:btw-desktop --require
//   pnpm smoke:btw-desktop --require --deep   —— 另跑一次真实 /btw，验证真实数据根的 history 落盘
//
// 桌面端（Electron）只读回归：btw 的 client 半是否真的注入、原生右侧栏 tab 能否开关/收起。
// 覆盖（全部**只读**：只开浮层再 Esc 关闭，不提交、不发起任何模型调用）：
//   1. client 半已加载：`style[data-plugin="@kangyishuai/dsh-btw"]`
//   2. 输入框左侧出现 `[data-btw-toggle]` 按钮
//   3. 点开 → 右侧 `[data-btw-panel]` 出现（role=dialog，靠右、不遮挡输入框）
//   4. 抽屉里有标题或空状态，且没有 `[data-btw-error]`；有记录时答案按 Markdown 渲染
//   5. 宿主「收起」→ 右侧栏折叠（tab 保留）；再点「旁问」展开；「关闭」关闭 tab
//   6. 收尾：没有遗留抽屉
//
// 有草稿或正在生成时，默认跳过写入草稿的检查。--deep 要求会话空闲且输入框为空。
// 端口可用 --port 或 DSH_CDP_PORT 覆盖（默认 9222）。
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { readRecords } from "../packages/btw/lib/history.js";
import { btwRoot, historyFile, resolveDataRoot } from "../packages/btw/lib/paths.js";

/** 当前 DSH 数据根下 btw 的私有根（--deep 只读校验落盘记录用）。 @returns {string} */
function btwPrivateRoot() {
  return btwRoot(resolveDataRoot(undefined));
}

import { sleep } from "./lib/async-utils.mjs";
import { clearTestDraft, connectDesktopCdp, pressEnter, pressEscape } from "./lib/desktop-cdp.mjs";
import { fail } from "./lib/smoke-report.mjs";

const SHOTS = join(tmpdir(), "dsh-btw-desktop-shots");
const PLUGIN = "@kangyishuai/dsh-btw";

const STATE = `(() => {
  const style = document.querySelector('style[data-plugin="${PLUGIN}"]');
  const toggle = document.querySelector('[data-btw-toggle]');
  const overlay = document.querySelector('[data-btw-overlay]');
  const err = document.querySelector('[data-btw-error]');
  const panel = document.querySelector('[data-btw-panel]');
  const rect = panel ? panel.getBoundingClientRect() : null;
  const conversation = document.querySelector('[data-conversation-session]');
  const crect = conversation ? conversation.getBoundingClientRect() : null;
  const rightbar = document.querySelector('[data-sidebar-right-panel]');
  return {
    styleInjected: style !== null,
    pluginCount: document.querySelectorAll('style[data-plugin]').length,
    toggle: toggle !== null,
    overlay: overlay !== null,
    overlayRole: overlay ? overlay.getAttribute('role') : null,
    isTab: panel !== null && panel.hasAttribute('data-btw-tab'),
    noOverlap: rect !== null && crect !== null && crect.right <= rect.left + 1,
    rightbar: rightbar !== null,
    rightbarCollapsed: !!document.querySelector('[data-rightbar-collapsed="true"]'),
    rail: !!document.querySelector('[data-btw-rail]'),
    // USIM-U2-06：执行回执走 shell.overlay 的自绘 tray（空白会话里
    // 宿主的命令卡片不渲染，这是唯一的即时反馈通道）。
    toastTray: !!document.querySelector('[data-btw-toast-tray]'),
    markdown: document.querySelectorAll('[data-btw-md]').length,
    turns: document.querySelectorAll('[data-btw-turn]').length,
    error: err ? err.getAttribute('data-btw-error') : null,
    sessionId: conversation?.getAttribute("data-conversation-session"),
    emptyComposer: conversation?.querySelector("[data-composer-input]")?.textContent === "",
    running: !!document.querySelector('button[aria-label="停止生成"],button[aria-label="Stop generating"]'),
    bodyLen: document.body ? document.body.innerText.length : 0,
  };
})()`;

/** @param {any} state @param {string} sessionId */
const canWriteDraft = (state, sessionId) =>
  Boolean(sessionId && state.sessionId === sessionId && state.emptyComposer && !state.running);

const isPromotion = (/** @type {string} */ text) =>
  /^##\s/m.test(text) || /完整内容见右侧|side-question panel/.test(text);

const QUESTION = "reply with exactly OK";

/**
 * 提交前两次核对焦点、会话和输入，避免覆盖或提交原有草稿。
 * @param {Awaited<ReturnType<typeof connectDesktopCdp>>} cdp
 * @param {string} sessionId
 */
async function sendTestQuestion(cdp, sessionId) {
  const command = `/btw ${QUESTION}`;
  const ready = (/** @type {string} */ expected) =>
    cdp.evaluate(`(() => {
    const session = document.querySelector("[data-conversation-session]");
    const el = session?.querySelector("[data-composer-input]");
    if (session?.getAttribute("data-conversation-session") !== ${JSON.stringify(sessionId)} ||
        !el?.isContentEditable || el.textContent !== ${JSON.stringify(expected)}) return false;
    el.focus();
    return el === document.activeElement;
  })()`);
  if (!(await ready(""))) throw new Error("旁问测试需要当前会话的空输入框");
  await cdp.send("Input.insertText", { text: command });
  await sleep(800);
  await pressEscape(cdp);
  await sleep(400);
  if (!(await ready(command))) throw new Error("会话或草稿变化，已停止提交旁问");
  await pressEnter(cdp);
}

const main = async () => {
  const { values } = parseArgs({
    options: {
      port: { type: "string" },
      deep: { type: "boolean", default: false },
      require: { type: "boolean", default: false },
      shots: { type: "string" },
    },
    allowPositionals: true,
  });
  const port = Number(values.port ?? process.env.DSH_CDP_PORT ?? 9222);
  const shots = values.shots ?? SHOTS;

  /** @type {Awaited<ReturnType<typeof connectDesktopCdp>> | undefined} */
  let cdp;
  let passed = 0;
  let skipped = 0;
  let failed = 0;
  /** @param {string} name @param {boolean} ok @param {string} [detail] */
  const check = (name, ok, detail = "") => {
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || detail === "" ? "" : ` — ${detail}`}`);
    if (ok) passed += 1;
    else {
      failed += 1;
      fail(name);
    }
  };
  /** @param {string} name @param {string} detail */
  const skip = (name, detail) => {
    console.log(`SKIP ${name} — ${detail}`);
    skipped += 1;
  };

  try {
    try {
      cdp = await connectDesktopCdp(port);
    } catch (error) {
      const message = `连不上 127.0.0.1:${port}（${error instanceof Error ? error.message : String(error)}）`;
      if (values.require) check("连接桌面版", false, message);
      else skip("连接桌面版", `${message}，先带 --remote-debugging-port=${port} 重启桌面版`);
      return;
    }

    await sleep(1200);
    const initial = await cdp.evaluate(STATE);

    // 先判断插件是否装上：这是纯只读检测，与回合状态无关。
    // 顺序很重要——如果先做「忙就 SKIP」，会把「没装」误报成「忙」，
    // 让真问题（没装进当前 profile）永远藏着（2026-11-17 实测踩中）。
    check(
      "client 半已注入（style[data-plugin]）",
      initial.styleInjected === true,
      initial.styleInjected === true
        ? ""
        : `页面有 ${initial.pluginCount} 个插件样式，但没有 btw —— 没装进**当前运行的 profile**。` +
            "先确认实例用的是哪个 profile（进程参数里的 --profile），再 dsh plugin --profile <name> add @kangyishuai/dsh-btw，然后重启桌面版",
    );
    if (initial.styleInjected !== true) {
      return;
    }

    // 只读断言无条件执行：它们不改动任何状态，与回合是否在跑无关。
    // 只有会改动草稿的断言需要空闲会话。
    // 早期版本「忙就全 SKIP」，导致 agent 自己跑时 0 断言执行，正好是门禁要防的假绿。
    check("输入框左侧出现 btw 按钮", initial.toggle === true, JSON.stringify(initial));
    check(
      "旁问回执通道已挂载（toast tray，空白会话 /btw 的即时反馈）",
      initial.toastTray === true,
      JSON.stringify(initial),
    );

    const idle = canWriteDraft(initial, initial.sessionId);
    if (values.deep && !idle) {
      check("--deep 需要空闲会话和空白输入框，已保留原草稿", false);
      return;
    }

    if (initial.toggle !== true) {
      skip("抽屉开关", "按钮未出现，后续断言无意义");
    } else {
      // 点开
      await cdp.evaluate(
        `(() => { document.querySelector('[data-btw-toggle]').click(); return true; })()`,
      );
      await sleep(900);
      const opened = await cdp.evaluate(STATE);
      check(
        "点「旁问」在原生右侧栏打开 tab",
        opened.isTab === true && opened.overlay === false && opened.rightbar === true,
        JSON.stringify(opened),
      );
      check("右侧栏 tab 不遮挡主对话", opened.noOverlap === true, JSON.stringify(opened));
      if (opened.error) skip("tab 内容", `读历史失败：${opened.error}`);

      // ---- v0.3：档位选择器 / 徽章 / 追问 / 转正（全部只读）--------------
      const v03 = await cdp.evaluate(`(() => {
        const threads = document.querySelectorAll('[data-btw-thread]');
        const scope = document.querySelector('[data-btw-scope]');
        return {
          threads: threads.length,
          scope: scope !== null,
          scopeOptions: scope ? scope.options.length : 0,
          badge: (document.querySelector('[data-btw-badge]') || { innerText: '' }).innerText || '',
          followup: document.querySelectorAll('[data-btw-followup]').length,
          promote: document.querySelectorAll('[data-btw-promote]').length,
          echoToggle: !!document.querySelector('[data-btw-echo-toggle]'),
        };
      })()`);
      check(
        "档位选择器存在且有 4 个档位",
        v03.scope === true && v03.scopeOptions === 4,
        JSON.stringify(v03),
      );
      check(
        "徽章如实写明模型可见完整会话",
        typeof v03.badge === "string" && /完整会话|whole conversation/.test(v03.badge),
        String(v03.badge),
      );
      check("面板底部有「只在面板显示答案」开关", v03.echoToggle === true, JSON.stringify(v03));

      // USIM-U2-13：输入框要写清 Enter 发送 / Shift+Enter 换行；旁问输入框一共只有一个可见。
      const inputUi = await cdp.evaluate(`(() => ({
        hintCount: document.querySelectorAll('[data-btw-input-hint]').length,
        hint: ((document.querySelector('[data-btw-panel] [data-btw-input-hint]') || {}).innerText || '').trim(),
      }))()`);
      check(
        "旁问输入框给出 Enter/Shift+Enter 提示",
        inputUi.hintCount >= 1 && /Enter/.test(inputUi.hint) && /Shift/.test(inputUi.hint),
        JSON.stringify(inputUi),
      );

      if (v03.threads === 0) {
        // USIM-U2-06 / U1-20 同类：首次打开的空态必须解释「旁问是什么」，
        // 不能只写「还没有」——空白会话里这是用户唯一看到的说明。
        const emptyUi = await cdp.evaluate(`(() => ({
          text: ((document.querySelector('[data-btw-empty]') || {}).innerText || '').trim(),
        }))()`);
        check(
          "空态解释旁问是只读、不打断、不进历史",
          /只读|read-only/.test(emptyUi.text) &&
            /不打断|does not interrupt/.test(emptyUi.text) &&
            emptyUi.text.length >= 40,
          JSON.stringify(emptyUi),
        );
        skip("追问/转正按钮", "当前会话还没有旁问记录（先提一个 /btw 再跑）");
      } else {
        check("每条线程都有追问按钮", v03.followup === v03.threads, JSON.stringify(v03));
        check("每条线程都有转正按钮", v03.promote === v03.threads, JSON.stringify(v03));
        // 展开追问输入框（只展开，不提交）。
        // 点一次不生效就再点一次——这是约定 §6.1 说的「手势断言加一次不降低断言的重试」：
        // 面板刚渲染完时 React 可能还在处理上一帧，第一次点击会被吞（实测 2 次里偶发 1 次）。
        let expanded = { threadInput: false };
        for (let attempt = 1; attempt <= 2; attempt += 1) {
          await cdp.evaluate(
            `(() => { const b = document.querySelector('[data-btw-followup]'); if (b) b.click(); return true; })()`,
          );
          await sleep(600);
          expanded = await cdp.evaluate(
            `(() => ({ threadInput: !!document.querySelector('[data-btw-thread-input]') }))()`,
          );
          if (expanded.threadInput === true) break;
        }
        check("点追问后出现线程内输入框", expanded.threadInput === true, JSON.stringify(expanded));
        const followUi = await cdp.evaluate(`(() => ({
          visibleTextareas: [...document.querySelectorAll('[data-btw-panel] textarea')].filter((el) => el.offsetParent !== null).length,
          sendText: ((document.querySelector('[data-btw-thread-input] [data-btw-send]') || {}).innerText || '').trim(),
          toggleText: ((document.querySelector('[data-btw-followup]') || {}).innerText || '').trim(),
          followHint: ((document.querySelector('[data-btw-thread-input] [data-btw-input-hint]') || {}).innerText || '').trim(),
          scope: !!document.querySelector('[data-btw-thread-input] [data-btw-scope]'),
        }))()`);
        // USIM-U2-13：线程头的「追问/取消追问」是开关，发送按钮不能再叫「追问」，
        // 否则同一屏两个「追问」含义不同。
        check(
          "追问时只保留一个输入框，发送按钮不与「追问」重名",
          followUi.visibleTextareas === 1 &&
            followUi.scope === true &&
            followUi.sendText !== followUi.toggleText &&
            !/追问|Follow up/.test(followUi.sendText),
          JSON.stringify(followUi),
        );
        check(
          "线程内追问输入框同样有 Enter/Shift+Enter 提示",
          /Enter/.test(followUi.followHint) && /Shift/.test(followUi.followHint),
          JSON.stringify(followUi),
        );
        // 转正：只插草稿，**不发送** —— 断言 composer 有内容但对话流没有新节点
        const beforeFlow = await cdp.evaluate(
          `(() => document.querySelectorAll('[data-chat-flow-kind]').length)()`,
        );
        if (!idle || !canWriteDraft(await cdp.evaluate(STATE), initial.sessionId)) {
          skip("转正只插草稿", "需要空闲会话和空白输入框，已保留原草稿");
        } else {
          await cdp.evaluate(
            `(() => { const b = document.querySelector('[data-btw-promote]'); if (b) b.click(); return true; })()`,
          );
          await sleep(2000);
          const afterFlow = await cdp.evaluate(
            `(() => document.querySelectorAll('[data-chat-flow-kind]').length)()`,
          );
          const draftAfter = await cdp.evaluate(
            `(() => ((document.querySelector('[data-composer-input]') || {}).innerText || '').trim())()`,
          );
          check("转正把草稿插进输入框", draftAfter.length > 0, `长度 ${draftAfter.length}`);
          // 长线程转正时会回退成「摘要 + 指回面板」（见 docs/testing/btw.md），
          // 短线程仍是四节 Markdown 源码；两种都算可用的草稿。
          check(
            "转正草稿是四节 Markdown 或摘要（完整内容留在面板）",
            isPromotion(draftAfter),
            `长度 ${draftAfter.length}`,
          );
          check(
            "转正没有发送任何消息",
            afterFlow === beforeFlow,
            `flow ${beforeFlow} -> ${afterFlow}`,
          );
          // 清掉草稿：绝不把测试内容留在用户输入框里
          check(
            "转正后清空测试草稿",
            isPromotion(draftAfter) && (await clearTestDraft(cdp, initial.sessionId, draftAfter)),
          );
        }
      }

      // 收起右侧栏 → 再点「旁问」展开（「可以点击展开或者收起来」）
      await cdp.evaluate(
        `(() => { const b = document.querySelector('[data-sidebar-right-toggle]'); if (b) b.click(); return true; })()`,
      );
      await sleep(700);
      const collapsed = await cdp.evaluate(STATE);
      check(
        "点宿主「收起」收起右侧栏（tab 保留）",
        collapsed.rightbarCollapsed === true && collapsed.isTab === true,
        JSON.stringify(collapsed),
      );
      await cdp.evaluate(
        `(() => { document.querySelector('[data-btw-toggle]').click(); return true; })()`,
      );
      await sleep(800);
      const expanded = await cdp.evaluate(STATE);
      check(
        "再点「旁问」重新展开右侧栏与 tab",
        expanded.rightbarCollapsed === false && expanded.isTab === true,
        JSON.stringify(expanded),
      );

      // Esc 关闭 tab（先聚焦面板输入框，焦点不在面板时 Esc 留给宿主/设置）。
      await cdp.evaluate(
        `(() => { const el = document.querySelector('[data-btw-panel] textarea[data-btw-input]'); if (el) el.focus(); return true; })()`,
      );
      await sleep(300);
      for (const type of ["keyDown", "keyUp"]) {
        await cdp.send("Input.dispatchKeyEvent", {
          type,
          key: "Escape",
          code: "Escape",
          windowsVirtualKeyCode: 27,
          nativeVirtualKeyCode: 27,
        });
      }
      await sleep(700);
      const escClosed = await cdp.evaluate(STATE);
      check("按 Esc 关闭 tab", escClosed.isTab === false, JSON.stringify(escClosed));
      await cdp.evaluate(
        `(() => { document.querySelector('[data-btw-toggle]')?.click(); return true; })()`,
      );
      await sleep(800);
      const reopened = await cdp.evaluate(STATE);
      check(
        "Esc 后可再次打开 tab",
        reopened.isTab === true && reopened.rightbarCollapsed === false,
        JSON.stringify(reopened),
      );

      // 关闭 tab（只读收尾：不在用户会话里留下打开的面板）
      await cdp.evaluate(
        `(() => { const b = document.querySelector('[data-btw-close]'); if (b) b.click(); return true; })()`,
      );
      await sleep(700);
      const closed = await cdp.evaluate(STATE);
      check("点「关闭」关闭 tab", closed.isTab === false, JSON.stringify(closed));

      // 这里仅核对，不清空期间可能新出现的用户输入。
      if (idle) {
        const current = await cdp.evaluate(STATE);
        check(
          "结束时输入框已还原为空",
          current.sessionId === initial.sessionId && current.emptyComposer,
        );
      } else {
        skip("结束时输入框已还原为空", "进入时没有可用的空白输入框，保留原样");
      }
    }

    // ---- 设置分节（只读）--------------------------------------------
    // 打开账号菜单 → 设置 → 点「旁问」nav → 断言分节渲染 → Esc 关闭。
    // 打不开设置对话框（未登录 / 门禁）时只报 SKIP，不制造失败。
    const openedSettings = await cdp.evaluate(`(() => {
      const label = (b) => ((b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '')).trim();
      const acct = [...document.querySelectorAll('button')].find((b) => /账号|Account/i.test(label(b)));
      if (!acct) return 'no-account-button';
      acct.click();
      return 'clicked';
    })()`);
    await sleep(900);
    const clickedSettings = await cdp.evaluate(`(() => {
      const label = (b) => ((b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '')).trim();
      // 账号菜单里的菜单项 textContent 会带快捷键标记（"设置⌘,"），不能用 ^...$ 精确匹配。
      // 用「以设置开头」并排除明显不是设置的长文案。
      const item = [...document.querySelectorAll('[role="menuitem"],button')].find((b) => {
        const text = label(b);
        if (/意见反馈|退出登录|feedback|sign out/i.test(text)) return false;
        return /^设置|^Settings\b/i.test(text);
      });
      if (!item) return false;
      item.click();
      return true;
    })()`);
    await sleep(1500);
    const settingsState = await cdp.evaluate(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const title = dialog ? dialog.getAttribute('aria-label') || '' : '';
      return {
        dialog: dialog !== null,
        title,
        gated: /开始使用|Get started|添加 API Key|Add API key/i.test(dialog ? dialog.innerText || '' : ''),
        nav: [...document.querySelectorAll('[role=tab],nav button')].map((b) => (b.textContent || '').trim()).filter(Boolean).slice(0, 16),
      };
    })()`);
    if (openedSettings !== "clicked" || clickedSettings !== true) {
      skip("设置分节", `打不开设置入口（account=${openedSettings}, settings=${clickedSettings}）`);
    } else if (settingsState.gated) {
      skip("设置分节", "设置对话框被「开始使用 / 添加 API Key」门禁挡住（需要已登录的桌面版）");
    } else {
      const clickedNav = await cdp.evaluate(`(() => {
        const nodes = [...document.querySelectorAll('[role=tab],nav button,button')]
          .filter((b) => (b.textContent || '').trim() === '旁问' && !b.hasAttribute('data-btw-toggle'));
        if (nodes.length === 0) return false;
        nodes[0].click();
        return true;
      })()`);
      await sleep(1200);
      const section = await cdp.evaluate(`(() => ({
        hasSection: !!document.querySelector('[data-btw-settings]'),
        hasTools: !!document.querySelector('[data-btw-setting-tools]'),
        hasEcho: !!document.querySelector('[data-btw-setting-echo]'),
        hasSave: !!document.querySelector('[data-btw-settings-save]'),
        saveDisabled: (document.querySelector('[data-btw-settings-save]') || {}).disabled ?? null,
        hasMore: !!document.querySelector('[data-btw-settings-more]'),
        extraVisible: !!document.querySelector('[data-btw-settings-extra]'),
      }))()`);
      if (clickedNav !== true) {
        skip("设置分节", `设置对话框里没有「旁问」nav（可见：${settingsState.nav.join(" / ")}）`);
      } else {
        check("设置分节渲染", section.hasSection === true, JSON.stringify(section));
        check("首屏有工具白名单输入", section.hasTools === true, JSON.stringify(section));
        check(
          "首屏有「主对话显示完整答案」开关",
          section.hasEcho === true,
          JSON.stringify(section),
        );
        check("无改动时保存按钮禁用", section.saveDisabled === true, JSON.stringify(section));
        check("「更多设置」默认折叠", section.extraVisible === false, JSON.stringify(section));
      }
      // Esc 关掉设置对话框
      for (const type of ["keyDown", "keyUp"]) {
        await cdp.send("Input.dispatchKeyEvent", {
          type,
          key: "Escape",
          code: "Escape",
          windowsVirtualKeyCode: 27,
          nativeVirtualKeyCode: 53,
        });
      }
      await sleep(600);
    }

    // ---- --deep：真实 /btw 往返 + 真实数据根的 history 落盘 -----------------
    // 需要让 DSH_HOME 与目标桌面实例一致。
    if (values.deep === true) {
      // 仅认当前会话新写入的测试记录。达到历史上限后总行数不再增长。
      const file = historyFile(resolveDataRoot(undefined), initial.sessionId);
      if (!file) throw new Error("无法定位当前会话的旁问历史");
      const before = new Set((await readRecords(file, btwPrivateRoot())).map((row) => row.id));
      await cdp.evaluate(`document.querySelector('[data-btw-toggle]')?.click()`);
      await sleep(600);
      await sendTestQuestion(cdp, initial.sessionId);
      let lastRecord;
      for (let i = 0; i < 40; i += 1) {
        await sleep(2000);
        lastRecord = (await readRecords(file, btwPrivateRoot())).find(
          (row) =>
            row.id &&
            !before.has(row.id) &&
            row.parentSessionId === initial.sessionId &&
            row.question === QUESTION,
        );
        if (lastRecord) break;
      }
      check("--deep：当前会话的 /btw 测试记录已落盘", Boolean(lastRecord));
      if (lastRecord) {
        check(
          "--deep：record 状态为 done 且有答案",
          lastRecord?.status === "done" && String(lastRecord?.answer ?? "").trim() !== "",
          JSON.stringify({
            status: lastRecord?.status,
            answerLength: String(lastRecord?.answer ?? "").length,
          }),
        );
        check(
          "--deep：record 带成本与耗时",
          Number(lastRecord?.ms) > 0 && lastRecord?.cost !== null && lastRecord?.cost !== undefined,
          JSON.stringify({ ms: lastRecord?.ms, cost: lastRecord?.cost }),
        );
        check(
          "--deep：写了 threadId（v0.3 线程字段）",
          typeof lastRecord?.threadId === "string" && lastRecord.threadId !== "",
          String(lastRecord?.threadId ?? ""),
        );
      }

      // ---- --deep：转正后的 composer 高度阈值 -----------------------------
      // 只读段也点过转正，但那条线程可能很短；这里在真实 /btw 之后挑**最长**的线程
      // 转正，量输入框渲染行数。长线程必须回退成摘要：主 composer 不超过 6 行，
      // 完整内容留在面板（阈值与 host 半 threads.js 的 PROMOTE_MAX_LINES 对齐）。
      if (!(await cdp.evaluate(`(() => !!document.querySelector('[data-btw-panel]'))()`))) {
        await cdp.evaluate(
          `(() => { document.querySelector('[data-btw-toggle]')?.click(); return true; })()`,
        );
        await sleep(900);
      }
      if (!canWriteDraft(await cdp.evaluate(STATE), initial.sessionId)) {
        throw new Error("当前会话或草稿已变化，停止转正测试");
      }
      const promotePick = await cdp.evaluate(`(() => {
        const threads = [...document.querySelectorAll('[data-btw-thread]')];
        if (threads.length === 0) return { ok: false, reason: 'no-thread' };
        const pick = threads
          .map((t) => ({ t, chars: (t.innerText || '').length }))
          .sort((a, b) => b.chars - a.chars)[0];
        const button = pick.t.querySelector('[data-btw-promote]');
        if (!button) return { ok: false, reason: 'no-promote-button' };
        button.click();
        return { ok: true, threads: threads.length, chars: pick.chars };
      })()`);
      if (promotePick?.ok !== true) {
        skip(
          "--deep：转正后主 composer 不超过 6 行",
          `没有可转正的线程（${JSON.stringify(promotePick)}）`,
        );
      } else {
        let draftLen = 0;
        for (let i = 0; i < 20; i += 1) {
          await sleep(200);
          draftLen = await cdp.evaluate(
            `(() => ((document.querySelector('[data-composer-input]') || {}).innerText || '').length)()`,
          );
          if (draftLen > 0) break;
        }
        await sleep(800);
        const geometry = await cdp.evaluate(`(() => {
          const input = document.querySelector('[data-composer-input]');
          if (!input) return null;
          const style = getComputedStyle(input);
          const lineHeight = parseFloat(style.lineHeight) || 24;
          const rect = input.getBoundingClientRect();
          const seat = document.querySelector('[data-composer-seat]');
          const conv = document.querySelector('[data-conversation-scroll]');
          const seatRect = seat ? seat.getBoundingClientRect() : null;
          const convRect = conv ? conv.getBoundingClientRect() : null;
          return {
            viewport: innerHeight,
            lines: Math.round(rect.height / lineHeight),
            draft: (input.innerText || '').trim(),
            seatHeight: seatRect ? Math.round(seatRect.height) : null,
            visibleConversation: seatRect && convRect ? Math.round(seatRect.top - convRect.top) : null,
            truncated: /完整内容见右侧|side-question panel/.test(input.innerText || ''),
          };
        })()`);
        check(
          "--deep：转正后主 composer 不超过 6 行（长线程回退成摘要）",
          draftLen > 0 && geometry !== null && Number(geometry.lines) <= 6,
          JSON.stringify({ pick: promotePick, lines: geometry?.lines, draftLen }),
        );
        console.log(
          `  转正 composer 高度：${JSON.stringify({
            lines: geometry?.lines,
            seatHeight: geometry?.seatHeight,
            viewport: geometry?.viewport,
            seatPercent: geometry
              ? Math.round((Number(geometry.seatHeight) / Number(geometry.viewport)) * 100)
              : null,
            visibleConversation: geometry?.visibleConversation,
            draftChars: geometry?.draft.length,
            truncated: geometry?.truncated,
          })}`,
        );
        // 清掉草稿：绝不把测试内容留在用户输入框里
        check(
          "--deep：转正后清空测试草稿",
          Boolean(geometry?.draft) &&
            isPromotion(geometry.draft) &&
            (await clearTestDraft(cdp, initial.sessionId, geometry.draft)),
        );
      }

      // 关掉浮层，避免留下打开的面板
      await pressEscape(cdp);
      await sleep(400);
    }

    try {
      await mkdir(shots, { recursive: true, mode: 0o700 });
      await cdp.screenshot(join(shots, "after.png"));
      console.log(`截图：${join(shots, "after.png")}`);
    } catch (error) {
      console.warn("旁问回归截图未保存", error instanceof Error ? error.message : String(error));
    }
  } catch (error) {
    check("旁问桌面回归异常", false, error instanceof Error ? error.message : String(error));
  } finally {
    cdp?.close();
    console.log(`\n${passed} PASS / ${skipped} SKIP / ${failed} FAIL`);
  }
};

await main();
