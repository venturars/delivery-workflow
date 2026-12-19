#!/usr/bin/env node
import { execFile as execFileCb } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFile = promisify(execFileCb);

const here = dirname(fileURLToPath(import.meta.url));
export const ASSETS_DIR = join(here, "..", "assets");

export class SetupSonarQubeError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

export const MARK = "setup-sonarqube";
export const SONAR_TOKEN_VAR = "SONAR_TOKEN";
export const PROPERTIES_REL = "sonar-project.properties";
export const COMPOSE_REL = "docker-compose.sonarqube.yml";
export const SERVER_URL = "http://localhost:9000";
export const SCANNER_SERVER_URL = "http://sonarqube:9000";
export const SCANNERWORK_DIR = ".scannerwork";
export const SCANNERWORK_IGNORE_REL = ".scannerwork/.gitignore";
export const START_CMD = `docker compose -f ${COMPOSE_REL} up -d`;
export const SCAN_CMD = `docker compose -f ${COMPOSE_REL} run --rm sonar-scanner`;
export const NODE_COVERAGE_CMD =
  "mkdir -p coverage && node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info";
export const COMMANDS = ["detect", "apply", "reset", "analyze", "gate"];
const TIMEOUT_MS = 10000;
export const GATE_DEFAULT_TIMEOUT_SEC = 300;
export const GATE_MAX_TIMEOUT_SEC = 300;
const GATE_POLL_MS = 500;

const LABEL = { python: "Python", node: "Node" };

// Esqueleto de tests por ecosistema: destino (relativo al proyecto) y plantilla (relativa a assets/).
export const SKELETON = {
  python: [
    { rel: "tests/conftest.py", src: "tests/python/conftest.py" },
    { rel: "tests/test_ejemplo.py", src: "tests/python/test_ejemplo.py" },
  ],
  node: [
    { rel: "tests/fixtures/ejemplo.mjs", src: "tests/node/fixtures/ejemplo.mjs" },
    { rel: "tests/ejemplo.test.mjs", src: "tests/node/ejemplo.test.mjs" },
  ],
};
const SKELETON_RELS = new Set(Object.values(SKELETON).flat().map((f) => f.rel));

// Tests de la persona por ecosistema, y directorios generados que el scanner no debe leer.
const TEST_RE = { python: /(^|\/)test_[^/]*\.py$/, node: /\.test\.(?:mjs|js)$/ };
const ECOSYSTEM_EXCLUSIONS = {
  python: [".venv/**", "venv/**", "**/__pycache__/**", "build/**", "dist/**"],
  node: ["node_modules/**", "coverage/**", "dist/**", "build/**"],
};

const MARKER_RE = /^(?:#|\/\/) setup-sonarqube sha256=([0-9a-f]{64})$/;

// --- Marca de hash ---

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

// La marca es un comentario de la primera línea: «//» en .mjs, «#» en el resto (yml, properties, py).
const commentPrefix = (name) => (name.endsWith(".mjs") ? "//" : "#");

export function marker(body, name = "x.yml") {
  return `${commentPrefix(name)} ${MARK} sha256=${sha256(body)}`;
}

// Separa la marca (primera línea) del resto. {hash, rest} o null si no hay marca.
function splitMarker(text) {
  const nl = text.indexOf("\n");
  if (nl === -1) return null;
  const m = MARKER_RE.exec(text.slice(0, nl).replace(/\r$/, ""));
  return m ? { hash: m[1], rest: text.slice(nl + 1) } : null;
}

// Rellena los marcadores {{CLAVE}} y antepone la marca con el hash del resto.
// Un marcador con valor vacío quita la línea entera que lo contiene (p. ej. sonar.tests sin tests, o COVERAGE_LINES sin ecosistema).
export function render(template, values, name = "x.yml") {
  let body = template;
  for (const [key, value] of Object.entries(values)) {
    if (value === null || value === undefined) continue;
    const text = String(value);
    if (text === "") body = body.replace(new RegExp(`^[^\\n]*\\{\\{${key}\\}\\}[^\\n]*(?:\\n|$)`, "m"), "");
    else body = body.split(`{{${key}}}`).join(text);
  }
  return `${marker(body, name)}\n${body}`;
}

// ausente; igual (marca válida y hash que coincide: la escribió la skill y nadie la tocó); editado (sin marca o con hash roto).
export function fileState(text) {
  if (text === null) return "ausente";
  const parts = splitMarker(text);
  return parts && sha256(parts.rest) === parts.hash ? "igual" : "editado";
}

// --- Argumentos ---

export const USAGE = [
  "Uso: setup-sonarqube.mjs <detect|apply|reset|analyze|gate> [opciones]",
  "  detect   Ecosistema, ficheros y su estado, SONAR_TOKEN en el .env, Docker y servidor local (JSON). No escribe.",
  "  apply    Escribe el compose, sonar-project.properties y, si no hay tests, el esqueleto. Pide --project-key.",
  "  reset    Quita lo que escribió apply con la marca intacta; los editados se conservan. No hace commit.",
  "  analyze  Valida token, servidor y proyecto, y lanza el scanner por compose. Sale con 6 si falla.",
  "  gate     Analiza la copia y devuelve en JSON los problemas abiertos en las líneas añadidas de la PR. Pide --base y --head; sale con 1 si hay graves.",
  "Opciones: --project-key CLAVE  --root RUTA  --base SHA  --head SHA  --timeout SEGUNDOS",
].join("\n");

const RETIRED = new Map([
  ["--host-url", "SonarQube es solo local: no hay URL que elegir."],
  ["--organization", "SonarCloud está fuera de esta skill."],
  ["--via", "las vías docker, npx y cli están retiradas: el análisis va solo por compose."],
  ["--base", "no hay workflow de GitHub Actions que dependa de una rama base."],
  ["--skip-snapshot", "no hay vías locales que omitir."],
]);

function parseTimeout(value) {
  if (!/^\d+$/.test(value)) {
    throw new SetupSonarQubeError(`--timeout necesita un número entero de segundos entre 1 y ${GATE_MAX_TIMEOUT_SEC}.`, 2);
  }
  const seconds = Number(value);
  if (seconds < 1 || seconds > GATE_MAX_TIMEOUT_SEC) {
    throw new SetupSonarQubeError(`--timeout debe estar entre 1 y ${GATE_MAX_TIMEOUT_SEC} segundos.`, 2);
  }
  return seconds;
}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { command, root: null, projectKey: null };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--root" || a === "--project-key") {
      const value = rest[i + 1];
      if (value === undefined || value === "" || value.startsWith("--")) throw new SetupSonarQubeError(`${a} necesita un valor.`, 2);
      i++;
      if (a === "--root") opts.root = value;
      else opts.projectKey = value;
    } else if (a === "--base" && command === "gate") {
      const value = rest[i + 1];
      if (value === undefined || value === "" || value.startsWith("--")) throw new SetupSonarQubeError(`${a} necesita un valor.`, 2);
      i++;
      opts.base = value;
    } else if (a === "--head" && command === "gate") {
      const value = rest[i + 1];
      if (value === undefined || value === "" || value.startsWith("--")) throw new SetupSonarQubeError(`${a} necesita un valor.`, 2);
      i++;
      opts.head = value;
    } else if (a === "--timeout" && command === "gate") {
      const value = rest[i + 1];
      if (value === undefined || value === "" || value.startsWith("--")) throw new SetupSonarQubeError(`${a} necesita un valor.`, 2);
      i++;
      opts.timeout = parseTimeout(value);
    } else if (RETIRED.has(a)) {
      throw new SetupSonarQubeError(`${a} está retirada: ${RETIRED.get(a)} No se ha escrito nada.`, 2);
    } else {
      throw new SetupSonarQubeError(`Argumento desconocido: ${a}\n${USAGE}`, 2);
    }
  }
  if (command === "gate") {
    if (!opts.base) throw new SetupSonarQubeError("Falta --base: el commit base de la pull request.", 2);
    if (!opts.head) throw new SetupSonarQubeError("Falta --head: el commit revisado de la pull request.", 2);
    if (opts.timeout === undefined) opts.timeout = GATE_DEFAULT_TIMEOUT_SEC;
  }
  return opts;
}

// --- .env ---

export function parseEnv(text) {
  const values = {};
  for (const raw of String(text).replace(/\r/g, "").split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (!m) continue;
    const value = m[2].trim();
    const quoted = /^(["'])(.*?)\1(?:\s+#.*)?$/.exec(value);
    const plain = quoted ? quoted[2] : value.replace(/(?:^|\s+)#.*$/, "").trim();
    if (plain !== "") values[m[1]] = plain;
  }
  return values;
}

// Estado de SONAR_TOKEN en el texto de un .env: set (con valor), empty (clave vacía) o absent (sin clave).
export function envTokenState(text) {
  let state = "absent";
  for (const raw of String(text ?? "").replace(/\r/g, "").split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (!m || m[1] !== SONAR_TOKEN_VAR) continue;
    const value = m[2].trim();
    const quoted = /^(["'])(.*?)\1(?:\s+#.*)?$/.exec(value);
    const plain = quoted ? quoted[2] : value.replace(/(?:^|\s+)#.*$/, "").trim();
    if (plain !== "") return "set";
    state = "empty";
  }
  return state;
}

// Lee solo SONAR_TOKEN y nunca lo imprime.
export function loadEnv(root) {
  const path = join(root, ".env");
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { exists: false, sonarToken: null, sonarTokenState: "absent" };
    throw e;
  }
  return { exists: true, sonarToken: parseEnv(text)[SONAR_TOKEN_VAR] ?? null, sonarTokenState: envTokenState(text) };
}

// Añade SONAR_TOKEN= vacío al final si la clave falta; conserva el resto y nunca escribe un valor.
export function upsertEnvToken(text) {
  const current = text === null || text === undefined ? "" : String(text);
  if (text !== null && text !== undefined && envTokenState(current) !== "absent") return current;
  const prefix = current === "" || current.endsWith("\n") ? current : `${current}\n`;
  return `${prefix}# ${MARK}\n${SONAR_TOKEN_VAR}=\n`;
}

// Documenta SONAR_TOKEN comentado en .env.example sin valor; conserva el texto si ya lo menciona.
export function ensureEnvExample(text) {
  const current = text === null || text === undefined ? null : String(text);
  if (current !== null && current.includes(SONAR_TOKEN_VAR)) return current;
  const base = current === null ? "# Copia este fichero como `.env`.\n" : current;
  const prefix = base === "" || base.endsWith("\n") ? base : `${base}\n`;
  return `${prefix}# SonarQube local: genera el token en My Account -> Security y pégalo en tu .env como valor de ${SONAR_TOKEN_VAR}. Este fichero versionado no lleva valor.\n# ${SONAR_TOKEN_VAR}=\n`;
}

// --- Validaciones ---

// SonarQube admite letras, números y «_ . : -», empezando por letra o número.
export function validateProjectKey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value)) {
    throw new SetupSonarQubeError(`«${value}» no vale para sonar.projectKey: usa letras, números y «_ . : -», empezando por letra o número.`, 2);
  }
  return value;
}

// --- Ficheros ---

function readIfExists(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

function listRelative(dir, prefix) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const rel = `${prefix}/${e.name}`;
    if (e.isDirectory()) out.push(...listRelative(join(dir, e.name), rel));
    else out.push(rel);
  }
  return out;
}

// Tests de la persona: los de tests/ que no son el esqueleto de la skill.
export function hasUserTests(root, ecosystem) {
  return listRelative(join(root, "tests"), "tests")
    .filter((f) => !SKELETON_RELS.has(f))
    .some((f) => TEST_RE[ecosystem].test(f));
}

// python si hay pyproject.toml, setup.py o requirements*.txt; node si hay package.json; si no, otro.
export function detectEcosystems(root) {
  let names;
  try {
    names = readdirSync(root);
  } catch {
    names = [];
  }
  const found = [];
  if (names.some((n) => n === "pyproject.toml" || n === "setup.py" || /^requirements.*\.txt$/.test(n))) found.push("python");
  if (names.includes("package.json")) found.push("node");
  return found.length ? found : ["otro"];
}

// Valores de render de sonar-project.properties.
export function propertiesValues({ root, ecosystems, projectKey }) {
  const sources = existsSync(join(root, "src")) ? "src" : ".";
  const tests = existsSync(join(root, "tests")) || ecosystems.some((e) => e !== "otro") ? "tests" : "";
  const exclusions = [".env", ".scannerwork/**", ...ecosystems.flatMap((e) => ECOSYSTEM_EXCLUSIONS[e] ?? [])];
  if (sources === "." && tests) exclusions.push("tests/**");
  const coverage = [];
  if (ecosystems.includes("python")) coverage.push("sonar.python.coverage.reportPaths=coverage.xml");
  if (ecosystems.includes("node")) coverage.push("sonar.javascript.lcov.reportPaths=coverage/lcov.info");
  return {
    SNAPSHOT_HEADER: snapshotHeader({ ecosystems, sources }),
    PROJECT_KEY: projectKey,
    SOURCES: sources,
    TESTS: tests,
    EXCLUSIONS: [...new Set(exclusions)].join(","),
    COVERAGE_LINES: coverage.join("\n"),
  };
}

// Cabecera del properties: comandos repetibles, sin rutas del paquete ni token.
export function snapshotHeader({ ecosystems, sources }) {
  const lines = [
    `# Análisis local: \`${SCAN_CMD}\`, con el servidor arriba. SONAR_TOKEN va en el .env o en el entorno, nunca aquí.`,
    `# Servidor: \`${START_CMD}\`. No necesita token.`,
  ];
  if (ecosystems.includes("python")) lines.push(`# Cobertura Python (pytest-cov), antes del análisis: \`pytest --cov=${sources} --cov-report=xml:coverage.xml\``);
  if (ecosystems.includes("node")) lines.push(`# Cobertura Node, antes del análisis: \`${NODE_COVERAGE_CMD}\``);
  if (ecosystems.includes("otro")) lines.push("# Sin ecosistema soportado: los tests y la cobertura quedan manuales.");
  return lines.join("\n");
}

// Escribe un fichero renderizado. Devuelve su resultado: creado, igual, actualizado o conservado.
function writeOne({ root, rel, source, values = {} }) {
  const rendered = render(readFileSync(source, "utf8"), values, basename(rel));
  const target = join(root, rel);
  const existing = readIfExists(target);
  const state = fileState(existing);
  let result;
  if (state === "editado") result = "conservado";
  else if (state === "igual" && existing === rendered) result = "igual";
  else result = state === "ausente" ? "creado" : "actualizado";
  if (result === "creado" || result === "actualizado") {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, rendered);
  }
  return { path: rel, result };
}

// Pre-crea .scannerwork/ con un .gitignore interno gestionado (* y marca de la skill).
export function ensureScannerwork(root) {
  const rendered = render("*\n", {}, ".gitignore");
  const target = join(root, SCANNERWORK_IGNORE_REL);
  const existing = readIfExists(target);
  const state = fileState(existing);
  let result;
  if (state === "editado") result = "conservado";
  else if (state === "igual" && existing === rendered) result = "igual";
  else result = state === "ausente" ? "creado" : "actualizado";
  if (result === "creado" || result === "actualizado") {
    mkdirSync(join(root, SCANNERWORK_DIR), { recursive: true });
    writeFileSync(target, rendered);
  }
  return { path: SCANNERWORK_IGNORE_REL, result };
}

// Quita un fichero con la marca íntegra; los editados o sin marca se conservan con aviso.
function removeOne(root, rel) {
  const target = join(root, rel);
  const state = fileState(readIfExists(target));
  if (state === "ausente") return { path: rel, result: "ausente" };
  if (state === "editado") return { path: rel, result: "conservado" };
  unlinkSync(target);
  return { path: rel, result: "quitado" };
}

// --- Entorno y herramientas ---

// probe(cmd, args) -> {ok, stdout, stderr, missing}; nunca lanza.
export async function defaultProbe(cmd, args, { cwd } = {}) {
  try {
    const { stdout, stderr } = await execFile(cmd, args, { cwd, maxBuffer: 2 * 1024 * 1024 });
    return { ok: true, stdout: String(stdout), stderr: String(stderr), missing: false };
  } catch (e) {
    return { ok: false, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? ""), message: String(e.message ?? ""), missing: e.code === "ENOENT" };
  }
}

// Estado de Docker: el daemon responde (docker info) y docker compose está disponible.
export async function dockerState(probe = defaultProbe) {
  const daemon = await probe("docker", ["info"]);
  const compose = await probe("docker", ["compose", "version"]);
  return {
    daemon: {
      ok: daemon.ok,
      motivo: daemon.ok ? null : daemon.missing ? "Docker no está instalado." : "El daemon de Docker no responde: arranca Docker Desktop o el servicio de Docker.",
    },
    compose: {
      ok: compose.ok,
      motivo: compose.ok ? null : "docker compose no está disponible: instala el plugin de Compose v2.",
    },
  };
}

// .env ignorado por git: true, false, o null si no hay repositorio git o no se puede comprobar.
export async function envInGitignore(root, exec = execFile) {
  try {
    await exec("git", ["check-ignore", "--quiet", ".env"], { cwd: root });
    return true;
  } catch (e) {
    return e.code === 1 ? false : null;
  }
}

// GET a la API del servidor local. Devuelve {status, body} o {status: null} si no hay red.
async function getJson(fetchFn, url, headers = {}) {
  let response;
  try {
    response = await fetchFn(url, { method: "GET", headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { status: null, body: null };
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    // sin cuerpo JSON
  }
  return { status: response.status, body };
}

// Dueño del puerto 9000: managed (compose de este proyecto), other-compose, foreign, none o unknown.
// Consulta docker ps/inspect; tolera que el daemon o la inspección no respondan.
export async function serverOwnership({ root, probe = defaultProbe, httpResponds = false } = {}) {
  let inspectable = false;
  let containers = [];
  let ps;
  try {
    ps = await probe("docker", ["ps", "--filter", "publish=9000", "-q"]);
  } catch {
    ps = { ok: false };
  }
  if (ps?.ok) {
    const ids = String(ps.stdout ?? "").split(/\s+/).filter(Boolean);
    if (ids.length === 0) {
      inspectable = true;
    } else {
      let inspect;
      try {
        inspect = await probe("docker", ["inspect", ...ids]);
      } catch {
        inspect = { ok: false };
      }
      if (inspect?.ok) {
        try {
          const parsed = JSON.parse(String(inspect.stdout ?? ""));
          const list = Array.isArray(parsed) ? parsed : [parsed];
          if (list.every((c) => c && typeof c === "object")) {
            inspectable = true;
            containers = list.map((c) => {
              const labels = c?.Config?.Labels ?? c?.Labels ?? {};
              return {
                project: labels["com.docker.compose.project"] ?? null,
                workingDir: labels["com.docker.compose.project.working_dir"] ?? null,
                service: labels["com.docker.compose.service"] ?? null,
              };
            });
          }
        } catch {
          inspectable = false;
        }
      }
    }
  }
  if (!inspectable) {
    if (httpResponds) return { owner: "unknown", detail: "No se pudo comprobar con Docker qué contenedor publica el 9000: estado desconocido." };
    return { owner: "none", detail: null };
  }
  const rootResolved = resolve(String(root ?? "."));
  const isManaged = (c) => Boolean(c.workingDir) && Boolean(c.service) && c.service === "sonarqube" && resolve(c.workingDir) === rootResolved;
  if (containers.some(isManaged)) return { owner: "managed", detail: null };
  const other = containers.find((c) => c.project || c.workingDir);
  if (other) {
    const name = other.project ? ` (proyecto «${other.project}»)` : "";
    return { owner: "other-compose", detail: `El 9000 lo publica un contenedor de otro compose${name}: no es el servidor de este proyecto.` };
  }
  if (containers.length > 0) return { owner: "foreign", detail: "El 9000 lo publica un contenedor sin etiquetas de compose: es un servicio ajeno." };
  if (httpResponds) return { owner: "foreign", detail: "El 9000 responde sin un contenedor que lo explique: es un servicio ajeno." };
  return { owner: "none", detail: null };
}

// Servidor local: /api/system/status con estado UP. No arranca nada.
export async function serverState({ url = SERVER_URL, root, probe = defaultProbe, fetchFn = globalThis.fetch } = {}) {
  if (typeof fetchFn !== "function") {
    const ownership = await serverOwnership({ root, probe, httpResponds: false });
    return { url, up: false, owner: ownership.owner, motivo: "Este Node no trae fetch: usa Node 24 o superior." };
  }
  const r = await getJson(fetchFn, `${url}/api/system/status`);
  const responded = r.status !== null;
  const ownership = await serverOwnership({ root, probe, httpResponds: responded });
  if (r.status === null) return { url, up: false, owner: ownership.owner, motivo: `No responde en ${url}: arráncalo con \`${START_CMD}\`.` };
  if (r.status === 200 && r.body?.status === "UP") {
    if (ownership.owner === "managed") return { url, up: true, owner: "managed", motivo: null };
    if (ownership.owner === "other-compose" || ownership.owner === "foreign") {
      return { url, up: true, owner: ownership.owner, motivo: `${ownership.detail} El 9000 responde un SonarQube que no es el de este proyecto: el token y el proyecto de este proyecto no están ahí.` };
    }
    return { url, up: true, owner: ownership.owner, motivo: "El 9000 responde, pero no se pudo comprobar con Docker qué contenedor lo publica (estado desconocido)." };
  }
  return { url, up: false, owner: ownership.owner, motivo: `${url} responde, pero no está UP (estado ${String(r.body?.status ?? r.status)}).` };
}

// Pares clave=valor de un .properties (sin comentarios).
export function parseProperties(text) {
  const values = {};
  for (const raw of String(text).replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    values[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return values;
}

// --- detect ---

function testsState(root, ecosystems) {
  const rels = ecosystems.flatMap((e) => (SKELETON[e] ?? []).map((f) => f.rel));
  if (rels.length === 0) return "ausente";
  const states = rels.map((rel) => fileState(readIfExists(join(root, rel))));
  if (states.every((s) => s === "igual")) return "igual";
  if (states.some((s) => s === "editado")) return "editado";
  return "ausente";
}

export async function detectAll({ root, env, probe = defaultProbe, fetchFn = globalThis.fetch }) {
  const ecosystems = detectEcosystems(root);
  const envInfo = env && env.sonarTokenState !== undefined ? env : loadEnv(root);
  const sonarTokenState = envInfo.sonarTokenState ?? (envInfo.sonarToken !== null ? "set" : "absent");
  const sonarTokenDetail = sonarTokenState === "empty" ? `Pega el token generado en SonarQube como valor de ${SONAR_TOKEN_VAR}= en el .env.` : null;
  return {
    ecosystems,
    files: {
      properties: fileState(readIfExists(join(root, PROPERTIES_REL))),
      compose: fileState(readIfExists(join(root, COMPOSE_REL))),
      tests: testsState(root, ecosystems),
    },
    testsPresent: { python: hasUserTests(root, "python"), node: hasUserTests(root, "node") },
    envFile: {
      exists: envInfo.exists,
      sonarTokenInEnv: sonarTokenState === "set",
      sonarTokenState,
      sonarTokenDetail,
      envInGitignore: await envInGitignore(root),
    },
    docker: await dockerState(probe),
    server: await serverState({ url: SERVER_URL, root, probe, fetchFn }),
  };
}

// --- apply ---

export async function applyAll({ root, opts, env, processEnv = process.env, assetsDir = ASSETS_DIR }) {
  if (!opts.projectKey) throw new SetupSonarQubeError("Falta --project-key: la clave del proyecto en el SonarQube local. No se ha escrito nada.", 2);
  const projectKey = validateProjectKey(opts.projectKey);
  const ecosystems = detectEcosystems(root);

  const files = [
    writeOne({ root, rel: COMPOSE_REL, source: join(assetsDir, COMPOSE_REL) }),
    writeOne({ root, rel: PROPERTIES_REL, source: join(assetsDir, PROPERTIES_REL), values: propertiesValues({ root, ecosystems, projectKey }) }),
  ];
  const omitidos = [];
  for (const eco of ecosystems) {
    if (!SKELETON[eco]) continue;
    if (hasUserTests(root, eco)) {
      omitidos.push({ ecosistema: eco, motivo: `ya hay tests de ${LABEL[eco]} fuera del esqueleto: no se crea nada` });
      continue;
    }
    for (const f of SKELETON[eco]) files.push(writeOne({ root, rel: f.rel, source: join(assetsDir, f.src) }));
  }
  files.push(ensureScannerwork(root));

  // .env y .env.example: la clave vacía o comentada, nunca un valor del token.
  const envPath = join(root, ".env");
  const envText = readIfExists(envPath);
  let envResult;
  if (envText === null) envResult = "creado";
  else if (envTokenState(envText) === "absent") envResult = "actualizado";
  else envResult = "igual";
  if (envResult !== "igual") writeFileSync(envPath, upsertEnvToken(envText));
  const sonarTokenState = envTokenState(readIfExists(envPath));

  const examplePath = join(root, ".env.example");
  const exampleText = readIfExists(examplePath);
  const nextExample = ensureEnvExample(exampleText);
  let exampleResult;
  if (exampleText === null) exampleResult = "creado";
  else if (nextExample === exampleText) exampleResult = "igual";
  else exampleResult = "actualizado";
  if (exampleResult !== "igual") writeFileSync(examplePath, nextExample);

  const warnings = files.filter((f) => f.result === "conservado").map((f) => `${f.path} está editado o sin la marca de la skill: se conserva.`);
  if (ecosystems.includes("otro")) warnings.push("Ecosistema no soportado: la configuración de tests y de cobertura queda manual.");
  if (sonarTokenState !== "set" && !processEnv[SONAR_TOKEN_VAR]) {
    warnings.push(`${SONAR_TOKEN_VAR} está vacío en el .env: pega el token generado en SonarQube (My Account → Security) como valor de ${SONAR_TOKEN_VAR}= para analyze.`);
  }
  if ((await envInGitignore(root)) === false) {
    warnings.push(".env no está en .gitignore: añádelo antes de que nada suba al repositorio.");
  }
  const primeros_pasos = [
    `Arranca el servidor con \`${START_CMD}\`. En una instancia nueva, el primer login es con usuario \`admin\` y contraseña \`admin\`, y SonarQube pide cambiar la contraseña de forma forzada; la instancia local escucha en 127.0.0.1.`,
    `Entra en My Account → Security y genera un token (cualquiera de los tres tipos vale para el scanner; el User token es el recomendado). Pégalo como valor de \`${SONAR_TOKEN_VAR}=\` en el \`.env\` del proyecto; no lo pases por el chat.`,
    `Crea el proyecto en Projects → Create project con la clave exacta \`${projectKey}\`, la misma de \`sonar.projectKey\`: \`analyze\` no lo crea y sale con código 6 si no existe.`,
  ];
  return {
    ecosystems,
    projectKey,
    files,
    omitidos,
    env: { path: ".env", result: envResult, sonarTokenState },
    envExample: { path: ".env.example", result: exampleResult },
    siguiente: `Arranca el servidor con \`${START_CMD}\`, genera el token en tu SonarQube local, añádelo al .env como ${SONAR_TOKEN_VAR} y lanza analyze.`,
    primeros_pasos,
    warnings,
  };
}

// --- reset ---

export function resetAll({ root }) {
  const rels = [COMPOSE_REL, PROPERTIES_REL, ...Object.values(SKELETON).flat().map((f) => f.rel)];
  const files = rels.map((rel) => removeOne(root, rel));
  const quitados = files.filter((f) => f.result === "quitado").map((f) => f.path);
  // Solo se quita una carpeta de tests si esta sesión quitó algo dentro y queda vacía.
  const dirs = [];
  for (const dir of ["tests/fixtures", "tests"]) {
    if (!quitados.some((p) => p.startsWith(`${dir}/`))) continue;
    try {
      rmdirSync(join(root, dir));
      dirs.push({ path: `${dir}/`, result: "quitado" });
    } catch {
      // aún tiene contenido ajeno: se conserva
    }
  }
  const warnings = files.filter((f) => f.result === "conservado").map((f) => `${f.path} está editado o sin la marca de la skill: se conserva.`);

  // .scannerwork/: solo se quita si contiene el .gitignore íntegro de la skill (o está vacía).
  const scannerwork = join(root, SCANNERWORK_DIR);
  let entries = null;
  try {
    entries = readdirSync(scannerwork);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (entries === null) {
    dirs.push({ path: `${SCANNERWORK_DIR}/`, result: "ausente" });
  } else {
    const ignorePath = join(scannerwork, ".gitignore");
    const ignoreState = fileState(readIfExists(ignorePath));
    const onlyIgnore = entries.length === 0 || (entries.length === 1 && entries[0] === ".gitignore");
    if (onlyIgnore && (entries.length === 0 || ignoreState === "igual")) {
      if (ignoreState === "igual") unlinkSync(ignorePath);
      rmdirSync(scannerwork);
      dirs.push({ path: `${SCANNERWORK_DIR}/`, result: "quitado" });
    } else {
      dirs.push({ path: `${SCANNERWORK_DIR}/`, result: "conservado" });
      warnings.push(`${SCANNERWORK_DIR}/ tiene contenido del scanner o un .gitignore editado o sin marca: se conserva.`);
    }
  }
  return { files, dirs, warnings };
}

// --- analyze ---

// Motivo fijo según el error del scanner: nunca se repite el stdout completo ni el token.
function scanFailure(e) {
  const text = `${e?.stderr ?? ""}\n${e?.message ?? ""}`;
  if (/\b401\b|not authorized|unauthorized|authentication/i.test(text)) return "SonarQube rechazó el token o no autoriza a analizar este proyecto.";
  if (/\b404\b|not found|does not exist/i.test(text)) return "El projectKey no existe en el servidor: revisa sonar.projectKey.";
  if (/ENOTFOUND|ECONNREFUSED|getaddrinfo|network|timed? ?out|ConnectException|Failed to connect|can not be reached|UnknownHostException/i.test(text)) return "El scanner no llegó al servidor: revisa la red y que el servidor esté arriba.";
  return "El scanner falló.";
}

const tail = (text, size = 400) => String(text ?? "").trim().slice(-size);

// Ninguna salida lleva el valor del token.
const redact = (text, token) => (token ? String(text).split(token).join("****") : String(text));

// Lanza el comando del scanner. Nunca instala nada.
export function localExec(cmd, args, { env, cwd } = {}) {
  return new Promise((resolvePromise, reject) => {
    execFileCb(cmd, args, { env: { ...process.env, ...env }, cwd, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) return resolvePromise({ stdout, stderr });
      const err = new Error(String(error.message ?? ""));
      err.stdout = String(stdout ?? "");
      err.stderr = String(stderr ?? "");
      reject(err);
    });
  });
}

// Validación compartida por analyze y gate: token, properties, servidor, token válido, proyecto y Docker.
// Lanza SetupSonarQubeError con el código de analyze; gate la convierte en Sonar no disponible.
export async function validateSonar({ root, env = { exists: false, sonarToken: null, sonarTokenState: "absent" }, processEnv = process.env, probe = defaultProbe, fetchFn = globalThis.fetch }) {
  // 1. Token: del entorno o del .env. Sin él no se llama a la API.
  const processToken = processEnv[SONAR_TOKEN_VAR];
  const hasProcessToken = typeof processToken === "string" ? processToken.length > 0 : Boolean(processToken);
  const tokenState = env.sonarTokenState ?? (env.sonarToken ? "set" : "absent");
  const token = hasProcessToken ? processToken : env.sonarToken;
  if (!token) {
    if (tokenState === "empty") {
      throw new SetupSonarQubeError(`${SONAR_TOKEN_VAR} está vacío en el .env: pega el token generado en SonarQube como valor de ${SONAR_TOKEN_VAR}= y repite. No se ha llamado a SonarQube.`, 2);
    }
    throw new SetupSonarQubeError(`Falta ${SONAR_TOKEN_VAR} en el entorno o en el .env. No se ha llamado a SonarQube.`, 2);
  }

  // 2. sonar-project.properties con sonar.projectKey.
  const properties = readIfExists(join(root, PROPERTIES_REL));
  if (properties === null) throw new SetupSonarQubeError(`Falta ${PROPERTIES_REL} en la raíz: lanza apply antes de analyze.`, 2);
  const projectKey = parseProperties(properties)["sonar.projectKey"];
  if (!projectKey) throw new SetupSonarQubeError(`${PROPERTIES_REL} no declara sonar.projectKey.`, 2);

  if (typeof fetchFn !== "function") throw new SetupSonarQubeError("Este Node no trae fetch: usa Node 24 o superior.", 1);

  // 3. Servidor local arriba y gestionado por este proyecto (no uno ajeno en el 9000).
  const server = await serverState({ url: SERVER_URL, root, probe, fetchFn });
  if (!server.up) throw new SetupSonarQubeError(`${server.motivo} No se ha subido nada.`, 6);
  if (server.owner === "other-compose" || server.owner === "foreign") {
    throw new SetupSonarQubeError(`${server.motivo} No se ha subido nada.`, 6);
  }
  if (server.owner === "unknown") {
    const docker = await dockerState(probe);
    const motivo = !docker.daemon.ok ? docker.daemon.motivo : !docker.compose.ok ? docker.compose.motivo : server.motivo;
    throw new SetupSonarQubeError(`${motivo} No se ha subido nada.`, 6);
  }

  // 4. Token válido.
  const auth = { Authorization: `Bearer ${token}` };
  const me = await getJson(fetchFn, `${SERVER_URL}/api/authentication/validate`, auth);
  if (me.status === null) throw new SetupSonarQubeError(`No se pudo contactar con ${SERVER_URL}. No se ha subido nada.`, 6);
  if (me.status !== 200 || me.body?.valid !== true) {
    throw new SetupSonarQubeError(`SonarQube rechazó el token (HTTP ${me.status}): genera uno nuevo, actualiza el .env y repite analyze. No se ha subido nada.`, 6);
  }

  // 5. El proyecto existe y lo ve el token.
  const found = await getJson(fetchFn, `${SERVER_URL}/api/projects/search?projects=${encodeURIComponent(projectKey)}`, auth);
  if (found.status === null) throw new SetupSonarQubeError(`No se pudo contactar con ${SERVER_URL}. No se ha subido nada.`, 6);
  if (found.status !== 200) throw new SetupSonarQubeError(`El token no puede consultar los proyectos (HTTP ${found.status}). No se ha subido nada.`, 6);
  if (!(found.body?.components ?? []).some((c) => c.key === projectKey)) {
    throw new SetupSonarQubeError(`El proyecto «${projectKey}» no existe en el servidor o el token no lo ve: revisa sonar.projectKey. No se ha subido nada.`, 6);
  }

  // 6. Docker con daemon y compose disponibles.
  const docker = await dockerState(probe);
  if (!docker.daemon.ok) throw new SetupSonarQubeError(`${docker.daemon.motivo} No se ha lanzado el scanner.`, 6);
  if (!docker.compose.ok) throw new SetupSonarQubeError(`${docker.compose.motivo} No se ha lanzado el scanner.`, 6);
  return { token, projectKey, auth };
}

export async function analyzeAll({ root, env = { exists: false, sonarToken: null }, processEnv = process.env, probe = defaultProbe, exec = localExec, fetchFn = globalThis.fetch }) {
  const { token, projectKey } = await validateSonar({ root, env, processEnv, probe, fetchFn });
  try {
    await exec("docker", ["compose", "-f", COMPOSE_REL, "run", "--rm", "sonar-scanner"], { env: { [SONAR_TOKEN_VAR]: token }, cwd: root });
  } catch (e) {
    throw new SetupSonarQubeError(`${scanFailure(e)}\n${redact(tail(e.stderr || e.message), token)}\nLo escrito por apply queda en pie.`, 6);
  }
  return { ok: true, projectKey, serverUrl: SERVER_URL, nota: "Análisis enviado al SonarQube local." };
}

// --- gate ---

// Rango de líneas añadidas por cada fichero del diff unificado. Devuelve { added, renames }:
// added: ruta nueva -> Set de líneas añadidas; renames: ruta vieja -> ruta nueva.
function parseDiffAdded(diffText) {
  const added = new Map();
  const renames = new Map();
  let current = null;

  const flush = () => {
    if (!current) return;
    if (current.newPath && !current.deleted) {
      let lines = added.get(current.newPath);
      if (!lines) {
        lines = new Set();
        added.set(current.newPath, lines);
      }
      for (const n of current.lines) lines.add(n);
    }
    if (current.oldPath && current.newPath && !current.deleted && current.oldPath !== current.newPath) {
      renames.set(current.oldPath, current.newPath);
    }
    current = null;
  };

  for (const line of String(diffText ?? "").split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      flush();
      current = { oldPath: null, newPath: null, deleted: false, lines: new Set() };
      continue;
    }
    if (!current) continue;
    if (line.startsWith("deleted file mode ")) {
      current.deleted = true;
      continue;
    }
    if (line.startsWith("rename from ")) {
      current.oldPath = cleanDiffPath(line.slice("rename from ".length), null);
      continue;
    }
    if (line.startsWith("rename to ")) {
      current.newPath = cleanDiffPath(line.slice("rename to ".length), null);
      continue;
    }
    if (line.startsWith("--- ")) {
      const raw = line.slice("--- ".length).trim();
      current.oldPath = raw === "/dev/null" ? null : cleanDiffPath(raw, "a");
      continue;
    }
    if (line.startsWith("+++ ")) {
      const raw = line.slice("+++ ".length).trim();
      if (raw === "/dev/null") current.newPath = null;
      else current.newPath = cleanDiffPath(raw, "b");
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && current.newPath && !current.deleted) {
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      for (let i = 0; i < count; i++) current.lines.add(start + i);
    }
  }
  flush();
  return { added, renames };
}

function unquoteGitPath(text) {
  const inner = text.slice(1, -1);
  return inner.replace(/\\([0-7]{3}|.)/g, (_, esc) => {
    if (/^[0-7]{3}$/.test(esc)) return String.fromCharCode(parseInt(esc, 8));
    if (esc === "n") return "\n";
    if (esc === "t") return "\t";
    if (esc === "r") return "\r";
    return esc;
  });
}

function cleanDiffPath(raw, prefix) {
  let s = String(raw ?? "").trim();
  if (s.startsWith('"') && s.endsWith('"')) s = unquoteGitPath(s);
  if (prefix && s.startsWith(`${prefix}/`)) s = s.slice(prefix.length + 1);
  while (s.startsWith("./")) s = s.slice(2);
  return s;
}

// Líneas añadidas por fichero en un diff `--unified=0`: { ruta: [líneas ordenadas] }.
export function getAddedLines(diffText) {
  const { added } = parseDiffAdded(diffText);
  const out = {};
  for (const [file, lines] of added) out[file] = [...lines].sort((a, b) => a - b);
  return out;
}

// Severidad efectiva de un problema: la antigua o, si solo trae impactos, la más alta de ellos.
function issueSeverity(issue) {
  const direct = typeof issue.severity === "string" ? issue.severity.trim().toUpperCase() : "";
  if (direct) return direct;
  if (!Array.isArray(issue.impacts) || issue.impacts.length === 0) return "";
  const rank = { HIGH: 3, MEDIUM: 2, LOW: 1, INFO: 0 };
  let best = "";
  for (const impact of issue.impacts) {
    const s = typeof impact?.severity === "string" ? impact.severity.trim().toUpperCase() : "";
    if ((rank[s] ?? -1) > (rank[best] ?? -1)) best = s;
  }
  return best;
}

const isBlockingSeverity = (severity) => severity === "BLOCKER" || severity === "CRITICAL" || severity === "HIGH";
const normalizeIssuePath = (path) => {
  let p = String(path ?? "");
  while (p.startsWith("./")) p = p.slice(2);
  return p;
};

export async function gateAll({ root, opts, env = { exists: false, sonarToken: null }, processEnv = process.env, probe = defaultProbe, exec = localExec, fetchFn = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(), pollMs = GATE_POLL_MS }) {
  const unavailable = (motivo) => ({ available: false, motivo });

  // 1. SonarQube local activado: compose y properties presentes, aunque estén editados.
  const propertiesState = fileState(readIfExists(join(root, PROPERTIES_REL)));
  const composeState = fileState(readIfExists(join(root, COMPOSE_REL)));
  if (propertiesState === "ausente" || composeState === "ausente") {
    return unavailable(`SonarQube local no está activado en este proyecto: ${PROPERTIES_REL} y ${COMPOSE_REL} deben existir. Lanza apply.`);
  }

  // 2. La copia de trabajo está en el commit revisado.
  let localHead;
  try {
    const out = await exec("git", ["rev-parse", "HEAD"], { cwd: root });
    localHead = String(out?.stdout ?? "").trim().toLowerCase();
  } catch (e) {
    return unavailable(`No se pudo leer HEAD del repositorio: ${redact(tail(e?.stderr || e?.message), env?.sonarToken)}`);
  }
  const expectedHead = String(opts.head ?? "").trim().toLowerCase();
  if (!localHead || !(localHead === expectedHead || (expectedHead.length >= 7 && localHead.startsWith(expectedHead)))) {
    return unavailable(`La copia no está en el commit de la PR: HEAD es ${localHead || "desconocido"} y se esperaba ${expectedHead}.`);
  }

  // 3. Validaciones compartidas con analyze.
  let preflight;
  try {
    preflight = await validateSonar({ root, env, processEnv, probe, fetchFn });
  } catch (e) {
    if (e instanceof SetupSonarQubeError) return unavailable(redact(e.message, env?.sonarToken));
    throw e;
  }
  const { token, projectKey, auth } = preflight;

  // 4. Scanner por compose, con el token solo en el entorno. Se retira el informe anterior para no leer uno viejo.
  const reportPath = join(root, ".scannerwork", "report-task.txt");
  try {
    unlinkSync(reportPath);
  } catch (e) {
    if (e.code !== "ENOENT") return unavailable(`No se pudo limpiar el informe anterior del scanner: ${e.code ?? e.message}`);
  }
  try {
    await exec("docker", ["compose", "-f", COMPOSE_REL, "run", "--rm", "sonar-scanner"], { env: { [SONAR_TOKEN_VAR]: token }, cwd: root });
  } catch (e) {
    const detail = redact(tail(e?.stderr || e?.message), token);
    return unavailable(`${scanFailure(e)}${detail ? `\n${detail}` : ""}`);
  }

  // 5. ceTaskId del informe del scanner.
  const reportText = readIfExists(reportPath);
  if (reportText === null) return unavailable("El scanner no dejó .scannerwork/report-task.txt: no se puede seguir el procesamiento del análisis.");
  const ceTaskId = parseProperties(reportText).ceTaskId;
  if (!ceTaskId) return unavailable("El informe del scanner no trae ceTaskId en .scannerwork/report-task.txt.");

  // 6. Espera al SUCCESS del análisis, con timeout.
  const timeoutSec = Number.isFinite(opts.timeout) ? opts.timeout : GATE_DEFAULT_TIMEOUT_SEC;
  const deadline = now() + timeoutSec * 1000;
  const taskUrl = `${SERVER_URL}/api/ce/task?id=${encodeURIComponent(ceTaskId)}`;
  for (;;) {
    const r = await getJson(fetchFn, taskUrl, auth);
    if (r.status !== 200 || !r.body || typeof r.body !== "object" || !r.body.task || typeof r.body.task !== "object") {
      return unavailable("La API de SonarQube devolvió una respuesta inválida al consultar el estado del análisis.");
    }
    const status = String(r.body.task.status ?? "").trim().toUpperCase();
    if (status === "SUCCESS") break;
    if (status === "FAILED" || status === "CANCELED" || status === "CANCELLED") {
      return unavailable(`SonarQube no procesó el informe: el análisis quedó en estado ${status}.`);
    }
    if (status !== "PENDING" && status !== "IN_PROGRESS") {
      return unavailable(`La API de SonarQube devolvió un estado desconocido para el análisis: «${status || "vacío"}».`);
    }
    if (now() >= deadline) return unavailable(`Tiempo agotado esperando a que SonarQube procese el informe (${timeoutSec} s).`);
    await sleep(pollMs);
  }

  // 7. Diff de la PR y problemas abiertos en líneas añadidas.
  let diffText;
  try {
    const out = await exec("git", ["diff", "--unified=0", `${opts.base}...${opts.head}`], { cwd: root });
    diffText = String(out?.stdout ?? "");
  } catch (e) {
    return unavailable(`No se pudo obtener el diff de la PR: ${redact(tail(e?.stderr || e?.message), token)}`);
  }
  const { added, renames } = parseDiffAdded(diffText);
  const addedPaths = [...added].filter(([, lines]) => lines.size > 0).map(([file]) => file);
  if (addedPaths.length === 0) return { available: true, blocking: [], other: [] };

  const issues = [];
  const seen = new Set();
  const ISSUES_BATCH_SIZE = 50;
  const ISSUES_MAX_BATCH_TOTAL = 10000;
  for (let offset = 0; offset < addedPaths.length; offset += ISSUES_BATCH_SIZE) {
    const components = addedPaths.slice(offset, offset + ISSUES_BATCH_SIZE).map((file) => `${projectKey}:${file}`);
    let page = 1;
    let fetched = 0;
    let total = null;
    for (;;) {
      const url = `${SERVER_URL}/api/issues/search?components=${encodeURIComponent(components.join(","))}&resolved=false&ps=500&p=${page}`;
      const r = await getJson(fetchFn, url, auth);
      if (r.status !== 200 || !r.body || typeof r.body !== "object" || !Array.isArray(r.body.issues)) {
        return unavailable("La API de SonarQube devolvió una respuesta inválida al consultar los problemas.");
      }
      const pageIssues = r.body.issues;
      const reportedRaw = r.body.total ?? r.body.paging?.total;
      if (reportedRaw !== undefined && reportedRaw !== null && Number.isFinite(Number(reportedRaw))) total = Number(reportedRaw);
      if (total !== null && total > ISSUES_MAX_BATCH_TOTAL) {
        return unavailable("demasiados problemas abiertos en los ficheros de la PR para consultarlos");
      }
      for (const issue of pageIssues) {
        fetched++;
        if (!issue || typeof issue !== "object") return unavailable("La API de SonarQube devolvió un problema inválido.");
        const key = issue.key ?? issue.id;
        if (key !== undefined && key !== null) {
          if (seen.has(key)) continue;
          seen.add(key);
        }
        issues.push(issue);
      }
      if (pageIssues.length === 0) break;
      if (total !== null) {
        if (fetched >= total) break;
      } else {
        if (fetched > ISSUES_MAX_BATCH_TOTAL) {
          return unavailable("demasiados problemas abiertos en los ficheros de la PR para consultarlos");
        }
        if (pageIssues.length < 500) break;
        if (fetched >= ISSUES_MAX_BATCH_TOTAL) {
          return unavailable("demasiados problemas abiertos en los ficheros de la PR para consultarlos");
        }
      }
      page++;
    }
  }

  // 8. Filtro por fichero y línea añadida, y clasificación.
  const blocking = [];
  const other = [];
  for (const issue of issues) {
    if (issue.resolved === true || issue.resolution || issue.status === "CLOSED" || issue.status === "RESOLVED") continue;
    const component = typeof issue.component === "string" ? issue.component : "";
    let file = normalizeIssuePath(component.startsWith(`${projectKey}:`) ? component.slice(projectKey.length + 1) : component);
    if (!file || file === projectKey) continue;
    if (!added.has(file) && renames.has(file)) file = renames.get(file);
    const lines = added.get(file);
    const line = Number(issue.line);
    if (!lines || !Number.isInteger(line) || !lines.has(line)) continue;
    const severity = issueSeverity(issue);
    const finding = { file, line, rule: String(issue.rule ?? ""), message: String(issue.message ?? "") };
    if (isBlockingSeverity(severity)) blocking.push(finding);
    else other.push(finding);
  }
  return { available: true, blocking, other };
}

// --- Entrada ---

async function resolveRoot(opts) {
  if (opts.root) return resolve(opts.root);
  try {
    const { stdout } = await execFile("git", ["rev-parse", "--show-toplevel"], { cwd: process.cwd() });
    return stdout.trim() || process.cwd();
  } catch {
    return process.cwd();
  }
}

export async function run(argv, { exec = localExec, probe = defaultProbe, fetchFn = globalThis.fetch, processEnv = process.env, sleep, now } = {}) {
  const opts = parseArgs(argv);
  if (!COMMANDS.includes(opts.command)) throw new SetupSonarQubeError(USAGE, 2);
  const root = await resolveRoot(opts);
  const env = loadEnv(root);
  let out;
  if (opts.command === "detect") out = await detectAll({ root, env, probe, fetchFn });
  else if (opts.command === "apply") out = await applyAll({ root, opts, env, processEnv });
  else if (opts.command === "reset") out = resetAll({ root });
  else if (opts.command === "gate") out = await gateAll({ root, opts, env, processEnv, probe, exec, fetchFn, sleep, now });
  else out = await analyzeAll({ root, env, processEnv, probe, exec, fetchFn });
  return JSON.stringify(out, null, 2);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  run(process.argv.slice(2))
    .then((out) => {
      console.log(out);
      if (process.argv[2] === "gate") {
        const result = JSON.parse(out);
        if (result.available && Array.isArray(result.blocking) && result.blocking.length > 0) process.exitCode = 1;
      }
    })
    .catch((e) => {
      console.error(e.message);
      process.exit(e instanceof SetupSonarQubeError ? e.code : 1);
    });
}
