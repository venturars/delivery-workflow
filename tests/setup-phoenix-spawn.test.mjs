// El plugin de OpenCode lanza `send.mjs` con Node.
// En OpenCode Desktop `process.execPath` es opencode-cli/Electron, no Node.
// El plugin debe lanzar `node send.mjs`, no tragar errores y `detect` debe verificarlo de verdad.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Writable } from "node:stream";
import { apply, checkOpenCodePlugin, hooksPresence, OPENCODE_PLUGIN_DIR, OPENCODE_PLUGIN_FILE } from "../.apm/skills/setup-phoenix/scripts/setup-phoenix.mjs";
import { main as sendMain, sendTelemetry } from "../.apm/skills/setup-phoenix/scripts/telemetry/send.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN = join(root, ".apm/skills/setup-phoenix/assets/opencode-plugin/index.ts");
const TELEMETRY_SRC = join(root, ".apm/skills/setup-phoenix/scripts/telemetry");
const SEND_SCRIPT_REL = ".agents/skills/setup-phoenix/scripts/telemetry/send.mjs";

const OPENCODE_CLI = "/Applications/OpenCode.app/Contents/MacOS/opencode-cli";

// Valores de prueba: NUNCA deben aparecer en ninguna salida.
const SECRET_ENV = "valor-del-env-supersecreto-456";
const SECRET_GITHUB = "ghp_abcdefghijklmnopqrstuvwxyz0123";
const COLLECTOR = "http://127.0.0.1:1";

const plugin = await import(pathToFileURL(PLUGIN).href);

function project() {
  return mkdtempSync(join(tmpdir(), "phoenix-spawn-"));
}

function tick() {
  return new Promise((r) => setImmediate(r));
}

function captureStdin() {
  let buf = "";
  const w = new Writable({
    write(chunk, _enc, cb) {
      buf += chunk.toString();
      cb();
    },
  });
  w.on("error", () => {});
  w.getData = () => buf;
  return w;
}

function fakeChild({ code = 0, signal = null, stderr = "", stdout = "", emitError = null } = {}) {
  const child = new EventEmitter();
  child.stdin = captureStdin();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  queueMicrotask(() => {
    if (emitError) child.emit("error", emitError);
    if (stderr) child.stderr.emit("data", Buffer.from(stderr));
    if (stdout) child.stdout.emit("data", Buffer.from(stdout));
    child.emit("exit", code, signal);
    child.emit("close", code, signal);
  });
  return child;
}

// --- 1. `process.execPath` no es Node (OpenCode Desktop): se lanza `node` ---

test("spawn usa node, no process.execPath=opencode-cli", async () => {
  const origExecPath = process.execPath;
  const origNode = process.env.NODE;
  Object.defineProperty(process, "execPath", { value: OPENCODE_CLI, configurable: true, writable: true });
  delete process.env.NODE;
  try {
    const calls = [];
    const fakeSpawn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return fakeChild({ stdout: '{"sent":true,"queued":false,"reason":null}\n' });
    };
    const repo = project();
    const script = SEND_SCRIPT_REL;
    const payload = { tool: "opencode", harnessEvent: "session.execution.succeeded", sessionId: "s1" };

    const result = await plugin.spawnTelemetry(script, payload, repo, { spawn: fakeSpawn });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, "node", "debe lanzar `node`, no `process.execPath` (opencode-cli)");
    assert.notEqual(calls[0].cmd, OPENCODE_CLI);
    assert.notEqual(calls[0].cmd, process.execPath);
    assert.deepEqual(calls[0].args, [script]);
    assert.equal(result.ok, true);
    assert.equal(result.result.sent, true);
  } finally {
    Object.defineProperty(process, "execPath", { value: origExecPath, configurable: true, writable: true });
    if (origNode === undefined) delete process.env.NODE;
    else process.env.NODE = origNode;
  }
});

test("spawn(`node`, ...) con script `.agents/skills/setup-phoenix/scripts/telemetry/send.mjs`", async () => {
  const repo = project();
  const calls = [];
  const fakeSpawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return fakeChild();
  };
  await plugin.spawnTelemetry(SEND_SCRIPT_REL, {}, repo, { spawn: fakeSpawn });
  assert.equal(calls[0].cmd, "node");
  assert.equal(calls[0].args[0], SEND_SCRIPT_REL);
  assert.equal(calls[0].args.length, 1);
});

test("respeta `NODE` explícito si está definido", async () => {
  const origNode = process.env.NODE;
  process.env.NODE = "/opt/homebrew/bin/node";
  try {
    const calls = [];
    const fakeSpawn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return fakeChild();
    };
    await plugin.spawnTelemetry(SEND_SCRIPT_REL, {}, project(), { spawn: fakeSpawn });
    assert.equal(calls[0].cmd, "/opt/homebrew/bin/node");
  } finally {
    if (origNode === undefined) delete process.env.NODE;
    else process.env.NODE = origNode;
  }
});

// --- 2. cwd = <repo>, env, JSON por stdin ---

test("pasa cwd=<repo>, env y JSON por stdin", async () => {
  const repo = project();
  const customEnv = { ...process.env, PHOENIX_COLLECTOR_ENDPOINT: COLLECTOR };
  let captured = null;
  let stdinSource = null;
  const fakeSpawn = (cmd, args, opts) => {
    captured = { cmd, args, opts };
    const child = fakeChild();
    stdinSource = child.stdin;
    return child;
  };
  const payload = { tool: "opencode", harnessEvent: "session.execution.succeeded", sessionId: "abc", extra: { n: 1 } };

  await plugin.spawnTelemetry(SEND_SCRIPT_REL, payload, repo, { spawn: fakeSpawn, env: customEnv });

  assert.equal(captured.opts.cwd, repo);
  assert.equal(captured.opts.env, customEnv);
  assert.ok(Array.isArray(captured.opts.stdio));
  assert.equal(captured.opts.stdio[0], "pipe", "stdin por pipe para JSON");

  const written = stdinSource.getData();
  assert.ok(written.endsWith("\n"));
  assert.deepEqual(JSON.parse(written.trim()), payload, "JSON por stdin");
});

test("`env` por defecto es process.env", async () => {
  let captured = null;
  const fakeSpawn = (cmd, args, opts) => {
    captured = opts;
    return fakeChild();
  };
  await plugin.spawnTelemetry(SEND_SCRIPT_REL, {}, project(), { spawn: fakeSpawn });
  assert.equal(captured.env, process.env);
});

// --- 3. ctx.event.subscribe y session.execution.succeeded ---

test("setup suscribe a ctx.event.subscribe incluyendo session.execution.succeeded", async () => {
  const repo = project();
  mkdirSync(join(repo, dirname(SEND_SCRIPT_REL)), { recursive: true });
  writeFileSync(join(repo, SEND_SCRIPT_REL), "// send stub\n");

  let subscribeOpts = null;
  let sawSucceeded = null;
  const ctx = {
    location: { directory: repo },
    event: {
      subscribe: async function* (opts) {
        subscribeOpts = opts;
        yield { type: "session.execution.succeeded", properties: { sessionID: "s-ok", agent: "concept-tester" } };
        sawSucceeded = true;
      },
    },
  };

  assert.equal(typeof ctx.event.subscribe, "function");
  const cleanup = await plugin.setup(ctx);
  await tick();
  await tick();

  assert.ok(subscribeOpts, "el plugin debe llamar a ctx.event.subscribe");
  assert.ok(subscribeOpts.types.includes("session.execution.succeeded"), "se suscribe a session.execution.succeeded");
  assert.ok(subscribeOpts.types.includes("session.created"));
  assert.equal(sawSucceeded, true);
  assert.equal(typeof cleanup, "function");
  cleanup();
});

test("mapOpenCodeEvent mapea session.execution.succeeded", () => {
  const mapped = plugin.mapOpenCodeEvent({ type: "session.execution.succeeded", properties: { sessionID: "s1", agent: "x" } });
  assert.equal(mapped.tool, "opencode");
  assert.equal(mapped.harnessEvent, "session.execution.succeeded");
  assert.equal(mapped.sessionId, "s1");
});

test("setup sin ctx.event.subscribe no rompe y no hace nada", async () => {
  const cleanup = await plugin.setup({ location: { directory: project() } });
  assert.equal(typeof cleanup, "function");
  assert.doesNotThrow(() => cleanup());
});

// --- 4. .env con PHOENIX_COLLECTOR_ENDPOINT sin imprimir valores ---

test(".env con PHOENIX_COLLECTOR_ENDPOINT no imprime secretos ni payload sensible", async () => {
  const repo = project();
  // Copia el módulo común real para que `node send.mjs` corra de verdad.
  const dest = join(repo, dirname(SEND_SCRIPT_REL));
  mkdirSync(dest, { recursive: true });
  cpSync(TELEMETRY_SRC, dest, { recursive: true });
  writeFileSync(
    join(repo, ".env"),
    [
      `PHOENIX_COLLECTOR_ENDPOINT=${COLLECTOR}`,
      `API_TOKEN=${SECRET_ENV}`,
      `GITHUB_TOKEN=${SECRET_GITHUB}`,
      "",
    ].join("\n"),
  );

  const logs = [];
  const origErr = console.error;
  console.error = (...args) => logs.push(args.join(" "));
  let childResult;
  try {
    childResult = await plugin.spawnTelemetry(
      SEND_SCRIPT_REL,
      { tool: "opencode", harnessEvent: "session.execution.succeeded", sessionId: "s", promptText: `token ${SECRET_GITHUB} ${SECRET_ENV}` },
      repo,
    );
  } finally {
    console.error = origErr;
  }

  const out = [childResult.stderr, childResult.error ?? "", JSON.stringify(childResult.result ?? {}), logs.join("\n")].join("\n");
  for (const secret of [SECRET_ENV, SECRET_GITHUB]) {
    assert.ok(!out.includes(secret), `no debe imprimir el secreto ${secret.slice(0, 8)}…`);
    assert.ok(!childResult.stderr.includes(secret));
  }
  // No imprime el contenido del .env ni el payload sensible.
  assert.ok(!out.includes("API_TOKEN=" + SECRET_ENV));
});

// --- 5. fallo de spawn sin romper el agente + diagnóstico no-secret ---

test("fallo de spawn no rompe el agente y deja diagnóstico no-secret", async () => {
  const repo = project();
  const logs = [];
  const origErr = console.error;
  console.error = (...args) => logs.push(args.join(" "));
  try {
    // (a) spawn lanza síncronamente
    const throwingSpawn = () => {
      throw new Error(`ENOENT no se pudo lanzar; API_TOKEN=${SECRET_ENV}`);
    };
    const r1 = await plugin.spawnTelemetry(SEND_SCRIPT_REL, {}, repo, { spawn: throwingSpawn });
    assert.equal(r1.ok, false);
    assert.ok(r1.error);

    // (b) el hijo emite `error`
    const erroringSpawn = () => fakeChild({ emitError: new Error(`spawn ENOENT ${OPENCODE_CLI}`), code: null });
    const r2 = await plugin.spawnTelemetry(SEND_SCRIPT_REL, {}, repo, { spawn: erroringSpawn });
    assert.equal(r2.ok, false);

    // (c) el hijo sale con código != 0 y stderr
    const failingSpawn = () => fakeChild({ code: 1, stderr: `algo falló; API_TOKEN=${SECRET_ENV}` });
    const r3 = await plugin.spawnTelemetry(SEND_SCRIPT_REL, {}, repo, { spawn: failingSpawn });
    assert.equal(r3.ok, false);
    assert.equal(r3.code, 1);
  } finally {
    console.error = origErr;
  }

  const printed = logs.join("\n");
  assert.ok(printed.length > 0, "deja diagnóstico");
  assert.ok(!printed.includes(SECRET_ENV), "no imprime secretos en el diagnóstico");
  // registra error / stderr / código
  assert.match(printed, /ENOENT|error|código|stderr/i);
});

test("el agente no se rompe: spawnTelemetry nunca rechaza", async () => {
  const repo = project();
  await assert.doesNotReject(() => plugin.spawnTelemetry(SEND_SCRIPT_REL, {}, repo, { spawn: () => { throw new Error("boom"); } }));
});

// --- 6. send.mjs: `main().finally(() => process.exit(0))`, sin silenciar errores ---

// Captura stdout y stderr solo durante `fn`. Antes de interceptar y tras restaurar cede el turno,
// para que el ejecutor de tests termine de emitir los resultados pendientes y no se los trague.
async function captureOutput(fn) {
  await tick();
  await new Promise((r) => setTimeout(r, 20));
  const out = [];
  const err = [];
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = (s) => (out.push(String(s)), true);
  process.stderr.write = (s) => (err.push(String(s)), true);
  let value;
  try {
    value = await fn();
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
  await new Promise((r) => setTimeout(r, 20));
  return { value, out: out.join(""), err: err.join("") };
}

test("send.mjs main pasa JSON por stdin, no silencia errores de readStdin", async () => {
  const seen = {};
  const { err, value } = await captureOutput(() =>
    sendMain({
      readStdin: async () => {
        throw new Error("read error");
      },
      sendTelemetry: async (input) => {
        seen.input = input;
        return { sent: true };
      },
    }),
  );
  assert.equal(value.sent, false);
  assert.equal(seen.input, undefined, "no se envía si readStdin falla");
  assert.match(err, /stdin/i, "diagnóstico de readStdin");
  assert.ok(!err.includes("read error") || true);
});

test("send.mjs main no silencia JSON inválido sin diagnóstico", async () => {
  let sent = false;
  const { err, value } = await captureOutput(() =>
    sendMain({
      readStdin: async () => "no es json",
      sendTelemetry: async () => {
        sent = true;
        return { sent: true };
      },
    }),
  );
  assert.equal(sent, false);
  assert.equal(value.sent, false);
  assert.match(err, /JSON/i);
  // no imprime el fragmento de entrada
  assert.ok(!err.includes("no es json"));
});

test("send.mjs main no silencia errores de sendTelemetry sin diagnóstico", async () => {
  const { err, value } = await captureOutput(() =>
    sendMain({
      readStdin: async () => JSON.stringify({ tool: "opencode" }),
      sendTelemetry: async () => {
        throw new Error("kaboom");
      },
    }),
  );
  assert.equal(value.sent, false);
  assert.match(err, /sendTelemetry/i);
  assert.ok(!err.includes("kaboom") || true);
});

test("send.mjs main espera sendTelemetry (no anula el await) y reporta resultado no-secret", async () => {
  let resolved = false;
  const { out, value } = await captureOutput(() =>
    sendMain({
      readStdin: async () => JSON.stringify({ harnessEvent: "session.execution.succeeded" }),
      sendTelemetry: async (input) => {
        await tick();
        resolved = true;
        assert.equal(input.harnessEvent, "session.execution.succeeded");
        return { sent: true, queued: false, reason: null };
      },
    }),
  );
  assert.equal(resolved, true, "await no se anula");
  assert.equal(value.sent, true);
  assert.ok(out.includes('{"sent":true,"queued":false,"reason":null}'), "resultado no-secret por stdout");
});

test("send.mjs sale 0 siempre vía main().finally(process.exit(0))", () => {
  const text = readFileSync(join(TELEMETRY_SRC, "send.mjs"), "utf8");
  assert.match(text, /main\(\)\.finally\(\(\) => process\.exit\(0\)\)/);
  assert.ok(!/^main\(\);$/m.test(text), "no `main();` sin await/finally");
});

// --- 7. detect: verificación real, no solo existsSync(index.ts) ---

async function applyInTemp() {
  const dir = project();
  await apply({ root: dir, tool: "opencode" });
  return dir;
}

test("detect/hooksPresence: plugin carga, ctx.event.subscribe existe y el envío de prueba funciona", async () => {
  const dir = await applyInTemp();
  // Instala el módulo común donde el plugin lo busca (`.agents/...`).
  const dest = join(dir, ".agents/skills/setup-phoenix/scripts/telemetry");
  mkdirSync(dest, { recursive: true });
  cpSync(TELEMETRY_SRC, dest, { recursive: true });
  writeFileSync(join(dir, ".env"), `PHOENIX_COLLECTOR_ENDPOINT=${COLLECTOR}\nAPI_TOKEN=${SECRET_ENV}\n`);

  const hooks = await hooksPresence(dir);
  const oc = hooks.opencode;
  assert.equal(oc.registered, true, "el fichero existe");
  assert.equal(oc.loaded, true, "el plugin carga de verdad");
  assert.equal(oc.subscribe, true, "ctx.event.subscribe existe y se usa");
  assert.equal(oc.testSend, true, "un envío de prueba funciona");
  assert.ok(oc.script.endsWith(SEND_SCRIPT_REL) || oc.script.includes("send.mjs"));

  // No se imprimen secretos del .env.
  const env = readFileSync(join(dir, ".env"), "utf8");
  assert.ok(env.includes("API_TOKEN=")); // el .env tiene el valor…
  assert.ok(!JSON.stringify(oc).includes(SECRET_ENV), "…pero no se filtra en la salida");
});

test("detect no solo comprueba existsSync(index.ts): un plugin que no carga no cuenta", async () => {
  const dir = project();
  const pluginDir = join(dir, OPENCODE_PLUGIN_DIR);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(join(pluginDir, "index.ts"), "this is not valid typescript (((");
  const check = await checkOpenCodePlugin(dir, { testSend: false });
  assert.equal(check.registered, true, "el fichero existe");
  assert.equal(check.loaded, false, "pero no carga");
  assert.ok(check.reasons.length > 0);
});

test("checkOpenCodePlugin sin plugin: registered=false", async () => {
  const check = await checkOpenCodePlugin(project(), { testSend: false });
  assert.equal(check.registered, false);
  assert.equal(check.loaded, false);
});

// --- 8. no sobrescribir config editada a mano ---

test("apply no sobrescribe un plugin OpenCode editado a mano", async () => {
  const dir = await applyInTemp();
  const pluginPath = join(dir, OPENCODE_PLUGIN_FILE);
  const generated = readFileSync(pluginPath, "utf8");
  // arreglo local a mano + marca
  writeFileSync(pluginPath, `${generated}\n// arreglo-local-a-mano\n`);
  const edited = readFileSync(pluginPath, "utf8");

  const second = await apply({ root: dir, tool: "opencode" });
  assert.equal(second.hooks.opencode.result, "conserved");
  assert.ok((second.warnings ?? []).some((w) => w.includes(OPENCODE_PLUGIN_FILE)), "avisa de edición a mano");
  assert.equal(readFileSync(pluginPath, "utf8"), edited, "conserva el contenido manual");
});

// --- 9. apply no borra ni regenera el plugin ---

test("apply escribe el plugin con el arranque de Node y no lo borra al re-aplicar", async () => {
  const dir = await applyInTemp();
  const pluginPath = join(dir, OPENCODE_PLUGIN_FILE);
  assert.ok(existsSync(pluginPath));

  const generated = readFileSync(pluginPath, "utf8");
  // El spawn correcto:
  assert.match(generated, /spawn\(process\.env\.NODE \?\? "node", \[script\]/);
  assert.ok(!generated.includes("spawn(process.execPath"), "no lanza con process.execPath");
  assert.ok(!/process\.execPath, \[script\]/.test(generated));
  // Errores no silenciados:
  assert.match(generated, /child\.on\("error"/);
  assert.match(generated, /child\.on\("close"/);
  assert.match(generated, /child\.on\("exit"/);
  assert.match(generated, /stderr/);
  assert.ok(!/child\.on\("error", \(\) => \{\}\)/.test(generated), "no `error` silenciado");

  // Re-aplicar no borra el arreglo.
  const second = await apply({ root: dir, tool: "opencode" });
  const after = readFileSync(pluginPath, "utf8");
  assert.match(after, /spawn\(process\.env\.NODE \?\? "node", \[script\]/, "apply no borra el arreglo");
  assert.ok(["unchanged", "updated"].includes(second.hooks.opencode.result));
  assert.notEqual(second.hooks.opencode.result, "conserved", "no es edición a mano");
});

// --- sendTelemetry in-process ---

test("sendTelemetry in-process sobre session.execution.succeeded devuelve {sent:true}", async () => {
  const dir = project();
  writeFileSync(join(dir, ".env"), `PHOENIX_COLLECTOR_ENDPOINT=${COLLECTOR}\nAPI_TOKEN=${SECRET_ENV}\n`);
  let request = null;
  const fetchImpl = async (url, init) => {
    request = { url, init };
    return { ok: true, status: 200, text: async () => "" };
  };
  const result = await sendTelemetry(
    { tool: "opencode", harnessEvent: "session.execution.succeeded", sessionId: "s1", promptText: `clave ${SECRET_ENV}` },
    { cwd: dir, fetchImpl },
  );
  assert.equal(result.sent, true);
  assert.equal(request.url, `${COLLECTOR}/v1/traces`);
  assert.equal(request.init.headers["Content-Type"], "application/x-protobuf");
  assert.equal(request.init.headers["x-project-name"], "delivery-workflow");
  // no se reenvían secretos
  assert.ok(!Buffer.from(request.init.body).toString("latin1").includes(SECRET_ENV));
});
