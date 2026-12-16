// Telemetría común y adaptadores: parseo, atributos del span, envío protobuf, cola, enmascarado y salida 0.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import {
  QUEUE_DIR,
  buildOtlpExport,
  listQueued,
  maskSecrets,
  normalizeEvent,
  otlpEndpoint,
  parseAssignment,
  phoenixConfig,
  postOtlp,
  resolvePackageVersion,
  sendTelemetry,
} from "../.apm/skills/setup-phoenix/scripts/telemetry/send.mjs";
import { DEFAULT_TIMEOUT_MS } from "../.apm/skills/setup-phoenix/scripts/telemetry/otlp.mjs";
import {
  enrichClaudeUsageFromTranscript,
  mapClaudePayload,
} from "../.apm/skills/setup-phoenix/scripts/telemetry/adapters/claude.mjs";
import {
  readTranscriptUsageDelta,
  usageFromTranscriptLine,
} from "../.apm/skills/setup-phoenix/scripts/telemetry/claude-transcript-usage.mjs";
import { handleClaude } from "../.apm/skills/setup-phoenix/scripts/telemetry/adapters/claude.mjs";
import { mapCursorPayload, stdoutForCursor, handleCursor } from "../.apm/skills/setup-phoenix/scripts/telemetry/adapters/cursor.mjs";
import { mapCodexPayload, stdoutForCodex } from "../.apm/skills/setup-phoenix/scripts/telemetry/adapters/codex.mjs";
import { executablesApproveNotes } from "../.apm/skills/setup-phoenix/scripts/setup-phoenix.mjs";
import { decodeTraceRequest, firstSpan } from "./fixtures/phoenix/decode-otlp.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const TELEMETRY = join(root, ".apm/skills/setup-phoenix/scripts/telemetry");

// El interruptor también se lee de process.env: los tests parten sin él.
delete process.env.PHOENIX_COLLECTOR_ENDPOINT;

const GITHUB_TOKEN = "ghp_abcdefghijklmnopqrstuvwx";
const BEARER = "Bearer abcdefghijklmnopqrstuvwxyz0123456789";
const ENV_SECRET = "supersecretvalue99";

function project() {
  return mkdtempSync(join(tmpdir(), "telemetry-"));
}

function writeEnv(dir, values) {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}`);
  writeFileSync(join(dir, ".env"), `${lines.join("\n")}\n`);
}

function assignmentFixture() {
  return ["Issue: 206", "Huella: e1f0536c4c624727", "Ronda: 5", "Task: TASK-05", "", "Implementa la task."].join("\n");
}

// Colector simulado en 127.0.0.1: guarda cada petición y responde con el estado que decide `statusFor`.
async function collector(statusFor = () => 200) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(statusFor(requests.length));
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    requests,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}

// Lanza send.mjs sin bloquear el bucle de eventos, para que el colector simulado del propio test pueda responder.
function runSend(input, { cwd, env = {} }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(TELEMETRY, "send.mjs")], { cwd, env: { ...process.env, PHOENIX_COLLECTOR_ENDPOINT: "", ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
  });
}

function okFetch(bodies = []) {
  return async (_url, init) => {
    bodies.push(Buffer.from(init.body));
    return { ok: true, status: 200, text: async () => "" };
  };
}

test("parsea el formato fijo Issue/Huella/Ronda/Task", () => {
  const parsed = parseAssignment(assignmentFixture());
  assert.equal(parsed.issue, "206");
  assert.equal(parsed.huella, "e1f0536c4c624727");
  assert.equal(parsed.roundOrClose, "ronda 5");
  assert.equal(parsed.task, "TASK-05");
  assert.equal(parsed.parsed, true);

  const cierre = parseAssignment("Issue: 1\nHuella: abc\nRonda: cierre\nTask: -\n");
  assert.equal(cierre.roundOrClose, "cierre");
  assert.equal(cierre.task, null);
  assert.equal(cierre.parsed, true);

  assert.equal(parseAssignment("hola sin encargo").parsed, false);
});

test("enmascara patrones de tokens y valores del .env", () => {
  const env = `GITHUB_TOKEN=${ENV_SECRET}\nSHORT=corto\n`;
  const text = maskSecrets(
    [
      `github ${GITHUB_TOKEN}`,
      "pat github_pat_abcdefghijklmnopqrstuv",
      "gitlab glpat-abcdefghijklmnopqrstu",
      "openai sk-abcdefghijklmnopqrstuvwx",
      `cabecera Authorization: ${BEARER}`,
      `valor ${ENV_SECRET} y corto`,
    ].join("\n"),
    env,
  );
  for (const secret of [GITHUB_TOKEN, "github_pat_abcdefghijklmnopqrstuv", "glpat-abcdefghijklmnopqrstu", "sk-abcdefghijklmnopqrstuvwx", BEARER, ENV_SECRET]) {
    assert.ok(!text.includes(secret), secret);
  }
  assert.equal((text.match(/\[REDACTED\]/g) ?? []).length, 6);
  // Un valor del .env de menos de ocho caracteres no se enmascara.
  assert.match(text, /y corto/);
  // Los objetos se enmascaran campo a campo y los números se conservan.
  assert.deepEqual(maskSecrets({ a: GITHUB_TOKEN, n: 3, l: [GITHUB_TOKEN] }), { a: "[REDACTED]", n: 3, l: ["[REDACTED]"] });
});

test("sin colector no envía", async () => {
  // Escenarios 1 y 6: sin PHOENIX_COLLECTOR_ENDPOINT (ausente o vacío) no hay petición ni cola.
  for (const content of [null, "FOO=bar\n", "PHOENIX_COLLECTOR_ENDPOINT=\n"]) {
    const dir = project();
    if (content !== null) writeFileSync(join(dir, ".env"), content);
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return { ok: true, status: 200, text: async () => "" };
    };
    const r = await sendTelemetry({ tool: "claude", harnessEvent: "Stop" }, { cwd: dir, fetchImpl });
    assert.equal(r.sent, false);
    assert.equal(r.reason, "PHOENIX_COLLECTOR_ENDPOINT ausente");
    assert.equal(calls, 0);
    assert.equal(listQueued(dir).length, 0);
    assert.ok(!existsSync(join(dir, ".phoenix")), "no escribe nada");
    assert.deepEqual(phoenixConfig(dir), { host: null, enabled: false });
  }

  const dir = project();
  const run = spawnSync(process.execPath, [join(TELEMETRY, "send.mjs")], {
    input: JSON.stringify({ tool: "claude", harnessEvent: "Stop" }),
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, PHOENIX_COLLECTOR_ENDPOINT: "" },
  });
  assert.equal(run.status, 0);
  assert.ok(!existsSync(join(dir, ".phoenix")));
});

test("phoenixConfig lee la variable del .env del proyecto", () => {
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:6006" });
  assert.deepEqual(phoenixConfig(dir), { host: "http://127.0.0.1:6006", enabled: true });
  assert.equal(otlpEndpoint("http://127.0.0.1:6006/"), "http://127.0.0.1:6006/v1/traces");
  assert.equal(otlpEndpoint("http://127.0.0.1:6006"), "http://127.0.0.1:6006/v1/traces");
});

test("el span lleva atributos nativos", () => {
  const body = buildOtlpExport(
    {
      tool: "claude",
      harnessEvent: "SubagentStop",
      sessionId: "hija",
      rootSessionId: "raiz",
      subagent: "code-developer",
      model: "modelo-prueba",
      inputTokens: 120,
      outputTokens: 45,
      issue: "380",
      huella: "d3ec148274c2abbb",
      roundOrClose: "ronda 3",
      task: "TASK-04",
      packageVersion: "4.4.0",
      durationMs: 2500,
      input: "encargo del subagente",
      output: "salida del subagente",
      // Campos de coste y de otros formatos: no deben llegar al span.
      cost: 0.12,
      totalCost: 0.12,
      costDetails: { input: 0.1 },
      usageDetails: { input: 120 },
      observationType: "GENERATION",
    },
    { traceId: "a".repeat(32), spanId: "b".repeat(16), parentSpanId: "c".repeat(16) },
  );
  const resource = body.resourceSpans[0];
  const span = resource.scopeSpans[0].spans[0];
  const attrs = Object.fromEntries(span.attributes.map((a) => [a.key, a.value]));

  assert.equal(span.name, "claude/SubagentStop");
  assert.equal(span.parentSpanId, "c".repeat(16));
  assert.equal(attrs["openinference.span.kind"].stringValue, "AGENT");
  assert.equal(attrs["session.id"].stringValue, "raiz");
  assert.equal(attrs["gen_ai.request.model"].stringValue, "modelo-prueba");
  assert.equal(attrs["gen_ai.usage.input_tokens"].intValue, "120");
  assert.equal(attrs["gen_ai.usage.output_tokens"].intValue, "45");
  assert.equal(attrs["input.value"].stringValue, "encargo del subagente");
  assert.equal(attrs["output.value"].stringValue, "salida del subagente");
  assert.equal(attrs["metadata.tool"].stringValue, "claude");
  assert.equal(attrs["metadata.issue"].stringValue, "380");
  assert.equal(attrs["metadata.huella"].stringValue, "d3ec148274c2abbb");
  assert.equal(attrs["metadata.round"].stringValue, "3");
  assert.equal(attrs["metadata.task"].stringValue, "TASK-04");
  assert.equal(attrs["metadata.subagent"].stringValue, "code-developer");
  assert.equal(attrs["metadata.package_version"].stringValue, "4.4.0");
  assert.equal(attrs["metadata.harness_event"].stringValue, "SubagentStop");
  assert.equal(attrs["metadata.duration_ms"].intValue, "2500");

  const allowed = new Set([
    "openinference.span.kind",
    "session.id",
    "gen_ai.request.model",
    "gen_ai.usage.input_tokens",
    "gen_ai.usage.output_tokens",
    "input.value",
    "output.value",
    "metadata.tool",
    "metadata.issue",
    "metadata.huella",
    "metadata.round",
    "metadata.task",
    "metadata.subagent",
    "metadata.package_version",
    "metadata.harness_event",
    "metadata.duration_ms",
  ]);
  for (const key of Object.keys(attrs)) assert.ok(allowed.has(key), `atributo no previsto: ${key}`);
  assert.ok(!Object.keys(attrs).some((k) => /cost|usage_details|observation/i.test(k)), "sin coste ni claves de otro formato");

  const resourceAttrs = Object.fromEntries(resource.resource.attributes.map((a) => [a.key, a.value.stringValue]));
  assert.equal(resourceAttrs["service.name"], "delivery-workflow");
  assert.equal(resourceAttrs["service.version"], "4.4.0");
  assert.equal(resource.scopeSpans[0].scope.name, "delivery-workflow.setup-phoenix");
  assert.deepEqual(span.status, { code: 1 });

  // La ronda de cierre se conserva como texto y un error marca el estado del span.
  const cierre = buildOtlpExport({ tool: "codex", roundOrClose: "cierre", error: "fallo del hook" }, { traceId: "a".repeat(32), spanId: "b".repeat(16) });
  const cierreSpan = cierre.resourceSpans[0].scopeSpans[0].spans[0];
  assert.equal(cierreSpan.attributes.find((a) => a.key === "metadata.round").value.stringValue, "cierre");
  assert.deepEqual(cierreSpan.status, { code: 2, message: "fallo del hook" });
});

test("un evento sin tokens no lleva atributos de tokens", async () => {
  // Escenario 9: Cursor entrega modelo y duración, sin tokens.
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:6006" });
  const bodies = [];
  const r = await handleCursor(
    { hook_event_name: "subagentStop", subagent_type: "explore", conversation_id: "c1", model: "cursor-model", duration: 4200 },
    { cwd: dir, fetchImpl: okFetch(bodies) },
  );
  assert.equal(r.sent, true);
  const span = firstSpan(bodies[0]);
  assert.equal(span.attributes["gen_ai.request.model"], "cursor-model");
  assert.equal(span.attributes["metadata.duration_ms"], 4200);
  assert.ok(!Object.keys(span.attributes).some((k) => k.startsWith("gen_ai.usage.")));

  const mapped = mapCursorPayload({ hook_event_name: "subagentStop", subagent_type: "explore", model: "cursor-model" });
  assert.equal(mapped.inputTokens, null);
  assert.equal(mapped.outputTokens, null);
  assert.match(stdoutForCursor("subagentStart"), /"permission":"allow"/);
});

test("la petición es protobuf con x-project-name", async () => {
  // Escenario 5: POST a /v1/traces con el tipo protobuf, el proyecto y sin Authorization.
  const server = await collector();
  try {
    const dir = project();
    writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: server.url });
    const r = await sendTelemetry(
      {
        tool: "claude",
        harnessEvent: "SubagentStop",
        sessionId: "s1",
        subagent: "code-tester",
        model: "m",
        inputTokens: 10,
        outputTokens: 4,
        promptText: assignmentFixture(),
      },
      { cwd: dir },
    );
    assert.equal(r.sent, true);
    assert.equal(server.requests.length, 1);
    const [req] = server.requests;
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/traces");
    assert.equal(req.headers["content-type"], "application/x-protobuf");
    assert.equal(req.headers["x-project-name"], "delivery-workflow");
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers["x-api-key"], undefined);

    const span = firstSpan(req.body);
    assert.equal(span.attributes["openinference.span.kind"], "AGENT");
    assert.equal(span.attributes["session.id"], "s1");
    assert.equal(span.attributes["gen_ai.usage.input_tokens"], 10);
    assert.equal(span.attributes["metadata.issue"], "206");
    assert.equal(span.attributes["metadata.round"], "5");
    assert.equal(span.attributes["metadata.task"], "TASK-05");
    assert.match(span.traceId, /^[0-9a-f]{32}$/);
    assert.match(span.spanId, /^[0-9a-f]{16}$/);
    assert.deepEqual(listQueued(dir), []);
  } finally {
    await server.close();
  }
});

test("el cuerpo protobuf conserva texto, booleano, entero, decimal y lista", async () => {
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return { ok: true, status: 200 };
  };
  const body = {
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "x" } }] },
        scopeSpans: [
          {
            scope: { name: "ambito", version: "1" },
            spans: [
              {
                traceId: "0123456789abcdef0123456789abcdef",
                spanId: "0123456789abcdef",
                parentSpanId: "fedcba9876543210",
                name: "n",
                kind: 1,
                startTimeUnixNano: "1765700000000000000",
                endTimeUnixNano: "1765700001000000000",
                attributes: [
                  { key: "t", value: { stringValue: "ñandú" } },
                  { key: "b", value: { boolValue: true } },
                  { key: "i", value: { intValue: "9007199254740993" } },
                  { key: "d", value: { doubleValue: 0.25 } },
                  { key: "l", value: { arrayValue: { values: [{ stringValue: "a" }, { intValue: "2" }, { boolValue: false }, { doubleValue: 1.5 }] } } },
                ],
                status: { code: 2, message: "mal" },
              },
            ],
          },
        ],
      },
    ],
  };
  const res = await postOtlp({ host: "http://127.0.0.1:6006/", body: JSON.stringify(body), fetchImpl });
  assert.equal(res.ok, true);
  assert.equal(seen.url, "http://127.0.0.1:6006/v1/traces");
  const [rs] = decodeTraceRequest(seen.init.body);
  assert.deepEqual(rs.resource, { "service.name": "x" });
  assert.equal(rs.scopes[0].name, "ambito");
  const span = rs.scopes[0].spans[0];
  assert.equal(span.parentSpanId, "fedcba9876543210");
  assert.equal(span.startTimeUnixNano, "1765700000000000000");
  assert.deepEqual(span.attributes, { t: "ñandú", b: true, i: 9007199254740993n, d: 0.25, l: ["a", 2, false, 1.5] });
  assert.deepEqual(span.status, { code: 2, message: "mal" });
});

test("postOtlp respeta el tiempo de espera y no lanza", async () => {
  assert.equal(DEFAULT_TIMEOUT_MS, 2000);
  const body = buildOtlpExport({ tool: "claude" }, { traceId: "a".repeat(32), spanId: "b".repeat(16) });
  const hanging = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new Error("abortado")));
    });
  const started = Date.now();
  const res = await postOtlp({ host: "http://127.0.0.1:6006", body, fetchImpl: hanging, timeoutMs: 50 });
  assert.equal(res.ok, false);
  assert.ok(Date.now() - started < 1500);

  const rejected = await postOtlp({
    host: "http://127.0.0.1:6006",
    body,
    fetchImpl: async () => {
      throw new Error("red caída");
    },
  });
  assert.equal(rejected.ok, false);
  const http500 = await postOtlp({ host: "http://127.0.0.1:6006", body, fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.equal(http500.status, 500);
});

test("la cola se vacía en el siguiente envío", async () => {
  // Escenario 7: el primer evento queda en la cola; el segundo envío la vacía y ambos llegan por orden.
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:3999" });
  const down = async () => ({ ok: false, status: 503, text: async () => "down" });
  const first = await sendTelemetry({ tool: "claude", harnessEvent: "UserPromptSubmit", sessionId: "s-cola" }, { cwd: dir, fetchImpl: down });
  assert.equal(first.sent, false);
  assert.equal(first.queued, true);
  assert.ok(existsSync(join(dir, QUEUE_DIR)));
  assert.equal(listQueued(dir).length, 1);

  const bodies = [];
  const second = await sendTelemetry({ tool: "claude", harnessEvent: "Stop", sessionId: "s-cola" }, { cwd: dir, fetchImpl: okFetch(bodies) });
  assert.equal(second.sent, true);
  assert.equal(listQueued(dir).length, 0);
  assert.deepEqual(
    bodies.map((b) => firstSpan(b).attributes["metadata.harness_event"]),
    ["UserPromptSubmit", "Stop"],
  );
});

test("un colector caído o que rechaza con 4xx o 5xx encola sin datos sensibles", async () => {
  // Colector caído: nadie escucha en el puerto.
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:1", GITHUB_TOKEN: ENV_SECRET });
  const down = await sendTelemetry({ tool: "claude", harnessEvent: "Stop", sessionId: "s", promptText: `token ${GITHUB_TOKEN}` }, { cwd: dir, timeoutMs: 500 });
  assert.equal(down.sent, false);
  assert.equal(down.queued, true);

  // CB-03: un 4xx o 5xx del colector encola el evento y el diagnóstico lleva el estado.
  for (const status of [400, 500]) {
    const server = await collector(() => status);
    try {
      const d = project();
      writeEnv(d, { PHOENIX_COLLECTOR_ENDPOINT: server.url, GITHUB_TOKEN: ENV_SECRET });
      const run = await runSend({ tool: "claude", harnessEvent: "Stop", sessionId: "s", promptText: `token ${GITHUB_TOKEN} ${ENV_SECRET}` }, { cwd: d });
      assert.equal(run.status, 0);
      assert.match(run.stderr, /^\[setup-phoenix\]/);
      assert.match(run.stderr, new RegExp(`HTTP ${status}`));
      assert.equal(listQueued(d).length, 1);
      assert.deepEqual(JSON.parse(run.stdout.trim()), { sent: false, queued: true, reason: `HTTP ${status}` });
      for (const text of [run.stderr, run.stdout, readFileSync(listQueued(d)[0], "utf8")]) {
        assert.ok(!text.includes(GITHUB_TOKEN));
        assert.ok(!text.includes(ENV_SECRET));
      }
    } finally {
      await server.close();
    }
  }
});

test("enmascara tokens y valores del .env en el span, la cola y el diagnóstico", async () => {
  // Escenario 8.
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:3999", GITHUB_TOKEN: ENV_SECRET });
  const secrets = [GITHUB_TOKEN, BEARER, ENV_SECRET];
  const event = {
    tool: "claude",
    harnessEvent: "SubagentStop",
    sessionId: "s",
    promptText: `Issue: 1\nHuella: abc\nRonda: 2\nTask: TASK-01\n${GITHUB_TOKEN}`,
    output: `respuesta con ${BEARER} y ${ENV_SECRET}`,
    raw: { cabecera: BEARER, env: ENV_SECRET },
  };

  const bodies = [];
  await sendTelemetry(event, { cwd: dir, fetchImpl: okFetch(bodies) });
  const sent = bodies[0].toString("latin1");
  for (const secret of secrets) assert.ok(!sent.includes(secret), `el span no debe llevar ${secret.slice(0, 6)}`);
  assert.match(sent, /\[REDACTED\]/);

  const dir2 = project();
  writeEnv(dir2, { PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:3999", GITHUB_TOKEN: ENV_SECRET });
  await sendTelemetry(event, { cwd: dir2, fetchImpl: async () => ({ ok: false, status: 503 }) });
  const queued = readdirSync(join(dir2, QUEUE_DIR))
    .map((f) => readFileSync(join(dir2, QUEUE_DIR, f), "utf8"))
    .join("\n");
  assert.match(queued, /\[REDACTED\]/);
  for (const secret of secrets) assert.ok(!queued.includes(secret), "la cola no debe llevar secretos");

  const run = spawnSync(process.execPath, [join(TELEMETRY, "send.mjs")], {
    input: JSON.stringify(event),
    encoding: "utf8",
    cwd: dir2,
    env: { ...process.env, PHOENIX_COLLECTOR_ENDPOINT: "" },
  });
  for (const secret of secrets) assert.ok(!`${run.stdout}${run.stderr}`.includes(secret), "el diagnóstico no debe llevar secretos");
});

test("evento sin encargo parseable: el span lleva herramienta y sesión", async () => {
  // CB-04
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:6006" });
  const bodies = [];
  await sendTelemetry({ tool: "codex", harnessEvent: "Stop", sessionId: "s-sin-encargo", promptText: "hola, sin bloque fijo" }, { cwd: dir, fetchImpl: okFetch(bodies) });
  const span = firstSpan(bodies[0]);
  assert.equal(span.attributes["metadata.tool"], "codex");
  assert.equal(span.attributes["session.id"], "s-sin-encargo");
  for (const key of ["metadata.issue", "metadata.round", "metadata.task", "metadata.huella"]) {
    assert.ok(!(key in span.attributes), `${key} debe faltar`);
  }
});

test("un identificador de traza inválido no llega al codificador: se encola y el agente sigue", async () => {
  // CB-05
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:6006" });
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: true, status: 200 };
  };
  const r = await sendTelemetry({ tool: "claude", harnessEvent: "Stop", traceId: "no-es-hex" }, { cwd: dir, fetchImpl, correlate: false });
  assert.equal(r.sent, false);
  assert.equal(r.queued, true);
  assert.match(r.reason, /traceId/);
  assert.equal(calls, 0, "no se hace la petición");
  assert.equal(listQueued(dir).length, 1);

  const bodies = [];
  const next = await sendTelemetry({ tool: "claude", harnessEvent: "Stop", sessionId: "ok" }, { cwd: dir, fetchImpl: okFetch(bodies) });
  assert.equal(next.sent, true);
  assert.equal(bodies.length, 1, "el evento inválido se descarta y el válido llega");
  assert.equal(listQueued(dir).length, 0);

  const badSpan = await postOtlp({
    host: "http://127.0.0.1:6006",
    body: buildOtlpExport({ tool: "claude" }, { traceId: "a".repeat(32), spanId: "xyz" }),
    fetchImpl,
  });
  assert.equal(badSpan.invalid, true);
});

test("una petición corrupta de la cola se descarta y la cola sigue", async () => {
  // CB-06
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:3999" });
  const down = async () => ({ ok: false, status: 503 });
  await sendTelemetry({ tool: "claude", harnessEvent: "UserPromptSubmit", sessionId: "s" }, { cwd: dir, fetchImpl: down });
  const queueDir = join(dir, QUEUE_DIR);
  writeFileSync(join(queueDir, "0000-corrupta.json"), "{esto no es json");
  writeFileSync(join(queueDir, "0001-sin-peticion.json"), JSON.stringify({ id: "x", payload: { error: "sin otlp" } }));
  assert.equal(listQueued(dir).length, 3);

  const bodies = [];
  const r = await sendTelemetry({ tool: "claude", harnessEvent: "Stop", sessionId: "s" }, { cwd: dir, fetchImpl: okFetch(bodies) });
  assert.equal(r.sent, true);
  assert.equal(listQueued(dir).length, 0);
  assert.deepEqual(
    bodies.map((b) => firstSpan(b).attributes["metadata.harness_event"]),
    ["UserPromptSubmit", "Stop"],
  );
});

test("el script de envío y los adaptadores salen con 0 ante cualquier fallo", () => {
  const dir = project();
  const send = join(TELEMETRY, "send.mjs");
  for (const input of ["", "no es json", "{}", JSON.stringify({ tool: "claude", harnessEvent: "Stop" })]) {
    const run = spawnSync(process.execPath, [send], { input, encoding: "utf8", cwd: dir, env: { ...process.env, PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:1" } });
    assert.equal(run.status, 0, `entrada ${JSON.stringify(input)}`);
  }
  const noJson = spawnSync(process.execPath, [send], { input: "no es json", encoding: "utf8", cwd: dir });
  assert.match(noJson.stderr, /^\[setup-phoenix\] JSON inválido/);

  for (const name of ["claude.mjs", "cursor.mjs", "codex.mjs"]) {
    const run = spawnSync(process.execPath, [join(TELEMETRY, "adapters", name)], {
      cwd: dir,
      input: JSON.stringify({ hook_event_name: name === "cursor.mjs" ? "stop" : "Stop" }),
      encoding: "utf8",
    });
    assert.equal(run.status, 0, name);
  }
});

test("versión desde apm.yml o apm.lock.yaml y metadatos del envío", async () => {
  const dir = project();
  writeFileSync(join(dir, "apm.yml"), 'name: delivery-workflow\nversion: "9.8.7"\n');
  assert.equal(resolvePackageVersion(dir), "9.8.7");

  const locked = project();
  writeEnv(locked, { PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:6006" });
  writeFileSync(
    join(locked, "apm.lock.yaml"),
    ["lockfile_version: '1'", "dependencies:", "- repo_url: venturars/delivery-workflow", "  name: delivery-workflow", "  version: 2.3.1", ""].join("\n"),
  );
  const bodies = [];
  const r = await sendTelemetry(
    { tool: "codex", harnessEvent: "PostModelRequest", promptText: assignmentFixture(), subagent: "code-developer", model: "gpt-test", inputTokens: 11, outputTokens: 7 },
    { cwd: locked, fetchImpl: okFetch(bodies) },
  );
  assert.equal(r.sent, true);
  assert.equal(r.metadata.packageVersion, "2.3.1");
  assert.equal(r.metadata.issue, "206");
  assert.equal(r.metadata.roundOrClose, "ronda 5");
  assert.equal(r.metadata.task, "TASK-05");
  assert.deepEqual(r.metadata.models, ["gpt-test"]);
  const span = firstSpan(bodies[0]);
  assert.equal(span.attributes["metadata.package_version"], "2.3.1");
  assert.equal(span.attributes["gen_ai.usage.output_tokens"], 7);
});

test("Claude no inventa tokens en async_launched; Codex agrega PostModelRequest", () => {
  const asyncMap = mapClaudePayload({
    hook_event_name: "PostToolUse",
    tool_response: { status: "async_launched", usage: { input_tokens: 9, output_tokens: 2 } },
  });
  assert.equal(asyncMap.inputTokens, null);
  assert.equal(asyncMap.outputTokens, null);

  const done = mapClaudePayload({
    hook_event_name: "PostToolUse",
    tool_response: { status: "completed", usage: { input_tokens: 3, output_tokens: 5 }, resolvedModel: "claude-x" },
  });
  assert.equal(done.inputTokens, 3);
  assert.equal(done.outputTokens, 5);

  const post = mapCodexPayload({
    hook_event_name: "PostModelRequest",
    model: "codex-m",
    agent_id: "a1",
    token_usage: { input_tokens: 2, output_tokens: 8 },
  });
  assert.equal(post.inputTokens, 2);
  assert.equal(post.outputTokens, 8);
  assert.equal(stdoutForCodex("SubagentStop"), "{}\n");
});

test("Claude lee tokens nuevos de la transcripción cuando el hook no los trae", () => {
  const dir = project();
  const line = JSON.stringify({
    message: {
      role: "assistant",
      usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 2, cache_creation_input_tokens: 3 },
    },
  });
  const path = join(dir, "session.jsonl");
  writeFileSync(path, `${line}\n`, "utf8");

  const mapped = mapClaudePayload({ hook_event_name: "Stop", session_id: "s1" });
  const enriched = enrichClaudeUsageFromTranscript(mapped, { transcript_path: path }, dir);
  assert.equal(enriched.inputTokens, 10);
  assert.equal(enriched.outputTokens, 4);
  assert.equal(enriched.cacheReadTokens, 2);
  assert.equal(enriched.cacheWriteTokens, 3);
  assert.ok(existsSync(join(dir, ".phoenix", "transcript-offsets")), "los desplazamientos van bajo .phoenix/");

  writeFileSync(path, `${line}\n${line}\n`, "utf8");
  const second = enrichClaudeUsageFromTranscript(mapped, { transcript_path: path }, dir);
  assert.equal(second.inputTokens, 10, "solo la línea nueva desde el offset");

  const hookUsage = enrichClaudeUsageFromTranscript(
    mapClaudePayload({
      hook_event_name: "PostToolUse",
      tool_response: { status: "completed", usage: { input_tokens: 1, output_tokens: 2 } },
    }),
    { transcript_path: path },
    dir,
  );
  assert.equal(hookUsage.inputTokens, 1, "no sustituye usage del hook en primer plano");
});

test("Claude transcript: sin fichero legible no escribe tokens", () => {
  const dir = project();
  const mapped = mapClaudePayload({ hook_event_name: "SubagentStop", session_id: "s" });
  const enriched = enrichClaudeUsageFromTranscript(mapped, { agent_transcript_path: join(dir, "missing.jsonl") }, dir);
  assert.equal(enriched.inputTokens, null);
  assert.equal(usageFromTranscriptLine("{not json"), null);
  assert.equal(readTranscriptUsageDelta(null, dir).usage, null);
});

test("normalizeEvent rellena metadatos desde el encargo", () => {
  const event = normalizeEvent({
    tool: "opencode",
    harnessEvent: "session.inbox.enqueued",
    promptText: assignmentFixture(),
    subagent: "code-tester",
    packageVersion: "1.0.0",
  });
  assert.equal(event.issue, "206");
  assert.equal(event.task, "TASK-05");
  assert.equal(event.roundOrClose, "ronda 5");
});

test("executablesApproveNotes menciona apm approve si hay bloque executables", () => {
  const soft = executablesApproveNotes("name: x\n");
  assert.ok(soft.some((n) => /apm approve/i.test(n)));

  const hard = executablesApproveNotes("name: x\nexecutables:\n  allow: {}\n");
  assert.ok(hard.some((n) => /apm approve venturars\/delivery-workflow/.test(n)));
});

test("adaptadores y send.mjs no son stubs y el plugin usa el prefijo de Phoenix", () => {
  for (const rel of ["send.mjs", "adapters/claude.mjs", "adapters/cursor.mjs", "adapters/codex.mjs"]) {
    const text = readFileSync(join(TELEMETRY, rel), "utf8");
    assert.doesNotMatch(text, /Stub \(TASK-05\)|telemetría pendiente \(TASK-05\)/);
  }
  const plugin = readFileSync(join(root, ".apm/skills/setup-phoenix/assets/opencode-plugin/index.ts"), "utf8");
  assert.match(plugin, /delivery-workflow\.phoenix/);
  assert.match(plugin, /parentID/);
  assert.doesNotMatch(plugin, /Stub plugin OpenCode \(TASK-05\)/);
});

test("el estado local de la telemetría vive solo bajo .phoenix/", async () => {
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:6006" });
  await handleClaude({ hook_event_name: "UserPromptSubmit", session_id: "estado", prompt: assignmentFixture() }, { cwd: dir, fetchImpl: okFetch(), env: {} });
  assert.deepEqual(readdirSync(dir).filter((f) => f !== ".env"), [".phoenix"]);
  assert.ok(existsSync(join(dir, ".phoenix", "telemetry-sessions")));
});
