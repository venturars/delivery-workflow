import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadProfiles,
  resolveModel,
  proposeAll,
  parseCursorModels,
  normalizeChoice,
  isModelShape,
  reviewPair,
  baseModel,
} from "../.apm/skills/configure-models/scripts/configure-models.mjs";

const FIXTURES = fileURLToPath(new URL("./fixtures/configure-models/", import.meta.url));
const AGENTS = fileURLToPath(new URL("../.apm/agents/", import.meta.url));
const AGENT_COUNT = readdirSync(AGENTS).length;
const profiles = loadProfiles();
const cursorOutput = readFileSync(join(FIXTURES, "cursor-agent-models.txt"), "utf8");
// Codex lee su caché de modelos en CODEX_HOME (o ~/.codex). Se aísla en un directorio vacío para que el test no
// dependa de la caché real de esta máquina (que trae modelos propios).
process.env.CODEX_HOME = mkdtempSync(join(tmpdir(), "cm-codex-home-"));

test("los agentes del catálogo son exactamente los archivos de .apm/agents", () => {
  const files = readdirSync(AGENTS)
    .filter((f) => f.endsWith(".agent.md"))
    .map((f) => f.replace(/\.agent\.md$/, ""))
    .sort();
  assert.deepEqual(Object.keys(profiles.agents).sort(), files);
});

test("cada agente tiene un nivel que existe y una explicación", () => {
  for (const [name, { tier, why }] of Object.entries(profiles.agents)) {
    assert.ok(profiles.tiers[tier], `${name}: nivel desconocido ${tier}`);
    assert.ok(why.length > 5, `${name}: falta el motivo`);
  }
});

test("los fixtures no llevan correos ni datos de la cuenta", () => {
  for (const file of readdirSync(FIXTURES)) {
    const text = readFileSync(join(FIXTURES, file), "utf8");
    assert.ok(!text.includes("@"), `${file} contiene una @`);
    assert.ok(!text.includes(process.env.HOME ?? "\0"), `${file} contiene la ruta personal`);
  }
});

test("el parser de Cursor lee la salida real de cursor-agent models", () => {
  const models = parseCursorModels(cursorOutput);
  const ids = models.map((m) => m.id);
  assert.ok(ids.includes("composer-2.5"));
  assert.ok(ids.includes("grok-4.7-medium"));
  assert.ok(ids.includes("cursor-grok-4.6-medium"));
  assert.ok(ids.every((id) => !/\s/.test(id) && !id.includes("[")), "ids sin variantes entre corchetes");
  assert.ok(!ids.includes("Tip:"));
});

test("sin la cabecera «Available models» el parser no inventa modelos", () => {
  assert.deepEqual(parseCursorModels(""), []);
  assert.deepEqual(parseCursorModels("Starting login process...\nfoo - bar"), []);
});

test("cada nivel elige la versión más alta y, dentro de ella, la variante de esfuerzo más baja", () => {
  const models = parseCursorModels(cursorOutput);
  // grok-4.7-low y sus variantes «fast» son ligeros: el pesado toma medium, no high ni xhigh.
  assert.equal(resolveModel(profiles, "cursor", "heavy", models), "grok-4.7-medium");
  assert.equal(resolveModel(profiles, "cursor", "light", models), "grok-4.7-low");
  // Una versión más alta de otra familia gana al grok 4.7.
  const withOpus = [{ id: "claude-opus-4-8" }, ...models];
  assert.equal(resolveModel(profiles, "cursor", "heavy", withOpus), "claude-opus-4-8");
});

test("sin modelos detectados no se propone ninguno y todos heredan", () => {
  const proposal = proposeAll(profiles, "cursor", []);
  assert.equal(proposal.length, AGENT_COUNT);
  assert.ok(proposal.every((p) => p.model === null));
});

test("la propuesta lleva nivel y motivo por agente", () => {
  const proposal = proposeAll(profiles, "cursor", parseCursorModels(cursorOutput));
  const cd = proposal.find((p) => p.agent === "concept-developer");
  assert.equal(cd.tier, "heavy");
  assert.match(cd.why, /spec/);
});

test("un modelo a mano se valida y «inherit» o vacío significan heredar", () => {
  assert.equal(normalizeChoice("grok-4.7-medium"), "grok-4.7-medium");
  assert.equal(normalizeChoice("claude-opus-4-8[effort=high]"), "claude-opus-4-8[effort=high]");
  assert.equal(normalizeChoice(""), null);
  assert.equal(normalizeChoice("INHERIT"), null);
  assert.equal(normalizeChoice(undefined), null);
  assert.throws(() => normalizeChoice("a b"), /no válido/);
  assert.throws(() => normalizeChoice('x"\nname: y'), /no válido/);
  assert.equal(isModelShape("-x"), false);
});

// --- Detección ---

import { mkdtempSync, writeFileSync, chmodSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { detectCursor, detect, runCommand, toolsPresent } from "../.apm/skills/configure-models/scripts/configure-models.mjs";

const fake = (table) => async (command, args) => table[`${command} ${args.join(" ")}`] ?? { status: "missing", stdout: "" };

test("detecta los modelos con cursor-agent --list-models", async () => {
  const d = await detectCursor({ run: fake({ "cursor-agent --list-models": { status: "ok", stdout: cursorOutput } }) });
  assert.equal(d.status, "ok");
  assert.ok(d.models.some((m) => m.id === "composer-2.5"));
});

test("prueba --list-models antes que «models» y nunca lanza el binario genérico agent", async () => {
  const calls = [];
  const run = async (command, args) => {
    calls.push(`${command} ${args[0]}`);
    return { status: "ok", stdout: "" };
  };
  await detectCursor({ run });
  assert.deepEqual(calls, ["cursor-agent --list-models", "cursor-agent models"]);
});

test("si --list-models no existe en un cursor-agent viejo, usa «models»", async () => {
  const d = await detectCursor({ run: fake({ "cursor-agent --list-models": { status: "error", stdout: "" }, "cursor-agent models": { status: "ok", stdout: cursorOutput } }) });
  assert.equal(d.status, "ok");
});

test("sin ningún comando el estado es desconocido y lo dice", async () => {
  const d = await detectCursor({ run: fake({}) });
  assert.equal(d.status, "unknown");
  assert.deepEqual(d.models, []);
  assert.match(d.reason, /no está instalado/);
});

test("un tiempo agotado es desconocido y no se reintenta con el mismo comando", async () => {
  const calls = [];
  const run = async (command, args) => {
    calls.push(`${command} ${args[0]}`);
    return { status: "timeout", stdout: "" };
  };
  const d = await detectCursor({ run });
  assert.equal(d.status, "unknown");
  assert.match(d.reason, /iniciar sesión/);
  assert.deepEqual(calls, ["cursor-agent --list-models"]);
});

test("una salida que no es una lista de modelos es desconocido", async () => {
  const d = await detectCursor({ run: fake({ "cursor-agent --list-models": { status: "ok", stdout: "Starting login process...\n" } }) });
  assert.equal(d.status, "unknown");
  assert.match(d.reason, /no devolvió una lista/);
});

test("runCommand corta un comando que no responde", async () => {
  const started = Date.now();
  const result = await runCommand(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { timeout: 300, cwd: tmpdir() });
  assert.equal(result.status, "timeout");
  assert.ok(Date.now() - started < 5000);
});

test("runCommand distingue comando ausente, error y éxito", async () => {
  assert.equal((await runCommand("no-existe-este-comando-xyz", [])).status, "missing");
  assert.equal((await runCommand("sh", ["-c", "exit 3"])).status, "error");
  const ok = await runCommand("sh", ["-c", "echo hola"]);
  assert.equal(ok.status, "ok");
  assert.equal(ok.stdout.trim(), "hola");
});

test("solo se detectan las herramientas con carpeta de agentes", () => {
  const root = mkdtempSync(join(tmpdir(), "cm-"));
  assert.deepEqual(toolsPresent(profiles, root), []);
  mkdirSync(join(root, ".cursor", "agents"), { recursive: true });
  assert.deepEqual(toolsPresent(profiles, root), ["cursor"]);
});

test("detect junta modelos y propuesta por herramienta", async () => {
  const [r] = await detect({ tools: ["cursor"], run: fake({ "cursor-agent --list-models": { status: "ok", stdout: cursorOutput } }) });
  assert.equal(r.tool, "cursor");
  assert.equal(r.proposal.length, AGENT_COUNT);
  // El estándar toma otra base que el pesado (grok-4.7): la siguiente versión de capacidad.
  assert.equal(r.proposal.find((p) => p.agent === "code-tester").model, "cursor-grok-4.6-medium");
});

test("sin modelos detectados ninguna propuesta lleva modelo", async () => {
  const [r] = await detect({ tools: ["cursor"], run: fake({}) });
  assert.ok(r.proposal.every((p) => p.model === null));
});

// --- Escribir y deshacer ---

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, rmSync, statSync } from "node:fs";
import {
  setModelMd,
  getModelMd,
  planChoices as planChoicesRaw,
  parseArgs,
  run,
  statusLine,
  STATE_FILE,
} from "../.apm/skills/configure-models/scripts/configure-models.mjs";


// Un proveedor con la base declarada: los tests de elección parten de que ya lo está.
const BASIS = { basis: "eee", source: "https://example.invalid/dpa", date: "2026-12-04" };
const declaredState = () => ({
  version: 1,
  tools: {},
  transfers: Object.fromEntries(["cursor", "claude", "codex"].map((tool) => [tool, { [profiles.tools[tool].vendor]: BASIS }])),
});
// «Todos los proveedores declarados»: cualquier nombre tiene base.
const allDeclared = new Proxy({}, { get: () => BASIS });
const planChoices = (args) => planChoicesRaw({ transfers: allDeclared, ...args });
const declare = (root) => writeFileSync(join(root, ".git", STATE_FILE), `${JSON.stringify(declaredState())}\n`);

const AGENT = `---\nname: code-tester\ndescription: "Abre la rama."\nskills:\n  - issue-spec\n---\n# Cuerpo\nmodel: no es del frontmatter\n`;

test("setModelMd añade la línea tras name y no toca el cuerpo", () => {
  const out = setModelMd(AGENT, "composer-2.5");
  assert.equal(out, AGENT.replace("name: code-tester\n", "name: code-tester\nmodel: composer-2.5\n"));
  assert.equal(getModelMd(out), "composer-2.5");
});

test("setModelMd es idempotente y null devuelve el original", () => {
  const once = setModelMd(AGENT, "composer-2.5");
  assert.equal(setModelMd(once, "composer-2.5"), once);
  assert.equal(setModelMd(once, null), AGENT);
  assert.equal(setModelMd(AGENT, null), AGENT);
});

test("setModelMd reemplaza una línea model que ya existe", () => {
  const edited = setModelMd(AGENT, "viejo");
  const out = setModelMd(edited, "nuevo");
  assert.equal(getModelMd(out), "nuevo");
  assert.equal(out.split("\n---\n")[0].match(/^model:/gm).length, 1);
});

test("setModelMd respeta los saltos de línea CRLF", () => {
  const crlf = AGENT.replace(/\n/g, "\r\n");
  const out = setModelMd(crlf, "composer-2.5");
  assert.ok(out.includes("name: code-tester\r\nmodel: composer-2.5\r\n"));
  assert.equal(setModelMd(out, null), crlf);
});

test("un archivo sin frontmatter da un error claro", () => {
  assert.throws(() => setModelMd("hola", "x"), /frontmatter/);
});

const SAVED_DETECTION = (status, ids) => ({ status, models: ids.map((id) => ({ id })), reason: "no está instalado" });

test("lo guardado sigue valiendo si está en la lista", () => {
  const { choices, source } = planChoices({
    profiles, tool: "cursor", detection: SAVED_DETECTION("ok", ["composer-2.5", "grok-4.7-medium"]),
    saved: { "code-tester": "grok-4.7-medium" },
  });
  assert.equal(choices["code-tester"], "grok-4.7-medium");
  assert.equal(source["code-tester"], "guardado");
});

test("lo guardado que ya no está en la lista se sustituye por la propuesta", () => {
  const { choices, notes } = planChoices({
    profiles, tool: "cursor", detection: SAVED_DETECTION("ok", ["composer-2.5"]),
    saved: { "code-tester": "grok-4.7-medium" },
  });
  assert.equal(choices["code-tester"], "composer-2.5");
  assert.ok(notes.some((n) => n.includes("ya no está en la lista")));
});

test("si no se pudo detectar, lo guardado se respeta aunque sea a mano", () => {
  const { choices, notes } = planChoices({
    profiles, tool: "cursor", detection: SAVED_DETECTION("unknown", []),
    saved: { "code-tester": "modelo-a-mano" },
  });
  assert.equal(choices["code-tester"], "modelo-a-mano");
  assert.equal(choices["code-developer"], null);
  assert.match(notes[0], /No se pudo leer la lista/);
  assert.ok(notes.some((n) => n.includes("Ningún agente lleva modelo")) === false);
});

test("--set pisa lo guardado, avisa si no está en la lista y rechaza agentes desconocidos", () => {
  const detection = SAVED_DETECTION("ok", ["composer-2.5"]);
  const { choices, notes } = planChoices({ profiles, tool: "cursor", detection, saved: null, overrides: { "concept-tester": "otro-modelo", "code-tester": "inherit" } });
  assert.equal(choices["concept-tester"], "otro-modelo");
  assert.equal(choices["code-tester"], null);
  assert.ok(notes.some((n) => n.includes("otro-modelo") && n.includes("sin avisar")));
  assert.throws(() => planChoices({ profiles, tool: "cursor", detection, saved: null, overrides: { fantasma: "x" } }), /desconocido/);
});

// Un proyecto desechable con git y los agentes copiados como los despliega apm.
function project({ commit = false, declared = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "cm-proj-"));
  const sh = (...a) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  sh("init", "-q");
  sh("config", "user.email", "t@example.invalid");
  sh("config", "user.name", "t");
  mkdirSync(join(root, ".cursor", "agents"), { recursive: true });
  for (const f of readdirSync(AGENTS)) {
    copyFileSync(join(AGENTS, f), join(root, ".cursor", "agents", f.replace(".agent.md", ".md")));
  }
  if (declared) declare(root);
  if (commit) {
    sh("add", "-A");
    sh("commit", "-q", "-m", "x");
  }
  return root;
}

const snapshot = (root) =>
  Object.fromEntries(readdirSync(join(root, ".cursor", "agents")).map((f) => [f, readFileSync(join(root, ".cursor", "agents", f), "utf8")]));
const withModels = fake({ "cursor-agent --list-models": { status: "ok", stdout: cursorOutput } });
const exec = async (root, args, runner = withModels) => JSON.parse(await run([...args, "--root", root], { run: runner }));

test("apply escribe el modelo en todos los agentes y dos veces da los mismos archivos", async () => {
  const root = project();
  const [r1] = await exec(root, ["apply"]);
  assert.equal(r1.agents.length, AGENT_COUNT);
  const first = snapshot(root);
  assert.equal(getModelMd(first["concept-developer.md"]), "grok-4.7-medium");
  assert.equal(getModelMd(first["code-tester.md"]), "cursor-grok-4.6-medium");
  const [r2] = await exec(root, ["apply"]);
  assert.ok(r2.agents.every((a) => a.result === "igual"));
  assert.deepEqual(snapshot(root), first);
});

test("reset deja los archivos como estaban y borra lo guardado", async () => {
  const root = project();
  const original = snapshot(root);
  await exec(root, ["apply"]);
  const state = join(root, ".git", STATE_FILE);
  assert.ok(existsSync(state));
  if (process.platform !== "win32") assert.equal(statSync(state).mode & 0o777, 0o600);
  await exec(root, ["reset"]);
  assert.deepEqual(snapshot(root), original);
  assert.deepEqual(JSON.parse(readFileSync(state, "utf8")).tools, {}, "no queda ninguna elección");
});

test("sin modelos detectados los agentes quedan sin model y la salida lo dice", async () => {
  const root = project();
  const original = snapshot(root);
  const [r] = await exec(root, ["apply"], fake({}));
  assert.deepEqual(snapshot(root), original);
  assert.ok(r.agents.every((a) => a.model === null));
  assert.ok(r.notes.some((n) => n.includes("Ningún agente lleva modelo")));
  assert.ok(r.notes.some((n) => n.includes("No se pudo leer la lista")));
});

test("apply sin argumentos tras apm install vuelve a poner lo guardado, sin preguntar", async () => {
  const root = project();
  await exec(root, ["apply", "--set", "concept-tester=modelo-a-mano", "--set", "code-tester=inherit"], fake({}));
  const configured = snapshot(root);
  for (const f of Object.keys(configured)) copyFileSync(join(AGENTS, f.replace(".md", ".agent.md")), join(root, ".cursor", "agents", f)); // apm install borra las líneas
  assert.notDeepEqual(snapshot(root), configured);
  await exec(root, ["apply"], fake({}));
  assert.deepEqual(snapshot(root), configured);
});

test("--set escribe el modelo a mano y inherit lo quita", async () => {
  const root = project();
  const [r] = await exec(root, ["apply", "--set", "concept-tester=grok-4.7-medium", "--set", "code-tester=inherit"]);
  const files = snapshot(root);
  assert.equal(getModelMd(files["concept-tester.md"]), "grok-4.7-medium");
  assert.equal(getModelMd(files["code-tester.md"]), null);
  assert.equal(r.agents.find((a) => a.agent === "concept-tester").source, "manual");
});

test("--set con un modelo de forma rara se rechaza y no escribe nada", async () => {
  const root = project();
  const original = snapshot(root);
  await assert.rejects(exec(root, ["apply", "--set", "concept-tester=a b"]), /no válido/);
  assert.deepEqual(snapshot(root), original);
});

test("sin carpeta de agentes apply explica qué hacer", async () => {
  const root = mkdtempSync(join(tmpdir(), "cm-vacio-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  await assert.rejects(run(["apply", "--root", root], { run: withModels }), /apm install/);
});

test("status: sin configurar, configurado y desincronizado", async () => {
  const root = project();
  const status = () => statusLine({ profiles, env: {}, root, tool: "cursor" });
  assert.match(status(), /^sin configurar \(ejecuta \/configure-models\)$/);
  await exec(root, ["apply"]);
  assert.match(status(), new RegExp(`^configurado \\(cursor ${AGENT_COUNT}/${AGENT_COUNT}\\)$`));
  copyFileSync(join(AGENTS, "concept-tester.agent.md"), join(root, ".cursor", "agents", "concept-tester.md"));
  assert.match(status(), new RegExp(`^desincronizado \\(cursor ${AGENT_COUNT - 1}/${AGENT_COUNT}\\): ejecuta /configure-models para volver a aplicarlo$`));
  await exec(root, ["apply"]);
  assert.match(status(), new RegExp(`^configurado \\(cursor ${AGENT_COUNT}/${AGENT_COUNT}\\)$`));
});

test("status no falla sin repo, sin carpeta de agentes ni fichero de elecciones", () => {
  const sinGit = mkdtempSync(join(tmpdir(), "cm-sg-"));
  for (const tool of ["opencode", "claude", "cursor", "codex"]) {
    assert.equal(
      statusLine({ profiles, env: {}, root: sinGit, tool }),
      `sin configurar (no hay carpeta de agentes de ${profiles.tools[tool].name}; ejecuta apm install --target ${tool})`,
    );
  }
  mkdirSync(join(sinGit, ".cursor", "agents"), { recursive: true });
  assert.equal(statusLine({ profiles, env: {}, root: sinGit, tool: "cursor" }), "sin configurar (no es un repositorio git)");
  const sinElecciones = project({ declared: false });
  assert.match(statusLine({ profiles, env: {}, root: sinElecciones, tool: "cursor" }), /^sin configurar \(ejecuta \/configure-models\)$/);
});

test("detect por la CLI devuelve la propuesta en JSON", async () => {
  const [r] = await exec(project(), ["detect"]);
  assert.equal(r.tool, "cursor");
  assert.equal(r.status, "ok");
  assert.equal(r.proposal.length, AGENT_COUNT);
});

test("detect parte de lo guardado: tras guardar, la propuesta es lo guardado", async () => {
  const root = project();
  await exec(root, ["apply", "--set", "concept-tester=grok-4.7-medium"]);
  const [r] = await exec(root, ["detect"]);
  assert.equal(r.saved, true);
  const pr = r.proposal.find((p) => p.agent === "concept-tester");
  assert.equal(pr.model, "grok-4.7-medium");
  assert.equal(pr.source, "guardado");
});

test("detect sin nada guardado marca la propuesta como tal", async () => {
  const [r] = await exec(project(), ["detect"]);
  assert.equal(r.saved, false);
  assert.ok(r.proposal.every((p) => p.source === "propuesta"));
});

// --- Claude Code y Codex ---

import {
  parseClaudeAuth,
  readAvailableModels,
  detectClaude,
  parseCodexModels,
  detectCodex,
  setModelToml,
  getModelToml,
} from "../.apm/skills/configure-models/scripts/configure-models.mjs";

const claudeAuth = readFileSync(join(FIXTURES, "claude-auth-status.json"), "utf8");
// Hecho a mano: no había Codex para capturar la salida real de `codex debug models`.
const codexSample = readFileSync(join(FIXTURES, "codex-models.hecho-a-mano.json"), "utf8");
const emptyHome = () => mkdtempSync(join(tmpdir(), "cm-home-"));

test("el parser de Claude lee la salida real de claude auth status", () => {
  assert.deepEqual(parseClaudeAuth(claudeAuth), { loggedIn: true, plan: "pro" });
  assert.equal(parseClaudeAuth("no es json"), null);
  assert.equal(parseClaudeAuth("{}"), null);
});

test("Claude propone sus alias con el plan cuando hay sesión", async () => {
  const d = await detectClaude({ run: fake({ "claude auth status": { status: "ok", stdout: claudeAuth } }), root: emptyHome(), home: emptyHome(), profile: profiles.tools.claude });
  assert.equal(d.status, "ok");
  assert.deepEqual(d.models.map((m) => m.id), ["opus", "sonnet", "haiku"]);
  assert.equal(d.plan, "pro");
});

test("availableModels limita los alias; con varios archivos se juntan (unión, como hace Claude Code)", () => {
  const root = emptyHome();
  const home = emptyHome();
  mkdirSync(join(root, ".claude"));
  mkdirSync(join(home, ".claude"));
  assert.equal(readAvailableModels({ root, home }), null);
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ model: "sonnet", availableModels: ["sonnet", "haiku"] }));
  assert.deepEqual(readAvailableModels({ root, home }), ["sonnet", "haiku"]);
  writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ availableModels: ["haiku", "opus"] }));
  assert.deepEqual(readAvailableModels({ root, home }), ["haiku", "opus", "sonnet"]);
});

test("Claude con availableModels solo ofrece esos modelos", async () => {
  const root = emptyHome();
  mkdirSync(join(root, ".claude"));
  writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ availableModels: ["sonnet", "haiku"] }));
  const d = await detectClaude({ run: fake({ "claude auth status": { status: "ok", stdout: claudeAuth } }), root, home: emptyHome(), profile: profiles.tools.claude });
  assert.deepEqual(d.models.map((m) => m.id), ["sonnet", "haiku"]);
  assert.equal(resolveModel(profiles, "claude", "heavy", d.models), "sonnet");
});

test("Claude sin sesión, sin comando, con fallo o con salida rara es desconocido y lo dice", async () => {
  const base = { root: emptyHome(), home: emptyHome(), profile: profiles.tools.claude };
  const out = async (table) => detectClaude({ ...base, run: fake(table) });
  assert.match((await out({ "claude auth status": { status: "ok", stdout: '{"loggedIn": false}' } })).reason, /iniciado sesión/);
  assert.match((await out({})).reason, /no está instalado/);
  assert.match((await out({ "claude auth status": { status: "timeout", stdout: "" } })).reason, /a tiempo/);
  assert.match((await out({ "claude auth status": { status: "ok", stdout: "hola" } })).reason, /no se entendió/);
  assert.deepEqual((await out({})).models, []);
});

test("cada nivel de Claude elige su alias", () => {
  const models = ["opus", "sonnet", "haiku"].map((id) => ({ id }));
  assert.equal(resolveModel(profiles, "claude", "heavy", models), "opus");
  assert.equal(resolveModel(profiles, "claude", "light", models), "haiku");
  // El estándar toma otra base que el pesado: se elige con la propuesta completa, no con un nivel suelto.
  const standard = proposeAll(profiles, "claude", models).find((p) => p.agent === "code-developer");
  assert.equal(standard.model, "sonnet");
});

const TOML = `name = "code-tester"\ndescription = "Abre la rama."\ndeveloper_instructions = "# Subagente\\n\\nHaz esto."\n`;

test("setModelToml añade la clave tras name, es idempotente y null devuelve el original", () => {
  const once = setModelToml(TOML, "gpt-5.1-codex");
  assert.equal(once, TOML.replace('name = "code-tester"\n', 'name = "code-tester"\nmodel = "gpt-5.1-codex"\n'));
  assert.equal(getModelToml(once), "gpt-5.1-codex");
  assert.equal(setModelToml(once, "gpt-5.1-codex"), once);
  assert.equal(setModelToml(once, null), TOML);
  assert.equal(getModelToml(TOML), null);
});

test("setModelToml reemplaza la clave y no toca model dentro de tablas ni de cadenas multilínea", () => {
  const complex = `name = "a"\ndeveloper_instructions = """\nmodel = "no soy yo"\n"""\n\n[mcp_servers.x]\nmodel = "tampoco"\n`;
  const out = setModelToml(complex, "uno");
  assert.ok(out.includes('model = "no soy yo"') && out.includes('model = "tampoco"'));
  assert.equal(getModelToml(out), "uno");
  assert.equal(getModelToml(setModelToml(out, "dos")), "dos");
  assert.equal(setModelToml(out, null), complex);
});

test("setModelToml respeta CRLF", () => {
  const crlf = TOML.replace(/\n/g, "\r\n");
  assert.equal(setModelToml(setModelToml(crlf, "x"), null), crlf);
});

test("el parser de Codex acepta un objeto con models o una lista y salta los ocultos", () => {
  const ids = parseCodexModels(codexSample).map((m) => m.id);
  assert.deepEqual(ids, ["gpt-5.1-codex", "gpt-5.1-codex-mini", "gpt-5.1"]);
  assert.deepEqual(parseCodexModels('["gpt-a","gpt-b"]').map((m) => m.id), ["gpt-a", "gpt-b"]);
  assert.deepEqual(parseCodexModels("no es json"), []);
  assert.deepEqual(parseCodexModels('{"models": 3}'), []);
});

test("cada nivel de Codex elige su modelo", () => {
  const models = parseCodexModels(codexSample);
  assert.equal(resolveModel(profiles, "codex", "heavy", models), "gpt-5.1-codex");
  assert.equal(resolveModel(profiles, "codex", "light", models), "gpt-5.1-codex-mini");
});

test("Codex lee codex debug models y, si falla, la caché de ~/.codex", async () => {
  const ok = await detectCodex({ run: fake({ "codex debug models": { status: "ok", stdout: codexSample } }), home: emptyHome(), env: {} });
  assert.equal(ok.status, "ok");
  const home = emptyHome();
  mkdirSync(join(home, ".codex"));
  writeFileSync(join(home, ".codex", "models_cache.json"), codexSample);
  const cached = await detectCodex({ run: fake({}), home, env: {} });
  assert.equal(cached.status, "ok");
  assert.equal(cached.models.length, 3);
});

test("Codex sin comando ni caché es desconocido y dice por qué", async () => {
  const d = await detectCodex({ run: fake({}), home: emptyHome(), env: {} });
  assert.equal(d.status, "unknown");
  assert.match(d.reason, /no está instalado el comando codex/);
  const t = await detectCodex({ run: fake({ "codex debug models": { status: "timeout", stdout: "" } }), home: emptyHome(), env: {} });
  assert.match(t.reason, /iniciar sesión/);
});

// Un proyecto con los agentes de una herramienta, con el nombre y la extensión que deja apm.
function projectFor(tool) {
  const root = mkdtempSync(join(tmpdir(), "cm-proj-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  const { agentsDir, extension } = profiles.tools[tool];
  mkdirSync(join(root, agentsDir), { recursive: true });
  for (const name of Object.keys(profiles.agents)) {
    const body = extension === "toml" ? `name = "${name}"\ndescription = "d"\ndeveloper_instructions = "x"\n` : `---\nname: ${name}\ndescription: "d"\n---\ncuerpo\n`;
    writeFileSync(join(root, agentsDir, `${name}.${extension}`), body);
  }
  declare(root);
  return root;
}
const allRuns = fake({
  "cursor-agent --list-models": { status: "ok", stdout: cursorOutput },
  "claude auth status": { status: "ok", stdout: claudeAuth },
  "codex debug models": { status: "ok", stdout: codexSample },
});

test("apply en Claude Code escribe alias en .claude/agents", async () => {
  const root = projectFor("claude");
  const [r] = await exec(root, ["apply"], allRuns);
  assert.equal(r.tool, "claude");
  const text = (a) => readFileSync(join(root, ".claude", "agents", `${a}.md`), "utf8");
  assert.equal(getModelMd(text("concept-developer")), "opus");
  assert.equal(getModelMd(text("code-developer")), "sonnet");
  assert.equal(getModelMd(text("code-tester")), "sonnet");
});

test("apply en Codex escribe model en los .toml, es idempotente y reset lo deshace", async () => {
  const root = projectFor("codex");
  const file = (a) => join(root, ".codex", "agents", `${a}.toml`);
  const original = readFileSync(file("concept-tester"), "utf8");
  await exec(root, ["apply"], allRuns);
  const first = readFileSync(file("concept-tester"), "utf8");
  // concept-tester es estándar: toma la otra base (gpt-5.1), no la del pesado (gpt-5.1-codex).
  assert.equal(getModelToml(first), "gpt-5.1");
  assert.equal(getModelToml(readFileSync(file("concept-developer"), "utf8")), "gpt-5.1-codex");
  await exec(root, ["apply"], allRuns);
  assert.equal(readFileSync(file("concept-tester"), "utf8"), first);
  await exec(root, ["reset"], allRuns);
  assert.equal(readFileSync(file("concept-tester"), "utf8"), original);
});

test("con las tres herramientas, apply y status las cubren a todas", async () => {
  const root = projectFor("cursor");
  for (const tool of ["claude", "codex"]) {
    const { agentsDir, extension } = profiles.tools[tool];
    mkdirSync(join(root, agentsDir), { recursive: true });
    const other = projectFor(tool);
    for (const f of readdirSync(join(other, agentsDir))) copyFileSync(join(other, agentsDir, f), join(root, agentsDir, f));
    assert.ok(extension);
  }
  // projectFor("cursor") escribió el frontmatter md; las tres carpetas existen
  assert.deepEqual(toolsPresent(profiles, root), ["cursor", "claude", "codex"]);
  const results = await exec(root, ["apply"], allRuns);
  assert.deepEqual(results.map((r) => r.tool), ["cursor", "claude", "codex"]);
  for (const tool of ["cursor", "claude", "codex"]) {
    assert.match(
      statusLine({ profiles, env: {}, root, tool }),
      new RegExp(`^configurado \\(${tool} ${AGENT_COUNT}/${AGENT_COUNT}[;)]`),
    );
  }
  const only = await exec(root, ["apply", "--target", "claude"], allRuns);
  assert.equal(only.length, 1);
  await assert.rejects(exec(project(), ["apply", "--target", "codex"], allRuns), /codex/);
});

test("--target rechaza una herramienta que no existe", async () => {
  await assert.rejects(exec(project(), ["apply", "--target", "vim"]), /Herramienta desconocida/);
});

test("--set sin --target con varias herramientas se rechaza y no escribe nada", async () => {
  const root = projectFor("cursor");
  mkdirSync(join(root, ".claude", "agents"), { recursive: true });
  await assert.rejects(exec(root, ["apply", "--set", "concept-tester=composer-2.5"], allRuns), /--target/);
  const ok = await exec(root, ["apply", "--target", "cursor", "--set", "concept-tester=composer-2.5"], allRuns);
  assert.equal(ok.length, 1);
});

test("mini no coincide con gemini: un Gemini Pro no cae en el nivel ligero", () => {
  const models = ["gemini-3-pro", "gpt-5.1-codex-mini", "o4-mini"];
  assert.equal(resolveModel(profiles, "codex", "light", models), "gpt-5.1-codex-mini");
  assert.equal(resolveModel(profiles, "cursor", "light", ["gemini-3-pro"]), null);
  assert.equal(resolveModel(profiles, "cursor", "light", ["gemini-3-pro", "gpt-5-mini"]), "gpt-5-mini");
});

test("status: si ningún agente lleva modelo no dice «configurado» a secas", async () => {
  const root = project();
  await exec(root, ["apply", "--set", "code-developer=inherit"], fake({}));
  const line = statusLine({ profiles, env: {}, root, tool: "cursor" });
  assert.match(line, new RegExp(`^configurado, pero ningún agente lleva modelo \\(cursor ${AGENT_COUNT}/${AGENT_COUNT}\\): heredan el del chat$`));
  assert.doesNotMatch(line, /sin base de transferencia/);
});

test("Claude: la nota enseña el plan y cómo cambiar un alias", async () => {
  const d = await detectClaude({ run: fake({ "claude auth status": { status: "ok", stdout: readFileSync(join(FIXTURES, "claude-auth-status.json"), "utf8") } }), root: tmpdir(), home: tmpdir(), profile: profiles.tools.claude });
  assert.match(d.note, /Plan detectado: .*--set agente=sonnet/);
});

const TOML_ARRAY = [
  'name = "a"',
  "tools = [",
  '  ["x", "y"],',
  '  ["z"], # otro [',
  "]",
  'description = "d" # nota con [corchete',
  'inline = { k = ["v"] }',
  'developer_instructions = "texto con [ y ] dentro"',
  "",
  "[mcp_servers.x]",
  'model = "tampoco"',
  "",
].join("\n");

function tomlModelCount(text) {
  return text.split("\n").filter((l, n, all) => /^model\s*=/.test(l) && n < all.indexOf("[mcp_servers.x]")).length;
}

test("setModelToml no se confunde con arrays de varias líneas, comentarios con [ ni corchetes en cadenas", () => {
  const once = setModelToml(TOML_ARRAY, "uno");
  assert.equal(tomlModelCount(once), 1);
  assert.equal(getModelToml(once), "uno");
  assert.ok(once.includes('model = "tampoco"'));
  const twice = setModelToml(once, "dos");
  assert.equal(tomlModelCount(twice), 1);
  assert.equal(getModelToml(twice), "dos");
  assert.equal(setModelToml(twice, null), TOML_ARRAY);
});

test("setModelToml con un model puesto tras un array de varias líneas lo reemplaza, no lo duplica", () => {
  const text = 'name = "a"\ntools = [\n  ["x"],\n]\nmodel = "viejo"\n';
  const out = setModelToml(text, "nuevo");
  assert.equal(out.split("\n").filter((l) => /^model\s*=/.test(l)).length, 1);
  assert.equal(getModelToml(out), "nuevo");
});

test("setModelToml deja una sola clave model aunque el archivo ya tuviera dos", () => {
  const out = setModelToml('name = "a"\nmodel = "uno"\nmodel = "dos"\n', "tres");
  assert.equal(out.split("\n").filter((l) => /^model\s*=/.test(l)).length, 1);
  assert.equal(getModelToml(out), "tres");
});

// --- Lo guardado: nulos, modelos a mano y listas vacías ---

const codexDown = fake({});
const codexUp = fake({ "codex debug models": { status: "ok", stdout: codexSample } });

test("una detección fallida no guarda nulos: el siguiente apply ya propone", async () => {
  const root = projectFor("codex");
  await exec(root, ["apply"], codexDown);
  const [second] = await exec(root, ["apply"], codexUp);
  assert.equal(second.agents.find((a) => a.agent === "concept-developer").model, "gpt-5.1-codex");
  assert.equal(second.agents.find((a) => a.agent === "concept-developer").source, "propuesta");
});

test("--set x=inherit sí se guarda y se respeta", async () => {
  const root = projectFor("codex");
  await exec(root, ["apply", "--set", "concept-tester=inherit"], codexUp);
  const [again] = await exec(root, ["apply"], codexUp);
  const pr = again.agents.find((a) => a.agent === "concept-tester");
  assert.equal(pr.model, null);
  assert.equal(pr.source, "guardado");
});

test("tras un primer apply fallido no queda nada guardado: status dice sin configurar y detect no dice «guardado»", async () => {
  const root = projectFor("codex");
  await exec(root, ["apply"], codexDown);
  assert.match(statusLine({ profiles, env: {}, root }), /^sin configurar/);
  const [d] = JSON.parse(await run(["detect", "--root", root], { run: codexDown }));
  assert.equal(d.saved, false);
});

test("status con solo algunos agentes guardados no se rompe", async () => {
  const root = projectFor("codex");
  await exec(root, ["apply", "--set", "concept-tester=gpt-5.1-codex-mini"], codexDown);
  const line = statusLine({ profiles, env: {}, root, tool: "codex" });
  assert.match(line, new RegExp(`^(?:configurado|desincronizado) \\(codex \\d+/${AGENT_COUNT}\\)`));
  assert.doesNotMatch(line, /sin configurar|no se pudo detectar/);
});

test("un modelo escrito a mano que no está en la lista se mantiene en el siguiente apply", async () => {
  const root = projectFor("claude");
  await exec(root, ["apply", "--set", "concept-developer=claude-opus-4-1"], allRuns);
  const [again] = await exec(root, ["apply"], allRuns);
  const a = again.agents.find((x) => x.agent === "concept-developer");
  assert.equal(a.model, "claude-opus-4-1");
  assert.ok(again.notes.some((n) => n.includes("escrito a mano")));
  assert.equal(getModelMd(readFileSync(join(root, ".claude", "agents", "concept-developer.md"), "utf8")), "claude-opus-4-1");
});

test("un modelo propuesto que desaparece de la lista sigue reemplazándose", async () => {
  const root = projectFor("cursor");
  await exec(root, ["apply"], withModels);
  const reducido = fake({ "cursor-agent --list-models": { status: "ok", stdout: "Available models\n\ncomposer-2.5 - Composer 2.5\n" } });
  const [again] = await exec(root, ["apply"], reducido);
  assert.ok(again.agents.every((a) => a.model === null || a.model === "composer-2.5"));
});

test("una lista vacía es desconocido, no «sin modelos»", async () => {
  const [d] = await detect({ tools: ["cursor"], run: fake({ "cursor-agent --list-models": { status: "ok", stdout: "Available models\n\n" } }) });
  assert.equal(d.status, "unknown");
});

// --- --models: catálogo facilitado desde fuera cuando la herramienta no lo da ---
const noCursor = fake({});
const SESSION_MODELS = "grok-4.7-high-fast,claude-sonnet-5-5-high,claude-opus-5-5-high,composer-2.5-fast";

test("--models se lee separado por comas, repetido y sin duplicados", () => {
  const o = parseArgs(["detect", "--models", "a-1, b-2", "--models", "a-1,c.3"]);
  assert.deepEqual(o.models.map((m) => m.id), ["a-1", "b-2", "c.3"]);
  assert.deepEqual(parseArgs(["detect"]).models, []);
});

test("--models rechaza ids raros o vacíos", () => {
  assert.throws(() => parseArgs(["detect", "--models", "bueno,mal modelo"]), /no válido/);
  assert.throws(() => parseArgs(["detect", "--models", ""]), /--models espera/);
});

test("sin cursor-agent, detect con --models propone por nivel y no dice que falló", async () => {
  const root = project();
  const [d] = JSON.parse(await run(["detect", "--root", root, "--models", SESSION_MODELS], { run: noCursor }));
  assert.equal(d.status, "ok");
  const by = Object.fromEntries(d.proposal.map((p) => [p.agent, p.model]));
  // grok-4.7-high-fast y composer-2.5-fast llevan señal de velocidad: son ligeros, no de capacidad.
  // Con la misma versión, gana el orden de la lista: sonnet antes que opus.
  assert.equal(by["concept-developer"], "claude-sonnet-5-5-high");
  assert.equal(by["code-developer"], "claude-opus-5-5-high");
  assert.equal(by["code-tester"], "claude-opus-5-5-high");
  // Sin otra familia de capacidad, la segunda opinión queda sin modelo y las notas lo dicen.
  assert.equal(by["pr-second-reviewer"], null);
  assert.ok(d.notes.some((n) => n.includes("--models")));
  assert.ok(d.notes.some((n) => n.includes("pr-second-reviewer sin modelo")));
  assert.ok(!d.notes.some((n) => n.includes("No se pudo leer")));
});

test("sin cursor-agent, apply con --models escribe todos los agentes y lo guarda", async () => {
  const root = project();
  const [r] = await exec(root, ["apply", "--models", SESSION_MODELS], noCursor);
  assert.equal(r.agents.length, AGENT_COUNT);
  // pr-second-reviewer no tiene modelo: no hay otra familia de capacidad en el catálogo.
  assert.ok(r.agents.filter((a) => a.agent !== "pr-second-reviewer").every((a) => a.model !== null && a.result === "cambiado"));
  assert.equal(r.agents.find((a) => a.agent === "pr-second-reviewer").model, null);
  assert.equal(getModelMd(snapshot(root)["code-developer.md"]), "claude-opus-5-5-high");
  assert.match(statusLine({ profiles, env: {}, root, tool: "cursor" }), new RegExp(`^configurado \\(cursor ${AGENT_COUNT}/${AGENT_COUNT}\\)$`));
});

test("--models con --set fuera de la lista avisa; sin --models nada cambia", async () => {
  const root = project();
  const [r] = await exec(root, ["apply", "--models", SESSION_MODELS, "--set", "concept-tester=otro-modelo"], noCursor);
  assert.ok(r.notes.some((n) => n.includes("otro-modelo")));
  const [plain] = JSON.parse(await run(["detect", "--root", project()], { run: noCursor }));
  assert.equal(plain.status, "unknown");
  assert.match(plain.reason, /--models/);
});

test("--models con varias herramientas exige --target", async () => {
  const root = projectFor("cursor");
  mkdirSync(join(root, ".claude", "agents"), { recursive: true });
  await assert.rejects(exec(root, ["apply", "--models", SESSION_MODELS], noCursor), /--target/);
});

// --- Revisión de pull requests: dos modelos distintos ---

const picked = (tool, ids) => {
  const proposal = proposeAll(profiles, tool, ids);
  return Object.fromEntries(proposal.filter((item) => item.agent.startsWith("pr-")).map((item) => [item.agent, item.model]));
};

test("la propuesta da modelos distintos a los dos revisores cuando la herramienta los ofrece", () => {
  const cases = {
    claude: [["opus", "sonnet", "haiku"], "opus", "sonnet"],
    // Con la misma versión, gana el orden en que la herramienta lista los modelos (RF-02).
    codex: [["gpt-5.1-codex", "gpt-5.1", "gpt-5.1-mini"], "gpt-5.1-codex", "gpt-5.1"],
    // Cursor: otra familia de capacidad y la versión más alta (gpt-5 gana a composer-2.5).
    cursor: [["claude-opus-5-5", "gpt-5-high", "composer-2.5"], "claude-opus-5-5", "gpt-5-high"],
    opencode: [["anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5"], "anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5"],
  };
  for (const [tool, [ids, first, second]] of Object.entries(cases)) {
    const models = picked(tool, ids);
    assert.equal(models["pr-reviewer"], first, tool);
    assert.equal(models["pr-second-reviewer"], second, tool);
    assert.equal(models["pr-judge"], first, tool);
  }
});

test("con un solo modelo el segundo revisor se queda sin él y la pareja no vale", () => {
  const models = picked("claude", ["opus"]);
  assert.equal(models["pr-reviewer"], "opus");
  assert.equal(models["pr-second-reviewer"], null);
  assert.match(reviewPair(profiles, models, "claude").reason, /pr-second-reviewer sin modelo/);
  const same = reviewPair(profiles, { "pr-reviewer": "opus", "pr-second-reviewer": "opus" }, "claude");
  assert.equal(same.distinct, false);
  assert.match(same.reason, /mismo modelo, opus/);
  assert.equal(reviewPair(profiles, { "pr-reviewer": "opus", "pr-second-reviewer": "sonnet" }, "claude").distinct, true);
});

test("la propuesta del segundo revisor evita el modelo que la persona dio al primero, y avisa si quedan iguales", () => {
  const detection = { status: "ok", models: ["opus", "sonnet", "haiku"].map((id) => ({ id })) };
  const plan = planChoices({ profiles, tool: "claude", detection, saved: { "pr-reviewer": "sonnet" }, manual: [] });
  assert.equal(plan.choices["pr-second-reviewer"], "opus");
  assert.ok(!plan.notes.some((note) => note.includes("dos modelos distintos")));
  const forced = planChoices({ profiles, tool: "claude", detection, saved: null, overrides: { "pr-second-reviewer": "opus" } });
  assert.equal(forced.choices["pr-second-reviewer"], "opus");
  assert.ok(forced.notes.some((note) => note.includes("dos modelos distintos")));
});

test("review-models lee los modelos de los agentes de la herramienta y no escribe", async () => {
  const root = project();
  const ask = async () => JSON.parse(await run(["review-models", "--target", "cursor", "--root", root]));
  const none = await ask();
  assert.equal(none.distinct, false);
  assert.match(none.reason, /sin modelo/);
  await exec(root, ["apply", "--set", "pr-reviewer=composer-2.5", "--set", "pr-second-reviewer=grok-4.7-high"]);
  const before = snapshot(root);
  const both = await ask();
  assert.equal(both.distinct, true);
  assert.equal(both.reason, null);
  assert.equal(both.models["pr-second-reviewer"], "grok-4.7-high");
  assert.deepEqual(snapshot(root), before);
  rmSync(join(root, ".cursor", "agents", "pr-judge.md"));
  const missing = await ask();
  assert.deepEqual(missing.missing, ["pr-judge"]);
  assert.equal(missing.distinct, false);
  assert.match(missing.reason, /apm install/);
  await assert.rejects(run(["review-models", "--root", root]), /--target/);
});

test("dos versiones de un modelo no son dos modelos distintos", () => {
  const same = [
    ["composer-2.5", "composer-2.5-fast"], ["gpt-5", "gpt-5-high"], ["grok-4.7-low", "grok-4.7-high-fast"],
    ["claude-opus-5-5", "claude-opus-5-5[context=1m]"], ["claude-sonnet-5-5-20260101", "claude-sonnet-5-5-thinking"],
  ];
  for (const [first, second] of same) {
    assert.equal(baseModel(first), baseModel(second), first);
    const pair = reviewPair(profiles, { "pr-reviewer": first, "pr-second-reviewer": second }, "claude");
    assert.equal(pair.distinct, false, first);
    assert.match(pair.reason, /versiones del mismo modelo/);
  }
  for (const [first, second] of [["gpt-5.1", "gpt-5.1-codex"], ["gpt-5", "gpt-5-mini"], ["opus", "sonnet"], ["claude-opus-5-5", "claude-sonnet-5-5"]]) {
    assert.notEqual(baseModel(first), baseModel(second), first);
  }
});

test("la propuesta no da al segundo revisor otra versión del modelo del primero", () => {
  const only = picked("cursor", ["composer-2.5", "composer-2.5-fast"]);
  assert.equal(only["pr-reviewer"], "composer-2.5");
  assert.equal(only["pr-second-reviewer"], null);
  // Dentro de la misma versión, la variante sin sufijo gana a high (RF-02): gpt-5 antes que gpt-5-high.
  const mixed = picked("cursor", ["gpt-5-high", "gpt-5", "composer-2.5"]);
  assert.equal(mixed["pr-reviewer"], "gpt-5");
  assert.equal(mixed["pr-second-reviewer"], "composer-2.5");
  const fixtureModels = picked("cursor", parseCursorModels(cursorOutput).map((m) => m.id));
  assert.equal(fixtureModels["pr-reviewer"], "grok-4.7-medium");
  assert.equal(fixtureModels["pr-second-reviewer"], "composer-2.5");
  const onlyClaude = picked("cursor", ["claude-opus-5-5", "claude-sonnet-5-5"]);
  assert.equal(onlyClaude["pr-reviewer"], "claude-opus-5-5");
  assert.equal(onlyClaude["pr-second-reviewer"], null);
  assert.equal(reviewPair(profiles, { "pr-reviewer": "claude-opus-5-5", "pr-second-reviewer": "claude-sonnet-5-5" }, "cursor").distinct, false);
  const composerGrok = reviewPair(profiles, { "pr-reviewer": "composer-2.5", "pr-second-reviewer": "grok-4.7-high" }, "cursor");
  assert.equal(composerGrok.distinct, true);
  assert.equal(composerGrok.reason, null);
  assert.equal(reviewPair(profiles, { "pr-reviewer": "grok-4.7-high", "pr-second-reviewer": "cursor-grok-4.6-medium" }, "cursor").distinct, false);
  assert.match(reviewPair(profiles, { "pr-reviewer": "grok-4.7-high", "pr-second-reviewer": "cursor-grok-4.6-medium" }, "cursor").reason, /misma familia/);
  const detection = { status: "ok", models: ["claude-sonnet-5-5", "claude-sonnet-5-5-thinking", "claude-opus-5-5"].map((id) => ({ id })) };
  const plan = planChoices({ profiles, tool: "claude", detection, saved: { "pr-reviewer": "claude-sonnet-5-5-thinking" }, manual: [] });
  assert.equal(plan.choices["pr-second-reviewer"], "claude-opus-5-5");
});

// --- Base de transferencia por proveedor (RGPD cap. V) ---

import { providerFor, providersWithoutBasis } from "../.apm/skills/configure-models/scripts/configure-models.mjs";

const stateOf = (root) => JSON.parse(readFileSync(join(root, ".git", STATE_FILE), "utf8"));
const fresh = () => project({ commit: true, declared: false });

test("el perfil define las bases de transferencia y el proveedor de cada herramienta", () => {
  const bases = Object.keys(profiles.transfers.bases);
  assert.ok(bases.includes("ninguna"));
  for (const text of Object.values(profiles.transfers.bases)) assert.ok(text.length > 20);
  for (const [name, t] of Object.entries(profiles.tools)) {
    assert.ok(t.providers || t.vendor, `${name}: sin proveedor`);
  }
  assert.equal(providerFor(profiles, "opencode", "anthropic/claude-opus-4"), "anthropic");
  assert.equal(providerFor(profiles, "opencode", "sin-barra"), null);
  assert.equal(providerFor(profiles, "claude", "opus"), profiles.tools.claude.vendor);
});

test("sin base declarada no se aplica ningún modelo y detect y notes dicen qué falta", async () => {
  const root = fresh();
  const vendor = profiles.tools.cursor.vendor;
  const escaped = vendor.replace(/[()]/g, "\\$&");
  const [det] = await exec(root, ["detect"]);
  assert.equal(det.transfer.record, null);
  assert.equal(det.transfer.provider, vendor);
  assert.deepEqual(Object.keys(det.transfer.bases), Object.keys(profiles.transfers.bases));
  assert.ok(det.proposal.every((p) => p.model === null));
  assert.ok(det.notes.some((n) => n.includes("Falta la base de transferencia") && n.includes(vendor)));
  const [r] = await exec(root, ["apply"]);
  assert.ok(r.agents.every((a) => a.model === null));
  assert.ok(r.notes.some((n) => n.includes("no se aplica ningún modelo suyo")));
  assert.match(
    statusLine({ profiles, env: {}, root, tool: "cursor" }),
    new RegExp(`^configurado, pero ningún agente lleva modelo \\(cursor ${AGENT_COUNT}/${AGENT_COUNT}; sin base de transferencia \\(RGPD cap\\. V\\): ${escaped}\\): heredan el del chat hasta declarar la base con /configure-models$`),
  );
});

test("--set de un proveedor sin base falla y dice cómo declararla", async () => {
  const root = fresh();
  await assert.rejects(exec(root, ["apply", "--set", "code-tester=composer-2.5"]), /falta la base de transferencia.*--basis/);
  assert.ok(!readFileSync(join(root, ".cursor", "agents", "code-tester.md"), "utf8").includes("composer-2.5"));
});

test("apply --basis declara y aplica en la misma llamada; detect devuelve la base", async () => {
  const root = fresh();
  const [r] = await exec(root, ["apply", "--basis", "clausulas", "--source", "https://example.invalid/dpa", "--set", "code-tester=composer-2.5"]);
  assert.equal(r.agents.find((a) => a.agent === "code-tester").model, "composer-2.5");
  const record = stateOf(root).transfers.cursor[profiles.tools.cursor.vendor];
  assert.equal(record.basis, "clausulas");
  assert.equal(record.source, "https://example.invalid/dpa");
  assert.match(record.date, /^\d{4}-\d{2}-\d{2}$/);
  const [after] = await exec(root, ["detect"]);
  assert.equal(after.transfer.record.basis, "clausulas");
  assert.ok(!after.notes.some((n) => n.includes("Falta la base de transferencia")));
  assert.ok(after.proposal.some((p) => p.model !== null));
});

test("--basis se valida: base desconocida, sin fuente, fuente que no es URL y fuera de apply", async () => {
  const root = fresh();
  await assert.rejects(exec(root, ["apply", "--basis", "inventada", "--source", "https://example.invalid"]), /Base desconocida/);
  await assert.rejects(exec(root, ["apply", "--basis", "eee"]), /--source/);
  await assert.rejects(exec(root, ["apply", "--basis", "eee", "--source", "no-es-url"]), /URL http/);
  await assert.rejects(exec(root, ["apply", "--source", "https://example.invalid"]), /--basis/);
  await assert.rejects(exec(root, ["detect", "--basis", "eee", "--source", "https://example.invalid"]), /solo en apply/);
  assert.equal(existsSync(join(root, ".git", STATE_FILE)), false, "un error no guarda nada");
});

test("ninguna: no se propone ni se aplica ningún modelo de ese proveedor y --set falla", async () => {
  const root = fresh();
  const [r] = await exec(root, ["apply", "--basis", "ninguna"]);
  assert.ok(r.agents.every((a) => a.model === null));
  assert.ok(r.notes.some((n) => n.includes("declarado sin base de transferencia")));
  await assert.rejects(exec(root, ["apply", "--set", "code-tester=composer-2.5"]), /sin base de transferencia/);
});

test("ninguna sustituye lo que ya estaba guardado de ese proveedor", () => {
  const detection = SAVED_DETECTION("ok", ["opencode/gpt-5", "ollama/gemma3:4b"]);
  const transfers = { opencode: { basis: "ninguna", date: "2026-12-04" }, ollama: BASIS };
  const { choices, source, notes } = planChoicesRaw({
    profiles, tool: "opencode", detection, saved: { "legal-advisor": "opencode/gpt-5" }, manual: ["legal-advisor"], transfers,
  });
  assert.equal(source["legal-advisor"], "reemplazado");
  assert.ok(Object.values(choices).every((m) => m === null || !m.startsWith("opencode/")));
  assert.ok(notes.some((n) => n.includes("no tiene base de transferencia")));
});

test("en opencode la base es del proveedor del modelo: solo se proponen los de proveedores con base", () => {
  const detection = { ...SAVED_DETECTION("ok", ["opencode/gpt-5", "ollama/gemma3:4b"]), provider: null };
  const only = planChoicesRaw({ profiles, tool: "opencode", detection, saved: null, transfers: { ollama: BASIS } });
  assert.ok(Object.values(only.choices).every((m) => m === null || m.startsWith("ollama/")));
  const none = planChoicesRaw({ profiles, tool: "opencode", detection, saved: null, transfers: {} });
  assert.ok(Object.values(none.choices).every((m) => m === null));
  assert.throws(
    () => planChoicesRaw({ profiles, tool: "opencode", detection, saved: null, overrides: { "legal-advisor": "opencode/gpt-5" }, transfers: { ollama: BASIS } }),
    (e) => e.code === 2 && e.message.includes("«opencode»") && e.message.includes("--provider"),
  );
});

test("reset quita los modelos pero conserva las bases declaradas", async () => {
  const root = fresh();
  await exec(root, ["apply", "--basis", "eee", "--source", "https://example.invalid/dpa", "--set", "code-tester=composer-2.5"]);
  await exec(root, ["reset"]);
  const state = stateOf(root);
  assert.deepEqual(Object.keys(state.tools), []);
  assert.equal(state.transfers.cursor[profiles.tools.cursor.vendor].basis, "eee");
});

// Lo guardado antes de que existiera la base de transferencia: modelos de Cursor, uno escrito a mano, sin `transfers`.
const saveWithoutBasis = (root) =>
  writeFileSync(
    join(root, ".git", STATE_FILE),
    `${JSON.stringify({ version: 1, tools: { cursor: { agents: { "code-tester": "composer-2.5", "legal-advisor": "modelo-a-mano" }, manual: ["legal-advisor"] } } })}\n`,
  );
const modelOf = (root, agent) => getModelMd(readFileSync(join(root, ".cursor", "agents", `${agent}.md`), "utf8"));

test("sin base, apply conserva lo guardado y lo aplica al declararla", async () => {
  const root = fresh();
  saveWithoutBasis(root);
  const [r] = await exec(root, ["apply"]);
  assert.ok(r.agents.every((a) => a.model === null));
  assert.ok(r.notes.some((n) => n.includes("«composer-2.5» (code-tester) se conserva guardado hasta declarar la base")));
  const state = stateOf(root);
  assert.deepEqual(state.tools.cursor.agents, { "code-tester": "composer-2.5", "legal-advisor": "modelo-a-mano" });
  assert.deepEqual(state.tools.cursor.manual, ["legal-advisor"]);
  await exec(root, ["apply", "--basis", "eee", "--source", "https://example.invalid/dpa"]);
  assert.equal(modelOf(root, "code-tester"), "composer-2.5");
  assert.equal(modelOf(root, "legal-advisor"), "modelo-a-mano");
});

test("check-status da por al día lo guardado que espera su base", async () => {
  const root = fresh();
  saveWithoutBasis(root);
  await exec(root, ["apply"]);
  const vendor = profiles.tools.cursor.vendor.replace(/[()]/g, "\\$&");
  assert.match(
    statusLine({ profiles, env: {}, root, tool: "cursor" }),
    new RegExp(`^configurado \\(cursor ${AGENT_COUNT}/${AGENT_COUNT}; sin base de transferencia \\(RGPD cap\\. V\\): ${vendor}\\): ejecuta /configure-models para declararla$`),
  );
});

test("status avisa de los proveedores sin base y deja de avisar al declararla", async () => {
  const root = fresh();
  const vendor = profiles.tools.cursor.vendor.replace(/[()]/g, "\\$&");
  const status = () => statusLine({ profiles, env: {}, root, tool: "cursor" });
  await exec(root, ["apply"]);
  assert.match(
    status(),
    new RegExp(`^configurado, pero ningún agente lleva modelo \\(cursor ${AGENT_COUNT}/${AGENT_COUNT}; sin base de transferencia \\(RGPD cap\\. V\\): ${vendor}\\): heredan el del chat hasta declarar la base con /configure-models$`),
  );
  await exec(root, ["apply", "--basis", "adecuacion", "--source", "https://example.invalid/dpf"]);
  assert.match(status(), new RegExp(`^configurado \\(cursor ${AGENT_COUNT}/${AGENT_COUNT}\\)$`));
  assert.doesNotMatch(status(), /sin base de transferencia/);
  await exec(root, ["apply", "--basis", "ninguna"]);
  assert.match(status(), new RegExp(`sin base de transferencia \\(RGPD cap\\. V\\): ${vendor}`));
});

test("status lista también un modelo de un proveedor sin base que alguien escribió a mano en el agente", async () => {
  const root = fresh();
  await exec(root, ["apply", "--basis", "eee", "--source", "https://example.invalid/dpa", "--set", "code-tester=composer-2.5"]);
  assert.ok(!statusLine({ profiles, env: {}, root }).includes("sin base de transferencia"));
  assert.deepEqual(providersWithoutBasis({ profiles, root, tools: ["cursor"], transfers: {} }), [profiles.tools.cursor.vendor]);
});

test("la skill manda leer la regla y las decisiones de adecuación con EUR-Lex y dice sus límites", () => {
  const skill = readFileSync(new URL("../.apm/skills/configure-models/SKILL.md", import.meta.url), "utf8");
  for (const needle of ["`eur-lex`", "32016R0679", "31995L0046", "32021D0914", "basis_for", "in_force", "dataprivacyframework.gov", "--basis", "--source", "no certifica cumplimiento", "Node 24"]) {
    assert.ok(skill.includes(needle), `SKILL.md no nombra ${needle}`);
  }
});

// --- Esfuerzo de razonamiento ---

import { getEffort, getEffortMd, getEffortToml, effortOf } from "../.apm/skills/configure-models/scripts/configure-models.mjs";

const readAgent = (root, tool, agent) => readFileSync(join(root, profiles.tools[tool].agentsDir, `${agent}.${profiles.tools[tool].extension}`), "utf8");

test("cada nivel lleva un esfuerzo con motivo y nunca xhigh ni max por defecto", () => {
  for (const tier of Object.keys(profiles.tiers)) {
    const entry = profiles.efforts.levels[tier];
    assert.ok(entry?.level && entry.why, `el nivel ${tier} no tiene esfuerzo y motivo`);
    // Claude Code acepta sin error un esfuerzo inventado: una errata en el perfil no avisaría.
    assert.ok(["low", "medium", "high"].includes(entry.level), `${tier} lleva «${entry.level}»: por defecto solo low, medium o high`);
  }
  assert.equal(profiles.efforts.levels.heavy.level, "medium");
  assert.equal(profiles.efforts.levels.standard.level, "low");
  assert.equal(profiles.efforts.levels.light.level, "low");
  assert.equal(profiles.efforts.levels.second.level, "medium");
});

test("solo Claude Code y Codex declaran dónde va el esfuerzo; las demás dicen por qué no", () => {
  assert.equal(profiles.tools.claude.effort.key, "effort");
  assert.equal(profiles.tools.codex.effort.key, "model_reasoning_effort");
  for (const tool of ["opencode", "cursor"]) {
    assert.equal(profiles.tools[tool].effort, undefined);
    assert.ok(profiles.tools[tool].noEffort, `${tool} no explica por qué no lleva esfuerzo`);
    assert.equal(effortOf(profiles, tool, "heavy"), null);
  }
});

test("setModelMd pone el esfuerzo tras model, es idempotente y null lo quita", () => {
  const once = setModelMd(AGENT, "opus", "high");
  assert.match(once, /name: code-tester\nmodel: opus\neffort: high\ndescription/);
  assert.equal(getEffortMd(once), "high");
  assert.equal(setModelMd(once, "opus", "high"), once);
  assert.equal(setModelMd(once, "opus", "low").match(/^effort:/gm).length, 1);
  assert.equal(setModelMd(once, null, null), AGENT);
  assert.equal(getEffortMd(AGENT), null);
});

test("setModelMd sin esfuerzo (undefined) no toca una línea effort que ya hubiera", () => {
  const text = AGENT.replace("name: code-tester\n", "name: code-tester\neffort: low\n");
  assert.equal(getEffortMd(setModelMd(text, "opus")), "low");
});

test("setModelToml pone model_reasoning_effort tras model, una sola vez y sin tocar tablas", () => {
  const base = `name = "x"\ndescription = "d"\n\n[mcp]\nmodel_reasoning_effort = "xhigh"\n`;
  const once = setModelToml(base, "gpt-5.1", "medium");
  assert.match(once, /name = "x"\nmodel = "gpt-5.1"\nmodel_reasoning_effort = "medium"\ndescription/);
  assert.equal(getEffortToml(once), "medium");
  assert.equal(setModelToml(once, "gpt-5.1", "medium"), once);
  assert.equal(setModelToml(once, null, null), base);
});

test("apply en Claude Code escribe el esfuerzo de cada nivel junto al modelo", async () => {
  const root = projectFor("claude");
  const [r] = await exec(root, ["apply"], allRuns);
  for (const { agent, tier, effort } of r.agents) {
    assert.equal(effort, profiles.efforts.levels[tier].level);
    assert.equal(getEffort(readAgent(root, "claude", agent), "md"), effort);
  }
  assert.equal(getEffort(readAgent(root, "claude", "concept-developer"), "md"), "medium");
  assert.equal(getEffort(readAgent(root, "claude", "code-developer"), "md"), "low");
  assert.ok(!r.notes.some((n) => n.startsWith("Sin esfuerzo")));
});

test("apply en Codex escribe model_reasoning_effort, es idempotente y reset lo quita", async () => {
  const root = projectFor("codex");
  const original = readAgent(root, "codex", "code-tester");
  await exec(root, ["apply"], allRuns);
  const first = readAgent(root, "codex", "code-tester");
  assert.equal(getEffort(first, "toml"), "low");
  await exec(root, ["apply"], allRuns);
  assert.equal(readAgent(root, "codex", "code-tester"), first);
  await exec(root, ["reset"], allRuns);
  assert.equal(readAgent(root, "codex", "code-tester"), original);
});

test("un agente sin modelo (inherit) no lleva esfuerzo", async () => {
  const root = projectFor("claude");
  const [r] = await exec(root, ["apply", "--set", "code-tester=inherit"], allRuns);
  assert.equal(getEffort(readAgent(root, "claude", "code-tester"), "md"), null);
  assert.equal(r.agents.find((a) => a.agent === "code-tester").effort, null);
});

test("en Cursor y opencode no se escribe esfuerzo y las notas lo dicen", async () => {
  const root = project();
  const [r] = await exec(root, ["apply"]);
  assert.ok(r.agents.every((a) => a.effort === null));
  assert.ok(Object.values(snapshot(root)).every((t) => !/^effort:/m.test(t)));
  assert.ok(r.notes.some((n) => n.startsWith("Sin esfuerzo en Cursor")));
});

test("detect enseña el esfuerzo y su motivo por agente y dónde lo acepta cada herramienta", async () => {
  const root = projectFor("claude");
  const [d] = await exec(root, ["detect"], allRuns);
  assert.deepEqual(d.effort, { supported: true, key: "effort" });
  const dev = d.proposal.find((p) => p.agent === "concept-developer");
  assert.equal(dev.effort, "medium");
  assert.equal(dev.effortWhy, profiles.efforts.levels.heavy.why);
  const cursor = project();
  const [c] = await exec(cursor, ["detect"]);
  assert.equal(c.effort.supported, false);
  assert.ok(c.effort.reason);
  assert.ok(c.proposal.every((p) => p.effort === null && p.effortWhy === null));
});

test("cambiar el esfuerzo de un nivel en el perfil cambia la propuesta sin tocar el script", async () => {
  const root = projectFor("claude");
  const changed = structuredClone(profiles);
  changed.efforts.levels.standard.level = "high";
  const [r] = JSON.parse(await run(["detect", "--root", root], { run: allRuns, profiles: changed }));
  assert.equal(r.proposal.find((p) => p.agent === "code-developer").effort, "high");
  assert.equal(r.proposal.find((p) => p.agent === "concept-developer").effort, "medium");
});

// --- El modelo del orquestador (skill delivery-workflow) ---

const orchestratorSkill = (root) => {
  const dir = join(root, ".claude", "skills", "delivery-workflow");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "SKILL.md");
  writeFileSync(file, `---\nname: delivery-workflow\ndescription: "Orquestador."\n---\n# Skill\nmodel: no es del frontmatter\n`);
  return file;
};

test("el perfil de cada skill que orquesta tiene un nivel que existe y una explicación", () => {
  for (const [skill, { tier, why, effort }] of Object.entries(profiles.skills)) {
    assert.ok(profiles.tiers[tier], `${skill}: nivel ${tier}`);
    assert.ok(why, `${skill}: sin explicación`);
    if (effort) assert.ok(Object.values(profiles.efforts.levels).some((l) => l.level === effort), `${skill}: esfuerzo ${effort}`);
    assert.ok(existsSync(new URL(`../.apm/skills/${skill}/SKILL.md`, import.meta.url)), `${skill}: no existe la skill`);
  }
});

test("apply en Claude Code pone un modelo rápido y esfuerzo bajo al orquestador; reset lo quita", async () => {
  const root = projectFor("claude");
  const file = orchestratorSkill(root);
  const original = readFileSync(file, "utf8");
  const [r] = await exec(root, ["apply"], allRuns);
  assert.deepEqual(r.skills.map(({ skill, model, effort, result }) => ({ skill, model, effort, result })), [
    { skill: "delivery-workflow", model: "haiku", effort: "low", result: "cambiado" },
  ]);
  const text = readFileSync(file, "utf8");
  assert.equal(getModelMd(text), "haiku");
  assert.equal(getEffortMd(text), "low");
  assert.ok(text.endsWith("# Skill\nmodel: no es del frontmatter\n"), "el cuerpo no cambia");
  const [again] = await exec(root, ["apply"], allRuns);
  assert.equal(again.skills[0].result, "igual");
  const [reset] = await exec(root, ["reset"], allRuns);
  assert.deepEqual(reset.skills, [{ skill: "delivery-workflow", result: "cambiado" }]);
  assert.equal(readFileSync(file, "utf8"), original);
});

test("detect enseña el modelo y el esfuerzo propuestos para el orquestador", async () => {
  const root = projectFor("claude");
  orchestratorSkill(root);
  const [d] = await exec(root, ["detect", "--target", "claude"], allRuns);
  assert.deepEqual(d.skills.map(({ skill, model, effort }) => ({ skill, model, effort })), [{ skill: "delivery-workflow", model: "haiku", effort: "low" }]);
  assert.ok(d.skills[0].why);
});

test("si un agente hereda el modelo del chat, el orquestador no lleva modelo y la salida lo dice", async () => {
  const root = projectFor("claude");
  const file = orchestratorSkill(root);
  await exec(root, ["apply"], allRuns);
  const [r] = await exec(root, ["apply", "--target", "claude", "--set", "code-tester=inherit"], allRuns);
  assert.equal(r.skills[0].model, null);
  assert.equal(getModelMd(readFileSync(file, "utf8")), null);
  assert.equal(getEffortMd(readFileSync(file, "utf8")), null);
  assert.ok(r.notes.some((n) => n.includes("El orquestador sigue con el modelo del chat")));
});

test("sin modelos detectados el orquestador no lleva modelo y no se repite la nota", async () => {
  const root = projectFor("claude");
  const file = orchestratorSkill(root);
  const [r] = await exec(root, ["apply"], fake({}));
  assert.equal(getModelMd(readFileSync(file, "utf8")), null);
  assert.ok(r.notes.some((n) => n.includes("Ningún agente lleva modelo")));
  assert.ok(!r.notes.some((n) => n.includes("El orquestador sigue con el modelo del chat")));
});

test("las herramientas sin skillsDir proponen el modelo del orquestador para elegirlo en el chat, sin tocar la skill", async () => {
  const root = projectFor("cursor");
  const file = orchestratorSkill(root);
  const before = readFileSync(file, "utf8");
  const [d] = await exec(root, ["detect", "--target", "cursor"], allRuns);
  assert.equal(d.skills[0].where, "chat");
  assert.ok(d.skills[0].model, "hay propuesta");
  assert.ok(d.proposal.every((p) => p.model !== null), "todos los agentes llevan modelo");
  assert.ok(!d.notes.some((n) => n.includes("ese agente también lo usará")));
  assert.equal(d.skills[0].source, "propuesta");
  const [r] = await exec(root, ["apply"], allRuns);
  assert.equal(r.skills[0].result, "en el chat");
  assert.equal(readFileSync(file, "utf8"), before);
});

test("la persona elige el modelo del orquestador con --set y apply sin argumentos lo repite", async () => {
  const root = projectFor("claude");
  const file = orchestratorSkill(root);
  const [kept] = await exec(root, ["apply", "--target", "claude", "--set", "delivery-workflow=inherit"], allRuns);
  assert.equal(kept.skills[0].model, null);
  assert.equal(kept.skills[0].source, "manual");
  assert.equal(getModelMd(readFileSync(file, "utf8")), null);
  assert.ok(!kept.notes.some((n) => n.includes("El orquestador sigue con el modelo del chat")), "elegir heredar no es un aviso");
  const [again] = await exec(root, ["apply"], allRuns);
  assert.equal(again.skills[0].model, null, "lo guardado se repite tras apm install");
  assert.equal(again.skills[0].source, "guardado");
  const [other] = await exec(root, ["apply", "--target", "claude", "--set", "delivery-workflow=haiku"], allRuns);
  assert.equal(getModelMd(readFileSync(file, "utf8")), "haiku");
  assert.equal(other.skills[0].source, "manual");
  const [d] = await exec(root, ["detect", "--target", "claude"], allRuns);
  assert.deepEqual(d.skills.map(({ model, source }) => ({ model, source })), [{ model: "haiku", source: "guardado" }]);
});

test("detect marca el modelo del orquestador como propuesta mientras la persona no elige", async () => {
  const root = projectFor("claude");
  orchestratorSkill(root);
  const [d] = await exec(root, ["detect", "--target", "claude"], allRuns);
  assert.equal(d.skills[0].source, "propuesta");
});

test("configure-models enseña el orquestador en la tabla y pregunta antes de fijarlo", () => {
  const skill = readFileSync(fileURLToPath(new URL("../.apm/skills/configure-models/SKILL.md", import.meta.url)), "utf8");
  assert.match(skill, /añade una última fila «orquestador»/);
  assert.match(skill, /nombre del agente o «orquestador» para cambiarlo/);
  assert.match(skill, /--set delivery-workflow=MODELO` o `=inherit`/);
});

// --- Regla general por nombre, clave de excluidos, segunda opinión, orquestador y proveedor local ---

import {
  classifyModel,
  isExcluded,
  variantRank,
  tokensOf,
  PROFILES_PATH,
} from "../.apm/skills/configure-models/scripts/configure-models.mjs";

const withProfile = (change) => {
  const copy = structuredClone(profiles);
  change(copy);
  return copy;
};
const excludeModels = (...models) => withProfile((p) => {
  p.excluded.models = models;
});
const detectionOf = (ids) => ({ status: "ok", models: ids.map((id) => ({ id })) });
const planFor = (tool, ids, extra = {}) => planChoices({ profiles, tool, detection: detectionOf(ids), saved: null, ...extra });
const CURSOR_IDS = parseCursorModels(cursorOutput).map((m) => m.id);

test("el perfil no tiene patrones por herramienta y trae las señales y la clave de excluidos vacía", () => {
  for (const [name, tool] of Object.entries(profiles.tools)) assert.equal(tool.patterns, undefined, `${name} conserva patrones`);
  assert.deepEqual(profiles.excluded.models, []);
  assert.deepEqual(profiles.classify.light.tokens, ["flash", "mini", "haiku", "lite", "nano", "fast"]);
  assert.deepEqual(profiles.classify.lowEffortSuffix.tokens, ["low"]);
  assert.ok(profiles.classify.notChat.tokens.includes("embed"));
});

test("las señales de velocidad y el esfuerzo bajo en el nombre llevan al nivel ligero; la versión, a capacidad", () => {
  for (const id of ["gpt-5-mini", "gemini-3-flash", "gpt-5-nano", "llama-lite", "claude-haiku-5-5", "grok-4.7-low", "gpt-5-fast", "composer-2.5-fast"]) {
    assert.equal(classifyModel(profiles, "cursor", id), "light", id);
  }
  for (const id of ["gemini-3-pro", "gpt-5", "grok-4.7-high", "composer-2.5"]) {
    assert.equal(classifyModel(profiles, "cursor", id), "capable", id);
  }
});

test("la señal se compara por token entero: gemini no lleva mini", () => {
  assert.deepEqual(tokensOf("gemini-3-pro"), ["gemini", "3", "pro"]);
  assert.equal(classifyModel(profiles, "cursor", "gemini-3-pro"), "capable");
});

test("la variante de esfuerzo más baja va primero: fast y low, medium, sin sufijo, high, xhigh y max", () => {
  const order = ["grok-4.7-fast", "grok-4.7-low", "grok-4.7-medium", "grok-4.7", "grok-4.7-high", "grok-4.7-xhigh", "grok-4.7-max"];
  const ranks = order.map(variantRank);
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
  assert.ok(variantRank("grok-4.7-fast") === variantRank("grok-4.7-low"));
});

test("escenario 1: un modelo nuevo con señal de velocidad entra en el nivel ligero y el perfil no cambia", async () => {
  const root = project();
  const before = readFileSync(PROFILES_PATH, "utf8");
  const listing = "Available models\n\ncomposer-2.5 - Composer 2.5\ngemini-3-flash - Gemini 3 Flash\n";
  const [d] = await exec(root, ["detect"], fake({ "cursor-agent --list-models": { status: "ok", stdout: listing } }));
  assert.equal(d.skills.find((s) => s.skill === "delivery-workflow").model, "gemini-3-flash");
  assert.equal(readFileSync(PROFILES_PATH, "utf8"), before, "el perfil instalado no se edita");
});

test("escenario 2: un modelo sin señal ni versión no se propone, los agentes heredan y las notas lo dicen", () => {
  const mixed = planFor("cursor", ["acme-assistant", "composer-2.5"]);
  assert.ok(!Object.values(mixed.choices).includes("acme-assistant"));
  assert.ok(mixed.notes.some((n) => n.includes("«acme-assistant» no encaja en ningún nivel: no se propone")));
  assert.ok(mixed.notes.some((n) => n.includes("Ningún modelo encaja en el nivel «light»")));
  const alone = planFor("cursor", ["acme-assistant"]);
  assert.ok(Object.values(alone.choices).every((m) => m === null));
  assert.ok(alone.notes.some((n) => n.includes("Ningún agente lleva modelo")));
});

test("escenario 3: un modelo excluido no sale en ningún nivel ni como orquestador, aunque su proveedor tenga base", () => {
  const p = excludeModels("grok-4.7-medium");
  const { choices, skills } = planFor("cursor", CURSOR_IDS, { profiles: p });
  assert.ok(!Object.values(choices).includes("grok-4.7-medium"));
  assert.equal(choices["concept-developer"], "grok-4.7-high", "el pesado pasa a la siguiente variante");
  assert.ok(!Object.values(skills).some((s) => s.chosen === "grok-4.7-medium"));
});

test("escenario 3: --set con un modelo excluido falla diciendo por qué y no escribe nada", async () => {
  const root = project();
  const original = snapshot(root);
  const p = excludeModels("grok-4.7-medium");
  await assert.rejects(run(["apply", "--set", "concept-tester=grok-4.7-medium", "--root", root], { run: withModels, profiles: p }), /excluidos/);
  assert.deepEqual(snapshot(root), original);
});

test("escenario 3: apply con la clave de excluidos no escribe el modelo en ningún agente", async () => {
  const root = project();
  const p = excludeModels("grok-4.7-medium");
  await run(["apply", "--root", root], { run: withModels, profiles: p });
  const written = Object.values(snapshot(root)).map((text) => getModelMd(text));
  assert.ok(!written.includes("grok-4.7-medium"));
  assert.ok(written.some((m) => m !== null), "los demás modelos sí se escriben");
});

test("CB-03: un excluido guardado de una elección anterior se sustituye en el siguiente apply y la salida lo dice", async () => {
  const root = project();
  await exec(root, ["apply", "--set", "concept-tester=grok-4.7-medium"]);
  const p = excludeModels("grok-4.7-medium");
  const [r] = JSON.parse(await run(["apply", "--root", root], { run: withModels, profiles: p }));
  const pr = r.agents.find((a) => a.agent === "concept-tester");
  assert.notEqual(pr.model, "grok-4.7-medium");
  assert.equal(pr.source, "reemplazado");
  assert.ok(r.notes.some((n) => n.includes("modelos excluidos") && n.includes("grok-4.7-medium")));
});

test("RF-03: isExcluded admite ids exactos y «proveedor/*»; la lista por defecto no excluye nada", () => {
  const p = excludeModels("anthropic/*", "openai/gpt-5.1");
  assert.equal(isExcluded(p, "anthropic/claude-opus-5-5"), true);
  assert.equal(isExcluded(p, "openai/gpt-5.1"), true);
  assert.equal(isExcluded(p, "openai/gpt-5.1-codex"), false);
  assert.equal(isExcluded(profiles, "anthropic/claude-opus-5-5"), false);
});

test("RF-03: un excluido no se propone como orquestador ni como revisor en opencode", () => {
  const ids = ["anthropic/claude-opus-5-5", "anthropic/claude-haiku-5-5", "openai/gpt-5.1"];
  const p = excludeModels("anthropic/claude-haiku-5-5");
  const { skills, choices } = planFor("opencode", ids, { profiles: p });
  assert.equal(skills["delivery-workflow"].chosen, null, "sin ligero disponible, el orquestador hereda");
  assert.ok(!Object.values(choices).includes("anthropic/claude-haiku-5-5"));
});

test("CB-02: si todos los modelos están excluidos, todos heredan el del chat y las notas lo dicen", () => {
  const { choices, notes } = planFor("cursor", CURSOR_IDS, { profiles: excludeModels(...CURSOR_IDS) });
  assert.ok(Object.values(choices).every((m) => m === null));
  assert.ok(notes.some((n) => n.includes("Ningún agente lleva modelo")));
});

test("CB-01: una lista vacía o una detección fallida dan estado desconocido y los agentes heredan el del chat", () => {
  for (const detection of [{ status: "unknown", models: [], reason: "no está instalado" }, { status: "ok", models: [] }]) {
    const { choices, notes } = planChoices({ profiles, tool: "cursor", detection, saved: null });
    assert.ok(Object.values(choices).every((m) => m === null));
    assert.ok(notes.some((n) => n.includes("Ningún agente lleva modelo") || n.includes("No se pudo leer")));
  }
});

test("CB-04: las fechas y los parámetros entre corchetes no hacen de dos versiones dos modelos", () => {
  assert.deepEqual(tokensOf("claude-opus-5-5[context=1m]"), ["claude", "opus", "5", "5"]);
  assert.equal(classifyModel(profiles, "claude", "claude-sonnet-5-5-20260101"), "capable");
  assert.equal(classifyModel(profiles, "claude", "claude-sonnet-5-5-20260101[effort=high]"), "capable");
});

test("CB-05: un uso que no es chat con número de versión no entra en ningún nivel", () => {
  for (const id of ["text-embedding-3-large", "whisper-1", "gpt-image-1", "gpt-4o-audio-preview", "omni-moderation-2024-09-26", "gpt-realtime-1", "tts-1", "gpt-4o-transcribe"]) {
    assert.equal(classifyModel(profiles, "cursor", id), null, id);
  }
});

test("CB-06: opus, sonnet y haiku entran por alias en Claude Code; ningún otro nombre sin versión entra", () => {
  assert.equal(classifyModel(profiles, "claude", "opus"), "capable");
  assert.equal(classifyModel(profiles, "claude", "sonnet"), "capable");
  assert.equal(classifyModel(profiles, "claude", "haiku"), "light");
  assert.equal(classifyModel(profiles, "cursor", "opus"), null);
  assert.equal(classifyModel(profiles, "cursor", "composer"), null);
  assert.equal(classifyModel(profiles, "cursor", "auto"), null);
});

test("escenario 4: la segunda opinión recibe un proveedor distinto del de pr-reviewer", () => {
  const { choices, notes } = planFor("opencode", ["anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5", "openai/gpt-5.1"]);
  assert.ok(choices["pr-reviewer"].startsWith("anthropic/"));
  assert.equal(choices["pr-second-reviewer"], "openai/gpt-5.1");
  assert.equal(reviewPair(profiles, choices, "opencode").distinct, true);
  assert.ok(notes.every((n) => !n.includes("mismo proveedor")));
});

test("escenario 5: con un solo proveedor, la segunda opinión usa otro modelo del mismo proveedor y avisa", () => {
  const { choices, notes } = planFor("claude", ["opus", "sonnet", "haiku"]);
  assert.equal(choices["pr-reviewer"], "opus");
  assert.equal(choices["pr-second-reviewer"], "sonnet");
  assert.ok(notes.some((n) => n.includes("modelo distinto del mismo proveedor") && n.includes("sonnet")));
});

test("escenario 6: el orquestador propone el nivel ligero en las cuatro herramientas; solo Claude Code lo escribe en la skill", () => {
  const cases = {
    opencode: [["anthropic/claude-opus-5-5", "anthropic/claude-haiku-5-5", "openai/gpt-5.1"], "anthropic/claude-haiku-5-5", "chat"],
    cursor: [["grok-4.7-high", "grok-4.7-low", "composer-2.5"], "grok-4.7-low", "chat"],
    claude: [["opus", "sonnet", "haiku"], "haiku", "skill"],
    codex: [["gpt-5.1-codex", "gpt-5.1-codex-mini", "gpt-5.1"], "gpt-5.1-codex-mini", "chat"],
  };
  for (const [tool, [ids, light, where]] of Object.entries(cases)) {
    const skill = planFor(tool, ids).skills["delivery-workflow"];
    assert.equal(skill.chosen, light, tool);
    assert.equal(skill.where, where, tool);
  }
});

test("escenario 7: un proveedor local con base eee entra por la misma regla, sin prioridad sobre los remotos", () => {
  const ids = ["ollama/llama-4-70b", "anthropic/claude-opus-5-5"];
  const transfers = { ollama: BASIS, anthropic: BASIS };
  const { choices } = planFor("opencode", ids, { transfers });
  assert.equal(choices["concept-developer"], "anthropic/claude-opus-5-5", "gana la versión más alta, no el local");
  assert.ok(Object.values(choices).includes("ollama/llama-4-70b"), "el local también entra");
});

test("escenario 7: con los remotos excluidos, todas las propuestas salen del local", () => {
  const ids = ["ollama/llama-4-70b", "anthropic/claude-opus-5-5", "openai/gpt-5.1"];
  const transfers = { ollama: BASIS, anthropic: BASIS, openai: BASIS };
  const { choices } = planFor("opencode", ids, { transfers, profiles: excludeModels("anthropic/*", "openai/*") });
  const picked = Object.values(choices).filter((m) => m !== null);
  assert.ok(picked.length > 0);
  assert.ok(picked.every((m) => m.startsWith("ollama/")));
});

test("un proveedor local sin base declarada no recibe texto", () => {
  const { choices } = planFor("opencode", ["ollama/llama-4-70b", "anthropic/claude-opus-5-5"], { transfers: { anthropic: BASIS } });
  assert.ok(Object.values(choices).every((m) => m === null || !m.startsWith("ollama/")));
});

test("escenario 8: el esfuerzo por defecto es medium en pesado y segunda opinión, low en estándar y ligero", () => {
  const levels = Object.fromEntries(Object.entries(profiles.efforts.levels).map(([tier, entry]) => [tier, entry.level]));
  assert.deepEqual(levels, { heavy: "medium", standard: "low", light: "low", second: "medium" });
});

// --- Ronda 3: orquestador guardado excluido y nota de base faltante en un nivel vacío ---

test("CB-03 y RF-03: un orquestador guardado excluido se sustituye por la propuesta y la nota lo dice", () => {
  const p = excludeModels("grok-4.7-low");
  const proposed = planFor("cursor", CURSOR_IDS, { profiles: p }).skills["delivery-workflow"].chosen;
  assert.notEqual(proposed, "grok-4.7-low");
  assert.ok(proposed, "la propuesta del orquestador no queda vacía");
  const { skills, notes } = planFor("cursor", CURSOR_IDS, { profiles: p, savedSkills: { "delivery-workflow": "grok-4.7-low" } });
  assert.equal(skills["delivery-workflow"].chosen, proposed, "se usa la propuesta, no lo guardado");
  assert.equal(skills["delivery-workflow"].source, "reemplazado");
  assert.ok(!Object.values(skills).some((s) => s.chosen === "grok-4.7-low"));
  assert.ok(notes.some((n) => n.includes("grok-4.7-low") && n.includes("modelos excluidos") && n.includes(proposed)));
});

test("CB-03 y RF-03: un orquestador guardado excluido en apply se sustituye en el siguiente apply y la salida lo dice", async () => {
  const root = project();
  await exec(root, ["apply", "--set", "delivery-workflow=grok-4.7-low"]);
  const p = excludeModels("grok-4.7-low");
  const [r] = JSON.parse(await run(["apply", "--root", root], { run: withModels, profiles: p }));
  assert.ok(r.notes.some((n) => n.includes("grok-4.7-low") && n.includes("modelos excluidos")));
  const [again] = JSON.parse(await run(["apply", "--root", root], { run: withModels, profiles: p }));
  assert.ok(!again.notes.some((n) => n.includes("grok-4.7-low") && n.includes("modelos excluidos")), "ya sustituido: la segunda vez no repite la nota");
});

test("RF-04: un nivel vacío por falta de base de transferencia dice «Falta la base de transferencia» y no «Ningún modelo encaja»", () => {
  const vendor = profiles.tools.cursor.vendor;
  const { notes } = planChoicesRaw({ profiles, tool: "cursor", detection: detectionOf(CURSOR_IDS), saved: null, transfers: {} });
  assert.ok(notes.some((n) => n.includes("Falta la base de transferencia") && n.includes(`para el nivel «light»`) && n.includes(vendor)));
  assert.ok(!notes.some((n) => n.includes("Ningún modelo encaja en el nivel")));
});

test("RF-04: la nota de modelo sin encaje queda para el modelo que no clasifica, no para un nivel sin base", () => {
  const { notes } = planChoicesRaw({ profiles, tool: "cursor", detection: detectionOf(["acme-assistant"]), saved: null, transfers: {} });
  assert.ok(notes.some((n) => n.includes("«acme-assistant» no encaja en ningún nivel: no se propone")));
  assert.ok(notes.some((n) => n.includes("Ningún modelo encaja en el nivel «light»")), "el nivel vacío sin base pendiente sí dice que no encaja");
  assert.ok(!notes.some((n) => n.includes("Falta la base de transferencia") && n.includes("para el nivel")), "sin modelo con base pendiente no hay nota de base por nivel");
});

test("RF-04: un nivel sin modelos que encajen y sin base distinta dice «Ningún modelo encaja», no «Falta la base»", () => {
  const { notes } = planChoices({ profiles, tool: "cursor", detection: detectionOf(["acme-assistant"]), saved: null });
  assert.ok(notes.some((n) => n.includes("Ningún modelo encaja en el nivel «light»")));
  assert.ok(!notes.some((n) => n.includes("Falta la base de transferencia") && n.includes("para el nivel")));
});
