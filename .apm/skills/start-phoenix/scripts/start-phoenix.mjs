#!/usr/bin/env node
// Arranca Phoenix con uvx en segundo plano y guarda su PID. Idempotente.
import { spawn as spawnCb } from "node:child_process";
import { closeSync, existsSync, openSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  LOG_FILE,
  PHOENIX_DIR,
  PHOENIX_HOST_DEFAULT,
  PID_FILE,
  checkHealth,
  checkUv,
  isAlive,
  phoenixServeCommand,
  phoenixServeEnv,
  processStatus,
  tryRun,
} from "../../setup-phoenix/scripts/phoenix-process.mjs";

export class StartPhoenixError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

export const DEFAULT_TIMEOUT_SEC = 90;
const POLL_MS = 1000;

export const USAGE = [
  "Uso: start-phoenix.mjs [--root RUTA] [--timeout SEGUNDOS]",
  "  Lanza Phoenix con uvx en segundo plano, guarda el PID en .phoenix/phoenix.pid y espera a GET /healthz.",
  "Opciones: --root RUTA  --timeout SEGUNDOS (90 por defecto)",
].join("\n");

export function parseArgs(argv) {
  const opts = { root: null, timeoutSec: DEFAULT_TIMEOUT_SEC };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--root") {
      const value = argv[++i];
      if (value === undefined || value === "" || value.startsWith("--")) throw new StartPhoenixError("--root necesita una ruta.", 2);
      opts.root = value;
    } else if (a === "--timeout") {
      const value = argv[++i];
      if (value === undefined || !/^[0-9]+$/.test(value)) throw new StartPhoenixError("--timeout necesita un número entero de segundos.", 2);
      opts.timeoutSec = Number(value);
    } else {
      throw new StartPhoenixError(`Argumento desconocido: ${a}\n${USAGE}`, 2);
    }
  }
  return opts;
}

function removePid(root) {
  rmSync(join(root, PID_FILE), { force: true });
}

/**
 * @returns {Promise<{ result: string, code: number, pid: number|null, url: string, log: string, install?: string, detail?: string }>}
 */
export async function start({
  root,
  timeoutSec = DEFAULT_TIMEOUT_SEC,
  run = tryRun,
  spawnImpl = spawnCb,
  fetchImpl = fetch,
  killImpl = process.kill,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
  env = process.env,
}) {
  const url = PHOENIX_HOST_DEFAULT;
  const base = { url, log: LOG_FILE };
  if (!existsSync(join(root, PHOENIX_DIR))) {
    throw new StartPhoenixError("No existe .phoenix/. Lanza antes /setup-phoenix apply.", 2);
  }

  const uv = await checkUv(run);
  if (!uv.ok) return { ...base, result: "uv-missing", code: 3, pid: null, detail: uv.detail, install: uv.install };

  const status = processStatus(root, { killImpl });
  if (status.alive) return { ...base, result: "running", code: 0, pid: status.pid };
  if (status.pid !== null || status.invalid) removePid(root);

  const health = await checkHealth(url, { fetchImpl });
  if (health.ok) {
    return { ...base, result: "port-in-use", code: 4, pid: null, detail: "Algo responde en /healthz sin un PID guardado por esta skill." };
  }

  const { command, args } = phoenixServeCommand();
  const logFd = openSync(join(root, LOG_FILE), "a");
  let child;
  let spawnFailed = false;
  try {
    child = spawnImpl(command, args, {
      cwd: root,
      env: phoenixServeEnv(root, env),
      detached: true,
      stdio: ["ignore", logFd, logFd],
    });
    if (typeof child?.on === "function") child.on("error", () => (spawnFailed = true));
    child?.unref?.();
  } finally {
    closeSync(logFd);
  }
  const pid = child?.pid;
  if (!Number.isInteger(pid) || pid <= 0) {
    return { ...base, result: "exited", code: 4, pid: null, detail: `No se pudo lanzar ${command}. Mira ${LOG_FILE}.` };
  }
  writeFileSync(join(root, PID_FILE), `${pid}\n`);

  const deadline = now() + timeoutSec * 1000;
  for (;;) {
    const res = await checkHealth(url, { fetchImpl });
    if (res.ok) return { ...base, result: "started", code: 0, pid };
    if (spawnFailed || !isAlive(pid, killImpl)) {
      removePid(root);
      return { ...base, result: "exited", code: 4, pid: null, detail: `Phoenix terminó antes de responder. Mira ${LOG_FILE}.` };
    }
    if (now() >= deadline) return { ...base, result: "starting", code: 0, pid };
    await sleep(POLL_MS);
  }
}

async function resolveRoot(opts) {
  if (opts.root) return resolve(opts.root);
  const r = await tryRun("git", ["rev-parse", "--show-toplevel"]);
  return r.ok && r.out ? resolve(r.out) : process.cwd();
}

// Devuelve el JSON de stdout y el código de salida.
export async function execute(argv, deps = {}) {
  const opts = parseArgs(argv);
  const root = await resolveRoot(opts);
  const { code, ...out } = await start({ root, timeoutSec: opts.timeoutSec, ...deps });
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
      process.exit(e instanceof StartPhoenixError ? e.code : 1);
    });
}
