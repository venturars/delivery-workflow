#!/usr/bin/env node
// Para el Phoenix que arrancó start-phoenix, por el PID guardado. Nunca busca procesos por nombre.
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PID_FILE, isAlive, readPid, tryRun } from "../../setup-phoenix/scripts/phoenix-process.mjs";

export class StopPhoenixError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

export const GRACE_MS = 10000;
const POLL_MS = 250;

export const USAGE = [
  "Uso: stop-phoenix.mjs [--root RUTA]",
  "  Envía SIGTERM al grupo de procesos del PID de .phoenix/phoenix.pid, espera hasta 10 s y, si sigue vivo, SIGKILL. No borra datos.",
  "Opciones: --root RUTA",
].join("\n");

export function parseArgs(argv) {
  const opts = { root: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--root") {
      const value = argv[++i];
      if (value === undefined || value === "" || value.startsWith("--")) throw new StopPhoenixError("--root necesita una ruta.", 2);
      opts.root = value;
    } else {
      throw new StopPhoenixError(`Argumento desconocido: ${a}\n${USAGE}`, 2);
    }
  }
  return opts;
}

// Al grupo de procesos (al PID donde no hay grupos). ESRCH significa que ya no existe.
function signalGroup(pid, signal, killImpl) {
  const target = process.platform === "win32" ? pid : -pid;
  try {
    killImpl(target, signal);
  } catch (e) {
    if (e?.code !== "ESRCH") throw e;
  }
}

/**
 * @returns {Promise<{ result: string, code: number, pid: number|null, pidFile: string, signal?: string, detail?: string }>}
 */
export async function stop({
  root,
  killImpl = process.kill,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  graceMs = GRACE_MS,
}) {
  const base = { pidFile: PID_FILE };
  const stored = readPid(root);
  if (stored === null) return { ...base, result: "not-running", code: 0, pid: null };
  if (stored.invalid) {
    return { ...base, result: "invalid-pid", code: 4, pid: null, detail: `${PID_FILE} no contiene un PID válido. No se envió ninguna señal.` };
  }
  const { pid } = stored;
  const clear = () => rmSync(join(root, PID_FILE), { force: true });
  if (!isAlive(pid, killImpl)) {
    clear();
    return { ...base, result: "stale", code: 0, pid };
  }

  signalGroup(pid, "SIGTERM", killImpl);
  let signal = "SIGTERM";
  for (let waited = 0; isAlive(pid, killImpl) && waited < graceMs; waited += POLL_MS) await sleep(POLL_MS);
  if (isAlive(pid, killImpl)) {
    signalGroup(pid, "SIGKILL", killImpl);
    signal = "SIGKILL";
  }
  clear();
  return { ...base, result: "stopped", code: 0, pid, signal };
}

async function resolveRoot(opts) {
  if (opts.root) return resolve(opts.root);
  const r = await tryRun("git", ["rev-parse", "--show-toplevel"]);
  return r.ok && r.out ? resolve(r.out) : process.cwd();
}

export async function execute(argv, deps = {}) {
  const opts = parseArgs(argv);
  const root = await resolveRoot(opts);
  const { code, ...out } = await stop({ root, ...deps });
  return { output: JSON.stringify(out, null, 2), code };
}

export async function run(argv, deps = {}) {
  return (await execute(argv, deps)).output;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === pathToFileURL(fileURLToPath(import.meta.url)).href) {
  execute(process.argv.slice(2))
    .then(({ output, code }) => {
      console.log(output);
      process.exit(code);
    })
    .catch((e) => {
      console.error(e.message);
      process.exit(e instanceof StopPhoenixError ? e.code : 1);
    });
}
