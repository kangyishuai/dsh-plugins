// @ts-check
// 加密分享（v0.3）：AEAD 往返、口令/链接两种模式、篡改拒绝、自包含 HTML 包裹。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createShareFile,
  DEFAULT_ITERATIONS,
  decryptShare,
  encryptShare,
  SHARE_FORMAT,
} from "../lib/encrypted-share.js";

const FAST = 100_000; // 单测里降低迭代次数（默认为 600k，浏览器约 0.3–1s）

test("口令模式：正确口令可解出原文，错误口令统一报「无法解密」", async () => {
  const { payload, key } = await encryptShare({
    plaintext: "<h1>你好</h1>",
    mode: "password",
    password: "correct horse battery",
    title: "Demo",
    iterations: FAST,
  });
  assert.equal(key, null);
  assert.equal(payload.v, SHARE_FORMAT);
  assert.equal(payload.mode, "password");
  assert.equal(payload.kdf?.name, "PBKDF2-SHA256");
  assert.equal(payload.kdf?.iterations, FAST);

  const ok = await decryptShare(payload, { password: "correct horse battery" });
  assert.deepEqual(ok, { ok: true, plaintext: "<h1>你好</h1>" });

  const bad = await decryptShare(payload, { password: "wrong password" });
  assert.equal(bad.ok, false);
  assert.match(/** @type {any} */ (bad).message, /无法解密/u);
});

test("链接模式：密钥可往返；错钥匙被拒", async () => {
  const { payload, key } = await encryptShare({ plaintext: "secret", mode: "link" });
  assert.equal(typeof key, "string");
  assert.equal(payload.mode, "link");
  assert.equal("kdf" in payload, false);

  const ok = await decryptShare(payload, { key: key ?? "" });
  assert.deepEqual(ok, { ok: true, plaintext: "secret" });

  const wrong = await decryptShare(payload, { key: "A".repeat(43) });
  assert.equal(wrong.ok, false);
});

test("明文口令太短 → 直接拒绝（不生成弱链接）", async () => {
  await assert.rejects(
    () => encryptShare({ plaintext: "x", mode: "password", password: "short" }),
    /at least 8/u,
  );
});

test("篡改密文 / 头部：解密失败，不返回乱码", async () => {
  const { payload } = await encryptShare({
    plaintext: "tamper me",
    mode: "password",
    password: "long enough password",
    iterations: FAST,
  });

  const flipped = { ...payload, ciphertext: flipMiddle(payload.ciphertext) };
  assert.equal((await decryptShare(flipped, { password: "long enough password" })).ok, false);

  // AAD 覆盖头部：把 expiresAt 改成另一个值（原值是 null）必须失败
  const expired = { ...payload, expiresAt: 1 };
  const aadTampered = await decryptShare(expired, { password: "long enough password" });
  assert.equal(aadTampered.ok, false);
});

test("过期：客户端按 expiresAt 拒绝（诚实文案）", async () => {
  const { payload } = await encryptShare({
    plaintext: "x",
    mode: "password",
    password: "long enough password",
    expiresAt: Date.now() - 1000,
    iterations: FAST,
  });
  const result = await decryptShare(payload, { password: "long enough password" });
  assert.equal(result.ok, false);
  assert.match(/** @type {any} */ (result).message, /已过期/u);
});

test("createShareFile：自包含 HTML（含 payload 与内联解密器），不联网", async () => {
  const { payload } = await encryptShare({
    plaintext: "<p>hi</p>",
    mode: "password",
    password: "long enough password",
    title: "分享标题",
    iterations: FAST,
  });
  const file = createShareFile({ payload });
  assert.match(file, /^<!doctype html>/u);
  assert.match(file, /dsh-artifact-payload/u);
  assert.match(file, /crypto\.subtle\.decrypt/u);
  assert.match(file, /分享标题/u);
  assert.equal(/https?:\/\//u.test(file.replace(/xmlns=[^ ]+/gu, "")), false, "不应引用外部 URL");

  // HTML 里能解析出同一份 payload，且解密仍可用
  const match =
    /<script type="application\/json" id="dsh-artifact-payload">([\s\S]*?)<\/script>/u.exec(file);
  assert.ok(match, "payload 脚本缺失");
  const parsed = JSON.parse(match[1]);
  const ok = await decryptShare(parsed, { password: "long enough password" });
  assert.deepEqual(ok, { ok: true, plaintext: "<p>hi</p>" });
});

test("默认迭代次数符合设计（OWASP 量级）", () => {
  assert.ok(DEFAULT_ITERATIONS >= 600_000, String(DEFAULT_ITERATIONS));
});

/**
 * 翻转密文中部的一个字节，制造"被改过"的密文。
 * 只改 Base64 末尾字符是不可靠的：最后几位可能是填充位，改了不影响解码结果。
 * @param {string} text
 * @returns {string}
 */
function flipMiddle(text) {
  const padded = text.replace(/-/gu, "+").replace(/_/gu, "/");
  const binary = Buffer.from(padded, "base64");
  const at = Math.floor(binary.length / 2);
  binary[at] = binary[at] ^ 0xff;
  return binary.toString("base64").replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}
