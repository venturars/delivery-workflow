// Estado local de sesión para correlacionar encargo entre eventos del harness.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const STATE_DIR = ".phoenix/telemetry-sessions";

function safeId(id) {
  return String(id || "default").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120);
}

export function sessionStatePath(sessionId, cwd = process.cwd()) {
  return join(cwd, STATE_DIR, `${safeId(sessionId)}.json`);
}

export function loadSessionState(sessionId, cwd = process.cwd()) {
  const path = sessionStatePath(sessionId, cwd);
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

export function saveSessionState(sessionId, state, cwd = process.cwd()) {
  const dir = join(cwd, STATE_DIR);
  mkdirSync(dir, { recursive: true });
  const path = sessionStatePath(sessionId, cwd);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
  return path;
}

export function mergeSessionState(sessionId, patch, cwd = process.cwd()) {
  const prev = loadSessionState(sessionId, cwd);
  const next = { ...prev, ...patch, updatedAt: Date.now() };
  saveSessionState(sessionId, next, cwd);
  return next;
}
