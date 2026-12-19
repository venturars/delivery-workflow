#!/usr/bin/env node
// AnythingLLM local compartido: contenedor Docker fijado, volumen persistente y un workspace por proyecto.
// El script escribe JSON por stdout y nunca pregunta: la skill habla con la persona.
import { execFile as execFileCb, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { MANIFESTS, MAX_DOC_BYTES, projectDocFiles } from "../../setup-docs-rag/scripts/setup-docs-rag.mjs";

const execFile = promisify(execFileCb);
const here = dirname(fileURLToPath(import.meta.url));

export class SetupAnythingLlmError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

export const CONTAINER_NAME = "anythingllm";
export const VOLUME_NAME = "anythingllm";
export const IMAGE = "mintplexlabs/anythingllm:1.21.0";
// 2556 = A-L-L-M en el teclado telefónico. El 3001 es el puerto por defecto de la app Desktop de AnythingLLM.
export const DEFAULT_PORT = 2556;
export const DEFAULT_URL = `http://127.0.0.1:${DEFAULT_PORT}`;
export const API_KEY_VAR = "ANYTHINGLLM_API_KEY";
export const URL_VAR = "ANYTHINGLLM_URL";
export const MODEL = "setup-anythingllm";
// Estado, candado y log de la sincronización: viven dentro de la carpeta .git del proyecto.
export const STATE_FILE = "anythingllm-sync.state";
export const LOCK_FILE = "anythingllm-sync.lock";
export const LOG_FILE = "anythingllm-sync.log";
export const COMMANDS = ["detect", "apply", "sync", "reset"];
export { MAX_DOC_BYTES };
const TIMEOUT_MS = 10000;
const API_TIMEOUT_MS = 120000;
const UPLOAD_TIMEOUT_MS = 180000;
const MAX_PORT_TRIES = 100;

// El entrypoint oficial se lanza después de enlazar /app/server/.env con el .env del volumen,
// para que proveedor y modelo sobrevivan a borrar y recrear el contenedor.
export const ENTRYPOINT_WRAPPER =
  'set -e; mkdir -p "$STORAGE_DIR"; [ -f "$STORAGE_DIR/.env" ] || touch "$STORAGE_DIR/.env"; rm -f /app/server/.env; ln -s "$STORAGE_DIR/.env" /app/server/.env; exec /bin/bash /usr/local/bin/docker-entrypoint.sh';

export const USAGE = [
  "Uso: setup-anythingllm.mjs <detect|apply|sync|reset> [opciones]",
  `  detect   Estado de Docker, contenedor ${CONTAINER_NAME}, puerto, .env, GET /v1/auth, workspace y última sincronización (JSON). No escribe.`,
  "  apply    Arranca o crea el contenedor fijado, crea o reutiliza el workspace, instala los hooks e hace la carga inicial; escribe o actualiza solo la línea ANYTHINGLLM_URL.",
  "  sync     Sube solo documentos nuevos o modificados y quita los antiguos o borrados del workspace. Sale con 0 también si AnythingLLM no responde.",
  "  reset    Elimina el workspace del proyecto y su estado de sincronización, sin tocar contenedor, volumen ni workspaces ajenos.",
  "Opciones: --root RUTA  --trigger MOTIVO (sync)",
].join("\n");

// --- Argumentos ---

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { command, root: null, trigger: "manual" };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--root") {
      const value = rest[++i];
      if (value === undefined || value === "" || value.startsWith("--")) throw new SetupAnythingLlmError("--root necesita una ruta.", 2);
      opts.root = value;
    } else if (a === "--trigger") {
      const value = rest[++i];
      if (value === undefined || value === "" || value.startsWith("--")) throw new SetupAnythingLlmError("--trigger necesita un motivo.", 2);
      opts.trigger = value;
    } else {
      throw new SetupAnythingLlmError(`Argumento desconocido: ${a}\n${USAGE}`, 2);
    }
  }
  return opts;
}

async function resolveRoot(opts) {
  if (opts.root) return resolve(opts.root);
  try {
    const { stdout } = await execFile("git", ["rev-parse", "--show-toplevel"], { cwd: process.cwd() });
    return stdout.trim() || process.cwd();
  } catch {
    return process.cwd();
  }
}

// --- .env ---

export function parseEnv(text) {
  const values = {};
  for (const raw of String(text).replace(/\r/g, "").split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (!m) continue;
    const value = m[2].trim();
    const quoted = /^(["'])(.*?)\1(?:\s+#.*)?$/.exec(value);
    const plain = quoted ? quoted[2] : value.replace(/\s+#.*$/, "").trim();
    if (plain !== "") values[m[1]] = plain;
  }
  return values;
}

// Lee .env para la autenticación y las banderas de configuración. La clave nunca sale de aquí hacia la salida.
export function loadEnv(root) {
  const path = join(root, ".env");
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { exists: false, apiKey: null, url: null };
    throw e;
  }
  const values = parseEnv(text);
  return { exists: true, apiKey: values[API_KEY_VAR] ?? null, url: values[URL_VAR] ?? null };
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

function writeAtomic(path, text) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

// Escribe o actualiza solo la línea ANYTHINGLLM_URL y conserva intactas las demás líneas.
export function setEnvUrl(text, url) {
  const existing = text === null ? null : String(text);
  const eol = existing !== null && existing.includes("\r\n") ? "\r\n" : "\n";
  const line = `${URL_VAR}=${url}`;
  if (existing === null || existing === "") {
    return { text: `${line}${eol}`, result: existing === null ? "created" : "updated" };
  }
  const pattern = /^([ \t]*(?:export[ \t]+)?)ANYTHINGLLM_URL[ \t]*=[^\r\n]*/m;
  if (pattern.test(existing)) {
    const next = existing.replace(pattern, `$1${line}`);
    return { text: next === existing ? existing : next, result: next === existing ? "unchanged" : "updated" };
  }
  const separator = existing.endsWith("\n") ? "" : eol;
  return { text: `${existing}${separator}${line}${eol}`, result: "updated" };
}

export function writeEnvUrl(root, url) {
  const path = join(root, ".env");
  const existing = readText(path);
  const { text, result } = setEnvUrl(existing, url);
  if (result !== "unchanged") writeAtomic(path, text);
  return { path: ".env", result };
}

const ENV_EXAMPLE_HEADER = "# Opcional. AnythingLLM local compartido (`setup-anythingllm`).";
const ENV_EXAMPLE_NOTE = "# La clave se genera en AnythingLLM y se escribe a mano en `.env`.";
const ENV_EXAMPLE_VARS = [URL_VAR, API_KEY_VAR];

function envExampleHasVar(text, name) {
  return new RegExp(`^[ \\t]*(?:#[ \\t]*)?(?:export[ \\t]+)?${name}[ \\t]*=`, "m").test(text);
}

// Documenta las variables comentadas y vacías en .env.example, conserva el contenido previo y no las duplica.
export function setEnvExample(text) {
  const existing = text === null ? null : String(text);
  const base = existing === null ? "# Copia este fichero como `.env`.\n" : existing;
  const missing = ENV_EXAMPLE_VARS.filter((name) => !envExampleHasVar(base, name));
  if (missing.length === 0) return { text: base, result: existing === null ? "created" : "unchanged" };
  const eol = existing !== null && existing.includes("\r\n") ? "\r\n" : "\n";
  const lines = [];
  if (!base.includes(ENV_EXAMPLE_HEADER)) lines.push(ENV_EXAMPLE_HEADER);
  if (!base.includes(ENV_EXAMPLE_NOTE)) lines.push(ENV_EXAMPLE_NOTE);
  for (const name of missing) lines.push(`# ${name}=`);
  const trimmed = base.replace(/(?:\r?\n)*$/, "");
  const separator = trimmed === "" ? "" : `${eol}${eol}`;
  return { text: `${trimmed}${separator}${lines.join(eol)}${eol}`, result: existing === null ? "created" : "updated" };
}

export function writeEnvExample(root) {
  const path = join(root, ".env.example");
  const existing = readText(path);
  const { text, result } = setEnvExample(existing);
  if (result !== "unchanged") writeAtomic(path, text);
  return { path: ".env.example", result };
}

// --- URL, workspace y git ---

export function urlForPort(port) {
  return `http://127.0.0.1:${port}`;
}

// Acepta solo una URL local por http con puerto explícito.
export function parseAnythingLlmUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw));
  } catch {
    throw new SetupAnythingLlmError("ANYTHINGLLM_URL no es una URL válida.", 2);
  }
  if (parsed.protocol !== "http:") throw new SetupAnythingLlmError("ANYTHINGLLM_URL debe usar http.", 2);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    throw new SetupAnythingLlmError("ANYTHINGLLM_URL debe apuntar a loopback (127.0.0.1).", 2);
  }
  if (!parsed.port) throw new SetupAnythingLlmError("ANYTHINGLLM_URL debe incluir el puerto.", 2);
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new SetupAnythingLlmError("ANYTHINGLLM_URL tiene un puerto no válido.", 2);
  return { url: urlForPort(port), port };
}

export function slugifyWorkspace(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "project";
}

// owner-repo desde un remoto git, con .git final opcional: git@host:owner/repo.git,
// https://host/owner/repo.git, ssh://git@host/owner/repo.git o una ruta local.
export function workspaceNameFromRemote(remote) {
  const raw = String(remote ?? "").trim();
  if (!raw) return null;
  let path = raw.replace(/\.git\/?$/, "").replace(/\/+$/, "");
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(path)) {
    try {
      path = new URL(path).pathname;
    } catch {
      return slugifyWorkspace(path.split("/").pop() || raw);
    }
  } else if (/^[^/]+@[^:]+:/.test(path)) {
    path = path.slice(path.indexOf(":") + 1);
  }
  const segments = path.split("/").map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return slugifyWorkspace(raw);
  const tail = segments.slice(-2);
  return slugifyWorkspace(tail.join("-"));
}

export async function gitText(root, args, exec = execFile) {
  try {
    const { stdout } = await exec("git", args, { cwd: root, maxBuffer: 2 * 1024 * 1024 });
    return String(stdout ?? "").trim() || null;
  } catch {
    return null;
  }
}

export async function workspaceName({ root, exec = execFile }) {
  const remote = await gitText(root, ["remote", "get-url", "origin"], exec);
  if (remote) return workspaceNameFromRemote(remote) ?? slugifyWorkspace(basename(resolve(root)));
  return slugifyWorkspace(basename(resolve(root)));
}

export async function gitDir(root, exec = execFile) {
  const absolute = await gitText(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"], exec);
  if (absolute) return resolve(root, absolute);
  const relative = await gitText(root, ["rev-parse", "--git-dir"], exec);
  if (relative) return resolve(root, relative);
  return join(root, ".git");
}

export async function envInGitignore(root, exec = execFile) {
  try {
    await exec("git", ["check-ignore", "--quiet", ".env"], { cwd: root });
    return true;
  } catch (e) {
    return e.code === 1 ? false : null;
  }
}

export async function readSyncState(root, exec = execFile) {
  const dir = await gitDir(root, exec);
  const text = readText(join(dir, STATE_FILE));
  if (text === null) return null;
  try {
    const state = JSON.parse(text);
    return state && typeof state === "object" ? state : null;
  } catch {
    return null;
  }
}

// --- Docker y puertos ---

// probe(cmd, args) -> {ok, stdout, stderr, missing}; nunca lanza.
export async function defaultProbe(cmd, args, { cwd } = {}) {
  try {
    const { stdout, stderr } = await execFile(cmd, args, { cwd, maxBuffer: 2 * 1024 * 1024 });
    return { ok: true, stdout: String(stdout), stderr: String(stderr), missing: false };
  } catch (e) {
    return { ok: false, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? ""), message: String(e.message ?? ""), missing: e.code === "ENOENT" };
  }
}

export async function dockerState(probe = defaultProbe) {
  const daemon = await probe("docker", ["info"]);
  return {
    daemon: {
      ok: daemon.ok,
      detail: daemon.ok ? null : daemon.missing ? "Docker no está instalado." : "El daemon de Docker no responde: arranca Docker Desktop o el servicio de Docker.",
    },
  };
}

function parsePublishedPort(ports) {
  const text = String(ports ?? "");
  const m = /(?:127\.0\.0\.1|0\.0\.0\.0|::):(\d+)->3001\/tcp/.exec(text) ?? /:(\d+)->3001\/tcp/.exec(text);
  return m ? Number(m[1]) : null;
}

export async function containerState(probe = defaultProbe) {
  const ps = await probe("docker", ["ps", "-a", "--filter", `name=^${CONTAINER_NAME}$`, "--format", "{{.Status}}|{{.Image}}|{{.Ports}}"]);
  if (!ps.ok) {
    return {
      name: CONTAINER_NAME,
      exists: false,
      running: false,
      status: null,
      image: null,
      port: null,
      detail: ps.missing ? "Docker no está instalado." : "No se pudo consultar Docker.",
    };
  }
  const lines = String(ps.stdout ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) {
    return { name: CONTAINER_NAME, exists: false, running: false, status: null, image: null, port: null, detail: `${CONTAINER_NAME} no existe todavía.` };
  }
  const [statusRaw, imageRaw, portsRaw] = lines[0].split("|");
  const status = (statusRaw ?? "").trim() || null;
  const image = imageRaw !== undefined ? imageRaw.trim() || null : null;
  const port = parsePublishedPort(portsRaw ?? "");
  const running = status ? /^(Up|running)\b/i.test(status) : false;
  return {
    name: CONTAINER_NAME,
    exists: true,
    running,
    status,
    image,
    port,
    detail: running ? `El contenedor ${CONTAINER_NAME} está en marcha.` : `El contenedor ${CONTAINER_NAME} existe pero no está en marcha${status ? ` (${status})` : ""}.`,
  };
}

export function dockerRunArgs(port, { platform = process.platform } = {}) {
  const args = [
    "run", "-d",
    "--name", CONTAINER_NAME,
    "-p", `127.0.0.1:${port}:3001`,
    "--restart", "unless-stopped",
    "--cap-add", "SYS_ADMIN",
    "-v", `${VOLUME_NAME}:/app/server/storage`,
    "-e", "STORAGE_DIR=/app/server/storage",
    "-e", "UID=1000",
    "-e", "GID=1000",
  ];
  if (platform === "linux") args.push("--add-host", "host.docker.internal:host-gateway");
  args.push("--entrypoint", "/bin/bash", IMAGE, "-c", ENTRYPOINT_WRAPPER);
  return args;
}

export async function listenerAt(port, probe = defaultProbe) {
  let r;
  try {
    r = await probe("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN"]);
  } catch {
    return { checked: false, occupied: false, command: null };
  }
  const lines = String(r.stdout ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !/^COMMAND\s/.test(l));
  if (lines.length) return { checked: true, occupied: true, command: lines[0].split(/\s+/)[0] };
  return { checked: !r.missing, occupied: false, command: null };
}

// Un puerto ocupado por el contenedor administrado es nuestro; cualquier otro servicio es ajeno.
export async function portStatus({ port, container, probe = defaultProbe }) {
  const listener = await listenerAt(port, probe);
  const containerHere = Boolean(container?.running && container.port === port);
  const ours = Boolean(containerHere || (listener.occupied && container?.running && container.port == null));
  const occupied = Boolean(listener.occupied || containerHere);
  return {
    port,
    url: urlForPort(port),
    occupied,
    free: !occupied,
    ours: occupied ? ours : null,
    owner: occupied ? (ours ? CONTAINER_NAME : listener.command ?? null) : null,
    checked: listener.checked || containerHere,
  };
}

export async function findFreePort(start, container, probe = defaultProbe, maxTries = MAX_PORT_TRIES) {
  for (let port = start; port < start + maxTries; port++) {
    const status = await portStatus({ port, container, probe });
    if (!status.occupied) return port;
  }
  throw new SetupAnythingLlmError(`No se encontró un puerto libre entre ${start} y ${start + maxTries - 1}.`, 4);
}

async function portInfoFor({ port, container, probe }) {
  const status = await portStatus({ port, container, probe });
  if (!status.occupied || status.ours) return status;
  let alternativePort = null;
  try {
    alternativePort = await findFreePort(Math.max(port + 1, DEFAULT_PORT + 1), container, probe);
  } catch {
    alternativePort = null;
  }
  return { ...status, ...(alternativePort !== null ? { alternativePort } : {}) };
}

function errorDetail(result) {
  return String(result?.stderr || result?.stdout || result?.message || "").trim().slice(-400);
}

export async function ensureContainer({ port, probe = defaultProbe, recreate = false, platform = process.platform }) {
  let state = await containerState(probe);
  if (state.exists && recreate) {
    const rm = await probe("docker", ["rm", "-f", CONTAINER_NAME]);
    if (!rm.ok) throw new SetupAnythingLlmError(`No se pudo recrear el contenedor ${CONTAINER_NAME}: ${errorDetail(rm)}`, 4);
    state = { ...state, exists: false, running: false, status: null, port: null };
  }
  if (!state.exists) {
    const r = await probe("docker", dockerRunArgs(port, { platform }));
    if (!r.ok) throw new SetupAnythingLlmError(`No se pudo crear el contenedor ${CONTAINER_NAME}: ${errorDetail(r)}`, 4);
    return { name: CONTAINER_NAME, exists: true, running: true, status: "running", image: IMAGE, port, result: "created" };
  }
  if (!state.running) {
    const r = await probe("docker", ["start", CONTAINER_NAME]);
    if (!r.ok) throw new SetupAnythingLlmError(`No se pudo arrancar el contenedor ${CONTAINER_NAME}: ${errorDetail(r)}`, 4);
    return { ...state, running: true, status: "running", port: state.port ?? port, result: "started" };
  }
  return { ...state, port: state.port ?? port, result: "reused" };
}

// --- Cliente HTTP y workspace ---

export async function requestJson(fetchFn, url, { method = "GET", headers = {}, body, timeout = TIMEOUT_MS } = {}) {
  let response;
  try {
    response = await fetchFn(url, {
      method,
      headers: { Accept: "application/json", ...headers },
      ...(body !== undefined ? { body } : {}),
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    return { status: null, body: null };
  }
  let parsed = null;
  try {
    parsed = await response.json();
  } catch {
    // sin cuerpo JSON
  }
  return { status: response.status, body: parsed };
}

function workspaceList(body) {
  const workspace = body?.workspace;
  if (Array.isArray(workspace)) return workspace;
  return workspace && typeof workspace === "object" ? [workspace] : [];
}

export async function waitForAnything({ baseUrl, apiKey, fetchFn, timeoutMs = API_TIMEOUT_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const headers = { Authorization: `Bearer ${apiKey}` };
  const deadline = Date.now() + timeoutMs;
  let last = { status: null };
  for (;;) {
    const r = await requestJson(fetchFn, `${baseUrl}/api/v1/auth`, { headers });
    last = r;
    if (r.status === 200 && r.body?.authenticated !== false) return { ok: true, status: 200 };
    if (r.status === 401 || r.status === 403) return { ok: false, status: r.status };
    if (Date.now() >= deadline) break;
    await sleep(1000);
  }
  return { ok: false, status: last.status };
}

export async function checkCollectorAvailable({ baseUrl, apiKey, fetchFn }) {
  const result = await requestJson(fetchFn, `${baseUrl}/api/v1/document/accepted-file-types`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (result.status !== 200) {
    const detail = result.status === null ? "sin respuesta" : `HTTP ${result.status}`;
    throw new SetupAnythingLlmError(`AnythingLLM no está disponible: GET /v1/document/accepted-file-types respondió ${detail}.`, 5);
  }
  return true;
}

export async function waitForAcceptedFileTypes({ baseUrl, apiKey, fetchFn, timeoutMs = API_TIMEOUT_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const headers = { Authorization: `Bearer ${apiKey}` };
  const deadline = Date.now() + timeoutMs;
  let last = { status: null };
  for (;;) {
    const r = await requestJson(fetchFn, `${baseUrl}/api/v1/document/accepted-file-types`, { headers });
    last = r;
    if (r.status === 200) return { ok: true, status: 200 };
    if (Date.now() >= deadline) break;
    await sleep(1000);
  }
  return { ok: false, status: last.status };
}

export async function ensureWorkspace({ baseUrl, slug, apiKey, fetchFn }) {
  const headers = { Authorization: `Bearer ${apiKey}` };
  const found = await requestJson(fetchFn, `${baseUrl}/api/v1/workspace/${encodeURIComponent(slug)}`, { headers });
  if (found.status === null) throw new SetupAnythingLlmError(`No se pudo contactar con ${baseUrl} para comprobar el workspace «${slug}».`, 5);
  if (found.status === 401 || found.status === 403) throw new SetupAnythingLlmError(`AnythingLLM no aceptó ${API_KEY_VAR} (HTTP ${found.status}).`, 5);
  if (found.status === 200) {
    const existing = workspaceList(found.body).find((w) => w && (w.slug === slug || w.name === slug)) ?? null;
    if (existing) return { name: existing.name ?? slug, slug: existing.slug ?? slug, exists: true, result: "reused" };
  } else if (![400, 404].includes(found.status)) {
    throw new SetupAnythingLlmError(`GET /v1/workspace/${slug} respondió HTTP ${found.status}.`, 5);
  }
  const created = await requestJson(fetchFn, `${baseUrl}/api/v1/workspace/new`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ name: slug, chatMode: "chat", topN: 10 }),
  });
  if (created.status === null) throw new SetupAnythingLlmError(`No se pudo contactar con ${baseUrl} para crear el workspace «${slug}».`, 5);
  if (![200, 201].includes(created.status) || !created.body?.workspace) {
    throw new SetupAnythingLlmError(`AnythingLLM no pudo crear el workspace «${slug}» (HTTP ${created.status}).`, 5);
  }
  const workspace = created.body.workspace;
  return { name: workspace.name ?? slug, slug: workspace.slug ?? slug, exists: true, result: "created" };
}

async function resolveApplyPort({ preferredPort, container, probe }) {
  if (container.exists && container.port != null) {
    const status = await portStatus({ port: container.port, container, probe });
    if (!status.occupied || status.ours) return { port: container.port, recreate: false };
    const free = await findFreePort(Math.max(container.port + 1, DEFAULT_PORT + 1), container, probe);
    return { port: free, recreate: true };
  }
  const status = await portStatus({ port: preferredPort, container, probe });
  if (!status.occupied || status.ours) return { port: preferredPort, recreate: false };
  const free = await findFreePort(Math.max(preferredPort + 1, DEFAULT_PORT + 1), container, probe);
  return { port: free, recreate: false };
}

// --- Selección de documentos y operaciones de sincronización ---

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

// Manifiestos que conoce git, a cualquier profundidad: las mismas reglas que setup-docs-rag (MANIFESTS), sin lockfiles.
function gitManifestFiles(root) {
  try {
    const out = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...MANIFESTS.map((m) => `:(glob)**/${m.file}`)],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return out.split("\0").filter(Boolean);
  } catch {
    return [];
  }
}

// SKILL.md, *.agent.md, README.md, GLOSSARY.md y documentos de docs/ del paquete instalado
// en apm_modules/venturars/delivery-workflow/, aunque git ignore apm_modules.
function packageDocumentFiles(root) {
  const packageRoot = "apm_modules/venturars/delivery-workflow";
  const base = join(root, ...packageRoot.split("/"));
  const out = [];
  const visit = (dir, rel) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        visit(join(dir, entry.name), nextRel);
      } else if (entry.isFile()) {
        const rootDoc = nextRel === `${packageRoot}/README.md` || nextRel === `${packageRoot}/GLOSSARY.md`;
        const docsDoc = nextRel.startsWith(`${packageRoot}/docs/`) && /\.(?:md|mdx|rst)$/i.test(entry.name);
        if (entry.name === "SKILL.md" || entry.name.endsWith(".agent.md") || rootDoc || docsDoc) out.push(nextRel);
      }
    }
  };
  visit(base, packageRoot);
  return out;
}

// Documentación del proyecto: projectDocFiles y sus reglas, más las fuentes extra que pide la spec.
export function projectDocuments(root) {
  const selected = new Set();
  try {
    for (const rel of projectDocFiles(root)) selected.add(rel);
  } catch {
    // sin lista de projectDocFiles se queda con las fuentes extra
  }
  for (const rel of ["AGENTS.md", "CLAUDE.md", "README.md", "GLOSSARY.md"]) {
    if (isFile(join(root, rel))) selected.add(rel);
  }
  for (const rel of gitManifestFiles(root)) selected.add(rel);
  for (const rel of packageDocumentFiles(root)) selected.add(rel);
  const files = [];
  for (const rel of selected) {
    if (!rel || rel.startsWith("/") || rel.split("/").includes("..")) continue;
    let stat;
    try {
      stat = statSync(join(root, rel));
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_DOC_BYTES) continue;
    files.push(rel);
  }
  return files.sort();
}

export function documentHash(root, rel) {
  return createHash("sha256").update(readFileSync(join(root, rel))).digest("hex");
}

// La ruta original viaja en metadatos y el nombre subido la codifica para que dos basenames iguales no colisionen.
export function uploadFilename(rel) {
  return encodeURIComponent(rel);
}

export function documentMetadata(rel) {
  return { title: rel, url: rel, docSource: rel, description: rel };
}

function mimeFor(rel) {
  return /\.json$/i.test(rel) ? "application/json" : "text/plain";
}

export async function uploadDocument({ baseUrl, workspace, apiKey, fetchFn, rel, content }) {
  const form = new FormData();
  form.append("addToWorkspaces", workspace);
  form.append("metadata", JSON.stringify(documentMetadata(rel)));
  form.append("file", new Blob([content], { type: mimeFor(rel) }), uploadFilename(rel));
  const result = await requestJson(fetchFn, `${baseUrl}/api/v1/document/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    timeout: UPLOAD_TIMEOUT_MS,
  });
  if (result.status === null) throw new SetupAnythingLlmError(`AnythingLLM no responde en ${baseUrl} al subir ${rel}.`, 5);
  if (result.status === 401 || result.status === 403) {
    throw new SetupAnythingLlmError(`AnythingLLM no aceptó ${API_KEY_VAR} (HTTP ${result.status}).`, 5);
  }
  const uploadError = typeof result.body?.error === "string" ? result.body.error : "";
  if (result.status >= 500 && result.status < 600 && /not online/i.test(uploadError)) {
    throw new SetupAnythingLlmError(`AnythingLLM no está procesando documentos (HTTP ${result.status}): ${redact(uploadError, apiKey)}`, 5);
  }
  const rejected = (reason) => {
    const error = new SetupAnythingLlmError(`AnythingLLM rechazó el documento ${rel}: ${reason}.`, 5);
    error.fileRejected = true;
    error.reason = reason;
    return error;
  };
  if (result.status !== 200 && result.status !== 201) {
    throw rejected(`HTTP ${result.status}${result.body?.success === false ? " (success: false)" : ""}`);
  }
  if (result.body?.success === false) throw rejected("success: false");
  const location = result.body?.documents?.[0]?.location ?? result.body?.document?.location ?? result.body?.location ?? null;
  if (!location) throw rejected("sin location");
  return location;
}

export async function removeDocumentLocations({ baseUrl, workspace, apiKey, fetchFn, locations }) {
  const unique = [...new Set((locations ?? []).filter(Boolean))];
  if (unique.length === 0) return;
  const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
  const updated = await requestJson(fetchFn, `${baseUrl}/api/v1/workspace/${encodeURIComponent(workspace)}/update-embeddings`, {
    method: "POST",
    headers,
    body: JSON.stringify({ adds: [], deletes: unique }),
    timeout: UPLOAD_TIMEOUT_MS,
  });
  if (updated.status === null) throw new SetupAnythingLlmError(`AnythingLLM no responde en ${baseUrl} al quitar documentos del workspace.`, 5);
  if (updated.status === 401 || updated.status === 403) throw new SetupAnythingLlmError(`AnythingLLM no aceptó ${API_KEY_VAR} (HTTP ${updated.status}).`, 5);
  if (updated.status !== 200) throw new SetupAnythingLlmError(`POST /v1/workspace/${workspace}/update-embeddings respondió HTTP ${updated.status}.`, 5);
  const removed = await requestJson(fetchFn, `${baseUrl}/api/v1/system/remove-documents`, {
    method: "DELETE",
    headers,
    body: JSON.stringify({ names: unique }),
    timeout: UPLOAD_TIMEOUT_MS,
  });
  if (removed.status === null) throw new SetupAnythingLlmError(`AnythingLLM no responde en ${baseUrl} al borrar documentos antiguos.`, 5);
  if (removed.status === 401 || removed.status === 403) throw new SetupAnythingLlmError(`AnythingLLM no aceptó ${API_KEY_VAR} (HTTP ${removed.status}).`, 5);
  if (removed.status !== 200 && removed.status !== 204) throw new SetupAnythingLlmError(`DELETE /v1/system/remove-documents respondió HTTP ${removed.status}.`, 5);
}

export function workspaceDocumentEntries(documents) {
  const out = [];
  for (const doc of Array.isArray(documents) ? documents : []) {
    if (!doc || typeof doc !== "object") continue;
    const location = doc.docpath ?? doc.location ?? doc.path ?? null;
    let metadata = doc.metadata;
    if (typeof metadata === "string") {
      try {
        metadata = JSON.parse(metadata);
      } catch {
        metadata = {};
      }
    }
    if (!metadata || typeof metadata !== "object") metadata = {};
    const source = metadata.docSource ?? doc.docSource ?? null;
    const title = metadata.title ?? doc.title ?? null;
    const url = metadata.url ?? doc.url ?? null;
    const rel = source ?? title ?? url ?? doc.rel ?? null;
    out.push({ location, rel, source, title, url });
  }
  return out;
}

async function fetchWorkspaceSnapshot({ baseUrl, slug, apiKey, fetchFn }) {
  const result = await requestJson(fetchFn, `${baseUrl}/api/v1/workspace/${encodeURIComponent(slug)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (result.status === null) throw new SetupAnythingLlmError(`AnythingLLM no responde en ${baseUrl}.`, 5);
  if (result.status === 401 || result.status === 403) throw new SetupAnythingLlmError(`AnythingLLM no aceptó ${API_KEY_VAR} (HTTP ${result.status}).`, 5);
  if (result.status === 400 || result.status === 404) return { exists: false, documents: [] };
  if (result.status !== 200) throw new SetupAnythingLlmError(`GET /v1/workspace/${slug} respondió HTTP ${result.status}.`, 5);
  const list = workspaceList(result.body);
  if (list.length === 0) return { exists: false, documents: [] };
  const workspace = list.find((w) => w && (w.slug === slug || w.name === slug)) ?? list[0];
  return { exists: true, documents: workspaceDocumentEntries(workspace?.documents) };
}

// --- Hooks de git y estado de sincronización ---

export async function installGitHooks({ root, probe = defaultProbe }) {
  const script = join(here, "..", "..", "commit-changes", "scripts", "install-git-hooks.sh");
  if (!existsSync(script)) return { ok: false, detail: "no se encontró commit-changes/scripts/install-git-hooks.sh." };
  try {
    const result = await probe("bash", [script], { cwd: root });
    if (result?.ok) return { ok: true, detail: null };
    const detail = String(result?.stderr || result?.stdout || result?.message || "").trim().slice(-400);
    return { ok: false, detail: detail || "install-git-hooks.sh salió con error." };
  } catch {
    return { ok: false, detail: "no se pudo ejecutar install-git-hooks.sh." };
  }
}

function readStateFile(dir) {
  const text = readText(join(dir, STATE_FILE));
  if (text === null) return null;
  try {
    const state = JSON.parse(text);
    return state && typeof state === "object" ? state : null;
  } catch {
    return null;
  }
}

function writeStateFile(dir, state) {
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
}

export function lockAlive(path) {
  const pid = Number(String(readText(path) ?? "").trim());
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

function appendSyncLog(dir, line, secret) {
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, LOG_FILE), `${redact(line, secret)}\n`);
}

async function syncRun({ root, env, trigger, fetchFn, exec, dir, existingState, context, retryFailed = false, forceRebuild = false }) {
  if (!env.exists || !env.apiKey) {
    const error = new SetupAnythingLlmError(`Falta ${API_KEY_VAR} en el .env: no se ha sincronizado nada.`, 2);
    error.skip = true;
    throw error;
  }
  if (typeof fetchFn !== "function") throw new SetupAnythingLlmError("Este Node no trae fetch: usa Node 24 o superior.", 1);
  const configured = env.url ? parseAnythingLlmUrl(env.url) : null;
  const baseUrl = configured?.url ?? DEFAULT_URL;
  await checkCollectorAvailable({ baseUrl, apiKey: env.apiKey, fetchFn });
  const slug = await workspaceName({ root, exec });
  context.workspace = slug;

  const snapshot = await fetchWorkspaceSnapshot({ baseUrl, slug, apiKey: env.apiKey, fetchFn });
  // Un workspace recién creado por apply está vacío aunque exista estado local: recarga completa.
  let rebuild = forceRebuild;
  if (!snapshot.exists) {
    await ensureWorkspace({ baseUrl, slug, apiKey: env.apiKey, fetchFn });
    rebuild = true;
  }
  if (rebuild) {
    context.documents = {};
    context.commit = existingState?.commit ?? null;
  }
  const isFailedEntry = (entry) => Boolean(entry && typeof entry === "object" && typeof entry.failed === "string" && entry.failed);
  const stateDocuments = existingState?.documents && typeof existingState.documents === "object" ? existingState.documents : {};
  const previousDocuments = rebuild
    ? Object.fromEntries(Object.entries(stateDocuments).filter(([, entry]) => isFailedEntry(entry)))
    : stateDocuments;
  const existingEntries = rebuild ? [] : snapshot.documents;

  const currentRels = projectDocuments(root);
  const currentHashes = new Map(currentRels.map((rel) => [rel, documentHash(root, rel)]));
  const added = [];
  const updated = [];
  const deleted = [];
  const rejected = new Set();
  for (const rel of currentRels) {
    const previous = previousDocuments[rel];
    if (isFailedEntry(previous)) {
      if (previous.hash !== currentHashes.get(rel) || retryFailed) updated.push(rel);
      continue;
    }
    if (!previous || typeof previous !== "object" || !previous.location) added.push(rel);
    else if (previous.hash !== currentHashes.get(rel)) updated.push(rel);
  }
  for (const rel of Object.keys(previousDocuments)) {
    if (!currentHashes.has(rel)) deleted.push(rel);
  }
  added.sort();
  updated.sort();
  deleted.sort();

  const nextDocuments = {};
  for (const rel of currentRels) {
    const previous = previousDocuments[rel];
    if (isFailedEntry(previous) && previous.hash === currentHashes.get(rel) && !retryFailed) {
      nextDocuments[rel] = { hash: currentHashes.get(rel), failed: previous.failed };
      continue;
    }
    if (previous && typeof previous === "object" && previous.location && !added.includes(rel) && !updated.includes(rel)) {
      nextDocuments[rel] = { hash: currentHashes.get(rel), location: previous.location };
    }
  }

  const entriesByRel = new Map();
  for (const entry of existingEntries) {
    if (!entry.rel) continue;
    if (!entriesByRel.has(entry.rel)) entriesByRel.set(entry.rel, new Set());
    if (entry.location) entriesByRel.get(entry.rel).add(entry.location);
  }

  const deletedLocations = new Set();
  for (const rel of deleted) {
    const previous = previousDocuments[rel];
    if (previous?.location) deletedLocations.add(previous.location);
    for (const location of entriesByRel.get(rel) ?? []) deletedLocations.add(location);
  }
  if (deletedLocations.size) {
    await removeDocumentLocations({ baseUrl, workspace: slug, apiKey: env.apiKey, fetchFn, locations: [...deletedLocations] });
  }

  for (const rel of [...new Set([...added, ...updated])].sort()) {
    const conflicts = new Set();
    const previous = previousDocuments[rel];
    if (previous?.location) conflicts.add(previous.location);
    for (const location of entriesByRel.get(rel) ?? []) conflicts.add(location);
    if (conflicts.size) {
      await removeDocumentLocations({ baseUrl, workspace: slug, apiKey: env.apiKey, fetchFn, locations: [...conflicts] });
    }
    try {
      const location = await uploadDocument({
        baseUrl,
        workspace: slug,
        apiKey: env.apiKey,
        fetchFn,
        rel,
        content: readFileSync(join(root, rel)),
      });
      nextDocuments[rel] = { hash: currentHashes.get(rel), location };
    } catch (e) {
      if (!e?.fileRejected) throw e;
      rejected.add(rel);
      nextDocuments[rel] = { hash: currentHashes.get(rel), failed: e.reason ?? "rechazado" };
    }
  }

  const failedPaths = Object.keys(nextDocuments)
    .filter((rel) => isFailedEntry(nextDocuments[rel]))
    .sort();
  const failed = { count: failedPaths.length, paths: failedPaths };
  const failedSet = new Set(failedPaths);
  // Un fichero rechazado, aunque fuera un reintento, permanece en failed y no cuenta como añadido ni actualizado.
  const doneAdded = added.filter((rel) => !failedSet.has(rel) && !rejected.has(rel));
  const doneUpdated = updated.filter((rel) => !failedSet.has(rel) && !rejected.has(rel));

  const when = new Date().toISOString();
  const commit = await gitText(root, ["rev-parse", "HEAD"], exec);
  const files = { added: doneAdded.length, updated: doneUpdated.length, deleted: deleted.length };
  const paths = { added: doneAdded, updated: doneUpdated, deleted };
  const state = {
    workspace: slug,
    commit,
    updated: when,
    when,
    trigger,
    outcome: "synced",
    files,
    paths,
    failed,
    documents: nextDocuments,
  };
  writeStateFile(dir, state);
  const baseDetail = doneAdded.length || doneUpdated.length || deleted.length
    ? `sincronizado: añadidos ${doneAdded.length}${doneAdded.length ? ` (${doneAdded.join(", ")})` : ""}, actualizados ${doneUpdated.length}${doneUpdated.length ? ` (${doneUpdated.join(", ")})` : ""}, borrados ${deleted.length}${deleted.length ? ` (${deleted.join(", ")})` : ""}`
    : "sincronizado: sin cambios";
  const failedDetail = failedPaths.length ? `, failed ${failedPaths.length} (${failedPaths.join(", ")})` : "";
  appendSyncLog(dir, `${when} ${trigger} ${baseDetail}${failedDetail}`, env.apiKey);
  return {
    when,
    trigger,
    outcome: "synced",
    workspace: slug,
    files,
    paths,
    failed,
    documents: currentRels.length,
    commit,
  };
}

export async function syncAll({
  root,
  env: envInput = null,
  trigger = "manual",
  probe = defaultProbe,
  fetchFn = globalThis.fetch,
  exec = execFile,
  retryFailed = false,
  forceRebuild = false,
} = {}) {
  const dir = await gitDir(root, exec);
  mkdirSync(dir, { recursive: true });
  const lockPath = join(dir, LOCK_FILE);
  const acquire = () => writeFileSync(lockPath, `${process.pid}\n`, { flag: "wx" });
  const skipLocked = () => {
    const when = new Date().toISOString();
    const reason = "otro sync en marcha";
    appendSyncLog(dir, `${when} ${trigger} saltado: ${reason}`, envInput?.apiKey ?? null);
    return { when, trigger, outcome: "skipped", reason };
  };
  try {
    acquire();
  } catch {
    if (lockAlive(lockPath)) return skipLocked();
    rmSync(lockPath, { force: true });
    try {
      acquire();
    } catch {
      return skipLocked();
    }
  }

  const existingState = readStateFile(dir);
  let env = envInput;
  const context = {
    workspace: existingState?.workspace ?? null,
    commit: existingState?.commit ?? null,
    documents: existingState?.documents && typeof existingState.documents === "object" ? existingState.documents : {},
  };
  try {
    if (!env) env = loadEnv(root);
    return await syncRun({ root, env, trigger, fetchFn, exec, dir, existingState, context, retryFailed, forceRebuild });
  } catch (e) {
    const when = new Date().toISOString();
    const outcome = e?.skip ? "skipped" : "failed";
    const reason = redact(String(e?.message ?? e), env?.apiKey ?? null);
    const state = {
      workspace: context.workspace,
      commit: context.commit,
      updated: existingState?.updated ?? null,
      when,
      trigger,
      outcome,
      reason,
      documents: context.documents,
    };
    writeStateFile(dir, state);
    appendSyncLog(dir, `${when} ${trigger} ${outcome === "skipped" ? "saltado" : "fallido"}: ${reason}`, env?.apiKey ?? null);
    return { when, trigger, outcome, reason, workspace: context.workspace };
  } finally {
    rmSync(lockPath, { force: true });
  }
}

export async function resetAll({ root, env: envInput = null, fetchFn = globalThis.fetch, exec = execFile } = {}) {
  const env = envInput ?? loadEnv(root);
  if (!env.exists || !env.apiKey) {
    throw new SetupAnythingLlmError(`Falta ${API_KEY_VAR} en el .env: no se ha eliminado el workspace ni el estado.`, 2);
  }
  if (typeof fetchFn !== "function") throw new SetupAnythingLlmError("Este Node no trae fetch: usa Node 24 o superior.", 1);
  const configured = env.url ? parseAnythingLlmUrl(env.url) : null;
  const baseUrl = configured?.url ?? DEFAULT_URL;
  const slug = await workspaceName({ root, exec });
  const result = await requestJson(fetchFn, `${baseUrl}/api/v1/workspace/${encodeURIComponent(slug)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${env.apiKey}` },
  });
  if (result.status === null) {
    throw new SetupAnythingLlmError(`No se pudo contactar con ${baseUrl}: se conserva el estado local para reintentar.`, 5);
  }
  if (result.status === 401 || result.status === 403) {
    throw new SetupAnythingLlmError(`AnythingLLM no aceptó ${API_KEY_VAR} (HTTP ${result.status}): se conserva el estado local para reintentar.`, 5);
  }
  let workspaceResult;
  if (result.status === 200 || result.status === 204) workspaceResult = "deleted";
  else if (result.status === 400 || result.status === 404) workspaceResult = "missing";
  else {
    throw new SetupAnythingLlmError(`DELETE /v1/workspace/${slug} respondió HTTP ${result.status}: se conserva el estado local para reintentar.`, 5);
  }
  const dir = await gitDir(root, exec);
  const statePath = join(dir, STATE_FILE);
  const hadState = existsSync(statePath);
  if (hadState) rmSync(statePath, { force: true });
  return {
    workspace: { name: slug, slug, result: workspaceResult },
    state: { file: STATE_FILE, result: hadState ? "removed" : "missing" },
  };
}

// --- detect ---

export async function detectAll({ root, env, probe = defaultProbe, fetchFn = globalThis.fetch, exec = execFile }) {
  const envFile = {
    exists: env.exists,
    apiKeyInEnv: Boolean(env.apiKey),
    urlInEnv: Boolean(env.url),
    envInGitignore: await envInGitignore(root, exec),
  };
  let urlInfo = null;
  let urlError = null;
  if (env.url) {
    try {
      urlInfo = parseAnythingLlmUrl(env.url);
    } catch (e) {
      urlError = e.message;
    }
  }
  if (urlError) envFile.urlError = urlError;

  const port = urlInfo?.port ?? DEFAULT_PORT;
  const baseUrl = urlForPort(port);
  const docker = await dockerState(probe);
  const container = docker.daemon.ok
    ? await containerState(probe)
    : { name: CONTAINER_NAME, exists: false, running: false, status: null, image: null, port: null, detail: "No se ha podido consultar Docker." };
  const portInfo = await portInfoFor({ port, container, probe });
  const slug = await workspaceName({ root, exec });

  let auth = { checked: false, ok: false, status: null, detail: null };
  let system = { checked: false, ok: false, status: null, detail: null };
  const workspace = { name: slug, slug, exists: null, checked: false, detail: null };

  if (!env.apiKey) {
    auth.detail = `Falta ${API_KEY_VAR} en el .env: no se ha comprobado GET /v1/auth.`;
  } else if (urlError) {
    auth.detail = "ANYTHINGLLM_URL no es válida: no se ha consultado la API.";
  } else if (portInfo.occupied && !portInfo.ours) {
    auth.detail = `El puerto ${port} lo ocupa otro servicio (${portInfo.owner ?? "desconocido"}): no se consulta su API.`;
  } else if (typeof fetchFn !== "function") {
    auth.detail = "Este Node no trae fetch: usa Node 24 o superior.";
  } else {
    const headers = { Authorization: `Bearer ${env.apiKey}` };
    const r = await requestJson(fetchFn, `${baseUrl}/api/v1/auth`, { headers });
    auth.checked = true;
    auth.status = r.status;
    if (r.status === null) {
      auth.detail = `AnythingLLM no responde en ${baseUrl}.`;
    } else if (r.status === 200 && r.body?.authenticated !== false) {
      auth.ok = true;
    } else if (r.status === 401 || r.status === 403) {
      auth.detail = `AnythingLLM no aceptó ${API_KEY_VAR} (HTTP ${r.status}).`;
    } else {
      auth.detail = `GET /v1/auth respondió HTTP ${r.status}.`;
    }
    if (auth.ok) {
      const sys = await requestJson(fetchFn, `${baseUrl}/api/v1/system`, { headers });
      system.checked = true;
      system.status = sys.status;
      system.ok = sys.status === 200;
      if (!system.ok) system.detail = sys.status === null ? `AnythingLLM no responde en ${baseUrl}.` : `GET /v1/system respondió HTTP ${sys.status}.`;
      const found = await requestJson(fetchFn, `${baseUrl}/api/v1/workspace/${encodeURIComponent(slug)}`, { headers });
      workspace.checked = true;
      if (found.status === 200) {
        const existing = workspaceList(found.body).find((w) => w && (w.slug === slug || w.name === slug)) ?? null;
        workspace.exists = Boolean(existing);
        if (!existing) workspace.detail = `El workspace ${slug} no existe todavía.`;
      } else if (found.status === 404) {
        workspace.exists = false;
        workspace.detail = `El workspace ${slug} no existe todavía.`;
      } else if (found.status === null) {
        workspace.detail = `AnythingLLM no responde en ${baseUrl}.`;
      } else {
        workspace.detail = `GET /v1/workspace/${slug} respondió HTTP ${found.status}.`;
      }
    }
  }

  const last = await readSyncState(root, exec);
  const failedCount = last && last.documents && typeof last.documents === "object"
    ? Object.values(last.documents).filter((entry) => entry && typeof entry === "object" && typeof entry.failed === "string" && entry.failed).length
    : 0;
  return {
    docker,
    container,
    port: portInfo,
    envFile,
    auth,
    system,
    workspace,
    sync: { last, failed: failedCount },
  };
}

// --- apply ---

export async function applyAll({
  root,
  env,
  probe = defaultProbe,
  fetchFn = globalThis.fetch,
  exec = execFile,
  platform = process.platform,
  timeoutMs = API_TIMEOUT_MS,
  sleep,
}) {
  const configured = env.url ? parseAnythingLlmUrl(env.url) : null;
  const docker = await dockerState(probe);
  if (!docker.daemon.ok) throw new SetupAnythingLlmError(`${docker.daemon.detail} No se ha tocado nada.`, 3);

  const slug = await workspaceName({ root, exec });
  const configuredPort = configured?.port ?? null;
  const preferredPort = configuredPort ?? DEFAULT_PORT;
  const initialContainer = await containerState(probe);
  const picked = await resolveApplyPort({ preferredPort, container: initialContainer, probe });
  const container = await ensureContainer({ port: picked.port, probe, recreate: picked.recreate, platform });
  const actualPort = container.port ?? picked.port;
  const url = urlForPort(actualPort);
  // La URL se escribe siempre: el .env dice dónde está el AnythingLLM del proyecto.
  const envUrl = writeEnvUrl(root, url);
  const urlChanged = envUrl.result !== "unchanged";
  const envExample = writeEnvExample(root);
  // El aviso de clave ausente usa el .env efectivo tras escribir la URL, que puede acabar de crearse.
  const effectiveEnv = envUrl.result === "unchanged" ? env : loadEnv(root);

  const warnings = [];
  if ((await envInGitignore(root, exec)) === false) {
    warnings.push(".env no está en .gitignore: añádelo antes de que nada suba al repositorio.");
  }
  if (!effectiveEnv.exists || !effectiveEnv.apiKey) {
    const missing = !effectiveEnv.exists
      ? `Falta .env en la raíz del proyecto: crea .env con ${API_KEY_VAR}=… a mano.`
      : `Falta ${API_KEY_VAR} en el .env: genera una clave en AnythingLLM, escríbela en .env y repite apply.`;
    throw new SetupAnythingLlmError([missing, ...warnings, "El contenedor ya está preparado; no se ha creado el workspace."].join(" "), 2);
  }
  if (typeof fetchFn !== "function") throw new SetupAnythingLlmError("Este Node no trae fetch: usa Node 24 o superior.", 1);

  const auth = await waitForAnything({ baseUrl: url, apiKey: effectiveEnv.apiKey, fetchFn, timeoutMs, ...(sleep ? { sleep } : {}) });
  if (!auth.ok) {
    if (auth.status === 401 || auth.status === 403) {
      throw new SetupAnythingLlmError(
        `AnythingLLM no aceptó ${API_KEY_VAR} (HTTP ${auth.status}). Genera una clave nueva en AnythingLLM, actualízala en .env y repite apply.`,
        5,
      );
    }
    throw new SetupAnythingLlmError(`AnythingLLM no respondió en ${url} a tiempo (GET /v1/auth).`, 5);
  }
  const workspace = await ensureWorkspace({ baseUrl: url, slug, apiKey: effectiveEnv.apiKey, fetchFn });
  const hooks = await installGitHooks({ root, probe });
  if (!hooks.ok) warnings.push(`No se instalaron los hooks de git: ${hooks.detail}`);
  const collector = await waitForAcceptedFileTypes({
    baseUrl: url,
    apiKey: effectiveEnv.apiKey,
    fetchFn,
    timeoutMs,
    ...(sleep ? { sleep } : {}),
  });
  let sync;
  if (!collector.ok) {
    const detail = collector.status === null ? "sin respuesta" : `HTTP ${collector.status}`;
    const reason = `AnythingLLM no respondió 200 en GET /v1/document/accepted-file-types (${detail}).`;
    warnings.push(`${reason} No se ha iniciado la carga inicial; repite apply cuando el collector esté disponible.`);
    sync = { outcome: "skipped", reason, workspace: slug };
  } else {
    // effectiveEnv se lee tras escribir la URL: su .url ya es la URL real del contenedor.
    const syncEnv = effectiveEnv;
    sync = await syncAll({ root, env: syncEnv, trigger: "apply", probe, fetchFn, exec, retryFailed: true, forceRebuild: workspace.result === "created" });
    if (sync.outcome !== "synced") warnings.push(`La carga inicial no se completó: ${sync.reason ?? sync.outcome}.`);
  }
  return {
    container,
    url: { port: actualPort, url, changed: urlChanged, envFile: envUrl },
    envExample,
    workspace,
    auth: { ok: true },
    hooks,
    sync,
    warnings,
  };
}

// --- Entrada ---

// Ninguna salida ni error lleva el valor de la clave.
export function redact(text, secret) {
  return secret ? String(text).split(secret).join("****") : String(text);
}

export async function run(argv, { probe = defaultProbe, fetchFn = globalThis.fetch, exec = execFile, platform = process.platform, timeoutMs, sleep } = {}) {
  const opts = parseArgs(argv);
  if (!COMMANDS.includes(opts.command)) throw new SetupAnythingLlmError(USAGE, 2);
  const root = await resolveRoot(opts);
  const env = loadEnv(root);
  try {
    if (opts.command === "detect") return JSON.stringify(await detectAll({ root, env, probe, fetchFn, exec }), null, 2);
    if (opts.command === "sync") {
      const out = await syncAll({ root, env, trigger: opts.trigger, probe, fetchFn, exec });
      return JSON.stringify(out, null, 2);
    }
    if (opts.command === "reset") {
      const out = await resetAll({ root, env, fetchFn, exec });
      return JSON.stringify(out, null, 2);
    }
    const out = await applyAll({ root, env, probe, fetchFn, exec, platform, timeoutMs, sleep });
    return JSON.stringify(out, null, 2);
  } catch (e) {
    const message = redact(e?.message ?? String(e), env.apiKey);
    if (e instanceof SetupAnythingLlmError) {
      e.message = message;
      throw e;
    }
    throw new SetupAnythingLlmError(message, 1);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  run(process.argv.slice(2))
    .then((out) => console.log(out))
    .catch((e) => {
      console.error(e.message);
      process.exit(e instanceof SetupAnythingLlmError ? e.code : 1);
    });
}
