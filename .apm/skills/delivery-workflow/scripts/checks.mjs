#!/usr/bin/env node
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findSecret } from "../../issue-spec/scripts/issue-spec.mjs";

// Los cuatro que ejecuta el ciclo, en orden. «Instalar» se pregunta y se escribe, pero no se ejecuta.
export const CHECKS = ["lint", "format", "boundaries", "tests"];
// Segundos por comando: 10 minutos por defecto.
export const DEFAULT_TIMEOUT = 600;
// En un fallo, como mucho las últimas 20 líneas de la salida.
const LINES = 20;
// La salida en bruto se guarda por líneas y solo se conservan las últimas mientras llega: sin tope de bytes.
const WINDOW = 40;
// Tope de una línea que no trae saltos: evita acumular una sola línea gigante.
const LINE_CAP = 64 * 1024;
// Los valores que dejan la comprobación sin comando.
const NO_COMMAND = ["", "no hay", "por decidir"];
const USAGE =
  "Uso: checks.mjs run [--only lint,format,boundaries,tests] [--timeout SEGUNDOS] [--save-baseline FICHERO | --baseline FICHERO]";

export class ChecksError extends Error {
  constructor(message, code = 2) {
    super(message);
    this.code = code;
  }
}

function parseArgs(argv) {
  const [order, ...rest] = argv;
  if (order !== "run") throw new ChecksError(USAGE, 2);
  const options = { only: null, timeout: DEFAULT_TIMEOUT, saveBaseline: null, baseline: null };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--only") {
      const names = String(rest[++i] ?? "").split(",").map((name) => name.trim()).filter(Boolean);
      if (!names.length || names.some((name) => !CHECKS.includes(name))) {
        throw new ChecksError(`--only solo admite: ${CHECKS.join(",")}.`, 2);
      }
      options.only = [...new Set(names)];
    } else if (rest[i] === "--timeout") {
      const value = rest[++i];
      if (!/^\d+$/.test(String(value ?? "")) || Number(value) < 1) {
        throw new ChecksError("--timeout pide los segundos por comando, un número entero mayor que cero.", 2);
      }
      options.timeout = Number(value);
    } else if (rest[i] === "--save-baseline" || rest[i] === "--baseline") {
      const key = rest[i] === "--save-baseline" ? "saveBaseline" : "baseline";
      const value = rest[++i];
      if (!value) throw new ChecksError(`${rest[i - 1]} pide la ruta del fichero de la partida de fallos.`, 2);
      options[key] = value;
    } else {
      throw new ChecksError(USAGE, 2);
    }
  }
  if (options.saveBaseline && options.baseline) {
    throw new ChecksError("--save-baseline y --baseline no se pueden dar a la vez.", 2);
  }
  return options;
}

// Un valor entero entre una pareja de comillas invertidas se usa sin ellas: «`no hay`» sigue siendo «sin comando».
function unquoteBackticks(value) {
  const trimmed = String(value ?? "").trim();
  if (trimmed.length > 1 && trimmed.startsWith("`") && trimmed.endsWith("`")) return trimmed.slice(1, -1).trim();
  return trimmed;
}

// Las líneas de «## Comandos» del AGENTS.md: «no hay» y cualquier otro formato cuentan como «sin comando».
export function parseAgentsCommands(text) {
  const keys = { Lint: "lint", Formato: "format", Tests: "tests" };
  const commands = {};
  let inCommands = false;
  for (const line of String(text ?? "").replace(/\r\n/g, "\n").split("\n")) {
    if (/^## /.test(line)) inCommands = /^## Comandos[ \t]*$/.test(line);
    else if (inCommands) {
      const match = line.match(/^[ \t]*- (Lint|Formato|Tests):[ \t]*(.*)$/);
      if (match) commands[keys[match[1]]] = unquoteBackticks(match[2]);
    }
  }
  return commands;
}

// La primera línea «- Comando:» de docs/ARCHITECTURE.md con un comando real de fronteras.
export function parseBoundaryCommand(text) {
  for (const line of String(text ?? "").replace(/\r\n/g, "\n").split("\n")) {
    const value = unquoteBackticks(line.match(/^[ \t]*- Comando:[ \t]*(.*)$/)?.[1]);
    if (value && !NO_COMMAND.includes(value.toLowerCase())) return value;
  }
  return null;
}

function isCommand(value) {
  return value != null && !NO_COMMAND.includes(String(value).trim().toLowerCase());
}

async function readCheckCommands(root) {
  const read = async (path) => readFile(path, "utf8").catch(() => "");
  const agents = parseAgentsCommands(await read(join(root, "AGENTS.md")));
  const boundaries = parseBoundaryCommand(await read(join(root, "docs", "ARCHITECTURE.md")));
  return {
    lint: isCommand(agents.lint) ? agents.lint : null,
    format: isCommand(agents.format) ? agents.format : null,
    boundaries,
    tests: isCommand(agents.tests) ? agents.tests : null,
  };
}

const KEY_BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/;
const KEY_END = /-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/;

// Una línea con un secreto se cambia por su tipo; una clave privada ocupa varias y se quita entera.
function redactSecrets(lines) {
  const result = [];
  let inside = false;
  for (const line of lines) {
    if (inside) inside = !KEY_END.test(line);
    else if (KEY_BEGIN.test(line)) {
      result.push("[redactado: clave privada]");
      inside = !KEY_END.test(line);
    } else {
      const kind = findSecret(line);
      result.push(kind ? `[redactado: ${kind}]` : line);
    }
  }
  return result;
}

// La salida de un comando que falla: sin colores, sin líneas vacías, sin secretos y solo las últimas líneas.
export function excerptLines(text, limit = LINES) {
  const lines = String(text ?? "")
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .split(/\r\n|\r|\n/)
    .filter((line) => line.trim());
  return redactSecrets(lines).slice(-limit);
}

// La salida de un stream, por líneas y con ventana: solo se conservan las últimas, llegue lo que llegue.
function collectLines(stream) {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  const lines = [];
  const take = (text) => {
    pending += text;
    const parts = pending.split("\n");
    pending = parts.pop() ?? "";
    for (const line of parts) lines.push(line);
    while (lines.length > WINDOW) lines.shift();
    if (pending.length > LINE_CAP) pending = pending.slice(-LINE_CAP);
  };
  stream.on("data", (chunk) => take(decoder.write(chunk)));
  stream.on("end", () => {
    take(decoder.end());
    if (pending) lines.push(pending);
    while (lines.length > WINDOW) lines.shift();
  });
  return lines;
}

// Un comando en la shell, desvinculado: al agotar el tiempo se mata su grupo de procesos entero.
function launchCommand(command, { cwd, timeout }) {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let killTimer = null;
    let child;
    try {
      child = spawn(command, { shell: true, cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ timedOut: false, code: null, stdout: [], stderr: [], error: error.message });
      return;
    }
    const stdout = collectLines(child.stdout);
    const stderr = collectLines(child.stderr);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        try {
          child.kill("SIGTERM");
        } catch {}
      }
      killTimer = setTimeout(() => {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }, 5000);
    }, timeout * 1000);
    const finish = (result) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (settled) return;
      settled = true;
      resolve({ timedOut, stdout, stderr, ...result });
    };
    child.on("error", (error) => finish({ code: null, error: error.message }));
    child.on("close", (code) => finish({ code }));
  });
}

async function executeCheck(name, command, { root, timeout }) {
  const started = Date.now();
  const result = await launchCommand(command, { cwd: root, timeout });
  const duration = Date.now() - started;
  if (result.timedOut) return { name, status: "fail", duration, lines: ["tiempo agotado"] };
  if (result.code === 0) return { name, status: "pass", duration };
  const output = [...result.stdout, ...result.stderr].join("\n").trim();
  const lines = excerptLines(
    output || `No se pudo lanzar el comando: ${result.error ?? `terminó con el código ${result.code}`}`,
  );
  return { name, status: "fail", duration, lines };
}

// La raíz del repositorio: de ahí se leen los ficheros y desde ahí se lanzan los comandos.
async function repoRoot(cwd) {
  const result = await launchCommand("git rev-parse --show-toplevel", { cwd, timeout: 10 });
  const output = result.code === 0 && !result.timedOut ? result.stdout.join("\n").trim() : "";
  return output || cwd;
}

// La partida de fallos preexistentes: los nombres que ya fallaban. Un fichero que falta o está roto no es partida.
async function readBaseline(path) {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    if (!Array.isArray(parsed?.checks)) return null;
    return new Set(parsed.checks.filter((name) => CHECKS.includes(name)));
  } catch {
    return null;
  }
}

// El JSON del ciclo: veredicto global y un resultado por comprobación elegida, en orden de ejecución.
export async function run(argv, { cwd = process.cwd() } = {}) {
  const options = parseArgs(argv);
  const root = await repoRoot(cwd);
  const commands = await readCheckCommands(root);
  // La partida pedida con --baseline: null es «sin partida» (fichero que falta o está roto).
  const baseline = options.baseline ? await readBaseline(options.baseline) : null;
  const chosen = options.only ?? CHECKS;
  const results = [];
  for (const name of CHECKS) {
    if (!chosen.includes(name)) continue;
    const command = commands[name];
    results.push(
      command
        ? await executeCheck(name, command, { root, timeout: options.timeout })
        : { name, status: "missing", duration: 0 },
    );
  }
  if (baseline) {
    for (const item of results) {
      if (item.status === "fail" && baseline.has(item.name)) item.status = "preexisting";
    }
  }
  const verdict = results.some((item) => item.status === "fail")
    ? "fail"
    : results.some((item) => item.status === "pass" || item.status === "preexisting")
      ? "pass"
      : "none";
  const report = { verdict };
  if (options.baseline && !baseline) report.baseline = "ausente";
  if (verdict === "none") report.message = "sin comandos";
  report.commands = results;
  if (options.saveBaseline) {
    const failed = results.filter((item) => item.status === "fail").map((item) => item.name);
    try {
      await writeFile(options.saveBaseline, `${JSON.stringify({ checks: failed }, null, 2)}\n`, "utf8");
    } catch (error) {
      throw new ChecksError(`No se pudo escribir la partida en ${options.saveBaseline}: ${error.message}`, 1);
    }
  }
  return JSON.stringify(report, null, 2);
}

// Node da en import.meta.url la ruta real: la de la llamada puede pasar por un enlace simbólico.
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  run(process.argv.slice(2))
    .then((output) => {
      console.log(output);
      process.exitCode = JSON.parse(output).verdict === "fail" ? 1 : 0;
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = error.code ?? 1;
    });
}
