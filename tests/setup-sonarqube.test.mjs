// Tests de la skill setup-sonarqube (solo local): probe falso, fetch falso, scanner falso y binarios falsos en PATH.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
