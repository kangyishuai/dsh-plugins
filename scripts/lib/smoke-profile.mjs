// @ts-check
// 冒烟脚本共用的**临时 profile 准备**：复制真实 desktop profile → 去掉 pnpm 现场 → 重写清单。
//
// 为什么单独一个模块：5 个 web 冒烟脚本各抄一遍同一段（`mkdir` → `cp` 真实 profile →
// 删 node_modules → 删 pnpm-lock.yaml → 改名 + 清 dependencies + 只留 @deepseek-ai/* bundle）。
// 这段里有两个**静默失败点**，抄写时最容易漏：
//   1. 不删 `node_modules` / `pnpm-lock.yaml`：宿主的 pnpm 在临时 DSH_HOME（/var 卷）里会换 store，
//      `plugin add` 直接 ERR_PNPM_UNEXPECTED_STORE 拒绝；
//   2. 不过滤 `dsh.profile.bundles`：真实 profile 里的第三方 bundle 会被继承，冒烟环境不再是干净的。
//
// 各脚本的**差异部分**（locale 复制、patch 改写、工作区注册）仍留在脚本里——它们各有前提，不该合并。
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * 准备一个干净的临时 profile。
 * @param {{
 *   profileDir: string,
 *   realProfileDir: string,
 *   profileName: string,
 * }} input
 * @returns {Promise<Record<string, any>>} 重写后的 profile 清单
 */
export async function prepareSmokeProfile(input) {
  const { profileDir, realProfileDir, profileName } = input;
  await mkdir(profileDir, { recursive: true });
  await cp(realProfileDir, profileDir, { recursive: true });
  await rm(join(profileDir, "node_modules"), { recursive: true, force: true });
  await rm(join(profileDir, "pnpm-lock.yaml"), { force: true });

  const manifestPath = join(profileDir, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.name = `dsh-profile-${profileName}-smoke`;
  manifest.dependencies = {};
  if (Array.isArray(manifest?.dsh?.profile?.bundles)) {
    manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(
      (/** @type {unknown} */ entry) =>
        typeof entry === "string" && entry.startsWith("@deepseek-ai/"),
    );
  }
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}
