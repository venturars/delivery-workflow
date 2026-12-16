// Encargo del subagente de Claude Code: se lee del primer mensaje de usuario de su transcripción,
// del `tool_input.prompt` del `PostToolUse` de `Agent` o del estado de sesión, con los payloads saneados de los hooks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";

import { handleClaude } from "../.apm/skills/setup-phoenix/scripts/telemetry/adapters/claude.mjs";
import { readTranscriptAssignment, readTranscriptUsageDelta, resolveClaudeTranscriptPath } from "../.apm/skills/setup-phoenix/scripts/telemetry/claude-transcript-usage.mjs";
import { loadSessionState, mergeSessionState, STATE_DIR } from "../.apm/skills/setup-phoenix/scripts/telemetry/session-state.mjs";
import { listQueued, normalizeEvent, readQueued } from "../.apm/skills/setup-phoenix/scripts/telemetry/send.mjs";
import { firstSpan } from "./fixtures/phoenix/decode-otlp.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS = join(root, "tests/fixtures/phoenix/claude-hooks");
const CLAUDE_ADAPTER = join(root, ".apm/skills/setup-phoenix/scripts/telemetry/adapters/claude.mjs");

// El interruptor también se lee de process.env: los tests parten sin él.
delete process.env.PHOENIX_COLLECTOR_ENDPOINT;

const KEYS = ["issue", "huella", "roundOrClose", "task"];
const REST = "RESTO-DEL-MENSAJE-QUE-NO-DEBE-SALIR";
const SECRET = "ghp_abcdefghijklmnopqrstuvwx";

function project() {
  const dir = mkdtempSync(join(tmpdir(), "claude-subagent-"));
  writeFileSync(join(dir, ".env"), "PHOENIX_COLLECTOR_ENDPOINT=http://127.0.0.1:6006\n");
  return dir;
}

function block({ issue = "380", huella = "d3ec148274c2abbb", ronda = "6", task = "TASK-13" } = {}) {
  return [`Issue: ${issue}`, `Huella: ${huella}`, `Ronda: ${ronda}`, `Task: ${task}`, "", REST].join("\n");
}

function userRow(content) {
  return JSON.stringify({ type: "user", message: { role: "user", content } });
}

function writeTranscript(dir, lines, name = "agent.jsonl") {
  const path = join(dir, name);
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

// Carga un payload saneado y sustituye los marcadores por rutas del directorio temporal de la prueba.
function hook(name, dir, { agentTranscript = join(dir, "agent.jsonl"), prompt, ...extra } = {}) {
  let text = readFileSync(join(HOOKS, `${name}.json`), "utf8");
  text = text
    .replaceAll("__TRANSCRIPT_PATH__", join(dir, "main.jsonl"))
    .replaceAll("__AGENT_TRANSCRIPT_PATH__", agentTranscript)
    .replaceAll("__SCRATCHPAD_DIR__", join(dir, "scratchpad"))
    .replaceAll("__CWD__", dir);
  const payload = JSON.parse(text);
  if ("prompt" in payload) payload.prompt = prompt ?? "";
  return { ...payload, ...extra };
}

function sender(dir, bodies = []) {
  return {
    cwd: dir,
    env: {},
    fetchImpl: async (_url, init) => {
      bodies.push(Buffer.from(init.body));
      return { ok: true, status: 200, text: async () => "" };
    },
  };
}

function failingSender(dir) {
  return { cwd: dir, env: {}, fetchImpl: async () => ({ ok: false, status: 503, text: async () => "" }) };
}

async function stopSpan(dir, payload) {
  const bodies = [];
  const r = await handleClaude(payload, sender(dir, bodies));
  assert.equal(r.sent, true);
  return { span: firstSpan(bodies[0]), raw: bodies[0] };
}

function seedState(dir, sessionId) {
  mergeSessionState(sessionId, { issue: "111", huella: "aaaa1111", roundOrClose: "ronda 2", task: "TASK-02", model: "modelo-estado" }, dir);
}

function stateOf(dir, sessionId) {
  const { updatedAt, ...rest } = loadSessionState(sessionId, dir);
  return rest;
}

const SESSION = "00000000-0000-4000-8000-000000000001";

test("SubagentStop de Claude lleva el encargo de la transcripción", async () => {
  // Escenario 25 (RF-30).
  const dir = project();
  writeTranscript(dir, [userRow(block())]);
  seedState(dir, SESSION);
  const before = stateOf(dir, SESSION);
  const { span, raw } = await stopSpan(dir, hook("SubagentStop", dir));
  assert.equal(span.attributes["metadata.issue"], "380");
  assert.equal(span.attributes["metadata.huella"], "d3ec148274c2abbb");
  assert.equal(span.attributes["metadata.round"], "6");
  assert.equal(span.attributes["metadata.task"], "TASK-13");
  assert.equal(span.attributes["metadata.subagent"], "general-purpose");
  assert.equal(span.attributes["input.value"], undefined);
  assert.equal(raw.includes(REST), false, "el resto del mensaje no sale");
  // RF-32: lo leído de la transcripción no va al estado.
  assert.deepEqual(stateOf(dir, SESSION), before);
});

test("el SubagentStart real no trae prompt", () => {
  const payload = hook("SubagentStart", project());
  assert.equal("prompt" in payload, false);
  assert.equal("agent_transcript_path" in payload, false);
});

test("transcripción sin encargo no inventa metadatos", async () => {
  // Escenario 26 y CB-11 a CB-13.
  const casos = {
    ausente: (dir) => ({ agentTranscript: undefined, drop: true }),
    inexistente: (dir) => ({ agentTranscript: join(dir, "no-existe.jsonl") }),
    ilegible: (dir) => {
      const path = writeTranscript(dir, [userRow(block())], "sin-permiso.jsonl");
      chmodSync(path, 0o000);
      return { agentTranscript: path };
    },
    vacía: (dir) => {
      writeFileSync(join(dir, "vacia.jsonl"), "");
      return { agentTranscript: join(dir, "vacia.jsonl") };
    },
    "primer mensaje sin bloque": (dir) => ({ agentTranscript: writeTranscript(dir, [userRow("hola, sin encargo"), userRow(block())]) }),
    "bloque con valores inválidos": (dir) => ({ agentTranscript: writeTranscript(dir, [userRow("Issue: abc\nHuella: ZZ\nRonda: x\nTask: nada")]) }),
  };
  for (const [nombre, preparar] of Object.entries(casos)) {
    const dir = project();
    seedState(dir, SESSION);
    const { drop, agentTranscript } = preparar(dir);
    const payload = hook("SubagentStop", dir, { agentTranscript });
    if (drop) delete payload.agent_transcript_path;
    // No se usa transcript_path en su lugar, aunque traiga el bloque.
    writeTranscript(dir, [userRow(block({ issue: "999" }))], "main.jsonl");
    const { span } = await stopSpan(dir, payload);
    assert.equal(span.attributes["metadata.tool"], "claude", nombre);
    assert.equal(span.attributes["session.id"], SESSION, nombre);
    assert.equal(span.attributes["metadata.subagent"], "general-purpose", nombre);
    assert.equal(span.attributes["metadata.issue"], "111", `${nombre}: claves del estado`);
    assert.equal(span.attributes["metadata.huella"], "aaaa1111", nombre);
    assert.equal(span.attributes["metadata.task"], "TASK-02", nombre);
  }
});

test("sin transcripción ni estado el span sale con herramienta y sesión", async () => {
  const dir = project();
  const { span } = await stopSpan(dir, hook("SubagentStop", dir, { agentTranscript: join(dir, "no-existe.jsonl") }));
  assert.equal(span.attributes["metadata.tool"], "claude");
  for (const k of ["issue", "huella", "round", "task"]) assert.equal(span.attributes[`metadata.${k}`], undefined);
});

test("bloque inválido en la transcripción", async () => {
  // Escenario 28 y RF-33: solo se toman los valores con formato válido.
  const dir = project();
  seedState(dir, SESSION);
  writeTranscript(dir, [userRow(`Issue: abc\nHuella: ZZ\nRonda: x\nTask: TASK-07\n\n${REST}`)]);
  const before = stateOf(dir, SESSION);
  const { span, raw } = await stopSpan(dir, hook("SubagentStop", dir));
  assert.equal(span.attributes["metadata.task"], "TASK-07");
  for (const k of ["issue", "huella", "round"]) assert.equal(span.attributes[`metadata.${k}`], undefined, `${k} no sale del estado`);
  assert.equal(raw.includes(REST), false);
  assert.deepEqual(stateOf(dir, SESSION), before);
});

test("lo que no es del bloque no llega al span, a la cola ni al estado, y los valores se enmascaran", async () => {
  // RF-33.
  const dir = project();
  writeTranscript(dir, [userRow(`${block()}\n${SECRET}\nBearer abcdefghijklmnopqrstuvwxyz0123456789`)]);
  const { span, raw } = await stopSpan(dir, hook("SubagentStop", dir));
  assert.equal(raw.includes(SECRET), false);
  assert.equal(span.attributes["input.value"], undefined);

  const failing = project();
  writeTranscript(failing, [userRow(`${block()}\n${SECRET}\n${REST}`)]);
  const r = await handleClaude(hook("SubagentStop", failing), failingSender(failing));
  assert.equal(r.queued, true);
  const queued = listQueued(failing);
  assert.equal(queued.length, 1);
  const text = readFileSync(queued[0], "utf8");
  assert.equal(text.includes(SECRET), false);
  assert.equal(text.includes(REST), false);
  assert.equal(JSON.stringify(readQueued(queued[0])).includes(SECRET), false);
  const stateDir = join(failing, STATE_DIR);
  if (existsSync(stateDir)) {
    for (const f of readdirSync(stateDir)) assert.equal(readFileSync(join(stateDir, f), "utf8").includes(REST), false);
  }
});

test("readTranscriptAssignment devuelve solo las cuatro claves y nunca lanza", () => {
  const dir = project();
  const ok = writeTranscript(dir, [userRow(block())]);
  assert.deepEqual(readTranscriptAssignment(ok), { issue: "380", huella: "d3ec148274c2abbb", roundOrClose: "ronda 6", task: "TASK-13" });
  for (const bad of [undefined, null, "", 42, join(dir, "no-existe"), dir]) assert.equal(readTranscriptAssignment(bad), null);
});

test("líneas que no son JSON antes del primer mensaje de usuario se saltan", () => {
  // CB-13.
  const dir = project();
  const path = writeTranscript(dir, ["esto no es json", "{roto", JSON.stringify({ type: "summary" }), userRow(block())]);
  assert.equal(readTranscriptAssignment(path)?.task, "TASK-13");
});

test("la lectura para en el primer mensaje de usuario, traiga o no el bloque", () => {
  // CB-12.
  const dir = project();
  const path = writeTranscript(dir, [userRow("sin bloque"), userRow(block())]);
  assert.equal(readTranscriptAssignment(path), null);
});

test("contenido como lista de partes: se unen las partes text", () => {
  // CB-14.
  const dir = project();
  const parts = [{ type: "text", text: "Issue: 380\nHuella: d3ec148274c2abbb" }, { type: "image", source: {} }, { type: "text", text: "Ronda: 6\nTask: TASK-13" }];
  const path = writeTranscript(dir, [userRow(parts)]);
  assert.deepEqual(readTranscriptAssignment(path), { issue: "380", huella: "d3ec148274c2abbb", roundOrClose: "ronda 6", task: "TASK-13" });
});

test("solo se leen los primeros 64 KiB de la transcripción", () => {
  // RNF-08 y CB-12.
  const dir = project();
  const noise = JSON.stringify({ type: "assistant", message: { role: "assistant", content: "x".repeat(1000) } });
  const antes = Array.from({ length: 70 }, () => noise);
  const tarde = writeTranscript(dir, [...antes, userRow(block())], "tarde.jsonl");
  assert.ok(statSync(tarde).size > 65536);
  assert.equal(readTranscriptAssignment(tarde), null, "un mensaje pasados los 64 KiB no se lee");

  const temprano = writeTranscript(dir, [userRow(block()), ...antes], "temprano.jsonl");
  assert.ok(statSync(temprano).size > 65536);
  assert.equal(readTranscriptAssignment(temprano)?.task, "TASK-13", "un fichero grande con el mensaje al principio sí se lee");

  const unaLinea = join(dir, "una-linea.jsonl");
  writeFileSync(unaLinea, userRow(`${block()}\n${"y".repeat(70000)}`));
  assert.equal(readTranscriptAssignment(unaLinea), null, "un primer mensaje que no cabe entero no se lee");
});

test("la lectura del encargo no toca .phoenix/transcript-offsets/", async () => {
  // RNF-08.
  const dir = project();
  const path = writeTranscript(dir, [userRow(block())]);
  readTranscriptAssignment(path);
  assert.equal(existsSync(join(dir, ".phoenix", "transcript-offsets")), false);
  const source = readFileSync(join(root, ".apm/skills/setup-phoenix/scripts/telemetry/claude-transcript-usage.mjs"), "utf8");
  const fn = source.slice(source.indexOf("export function readTranscriptAssignment"));
  assert.doesNotMatch(fn, /offset/i);
});

test("un hook de Claude sin encargo no pisa el estado", async () => {
  // Escenario 27 y RF-32.
  const dir = project();
  seedState(dir, SESSION);
  const before = stateOf(dir, SESSION);
  const same = () => {
    const now = stateOf(dir, SESSION);
    for (const k of [...KEYS, "model"]) assert.equal(now[k], before[k], k);
  };

  await handleClaude(hook("SubagentStart", dir), sender(dir));
  same();
  await handleClaude(hook("UserPromptSubmit", dir, { prompt: "una pregunta sin bloque" }), sender(dir));
  same();
  await handleClaude({ hook_event_name: "PostModelSwitch", session_id: SESSION }, sender(dir));
  same();

  await handleClaude(hook("UserPromptSubmit", dir, { prompt: block({ issue: "222", huella: "bbbb2222", ronda: "3", task: "TASK-09" }) }), sender(dir));
  const after = stateOf(dir, SESSION);
  assert.equal(after.issue, "222");
  assert.equal(after.huella, "bbbb2222");
  assert.equal(after.roundOrClose, "ronda 3");
  assert.equal(after.task, "TASK-09");
});

test("un bloque nuevo sustituye las cuatro claves, también las que no trae", async () => {
  // RF-32.
  const dir = project();
  seedState(dir, SESSION);
  await handleClaude(hook("UserPromptSubmit", dir, { prompt: "Issue: 222\n\nsolo la issue" }), sender(dir));
  const after = stateOf(dir, SESSION);
  assert.equal(after.issue, "222");
  assert.equal(after.huella ?? null, null);
  assert.equal(after.roundOrClose ?? null, null);
  assert.equal(after.task ?? null, null);
});

test("ningún hook guarda subagente, agente ni modelo vacío", async () => {
  // RF-32.
  const dir = project();
  const vacios = [
    hook("SubagentStart", dir, { agent_type: "", agent_id: "" }),
    hook("SubagentStart", dir, { agent_type: undefined, agent_id: undefined }),
    hook("UserPromptSubmit", dir, { prompt: block(), model: "" }),
    { hook_event_name: "PreModelSwitch", session_id: SESSION, to_model: "", model: "" },
    { hook_event_name: "PostModelSwitch", session_id: SESSION, to_model: "", model: "" },
    { hook_event_name: "SessionStart", session_id: SESSION, model: "" },
  ];
  for (const payload of vacios) await handleClaude(payload, sender(dir));
  const state = loadSessionState(SESSION, dir);
  for (const k of ["lastSubagent", "agent", "model"]) {
    if (k in state) assert.ok(state[k], `${k} no puede quedar vacío`);
  }
  const files = existsSync(join(dir, STATE_DIR)) ? readdirSync(join(dir, STATE_DIR)) : [];
  for (const f of files) assert.doesNotMatch(readFileSync(join(dir, STATE_DIR, f), "utf8"), /"(lastSubagent|agent|model)":\s*(""|null)/);
});

test("PostToolUse de Agent lleva el encargo", async () => {
  // Escenario 29 (RF-31).
  const dir = project();
  seedState(dir, SESSION);
  const before = stateOf(dir, SESSION);
  const payload = {
    session_id: SESSION,
    cwd: dir,
    hook_event_name: "PostToolUse",
    tool_name: "Agent",
    tool_use_id: "toolu_ficticio",
    tool_input: { subagent_type: "general-purpose", prompt: block() },
    tool_response: { status: "completed", content: [{ type: "text", text: "listo" }] },
  };
  const { span } = await stopSpan(dir, payload);
  assert.equal(span.attributes["metadata.issue"], "380");
  assert.equal(span.attributes["metadata.huella"], "d3ec148274c2abbb");
  assert.equal(span.attributes["metadata.round"], "6");
  assert.equal(span.attributes["metadata.task"], "TASK-13");
  assert.deepEqual(stateOf(dir, SESSION), before);

  // Sin bloque en el prompt, las claves salen del estado.
  const { span: sinBloque } = await stopSpan(dir, { ...payload, tool_input: { prompt: "sin bloque" } });
  assert.equal(sinBloque.attributes["metadata.issue"], "111");
  assert.equal(sinBloque.attributes["metadata.task"], "TASK-02");
});

test("subagentes en paralelo: cada span toma el encargo de su transcripción", async () => {
  // CB-15.
  const dir = project();
  const a = writeTranscript(dir, [userRow(block({ task: "TASK-01", ronda: "1" }))], "a.jsonl");
  const b = writeTranscript(dir, [userRow(block({ task: "TASK-02", ronda: "2" }))], "b.jsonl");
  const [sa, sb] = await Promise.all([
    stopSpan(dir, hook("SubagentStop", dir, { agentTranscript: a, agent_id: "a00000000000000a1" })),
    stopSpan(dir, hook("SubagentStop", dir, { agentTranscript: b, agent_id: "a00000000000000b2" })),
  ]);
  assert.equal(sa.span.attributes["metadata.task"], "TASK-01");
  assert.equal(sa.span.attributes["metadata.round"], "1");
  assert.equal(sb.span.attributes["metadata.task"], "TASK-02");
  assert.equal(sb.span.attributes["metadata.round"], "2");
  assert.notEqual(sa.span.spanId.toString("hex"), sb.span.spanId.toString("hex"));
});

test("el hook de Claude sale con código 0 con transcripción ausente, ilegible o inválida", () => {
  // RNF-08.
  const dir = project();
  mkdirSync(join(dir, "carpeta.jsonl"));
  const rutas = [join(dir, "no-existe.jsonl"), join(dir, "carpeta.jsonl"), writeTranscript(dir, ["{roto"], "roto.jsonl")];
  for (const ruta of rutas) {
    const run = spawnSync(process.execPath, [CLAUDE_ADAPTER], {
      input: JSON.stringify(hook("SubagentStop", dir, { agentTranscript: ruta })),
      encoding: "utf8",
      cwd: dir,
      env: { ...process.env, PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:1", CURSOR_VERSION: "", CURSOR_TRACE_ID: "" },
    });
    assert.equal(run.status, 0, run.stderr);
  }
});

// Transcripción que no se puede leer para el uso: directorio, inexistente o sin permiso (escenario 26, CB-11).
const ASSISTANT_ROW = JSON.stringify({ type: "assistant", message: { role: "assistant", usage: { input_tokens: 10, output_tokens: 5 } } });

function spanKeys(span, conEstado) {
  const claves = { issue: "111", huella: "aaaa1111", round: "2", task: "TASK-02" };
  for (const [clave, valor] of Object.entries(claves)) {
    assert.equal(span.attributes[`metadata.${clave}`], conEstado ? valor : undefined, clave);
  }
  assert.equal(span.attributes["metadata.subagent"], "general-purpose");
}

for (const conEstado of [true, false]) {
  test(`agent_transcript_path es un directorio: el span se envía ${conEstado ? "con" : "sin"} las claves del estado`, async () => {
    const dir = project();
    mkdirSync(join(dir, "carpeta.jsonl"));
    if (conEstado) seedState(dir, SESSION);
    const { span } = await stopSpan(dir, hook("SubagentStop", dir, { agentTranscript: join(dir, "carpeta.jsonl") }));
    spanKeys(span, conEstado);
    assert.equal(span.attributes["session.id"], SESSION);
  });
}

test("un directorio como transcripción: el uso queda vacío y el offset no se guarda", () => {
  const dir = project();
  mkdirSync(join(dir, "carpeta.jsonl"));
  assert.deepEqual(readTranscriptUsageDelta(join(dir, "carpeta.jsonl"), dir), { usage: null, newOffset: null });
  assert.equal(existsSync(join(dir, ".phoenix/transcript-offsets")), false);
});

test("transcripción inexistente: el uso queda vacío y el span se envía con el estado", async () => {
  const dir = project();
  seedState(dir, SESSION);
  const ruta = join(dir, "no-existe.jsonl");
  assert.deepEqual(readTranscriptUsageDelta(ruta, dir), { usage: null, newOffset: null });
  const { span } = await stopSpan(dir, hook("SubagentStop", dir, { agentTranscript: ruta }));
  spanKeys(span, true);
});

test("transcripción sin permiso de lectura: el uso queda vacío y el span se envía", async (t) => {
  const dir = project();
  const ruta = writeTranscript(dir, [userRow(block()), ASSISTANT_ROW], "sin-permiso.jsonl");
  chmodSync(ruta, 0o000);
  try {
    let legible = true;
    try {
      readFileSync(ruta);
    } catch {
      legible = false;
    }
    if (legible) {
      t.skip("el sistema ignora el permiso de lectura (por ejemplo, root): no se puede probar");
      return;
    }
    seedState(dir, SESSION);
    assert.deepEqual(readTranscriptUsageDelta(ruta, dir), { usage: null, newOffset: null });
    const { span } = await stopSpan(dir, hook("SubagentStop", dir, { agentTranscript: ruta }));
    spanKeys(span, true);
  } finally {
    chmodSync(ruta, 0o644);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lectura correcta de la transcripción: el uso y el offset no cambian", () => {
  const dir = project();
  const lineas = [userRow(block()), ASSISTANT_ROW, ASSISTANT_ROW];
  const ruta = writeTranscript(dir, lineas);
  const { usage, newOffset } = readTranscriptUsageDelta(ruta, dir);
  assert.equal(newOffset, statSync(ruta).size);
  assert.equal(usage.inputTokens, 20);
  assert.equal(usage.outputTokens, 10);
  assert.equal(usage.totalTokens, 30);
  // Segunda lectura sin bytes nuevos: mismo offset y sin uso.
  assert.deepEqual(readTranscriptUsageDelta(ruta, dir), { usage: null, newOffset });
});

test("el hook con la transcripción como directorio envía la petición y sale con código 0", async () => {
  const dir = project();
  mkdirSync(join(dir, "carpeta.jsonl"));
  seedState(dir, SESSION);
  const recibidas = [];
  const servidor = createServer((req, res) => {
    const trozos = [];
    req.on("data", (c) => trozos.push(c));
    req.on("end", () => {
      recibidas.push(Buffer.concat(trozos));
      res.statusCode = 200;
      res.end();
    });
  });
  await new Promise((ok) => servidor.listen(0, "127.0.0.1", ok));
  try {
    const endpoint = `http://127.0.0.1:${servidor.address().port}`;
    writeFileSync(join(dir, ".env"), `PHOENIX_COLLECTOR_ENDPOINT=${endpoint}\n`);
    const hijo = spawn(process.execPath, [CLAUDE_ADAPTER], {
      cwd: dir,
      env: { ...process.env, PHOENIX_COLLECTOR_ENDPOINT: endpoint, CURSOR_VERSION: "", CURSOR_TRACE_ID: "" },
    });
    let stderr = "";
    hijo.stderr.on("data", (c) => (stderr += c));
    hijo.stdin.end(JSON.stringify(hook("SubagentStop", dir, { agentTranscript: join(dir, "carpeta.jsonl") })));
    const codigo = await new Promise((ok) => hijo.on("close", ok));
    assert.equal(codigo, 0, stderr);
    assert.equal(recibidas.length, 1, "el span llega al servidor");
    spanKeys(firstSpan(recibidas[0]), true);
  } finally {
    await new Promise((ok) => servidor.close(ok));
  }
});

// --- SubagentStop sin transcripción del subagente (RF-41, revisión punto 1) ---

const OFFSETS = ".phoenix/transcript-offsets";

// No hay payload saneado de Stop: se parte del de SubagentStop, sin los campos del subagente.
function stopPayload(dir) {
  const { agent_transcript_path, agent_id, agent_type, ...rest } = hook("SubagentStop", dir);
  return { ...rest, hook_event_name: "Stop" };
}
const usageKeys = (span) => Object.keys(span.attributes).filter((k) => k.startsWith("gen_ai.usage."));

test("resolveClaudeTranscriptPath: SubagentStop solo usa agent_transcript_path", () => {
  assert.equal(resolveClaudeTranscriptPath({ agent_transcript_path: "/a.jsonl", transcript_path: "/s.jsonl" }, "SubagentStop"), "/a.jsonl");
  for (const agent of [undefined, null, "", 7, {}]) {
    assert.equal(resolveClaudeTranscriptPath({ agent_transcript_path: agent, transcript_path: "/s.jsonl" }, "SubagentStop"), null, String(agent));
  }
  assert.equal(resolveClaudeTranscriptPath({ transcript_path: "/s.jsonl" }, "Stop"), "/s.jsonl");
  assert.equal(resolveClaudeTranscriptPath({ agent_transcript_path: "/a.jsonl", transcript_path: "/s.jsonl" }, "SessionEnd"), "/s.jsonl");
});

for (const caso of ["falta", "vacía", "inexistente", "directorio", "ilegible"]) {
  test(`SubagentStop con agent_transcript_path ${caso}: sin uso, sin leer transcript_path y sin avanzar el offset`, async (t) => {
    const dir = project();
    const main = writeTranscript(dir, [userRow(block()), ASSISTANT_ROW, ASSISTANT_ROW], "main.jsonl");
    seedState(dir, SESSION);
    let payload;
    let limpiar = () => {};
    if (caso === "falta") {
      payload = hook("SubagentStop", dir);
      delete payload.agent_transcript_path;
    } else if (caso === "vacía") {
      payload = hook("SubagentStop", dir, { agent_transcript_path: "" });
    } else if (caso === "inexistente") {
      payload = hook("SubagentStop", dir, { agentTranscript: join(dir, "no-existe.jsonl") });
    } else if (caso === "directorio") {
      mkdirSync(join(dir, "carpeta.jsonl"));
      payload = hook("SubagentStop", dir, { agentTranscript: join(dir, "carpeta.jsonl") });
    } else {
      const ruta = writeTranscript(dir, [userRow(block()), ASSISTANT_ROW], "sin-permiso.jsonl");
      chmodSync(ruta, 0o000);
      limpiar = () => chmodSync(ruta, 0o644);
      let legible = true;
      try {
        readFileSync(ruta);
      } catch {
        legible = false;
      }
      if (legible) {
        limpiar();
        t.skip("el sistema ignora el permiso de lectura (por ejemplo, root): no se puede probar");
        return;
      }
      payload = hook("SubagentStop", dir, { agentTranscript: ruta });
    }
    try {
      assert.equal(payload.transcript_path, main, "el payload sí trae la transcripción de la sesión");
      const { span } = await stopSpan(dir, payload);
      assert.deepEqual(usageKeys(span), [], "sin tokens: no se toma el uso de la sesión");
      assert.equal(span.attributes["metadata.subagent"], "general-purpose");
      assert.equal(existsSync(join(dir, OFFSETS)), false, "no se guarda ningún offset");

      // El offset compartido con Stop y SessionEnd sigue en cero: la primera lectura de la sesión ve todo su uso.
      const stop = await stopSpan(dir, stopPayload(dir));
      assert.equal(stop.span.attributes["gen_ai.usage.input_tokens"], 20);
      assert.equal(stop.span.attributes["gen_ai.usage.output_tokens"], 10);
    } finally {
      limpiar();
    }
  });
}

test("SubagentStop con la transcripción del subagente lleva su uso y no toca el offset de la sesión", async () => {
  const dir = project();
  const main = writeTranscript(dir, [userRow(block()), ASSISTANT_ROW, ASSISTANT_ROW, ASSISTANT_ROW], "main.jsonl");
  writeTranscript(dir, [userRow(block()), ASSISTANT_ROW], "agent.jsonl");
  const { span } = await stopSpan(dir, hook("SubagentStop", dir));
  assert.equal(span.attributes["gen_ai.usage.input_tokens"], 10);
  assert.equal(span.attributes["gen_ai.usage.output_tokens"], 5);
  const offsets = readdirSync(join(dir, OFFSETS));
  assert.equal(offsets.length, 1, "solo el offset de la transcripción del subagente");
  // La sesión conserva su offset en cero.
  assert.deepEqual(readTranscriptUsageDelta(main, dir).usage.inputTokens, 30);
});

// --- Huella como única clave del encargo (RF-33, revisión punto 2) ---

test("normalizeEvent conserva una huella válida como única clave del encargo", () => {
  const solo = normalizeEvent({ tool: "claude", harnessEvent: "SubagentStop", huella: "d3ec148274c2abbb" });
  assert.equal(solo.huella, "d3ec148274c2abbb");
  assert.equal(solo.issue, null);
  assert.equal(solo.roundOrClose, null);
  assert.equal(solo.task, null);

  // Con las cuatro claves, o con alguna de las otras tres, nada cambia.
  const todas = normalizeEvent({ issue: "380", huella: "d3ec148274c2abbb", roundOrClose: "ronda 6", task: "TASK-13" });
  assert.deepEqual([todas.issue, todas.huella, todas.roundOrClose, todas.task], ["380", "d3ec148274c2abbb", "ronda 6", "TASK-13"]);
  const sinHuella = normalizeEvent({ issue: "380", task: "TASK-13" });
  assert.deepEqual([sinHuella.issue, sinHuella.huella, sinHuella.roundOrClose, sinHuella.task], ["380", null, null, "TASK-13"]);
  const deTexto = normalizeEvent({ promptText: "Issue: 5\nHuella: abcd1234\nRonda: cierre\nTask: -\n" });
  assert.deepEqual([deTexto.issue, deTexto.huella, deTexto.roundOrClose, deTexto.task], ["5", "abcd1234", "cierre", null]);
  const vacio = normalizeEvent({ tool: "claude" });
  assert.deepEqual([vacio.issue, vacio.huella, vacio.roundOrClose, vacio.task], [null, null, null, null]);
});

test("bloque inválido en la transcripción: solo la huella válida sale en metadata.huella", async () => {
  // Escenario 28, caso de huella sola.
  const dir = project();
  seedState(dir, SESSION);
  writeTranscript(dir, [userRow(`Issue: abc\nHuella: d3ec148274c2abbb\nRonda: x\nTask: ???\n\n${REST}`)]);
  const before = stateOf(dir, SESSION);
  const { span, raw } = await stopSpan(dir, hook("SubagentStop", dir));
  assert.equal(span.attributes["metadata.huella"], "d3ec148274c2abbb");
  for (const k of ["issue", "round", "task"]) assert.equal(span.attributes[`metadata.${k}`], undefined, `${k} no sale del estado`);
  assert.equal(raw.includes(REST), false);
  assert.deepEqual(stateOf(dir, SESSION), before, "no va al estado");
  assert.deepEqual(readTranscriptAssignment(join(dir, "agent.jsonl")), { issue: null, huella: "d3ec148274c2abbb", roundOrClose: null, task: null });

  // Con una huella no válida y nada más, no hay encargo: las cuatro claves salen del estado (RF-31).
  const dir2 = project();
  seedState(dir2, SESSION);
  writeTranscript(dir2, [userRow(`Huella: ZZ\n\n${REST}`)]);
  const { span: span2 } = await stopSpan(dir2, hook("SubagentStop", dir2));
  assert.equal(span2.attributes["metadata.huella"], "aaaa1111");
  assert.equal(span2.attributes["metadata.issue"], "111");
});
