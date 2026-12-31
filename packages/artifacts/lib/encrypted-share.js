// @ts-check
// 加密单文件分享（v0.3）：把一份 HTML 正文加密成一个**自包含** HTML 文件。
//
// 依据 notes/artifacts/encrypted-share-design.md：
// - AEAD：AES-256-GCM，随机 12B IV；AAD = 规范化头部（v/title/expiresAt/mode）——
//   改头部会导致解密失败，避免"改过期时间就当没过期"。
// - KDF：PBKDF2-HMAC-SHA256，默认 600k 次（浏览器约 0.3–1s），16B 随机盐。
// - 链接模式：随机 256-bit 密钥（Base64URL），由调用方放进 URL fragment（`#k=...`）。
// - 失败一律是"无法解密（口令错误或文件已损坏）"，不区分原因（不给预言机）。
//
// 这是**传输层的信封**，不是访问控制：文件 + 钥匙一起给就等于没加密（README 必须原样写）。
import { ArtifactError } from "./artifact-types.js";

/** 分享文件格式版本。 */
export const SHARE_FORMAT = 1;

/** PBKDF2 迭代默认值（OWASP 2023 量级）。 */
export const DEFAULT_ITERATIONS = 600_000;

/** 头部字段（参与 AAD 的部分必须固定顺序，规范化后才能逐字节复现）。 */
const AAD_FIELDS = ["v", "title", "expiresAt", "mode"];

/** @returns {Crypto} */
function cryptoApi() {
  const api = /** @type {any} */ (globalThis).crypto;
  if (api === undefined || api.subtle === undefined) {
    throw new ArtifactError("artifacts/failed", "WebCrypto is not available in this runtime");
  }
  return api;
}

/** @param {Uint8Array} bytes */
function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

/** @param {string} text */
function fromBase64Url(text) {
  const padded = text.replace(/-/gu, "+").replace(/_/gu, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** @param {string} text */
function utf8(text) {
  return new TextEncoder().encode(text);
}

/**
 * 规范化头部（AAD 的输入）：字段顺序固定、缺省用 null。
 * @param {{ v: number, title: string, expiresAt: number | null, mode: "password" | "link" }} head
 * @returns {Uint8Array}
 */
function canonicalAad(head) {
  /** @type {Record<string, unknown>} */
  const ordered = {};
  for (const field of AAD_FIELDS) ordered[field] = /** @type {any} */ (head)[field] ?? null;
  return utf8(JSON.stringify(ordered));
}

/**
 * @typedef {{
 *   v: number,
 *   mode: "password" | "link",
 *   title: string,
 *   expiresAt: number | null,
 *   kdf?: { name: string, iterations: number, salt: string },
 *   iv: string,
 *   aad: string,
 *   ciphertext: string,
 * }} SharePayload
 */

/**
 * 加密正文。
 * @param {{ plaintext: string, mode: "password" | "link", password?: string, title?: string, expiresAt?: number | null, iterations?: number, key?: string }} input
 * @returns {Promise<{ payload: SharePayload, key: string | null }>} link 模式返回密钥（放 URL fragment）
 */
export async function encryptShare(input) {
  const mode = input.mode === "link" ? "link" : "password";
  const title = String(input.title ?? "");
  const expiresAt = Number.isFinite(Number(input.expiresAt)) ? Number(input.expiresAt) : null;
  const api = cryptoApi();

  /** @type {CryptoKey} */
  let key;
  /** @type {SharePayload["kdf"]} */
  let kdf;
  /** @type {string | null} */
  let shareKey = null;
  if (mode === "password") {
    const password = String(input.password ?? "");
    if (password.length < 8)
      throw new ArtifactError("artifacts/invalid", "password must be at least 8 characters");
    const salt = api.getRandomValues(new Uint8Array(16));
    const iterations = Math.max(100_000, Number(input.iterations ?? DEFAULT_ITERATIONS));
    const base = await api.subtle.importKey("raw", utf8(password), "PBKDF2", false, ["deriveKey"]);
    key = await api.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      base,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt"],
    );
    kdf = { name: "PBKDF2-SHA256", iterations, salt: toBase64Url(salt) };
  } else {
    const raw =
      input.key === undefined
        ? api.getRandomValues(new Uint8Array(32))
        : fromBase64Url(String(input.key));
    shareKey = toBase64Url(raw);
    key = await api.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  }

  /** @type {{ v: number, title: string, expiresAt: number | null, mode: "password" | "link" }} */
  const head = { v: SHARE_FORMAT, title, expiresAt, mode };
  const aad = canonicalAad(head);
  const iv = api.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await api.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: /** @type {any} */ (aad) },
      key,
      utf8(String(input.plaintext ?? "")),
    ),
  );

  return {
    payload: {
      v: SHARE_FORMAT,
      mode,
      title,
      expiresAt,
      ...(kdf === undefined ? {} : { kdf }),
      iv: toBase64Url(iv),
      aad: toBase64Url(aad),
      ciphertext: toBase64Url(ciphertext),
    },
    key: shareKey,
  };
}

/**
 * 解密正文。失败统一给出同一句文案（不区分口令错 / 被篡改）。
 * @param {SharePayload} payload
 * @param {{ password?: string, key?: string, now?: number }} [options]
 * @returns {Promise<{ ok: true, plaintext: string } | { ok: false, message: string }>}
 */
export async function decryptShare(payload, options = {}) {
  const api = cryptoApi();
  const message = "无法解密（口令错误或文件已损坏）";
  try {
    if (
      Number(payload?.expiresAt) > 0 &&
      Number(payload.expiresAt) < Number(options.now ?? Date.now())
    ) {
      return { ok: false, message: "分享已过期" };
    }
    const aad = fromBase64Url(String(payload?.aad ?? ""));
    // 头部被改过（例如把 expiresAt 改成 null）→ AAD 对不上，直接拒绝
    const expected = canonicalAad({
      v: Number(payload?.v ?? 0),
      title: String(payload?.title ?? ""),
      expiresAt:
        payload?.expiresAt === null || payload?.expiresAt === undefined
          ? null
          : Number(payload.expiresAt),
      mode: payload?.mode === "link" ? "link" : "password",
    });
    if (aad.length !== expected.length || aad.some((byte, index) => byte !== expected[index])) {
      return { ok: false, message };
    }
    /** @type {CryptoKey} */
    let key;
    if (payload?.mode === "link") {
      const raw = fromBase64Url(String(options.key ?? ""));
      if (raw.length !== 32) return { ok: false, message };
      key = await api.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    } else {
      const salt = fromBase64Url(String(payload?.kdf?.salt ?? ""));
      const iterations = Number(payload?.kdf?.iterations ?? 0);
      const base = await api.subtle.importKey(
        "raw",
        utf8(String(options.password ?? "")),
        "PBKDF2",
        false,
        ["deriveKey"],
      );
      key = await api.subtle.deriveKey(
        { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["decrypt"],
      );
    }
    const plaintext = await api.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: fromBase64Url(String(payload?.iv ?? "")),
        additionalData: /** @type {any} */ (aad),
      },
      key,
      fromBase64Url(String(payload?.ciphertext ?? "")),
    );
    return { ok: true, plaintext: new TextDecoder().decode(plaintext) };
  } catch {
    return { ok: false, message };
  }
}

/**
 * 把加密结果包成**自包含** HTML：payload 放 JSON script 标签，正文由内联解密器渲染。
 * 接收方双击打开、输入口令（或用 `#k=` 链接）即可在本地解密；文件本身不联网。
 * @param {{ payload: SharePayload, key?: string | null }} input
 * @returns {string}
 */
export function createShareFile(input) {
  const payloadJson = JSON.stringify(input.payload).replace(/</gu, "\\u003c");
  const title = String(input.payload?.title || "Encrypted artifact").replace(/</gu, "&lt;");
  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body{margin:0;font:14px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;background:#0f1115;color:#e6e6e6}
  #gate{max-width:520px;margin:12vh auto;padding:24px;background:#171a21;border:1px solid #262b36;border-radius:12px}
  h1{margin:0 0 8px;font-size:16px}
  p{margin:0 0 12px;color:#9aa4b2}
  input,button{font:inherit;padding:8px 10px;border-radius:8px;border:1px solid #2c3340;background:#0f1218;color:#e6e6e6}
  button{cursor:pointer;background:#1f6feb;border-color:#1f6feb}
  #msg{margin-top:10px;color:#f85149;min-height:20px}
</style>
</head>
<body>
<div id="gate">
  <h1>加密工件</h1>
  <p>输入口令后在本机解密。文件不会联网，DSH 也拿不到你的口令。</p>
  <input id="pw" type="password" placeholder="口令" autocomplete="off">
  <button id="go">解密</button>
  <div id="msg"></div>
</div>
<script type="application/json" id="dsh-artifact-payload">${payloadJson}</script>
<script>
(function(){
  var payload = JSON.parse(document.getElementById("dsh-artifact-payload").textContent);
  var msg = document.getElementById("msg");
  function b64u(s){var t=s.replace(/-/g,"+").replace(/_/g,"/");var b=atob(t+"=".repeat((4-(t.length%4))%4));var a=new Uint8Array(b.length);for(var i=0;i<b.length;i++)a[i]=b.charCodeAt(i);return a}
  function aadOf(p){var o={v:p.v,title:p.title,expiresAt:p.expiresAt,mode:p.mode};return new TextEncoder().encode(JSON.stringify(o))}
  function fail(e){msg.textContent=e||"无法解密（口令错误或文件已损坏）"}
  async function unlock(keyOrPassword, isLinkKey){
    try{
      if(Number(payload.expiresAt)>0 && Number(payload.expiresAt)<Date.now()) return fail("分享已过期");
      var key;
      if(payload.mode==="link"){
        var raw=b64u(keyOrPassword); if(raw.length!==32) return fail();
        key=await crypto.subtle.importKey("raw",raw,"AES-GCM",false,["decrypt"]);
      }else{
        var base=await crypto.subtle.importKey("raw",new TextEncoder().encode(keyOrPassword),"PBKDF2",false,["deriveKey"]);
        key=await crypto.subtle.deriveKey({name:"PBKDF2",salt:b64u(payload.kdf.salt),iterations:payload.kdf.iterations,hash:"SHA-256"},base,{name:"AES-GCM",length:256},false,["decrypt"]);
      }
      var plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:b64u(payload.iv),additionalData:aadOf(payload)},key,b64u(payload.ciphertext));
      var text=new TextDecoder().decode(plain);
      document.open(); document.write(text); document.close();
    }catch(e){ fail(); }
  }
  var m=/[#&]k=([A-Za-z0-9_-]+)/.exec(location.hash||"");
  if(m){ unlock(m[1], true); return; }
  document.getElementById("go").onclick=function(){ unlock(document.getElementById("pw").value, false); };
  document.getElementById("pw").onkeydown=function(e){ if(e.key==="Enter") unlock(document.getElementById("pw").value, false); };
})();
</script>
</body>
</html>
`;
}
