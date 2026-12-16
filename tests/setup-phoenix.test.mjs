// Assets de la telemetría y setup-phoenix detect/apply/reset: variables, sandbox, hooks, plugin y proceso de Phoenix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COLLECTOR_ENV_KEY,
  JUDGE_MODEL_DEFAULT,
  OPENCODE_PLUGIN_DIR,
  OPENCODE_PLUGIN_FILE,
  PHOENIX_DIR,
  PHOENIX_HOST_DEFAULT,
  PROJECT_ENV_KEYS,
  RETENTION_DAYS,
  SetupPhoenixError,
  apply,
  detect,
  ensureEnvExample,
  mergeClaudeSandbox,
  mergeCodexSandbox,
  mergeCursorSandbox,
  parseArgs,
  parseEnv,
  removeEnvKeys,
  requireTool,
  reset,
  revertClaudeSandbox,
  run as runCli,
  upsertEnvKeys,
} from "../.apm/skills/setup-phoenix/scripts/setup-phoenix.mjs";
import { PID_FILE, UV_INSTALL } from "../.apm/skills/setup-phoenix/scripts/phoenix-process.mjs";
import { sendTelemetry } from "../.apm/skills/setup-phoenix/scripts/telemetry/send.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS = join(root, ".apm/skills/setup-phoenix/assets");
const TELEMETRY_SRC = join(root, ".apm/skills/setup-phoenix/scripts/telemetry");
const TOOLS = ["claude", "cursor", "codex", "opencode"];

// El interruptor también se lee de process.env: los tests parten sin él.
delete process.env.PHOENIX_COLLECTOR_ENDPOINT;

function project() {
  return mkdtempSync(join(tmpdir(), "setup-phoenix-"));
}

// Ejecución de comandos simulada: sin uv real ni red. `plan` mapea un fragmento del comando a su respuesta.
function fakeRun(plan = {}, calls = []) {
  return async (cmd, args) => {
    calls.push({ cmd, args: args ?? [] });
    const key = `${cmd} ${(args ?? []).join(" ")}`;
    for (const [pattern, value] of Object.entries(plan)) {
      if (key.includes(pattern)) return typeof value === "function" ? value(cmd, args) : value;
    }
    if (cmd === "uv" && args?.[0] === "--version") return { ok: true, out: "uv 0.5.0" };
    return { ok: false, out: `sin simulación: ${key}`, missing: false };
  };
}

const NO_UV = { "uv --version": { ok: false, out: "", missing: true } };
// /healthz sin respuesta y señales que nunca llegan a un proceso real.
const down = async () => {
  throw new Error("sin respuesta");
};
const healthy = async () => ({ ok: true, status: 200 });
// Un PID vivo (la señal 0 no falla) y uno muerto (ESRCH). Ninguno toca procesos reales.
const aliveKill = () => true;
const deadKill = () => {
  throw Object.assign(new Error("no existe"), { code: "ESRCH" });
};

function storePid(dir, pid) {
  mkdirSync(join(dir, PHOENIX_DIR), { recursive: true });
  writeFileSync(join(dir, PID_FILE), `${pid}\n`);
}

function loadJson(name) {
  const path = join(ASSETS, name);
  assert.ok(existsSync(path), `${name}: debe existir`);
  const text = readFileSync(path, "utf8");
  assert.doesNotThrow(() => JSON.parse(text), `${name}: JSON inválido`);
  return JSON.parse(text);
}

test("telemetry-capability-matrix.json existe, es JSON válido y cubre las cuatro herramientas", () => {
  const matrix = loadJson("telemetry-capability-matrix.json");
  assert.equal(matrix.version, 1);
  assert.deepEqual(Object.keys(matrix.tools).sort(), [...TOOLS].sort());
  for (const id of TOOLS) {
    const tool = matrix.tools[id];
    assert.equal(typeof tool.displayName, "string", `${id}: displayName`);
    assert.ok(tool.displayName.length > 0, `${id}: displayName vacío`);
    assert.equal(tool.apmTarget, id, `${id}: apmTarget`);
    assert.ok(tool.extensionSurface, `${id}: extensionSurface`);
    assert.ok(tool.subagentTree, `${id}: subagentTree`);
    assert.ok(tool.tokens, `${id}: tokens`);
  }
});

test("la matriz documenta el envío a Phoenix, tokens ausentes en Cursor y sesiones hijas en OpenCode", () => {
  const matrix = loadJson("telemetry-capability-matrix.json");
  const limits = matrix.parityLimits ?? [];
  const byId = Object.fromEntries(limits.map((l) => [l.id, l]));

  assert.ok(byId["subagent-tree"], "parityLimits debe incluir subagent-tree");
  assert.match(byId["subagent-tree"].detail, /OpenCode|parentID|subagente/i);
  assert.match((matrix.productDecision?.rationale ?? []).join("\n"), /Phoenix.*\/v1\/traces.*x-project-name/);
  assert.match(JSON.stringify(matrix), /x-project-name/);

  assert.ok(byId["tokens-cursor"], "parityLimits debe incluir tokens-cursor");
  assert.equal(matrix.tools.cursor.tokens.inHookPayload, "absent_in_official_schema");
  assert.ok(
    (matrix.tools.cursor.tokens.absentOn ?? []).length > 0,
    "Cursor: absentOn debe listar eventos sin tokens oficiales",
  );

  assert.equal(matrix.tools.opencode.subagentTree.parityWithPackageAgents, "different_model");
  assert.ok(
    (matrix.tools.opencode.subagentTree.identityFields ?? []).includes("parentID"),
    "OpenCode: identityFields debe incluir parentID (sesiones hijas)",
  );
  const openNotes = (matrix.tools.opencode.subagentTree.notes ?? []).join("\n");
  assert.match(openNotes, /sesiones hijas|parentID/i);
});

test("adapter-design.json existe, es JSON válido y define adaptador por herramienta", () => {
  const design = loadJson("adapter-design.json");
  assert.equal(design.version, 1);
  assert.equal(design.basedOnMatrix, "telemetry-capability-matrix.json");
  assert.deepEqual(Object.keys(design.adapters).sort(), [...TOOLS].sort());
  for (const id of TOOLS) {
    const adapter = design.adapters[id];
    assert.ok(adapter.kind, `${id}: kind`);
    assert.ok(Array.isArray(adapter.eventsToRegister) && adapter.eventsToRegister.length > 0, `${id}: eventsToRegister`);
    assert.ok(Array.isArray(adapter.limits) && adapter.limits.length > 0, `${id}: limits`);
  }
  assert.ok(design.sharedModule?.canonicalEvent, "sharedModule.canonicalEvent");
  assert.deepEqual(design.sharedModule.assignmentParse?.expectedKeys, ["Issue", "Huella", "Ronda", "Task"]);
});

test("el diseño documenta los límites: Cursor sin tokens y OpenCode por sesiones", () => {
  const design = loadJson("adapter-design.json");

  const cursorLimits = (design.adapters.cursor.limits ?? []).join("\n");
  assert.match(cursorLimits, /tokens/i);

  const openLimits = (design.adapters.opencode.limits ?? []).join("\n");
  assert.match(openLimits, /parentID|SubagentStart/i);

  const openEvents = design.adapters.opencode.eventsToRegister ?? [];
  assert.ok(
    openEvents.some((e) => String(e.event).includes("session.created") && /parentID|subagente/i.test(String(e.role))),
    "OpenCode: session.created debe mapear parentID a span de subagente",
  );

  const cursorStop = design.adapters.cursor.eventsToRegister?.find((e) => e.event === "subagentStop");
  assert.ok(cursorStop, "Cursor: subagentStop registrado");
  assert.match(String(cursorStop.role), /tokens null|límite/i);
});

test("la matriz y el diseño documentan que solo session.step.ended da tokens en OpenCode", () => {
  const matrix = loadJson("telemetry-capability-matrix.json");
  const opencode = matrix.tools.opencode;

  assert.match(String(opencode.lifecycleEvents.usageRole), /acumulado/i);
  const sources = (opencode.tokens.sources ?? []).join("\n");
  assert.match(sources, /session\.step\.ended/);
  assert.doesNotMatch(sources, /session\.usage\.(updated|recorded)/);
  const absentOn = (opencode.tokens.absentOn ?? []).join("\n");
  assert.match(absentOn, /session\.usage\.(updated|recorded)/);

  const design = loadJson("adapter-design.json");
  const openLimits = (design.adapters.opencode.limits ?? []).join("\n");
  assert.match(openLimits, /session\.step\.ended/);
  assert.match(openLimits, /no se envía/);
});


test("el proceso de Phoenix fija la versión y la orden de uv", async () => {
  const proc = await import("../.apm/skills/setup-phoenix/scripts/phoenix-process.mjs");
  assert.equal(proc.PHOENIX_PACKAGE, "arize-phoenix==23.0.0");
  assert.deepEqual(proc.phoenixServeCommand(), { command: "uvx", args: ["arize-phoenix==23.0.0", "serve"] });
  assert.equal(UV_INSTALL, "curl -LsSf https://astral.sh/uv/install.sh | sh");
  assert.ok(!existsSync(join(ASSETS, "phoenix")), "no queda la carpeta assets/phoenix");
});

test("parseArgs lee detect/apply/reset y opciones", () => {
  assert.deepEqual(parseArgs(["detect", "--tool", "cursor"]), { command: "detect", root: null, tool: "cursor", dropData: false });
  assert.deepEqual(parseArgs(["reset", "--drop-data", "--root", "/tmp/x"]), {
    command: "reset",
    root: "/tmp/x",
    tool: null,
    dropData: true,
  });
  assert.throws(() => parseArgs(["apply", "--tool"]), /--tool necesita/);
  assert.throws(() => parseArgs(["detect", "--nope"]), /Argumento desconocido/);
  assert.throws(() => parseArgs(["apply", "--root"]), /--root necesita/);
  assert.throws(() => requireTool("emacs"), (e) => e instanceof SetupPhoenixError && e.code === 2);
});

test("upsertEnvKeys y ensureEnvExample documentan PHOENIX_* sin secretos", () => {
  assert.deepEqual(PROJECT_ENV_KEYS, [COLLECTOR_ENV_KEY, "PHOENIX_JUDGE_BASE_URL", "PHOENIX_JUDGE_API_KEY", "PHOENIX_JUDGE_MODEL"]);
  assert.equal(PHOENIX_HOST_DEFAULT, "http://127.0.0.1:6006");
  assert.equal(JUDGE_MODEL_DEFAULT, "");

  const env = upsertEnvKeys("OTRA=valor\n", { [COLLECTOR_ENV_KEY]: PHOENIX_HOST_DEFAULT });
  const values = parseEnv(env);
  assert.equal(values[COLLECTOR_ENV_KEY], PHOENIX_HOST_DEFAULT);
  assert.equal(values.OTRA, "valor");
  assert.equal(values.PHOENIX_JUDGE_MODEL, undefined);

  const example = ensureEnvExample("# base\n");
  assert.equal(example.result, "updated");
  assert.match(example.text, /^# PHOENIX_COLLECTOR_ENDPOINT=http:\/\/127\.0\.0\.1:6006$/m);
  for (const key of ["PHOENIX_JUDGE_BASE_URL", "PHOENIX_JUDGE_API_KEY", "PHOENIX_JUDGE_MODEL"]) {
    assert.match(example.text, new RegExp(`^# ${key}=$`, "m"), key);
  }
  assert.deepEqual(parseEnv(example.text), {}, "todo comentado y sin valores");
  assert.equal(ensureEnvExample(example.text).result, "unchanged");

  const removed = removeEnvKeys(env, [COLLECTOR_ENV_KEY]);
  assert.deepEqual(removed.removed, [COLLECTOR_ENV_KEY]);
  assert.equal(removed.text, "OTRA=valor\n");
});

test("merge sandbox añade localhost sin activar sandbox", () => {
  const claude = mergeClaudeSandbox('{"sandbox":{"network":{"allowedDomains":["github.com"]}}}\n');
  assert.ok(claude.added.includes("localhost"));
  const claudeData = JSON.parse(claude.text);
  assert.deepEqual(claudeData.sandbox.network.allowedDomains.slice(-2).sort(), ["127.0.0.1", "localhost"].sort());
  assert.equal(claudeData.sandbox.enabled, undefined);

  const cursor = mergeCursorSandbox(null);
  assert.ok(JSON.parse(cursor.text).networkPolicy.allow.includes("localhost"));

  const codex = mergeCodexSandbox('default_permissions = "github-net"\n\n[permissions.github-net.network.domains]\n"github.com" = "allow"\n');
  assert.match(codex.text, /"localhost" = "allow"/);
  assert.match(codex.text, /"127\.0\.0\.1" = "allow"/);

  // La reversión quita solo lo que se añadió.
  const reverted = revertClaudeSandbox(claude.text, claude.added);
  assert.deepEqual(JSON.parse(reverted.text).sandbox.network.allowedDomains, ["github.com"]);
});

test("detect sin monitoreo", async () => {
  // Escenario 1: sin uv, proceso, hooks, plugin ni variables; no escribe nada.
  const dir = project();
  for (const tool of TOOLS) {
    const r = await detect({ root: dir, tool, run: fakeRun(NO_UV), fetchImpl: down, killImpl: deadKill });
    assert.equal(r.uv.ok, false);
    assert.equal(r.uv.install, UV_INSTALL);
    assert.deepEqual(r.process, { pidFile: PID_FILE, pid: null, alive: false });
    assert.equal(r.health.ok, false);
    assert.equal(r.phoenixDir.exists, false);
    assert.equal(r.env.exists, false);
    assert.deepEqual(r.env.keysPresent, Object.fromEntries(PROJECT_ENV_KEYS.map((k) => [k, false])));
    for (const t of ["claude", "cursor", "codex", "opencode"]) assert.equal(r.hooks[t].registered, false, `${tool}/${t}`);
    assert.deepEqual(r.otherToolsRegistered, []);
    assert.equal(r.retentionDays, RETENTION_DAYS);
    assert.equal(RETENTION_DAYS, 30);
  }
  assert.deepEqual(readdirSync(dir), [], "detect no escribe");
  await assert.rejects(() => detect({ root: dir, run: fakeRun() }), (e) => e instanceof SetupPhoenixError && e.code === 2);
});

test("detect informa de uv, del proceso guardado y de /healthz", async () => {
  const dir = project();
  const withUv = await detect({ root: dir, tool: "claude", run: fakeRun(), fetchImpl: healthy, killImpl: deadKill });
  assert.equal(withUv.uv.ok, true);
  assert.equal(withUv.uv.version, "0.5.0");
  assert.equal(withUv.uv.install, null);
  assert.equal(withUv.health.ok, true);
  assert.equal(withUv.health.url, `${PHOENIX_HOST_DEFAULT}/healthz`);

  storePid(dir, 4242);
  const alive = await detect({ root: dir, tool: "claude", run: fakeRun(), fetchImpl: down, killImpl: aliveKill });
  assert.deepEqual(alive.process, { pidFile: PID_FILE, pid: 4242, alive: true });
  const dead = await detect({ root: dir, tool: "claude", run: fakeRun(), fetchImpl: down, killImpl: deadKill });
  assert.deepEqual(dead.process, { pidFile: PID_FILE, pid: 4242, alive: false });
  assert.equal(readFileSync(join(dir, PID_FILE), "utf8"), "4242\n", "detect no borra el PID");

  writeFileSync(join(dir, PID_FILE), "no-es-un-pid\n");
  const invalid = await detect({ root: dir, tool: "claude", run: fakeRun(), fetchImpl: down, killImpl: aliveKill });
  assert.equal(invalid.process.invalid, true);
  assert.equal(invalid.process.alive, false);
});

test("detect informa de las variables PHOENIX_* sin sus valores", async () => {
  const dir = project();
  writeFileSync(join(dir, ".env"), `${COLLECTOR_ENV_KEY}=http://127.0.0.1:6006\nPHOENIX_JUDGE_API_KEY=clave-secreta-del-juez-123\nOTRA=x\n`);
  const r = await detect({ root: dir, tool: "claude", run: fakeRun(NO_UV), fetchImpl: down, killImpl: deadKill });
  assert.equal(r.env.keysPresent[COLLECTOR_ENV_KEY], true);
  assert.equal(r.env.keysPresent.PHOENIX_JUDGE_API_KEY, true);
  assert.equal(r.env.keysPresent.PHOENIX_JUDGE_MODEL, false);
  assert.ok(!JSON.stringify(r).includes("clave-secreta-del-juez-123"));
});

test("apply por herramienta", async () => {
  // Escenario 10: configuración lista sin arrancar nada, y solo el adaptador de la herramienta pedida.
  const ADAPTER_FILES = {
    claude: ".claude/settings.json",
    cursor: ".cursor/hooks.json",
    codex: ".codex/hooks.json",
    opencode: OPENCODE_PLUGIN_FILE,
  };
  for (const tool of TOOLS) {
    const dir = project();
    const r = await apply({ root: dir, tool });
    assert.equal(r.tool, tool);
    assert.equal(r.retentionDays, 30);
    assert.ok(!existsSync(join(dir, PID_FILE)), "apply no arranca Phoenix ni guarda un PID");
    assert.ok(!existsSync(join(dir, PHOENIX_DIR, "phoenix.log")));
    assert.deepEqual(readdirSync(join(dir, PHOENIX_DIR)).sort(), [".gitignore", "apply-state.json", "data"]);
    assert.equal(readFileSync(join(dir, PHOENIX_DIR, ".gitignore"), "utf8"), "*\n");
    assert.ok(existsSync(join(dir, PHOENIX_DIR, "data")), "carpeta de datos");

    const env = parseEnv(readFileSync(join(dir, ".env"), "utf8"));
    assert.deepEqual(Object.keys(env), [COLLECTOR_ENV_KEY], "solo el interruptor en el .env");
    assert.equal(env[COLLECTOR_ENV_KEY], PHOENIX_HOST_DEFAULT);

    const example = readFileSync(join(dir, ".env.example"), "utf8");
    assert.deepEqual(parseEnv(example), {}, ".env.example sin valores");
    for (const key of PROJECT_ENV_KEYS) assert.match(example, new RegExp(key));

    if (tool === "claude") {
      const settings = JSON.parse(readFileSync(join(dir, ".claude", "settings.json"), "utf8"));
      assert.deepEqual(settings.sandbox.network.allowedDomains.sort(), ["127.0.0.1", "localhost"]);
      assert.equal(settings.sandbox.enabled, undefined, "no activa el sandbox");
      assert.match(JSON.stringify(settings.hooks), /setup-phoenix\/scripts\/telemetry\/adapters\/claude\.mjs/);
    }
    if (tool === "cursor") {
      assert.ok(JSON.parse(readFileSync(join(dir, ".cursor", "sandbox.json"), "utf8")).networkPolicy.allow.includes("127.0.0.1"));
      assert.match(readFileSync(join(dir, ".cursor", "hooks.json"), "utf8"), /setup-phoenix\/scripts\/telemetry\/adapters\/cursor\.mjs/);
    }
    if (tool === "codex") {
      const config = readFileSync(join(dir, ".codex", "config.toml"), "utf8");
      assert.match(config, /"localhost" = "allow"/);
      assert.match(config, /"127\.0\.0\.1" = "allow"/);
      assert.match(readFileSync(join(dir, ".codex", "hooks.json"), "utf8"), /setup-phoenix\/scripts\/telemetry\/adapters\/codex\.mjs/);
    }
    if (tool === "opencode") {
      assert.equal(OPENCODE_PLUGIN_DIR, ".opencode/plugins/delivery-workflow-phoenix");
      assert.ok(existsSync(join(dir, OPENCODE_PLUGIN_FILE)));
      assert.equal(r.sandbox.opencode, undefined, "OpenCode no tiene allowlist de proyecto");
    }
    // Solo el adaptador de la herramienta pedida: los ficheros de las otras no existen.
    for (const other of TOOLS.filter((t) => t !== tool)) {
      assert.ok(!existsSync(join(dir, ADAPTER_FILES[other])), `${tool}: no debe registrar ${other}`);
    }
    assert.equal(
      (r.notes ?? []).some((n) => /127\.0\.0\.1/.test(n) && /autenticación/.test(n)),
      true,
      "avisa de la falta de autenticación",
    );
    assert.ok((r.notes ?? []).some((n) => n.includes("/start-phoenix") && n.includes(UV_INSTALL)), "nombra /start-phoenix y la orden de uv");
  }
});

test("apply exige --tool, deja un solo adaptador y la telemetría va con la última herramienta", async () => {
  // CB-10 y RF-11: el último apply decide el adaptador registrado.
  const dir = project();
  const run = fakeRun();
  await assert.rejects(() => apply({ root: dir }), (e) => e instanceof SetupPhoenixError && e.code === 2 && /--tool/.test(e.message));

  await apply({ root: dir, tool: "claude" });
  assert.match(readFileSync(join(dir, ".claude", "settings.json"), "utf8"), /adapters\/claude\.mjs/);
  const r = await apply({ root: dir, tool: "cursor" });
  assert.ok(existsSync(join(dir, ".cursor", "hooks.json")));
  const claudeSettings = readFileSync(join(dir, ".claude", "settings.json"), "utf8");
  assert.doesNotMatch(claudeSettings, /adapters\/claude\.mjs/);
  assert.doesNotMatch(claudeSettings, /localhost/);
  assert.equal(r.hooks.claude.result, "updated");
  assert.equal(r.hooks.codex.result, "missing");
  assert.ok(!existsSync(join(dir, ".codex", "hooks.json")));

  const d = await detect({ root: dir, tool: "cursor", run });
  assert.deepEqual(d.otherToolsRegistered, []);
  assert.equal(d.hooks.cursor.registered, true);
});

test("apply no arranca Phoenix", async () => {
  // Escenario 12: sin uv en el PATH ni proceso, apply deja la configuración y no lanza nada.
  const dir = project();
  const calls = [];
  let spawned = 0;
  const r = await apply({ root: dir, tool: "claude", run: fakeRun(NO_UV, calls), spawnImpl: () => (spawned += 1), fetchImpl: down });
  assert.equal(spawned, 0);
  assert.deepEqual(calls, [], "apply no ejecuta ninguna orden");
  assert.ok(existsSync(join(dir, ".env")), "la variable queda escrita: los eventos esperan en la cola");
  assert.ok(existsSync(join(dir, ".claude", "settings.json")));
  assert.ok(existsSync(join(dir, PHOENIX_DIR, "data")));
  assert.ok(!existsSync(join(dir, PID_FILE)));
  assert.deepEqual(r.warnings, []);
  assert.ok(r.notes.some((n) => n.includes("/start-phoenix") && n.includes(UV_INSTALL)));
});

test("apply conserva ediciones manuales", async () => {
  // Escenario 11: hooks, sandbox o plugin editados a mano se conservan y se avisa.
  const MANAGED = {
    claude: { ".claude/settings.json": "json" },
    cursor: { ".cursor/sandbox.json": "json", ".cursor/hooks.json": "json" },
    codex: { ".codex/config.toml": "toml", ".codex/hooks.json": "json" },
  };
  for (const [tool, managed] of Object.entries(MANAGED)) {
    const dir = project();
    await apply({ root: dir, tool });

    // Un apply sin cambios no es edición manual: no avisa ni conserva.
    const clean = await apply({ root: dir, tool });
    assert.deepEqual(clean.warnings, [], tool);
    assert.equal(clean.sandbox[tool].result, "unchanged", tool);
    assert.equal(clean.hooks[tool].result, "unchanged", tool);

    for (const [rel, kind] of Object.entries(managed)) {
      const path = join(dir, rel);
      assert.ok(existsSync(path), `${rel}: debe existir tras apply`);
      if (kind === "json") {
        const data = JSON.parse(readFileSync(path, "utf8"));
        data.manualMarker = `manual-${tool}`;
        writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
      } else {
        writeFileSync(path, `${readFileSync(path, "utf8")}manual_marker = "manual-${tool}"\n`);
      }
    }

    const second = await apply({ root: dir, tool });
    assert.equal(second.sandbox[tool].result, "conserved", tool);
    assert.equal(second.hooks[tool].result, "conserved", tool);
    for (const rel of Object.keys(managed)) {
      assert.ok((second.warnings ?? []).some((w) => w.includes(rel)), `apply: debe avisar de ${rel}`);
      assert.match(readFileSync(join(dir, rel), "utf8"), new RegExp(`manual-${tool}`), `${rel}: el contenido manual sobrevive`);
    }

    // reset conserva y avisa igual que apply.
    const r = await reset({ root: dir, dropData: false, killImpl: deadKill });
    assert.equal(r.sandbox[tool].result, "conserved", tool);
    assert.equal(r.hooks[tool].result, "conserved", tool);
  }
});

test("apply conserva el valor de PHOENIX_COLLECTOR_ENDPOINT y el resto del .env", async () => {
  const dir = project();
  writeFileSync(join(dir, ".env"), `GITHUB_TOKEN=ghp_unvalorlargodeprueba\n${COLLECTOR_ENV_KEY}=http://127.0.0.1:7007\n`);
  await apply({ root: dir, tool: "codex" });
  const env = parseEnv(readFileSync(join(dir, ".env"), "utf8"));
  assert.equal(env[COLLECTOR_ENV_KEY], "http://127.0.0.1:7007");
  assert.equal(env.GITHUB_TOKEN, "ghp_unvalorlargodeprueba");
});

test("reset conserva .phoenix y avisa del proceso", async () => {
  // Escenario 13: hooks, allowlist y variable desaparecen; .phoenix/ y sus datos siguen; un evento posterior no se envía.
  const dir = project();
  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ sandbox: { network: { allowedDomains: ["github.com", "localhost"] } } }, null, 2));
  await apply({ root: dir, tool: "claude" });
  writeFileSync(join(dir, PHOENIX_DIR, "data", "phoenix.db"), "datos de prueba");
  storePid(dir, 4242);

  const signals = [];
  const killImpl = (target, signal) => {
    signals.push([target, signal]);
    return true;
  };
  const r = await reset({ root: dir, killImpl });
  assert.equal(r.hooks.claude.result, "updated", "los hooks de Claude comparten settings.json: se quitan sus entradas");
  assert.ok(r.env.removed.includes(COLLECTOR_ENV_KEY));
  assert.equal(r.data.dropped, false);
  assert.ok(r.warnings.some((w) => w.includes("4242") && w.includes("/stop-phoenix")), "avisa del proceso vivo y nombra /stop-phoenix");
  assert.ok(signals.every(([, signal]) => signal === 0), "reset solo comprueba el proceso: no lo para");

  const settings = JSON.parse(readFileSync(join(dir, ".claude", "settings.json"), "utf8"));
  assert.ok(!settings.hooks || !/setup-phoenix/.test(JSON.stringify(settings.hooks)));
  assert.deepEqual(settings.sandbox.network.allowedDomains.sort(), ["github.com", "localhost"], "la allowlist previa se conserva");
  assert.equal(parseEnv(readFileSync(join(dir, ".env"), "utf8"))[COLLECTOR_ENV_KEY], undefined);
  assert.equal(readFileSync(join(dir, PID_FILE), "utf8"), "4242\n", "el PID se conserva");
  assert.equal(readFileSync(join(dir, PHOENIX_DIR, "data", "phoenix.db"), "utf8"), "datos de prueba");
  assert.ok(!existsSync(join(dir, PHOENIX_DIR, "apply-state.json")));

  let calls = 0;
  const sent = await sendTelemetry({ tool: "claude", harnessEvent: "Stop" }, {
    cwd: dir,
    fetchImpl: async () => {
      calls += 1;
      return { ok: true, status: 200 };
    },
  });
  assert.equal(sent.sent, false);
  assert.equal(calls, 0, "tras reset no se envía");

  // Sin proceso vivo, reset no avisa.
  const quiet = project();
  await apply({ root: quiet, tool: "codex" });
  storePid(quiet, 4242);
  assert.deepEqual((await reset({ root: quiet, killImpl: deadKill })).warnings, []);
});

test("reset --drop-data", async () => {
  // Escenario 14: sin proceso vivo borra .phoenix/ de inmediato; con proceso vivo se niega con código 3 y no cambia nada.
  const dir = project();
  await apply({ root: dir, tool: "cursor" });
  mkdirSync(join(dir, PHOENIX_DIR, "telemetry-queue"), { recursive: true });
  writeFileSync(join(dir, PHOENIX_DIR, "telemetry-queue", "1.json"), "{}");

  const soft = await reset({ root: dir, killImpl: deadKill });
  assert.equal(soft.hooks.cursor.result, "removed");
  assert.ok(existsSync(join(dir, PHOENIX_DIR)));

  await apply({ root: dir, tool: "opencode" });
  storePid(dir, 4242);
  const snapshot = (d) => ({
    env: readFileSync(join(d, ".env"), "utf8"),
    files: readdirSync(join(d, PHOENIX_DIR)).sort(),
    plugin: existsSync(join(d, OPENCODE_PLUGIN_FILE)),
  });
  const before = snapshot(dir);
  await assert.rejects(
    () => reset({ root: dir, dropData: true, killImpl: aliveKill }),
    (e) => e instanceof SetupPhoenixError && e.code === 3 && /\/stop-phoenix/.test(e.message) && /4242/.test(e.message),
  );
  assert.deepEqual(snapshot(dir), before, "la negativa no cambia nada");

  const hard = await reset({ root: dir, dropData: true, killImpl: deadKill });
  assert.equal(hard.hooks.opencode.result, "removed");
  assert.deepEqual(hard.data, { dropped: true, path: ".phoenix/" });
  assert.ok(!existsSync(join(dir, PHOENIX_DIR)), "borra datos, cola, sesiones, PID y registro");
});

test("reset --tool quita solo ese adaptador y conserva la variable y los datos", async () => {
  const dir = project();
  await apply({ root: dir, tool: "codex" });
  const r = await reset({ root: dir, tool: "codex", killImpl: deadKill });
  assert.equal(r.hooks.codex.result, "removed");
  assert.deepEqual(r.env.removed, []);
  assert.ok(parseEnv(readFileSync(join(dir, ".env"), "utf8"))[COLLECTOR_ENV_KEY]);
  assert.ok(existsSync(join(dir, PHOENIX_DIR, "data")));
  assert.ok(!existsSync(join(dir, ".codex", "hooks.json")));

  // Con --tool, --drop-data tampoco borra la carpeta, ni se niega con el proceso vivo.
  storePid(dir, 4242);
  const withDrop = await reset({ root: dir, tool: "codex", dropData: true, killImpl: aliveKill });
  assert.equal(withDrop.data.dropped, false);
  assert.ok(existsSync(join(dir, PHOENIX_DIR)));
});

test("reset conserva hooks.json editado a mano", async () => {
  const dir = project();
  await apply({ root: dir, tool: "cursor" });
  writeFileSync(join(dir, ".cursor", "hooks.json"), `${JSON.stringify({ version: 1, hooks: { stop: [] } }, null, 2)}\n`);
  const r = await reset({ root: dir, dropData: true, killImpl: deadKill });
  assert.equal(r.hooks.cursor.result, "conserved");
  assert.ok(existsSync(join(dir, ".cursor", "hooks.json")));
  assert.ok((r.warnings ?? []).some((w) => /hooks\.json/.test(w)));
});

test("detect opencode verifica el plugin", async () => {
  // Escenario 15: registered, loaded, subscribe, testSend y sent, sin secretos; un plugin roto no cuenta como cargado.
  const dir = project();
  const run = fakeRun(NO_UV);
  await apply({ root: dir, tool: "opencode" });
  cpSync(TELEMETRY_SRC, join(dir, ".agents/skills/setup-phoenix/scripts/telemetry"), { recursive: true });
  writeFileSync(join(dir, ".env"), `${COLLECTOR_ENV_KEY}=http://127.0.0.1:1\nAPI_TOKEN=valor-secreto-de-prueba-123\n`);

  const r = await detect({ root: dir, tool: "opencode", run, fetchImpl: down, killImpl: deadKill });
  const oc = r.hooks.opencode;
  assert.equal(oc.registered, true);
  assert.equal(oc.loaded, true);
  assert.equal(oc.subscribe, true);
  assert.equal(oc.testSend, true);
  assert.equal(oc.sent, false, "el colector de prueba no responde");
  assert.ok(oc.script.endsWith("send.mjs"));
  assert.ok(!JSON.stringify(r).includes("valor-secreto-de-prueba-123"));
  assert.ok(!existsSync(join(dir, PHOENIX_DIR, "telemetry-queue")), "el envío de prueba no encola");

  const broken = project();
  mkdirSync(join(broken, OPENCODE_PLUGIN_DIR), { recursive: true });
  writeFileSync(join(broken, OPENCODE_PLUGIN_FILE), "esto no es TypeScript (((");
  const bad = await detect({ root: broken, tool: "opencode", run, fetchImpl: down, killImpl: deadKill });
  assert.equal(bad.hooks.opencode.registered, true);
  assert.equal(bad.hooks.opencode.loaded, false);
  assert.ok(bad.hooks.opencode.reasons.length > 0);
});

test("la CLI imprime JSON y falla con el código del error", async () => {
  const dir = project();
  const out = JSON.parse(await runCli(["apply", "--tool", "claude", "--root", dir]));
  assert.equal(out.tool, "claude");
  assert.ok(existsSync(join(dir, PHOENIX_DIR, "data")));
  await assert.rejects(() => runCli(["apply", "--root", dir]), (e) => e instanceof SetupPhoenixError && e.code === 2);
  await assert.rejects(() => runCli(["detect", "--tool", "claude", "--drop-data"]), /--drop-data solo aplica con reset/);
  await assert.rejects(() => runCli(["limpiar"]), (e) => e instanceof SetupPhoenixError && e.code === 2);
  const reset1 = JSON.parse(await runCli(["reset", "--root", dir]));
  assert.equal(reset1.data.dropped, false);
  assert.deepEqual(reset1.warnings, []);
});
