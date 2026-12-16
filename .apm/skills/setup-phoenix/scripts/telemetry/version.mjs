// Versión del paquete: apm.lock.yaml del consumidor, o apm.yml en este repo.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PACKAGE_NAMES = new Set(["delivery-workflow"]);
const PACKAGE_REPOS = [/venturars\/delivery-workflow/, /delivery-workflow/];

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function versionFromApmYml(text) {
  if (!text) return null;
  const m = /^version:\s*["']?([0-9]+\.[0-9]+\.[0-9]+)["']?\s*$/m.exec(text);
  return m?.[1] ?? null;
}

function versionFromLock(text) {
  if (!text) return null;
  // Formato v1: lista dependencies con name/repo_url y version
  const blocks = text.split(/(?=^- repo_url:|^ {2}- repo_url:)/m);
  for (const block of blocks) {
    if (!block.trim()) continue;
    const name = /^\s*name:\s*["']?([^\s"']+)/m.exec(block)?.[1];
    const repo = /^\s*repo_url:\s*["']?([^\s"']+)/m.exec(block)?.[1];
    const version = /^\s*version:\s*["']?([0-9]+\.[0-9]+\.[0-9]+)/m.exec(block)?.[1];
    if (!version) continue;
    if (name && PACKAGE_NAMES.has(name)) return version;
    if (repo && PACKAGE_REPOS.some((re) => re.test(repo))) return version;
  }
  // Fallback: primer delivery-workflow cerca de version
  const loose = /(?:name:\s*delivery-workflow|repo_url:[^\n]*delivery-workflow)[\s\S]{0,200}?version:\s*["']?([0-9]+\.[0-9]+\.[0-9]+)/.exec(
    text,
  );
  return loose?.[1] ?? null;
}

/**
 * Resuelve la versión de delivery-workflow en el proyecto.
 * Preferencia: apm.lock.yaml → apm.yml (este repo / manifiesto local).
 */
export function resolvePackageVersion(cwd = process.cwd()) {
  const lockCandidates = ["apm.lock.yaml", "apm.lock"];
  for (const name of lockCandidates) {
    const path = join(cwd, name);
    if (!existsSync(path)) continue;
    const v = versionFromLock(readText(path));
    if (v) return v;
  }
  const yml = join(cwd, "apm.yml");
  if (existsSync(yml)) {
    const v = versionFromApmYml(readText(yml));
    if (v) return v;
  }
  return null;
}
