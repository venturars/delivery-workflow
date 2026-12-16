// Correlación de eventos: una traza por sesión del orquestador y un span por subagente.
//
// - traceId: sha256("dw:" + sesión raíz), 32 hex. La sesión raíz es la del orquestador: un subagente
//   que llega con otra sesión (sesión hija en OpenCode, conversación hija en Cursor) se resuelve por
//   el mapa hijo → padre de `.phoenix/telemetry-sessions/_roots.json`.
// - span de la sesión: sha256("dw-root:" + raíz), 16 hex. Los eventos sin subagente cuelgan de él.
// - span del subagente: sha256("dw-agent:" + raíz + clave), 16 hex. Su arranque guarda la hora; su parada
//   envía el span con esa hora de inicio y `durationMs`.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { STATE_DIR } from "./session-state.mjs";

const ROOTS_FILE = "_roots.json";
const STARTS_FILE = "_starts.json";
const MAX_ENTRIES = 500;

const START_EVENTS = new Set(["SubagentStart", "subagentStart"]);
const STOP_EVENTS = new Set(["SubagentStop", "subagentStop"]);
const SESSION_EVENTS = new Set(["SessionStart", "sessionStart"]);

function hash(text, length) {
  return createHash("sha256").update(text).digest("hex").slice(0, length);
}

export const traceIdFor = (root) => hash(`dw:${root}`, 32);
export const rootSpanIdFor = (root) => hash(`dw-root:${root}`, 16);
export const agentSpanIdFor = (root, key) => hash(`dw-agent:${root}:${key}`, 16);

function readMap(cwd, file) {
  const path = join(cwd, STATE_DIR, file);
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) ?? {};
  } catch {
    return {};
  }
}

function writeMap(cwd, file, map) {
  const dir = join(cwd, STATE_DIR);
  mkdirSync(dir, { recursive: true });
  const keys = Object.keys(map);
  if (keys.length > MAX_ENTRIES) for (const key of keys.slice(0, keys.length - MAX_ENTRIES)) delete map[key];
  const path = join(dir, file);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(map)}\n`, "utf8");
  renameSync(tmp, path);
}

/** Sesión raíz: sube por el mapa hijo → padre. Registra el par si el evento trae padre. */
export function resolveRoot(event, cwd) {
  const session = event.sessionId ?? event.sessionID ?? null;
  if (!session) return null;
  const roots = readMap(cwd, ROOTS_FILE);
  const parent = event.sessionParentId && event.sessionParentId !== session ? String(event.sessionParentId) : null;
  if (parent && roots[session] !== parent) {
    roots[session] = parent;
    writeMap(cwd, ROOTS_FILE, roots);
  }
  let current = String(session);
  for (let i = 0; i < 20 && roots[current]; i += 1) current = roots[current];
  return current;
}

function msToNano(ms) {
  return String(BigInt(Math.trunc(ms)) * 1_000_000n);
}

/**
 * Añade traceId, spanId, parentSpanId y, en la parada de un subagente, la hora de inicio y durationMs.
 * No toca los ids que el evento ya trae salvo el traceId, que siempre es el de la sesión raíz.
 */
export function correlate(event, cwd, { now = Date.now() } = {}) {
  const root = resolveRoot(event, cwd);
  if (!root) return event;
  const out = { ...event, rootSessionId: root, traceId: traceIdFor(root) };
  const rootSpan = rootSpanIdFor(root);
  const harnessEvent = String(event.harnessEvent ?? "");

  // OpenCode lleva su propio árbol de spans: solo se unifica la traza.
  if (event.tool === "opencode") return out;

  if (SESSION_EVENTS.has(harnessEvent)) {
    return { ...out, spanId: rootSpan, parentSpanId: undefined, observationType: "span" };
  }

  const key = event.parentSpanKey ?? null;
  if (key && (START_EVENTS.has(harnessEvent) || STOP_EVENTS.has(harnessEvent))) {
    const starts = readMap(cwd, STARTS_FILE);
    const startKey = `${root}:${key}`;
    if (START_EVENTS.has(harnessEvent)) {
      starts[startKey] = now;
      writeMap(cwd, STARTS_FILE, starts);
      return { ...out, spanId: agentSpanIdFor(root, key), parentSpanId: rootSpan, skip: true };
    }
    const started = Number(starts[startKey]);
    if (starts[startKey] !== undefined) {
      delete starts[startKey];
      writeMap(cwd, STARTS_FILE, starts);
    }
    const timing = Number.isFinite(started)
      ? { startTimeMs: started, endTimeMs: now, startTimeUnixNano: msToNano(started), endTimeUnixNano: msToNano(now), durationMs: now - started }
      : {};
    return { ...out, ...timing, spanId: agentSpanIdFor(root, key), parentSpanId: rootSpan };
  }

  // Eventos dentro de un subagente cuelgan de su span; el resto, del span de la sesión.
  const parentSpanId = key && event.subagent ? agentSpanIdFor(root, key) : rootSpan;
  return { ...out, parentSpanId: event.parentSpanId ?? parentSpanId };
}
