// Phoenix: protobuf contra la referencia, proceso de Phoenix, plugin de OpenCode, lector de spans y eval.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { buildOtlpExport } from "../.apm/skills/setup-phoenix/scripts/telemetry/otlp.mjs";
import { encodeTraceRequest, lengthDelimited, tag, varint } from "../.apm/skills/setup-phoenix/scripts/telemetry/protobuf.mjs";
import { mapOpenCodeEvent, parseAssignment } from "../.apm/skills/setup-phoenix/assets/opencode-plugin/index.ts";
import { mapClaudePayload } from "../.apm/skills/setup-phoenix/scripts/telemetry/adapters/claude.mjs";
import { mapCursorPayload } from "../.apm/skills/setup-phoenix/scripts/telemetry/adapters/cursor.mjs";
import { mapCodexPayload } from "../.apm/skills/setup-phoenix/scripts/telemetry/adapters/codex.mjs";
import {
  buildClaudeHooks,
  buildCodexHooks,
  buildCursorHooks,
} from "../.apm/skills/setup-phoenix/scripts/setup-phoenix.mjs";
import {
  PHOENIX_BIND_HOST,
  PHOENIX_GRPC_PORT,
  PHOENIX_PACKAGE,
  PHOENIX_PORT,
  PID_FILE,
  UV_INSTALL,
  checkHealth,
  checkUv,
  isAlive,
  phoenixServeCommand,
  phoenixServeEnv,
  processStatus,
  readPid,
  waitForHealth,
} from "../.apm/skills/setup-phoenix/scripts/phoenix-process.mjs";
import {
  DATASETS_DIR,
  EvalPhoenixError,
  JUDGE_NAME,
  addItemLocal,
  buildJudgePrompt,
  callJudge,
  datasetPath,
  ensureJudgeConfig,
  experimentPath,
  fetchTraceForItem,
  judgeConfig,
  loadDataset,
  parseArgs as parseEvalArgs,
  parseJudgeResponse,
  runCli,
  runExperiment,
  syncDatasetToPhoenix,
  syncExperimentToPhoenix,
  upsertDatasetLocal,
} from "../.apm/skills/setup-phoenix/scripts/eval.mjs";
import {
  PhoenixSpansError,
  assertPhoenixUp,
  listSpans,
  phoenixFetch,
  selectTrace,
  spansToTraces,
} from "../.apm/skills/setup-phoenix/scripts/phoenix-spans.mjs";
import { decodeTraceRequest } from "./fixtures/phoenix/decode-otlp.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = join(root, "tests/fixtures/phoenix");
const SETUP_SKILL = join(root, ".apm/skills/setup-phoenix");
const EVAL_SCRIPT = join(SETUP_SKILL, "scripts/eval.mjs");
const SPANS_RESPONSE = JSON.parse(readFileSync(join(FIXTURES, "spans-response.json"), "utf8"));
const TRACE_RECENT = "ab0acad0f041948919bae22e1d10d59c";
const TRACE_OLD = "4227acf4ec834d2cd5ef237a56bccc25";

// El interruptor también se lee de process.env: los tests parten sin él.
delete process.env.PHOENIX_COLLECTOR_ENDPOINT;
for (const key of ["PHOENIX_JUDGE_BASE_URL", "PHOENIX_JUDGE_API_KEY", "PHOENIX_JUDGE_MODEL"]) delete process.env[key];

const OPENCODE_ASSIGNMENT = "Issue: 271\nHuella: e1f0536c4c624727\nRonda: 2\nTask: TASK-01 TASK-02";
const JUDGE_KEY = "valor-de-prueba-del-juez";
const ENV_SECRET = "valor-de-prueba-del-env";

function project() {
  return mkdtempSync(join(tmpdir(), "phoenix-"));
}

function attrsOf(span) {
  return Object.fromEntries(
    span.attributes.map((a) => [
      a.key,
      a.value.stringValue ?? (a.value.intValue != null ? Number(a.value.intValue) : a.value.doubleValue ?? a.value.boolValue ?? a.value.arrayValue ?? null),
    ]),
  );
}

// --- Codificador protobuf ---

test("protobuf coincide con los bytes de referencia", () => {
  // Escenario 2: la petición fija de entrada produce exactamente los bytes que Phoenix 23.0.0 aceptó.
  const request = JSON.parse(readFileSync(join(FIXTURES, "otlp-reference.json"), "utf8"));
  const reference = readFileSync(join(FIXTURES, "otlp-reference.bin"));
  const encoded = encodeTraceRequest(request);
  assert.equal(encoded.length, reference.length);
  assert.ok(Buffer.compare(encoded, reference) === 0, "los bytes deben coincidir uno a uno");

  // La referencia cubre los cinco tipos de valor del emisor.
  const span = decodeTraceRequest(reference)[0].scopes[0].spans[1];
  assert.equal(typeof span.attributes["metadata.task"], "string");
  assert.equal(span.attributes["gen_ai.usage.input_tokens"], 5400);
  assert.equal(span.attributes["reference.bool"], true);
  assert.equal(span.attributes["reference.double"], 0.25);
  assert.ok(Array.isArray(span.attributes["reference.list"]));
});

test("el codificador valida los identificadores y serializa varints", () => {
  assert.deepEqual([...varint(0)], [0]);
  assert.deepEqual([...varint(300)], [0xac, 0x02]);
  assert.deepEqual([...tag(1, 2)], [0x0a]);
  assert.deepEqual([...lengthDelimited(2, Buffer.from("ab"))], [0x12, 2, 0x61, 0x62]);
  assert.throws(() => varint(-1), RangeError);

  const base = JSON.parse(readFileSync(join(FIXTURES, "otlp-reference.json"), "utf8"));
  const withIds = (ids) => {
    const copy = structuredClone(base);
    Object.assign(copy.resourceSpans[0].scopeSpans[0].spans[0], ids);
    return copy;
  };
  assert.throws(() => encodeTraceRequest(withIds({ traceId: "abc" })), /traceId inválido/);
  assert.throws(() => encodeTraceRequest(withIds({ traceId: "g".repeat(32) })), /traceId/);
  assert.throws(() => encodeTraceRequest(withIds({ spanId: "1234" })), /spanId inválido/);
  assert.throws(() => encodeTraceRequest(withIds({ parentSpanId: "zz" })), /parentSpanId inválido/);
  assert.throws(
    () => {
      const copy = structuredClone(base);
      copy.resourceSpans[0].scopeSpans[0].spans[0].attributes.push({ key: "x", value: { desconocido: 1 } });
      encodeTraceRequest(copy);
    },
    /AnyValue/,
  );
  assert.equal(encodeTraceRequest({ resourceSpans: [] }).length, 0);
});

// --- Proceso de Phoenix ---

test("el proceso de Phoenix cumple el contrato de RF-12", () => {
  const env = phoenixServeEnv("/proyecto", { PHOENIX_ENABLE_AUTH: "true", PHOENIX_HOST: "0.0.0.0", PHOENIX_PORT: "9999", OTRA: "x" });
  assert.equal(PHOENIX_PACKAGE, "arize-phoenix==23.0.0");
  assert.deepEqual(phoenixServeCommand(), { command: "uvx", args: ["arize-phoenix==23.0.0", "serve"] });
  assert.equal(env.PHOENIX_HOST, "127.0.0.1");
  assert.equal(env.PHOENIX_PORT, "6006");
  assert.equal(env.PHOENIX_ENABLE_AUTH, "false");
  assert.equal(env.PHOENIX_TELEMETRY_ENABLED, "false");
  assert.equal(env.PHOENIX_ALLOW_EXTERNAL_RESOURCES, "false");
  assert.equal(env.PHOENIX_WORKING_DIR, join("/proyecto", ".phoenix", "data"));
  assert.equal(env.OTRA, "x", "el resto del entorno se hereda");
  assert.ok(!Object.keys(env).some((k) => /RETENTION/i.test(k)), "la retención es documental: no se fija");
  assert.equal(PHOENIX_BIND_HOST, "127.0.0.1");
  assert.equal(PHOENIX_PORT, 6006);
  assert.equal(PHOENIX_GRPC_PORT, 4317);
});

test("isAlive, readPid y processStatus leen el PID guardado", () => {
  const dir = project();
  assert.equal(readPid(dir), null);
  mkdirSync(join(dir, ".phoenix"), { recursive: true });
  const pidFile = join(dir, PID_FILE);
  for (const [text, expected] of [["123\n", { pid: 123 }], ["0\n", { invalid: true }], ["-4\n", { invalid: true }], ["12 34\n", { invalid: true }], ["abc", { invalid: true }], ["", { invalid: true }]]) {
    writeFileSync(pidFile, text);
    assert.deepEqual(readPid(dir), expected, JSON.stringify(text));
  }
  writeFileSync(pidFile, "123\n");
  const targets = [];
  assert.equal(isAlive(123, (target, signal) => targets.push([target, signal])), true);
  assert.deepEqual(targets, [[process.platform === "win32" ? 123 : -123, 0]], "la señal 0 va al grupo");
  assert.equal(isAlive(123, () => { throw Object.assign(new Error("sin permiso"), { code: "EPERM" }); }), true, "EPERM cuenta como vivo");
  assert.equal(isAlive(123, () => { throw Object.assign(new Error("no existe"), { code: "ESRCH" }); }), false);
  assert.deepEqual(processStatus(dir, { killImpl: () => true }), { pidFile: PID_FILE, pid: 123, alive: true });
  assert.deepEqual(processStatus(project(), { killImpl: () => true }), { pidFile: PID_FILE, pid: null, alive: false });
});

test("checkUv usa uv --version y da la orden de instalación sin ejecutarla", async () => {
  const calls = [];
  const ok = await checkUv(async (cmd, args) => (calls.push([cmd, args]), { ok: true, out: "uv 0.5.1" }));
  assert.deepEqual(calls, [["uv", ["--version"]]]);
  assert.deepEqual(ok, { ok: true, version: "0.5.1", detail: "uv uv 0.5.1", install: null });
  const missing = await checkUv(async () => ({ ok: false, out: "", missing: true }));
  assert.equal(missing.ok, false);
  assert.equal(missing.install, UV_INSTALL);
});

test("checkHealth y waitForHealth consultan /healthz", async () => {
  const urls = [];
  const res = await checkHealth("http://127.0.0.1:6006/", { fetchImpl: async (url) => (urls.push(url), { ok: true, status: 200 }) });
  assert.deepEqual(urls, ["http://127.0.0.1:6006/healthz"]);
  assert.equal(res.ok, true);
  const down = await checkHealth(undefined, { fetchImpl: async () => { throw new TypeError("fetch failed"); } });
  assert.deepEqual([down.ok, down.status, down.reason], [false, null, "TypeError"]);
  let n = 0;
  const waited = await waitForHealth(undefined, { fetchImpl: async () => ({ ok: ++n >= 3, status: 200 }), attempts: 5, sleep: async () => {} });
  assert.equal(waited.ok, true);
  assert.equal(n, 3);
});

test("hooks generados apuntan a la skill setup-phoenix y registran los eventos del ciclo", () => {
  const claude = buildClaudeHooks();
  assert.match(claude.SessionStart[0].hooks[0].command, /\.agents\/skills\/setup-phoenix\/scripts\/telemetry\/adapters\/claude\.mjs/);
  assert.ok(claude.PostToolUseFailure);
  assert.ok(claude.SessionEnd);

  const codex = buildCodexHooks();
  for (const event of ["PreModelRequest", "PostModelRequest", "PostToolUse", "SubagentStop", "Stop", "SessionEnd"]) assert.ok(codex[event], event);

  const cursor = buildCursorHooks();
  for (const event of ["afterAgentResponse", "afterAgentThought", "preToolUse", "postToolUse", "sessionEnd"]) assert.ok(cursor.hooks[event], event);
  assert.match(JSON.stringify(cursor), /setup-phoenix\/scripts\/telemetry\/adapters\/cursor\.mjs/);
  assert.match(JSON.stringify(codex), /setup-phoenix\/scripts\/telemetry\/adapters\/codex\.mjs/);
});

// --- Plugin de OpenCode ---

test("el plugin de OpenCode", () => {
  // Escenario 16: identificador y carpeta de RF-17, busca send.mjs bajo setup-phoenix y lo lanza con NODE ?? "node".
  const text = readFileSync(join(SETUP_SKILL, "assets/opencode-plugin/index.ts"), "utf8");
  assert.match(text, /export const id = "delivery-workflow-phoenix"/);
  assert.match(text, /\.agents\/skills\/setup-phoenix\/scripts\/telemetry\/send\.mjs/);
  assert.match(text, /\.claude\/skills\/setup-phoenix\/scripts\/telemetry\/send\.mjs/);
  assert.match(text, /spawn\(process\.env\.NODE \?\? "node", \[script\]/);
  assert.match(text, /\[delivery-workflow\.phoenix\]/);
  assert.doesNotMatch(text, /process\.execPath, \[script\]/);
});

// --- Mapeo de eventos y atributos nativos ---

test("OpenCode step.ended produce un span con modelo y tokens, sin coste", () => {
  mapOpenCodeEvent({
    type: "session.step.started",
    created: 1000,
    data: { sessionID: "s", assistantMessageID: "m", agent: "code-developer", model: { providerID: "p", id: "x" }, started: 1000 },
  });
  const mapped = mapOpenCodeEvent({
    type: "session.step.ended",
    created: 2000,
    data: { sessionID: "s", assistantMessageID: "m", tokens: { input: 11, output: 7, reasoning: 3, cache: { read: 5, write: 2 } }, cost: 0.0123 },
  });
  assert.equal(mapped.sessionId, "s");
  assert.equal(mapped.agent, "code-developer");
  assert.equal(mapped.model, "p/x");
  assert.equal(mapped.inputTokens, 11);
  assert.equal(mapped.outputTokens, 7);
  assert.equal(mapped.startTimeUnixNano, "1000000000");
  assert.equal(mapped.endTimeUnixNano, "2000000000");

  const span = buildOtlpExport(mapped, {}).resourceSpans[0].scopeSpans[0].spans[0];
  const attrs = attrsOf(span);
  assert.equal(span.startTimeUnixNano, "1000000000");
  assert.equal(attrs["gen_ai.request.model"], "p/x");
  assert.equal(attrs["gen_ai.usage.input_tokens"], 11);
  assert.equal(attrs["gen_ai.usage.output_tokens"], 7);
  assert.equal(attrs["metadata.subagent"], "code-developer");
  assert.ok(!Object.keys(attrs).some((k) => /cost/i.test(k)), "el coste no se envía: Phoenix lo calcula");
});

test("los eventos de uso de OpenCode no aportan tokens al span", () => {
  for (const type of ["session.usage.updated", "session.usage.recorded"]) {
    const mapped = mapOpenCodeEvent({
      type,
      created: 2000,
      data: { sessionID: "s", tokens: { input: 11, output: 7, reasoning: 3, cache: { read: 5, write: 2 } }, cost: 0.0123 },
    });
    assert.equal(mapped.inputTokens, null);
    assert.equal(mapped.outputTokens, null);
    assert.equal(mapped.reasoningTokens, null);
    assert.equal(mapped.cacheReadTokens, null);
    assert.equal(mapped.cacheWriteTokens, null);
    assert.equal(mapped.cost, null);
    // Escenario 36: el plugin no guarda en el evento el uso acumulado de la sesión ni su coste.
    assert.ok(!("cumulativeUsage" in mapped), "sin cumulativeUsage en el evento");
    assert.ok(!("cumulativeUsage" in (mapped.metadata ?? {})), "sin cumulativeUsage en metadata");
    assert.equal(mapped.metadata, undefined, "sin metadata");
    assert.doesNotMatch(JSON.stringify(mapped), /cumulativeUsage/);
    const attrs = attrsOf(buildOtlpExport(mapped, {}).resourceSpans[0].scopeSpans[0].spans[0]);
    assert.ok(!Object.keys(attrs).some((k) => k.startsWith("gen_ai.usage.") || /cost|cumulative/i.test(k)));
  }
});

test("buildOtlpExport conserva ids, tiempos y no copia raw ni promptText", () => {
  const body = buildOtlpExport(
    {
      tool: "opencode",
      harnessEvent: "session.step.ended",
      sessionId: "s",
      subagent: "code-developer",
      model: "p/x",
      inputTokens: 11,
      outputTokens: 7,
      input: { prompt: "x" },
      output: "done",
      traceId: "12345678901234567890123456789012",
      spanId: "1234567890123456",
      parentSpanId: "1234567890123457",
      startTimeUnixNano: "1000000000",
      endTimeUnixNano: "2000000000",
      raw: { secreto: "x" },
      promptText: "texto del encargo",
    },
    {},
  );
  const span = body.resourceSpans[0].scopeSpans[0].spans[0];
  const attrs = attrsOf(span);
  assert.equal(span.traceId, "12345678901234567890123456789012");
  assert.equal(span.spanId, "1234567890123456");
  assert.equal(span.parentSpanId, "1234567890123457");
  assert.equal(span.endTimeUnixNano, "2000000000");
  assert.equal(attrs["input.value"], '{"prompt":"x"}');
  assert.equal(attrs["output.value"], "done");
  assert.ok(!span.attributes.some((a) => a.key === "raw" || a.key === "promptText"));
  assert.ok(!JSON.stringify(body).includes("secreto"));
});

test("Claude no inventa tokens en SubagentStop ni async Agent", () => {
  const asyncAgent = mapClaudePayload({
    hook_event_name: "PostToolUse",
    session_id: "s",
    tool_name: "Agent",
    tool_response: { status: "async_launched", async_launched: true, usage: { input_tokens: 11, output_tokens: 7 } },
  });
  assert.equal(asyncAgent.inputTokens, null);
  assert.equal(asyncAgent.outputTokens, null);

  const stop = mapClaudePayload({ hook_event_name: "SubagentStop", session_id: "s", agent_type: "code-developer", agent_id: "a" });
  assert.equal(stop.inputTokens, null);
  assert.equal(stop.outputTokens, null);
});

test("Cursor no inventa tokens ni coste", () => {
  const mapped = mapCursorPayload({ hook_event_name: "subagentStop", conversation_id: "c", subagent_type: "code-developer", subagent_id: "a", duration_ms: 123 });
  assert.equal(mapped.inputTokens, null);
  assert.equal(mapped.outputTokens, null);
  assert.equal(mapped.totalTokens, null);
  assert.equal(mapped.cost, null);
});

test("Codex entrega tokens en PostModelRequest y no los cuenta dos veces", () => {
  const gen = mapCodexPayload({ hook_event_name: "PostModelRequest", session_id: "s", model: "m", token_usage: { input_tokens: 11, output_tokens: 7 } });
  assert.equal(gen.inputTokens, 11);
  assert.equal(gen.outputTokens, 7);

  const stop = mapCodexPayload({ hook_event_name: "Stop", session_id: "s" });
  assert.equal(stop.inputTokens, null);
  assert.equal(stop.outputTokens, null);
});

test("parseAssignment del plugin OpenCode lee el bloque fijo y descarta texto sin encargo", () => {
  assert.deepEqual(parseAssignment(OPENCODE_ASSIGNMENT), {
    issue: "271",
    huella: "e1f0536c4c624727",
    roundOrClose: "ronda 2",
    task: "TASK-01 TASK-02",
    parsed: true,
  });
  assert.equal(parseAssignment("hola sin encargo").parsed, false);
  assert.equal(parseAssignment("").parsed, false);
  assert.equal(parseAssignment("Issue: 1\nHuella: abc\nRonda: cierre\nTask: -\n").roundOrClose, "cierre");
});

test("OpenCode V2 inbox item.payload.text captura el encargo en cada observación", () => {
  const inbox = mapOpenCodeEvent({
    type: "session.inbox.enqueued",
    created: 1000,
    data: { sessionID: "v2-root", item: { type: "user", payload: { text: OPENCODE_ASSIGNMENT, delivery: {} } } },
  });

  assert.equal(inbox.promptText, OPENCODE_ASSIGNMENT);
  assert.equal(inbox.issue, "271");
  assert.equal(inbox.huella, "e1f0536c4c624727");
  assert.equal(inbox.roundOrClose, "ronda 2");
  assert.equal(inbox.task, "TASK-01 TASK-02");

  for (const type of ["session.step.ended", "session.tool.success", "session.execution.succeeded", "session.usage.updated"]) {
    const mapped = mapOpenCodeEvent({
      type,
      created: 2000,
      data: { sessionID: "v2-root", assistantMessageID: "m", tokens: { input: 5, output: 3 }, cost: 1 },
    });
    assert.equal(mapped.issue, "271", type);
    assert.equal(mapped.huella, "e1f0536c4c624727", type);
    assert.equal(mapped.roundOrClose, "ronda 2", type);
    assert.equal(mapped.task, "TASK-01 TASK-02", type);
    assert.equal(mapped.traceId, inbox.traceId, type);
    if (type === "session.usage.updated") {
      assert.equal(mapped.inputTokens, null);
      assert.equal(mapped.outputTokens, null);
      assert.equal(mapped.cost, null);
    }
  }

  const span = buildOtlpExport(
    mapOpenCodeEvent({ type: "session.step.ended", created: 3000, data: { sessionID: "v2-root", assistantMessageID: "m2" } }),
    {},
  ).resourceSpans[0].scopeSpans[0].spans[0];
  const attrs = attrsOf(span);
  assert.equal(attrs["metadata.issue"], "271");
  assert.equal(attrs["metadata.huella"], "e1f0536c4c624727");
  assert.equal(attrs["metadata.round"], "2");
  assert.equal(attrs["metadata.task"], "TASK-01 TASK-02");
});

test("OpenCode captura el encargo del tool subagent y lo conserva en la continuación por sessionID", () => {
  const assignment = "Issue: 9\nHuella: deadbeef\nRonda: cierre\nTask: TASK-04";
  const root = mapOpenCodeEvent({
    type: "session.inbox.enqueued",
    created: 1,
    data: { sessionID: "orch", item: { payload: { parts: [{ type: "text", text: assignment }] } } },
  });
  assert.equal(root.issue, "9");
  assert.equal(root.roundOrClose, "cierre");

  const called = mapOpenCodeEvent({
    type: "session.tool.called",
    created: 2,
    data: { sessionID: "orch", id: "call-1", input: { sessionID: "child", prompt: assignment } },
  });
  assert.equal(called.issue, "9");

  const child = mapOpenCodeEvent({
    type: "session.step.ended",
    created: 3,
    data: { sessionID: "child", assistantMessageID: "m" },
  });
  assert.equal(child.issue, "9");
  assert.equal(child.huella, "deadbeef");
  assert.equal(child.roundOrClose, "cierre");
  assert.equal(child.task, "TASK-04");
  assert.equal(child.traceId, root.traceId);

  // La continuación pasa solo `sessionID`, sin repetir el bloque.
  const continuation = mapOpenCodeEvent({
    type: "session.tool.called",
    created: 4,
    data: { sessionID: "orch", id: "call-2", input: { sessionID: "child" } },
  });
  assert.equal(continuation.issue, "9");
  const childAgain = mapOpenCodeEvent({
    type: "session.step.ended",
    created: 5,
    data: { sessionID: "child", assistantMessageID: "m2" },
  });
  assert.equal(childAgain.issue, "9");
  assert.equal(childAgain.traceId, root.traceId);
});

test("OpenCode captura el encargo del prompt del subagent aunque no haya inbox previo", () => {
  const assignment = "Issue: 42\nHuella: abc123\nRonda: 1\nTask: TASK-07";
  const called = mapOpenCodeEvent({
    type: "session.tool.called",
    created: 1,
    data: { sessionID: "orch-2", id: "call-3", input: { sessionID: "child-2", prompt: assignment } },
  });
  // La sesión que llama no adopta el encargo de la hija.
  assert.equal(called.issue, null);
  const child = mapOpenCodeEvent({
    type: "session.step.ended",
    created: 2,
    data: { sessionID: "child-2", assistantMessageID: "m" },
  });
  assert.equal(child.issue, "42");
  assert.equal(child.traceId, called.traceId);
});

test("OpenCode no propaga un bloque incompleto a las sesiones hijas", () => {
  const incomplete = "Issue: 77\nHuella: cafe77\nRonda: 1";
  assert.equal(parseAssignment(incomplete).parsed, false);

  const root = mapOpenCodeEvent({
    type: "session.inbox.enqueued",
    created: 1,
    data: { sessionID: "cb1-root", item: { payload: { text: incomplete } } },
  });
  assert.equal(root.issue, null);
  assert.equal(root.huella, null);
  assert.equal(root.roundOrClose, null);
  assert.equal(root.task, null);

  mapOpenCodeEvent({ type: "session.created", created: 2, data: { sessionID: "cb1-child", parentID: "cb1-root" } });
  const child = mapOpenCodeEvent({ type: "session.step.ended", created: 3, data: { sessionID: "cb1-child", assistantMessageID: "m" } });
  assert.equal(child.issue, null);
  assert.equal(child.task, null);
  assert.equal(child.traceId, root.traceId);

  // El prompt incompleto de `subagent` tampoco deja encargo pendiente para la hija.
  mapOpenCodeEvent({
    type: "session.tool.called",
    created: 4,
    data: { sessionID: "cb1-root", id: "cb1-call", name: "subagent", input: { prompt: incomplete } },
  });
  mapOpenCodeEvent({ type: "session.created", created: 5, data: { sessionID: "cb1-child-2", parentID: "cb1-root" } });
  const child2 = mapOpenCodeEvent({ type: "session.step.ended", created: 6, data: { sessionID: "cb1-child-2", assistantMessageID: "m2" } });
  assert.equal(child2.issue, null);
  assert.equal(child2.roundOrClose, null);
});

test("OpenCode continuación por sessionID sin encargo previo no aplica nada y no falla", () => {
  const continuation = mapOpenCodeEvent({
    type: "session.tool.called",
    created: 1,
    data: { sessionID: "cb4-orch", id: "cb4-call", input: { sessionID: "cb4-child" } },
  });
  assert.equal(continuation.issue, null);

  const child = mapOpenCodeEvent({ type: "session.step.ended", created: 2, data: { sessionID: "cb4-child", assistantMessageID: "m" } });
  assert.equal(child.issue, null);
  assert.equal(child.huella, null);
  assert.equal(child.roundOrClose, null);
  assert.equal(child.task, null);
});

test("OpenCode no sustituye el encargo propio de una hija, ni en la continuación", () => {
  const parentText = "Issue: 9\nHuella: 000000aa\nRonda: 1\nTask: TASK-01";
  const ownText = "Issue: 10\nHuella: 000000bb\nRonda: 2\nTask: TASK-02";
  const laterText = "Issue: 11\nHuella: 000000cc\nRonda: 3\nTask: TASK-03";

  const root = mapOpenCodeEvent({
    type: "session.inbox.enqueued",
    created: 1,
    data: { sessionID: "cb5-root", item: { payload: { text: parentText } } },
  });
  mapOpenCodeEvent({
    type: "session.tool.called",
    created: 2,
    data: { sessionID: "cb5-root", id: "cb5-call", name: "subagent", input: { prompt: ownText } },
  });
  mapOpenCodeEvent({ type: "session.created", created: 3, data: { sessionID: "cb5-child", parentID: "cb5-root" } });
  const child = mapOpenCodeEvent({ type: "session.step.ended", created: 4, data: { sessionID: "cb5-child", assistantMessageID: "m" } });
  assert.equal(child.issue, "10");
  assert.equal(child.huella, "000000bb");
  assert.equal(child.roundOrClose, "ronda 2");
  assert.equal(child.task, "TASK-02");

  // Continuación que pasa solo sessionID: la hija conserva el suyo, no hereda el del padre.
  mapOpenCodeEvent({
    type: "session.tool.called",
    created: 5,
    data: { sessionID: "cb5-root", id: "cb5-call-2", input: { sessionID: "cb5-child" } },
  });
  const continuation = mapOpenCodeEvent({ type: "session.step.ended", created: 6, data: { sessionID: "cb5-child", assistantMessageID: "m2" } });
  assert.equal(continuation.issue, "10");
  assert.equal(continuation.huella, "000000bb");

  // Continuación con un prompt propio: tampoco sobrescribe el encargo ya guardado de la hija.
  mapOpenCodeEvent({
    type: "session.tool.called",
    created: 7,
    data: { sessionID: "cb5-root", id: "cb5-call-3", input: { sessionID: "cb5-child", prompt: laterText } },
  });
  const again = mapOpenCodeEvent({ type: "session.step.ended", created: 8, data: { sessionID: "cb5-child", assistantMessageID: "m3" } });
  assert.equal(again.issue, "10");
  assert.equal(again.task, "TASK-02");
  assert.equal(again.traceId, root.traceId);

  // El padre no cambia por lo que hace la hija.
  const rootAgain = mapOpenCodeEvent({ type: "session.step.ended", created: 9, data: { sessionID: "cb5-root", assistantMessageID: "m4" } });
  assert.equal(rootAgain.issue, "9");
  assert.equal(rootAgain.task, "TASK-01");
});

test("OpenCode: el prompt de subagent es el encargo de la hija, no de la sesión que llama", () => {
  const assignment = "Issue: 55\nHuella: f00dfeed\nRonda: 1\nTask: TASK-03";
  const called = mapOpenCodeEvent({
    type: "session.tool.called",
    created: 1,
    data: { sessionID: "sub-orch", id: "sub-call", name: "subagent", input: { prompt: assignment } },
  });
  assert.equal(called.issue, null);

  const caller = mapOpenCodeEvent({ type: "session.step.ended", created: 2, data: { sessionID: "sub-orch", assistantMessageID: "m" } });
  assert.equal(caller.issue, null);
  assert.equal(caller.task, null);

  mapOpenCodeEvent({ type: "session.created", created: 3, data: { sessionID: "sub-child", parentID: "sub-orch" } });
  const child = mapOpenCodeEvent({ type: "session.step.ended", created: 4, data: { sessionID: "sub-child", assistantMessageID: "m" } });
  assert.equal(child.issue, "55");
  assert.equal(child.huella, "f00dfeed");
  assert.equal(child.roundOrClose, "ronda 1");
  assert.equal(child.task, "TASK-03");
  assert.equal(child.traceId, caller.traceId);
});


// --- Lector de spans compartido ---

test("las dos copias de phoenix-spans.mjs son idénticas", () => {
  const a = readFileSync(join(root, ".apm/skills/setup-phoenix/scripts/phoenix-spans.mjs"), "utf8");
  const b = readFileSync(join(root, ".apm/skills/report-feedback/scripts/phoenix-spans.mjs"), "utf8");
  assert.equal(a, b);
});

test("el lector agrupa los spans por traza y elige la más reciente o la indicada", () => {
  const traces = spansToTraces(SPANS_RESPONSE.data);
  assert.equal(traces.length, 2);
  assert.equal(traces[0].id, TRACE_RECENT, "de la más reciente a la más antigua");
  assert.equal(traces[0].spans.length, 3);
  assert.equal(traces[0].name, "claude/SessionStart");
  assert.equal(traces[0].metadata.issue, "381");
  assert.equal(traces[0].metadata.task, "TASK-05");
  assert.equal(traces[0].metadata.round, "5");
  assert.equal(traces[0].metadata.subagent, "concept-tester");
  assert.equal(traces[0].metadata.model, "claude-opus-4-7");
  assert.equal(traces[0].metadata.sessionId, "sess-demo-2");
  assert.equal(traces[0].metadata.packageVersion, "0.0.0-test");

  assert.equal(selectTrace(traces).id, TRACE_RECENT);
  assert.equal(selectTrace(traces, TRACE_OLD).metadata.issue, "380");
  assert.throws(() => selectTrace(traces, "no-existe"), (e) => e instanceof PhoenixSpansError && /no-existe/.test(e.message));
  assert.throws(() => selectTrace([]), (e) => e instanceof PhoenixSpansError && /no hay spans/.test(e.message) && /PHOENIX_COLLECTOR_ENDPOINT/.test(e.message));
  assert.deepEqual(spansToTraces(null), []);
});

test("el lector pide spans a la API REST, pagina y falla con mensajes claros", async () => {
  const seen = [];
  const pages = [
    { data: SPANS_RESPONSE.data.slice(0, 3), next_cursor: "c2" },
    { data: SPANS_RESPONSE.data.slice(3), next_cursor: null },
  ];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), init });
    return { ok: true, status: 200, text: async () => JSON.stringify(pages[seen.length - 1]) };
  };
  const { spans } = await listSpans({ host: "http://127.0.0.1:6006/", limit: 5000, maxPages: 3, traceId: TRACE_OLD, fetchImpl });
  assert.equal(spans.length, 6);
  const first = new URL(seen[0].url);
  assert.equal(first.origin, "http://127.0.0.1:6006");
  assert.equal(first.pathname, "/v1/projects/delivery-workflow/spans");
  assert.equal(first.searchParams.get("limit"), "1000", "limita la página");
  assert.equal(first.searchParams.get("trace_id"), TRACE_OLD);
  assert.equal(new URL(seen[1].url).searchParams.get("cursor"), "c2");
  assert.equal(seen[0].init.headers.Authorization, undefined);

  await assert.rejects(() => phoenixFetch("/x", { host: null }), /PHOENIX_COLLECTOR_ENDPOINT/);
  await assert.rejects(
    () => listSpans({ host: "http://127.0.0.1:6006", fetchImpl: async () => { throw new Error("ECONNREFUSED"); } }),
    (e) => e instanceof PhoenixSpansError && /Phoenix no responde/.test(e.message) && /PHOENIX_COLLECTOR_ENDPOINT/.test(e.message),
  );
  await assert.rejects(
    () => listSpans({ host: "http://127.0.0.1:6006", fetchImpl: async () => ({ ok: false, status: 404, text: async () => "" }) }),
    /proyecto delivery-workflow/,
  );
  await assert.rejects(
    () => listSpans({ host: "http://127.0.0.1:6006", fetchImpl: async () => ({ ok: false, status: 500, text: async () => "" }) }),
    /HTTP 500/,
  );
  await assert.rejects(
    () => assertPhoenixUp({ host: "http://127.0.0.1:6006" }, { fetchImpl: async () => ({ ok: false, status: 503, text: async () => "" }) }),
    /HTTP 503/,
  );
  assert.deepEqual(
    await assertPhoenixUp({ host: "http://127.0.0.1:6006" }, { fetchImpl: async () => ({ ok: true, status: 200, text: async () => "OK" }) }),
    { endpoint: "healthz", status: 200 },
  );
});

// --- eval ---

// Phoenix simulado: salud, spans de la fixture, datasets, experimentos, evaluaciones, anotaciones y un juez.
async function fakePhoenix({ failEvaluations = false, judge = { score: 0.8, reason: "cumple la plantilla" } } = {}) {
  const state = { requests: [], datasets: new Map(), examples: new Map(), runs: 0 };
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url, "http://127.0.0.1");
      const text = Buffer.concat(chunks).toString("utf8");
      const body = text ? JSON.parse(text) : null;
      state.requests.push({ method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, body });
      const send = (status, value) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(typeof value === "string" ? value : JSON.stringify(value));
      };
      const p = url.pathname;
      if (p === "/healthz") return send(200, "OK");
      if (p === "/v1/projects/delivery-workflow/spans") {
        const wanted = url.searchParams.getAll("trace_id");
        return send(200, { data: SPANS_RESPONSE.data.filter((s) => !wanted.length || wanted.includes(s.context.trace_id)), next_cursor: null });
      }
      if (p === "/v1/datasets" && req.method === "GET") {
        const name = url.searchParams.get("name");
        return send(200, { data: [...state.datasets.values()].filter((d) => !name || d.name === name) });
      }
      if (p === "/v1/datasets/upload") {
        if (body.action === "create" && state.datasets.has(body.name)) return send(409, { detail: "ya existe" });
        const id = state.datasets.get(body.name)?.id ?? `ds-${state.datasets.size + 1}`;
        state.datasets.set(body.name, { id, name: body.name, example_count: body.example_ids.length });
        state.examples.set(id, body.example_ids.map((x, i) => ({ id: x, node_id: `node-${x}`, input: body.inputs[i], output: body.outputs[i] })));
        return send(200, { data: { dataset_id: id, version_id: "v1", num_created_examples: body.example_ids.length } });
      }
      let m = /^\/v1\/datasets\/([^/]+)\/examples$/.exec(p);
      if (m) return send(200, { data: { dataset_id: m[1], examples: state.examples.get(m[1]) ?? [] } });
      m = /^\/v1\/datasets\/([^/]+)\/experiments$/.exec(p);
      if (m) return send(200, { data: { id: "exp-1", dataset_id: m[1] } });
      m = /^\/v1\/experiments\/([^/]+)\/runs$/.exec(p);
      if (m) {
        if (!String(body.dataset_example_id).startsWith("node-")) return send(500, { detail: "id de ejemplo inválido" });
        state.runs += 1;
        return send(200, { data: { id: `run-${state.runs}` } });
      }
      if (p === "/v1/experiment_evaluations") return failEvaluations ? send(404, { detail: "sin anotaciones" }) : send(200, { data: { id: "ev-1" } });
      if (p === "/v1/span_annotations") return send(200, { data: [{ id: "an-1" }] });
      if (p === "/v1/chat/completions") return send(200, { choices: [{ message: { content: JSON.stringify(judge) } }] });
      return send(404, { detail: `ruta inesperada ${p}` });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    state,
    only: (path) => state.requests.filter((r) => r.path === path),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}

function writeEnv(dir, values) {
  writeFileSync(join(dir, ".env"), `${Object.entries(values).map(([k, v]) => `${k}=${v}`).join("\n")}\n`);
}

test("eval dataset local y sincronizado", async () => {
  // Escenario 20: el dataset local guarda los casos y, con Phoenix arriba, llega por /v1/datasets/upload.
  const fake = await fakePhoenix();
  try {
    const dir = project();
    writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: fake.url, API_TOKEN: ENV_SECRET });

    const created = await runCli(["upsert-dataset", "--name", "demo", "--description", "casos del ciclo", "--root", dir]);
    assert.equal(created.result, "created");
    assert.equal(created.path, datasetPath(dir, "demo"));
    assert.ok(created.path.includes(join(".phoenix", "datasets")));
    assert.equal(created.synced.synced, false, "sin ítems no hay nada que subir");

    const manual = await runCli(["add-item", "--name", "demo", "--input", `pide algo con ${ENV_SECRET}`, "--expected", "respuesta", "--id", "manual-1", "--root", dir]);
    assert.equal(manual.result, "added");
    assert.equal(manual.item.source, "manual");
    assert.equal(manual.synced.synced, true);
    let upload = fake.only("/v1/datasets/upload").at(-1);
    assert.equal(upload.query.get("sync"), "true");
    assert.equal(upload.body.action, "create");
    assert.equal(upload.body.name, "demo");
    assert.deepEqual(upload.body.example_ids, ["manual-1"]);
    assert.ok(!JSON.stringify(upload.body).includes(ENV_SECRET), "el valor del .env se enmascara");
    assert.match(upload.body.inputs[0].text, /\[REDACTED\]/);
    assert.equal(upload.body.span_ids, undefined);

    const fromTrace = await runCli(["add-item", "--name", "demo", "--trace-id", TRACE_OLD, "--id", "caso-traza", "--root", dir]);
    assert.equal(fromTrace.item.source, "trace");
    assert.equal(fromTrace.item.traceId, TRACE_OLD);
    assert.match(fromTrace.item.input, /^Issue: 380/);
    assert.equal(fromTrace.item.expected, "Hecho. Sin hallazgos.");
    assert.match(fromTrace.item.spanId, /^[0-9a-f]{16}$/);
    const spansRequest = fake.only("/v1/projects/delivery-workflow/spans").at(-1);
    assert.equal(spansRequest.query.get("trace_id"), TRACE_OLD, "usa el lector de spans compartido");
    upload = fake.only("/v1/datasets/upload").at(-1);
    assert.equal(upload.body.action, "update", "el dataset ya existe en Phoenix");
    assert.deepEqual(upload.body.example_ids, ["manual-1", "caso-traza"]);
    assert.equal(upload.body.span_ids[0], null);
    assert.equal(upload.body.span_ids[1], fromTrace.item.spanId);

    const local = JSON.parse(readFileSync(created.path, "utf8"));
    assert.equal(local.items.length, 2);
    assert.equal(local.description, "casos del ciclo");
    assert.ok(fake.state.requests.every((r) => r.headers.authorization === undefined), "las peticiones a Phoenix no llevan Authorization");

    // Un caso existente se actualiza por id.
    const again = addItemLocal({ root: dir, name: "demo", input: "otra entrada", id: "manual-1" });
    assert.equal(again.result, "updated");
    assert.equal(loadDataset(dir, "demo").items.length, 2);
  } finally {
    await fake.close();
  }
});

test("eval no sincroniza con --no-phoenix-sync ni sin PHOENIX_COLLECTOR_ENDPOINT", async () => {
  const fake = await fakePhoenix();
  try {
    const dir = project();
    writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: fake.url });
    const off = await runCli(["add-item", "--name", "d", "--input", "x", "--expected", "y", "--no-phoenix-sync", "--root", dir]);
    assert.equal(off.synced, null);
    assert.equal(fake.state.requests.length, 0);

    const sinVariable = project();
    const r = await runCli(["add-item", "--name", "d", "--input", "x", "--expected", "y", "--root", sinVariable]);
    assert.equal(r.synced.synced, false);
    assert.equal(r.synced.reason, "PHOENIX_COLLECTOR_ENDPOINT ausente");
    assert.ok(existsSync(datasetPath(sinVariable, "d")), "queda en local");
    assert.equal(fake.state.requests.length, 0);

    await assert.rejects(() => syncDatasetToPhoenix({ root: sinVariable, name: "no-existe" }), (e) => e instanceof EvalPhoenixError && /no-existe/.test(e.message));
  } finally {
    await fake.close();
  }
});

test("eval add-item --trace-id con un id que no existe falla nombrándolo", async () => {
  // CB-08 (lado eval).
  const fake = await fakePhoenix();
  try {
    const dir = project();
    writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: fake.url });
    await assert.rejects(
      () => runCli(["add-item", "--name", "d", "--trace-id", "f".repeat(32), "--root", dir]),
      (e) => e instanceof EvalPhoenixError && e.message.includes("f".repeat(32)),
    );
    assert.equal(loadDataset(dir, "d"), null, "no crea el caso");

    await assert.rejects(() => fetchTraceForItem(TRACE_OLD, { host: null }), /PHOENIX_COLLECTOR_ENDPOINT/);
    const down = await fakePhoenix();
    const url = down.url;
    await down.close();
    await assert.rejects(() => fetchTraceForItem(TRACE_OLD, { host: url }), (e) => e instanceof EvalPhoenixError && /Phoenix no responde/.test(e.message));
  } finally {
    await fake.close();
  }
});

test("eval run puntúa con anotaciones", async () => {
  // Escenario 21: el experimento se guarda en .phoenix/datasets/experiments/ y las puntuaciones salen a Phoenix con su motivo.
  const fake = await fakePhoenix();
  try {
    const dir = project();
    writeEnv(dir, {
      PHOENIX_COLLECTOR_ENDPOINT: fake.url,
      PHOENIX_JUDGE_BASE_URL: `${fake.url}/v1`,
      PHOENIX_JUDGE_API_KEY: JUDGE_KEY,
      PHOENIX_JUDGE_MODEL: "juez-simulado",
    });
    await runCli(["add-item", "--name", "demo", "--input", "pide algo", "--expected", "respuesta", "--id", "manual-1", "--root", dir]);
    await runCli(["add-item", "--name", "demo", "--trace-id", TRACE_OLD, "--id", "caso-traza", "--root", dir]);

    const out = await runCli(["run", "--name", "demo", "--experiment", "exp-prueba", "--root", dir]);
    assert.equal(out.model, "juez-simulado");
    assert.equal(out.path, experimentPath(dir, "exp-prueba"));
    assert.ok(out.path.includes(join(".phoenix", "datasets", "experiments")));
    assert.equal(out.experiment.itemCount, 2);
    assert.equal(out.experiment.averageScore, 0.8);
    assert.equal(out.phoenix.synced, true);
    assert.equal(out.phoenix.runs, 2);
    assert.equal(out.phoenix.spanAnnotations, 1, "solo el caso con span de origen");

    const saved = JSON.parse(readFileSync(out.path, "utf8"));
    assert.deepEqual(saved.phoenix, { datasetId: "ds-1", experimentId: "exp-1" });
    assert.deepEqual(saved.results.map((r) => [r.itemId, r.score, r.reason]), [
      ["manual-1", 0.8, "cumple la plantilla"],
      ["caso-traza", 0.8, "cumple la plantilla"],
    ]);
    assert.ok(saved.results.every((r) => r.startedAt && r.endedAt));

    // El juez recibe la clave; Phoenix no.
    const judgeCalls = fake.only("/v1/chat/completions");
    assert.equal(judgeCalls.length, 2);
    assert.equal(judgeCalls[0].headers.authorization, `Bearer ${JUDGE_KEY}`);
    assert.equal(judgeCalls[0].body.model, "juez-simulado");
    assert.ok(fake.state.requests.filter((r) => r.path !== "/v1/chat/completions").every((r) => r.headers.authorization === undefined));

    // Ejecuciones por el id global del ejemplo y evaluación con puntuación y motivo.
    const runs = fake.state.requests.filter((r) => /^\/v1\/experiments\/exp-1\/runs$/.test(r.path));
    assert.deepEqual(runs.map((r) => r.body.dataset_example_id), ["node-manual-1", "node-caso-traza"]);
    const evaluations = fake.only("/v1/experiment_evaluations");
    assert.equal(evaluations.length, 2);
    assert.equal(evaluations[0].body.experiment_run_id, "run-1");
    assert.equal(evaluations[0].body.name, JUDGE_NAME);
    assert.equal(evaluations[0].body.annotator_kind, "LLM");
    assert.deepEqual(evaluations[0].body.result, { score: 0.8, explanation: "cumple la plantilla" });
    const annotation = fake.only("/v1/span_annotations")[0];
    assert.equal(annotation.query.get("sync"), "true");
    assert.equal(annotation.body.data[0].span_id, saved.results[1].spanId);
    assert.deepEqual(annotation.body.data[0].result, { score: 0.8, explanation: "cumple la plantilla" });
    assert.equal(annotation.body.data[0].identifier, "exp-prueba:caso-traza");

    // `--no-phoenix-sync` deja solo los ficheros locales.
    const before = fake.state.requests.length;
    const local = await runCli(["run", "--name", "demo", "--experiment", "solo-local", "--no-phoenix-sync", "--root", dir]);
    assert.deepEqual(local.phoenix, { synced: false, reason: "--no-phoenix-sync" });
    assert.ok(existsSync(experimentPath(dir, "solo-local")));
    assert.equal(fake.state.requests.slice(before).filter((r) => r.path !== "/v1/chat/completions").length, 0);
  } finally {
    await fake.close();
  }
});

test("eval run con Phoenix caído o sin anotaciones escribe en local y lo dice", async () => {
  // CB-07: el experimento y las puntuaciones quedan en .phoenix/datasets/experiments/.
  const judgeServer = await fakePhoenix();
  try {
    const dir = project();
    writeEnv(dir, {
      PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:1",
      PHOENIX_JUDGE_BASE_URL: `${judgeServer.url}/v1`,
      PHOENIX_JUDGE_MODEL: "juez-simulado",
    });
    addItemLocal({ root: dir, name: "demo", input: "pide algo", expected: "respuesta", id: "i1" });
    const down = await runCli(["run", "--name", "demo", "--experiment", "caido", "--root", dir]);
    assert.equal(down.phoenix.synced, false);
    assert.match(down.phoenix.reason, /Phoenix no responde/);
    const savedDown = JSON.parse(readFileSync(experimentPath(dir, "caido"), "utf8"));
    assert.equal(savedDown.results[0].score, 0.8);
    assert.equal(savedDown.phoenix, undefined);
  } finally {
    await judgeServer.close();
  }

  const noAnnotations = await fakePhoenix({ failEvaluations: true });
  try {
    const dir = project();
    writeEnv(dir, {
      PHOENIX_COLLECTOR_ENDPOINT: noAnnotations.url,
      PHOENIX_JUDGE_BASE_URL: `${noAnnotations.url}/v1`,
      PHOENIX_JUDGE_MODEL: "juez-simulado",
    });
    addItemLocal({ root: dir, name: "demo", input: "pide algo", expected: "respuesta", id: "i1" });
    const out = await runCli(["run", "--name", "demo", "--experiment", "sin-anotaciones", "--root", dir]);
    assert.equal(out.phoenix.synced, false);
    assert.match(out.phoenix.reason, /HTTP 404/);
    assert.equal(out.phoenix.runs, 1);
    assert.equal(JSON.parse(readFileSync(experimentPath(dir, "sin-anotaciones"), "utf8")).results.length, 1);
  } finally {
    await noAnnotations.close();
  }
});

test("eval run sin juez falla antes de puntuar con la variable que falta", async () => {
  // Escenario 21 y RF-23.
  const dir = project();
  addItemLocal({ root: dir, name: "demo", input: "entrada", expected: "salida" });
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: true, status: 200, text: async () => "{}", json: async () => ({}) };
  };
  await assert.rejects(
    () => runCli(["run", "--name", "demo", "--root", dir], { fetchImpl }),
    (e) => e instanceof EvalPhoenixError && e.code === 2 && e.message.includes("PHOENIX_JUDGE_MODEL"),
  );
  await assert.rejects(
    () => runCli(["run", "--name", "demo", "--model", "m", "--root", dir], { fetchImpl }),
    (e) => e instanceof EvalPhoenixError && e.code === 2 && e.message.includes("PHOENIX_JUDGE_BASE_URL"),
  );
  assert.equal(calls, 0, "no se llama a nadie antes de tener el juez");
  assert.ok(!existsSync(join(dir, DATASETS_DIR, "experiments")), "no se escribe ningún experimento");
  assert.deepEqual(judgeConfig(dir), { model: "", baseUrl: "", apiKey: "" });
  assert.throws(() => ensureJudgeConfig({ model: "m", baseUrl: "" }), /PHOENIX_JUDGE_BASE_URL/);
  assert.deepEqual(ensureJudgeConfig({ model: "m", baseUrl: "http://x/v1/" }), { model: "m", baseUrl: "http://x/v1" });

  const run = await new Promise((resolve) => {
    const child = spawn(process.execPath, [EVAL_SCRIPT, "run", "--name", "demo", "--root", dir], { env: { ...process.env } });
    let stderr = "";
    child.stderr.on("data", (c) => (stderr += c));
    child.on("close", (status) => resolve({ status, stderr }));
  });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /PHOENIX_JUDGE_MODEL/);
});

test("eval acepta el juez por variables, por opciones y por --ollama-host", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return { ok: true, status: 200, text: async () => "", json: async () => ({ choices: [{ message: { content: '{"score":1,"reason":"bien"}' } }] }) };
  };
  const dir = project();
  addItemLocal({ root: dir, name: "demo", input: "entrada", expected: "salida" });

  const ollama = await runCli(["run", "--name", "demo", "--ollama-host", "http://127.0.0.1:11434/", "--model", "llama", "--no-phoenix-sync", "--root", dir], { fetchImpl });
  assert.equal(calls[0].url, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(calls[0].init.headers.Authorization, undefined, "sin clave no hay cabecera");
  assert.equal(ollama.model, "llama");
  assert.equal(ollama.experiment.averageScore, 1);

  await runCli(["run", "--name", "demo", "--judge-base-url", "https://juez.example.com/v1", "--judge-api-key", JUDGE_KEY, "--model", "m2", "--no-phoenix-sync", "--root", dir], { fetchImpl });
  assert.equal(calls[1].url, "https://juez.example.com/v1/chat/completions");
  assert.equal(calls[1].init.headers.Authorization, `Bearer ${JUDGE_KEY}`);

  writeEnv(dir, { PHOENIX_JUDGE_BASE_URL: "https://otro.example.com/v1", PHOENIX_JUDGE_MODEL: "del-env" });
  assert.deepEqual(judgeConfig(dir), { model: "del-env", baseUrl: "https://otro.example.com/v1", apiKey: "" });
  const exp = await runExperiment({ root: dir, name: "demo", noPhoenixSync: true, fetchImpl });
  assert.equal(exp.model, "del-env");
  assert.equal(calls[2].url, "https://otro.example.com/v1/chat/completions");
});

test("eval enmascara secretos en el experimento local", async () => {
  const dir = project();
  writeEnv(dir, { PHOENIX_JUDGE_BASE_URL: "http://127.0.0.1:1/v1", PHOENIX_JUDGE_MODEL: "m", API_TOKEN: ENV_SECRET });
  addItemLocal({ root: dir, name: "demo", input: `usa ${ENV_SECRET}`, expected: `respuesta ${ENV_SECRET}`, id: "i1" });
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    text: async () => "",
    json: async () => ({ choices: [{ message: { content: `{"score":0.5,"reason":"vi ${ENV_SECRET}"}` } }] }),
  });
  const out = await runExperiment({ root: dir, name: "demo", experiment: "enmascarado", noPhoenixSync: true, fetchImpl });
  const text = readFileSync(out.path, "utf8");
  assert.ok(!text.includes(ENV_SECRET));
  assert.match(text, /\[REDACTED\]/);
});

test("el juez: prompt, respuesta, errores y validación del rango", async () => {
  const prompt = buildJudgePrompt({ input: "E", expected: "", actual: "" });
  assert.match(prompt, /Entrada:\nE/);
  assert.match(prompt, /sin esperado explícito/);
  assert.deepEqual(parseJudgeResponse('{"score":0.5,"reason":"ok"}'), { score: 0.5, reason: "ok" });
  assert.deepEqual(parseJudgeResponse('```json\n{"score":1}\n```'), { score: 1, reason: "sin motivo" });
  // El servidor de Phoenix no valida el rango: lo valida el juez.
  for (const bad of ['{"score":2,"reason":"x"}', '{"score":-1}', "no es json", ""]) {
    const parsed = parseJudgeResponse(bad);
    assert.equal(parsed.score, 0, bad);
    assert.match(parsed.reason, /no parseable/);
  }
  await assert.rejects(
    () => callJudge({ model: "m", prompt: "p", baseUrl: "http://x/v1", fetchImpl: async () => ({ ok: false, status: 429, text: async () => "límite" }) }),
    (e) => e instanceof EvalPhoenixError && /Juez HTTP 429/.test(e.message),
  );
  await assert.rejects(
    () => callJudge({ model: "m", prompt: "p", baseUrl: "http://x/v1", fetchImpl: async () => { throw new Error("caído"); } }),
    /Fallo al llamar al juez/,
  );
  await assert.rejects(() => callJudge({ prompt: "p", fetchImpl: async () => ({}) }), /PHOENIX_JUDGE_MODEL/);
});

test("eval: argumentos, dataset inexistente y sincronización sin Phoenix", async () => {
  assert.equal(parseEvalArgs(["run", "--no-phoenix-sync", "--name", "d"]).noPhoenixSync, true);
  assert.throws(() => parseEvalArgs(["run", "--name"]), (e) => e instanceof EvalPhoenixError && e.code === 2 && /--name necesita/.test(e.message));
  assert.throws(() => parseEvalArgs(["run", "--sin-sincronizar"]), (e) => e instanceof EvalPhoenixError && e.code === 2 && /Argumento desconocido/.test(e.message));
  await assert.rejects(() => runCli(["limpiar"]), (e) => e.code === 2);
  await assert.rejects(() => runCli([]), (e) => e.code === 2);

  const dir = project();
  await assert.rejects(() => runExperiment({ root: dir, name: "nada" }), /No existe el dataset local nada/);
  upsertDatasetLocal({ root: dir, name: "vacio" });
  await assert.rejects(() => runExperiment({ root: dir, name: "vacio" }), /no tiene ítems/);
  assert.throws(() => addItemLocal({ root: dir, name: "vacio", input: "" }), /--input/);
  assert.throws(() => upsertDatasetLocal({ root: dir, name: null }), /--name/);

  const experiment = { name: "e", dataset: "vacio", results: [] };
  assert.deepEqual(await syncExperimentToPhoenix({ root: dir, contract: experiment, judge: "j" }), { synced: false, reason: "PHOENIX_COLLECTOR_ENDPOINT ausente" });
});
