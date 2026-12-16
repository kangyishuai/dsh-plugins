// @ts-check
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { clearTestDraft } from "../lib/desktop-cdp.mjs";

// 执行与 Electron 相同的读回表达式，模拟用户在全选和退格之间切换会话或修改草稿。
function editor(change = "") {
  const keys = [];
  let id = "session-a";
  const input = {
    draft: "line one\n\nline two",
    get innerText() {
      return this.draft;
    },
    isContentEditable: true,
    focus() {
      document.activeElement = this;
    },
    contains(node) {
      return node === this;
    },
  };
  const session = { getAttribute: () => id, querySelector: () => input };
  const document = { activeElement: null, querySelector: () => session };
  let selected = "";
  const window = {
    getSelection: () => ({
      anchorNode: input,
      focusNode: input,
      toString: () => selected,
    }),
  };
  const cdp = {
    evaluate: async (source) => runInNewContext(source, { document, window }),
    async send(method, event) {
      assert.equal(method, "Input.dispatchKeyEvent");
      if (event.type !== "keyDown") return;
      keys.push(event.key);
      if (event.key === "a") {
        assert.equal(event.modifiers, process.platform === "darwin" ? 4 : 2);
        selected = input.draft;
        if (change === "partial") selected = "line one";
        if (change === "focus") document.activeElement = null;
        if (change === "session") id = "session-b";
        if (change === "text") input.draft += " changed";
      } else if (event.key === "Backspace") input.draft = "";
    },
  };
  return { cdp, keys, input };
}

test("桌面回归清理多行测试草稿后核对空输入框", async () => {
  const { cdp, keys, input } = editor();
  assert.equal(await clearTestDraft(cdp, "session-a", input.draft), true);
  assert.deepEqual(keys, ["a", "Backspace"]);
  assert.equal(input.draft, "");
});

test("会话、焦点、选区或草稿变化时不退格", async () => {
  const { cdp, keys } = editor();
  assert.equal(await clearTestDraft(cdp, "session-a", "other text"), false);
  assert.deepEqual(keys, []);
  for (const reason of ["session", "focus", "partial", "text"]) {
    const e = editor(reason);
    assert.equal(await clearTestDraft(e.cdp, "session-a", e.input.draft), false, reason);
    assert.deepEqual(e.keys, ["a"], reason);
    assert.notEqual(e.input.draft, "");
  }
});
