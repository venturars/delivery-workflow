// Tests de la skill setup-sonarqube (solo local): probe falso, fetch falso, scanner falso y binarios falsos en PATH.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ASSETS_DIR,
  COMPOSE_REL,
  PROPERTIES_REL,
  SCAN_CMD,
  SERVER_URL,
  SetupSonarQubeError,
  SONAR_TOKEN_VAR,
  START_CMD,
  detectEcosystems,
  fileState,
  loadEnv,
  marker,
  parseArgs,
  parseEnv,
  parseProperties,
  render,
  run,
  snapshotHeader,
  validateProjectKey,
} from "../.apm/skills/setup-sonarqube/scripts/setup-sonarqube.mjs";

const SKILL = new URL("../.apm/skills/setup-sonarqube/", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, SKILL), "utf8");
const SCRIPT = read("scripts/setup-sonarqube.mjs");
const walk = (root) => readdirSync(root, { recursive: true }).filter((f) => !String(f).startsWith(".git")).sort();
const byPath = (files) => Object.fromEntries(files.map((f) => [f.path, f.result ?? f.state]));
const hasPython = (() => {
  const r = spawnSync("python3", ["-m", "pytest", "--version"], { encoding: "utf8" });
  return r.status === 0;
})();

const TOKEN = "sqp-token-de-sonar-MUY-secreto-456";
const KEY = "acme_app";

// Proyecto desechable con git (sin remoto) y, opcionalmente, un .env y ficheros extra.
function project({ env, files = {}, gitignore = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ssq-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  if (env !== undefined) writeFileSync(join(root, ".env"), env);
  if (gitignore !== null) writeFileSync(join(root, ".gitignore"), gitignore);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}

const PY = { "pyproject.toml": '[project]\nname = "app"\n' };
const NODE = { "package.json": '{"name":"app","type":"module"}\n' };

// probe doble: docker info (daemon) y docker compose version.
function fakeProbe({ daemon = true, compose = true, missing = false } = {}) {
  const calls = [];
  const fn = async (cmd, args = []) => {
    calls.push([cmd, ...args].join(" "));
    if (cmd !== "docker") throw new Error(`binario inesperado: ${cmd}`);
    if (args[0] === "info") return daemon ? { ok: true, stdout: "Server Version: 27\n", stderr: "" } : { ok: false, stdout: "", stderr: "", missing, message: "daemon" };
    if (args[0] === "compose") return compose ? { ok: true, stdout: "Docker Compose v2\n", stderr: "" } : { ok: false, stdout: "", stderr: "", message: "no compose" };
    throw new Error(`llamada inesperada: ${args.join(" ")}`);
  };
  return { fn, calls };
}

// fetch doble: responde las tres rutas de la API local y registra cada llamada.
function fakeFetch({ up = true, valid = true, visible = true, down = false, status = "UP" } = {}) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({ url, auth: opts?.headers?.Authorization ?? null });
    if (down) throw new TypeError("fetch failed");
    if (url.endsWith("/api/system/status")) return { status: up ? 200 : 503, json: async () => ({ id: "x", version: "10.6.0", status: up ? status : "STARTING" }) };
    if (url.includes("/api/authentication/validate")) return valid ? { status: 200, json: async () => ({ valid: true }) } : { status: 401, json: async () => ({ errors: [] }) };
    if (url.includes("/api/projects/search")) return { status: 200, json: async () => ({ components: visible ? [{ key: KEY }] : [] }) };
    throw new Error(`URL inesperada: ${url}`);
  };
  return { fn, calls };
}

// Scanner doble: registra cmd, args, entorno y cwd; puede fallar.
function fakeScan({ fail = null } = {}) {
  const runs = [];
  const exec = async (cmd, args, opts = {}) => {
    runs.push({ cmd, args, env: opts.env, cwd: opts.cwd });
    if (fail) {
      const e = new Error(fail.message);
      e.stderr = fail.stderr ?? "";
      e.stdout = "";
      throw e;
    }
    return { stdout: "ok", stderr: "" };
  };
  return { exec, runs };
}

const apply = (root, extra = [], opts = {}) => run(["apply", "--root", root, "--project-key", KEY, ...extra], { processEnv: {}, ...opts });
const expectCode = (code, re) => (e) => e instanceof SetupSonarQubeError && e.code === code && (re === undefined || re.test(e.message));

// --- Unitarios: marca, argumentos, .env, validaciones ---

test("marker y fileState: marca de la primera línea con el hash del resto", () => {
  const out = render("key: {{PROJECT_KEY}}\nlibre: {{OTRO}}\n", { PROJECT_KEY: KEY }, "sonar-project.properties");
  const [first, ...rest] = out.split("\n");
  assert.equal(first, marker(rest.join("\n"), "sonar-project.properties"));
  assert.match(first, /^# setup-sonarqube sha256=[0-9a-f]{64}$/);
  assert.match(marker("x", "x.mjs"), /^\/\/ setup-sonarqube sha256=/);
  assert.equal(fileState(null), "ausente");
  assert.equal(fileState(out), "igual");
  assert.equal(fileState("x: main\n"), "editado", "sin marca");
  assert.equal(fileState(out.replace(KEY, "otra")), "editado", "hash roto por edición");
  assert.equal(fileState(out.replace(/sha256=[0-9a-f]/, "sha256=z")), "editado", "marca rota");
  assert.equal(fileState(out.replace(/\n/, "\r\n")), "igual", "CRLF en la marca no cuenta como edición");
});

test("parseArgs lee la orden y las opciones, y rechaza las retiradas y lo desconocido con código 2", () => {
  assert.deepEqual(parseArgs(["apply", "--root", "/x", "--project-key", KEY]), { command: "apply", root: "/x", projectKey: KEY });
  assert.deepEqual(parseArgs(["detect"]), { command: "detect", root: null, projectKey: null });
  for (const a of ["--host-url", "--organization", "--via", "--base", "--skip-snapshot"]) {
    assert.throws(() => parseArgs(["apply", a, "x"]), expectCode(2, new RegExp(`${a} está retirada`)), a);
  }
  assert.throws(() => parseArgs(["apply", "--project-key"]), expectCode(2, /necesita un valor/));
  assert.throws(() => parseArgs(["detect", "--otro"]), expectCode(2, /Argumento desconocido/));
});

test("parseEnv lee comillas, export y comentarios; loadEnv devuelve solo SONAR_TOKEN", () => {
  const v = parseEnv(["A=1", 'export B="dos # no"', "C='tres'", "D=cuatro # nota", "E=", "1X=no"].join("\r\n"));
  assert.deepEqual(v, { A: "1", B: "dos # no", C: "tres", D: "cuatro" });
  assert.deepEqual(loadEnv(project()), { exists: false, sonarToken: null });
  assert.deepEqual(loadEnv(project({ env: `SONAR_TOKEN=${TOKEN}\nOTRA=1\n` })), { exists: true, sonarToken: TOKEN });
});

test("validateProjectKey acepta claves válidas y rechaza las que no lo son (CB-04)", () => {
  assert.equal(validateProjectKey("acme_app"), "acme_app");
  assert.equal(validateProjectKey("a:b-c.d_1"), "a:b-c.d_1");
  for (const bad of ["", "-x", "_x", "a b", "a;b", "cla ve", "¡clave!", "a/b"]) {
    assert.throws(() => validateProjectKey(bad), expectCode(2), JSON.stringify(bad));
  }
});

test("parseProperties ignora comentarios y lee clave=valor", () => {
  const v = parseProperties("# cabecera\nsonar.projectKey=acme_app\n! otro comentario\nsonar.sources=.\n");
  assert.deepEqual(v, { "sonar.projectKey": "acme_app", "sonar.sources": "." });
});

test("detectEcosystems reconoce Python y Node, y otro si no hay ninguno", () => {
  assert.deepEqual(detectEcosystems(project({ files: PY })), ["python"]);
  assert.deepEqual(detectEcosystems(project({ files: { "requirements-dev.txt": "pytest\n" } })), ["python"]);
  assert.deepEqual(detectEcosystems(project({ files: NODE })), ["node"]);
  assert.deepEqual(detectEcosystems(project({ files: { ...PY, ...NODE } })), ["python", "node"]);
  assert.deepEqual(detectEcosystems(project({ files: { "go.mod": "module app\n" } })), ["otro"]);
});

test("snapshotHeader trae los comandos repetibles, sin rutas del paquete ni token", () => {
  const h = snapshotHeader({ ecosystems: ["python", "node"], sources: "src" });
  assert.ok(h.includes(SCAN_CMD));
  assert.ok(h.includes(START_CMD));
  assert.match(h, /pytest --cov=src --cov-report=xml:coverage\.xml/);
  assert.match(h, /mkdir -p coverage && node --test --experimental-test-coverage/);
  assert.ok(!h.includes(".apm") && !h.includes("delivery-workflow") && !h.includes(TOKEN));
});

// --- Plantillas ---

test("la plantilla de compose fija imágenes, puerto local, volúmenes y el servicio del scanner", () => {
  const compose = read(`assets/${COMPOSE_REL}`);
  assert.match(compose, /image: sonarqube:10\.6\.0-community/);
  assert.match(compose, /image: sonarsource\/sonar-scanner-cli:5\.0\.1/);
  assert.doesNotMatch(compose, /:latest\b|image: [^\n]*:(?![0-9])/, "sin etiquetas flotantes");
  assert.match(compose, /"127\.0\.0\.1:9000:9000"/);
  assert.match(compose, /sonar-scanner:/);
  assert.match(compose, /profiles: \["analisis"\]/);
  assert.match(compose, /SONAR_HOST_URL: http:\/\/sonarqube:9000/);
  assert.match(compose, /SONAR_TOKEN: \$\{SONAR_TOKEN:-\}/, "arranque sin token");
  assert.match(compose, /user: \$\{USER_ID:-1000\}:\$\{GROUP_ID:-1000\}/);
  for (const v of ["sonarqube_datos", "sonarqube_extensiones", "sonarqube_logs"]) assert.ok(compose.includes(`${v}:`), v);
  assert.doesNotMatch(compose, /sq[pu]_[A-Za-z0-9]{8,}|SONAR_TOKEN: [^$\s]/, "sin valor fijo de token");
});

test("la plantilla de properties trae las claves, las exclusiones y las propiedades de cobertura vigentes", () => {
  const props = read(`assets/${PROPERTIES_REL}`);
  for (const key of ["sonar.projectKey=", "sonar.host.url=http://localhost:9000", "sonar.sources=", "sonar.tests=", "sonar.exclusions="]) {
    assert.ok(props.includes(key), key);
  }
  assert.doesNotMatch(props, /sonarcloud|sonar\.organization|sonar\.token|coverageReportPaths|sonar\.(python|javascript)\.coverage\.reportPath\b/);
  for (const m of props.matchAll(/\{\{([A-Z_]+)\}\}/g)) {
    assert.ok(["SNAPSHOT_HEADER", "PROJECT_KEY", "SOURCES", "TESTS", "EXCLUSIONS", "COVERAGE_LINES"].includes(m[1]), m[0]);
  }
});

test("el esqueleto de tests trae Python (pytest) y Node (node:test), y ningún workflow ni plantilla de Cloud", () => {
  for (const rel of ["assets/tests/python/conftest.py", "assets/tests/python/test_ejemplo.py", "assets/tests/node/fixtures/ejemplo.mjs", "assets/tests/node/ejemplo.test.mjs"]) {
    assert.ok(existsSync(new URL(rel, SKILL)), rel);
  }
  assert.ok(!existsSync(new URL("assets/workflows", SKILL)), "no hay workflow de GitHub Actions");
  assert.match(read("assets/tests/node/ejemplo.test.mjs"), /from "node:test"/);
  assert.match(read("assets/tests/python/conftest.py"), /@pytest\.fixture/);
});

test("el script no llama a gh, no lee FORGE_TOKEN y no nombra SonarCloud ni las opciones retiradas como vía", () => {
  assert.doesNotMatch(SCRIPT, /FORGE_TOKEN|GITHUB_TOKEN|execFile\(\s*["']gh["']|sonarcloud\.io/i);
  // Las opciones retiradas solo aparecen en el mapa que las rechaza con código 2.
  for (const line of SCRIPT.split("\n").filter((l) => /--organization|--host-url/.test(l))) assert.match(line, /\["--(organization|host-url)"/, line);
});

test("la descripción de SKILL.md no pasa de 300 caracteres y dice cuándo se usa y que sin ella no se añade nada", () => {
  const description = /^description: "(.*)"$/m.exec(read("SKILL.md"))[1];
  assert.ok(description.length <= 300, `${description.length} caracteres`);
  assert.match(description, /apm install/);
});

test("references/local-analysis.md documenta el comando del scanner y la cobertura de Node con mkdir", () => {
  const page = read("references/local-analysis.md");
  assert.ok(page.includes(SCAN_CMD));
  assert.ok(page.includes(START_CMD));
  assert.ok(page.includes("mkdir -p coverage && node --test"));
});

// --- detect ---

test("detect informa del ecosistema, del estado de los ficheros y del servidor sin escribir nada (Escenario 1)", async () => {
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  mkdirSync(join(root, "src"));
  const antes = walk(root);
  const probe = fakeProbe();
  const http = fakeFetch();
  const out = await run(["detect", "--root", root], { probe: probe.fn, fetchFn: http.fn });
  assert.deepEqual(walk(root), antes, "detect no escribe");
  assert.ok(!out.includes(TOKEN), "sin valor del token");
  const r = JSON.parse(out);
  assert.deepEqual(r.ecosystems, ["python"]);
  assert.deepEqual(r.files, { properties: "ausente", compose: "ausente", tests: "ausente" });
  assert.equal(r.envFile.sonarTokenInEnv, true);
  assert.equal(r.envFile.envInGitignore, false, ".env fuera de .gitignore");
  assert.deepEqual([r.docker.daemon.ok, r.docker.compose.ok], [true, true]);
  assert.deepEqual([r.server.url, r.server.up], [SERVER_URL, true]);
  assert.ok(http.calls.every((c) => c.url.startsWith(SERVER_URL)), "solo consulta el servidor local");
});

test("detect informa de Docker caído, de compose ausente y de un servidor que no responde, con su motivo", async () => {
  const root = project({ files: NODE });
  const r = JSON.parse(await run(["detect", "--root", root], { probe: fakeProbe({ daemon: false, compose: false, missing: true }).fn, fetchFn: fakeFetch({ down: true }).fn }));
  assert.equal(r.docker.daemon.ok, false);
  assert.match(r.docker.daemon.motivo, /Docker no está instalado/);
  assert.equal(r.docker.compose.ok, false);
  assert.match(r.docker.compose.motivo, /docker compose no está disponible/);
  assert.equal(r.server.up, false);
  assert.match(r.server.motivo, /No responde en http:\/\/localhost:9000: arráncalo con/);
  assert.ok(r.server.motivo.includes(START_CMD));
});

test("detect marca el servidor como no listo si responde sin estar UP", async () => {
  const root = project({ files: NODE });
  const r = JSON.parse(await run(["detect", "--root", root], { probe: fakeProbe().fn, fetchFn: fakeFetch({ up: true, status: "STARTING" }).fn }));
  assert.equal(r.server.up, false);
  assert.match(r.server.motivo, /no está UP/);
});

test("detect distingue los estados de los ficheros: igual tras apply y editado tras una edición", async () => {
  const root = project({ files: PY });
  await apply(root);
  const igual = JSON.parse(await run(["detect", "--root", root], { probe: fakeProbe().fn, fetchFn: fakeFetch().fn }));
  assert.deepEqual(igual.files, { properties: "igual", compose: "igual", tests: "igual" });
  writeFileSync(join(root, PROPERTIES_REL), readFileSync(join(root, PROPERTIES_REL), "utf8") + "# edición\n");
  const editado = JSON.parse(await run(["detect", "--root", root], { probe: fakeProbe().fn, fetchFn: fakeFetch().fn }));
  assert.equal(editado.files.properties, "editado");
});

// --- apply ---

test("apply en Python escribe compose, properties con cobertura y esqueleto de tests (Escenario 2)", async () => {
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n`, gitignore: ".env\n" });
  mkdirSync(join(root, "src"));
  const r = JSON.parse(await apply(root));
  assert.deepEqual(r.ecosystems, ["python"]);
  assert.deepEqual(byPath(r.files), {
    [COMPOSE_REL]: "creado",
    [PROPERTIES_REL]: "creado",
    "tests/conftest.py": "creado",
    "tests/test_ejemplo.py": "creado",
  });
  const props = readFileSync(join(root, PROPERTIES_REL), "utf8");
  assert.equal(fileState(props), "igual");
  const p = parseProperties(props);
  assert.equal(p["sonar.projectKey"], KEY);
  assert.equal(p["sonar.host.url"], SERVER_URL);
  assert.equal(p["sonar.sources"], "src");
  assert.equal(p["sonar.tests"], "tests");
  assert.equal(p["sonar.python.coverage.reportPaths"], "coverage.xml");
  assert.ok(!props.includes("sonar.javascript.lcov"), "sin cobertura de Node");
  assert.ok(p["sonar.exclusions"].split(",").includes(".env") && p["sonar.exclusions"].includes(".venv/**"));
  assert.ok(props.includes(SCAN_CMD) && props.includes("pytest --cov=src --cov-report=xml:coverage.xml"));
  assert.ok(!props.includes(TOKEN), "el token no va en el properties");
  assert.equal(fileState(readFileSync(join(root, COMPOSE_REL), "utf8")), "igual");
  assert.equal(fileState(readFileSync(join(root, "tests/conftest.py"), "utf8")), "igual");
  assert.equal(readFileSync(join(root, "tests/conftest.py"), "utf8").split("\n")[0].startsWith("# setup-sonarqube sha256="), true);
  assert.equal(r.warnings.length, 0, "con token en el .env y .env ignorado no hay avisos");
});

test("apply en Python con el esqueleto escrito pasa su propio test con pytest (si hay pytest)", { skip: !hasPython && "pytest no está instalado" }, async () => {
  const root = project({ files: PY });
  await apply(root);
  const r = spawnSync("python3", ["-m", "pytest", "-q", "tests"], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("apply en Node fija lcov y no toca los tests existentes (Escenario 3)", async () => {
  const mine = "import { test } from 'node:test';\ntest('mío', () => {});\n";
  const root = project({ files: { ...NODE, "tests/mio.test.mjs": mine } });
  const r = JSON.parse(await apply(root));
  assert.deepEqual(r.ecosystems, ["node"]);
  assert.deepEqual(byPath(r.files), { [COMPOSE_REL]: "creado", [PROPERTIES_REL]: "creado" }, "sin esqueleto");
  assert.equal(r.omitidos[0].ecosistema, "node");
  assert.equal(readFileSync(join(root, "tests/mio.test.mjs"), "utf8"), mine, "el test de la persona queda igual");
  assert.ok(!existsSync(join(root, "tests/ejemplo.test.mjs")));
  assert.ok(!existsSync(join(root, "tests/fixtures")));
  const p = parseProperties(readFileSync(join(root, PROPERTIES_REL), "utf8"));
  assert.equal(p["sonar.javascript.lcov.reportPaths"], "coverage/lcov.info");
  assert.equal(p["sonar.sources"], ".", "sin src, el código es la raíz");
  assert.equal(p["sonar.tests"], "tests");
  assert.ok(p["sonar.exclusions"].split(",").includes("tests/**"), "los tests no se solapan con el código");
  assert.ok(p["sonar.exclusions"].split(",").includes("node_modules/**"));
  assert.ok(readFileSync(join(root, PROPERTIES_REL), "utf8").includes("mkdir -p coverage && node --test"));
});

test("el comando de cobertura de Node escribe coverage/lcov.info con el esqueleto", { timeout: 60000 }, async () => {
  // El test crea su propio módulo fuente y un test que lo importa: no depende del esqueleto.
  const root = project({ files: NODE });
  await apply(root);
  writeFileSync(join(root, "modulo.mjs"), "export function suma(a, b) {\n  return a + b;\n}\n");
  writeFileSync(join(root, "tests/modulo.test.mjs"), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { suma } from '../modulo.mjs';\ntest('suma', () => { assert.equal(suma(1, 2), 3); });\n");
  // NODE_TEST_CONTEXT lo pone node --test en sus hijos: sin quitarlo, el hijo no escribe el lcov.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync("sh", ["-c", "mkdir -p coverage && node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info"], { cwd: root, encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  const lcov = readFileSync(join(root, "coverage/lcov.info"), "utf8");
  assert.match(lcov, /^SF:.*modulo\.mjs$/m, "SF: apunta a modulo.mjs");
});

test("apply sin ecosistema soportado escribe sin cobertura, sin esqueleto y avisa (Escenario 4)", async () => {
  const root = project({ files: { "go.mod": "module app\n" } });
  const r = JSON.parse(await apply(root));
  assert.deepEqual(r.ecosystems, ["otro"]);
  assert.deepEqual(byPath(r.files), { [COMPOSE_REL]: "creado", [PROPERTIES_REL]: "creado" });
  assert.ok(!existsSync(join(root, "tests")), "no hay esqueleto");
  const props = readFileSync(join(root, PROPERTIES_REL), "utf8");
  assert.ok(!props.includes("reportPaths"), "sin propiedades de cobertura");
  assert.ok(!props.includes("sonar.tests="), "sin tests no hay línea de tests");
  assert.ok(r.warnings.some((w) => /no soportado: la configuración de tests y de cobertura queda manual/.test(w)));
});

test("apply repetido converge y actualiza solo el projectKey cambiado (Escenario 5)", async () => {
  const root = project({ files: PY });
  const primera = JSON.parse(await apply(root));
  assert.ok(primera.files.every((f) => f.result === "creado"));
  const segunda = JSON.parse(await apply(root));
  assert.ok(segunda.files.every((f) => f.result === "igual"), JSON.stringify(segunda.files));
  const tercera = JSON.parse(await run(["apply", "--root", root, "--project-key", "otra_clave"], { processEnv: {} }));
  assert.deepEqual(byPath(tercera.files), {
    [COMPOSE_REL]: "igual",
    [PROPERTIES_REL]: "actualizado",
    "tests/conftest.py": "igual",
    "tests/test_ejemplo.py": "igual",
  });
  assert.equal(parseProperties(readFileSync(join(root, PROPERTIES_REL), "utf8"))["sonar.projectKey"], "otra_clave");
});

test("apply no escribe el .env, no arranca nada y no hace commit", async () => {
  const root = project({ files: PY });
  const antesHead = spawnSync("git", ["rev-parse", "--verify", "HEAD"], { cwd: root, encoding: "utf8" }).status;
  const scan = fakeScan();
  await apply(root);
  assert.equal(existsSync(join(root, ".env")), false, "no crea el .env");
  assert.equal(scan.runs.length, 0);
  assert.equal(spawnSync("git", ["rev-parse", "--verify", "HEAD"], { cwd: root, encoding: "utf8" }).status, antesHead, "sin commits");
});

test("apply rechaza projectKey no válido y opciones retiradas con código 2 sin escribir (CB-04, CB-06)", async () => {
  const root = project({ files: PY });
  const antes = walk(root);
  for (const bad of ["mal clave", "a;b", "-x", ""]) {
    await assert.rejects(run(["apply", "--root", root, "--project-key", bad], { processEnv: {} }), expectCode(2), JSON.stringify(bad));
  }
  await assert.rejects(run(["apply", "--root", root], { processEnv: {} }), expectCode(2, /Falta --project-key/));
  for (const extra of [["--host-url", "https://x.io"], ["--organization", "acme"], ["--via", "docker"], ["--base", "main"], ["--skip-snapshot"]]) {
    await assert.rejects(apply(root, extra), expectCode(2, /retirada/), extra[0]);
  }
  assert.deepEqual(walk(root), antes, "no escribe nada");
});

test("apply conserva ficheros sin marca o con hash roto y crea el esqueleto sin pisar otros nombres (CB-05, CB-07)", async () => {
  const root = project({
    files: { ...PY, "tests/conftest.py": "# mío\n", "tests/helpers.py": "def ayuda():\n    return 1\n" },
  });
  const sinMarca = readFileSync(join(root, "tests/conftest.py"), "utf8");
  // properties con marca rota: se conserva y avisa.
  writeFileSync(join(root, PROPERTIES_REL), "# setup-sonarqube sha256=" + "0".repeat(64) + "\nsonar.projectKey=viejo\n");
  const r = JSON.parse(await apply(root));
  assert.equal(byPath(r.files)[PROPERTIES_REL], "conservado");
  assert.equal(byPath(r.files)["tests/conftest.py"], "conservado");
  assert.equal(byPath(r.files)["tests/test_ejemplo.py"], "creado", "el esqueleto nuevo se crea");
  assert.equal(readFileSync(join(root, "tests/conftest.py"), "utf8"), sinMarca, "no pisa el conftest de la persona");
  assert.equal(readFileSync(join(root, "tests/helpers.py"), "utf8"), "def ayuda():\n    return 1\n");
  assert.equal(readFileSync(join(root, PROPERTIES_REL), "utf8").includes("sonar.projectKey=viejo"), true);
  assert.ok(r.warnings.some((w) => /sonar-project\.properties está editado o sin la marca/.test(w)));
});

test("apply avisa de la falta de SONAR_TOKEN y de .env fuera de .gitignore sin imprimir el valor (CB-01, CB-02)", async () => {
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  const r = JSON.parse(await apply(root, [], { processEnv: {} }));
  assert.ok(r.warnings.some((w) => /\.env no está en \.gitignore/.test(w)));
  assert.ok(!JSON.stringify(r).includes(TOKEN), "la salida no lleva el token");
  assert.equal(readFileSync(join(root, ".env"), "utf8"), `SONAR_TOKEN=${TOKEN}\n`, "el .env no se toca");
  const sin = project({ files: PY });
  const s = JSON.parse(await apply(sin, [], { processEnv: {} }));
  assert.ok(s.warnings.some((w) => /Falta SONAR_TOKEN en el \.env/.test(w)));
  const conEntorno = JSON.parse(await apply(sin, [], { processEnv: { [SONAR_TOKEN_VAR]: TOKEN } }));
  assert.ok(!conEntorno.warnings.some((w) => /Falta SONAR_TOKEN/.test(w)));
});

test("detect y apply funcionan sin remoto, sin gh y sin FORGE_TOKEN (Escenario 6)", async () => {
  const bin = mkdtempSync(join(tmpdir(), "ssq-gh-"));
  const sentinel = join(bin, "gh-llamado");
  writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash\ntouch "${sentinel}"\nexit 1\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  const oldPath = process.env.PATH;
  const oldForge = process.env.FORGE_TOKEN;
  process.env.PATH = `${bin}:${oldPath}`;
  delete process.env.FORGE_TOKEN;
  try {
    const d = JSON.parse(await run(["detect", "--root", root], { probe: fakeProbe().fn, fetchFn: fakeFetch().fn }));
    assert.equal(d.envFile.sonarTokenInEnv, true);
    const a = JSON.parse(await apply(root));
    assert.ok(a.files.every((f) => f.result === "creado"));
    assert.equal(existsSync(sentinel), false, "no se llama a gh");
    const props = readFileSync(join(root, PROPERTIES_REL), "utf8");
    assert.ok(!/sonarcloud|--organization|--host-url|--via|workflow|GitHub Actions/i.test(props));
    assert.equal(existsSync(join(root, ".github")), false, "sin workflow");
  } finally {
    process.env.PATH = oldPath;
    if (oldForge === undefined) delete process.env.FORGE_TOKEN;
    else process.env.FORGE_TOKEN = oldForge;
  }
});

test("el test de ejemplo Python no pide fixtures ajenas y usa tmp_path, con un conftest.py ajeno (Escenario 1)", { skip: !hasPython && "pytest no está instalado" }, async () => {
  const ajeno = "import pytest\n\n\n@pytest.fixture\ndef otra():\n    return 1\n";
  const root = project({ files: { ...PY, "tests/conftest.py": ajeno } });
  const r = JSON.parse(await apply(root));
  assert.equal(byPath(r.files)["tests/conftest.py"], "conservado");
  assert.equal(byPath(r.files)["tests/test_ejemplo.py"], "creado");
  assert.equal(readFileSync(join(root, "tests/conftest.py"), "utf8"), ajeno, "el conftest ajeno queda igual");
  const body = readFileSync(join(root, "tests/test_ejemplo.py"), "utf8");
  const firmas = [...body.matchAll(/^def (test_\w+)\(([^)]*)\):/gm)].map((m) => m[2].split(",").map((a) => a.trim()).filter(Boolean));
  assert.ok(firmas.length >= 1, "hay al menos un test");
  for (const args of firmas) assert.deepEqual(args, ["tmp_path"], JSON.stringify(args));
  assert.doesNotMatch(body, /directorio_ejemplo|conftest/);
  const r2 = spawnSync("python3", ["-m", "pytest", "-q", "tests/test_ejemplo.py"], { cwd: root, encoding: "utf8" });
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);
});

test("el test de ejemplo Node no importa fixtures/ejemplo.mjs y pasa con esa fixture ajena en el proyecto (Escenario 2)", { timeout: 60000 }, async () => {
  const ajena = "export const otra = 1;\n";
  const root = project({ files: { ...NODE, "tests/fixtures/ejemplo.mjs": ajena } });
  const r = JSON.parse(await apply(root));
  assert.equal(byPath(r.files)["tests/fixtures/ejemplo.mjs"], "conservado");
  assert.equal(byPath(r.files)["tests/ejemplo.test.mjs"], "creado");
  assert.equal(readFileSync(join(root, "tests/fixtures/ejemplo.mjs"), "utf8"), ajena, "la fixture ajena queda igual");
  const body = readFileSync(join(root, "tests/ejemplo.test.mjs"), "utf8");
  const imports = [...body.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ["node:test", "node:assert/strict"]);
  assert.doesNotMatch(body, /fixtures/);
  assert.match(body, /Object\.freeze\(/, "la configuración inline va congelada");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r2 = spawnSync(process.execPath, ["--test", "tests/ejemplo.test.mjs"], { cwd: root, encoding: "utf8", env });
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);
});

// --- analyze ---

test("analyze lanza el scanner por compose con el token en el entorno (Escenario 7)", async () => {
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  await apply(root);
  const scan = fakeScan();
  const http = fakeFetch();
  const out = await run(["analyze", "--root", root], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: http.fn, processEnv: {} });
  assert.equal(JSON.parse(out).ok, true);
  assert.ok(!out.includes(TOKEN), "el token no aparece en la salida");
  assert.equal(scan.runs.length, 1);
  const [run1] = scan.runs;
  assert.equal(run1.cmd, "docker");
  assert.deepEqual(run1.args, ["compose", "-f", COMPOSE_REL, "run", "--rm", "sonar-scanner"]);
  assert.equal(run1.cwd, root, "desde la raíz del proyecto");
  assert.equal(run1.env[SONAR_TOKEN_VAR], TOKEN, "el token va en el entorno del scanner");
  assert.ok(!run1.args.join(" ").includes(TOKEN), "el token no va como argumento");
  // La validación va antes del scanner, y el token viaja en la cabecera de autorización.
  const urls = http.calls.map((c) => c.url);
  assert.equal(urls[0], `${SERVER_URL}/api/system/status`);
  assert.match(urls[1], /\/api\/authentication\/validate$/);
  assert.match(urls[2], /\/api\/projects\/search\?projects=acme_app$/);
  assert.equal(http.calls[1].auth, `Bearer ${TOKEN}`);
});

test("analyze toma el token del .env cuando no está en el entorno y lo pasa al scanner", async () => {
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  await apply(root);
  const scan = fakeScan();
  await run(["analyze", "--root", root], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: fakeFetch().fn, processEnv: {} });
  assert.equal(scan.runs[0].env[SONAR_TOKEN_VAR], TOKEN);
});

test("analyze sale con 2 sin SONAR_TOKEN y sin llamar a la API (Escenario 8, CB-02)", async () => {
  const root = project({ files: PY });
  await apply(root);
  const http = fakeFetch();
  const scan = fakeScan();
  await assert.rejects(run(["analyze", "--root", root], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: http.fn, processEnv: {} }), expectCode(2, /Falta SONAR_TOKEN/));
  assert.equal(http.calls.length, 0, "no llama a la API");
  assert.equal(scan.runs.length, 0);
});

test("analyze sale con 2 si falta sonar-project.properties o sonar.projectKey", async () => {
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  await assert.rejects(run(["analyze", "--root", root], { exec: fakeScan().exec, probe: fakeProbe().fn, fetchFn: fakeFetch().fn, processEnv: {} }), expectCode(2, /Falta sonar-project\.properties/));
  writeFileSync(join(root, PROPERTIES_REL), "# sin clave\nsonar.sources=.\n");
  await assert.rejects(run(["analyze", "--root", root], { exec: fakeScan().exec, probe: fakeProbe().fn, fetchFn: fakeFetch().fn, processEnv: {} }), expectCode(2, /no declara sonar\.projectKey/));
});

test("analyze sale con 6 si falla la validación del token, del proyecto o el servidor, sin lanzar el scanner (Escenario 8)", async () => {
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  await apply(root);
  const casos = [
    [{ valid: false }, /rechazó el token \(HTTP 401\)/],
    [{ visible: false }, /no existe en el servidor o el token no lo ve/],
    [{ down: true }, /No responde en http:\/\/localhost:9000/],
    [{ up: false }, /No responde|no está UP/],
  ];
  for (const [opts, motivo] of casos) {
    const scan = fakeScan();
    const err = await run(["analyze", "--root", root], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: fakeFetch(opts).fn, processEnv: {} }).then(
      () => null,
      (e) => e,
    );
    assert.ok(err instanceof SetupSonarQubeError && err.code === 6, `${JSON.stringify(opts)} → código ${err?.code}`);
    assert.match(err.message, motivo);
    assert.ok(!err.message.includes(TOKEN), "token redactado o ausente");
    assert.equal(scan.runs.length, 0, "no lanza el scanner");
  }
});

test("analyze sale con 6 y el motivo si Docker no tiene daemon, sin intentar el scanner", async () => {
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  await apply(root);
  const scan = fakeScan();
  await assert.rejects(run(["analyze", "--root", root], { exec: scan.exec, probe: fakeProbe({ daemon: false }).fn, fetchFn: fakeFetch().fn, processEnv: {} }), expectCode(6, /daemon de Docker no responde/));
  assert.equal(scan.runs.length, 0);
});

test("analyze con el scanner que falla sale con 6, el motivo redactado y lo escrito por apply en pie (CB-09)", async () => {
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  await apply(root);
  const scan = fakeScan({ fail: { message: "exit 1", stderr: `Error 401 Unauthorized al usar ${TOKEN}` } });
  const err = await run(["analyze", "--root", root], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: fakeFetch().fn, processEnv: {} }).then(
    () => null,
    (e) => e,
  );
  assert.ok(err instanceof SetupSonarQubeError && err.code === 6);
  assert.match(err.message, /SonarQube rechazó el token/);
  assert.ok(!err.message.includes(TOKEN), "el token no sale");
  assert.match(err.message, /\*\*\*\*/);
  assert.match(err.message, /Lo escrito por apply queda en pie/);
  assert.equal(existsSync(join(root, PROPERTIES_REL)), true);
  assert.equal(existsSync(join(root, COMPOSE_REL)), true);
});

test("analyze con el scanner que no llega al servidor da el motivo de red", async () => {
  const root = project({ files: NODE, env: `SONAR_TOKEN=${TOKEN}\n` });
  await apply(root);
  const scan = fakeScan({ fail: { message: "exit 1", stderr: "getaddrinfo ENOTFOUND sonarqube" } });
  await assert.rejects(run(["analyze", "--root", root], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: fakeFetch().fn, processEnv: {} }), expectCode(6, /no llegó al servidor/));
});

test("con binarios falsos en PATH, detect, apply y analyze corren de punta a punta", async () => {
  const bin = mkdtempSync(join(tmpdir(), "ssq-bin-"));
  const script = (name, body) => {
    const path = join(bin, name);
    writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(path, 0o755);
  };
  // docker falso: info y compose version responden; la orden del scanner deja su sello con la forma y sin el token.
  script(
    "docker",
    [
      'if [[ "$1" == "info" ]]; then echo "Server Version: 27"; exit 0; fi',
      'if [[ "$1" == "compose" && "$2" == "version" ]]; then echo "Docker Compose v2"; exit 0; fi',
      'if [[ "$1" == "compose" ]]; then echo "$* token=${SONAR_TOKEN:+si}" > stamp.txt; exit 0; fi',
      "exit 1",
    ].join("\n"),
  );
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  try {
    const d = JSON.parse(await run(["detect", "--root", root], { fetchFn: fakeFetch().fn }));
    assert.deepEqual([d.docker.daemon.ok, d.docker.compose.ok], [true, true]);
    const a = JSON.parse(await apply(root));
    assert.ok(a.files.every((f) => f.result === "creado"));
    const out = await run(["analyze", "--root", root], { fetchFn: fakeFetch().fn, processEnv: {} });
    assert.equal(JSON.parse(out).ok, true);
    assert.equal(readFileSync(join(root, "stamp.txt"), "utf8").trim(), "compose -f docker-compose.sonarqube.yml run --rm sonar-scanner token=si");
  } finally {
    process.env.PATH = oldPath;
  }
});

// --- gate ---

const SHA = "a1b2c3d4e5f6a7b8c9d0".repeat(2);

// diff --unified=0 con altas, un renombrado con ediciones y un borrado.
const DIFF = [
  "diff --git a/src/app.py b/src/app.py",
  "--- a/src/app.py",
  "+++ b/src/app.py",
  "@@ -1,0 +2,3 @@",
  "+import os",
  "+import sys",
  "+import json",
  "diff --git a/src/viejo.py b/src/nuevo.py",
  "similarity index 90%",
  "rename from src/viejo.py",
  "rename to src/nuevo.py",
  "--- a/src/viejo.py",
  "+++ b/src/nuevo.py",
  "@@ -2,0 +3,1 @@",
  "+x = 1",
  "diff --git a/src/borrado.py b/src/borrado.py",
  "deleted file mode 100644",
  "--- a/src/borrado.py",
  "+++ /dev/null",
  "@@ -1,2 +0,0 @@",
  "-vieja",
  "-vieja2",
  "",
].join("\n");

const issue = (fields) => ({ status: "OPEN", resolution: null, resolved: false, ...fields });

// exec doble para gate: git rev-parse/diff y un scanner que deja report-task.txt.
function fakeGateExec({ head = SHA, diff = "", scanFail = null, report = "ceTaskId=tarea-123\n", revFail = false, diffFail = false } = {}) {
  const runs = [];
  const exec = async (cmd, args, opts = {}) => {
    runs.push({ cmd, args: [...args], env: opts.env, cwd: opts.cwd });
    if (cmd === "git" && args[0] === "rev-parse") {
      if (revFail) {
        const e = new Error("git falló");
        e.stderr = "fatal: not a git repository";
        throw e;
      }
      return { stdout: `${head}\n`, stderr: "" };
    }
    if (cmd === "git" && args[0] === "diff") {
      if (diffFail) {
        const e = new Error("git falló");
        e.stderr = "fatal: bad object base";
        throw e;
      }
      return { stdout: diff, stderr: "" };
    }
    if (cmd === "docker" && args[0] === "compose") {
      if (scanFail) {
        const e = new Error(scanFail.message ?? "exit 1");
        e.stderr = scanFail.stderr ?? "";
        throw e;
      }
      if (report !== null) {
        mkdirSync(join(opts.cwd, ".scannerwork"), { recursive: true });
        writeFileSync(join(opts.cwd, ".scannerwork", "report-task.txt"), report);
      }
      return { stdout: "", stderr: "" };
    }
    throw new Error(`llamada inesperada: ${cmd} ${args.join(" ")}`);
  };
  return { exec, runs };
}

// fetch doble para gate: las rutas de analyze más ce/task e issues/search por páginas.
// batches: primera componente de una tanda -> páginas de esa tanda (la paginación vuelve a empezar en cada una);
// searchTotal: total que la API informa en issues/search aunque las páginas traigan menos.
function gateFetch({ up = true, valid = true, visible = true, taskStatus = "SUCCESS", taskStatuses = null, invalidTask = false, invalidSearch = false, issues = [], pages = null, batches = null, searchTotal = null } = {}) {
  const calls = [];
  let taskCall = 0;
  const fn = async (url, opts = {}) => {
    calls.push({ url, auth: opts?.headers?.Authorization ?? null });
    if (url.endsWith("/api/system/status")) return { status: 200, json: async () => ({ id: "x", version: "10.6.0", status: up ? "UP" : "STARTING" }) };
    if (url.includes("/api/authentication/validate")) return valid ? { status: 200, json: async () => ({ valid: true }) } : { status: 401, json: async () => ({ errors: [] }) };
    if (url.includes("/api/projects/search")) return { status: 200, json: async () => ({ components: visible ? [{ key: KEY }] : [] }) };
    if (url.includes("/api/ce/task")) {
      if (invalidTask) return { status: 500, json: async () => ({ errors: [] }) };
      const status = Array.isArray(taskStatuses) ? taskStatuses[Math.min(taskCall++, taskStatuses.length - 1)] : taskStatus;
      return { status: 200, json: async () => ({ task: { status } }) };
    }
    if (url.includes("/api/issues/search")) {
      if (invalidSearch) return { status: 200, json: async () => "cuerpo sin forma de API" };
      const page = Number(/[?&]p=(\d+)/.exec(url)?.[1] ?? 1);
      const batch = batches ? batches[decodeURIComponent(/[?&]components=([^&]*)/.exec(url)?.[1] ?? "").split(",")[0]] : null;
      const list = batch ? (batch[page - 1] ?? []) : Array.isArray(pages) ? (pages[page - 1] ?? []) : issues;
      const total = searchTotal ?? (batch ? batch.flat().length : Array.isArray(pages) ? pages.flat().length : issues.length);
      return { status: 200, json: async () => ({ issues: list, total, paging: { pageIndex: page, pageSize: 500, total } }) };
    }
    throw new Error(`URL inesperada: ${url}`);
  };
  return { fn, calls };
}

// Proyecto desechable con apply y el token en el .env: lo que gate necesita para pasar su preflight.
async function gateRoot() {
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  await apply(root);
  return root;
}

const gate = (root, extra = [], opts = {}) => run(["gate", "--root", root, "--base", SHA, "--head", SHA, ...extra], { processEnv: {}, ...opts });

test("gate valida argumentos y timeout (CB-03)", () => {
  const ok = parseArgs(["gate", "--base", "b0", "--head", "h1"]);
  assert.equal(ok.command, "gate");
  assert.equal(ok.base, "b0");
  assert.equal(ok.head, "h1");
  assert.equal(ok.timeout, 300, "cinco minutos por defecto");
  assert.equal(parseArgs(["gate", "--base", "b", "--head", "h", "--timeout", "1"]).timeout, 1);
  assert.equal(parseArgs(["gate", "--base", "b", "--head", "h", "--timeout", "300"]).timeout, 300, "el máximo se acepta");
  for (const bad of ["abc", "0", "301", "-5", "2.5"]) {
    assert.throws(() => parseArgs(["gate", "--base", "b", "--head", "h", "--timeout", bad]), expectCode(2, /--timeout/), bad);
  }
  assert.throws(() => parseArgs(["gate"]), expectCode(2, /Falta --base/));
  assert.throws(() => parseArgs(["gate", "--base", "b"]), expectCode(2, /Falta --head/));
  assert.throws(() => parseArgs(["gate", "--base"]), expectCode(2, /necesita un valor/));
  assert.throws(() => parseArgs(["gate", "--base", "b", "--head", "h", "--via", "docker"]), expectCode(2, /retirada/));
  assert.throws(() => parseArgs(["analyze", "--base", "b"]), expectCode(2, /--base está retirada/), "--base sigue retirada fuera de gate");
});

test("gate no disponible si falta properties o compose", async () => {
  const scan = fakeGateExec();
  const http = gateFetch();
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  const out = JSON.parse(await gate(root, [], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: http.fn }));
  assert.equal(out.available, false);
  assert.match(out.motivo, /SonarQube local no está activado/);
  assert.equal(scan.runs.length, 0, "no lanza el scanner ni consulta git");
  assert.equal(http.calls.length, 0, "no llama a la API");
  // Falta uno solo de los dos ficheros: mismo corte, antes de leer HEAD.
  for (const rel of [PROPERTIES_REL, COMPOSE_REL]) {
    const manco = await gateRoot();
    rmSync(join(manco, rel));
    const sinUno = JSON.parse(await gate(manco, [], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: http.fn }));
    assert.equal(sinUno.available, false, rel);
    assert.match(sinUno.motivo, /SonarQube local no está activado/, rel);
    assert.equal(scan.runs.length, 0, `${rel}: sin scanner ni git`);
    assert.equal(http.calls.length, 0, `${rel}: sin llamadas a la API`);
  }
});

test("gate acepta properties editado y continúa al preflight", async () => {
  const root = await gateRoot();
  writeFileSync(join(root, PROPERTIES_REL), `${readFileSync(join(root, PROPERTIES_REL), "utf8")}sonar.extra=1\n`);
  assert.equal(fileState(readFileSync(join(root, PROPERTIES_REL), "utf8")), "editado", "el hash de la marca queda roto");
  const scan = fakeGateExec(); // HEAD coincide y diff vacío.
  const http = gateFetch();
  const out = JSON.parse(await gate(root, [], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: http.fn }));
  assert.equal(out.available, true, "un fichero editado no desactiva el gate");
  assert.deepEqual(scan.runs[0].args, ["rev-parse", "HEAD"], "pasa a la comprobación de HEAD");
  assert.ok(http.calls.some((c) => c.url.includes("/api/system/status")), "pasa al preflight del servidor");
  assert.ok(http.calls.some((c) => c.url.includes("/api/authentication/validate")), "valida el token");
  assert.equal(scan.runs.filter((r) => r.cmd === "docker").length, 1, "lanza el scanner");
  assert.deepEqual(out, { available: true, blocking: [], other: [] });
});

test("gate acepta compose editado y continúa al preflight", async () => {
  const root = await gateRoot();
  writeFileSync(join(root, COMPOSE_REL), `${readFileSync(join(root, COMPOSE_REL), "utf8")}# nota de la persona\n`);
  assert.equal(fileState(readFileSync(join(root, COMPOSE_REL), "utf8")), "editado", "el hash de la marca queda roto");
  const scan = fakeGateExec(); // HEAD coincide y diff vacío.
  const http = gateFetch();
  const out = JSON.parse(await gate(root, [], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: http.fn }));
  assert.equal(out.available, true, "un fichero editado no desactiva el gate");
  assert.deepEqual(scan.runs[0].args, ["rev-parse", "HEAD"], "pasa a la comprobación de HEAD");
  assert.ok(http.calls.some((c) => c.url.includes("/api/system/status")), "pasa al preflight del servidor");
  assert.equal(scan.runs.filter((r) => r.cmd === "docker").length, 1, "lanza el scanner con el compose editado");
  assert.deepEqual(out, { available: true, blocking: [], other: [] });
});

test("gate no escanea si HEAD no coincide con --head (Escenario 2)", async () => {
  const root = await gateRoot();
  const scan = fakeGateExec({ head: "f".repeat(40) });
  const http = gateFetch();
  const out = JSON.parse(await gate(root, [], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: http.fn }));
  assert.equal(out.available, false);
  assert.match(out.motivo, /La copia no está en el commit de la PR/);
  assert.equal(scan.runs.length, 1, "solo lee HEAD: ni scanner ni diff");
  assert.deepEqual(scan.runs[0].args, ["rev-parse", "HEAD"]);
  assert.equal(http.calls.length, 0, "no valida nada de la API");
  // Sin poder leer HEAD, lo mismo: no disponible y sin scanner.
  const roto = fakeGateExec({ revFail: true });
  const out2 = JSON.parse(await gate(root, [], { exec: roto.exec, probe: fakeProbe().fn, fetchFn: gateFetch().fn }));
  assert.equal(out2.available, false);
  assert.match(out2.motivo, /No se pudo leer HEAD/);
  assert.equal(roto.runs.length, 1);
});

test("gate convierte fallos de preflight en no disponible sin exponer el token (Escenario 3)", async () => {
  // Sin token en el .env ni en el entorno: no disponible, no un error de uso.
  const sinToken = project({ files: PY });
  await apply(sinToken);
  const scan0 = fakeGateExec();
  const out0 = JSON.parse(await gate(sinToken, [], { exec: scan0.exec, probe: fakeProbe().fn, fetchFn: gateFetch().fn }));
  assert.equal(out0.available, false);
  assert.match(out0.motivo, /Falta SONAR_TOKEN/);
  assert.equal(scan0.runs.length, 1, "solo llega a leer HEAD");
  assert.ok(!JSON.stringify(out0).includes(TOKEN));

  const casos = [
    [{ valid: false }, {}, /rechazó el token/],
    [{ visible: false }, {}, /no existe en el servidor o el token no lo ve/],
    [{ up: false }, {}, /no está UP/],
    [{}, { daemon: false }, /daemon de Docker no responde/],
  ];
  for (const [httpOpts, probeOpts, motivo] of casos) {
    const root = await gateRoot();
    const scan = fakeGateExec();
    const http = gateFetch(httpOpts);
    const out = JSON.parse(await gate(root, [], { exec: scan.exec, probe: fakeProbe(probeOpts).fn, fetchFn: http.fn }));
    assert.equal(out.available, false, JSON.stringify(httpOpts));
    assert.match(out.motivo, motivo);
    assert.ok(!JSON.stringify(out).includes(TOKEN), "el token no sale");
    assert.equal(scan.runs.filter((r) => r.cmd === "docker").length, 0, "no lanza el scanner");
  }
});

test("gate clasifica BLOCKER y CRITICAL en blocking (Escenario 4)", async () => {
  const root = await gateRoot();
  const scan = fakeGateExec({ diff: DIFF });
  const http = gateFetch({
    issues: [
      issue({ key: "A1", rule: "python:S3923", message: "gravísimo", severity: "CRITICAL", component: `${KEY}:src/app.py`, line: 3 }),
      issue({ key: "A2", rule: "python:S124", message: "bloqueador", severity: "BLOCKER", component: `${KEY}:src/app.py`, line: 4 }),
    ],
  });
  const out = JSON.parse(await gate(root, [], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: http.fn }));
  assert.equal(out.available, true);
  assert.deepEqual(out.blocking, [
    { file: "src/app.py", line: 3, rule: "python:S3923", message: "gravísimo" },
    { file: "src/app.py", line: 4, rule: "python:S124", message: "bloqueador" },
  ]);
  assert.deepEqual(out.other, []);
  assert.ok(!JSON.stringify(out).includes(TOKEN), "el token no sale en el JSON");
  // El scanner va por compose con el token solo en el entorno.
  const dockerRuns = scan.runs.filter((r) => r.cmd === "docker");
  assert.equal(dockerRuns.length, 1);
  assert.deepEqual(dockerRuns[0].args, ["compose", "-f", COMPOSE_REL, "run", "--rm", "sonar-scanner"]);
  assert.equal(dockerRuns[0].env[SONAR_TOKEN_VAR], TOKEN);
  assert.ok(!dockerRuns[0].args.join(" ").includes(TOKEN), "el token no va como argumento");
  // La API lo lleva en la cabecera de autorización, y el informe se espera por su ceTaskId.
  assert.ok(http.calls.every((c) => c.auth === null || c.auth === `Bearer ${TOKEN}`));
  const taskCalls = http.calls.filter((c) => c.url.includes("/api/ce/task"));
  assert.equal(taskCalls.length, 1);
  assert.match(taskCalls[0].url, /\/api\/ce\/task\?id=tarea-123$/);
});

test("gate filtra por líneas añadidas y clasifica MAJOR en other (Escenario 5, CB-02)", async () => {
  const root = await gateRoot();
  const scan = fakeGateExec({ diff: DIFF });
  const http = gateFetch({
    issues: [
      issue({ key: "M1", severity: "MAJOR", component: `${KEY}:src/app.py`, line: 2, rule: "python:S1", message: "añadida" }),
      issue({ key: "M2", severity: "MAJOR", component: `${KEY}:src/app.py`, line: 99, rule: "python:S2", message: "línea sin cambios" }),
      issue({ key: "M3", severity: "MAJOR", component: `${KEY}:src/viejo.py`, line: 3, rule: "python:S3", message: "renombrado" }),
      issue({ key: "M4", severity: "CRITICAL", component: `${KEY}:src/borrado.py`, line: 1, rule: "python:S4", message: "borrado" }),
      issue({ key: "M5", severity: "MAJOR", component: KEY, line: 1, rule: "python:S5", message: "del proyecto" }),
      issue({ key: "M6", severity: "MAJOR", resolution: "FIXED", component: `${KEY}:src/app.py`, line: 2, rule: "python:S6", message: "resuelto" }),
      issue({ key: "M7", severity: "MINOR", component: `${KEY}:src/app.py`, line: 2, rule: "python:S7", message: "menor añadido" }),
      issue({ key: "M8", severity: "INFO", component: `${KEY}:src/app.py`, line: 3, rule: "python:S10", message: "informativo" }),
      issue({ key: "M9", rule: "python:S8", message: "impacto alto", component: `${KEY}:src/app.py`, line: 2, impacts: [{ severity: "HIGH", softwareQuality: "MAINTAINABILITY" }] }),
      issue({ key: "M10", rule: "python:S9", message: "impacto medio", component: `${KEY}:src/app.py`, line: 2, impacts: [{ severity: "MEDIUM" }, { severity: "LOW" }] }),
    ],
  });
  const out = JSON.parse(await gate(root, [], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: http.fn }));
  assert.equal(out.available, true);
  assert.deepEqual(out.blocking, [{ file: "src/app.py", line: 2, rule: "python:S8", message: "impacto alto" }], "un impacto HIGH cuenta como grave");
  assert.deepEqual(out.other, [
    { file: "src/app.py", line: 2, rule: "python:S1", message: "añadida" },
    { file: "src/nuevo.py", line: 3, rule: "python:S3", message: "renombrado" },
    { file: "src/app.py", line: 2, rule: "python:S7", message: "menor añadido" },
    { file: "src/app.py", line: 3, rule: "python:S10", message: "informativo" },
    { file: "src/app.py", line: 2, rule: "python:S9", message: "impacto medio" },
  ], "MAJOR, MINOR e INFO no bloquean; el renombrado se atribuye a la ruta nueva");
  const all = JSON.stringify(out);
  assert.ok(!all.includes("línea sin cambios"), "las líneas sin cambios no se comparan");
  assert.ok(!all.includes("borrado"), "el fichero borrado no recibe incidencias");
  assert.ok(!all.includes("del proyecto"), "el problema del proyecto no cuenta");
  assert.ok(!all.includes("resuelto"), "los resueltos no se cuentan");
});

test("gate devuelve no disponible al agotar timeout (Escenario 6)", async () => {
  const root = await gateRoot();
  const scan = fakeGateExec({ diff: DIFF });
  let t = 0;
  const out = JSON.parse(
    await gate(root, ["--timeout", "1"], {
      exec: scan.exec,
      probe: fakeProbe().fn,
      fetchFn: gateFetch({ taskStatus: "PENDING" }).fn,
      now: () => (t += 5_000_000),
      sleep: async () => {},
    }),
  );
  assert.equal(out.available, false);
  assert.match(out.motivo, /Tiempo agotado/);
  assert.match(out.motivo, /1 s/);
  assert.equal(scan.runs.filter((r) => r.cmd === "docker").length, 1, "el scanner se lanza una vez y no bloquea");
  assert.ok(!JSON.stringify(out).includes(TOKEN));
});

test("gate gestiona estados fallidos del análisis y del informe (CB-01)", async () => {
  const casos = [
    ["tarea fallida", { taskStatus: "FAILED" }, /quedó en estado FAILED/],
    ["tarea cancelada", { taskStatus: "CANCELED" }, /quedó en estado CANCELED/],
    ["estado ilegible", { taskStatus: "GARBAGE" }, /estado desconocido/],
    ["respuesta inválida de ce/task", { invalidTask: true }, /respuesta inválida al consultar el estado/],
  ];
  for (const [name, httpOpts, motivo] of casos) {
    const scan = fakeGateExec({ diff: DIFF });
    const out = JSON.parse(await gate(await gateRoot(), [], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: gateFetch(httpOpts).fn }));
    assert.equal(out.available, false, name);
    assert.match(out.motivo, motivo, name);
    assert.equal(out.blocking, undefined, `${name}: sin resultados parciales`);
    assert.equal(out.other, undefined, `${name}: sin resultados parciales`);
    assert.ok(!JSON.stringify(out).includes(TOKEN), name);
  }
  // Un informe sin ceTaskId no deja seguir el análisis.
  const sinId = await gateRoot();
  const out1 = JSON.parse(
    await gate(sinId, [], { exec: fakeGateExec({ report: "projectKey=x\n" }).exec, probe: fakeProbe().fn, fetchFn: gateFetch().fn }),
  );
  assert.equal(out1.available, false);
  assert.match(out1.motivo, /no trae ceTaskId/);
  // El informe viejo se retira antes de escanear: el scanner que no escribe el suyo no engaña con el anterior.
  const sinInforme = await gateRoot();
  const stale = join(sinInforme, ".scannerwork", "report-task.txt");
  mkdirSync(join(sinInforme, ".scannerwork"), { recursive: true });
  writeFileSync(stale, "ceTaskId=viejo-y-valido\n");
  const out2 = JSON.parse(await gate(sinInforme, [], { exec: fakeGateExec({ report: null }).exec, probe: fakeProbe().fn, fetchFn: gateFetch().fn }));
  assert.equal(out2.available, false);
  assert.match(out2.motivo, /El scanner no dejó \.scannerwork\/report-task\.txt/);
  // El scanner que falla: motivo redactado y sin el token.
  const out3 = JSON.parse(
    await gate(await gateRoot(), [], {
      exec: fakeGateExec({ scanFail: { message: "exit 1", stderr: `Error 401 con ${TOKEN}` } }).exec,
      probe: fakeProbe().fn,
      fetchFn: gateFetch().fn,
    }),
  );
  assert.equal(out3.available, false);
  assert.match(out3.motivo, /rechazó el token o no autoriza/);
  assert.match(out3.motivo, /\*\*\*\*/, "el token va redactado");
  assert.ok(!JSON.stringify(out3).includes(TOKEN));
});

test("gate no disponible si falla el diff o la búsqueda de problemas (CB-01)", async () => {
  const out = JSON.parse(await gate(await gateRoot(), [], { exec: fakeGateExec({ diffFail: true }).exec, probe: fakeProbe().fn, fetchFn: gateFetch().fn }));
  assert.equal(out.available, false);
  assert.match(out.motivo, /No se pudo obtener el diff de la PR/);
  assert.ok(!out.motivo.includes(TOKEN));
  const http = gateFetch({ invalidSearch: true });
  const out2 = JSON.parse(await gate(await gateRoot(), [], { exec: fakeGateExec({ diff: DIFF }).exec, probe: fakeProbe().fn, fetchFn: http.fn }));
  assert.equal(out2.available, false);
  assert.match(out2.motivo, /respuesta inválida al consultar los problemas/);
});

test("gate pagina sin duplicar ni omitir problemas (CB-02)", async () => {
  const mk = (key, line, message) => issue({ key, severity: "MAJOR", component: `${KEY}:src/app.py`, line, rule: "python:P1", message });
  const http = gateFetch({ pages: [[mk("P1", 2, "primero"), mk("P2", 2, "segundo")], [mk("P2", 2, "segundo"), mk("P3", 3, "tercero")]] });
  const out = JSON.parse(await gate(await gateRoot(), [], { exec: fakeGateExec({ diff: DIFF }).exec, probe: fakeProbe().fn, fetchFn: http.fn }));
  assert.equal(out.available, true);
  assert.deepEqual(out.other.map((f) => f.message), ["primero", "segundo", "tercero"], "ni duplica P2 ni omite P3");
  const searchCalls = http.calls.filter((c) => c.url.includes("/api/issues/search"));
  assert.deepEqual(searchCalls.map((c) => /[?&]p=(\d+)/.exec(c.url)[1]), ["1", "2"]);
  assert.ok(searchCalls.every((c) => c.url.includes("resolved=false")), "solo problemas abiertos");
  const componentes = decodeURIComponent(/[?&]components=([^&]*)/.exec(searchCalls[0].url)[1]).split(",");
  assert.deepEqual(componentes, [`${KEY}:src/app.py`, `${KEY}:src/nuevo.py`], "consulta los componentes de las rutas añadidas, no todo el proyecto");
});

test("gate consulta solo componentes del diff por lotes y pagina cada lote", async () => {
  const files = Array.from({ length: 60 }, (_, i) => `src/f${String(i).padStart(2, "0")}.py`);
  const diff = files.flatMap((file) => [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, "@@ -1,0 +2,1 @@", "+x = 1"]).join("\n");
  const mk = (key, file, message, severity = "MAJOR") => issue({ key, severity, component: `${KEY}:${file}`, line: 2, rule: "python:L1", message });
  const http = gateFetch({
    batches: {
      [`${KEY}:src/f00.py`]: [
        [mk("L1", "src/f00.py", "tanda 1 página 1"), mk("L2", "src/f01.py", "tanda 1 página 1 más")],
        [mk("L1", "src/f00.py", "repetido entre páginas"), mk("G1", "src/f49.py", "grave en la tanda 1", "CRITICAL")],
      ],
      [`${KEY}:src/f50.py`]: [[mk("L3", "src/f59.py", "tanda 2")]],
    },
  });
  const out = JSON.parse(await gate(await gateRoot(), [], { exec: fakeGateExec({ diff }).exec, probe: fakeProbe().fn, fetchFn: http.fn }));
  assert.equal(out.available, true);
  assert.deepEqual(out.other.map((f) => f.message), ["tanda 1 página 1", "tanda 1 página 1 más", "tanda 2"], "ni duplica el repetido ni omite las tandas");
  assert.deepEqual(out.blocking.map((f) => f.message), ["grave en la tanda 1"]);
  const searchCalls = http.calls.filter((c) => c.url.includes("/api/issues/search"));
  assert.equal(searchCalls.length, 3, "dos páginas de la primera tanda y una de la segunda");
  const tandas = searchCalls.map((c) => decodeURIComponent(/[?&]components=([^&]*)/.exec(c.url)[1]).split(","));
  assert.deepEqual(tandas[0], files.slice(0, 50).map((f) => `${KEY}:${f}`), "la primera tanda lleva 50 componentes del diff");
  assert.deepEqual(tandas[1], tandas[0], "la segunda página repite los componentes de su tanda");
  assert.deepEqual(tandas[2], files.slice(50).map((f) => `${KEY}:${f}`), "la última tanda lleva los 10 que sobran");
  assert.deepEqual(searchCalls.map((c) => /[?&]p=(\d+)/.exec(c.url)[1]), ["1", "2", "1"], "la paginación vuelve a empezar en cada tanda");
  assert.ok(searchCalls.every((c) => c.url.includes("resolved=false")), "solo problemas abiertos");
  assert.ok(searchCalls.every((c) => !c.url.includes("componentKeys=")), "ya no consulta todo el proyecto");
});

test("gate devuelve no disponible cuando un lote supera diez mil problemas", async () => {
  // Más de diez mil informados: la tanda se corta en la primera página, sin parciales ni página siguiente.
  const fuera = gateFetch({ searchTotal: 10_001 });
  const out = JSON.parse(await gate(await gateRoot(), [], { exec: fakeGateExec({ diff: DIFF }).exec, probe: fakeProbe().fn, fetchFn: fuera.fn }));
  assert.equal(out.available, false);
  assert.equal(out.motivo, "demasiados problemas abiertos en los ficheros de la PR para consultarlos");
  assert.equal(out.blocking, undefined, "sin resultados parciales");
  assert.equal(out.other, undefined, "sin resultados parciales");
  const fueraCalls = fuera.calls.filter((c) => c.url.includes("/api/issues/search"));
  assert.deepEqual(fueraCalls.map((c) => /[?&]p=(\d+)/.exec(c.url)[1]), ["1"], "no pide una página fuera del límite");
  // Diez mil justos siguen siendo consultables: el límite es exclusivo.
  const grave = (key) => issue({ key, severity: "CRITICAL", component: `${KEY}:src/app.py`, line: 3, rule: "python:L1", message: "en el límite" });
  const justo = gateFetch({ pages: [[grave("K1")]], searchTotal: 10_000 });
  const out2 = JSON.parse(await gate(await gateRoot(), [], { exec: fakeGateExec({ diff: DIFF }).exec, probe: fakeProbe().fn, fetchFn: justo.fn }));
  assert.equal(out2.available, true);
  assert.deepEqual(out2.blocking, [{ file: "src/app.py", line: 3, rule: "python:L1", message: "en el límite" }]);
  assert.deepEqual(out2.other, []);
});

test("gate no consulta problemas si no hay rutas añadidas", async () => {
  // Un diff que borra un fichero y quita líneas sin añadir ninguna: nada que consultar.
  const diff = [
    "diff --git a/src/borrado.py b/src/borrado.py",
    "deleted file mode 100644",
    "--- a/src/borrado.py",
    "+++ /dev/null",
    "@@ -1,2 +0,0 @@",
    "-vieja",
    "-vieja2",
    "diff --git a/src/leido.py b/src/leido.py",
    "--- a/src/leido.py",
    "+++ b/src/leido.py",
    "@@ -2,2 +2,0 @@",
    "-quitada",
    "-quitada2",
    "",
  ].join("\n");
  const scan = fakeGateExec({ diff });
  const http = gateFetch({ issues: [issue({ key: "N1", severity: "CRITICAL", component: `${KEY}:src/leido.py`, line: 2, rule: "python:S1", message: "no se consulta" })] });
  const out = JSON.parse(await gate(await gateRoot(), [], { exec: scan.exec, probe: fakeProbe().fn, fetchFn: http.fn }));
  assert.deepEqual(out, { available: true, blocking: [], other: [] }, "listas vacías");
  assert.equal(scan.runs.filter((r) => r.cmd === "docker").length, 1, "el scanner analiza el commit de la PR igualmente");
  assert.equal(http.calls.some((c) => c.url.includes("/api/ce/task")), true, "el análisis del commit se espera igual");
  assert.equal(http.calls.filter((c) => c.url.includes("/api/issues/search")).length, 0, "sin rutas añadidas no se llama a la API de problemas");
});

test("la entrada del gate fija los códigos de salida: 0 sin Sonar, 2 por mal uso, 1 solo con graves (RF-04)", () => {
  const scriptPath = fileURLToPath(new URL("scripts/setup-sonarqube.mjs", SKILL));
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  const sinSonar = spawnSync(process.execPath, [scriptPath, "gate", "--base", SHA, "--head", SHA, "--root", root], { encoding: "utf8" });
  assert.equal(sinSonar.status, 0, "no disponible sale con 0 y no bloquea la revisión");
  const out = JSON.parse(sinSonar.stdout);
  assert.equal(out.available, false);
  assert.match(out.motivo, /no está activado/);
  const malUso = spawnSync(process.execPath, [scriptPath, "gate", "--root", root], { encoding: "utf8" });
  assert.equal(malUso.status, 2);
  assert.match(malUso.stderr, /Falta --base/);
  // El 1 solo sale con Sonar disponible y graves: la entrada lo fija al leer el JSON del gate.
  assert.match(SCRIPT, /process\.argv\[2\] === "gate"/);
  assert.match(SCRIPT, /result\.available && Array\.isArray\(result\.blocking\) && result\.blocking\.length > 0\) process\.exitCode = 1/);
});

// --- reset ---

test("reset quita los íntegros, conserva el editado y no toca tests ajenos (Escenario 9)", async () => {
  const root = project({ files: PY });
  await apply(root);
  writeFileSync(join(root, PROPERTIES_REL), readFileSync(join(root, PROPERTIES_REL), "utf8") + "sonar.extra=1\n");
  writeFileSync(join(root, "tests/test_mio.py"), "def test_mio():\n    assert True\n");
  const r = JSON.parse(await run(["reset", "--root", root], {}));
  // Las rutas del otro ecosistema salen «ausente»: no se listan.
  assert.deepEqual(byPath(r.files.filter((f) => f.result !== "ausente")), { [COMPOSE_REL]: "quitado", [PROPERTIES_REL]: "conservado", "tests/conftest.py": "quitado", "tests/test_ejemplo.py": "quitado" });
  assert.equal(existsSync(join(root, COMPOSE_REL)), false);
  assert.equal(existsSync(join(root, PROPERTIES_REL)), true, "el editado queda");
  assert.equal(readFileSync(join(root, "tests/test_mio.py"), "utf8"), "def test_mio():\n    assert True\n", "el test de la persona queda");
  assert.equal(existsSync(join(root, "tests/conftest.py")), false);
  assert.equal(existsSync(join(root, "tests")), true, "tests/ conserva el test ajeno");
  assert.ok(r.warnings.some((w) => /sonar-project\.properties está editado/.test(w)));
});

test("reset quita la carpeta tests/ solo si queda vacía, con el esqueleto de Node", async () => {
  const root = project({ files: NODE });
  await apply(root);
  const r = JSON.parse(await run(["reset", "--root", root], {}));
  assert.equal(byPath(r.files)[PROPERTIES_REL], "quitado");
  assert.equal(existsSync(join(root, "tests")), false, "la carpeta vacía desaparece");
  assert.ok(r.dirs.some((d) => d.path === "tests/fixtures/" && d.result === "quitado"));
});

test("reset sin nada que quitar informa de ausentes y no falla", async () => {
  const root = project({ files: PY });
  const r = JSON.parse(await run(["reset", "--root", root], {}));
  assert.ok(r.files.every((f) => f.result === "ausente"));
  assert.deepEqual(r.dirs, []);
});

// --- Ficheros: ningún secreto en disco ni en salida ---

test("ningún valor de SONAR_TOKEN aparece en ficheros ni en la salida de detect, apply y analyze", async () => {
  const root = project({ files: PY, env: `SONAR_TOKEN=${TOKEN}\n` });
  const outs = [];
  outs.push(await run(["detect", "--root", root], { probe: fakeProbe().fn, fetchFn: fakeFetch().fn, processEnv: {} }));
  outs.push(await apply(root, [], { processEnv: {} }));
  outs.push(await run(["analyze", "--root", root], { exec: fakeScan().exec, probe: fakeProbe().fn, fetchFn: fakeFetch().fn, processEnv: {} }));
  for (const out of outs) assert.ok(!out.includes(TOKEN));
  for (const rel of walk(root)) {
    const full = join(root, String(rel));
    if (!statSync(full).isFile() || String(rel) === ".env") continue;
    assert.ok(!readFileSync(full, "utf8").includes(TOKEN), String(rel));
  }
  for (const rel of [PROPERTIES_REL, COMPOSE_REL, "tests/conftest.py", "tests/test_ejemplo.py"]) {
    assert.ok(!readFileSync(join(root, rel), "utf8").includes(TOKEN), rel);
  }
});

test("la plantilla renderizada del compose y del properties conservan la marca y no dejan variables sin rellenar", async () => {
  const root = project({ files: PY });
  await apply(root);
  for (const rel of [PROPERTIES_REL, COMPOSE_REL]) {
    const text = readFileSync(join(root, rel), "utf8");
    assert.doesNotMatch(text, /\{\{[A-Z_]+\}\}/, rel);
    assert.equal(fileState(text), "igual", rel);
  }
  assert.ok(readFileSync(join(root, COMPOSE_REL), "utf8").startsWith("# setup-sonarqube sha256="));
  assert.ok(existsSync(ASSETS_DIR));
});
