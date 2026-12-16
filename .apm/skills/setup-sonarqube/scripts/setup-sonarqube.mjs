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
export const START_CMD = `docker compose -f ${COMPOSE_REL} up -d`;
export const SCAN_CMD = `docker compose -f ${COMPOSE_REL} run --rm sonar-scanner`;
export const NODE_COVERAGE_CMD =
  "mkdir -p coverage && node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info";
export const COMMANDS = ["detect", "apply", "reset", "analyze"];
const TIMEOUT_MS = 10000;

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
  "Uso: setup-sonarqube.mjs <detect|apply|reset|analyze> [opciones]",
  "  detect   Ecosistema, ficheros y su estado, SONAR_TOKEN en el .env, Docker y servidor local (JSON). No escribe.",
  "  apply    Escribe el compose, sonar-project.properties y, si no hay tests, el esqueleto. Pide --project-key.",
  "  reset    Quita lo que escribió apply con la marca intacta; los editados se conservan. No hace commit.",
  "  analyze  Valida token, servidor y proyecto, y lanza el scanner por compose. Sale con 6 si falla.",
  "Opciones: --project-key CLAVE  --root RUTA",
].join("\n");

const RETIRED = new Map([
  ["--host-url", "SonarQube es solo local: no hay URL que elegir."],
  ["--organization", "SonarCloud está fuera de esta skill."],
  ["--via", "las vías docker, npx y cli están retiradas: el análisis va solo por compose."],
  ["--base", "no hay workflow de GitHub Actions que dependa de una rama base."],
  ["--skip-snapshot", "no hay vías locales que omitir."],
]);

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
    } else if (RETIRED.has(a)) {
      throw new SetupSonarQubeError(`${a} está retirada: ${RETIRED.get(a)} No se ha escrito nada.`, 2);
    } else {
      throw new SetupSonarQubeError(`Argumento desconocido: ${a}\n${USAGE}`, 2);
    }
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
    const plain = quoted ? quoted[2] : value.replace(/\s+#.*$/, "").trim();
    if (plain !== "") values[m[1]] = plain;
  }
  return values;
}

// Lee solo SONAR_TOKEN y nunca lo imprime.
export function loadEnv(root) {
  const path = join(root, ".env");
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { exists: false, sonarToken: null };
    throw e;
  }
  return { exists: true, sonarToken: parseEnv(text)[SONAR_TOKEN_VAR] ?? null };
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

// Servidor local: /api/system/status con estado UP. No arranca nada.
export async function serverState(fetchFn = globalThis.fetch) {
  const url = SERVER_URL;
  if (typeof fetchFn !== "function") return { url, up: false, motivo: "Este Node no trae fetch: usa Node 24 o superior." };
  const r = await getJson(fetchFn, `${url}/api/system/status`);
  if (r.status === null) return { url, up: false, motivo: `No responde en ${url}: arráncalo con \`${START_CMD}\`.` };
  if (r.status === 200 && r.body?.status === "UP") return { url, up: true, motivo: null };
  return { url, up: false, motivo: `${url} responde, pero no está UP (estado ${String(r.body?.status ?? r.status)}).` };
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
  return {
    ecosystems,
    files: {
      properties: fileState(readIfExists(join(root, PROPERTIES_REL))),
      compose: fileState(readIfExists(join(root, COMPOSE_REL))),
      tests: testsState(root, ecosystems),
    },
    testsPresent: { python: hasUserTests(root, "python"), node: hasUserTests(root, "node") },
    envFile: { exists: env.exists, sonarTokenInEnv: env.sonarToken !== null, envInGitignore: await envInGitignore(root) },
    docker: await dockerState(probe),
    server: await serverState(fetchFn),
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

  const warnings = files.filter((f) => f.result === "conservado").map((f) => `${f.path} está editado o sin la marca de la skill: se conserva.`);
  if (ecosystems.includes("otro")) warnings.push("Ecosistema no soportado: la configuración de tests y de cobertura queda manual.");
  if (!env.sonarToken && !processEnv[SONAR_TOKEN_VAR]) {
    warnings.push(`Falta ${SONAR_TOKEN_VAR} en el .env: hace falta para analyze. Genera el token en tu SonarQube local y añádelo al .env.`);
  }
  if (env.exists && (await envInGitignore(root)) === false) {
    warnings.push(".env no está en .gitignore: añádelo antes de que nada suba al repositorio.");
  }
  return {
    ecosystems,
    projectKey,
    files,
    omitidos,
    siguiente: `Arranca el servidor con \`${START_CMD}\`, genera el token en tu SonarQube local, añádelo al .env como ${SONAR_TOKEN_VAR} y lanza analyze.`,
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
  return { files, dirs, warnings };
}

// --- analyze ---

// Motivo fijo según el error del scanner: nunca se repite el stdout completo ni el token.
function scanFailure(e) {
  const text = `${e?.stderr ?? ""}\n${e?.message ?? ""}`;
  if (/\b401\b|not authorized|unauthorized|authentication/i.test(text)) return "SonarQube rechazó el token o no autoriza a analizar este proyecto.";
  if (/\b404\b|not found|does not exist/i.test(text)) return "El projectKey no existe en el servidor: revisa sonar.projectKey.";
  if (/ENOTFOUND|ECONNREFUSED|getaddrinfo|network|timed? ?out/i.test(text)) return "El scanner no llegó al servidor: revisa la red y que el servidor esté arriba.";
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

export async function analyzeAll({ root, env, processEnv = process.env, probe = defaultProbe, exec = localExec, fetchFn = globalThis.fetch }) {
  // 1. Token: del entorno o del .env. Sin él no se llama a la API.
  const token = processEnv[SONAR_TOKEN_VAR] || env.sonarToken;
  if (!token) throw new SetupSonarQubeError(`Falta ${SONAR_TOKEN_VAR} en el entorno o en el .env. No se ha llamado a SonarQube.`, 2);

  // 2. sonar-project.properties con sonar.projectKey.
  const properties = readIfExists(join(root, PROPERTIES_REL));
  if (properties === null) throw new SetupSonarQubeError(`Falta ${PROPERTIES_REL} en la raíz: lanza apply antes de analyze.`, 2);
  const projectKey = parseProperties(properties)["sonar.projectKey"];
  if (!projectKey) throw new SetupSonarQubeError(`${PROPERTIES_REL} no declara sonar.projectKey.`, 2);

  if (typeof fetchFn !== "function") throw new SetupSonarQubeError("Este Node no trae fetch: usa Node 24 o superior.", 1);

  // 3. Servidor local arriba.
  const server = await serverState(fetchFn);
  if (!server.up) throw new SetupSonarQubeError(`${server.motivo} No se ha subido nada.`, 6);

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

  // 6. Scanner por compose, con el token en el entorno y nunca como argumento.
  const docker = await dockerState(probe);
  if (!docker.daemon.ok) throw new SetupSonarQubeError(`${docker.daemon.motivo} No se ha lanzado el scanner.`, 6);
  if (!docker.compose.ok) throw new SetupSonarQubeError(`${docker.compose.motivo} No se ha lanzado el scanner.`, 6);
  try {
    await exec("docker", ["compose", "-f", COMPOSE_REL, "run", "--rm", "sonar-scanner"], { env: { [SONAR_TOKEN_VAR]: token }, cwd: root });
  } catch (e) {
    throw new SetupSonarQubeError(`${scanFailure(e)}\n${redact(tail(e.stderr || e.message), token)}\nLo escrito por apply queda en pie.`, 6);
  }
  return { ok: true, projectKey, serverUrl: SERVER_URL, nota: "Análisis enviado al SonarQube local." };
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

export async function run(argv, { exec = localExec, probe = defaultProbe, fetchFn = globalThis.fetch, processEnv = process.env } = {}) {
  const opts = parseArgs(argv);
  if (!COMMANDS.includes(opts.command)) throw new SetupSonarQubeError(USAGE, 2);
  const root = await resolveRoot(opts);
  const env = loadEnv(root);
  let out;
  if (opts.command === "detect") out = await detectAll({ root, env, probe, fetchFn });
  else if (opts.command === "apply") out = await applyAll({ root, opts, env, processEnv });
  else if (opts.command === "reset") out = resetAll({ root });
  else out = await analyzeAll({ root, env, processEnv, probe, exec, fetchFn });
  return JSON.stringify(out, null, 2);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  run(process.argv.slice(2))
    .then((out) => {
      console.log(out);
    })
    .catch((e) => {
      console.error(e.message);
      process.exit(e instanceof SetupSonarQubeError ? e.code : 1);
    });
}
