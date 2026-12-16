// Cola local bajo .phoenix/ si el envío al colector falla (RF-06).

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export const QUEUE_DIR = ".phoenix/telemetry-queue";

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

export function queuePath(cwd = process.cwd()) {
  return join(cwd, QUEUE_DIR);
}

export function enqueue(payload, cwd = process.cwd(), now = Date.now()) {
  const dir = queuePath(cwd);
  ensureDir(dir);
  const id = `${now}-${randomBytes(4).toString("hex")}`;
  const path = join(dir, `${id}.json`);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ id, enqueuedAt: now, payload }, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
  return { id, path };
}

export function listQueued(cwd = process.cwd()) {
  const dir = queuePath(cwd);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => join(dir, f));
}

export function readQueued(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function dequeue(path) {
  try {
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}
