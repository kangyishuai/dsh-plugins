// @ts-check
// 批注（v0.3）：对工件的某一版留一句话。
//
// 为什么单独一个文件、并与 `meta.json` 分开存：
// - meta 是**契约行**的数据源（列表/轮询都读它），批注是可变的长尾内容，
//   混进去会让每次列表都多读一堆正文；分开存还能在批注文件损坏时只丢批注、不丢工件。
// - 不引入数据库：一个工件一个 `notes.json`，追加写整份（条目上限 100，原子写足够）。
//
// 容错：解析失败**不覆盖**原文件（宁可这次报错，也不把用户的批注清空）。

/** 批注上限：单条字符数与单工件条数。 */
export const ANNOTATION_LIMITS = Object.freeze({ maxText: 500, maxCount: 100 });

/**
 * @typedef {{ version: number, text: string, createdAt: number, author: string }} ArtifactNote
 */

/**
 * 把任意输入收敛成合法批注数组；坏条目丢弃（不抛异常）。
 * @param {unknown} raw
 * @returns {ArtifactNote[]}
 */
export function normalizeNotes(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {ArtifactNote[]} */
  const notes = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object") continue;
    const entry = /** @type {any} */ (item);
    const text = typeof entry.text === "string" ? entry.text.trim() : "";
    const version = Number(entry.version);
    if (text === "" || !Number.isInteger(version) || version < 1) continue;
    notes.push({
      version,
      text: text.slice(0, ANNOTATION_LIMITS.maxText),
      createdAt: Number.isFinite(Number(entry.createdAt)) ? Number(entry.createdAt) : 0,
      author: typeof entry.author === "string" ? entry.author.slice(0, 80) : "",
    });
  }
  return notes;
}

/**
 * 追加一条批注。
 * @param {ArtifactNote[]} notes 现有批注（已 normalize）
 * @param {{ version: number, text: string, author?: string, now?: number }} input
 * @returns {{ ok: true, notes: ArtifactNote[] } | { ok: false, code: string, message: string }}
 */
export function appendNote(notes, input) {
  const text = typeof input?.text === "string" ? input.text.trim() : "";
  if (text === "")
    return { ok: false, code: "artifacts/invalid", message: "note text is required" };
  if (text.length > ANNOTATION_LIMITS.maxText) {
    return {
      ok: false,
      code: "artifacts/too-large",
      message: `note text exceeds ${ANNOTATION_LIMITS.maxText} characters`,
    };
  }
  const version = Number(input?.version);
  if (!Number.isInteger(version) || version < 1) {
    return { ok: false, code: "artifacts/invalid", message: "note needs a positive version" };
  }
  if (notes.length >= ANNOTATION_LIMITS.maxCount) {
    return {
      ok: false,
      code: "artifacts/too-large",
      message: `an artifact keeps at most ${ANNOTATION_LIMITS.maxCount} notes`,
    };
  }
  const note = {
    version,
    text,
    createdAt: Number.isFinite(Number(input?.now)) ? Number(input.now) : Date.now(),
    author: typeof input?.author === "string" ? input.author.slice(0, 80) : "",
  };
  return { ok: true, notes: [...notes, note] };
}

/**
 * 删除第 `index` 条（0 基）。越界给 not-found，便于调用方区分"没有这条"与"参数错"。
 * @param {ArtifactNote[]} notes
 * @param {number} index
 * @returns {{ ok: true, notes: ArtifactNote[], removed: ArtifactNote } | { ok: false, code: string, message: string }}
 */
export function removeNote(notes, index) {
  const at = Number(index);
  if (!Number.isInteger(at) || at < 0 || at >= notes.length) {
    return { ok: false, code: "artifacts/not-found", message: `no note at index ${String(index)}` };
  }
  const next = notes.slice();
  const [removed] = next.splice(at, 1);
  return { ok: true, notes: next, removed };
}

/**
 * 给列表/轮询用的摘要：条数 + 最近一条（控制行大小，不把正文塞进契约行）。
 * @param {ArtifactNote[]} notes
 * @returns {{ count: number, latest: ArtifactNote | null }}
 */
export function summarizeNotes(notes) {
  return {
    count: notes.length,
    latest: notes.length === 0 ? null : notes[notes.length - 1],
  };
}
