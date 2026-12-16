// Proceso de Phoenix: constantes, entorno, comprobación de uv, PID y salud.
// Lo importan setup-phoenix.mjs, start-phoenix.mjs y stop-phoenix.mjs. No escribe ficheros salvo lo que pida quien lo llama.
import { execFile as execFileCb } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCb);

export const PHOENIX_PACKAGE = "arize-phoenix==23.0.0";
export const PHOENIX_PORT = 6006;
export const PHOENIX_GRPC_PORT = 4317;
export const PHOENIX_BIND_HOST = "127.0.0.1";
export const PHOENIX_HOST_DEFAULT = `http://${PHOENIX_BIND_HOST}:${PHOENIX_PORT}`;
export const PHOENIX_DIR = ".phoenix";
export const PID_FILE = `${PHOENIX_DIR}/phoenix.pid`;
export const LOG_FILE = `${PHOENIX_DIR}/phoenix.log`;
export const DATA_DIR = `${PHOENIX_DIR}/data`;
export const UV_INSTALL = "curl -LsSf https://astral.sh/uv/install.sh | sh";

export async function tryRun(cmd, args, opts = {}) {
  try {
    const { stdout, stderr } = await execFile(cmd, args, {
      timeout: opts.timeout ?? 20000,
      windowsHide: true,
      cwd: opts.cwd,
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, out: String(stdout ?? "").trim(), stderr: String(stderr ?? "").trim() };
  } catch (e) {
    return {
      ok: false,
      out: String(e.stderr ?? e.stdout ?? e.message ?? "").trim(),
      missing: e.code === "ENOENT",
    };
  }
}

export function phoenixServeCommand() {
  return { command: "uvx", args: [PHOENIX_PACKAGE, "serve"] };
}

// Los seis valores van encima del entorno heredado: ninguno se hereda.
export function phoenixServeEnv(root, baseEnv = process.env) {
  return {
    ...baseEnv,
    PHOENIX_HOST: PHOENIX_BIND_HOST,
    PHOENIX_PORT: String(PHOENIX_PORT),
    PHOENIX_ENABLE_AUTH: "false",
    PHOENIX_TELEMETRY_ENABLED: "false",
    PHOENIX_ALLOW_EXTERNAL_RESOURCES: "false",
    PHOENIX_WORKING_DIR: resolve(root, DATA_DIR),
  };
}

export async function checkUv(run = tryRun) {
  const uv = await run("uv", ["--version"]);
  if (uv.ok) {
    return { ok: true, version: uv.out.replace(/^uv\s+/, "").trim() || null, detail: `uv ${uv.out}`.trim(), install: null };
  }
  return {
    ok: false,
    version: null,
    detail: uv.missing ? "uv no está instalado." : "uv no responde.",
    install: UV_INSTALL,
  };
}

// --- PID ---

// null sin fichero, { pid } con un entero positivo, { invalid: true } en otro caso.
export function readPid(root) {
  let text;
  try {
    text = readFileSync(join(root, PID_FILE), "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    return { invalid: true };
  }
  const trimmed = text.trim();
  if (!/^[0-9]+$/.test(trimmed)) return { invalid: true };
  const pid = Number(trimmed);
  return Number.isSafeInteger(pid) && pid > 0 ? { pid } : { invalid: true };
}

// Señal 0 al grupo de procesos (al PID donde no hay grupos). EPERM cuenta como vivo.
export function isAlive(pid, killImpl = process.kill) {
  const target = process.platform === "win32" ? pid : -pid;
  try {
    killImpl(target, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

export function processStatus(root, { killImpl = process.kill } = {}) {
  const stored = readPid(root);
  if (stored === null) return { pidFile: PID_FILE, pid: null, alive: false };
  if (stored.invalid) return { pidFile: PID_FILE, pid: null, alive: false, invalid: true };
  return { pidFile: PID_FILE, pid: stored.pid, alive: isAlive(stored.pid, killImpl) };
}

// --- Salud ---

function safeName(e) {
  return e && typeof e === "object" && typeof e.name === "string" ? e.name : "Error";
}

// GET /healthz de Phoenix desde el equipo. No lanza: devuelve el estado.
export async function checkHealth(host = PHOENIX_HOST_DEFAULT, { fetchImpl = fetch, timeoutMs = 2000 } = {}) {
  const url = `${String(host).replace(/\/+$/, "")}/healthz`;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    return { ok: res.ok === true, status: res.status ?? null, url };
  } catch (e) {
    return { ok: false, status: null, url, reason: safeName(e) };
  }
}

export async function waitForHealth(host, { fetchImpl = fetch, attempts = 45, delayMs = 2000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let last = { ok: false, status: null, reason: "sin intentos" };
  for (let i = 0; i < attempts; i++) {
    last = await checkHealth(host, { fetchImpl });
    if (last.ok) return last;
    if (i < attempts - 1) await sleep(delayMs);
  }
  return last;
}
