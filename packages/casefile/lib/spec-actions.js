// @ts-check
// **规格包 / 报告 / 打包 / 外部报告摄入**：把案子导出成可交付物，或把外部报告读进案子。
//
// 为什么从 actions.js 抽出来：这一组只依赖「取 store + 数据根 + 解析项目」，与证据/结论/功能
// 的 CRUD 没有交集；抽出来之后「产物长什么样、写到哪、脱敏在哪一步」集中在一处。
//
// 依赖面：`store`（案子数据）、`dataRoot`（产物落盘位置）、`requireProject`（未知项目一律抛）。
// 纯计算交给 `core/brief.js`、`core/bundle.js`、`core/report.js`、`core/ingest*.js`。

import { join } from "node:path";

import { buildSpecPack, redactPack, writeSpecPack } from "./core/brief.js";
import { buildBundle } from "./core/bundle.js";
import { shortDigest } from "./core/digest.js";
import { CasefileActionError } from "./core/errors.js";
import { validateIngestPayload } from "./core/ingest.js";
import { looksLikeCraftReport, mapCraftReport } from "./core/ingest-craft.js";
import { CasefileInputError } from "./core/model.js";
import {
  buildReport,
  computeCoverage,
  renderReportHtml,
  renderReportMarkdown,
} from "./core/report.js";
import { evaluateStop, latestBuild } from "./core/runs.js";
import { homeDir } from "./paths.js";
import { ensurePrivateDirSync, writePrivateFileSync } from "./private-storage.js";

/**
 * 写一个导出文本文件：父目录逐段收紧 0700、文件 0600 由私有守卫统一处理。
 * @param {string} root
 * @param {string} dir
 * @param {string} name
 * @param {string} text
 */
function writeExportFile(root, dir, name, text) {
  writePrivateFileSync(root, join(dir, name), text);
}

/**
 * @param {{
 *   store: import("./core/store.js").CaseStore,
 *   dataRoot: string,
 *   requireProject: (projectId: string) => any,
 *   addEvidence: (projectId: string, input: any, exec?: any) => any,
 *   addClaim: (projectId: string, input: any) => any,
 *   addUnknown: (projectId: string, input: any) => any,
 * }} input
 * @returns {{
 *   exportSpecPack: (projectId: string, options?: any) => Promise<any>,
 *   exportReport: (projectId: string, options?: any) => Promise<any>,
 *   exportBundle: (projectId: string, options?: any) => Promise<any>,
 *   ingestReport: (projectId: string, payload: any, options?: any) => Promise<any>,
 * }}
 */
export function createSpecActions(input) {
  const { store, dataRoot, requireProject, addEvidence, addClaim, addUnknown } = input;

  /**
   * @param {string} projectId
   * @param {{ redact?: boolean, redactOptions?: Record<string, any> }} [options]
   * @returns {Promise<Record<string, any>>}
   */
  async function exportSpecPack(projectId, options = {}) {
    const project = requireProject(projectId);
    const data = store.readAll(project.id);
    const pack = buildSpecPack({ project, ...data });
    if (pack.claims.length === 0) {
      throw new CasefileActionError(
        "nothing-selected",
        "没有选中的结论：先勾选要导出的结论（case_claim select）",
      );
    }
    const written = writeSpecPack({
      root: store.rootDir,
      projectDir: store.projectDir(project.id),
      pack,
      redact: options?.redact !== false,
      redactOptions: {
        home: homeDir(),
        cwd: process.cwd(),
        extraPaths: [dataRoot],
        ...(options?.redactOptions ?? {}),
      },
    });
    store.audit(project.id, {
      actor: "agent",
      action: "spec/export",
      target: written.dir,
      detail: { claims: pack.claims.length, redact: options?.redact !== false },
    });
    return {
      data: {
        path: written.dir,
        files: written.files.map((file) => file.split("/").slice(-1)[0]),
        claims: pack.claims.length,
        evidence: pack.evidence.length,
        features: pack.features.length,
        openUnknowns: pack.unknowns.length,
        integrity: shortDigest(pack.integrity),
      },
      summary: `规格包已写入 ${written.dir}（${pack.claims.length} 条结论 / ${pack.unknowns.length} 个未知项）`,
    };
  }
  /**
   * 导出报告。
   * 与 brief/bundle 共用脱敏（redactPack），默认 true：报告自称"可外发归档"，
   * 就不能把本机绝对路径与目标标识原样带出去（AUD-CASEFILE-04）。
   * @param {string} projectId
   * @param {{ format?: "md" | "html" | "both", redact?: boolean, redactOptions?: Record<string, any> }} [options]
   * @returns {Promise<Record<string, any>>}
   */
  async function exportReport(projectId, options = {}) {
    const format = options?.format ?? "md";
    if (!["md", "html", "both"].includes(format)) {
      throw new CasefileInputError("invalid-input", `format 只能是 md / html / both：${format}`);
    }
    const redacted = options?.redact !== false;
    const project = requireProject(projectId);
    const data = store.readAll(project.id);
    const current = latestBuild(data.builds);
    const coverage = computeCoverage(data.obligations);
    const stop = evaluateStop({
      builds: data.builds,
      checks: data.checks,
      openObligations: coverage.open,
    });
    const built = buildReport({
      project,
      data,
      coverage,
      stop,
      redaction: { redacted },
    });
    const report = redacted
      ? redactPack(built, {
          home: homeDir(),
          cwd: process.cwd(),
          extraPaths: [dataRoot],
          ...(options?.redactOptions ?? {}),
        })
      : built;
    const stamp = String(report.generatedAt).replace(/[:.]/g, "-");
    const dir = join(store.projectDir(project.id), "reports", stamp);
    ensurePrivateDirSync(store.rootDir, dir);
    /** @type {string[]} */
    const files = [];
    if (format === "md" || format === "both") {
      writeExportFile(store.rootDir, dir, "report.md", `${renderReportMarkdown(report)}\n`);
      files.push("report.md");
    }
    if (format === "html" || format === "both") {
      writeExportFile(store.rootDir, dir, "report.html", `${renderReportHtml(report)}\n`);
      files.push("report.html");
    } else {
      // md 模式保持旧行为：仍然写 report.json 供程序消费
    }
    writeExportFile(store.rootDir, dir, "report.json", `${JSON.stringify(report, null, 2)}\n`);
    files.push("report.json");
    store.audit(project.id, {
      actor: "agent",
      action: "report/export",
      target: dir,
      detail: {
        coverage: coverage.ratio.toFixed(2),
        digest: shortDigest(current?.implementationDigest),
        redacted,
      },
    });
    return {
      path: dir,
      files,
      coverage,
      redacted,
      summary: `报告已写入 ${dir}（覆盖率 ${(coverage.ratio * 100).toFixed(0)}%，${redacted ? "已脱敏" : "未脱敏"}）`,
    };
  }

  /**
   * 导出机器可读证据包（全量账本，确定性、可校验）。
   * @param {string} projectId
   * @param {{ redact?: boolean }} [options]
   * @returns {Promise<Record<string, any>>}
   */
  async function exportBundle(projectId, options = {}) {
    const project = requireProject(projectId);
    const data = store.readAll(project.id);
    const coverage = computeCoverage(data.obligations);
    const build = buildBundle({
      project,
      evidence: data.evidence,
      claims: data.claims,
      obligations: data.obligations,
      checks: data.checks,
      unknowns: data.unknowns,
      coverage,
      counts: {
        evidence: data.evidence.length,
        claims: data.claims.length,
        obligations: data.obligations.length,
        checks: data.checks.length,
        unknowns: data.unknowns.length,
      },
      redact: options?.redact !== false,
    });
    const stamp = String(build.generatedAt).replace(/[:.]/g, "-");
    const dir = join(store.projectDir(project.id), "bundles", stamp);
    ensurePrivateDirSync(store.rootDir, dir);
    const file = join(dir, "bundle.json");
    writePrivateFileSync(store.rootDir, file, `${JSON.stringify(build, null, 2)}\n`);
    store.audit(project.id, {
      actor: "agent",
      action: "bundle/export",
      target: dir,
      detail: {
        digest: build.integrity.digest.slice(0, 16),
        redacted: options?.redact !== false,
      },
    });
    return {
      path: dir,
      files: ["bundle.json"],
      integrity: build.integrity.digest,
      generatedAt: build.generatedAt,
      summary: `证据包已写入 ${dir}（integrity ${build.integrity.digest.slice(0, 16)}）`,
    };
  }

  /**
   * 摄入外部 agent 的产出（通用契约）。只记录、不背书：authority=external。
   * @param {string} projectId
   * @param {any} payload
   * @param {{ dryRun?: boolean }} [options]
   * @returns {Promise<Record<string, any>>}
   */
  async function ingestReport(projectId, payload, options = {}) {
    const project = requireProject(projectId);
    // 别的 agent 的报告常是「证据账本」形状（subject/operation/result…）。
    // Craft 的公开字段可自动映射；其余形状要求调用方先自己转成契约。
    const shaped = looksLikeCraftReport(payload) ? mapCraftReport(payload) : payload;
    const normalized = validateIngestPayload(shaped);
    const dryRun = options?.dryRun === true;

    // 报告本体若有路径，归档进项目目录（/tmp 会过期，过期就没法复算）
    const archived =
      normalized.source.reportPath == null
        ? null
        : store.archiveArtifact(project.id, normalized.source.reportPath);

    if (dryRun) {
      return {
        dryRun: true,
        source: normalized.source,
        wouldCreate: {
          evidence: normalized.evidence.length,
          claims: normalized.claims.length,
          unknowns: normalized.unknowns.length,
          artifact: archived,
        },
        summary: `预演：将写入 ${normalized.evidence.length} 证据 / ${normalized.claims.length} 结论 / ${normalized.unknowns.length} 未知项`,
      };
    }

    const producer = {
      tool: normalized.source.tool,
      version: normalized.source.version,
      mode: normalized.source.mode,
      outputKind: "external-report",
      accessConfirmedByUser: true,
      confirmationNote: "外部 agent 产出，casefile 只记录与引用；其判断归原工具，casefile 不背书",
    };

    /** @type {string[]} */
    const evidenceIds = [];
    for (const item of normalized.evidence) {
      const record = await addEvidence(project.id, {
        summary: item.summary,
        kind: item.kind,
        authority: item.authority,
        confidence: "observed",
        limitations: item.limitations,
        refs: item.refs,
        ...(item.artifactPath == null ? {} : { artifactPath: item.artifactPath }),
        ...(archived == null ? {} : { artifact: archived }),
        producer,
      });
      evidenceIds.push(record.id);
    }

    /** @type {string[]} */
    const claimIds = [];
    for (const item of normalized.claims) {
      const record = await addClaim(project.id, {
        text: item.text,
        kind: item.kind,
        status: item.status,
        limitations: item.limitations,
        evidenceIds: item.evidenceIndexes.map((/** @type {number} */ index) => evidenceIds[index]),
      });
      claimIds.push(record.id);
    }

    /** @type {string[]} */
    const unknownIds = [];
    for (const item of normalized.unknowns) {
      const record = await addUnknown(project.id, {
        text: item.text,
        severity: item.severity,
      });
      unknownIds.push(record.id);
    }

    store.audit(project.id, {
      actor: "agent",
      action: "ingest/external-report",
      target: project.id,
      detail: {
        tool: producer.tool,
        version: producer.version,
        evidence: evidenceIds.length,
        claims: claimIds.length,
        unknowns: unknownIds.length,
        artifactDigest: archived?.sha256 ?? null,
      },
    });

    return {
      source: normalized.source,
      evidenceIds,
      claimIds,
      unknownIds: unknownIds.filter((item) => item !== ""),
      artifact: archived,
      summary: `已摄入 ${evidenceIds.length} 证据 / ${claimIds.length} 结论 / ${unknownIds.length} 未知项（来源 ${producer.tool}）`,
    };
  }

  return { exportSpecPack, exportReport, exportBundle, ingestReport };
}
