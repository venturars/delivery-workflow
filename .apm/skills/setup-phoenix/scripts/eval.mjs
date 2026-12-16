#!/usr/bin/env node
// Evaluación: datasets (manuales o desde trazas), juez configurable y experimento en Phoenix local.
// Los ficheros de .phoenix/datasets/ son la fuente; con Phoenix arriba se sincronizan por su API REST.
// Solo módulos node:*. Phoenix corre sin autenticación en 127.0.0.1: las peticiones no llevan credenciales.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readEnvText, readProjectEnv, phoenixConfig } from "./telemetry/env.mjs";
import { maskSecrets } from "./telemetry/mask.mjs";
import { PhoenixSpansError, assertPhoenixUp, listSpans, selectTrace, spansToTraces } from "./phoenix-spans.mjs";

export class EvalPhoenixError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

export const DATASETS_DIR = join(".phoenix", "datasets");
export const JUDGE_BASE_URL_KEY = "PHOENIX_JUDGE_BASE_URL";
export const JUDGE_API_KEY_KEY = "PHOENIX_JUDGE_API_KEY";
export const JUDGE_MODEL_KEY = "PHOENIX_JUDGE_MODEL";
export const JUDGE_NAME = "delivery-workflow-judge";
export const DATASETS_API = "/v1/datasets";
export const DATASETS_UPLOAD_API = "/v1/datasets/upload";
export const EXPERIMENT_EVALUATIONS_API = "/v1/experiment_evaluations";
export const SPAN_ANNOTATIONS_API = "/v1/span_annotations";
export const PHOENIX_TIMEOUT_MS = 10000;

export const USAGE = [
  "Uso: eval.mjs <upsert-dataset|add-item|run> [opciones]",
  "  upsert-dataset  Crea o actualiza un dataset local y lo sincroniza con Phoenix si PHOENIX_COLLECTOR_ENDPOINT responde.",
  "  add-item        Añade un ítem (manual o desde una traza de Phoenix) y lo sincroniza con Phoenix si procede.",
  "  run             Ejecuta el juez configurable sobre el dataset y registra el experimento.",
  "Opciones comunes: --root RUTA  --name NOMBRE  --no-phoenix-sync",
  "add-item: --input TEXTO  --expected TEXTO  --actual TEXTO  --trace-id ID  --id ID",
  "run: --experiment NOMBRE  --judge-base-url URL  --judge-api-key CLAVE  --model NOMBRE  --ollama-host URL",
].join("\n");

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {
    command,
    root: null,
    name: null,
    input: null,
    expected: null,
    actual: null,
    traceId: null,
    id: null,
    experiment: null,
    judgeBaseUrl: null,
    judgeApiKey: null,
    ollamaHost: null,
    model: null,
    noPhoenixSync: false,
    description: null,
  };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const need = (flag) => {
      const value = rest[++i];
      if (value === undefined || value === "" || value.startsWith("--")) {
        throw new EvalPhoenixError(`${flag} necesita un valor.`, 2);
      }
      return value;
    };
    if (a === "--root") opts.root = need(a);
    else if (a === "--name") opts.name = need(a);
    else if (a === "--input") opts.input = need(a);
    else if (a === "--expected") opts.expected = need(a);
    else if (a === "--actual") opts.actual = need(a);
    else if (a === "--trace-id") opts.traceId = need(a);
    else if (a === "--id") opts.id = need(a);
    else if (a === "--experiment") opts.experiment = need(a);
    else if (a === "--judge-base-url") opts.judgeBaseUrl = need(a);
    else if (a === "--judge-api-key") opts.judgeApiKey = need(a);
    else if (a === "--ollama-host") opts.ollamaHost = need(a);
    else if (a === "--model") opts.model = need(a);
    else if (a === "--description") opts.description = need(a);
    else if (a === "--no-phoenix-sync") opts.noPhoenixSync = true;
    else throw new EvalPhoenixError(`Argumento desconocido: ${a}\n${USAGE}`, 2);
  }
  return opts;
}

function envValue(file, key) {
  return String(file[key] ?? process.env[key] ?? "").trim();
}

export function judgeModel(cwd = process.cwd()) {
  return envValue(readProjectEnv(cwd), JUDGE_MODEL_KEY);
}

/**
 * Configuración del juez. No hay valores por defecto: la persona elige
 * proveedor (base URL), credencial opcional y modelo en el entorno.
 */
export function judgeConfig(cwd = process.cwd()) {
  const file = readProjectEnv(cwd);
  return {
    model: envValue(file, JUDGE_MODEL_KEY),
    baseUrl: envValue(file, JUDGE_BASE_URL_KEY),
    apiKey: envValue(file, JUDGE_API_KEY_KEY),
  };
}

export function ensureJudgeConfig({ model, baseUrl }) {
  if (!model) {
    throw new EvalPhoenixError(
      `Falta ${JUDGE_MODEL_KEY} (o --model). Configura el modelo del juez; no hay valor por defecto.`,
      2,
    );
  }
  if (!baseUrl) {
    throw new EvalPhoenixError(
      `Falta ${JUDGE_BASE_URL_KEY} (o --judge-base-url). Indica el punto de acceso compatible con OpenAI del proveedor.`,
      2,
    );
  }
  return { model, baseUrl: baseUrl.replace(/\/$/, "") };
}

function safeFileName(name) {
  return String(name).replace(/[^A-Za-z0-9._-]+/g, "-");
}

export function datasetPath(root, name) {
  return join(root, DATASETS_DIR, `${safeFileName(name)}.json`);
}

export function experimentPath(root, name) {
  return join(root, DATASETS_DIR, "experiments", `${safeFileName(name)}.json`);
}

export function loadDataset(root, name) {
  const path = datasetPath(root, name);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

export function saveDataset(root, dataset) {
  const path = datasetPath(root, dataset.name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(dataset, null, 2)}\n`);
  return path;
}

export function upsertDatasetLocal({ root, name, description = null }) {
  if (!name) throw new EvalPhoenixError("Falta --name del dataset.", 2);
  const existing = loadDataset(root, name);
  const dataset = existing ?? {
    name,
    description: description ?? "",
    items: [],
    createdAt: new Date().toISOString(),
  };
  if (description != null) dataset.description = description;
  dataset.updatedAt = new Date().toISOString();
  const path = saveDataset(root, dataset);
  return { result: existing ? "updated" : "created", path, dataset };
}

export function addItemLocal({
  root,
  name,
  input,
  expected,
  actual = null,
  id = null,
  source = "manual",
  traceId = null,
  spanId = null,
}) {
  if (!name) throw new EvalPhoenixError("Falta --name del dataset.", 2);
  if (input == null || input === "") throw new EvalPhoenixError("Falta --input (o --trace-id).", 2);
  let dataset = loadDataset(root, name);
  if (!dataset) {
    dataset = upsertDatasetLocal({ root, name }).dataset;
  }
  const item = {
    id: id || `item-${dataset.items.length + 1}`,
    input: String(input),
    expected: expected == null ? "" : String(expected),
    actual: actual == null ? null : String(actual),
    source,
    traceId: traceId || null,
    spanId: spanId || null,
    createdAt: new Date().toISOString(),
  };
  const idx = dataset.items.findIndex((x) => x.id === item.id);
  if (idx >= 0) dataset.items[idx] = { ...dataset.items[idx], ...item };
  else dataset.items.push(item);
  dataset.updatedAt = new Date().toISOString();
  const path = saveDataset(root, dataset);
  return { result: idx >= 0 ? "updated" : "added", path, item, dataset };
}

/**
 * Petición JSON a la API REST de Phoenix. Sin cabecera de autenticación.
 * Un fallo de red lanza EvalPhoenixError; un HTTP no 2xx se devuelve con `ok: false`.
 */
export async function phoenixRequest(
  path,
  { host, method = "GET", body = null, query, fetchImpl = globalThis.fetch, timeoutMs = PHOENIX_TIMEOUT_MS } = {},
) {
  if (!host) throw new EvalPhoenixError("Falta PHOENIX_COLLECTOR_ENDPOINT.", 1);
  const base = host.replace(/\/+$/, "");
  const url = new URL(`${base}${path.startsWith("/") ? path : `/${path}`}`);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v == null || v === "") continue;
    url.searchParams.set(k, String(v));
  }
  let res;
  try {
    res = await fetchImpl(url.toString(), {
      method,
      headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new EvalPhoenixError(`Phoenix no responde en ${base}. Arranca el monitoreo con setup-phoenix apply. (${e.message})`, 1);
  }
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { ok: res.ok, status: res.status, body: parsed, url: url.toString() };
}

function textOf(value) {
  if (value == null || value === "") return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * Construye el caso (entrada y salida esperada) de una traza de Phoenix, leída con el mismo
 * lector de spans que /report-feedback. Toma el primer span con encargo y salida; sin él, el
 * primero con encargo; sin encargo, el nombre de la traza.
 */
export async function fetchTraceForItem(traceId, config, fetchImpl = globalThis.fetch) {
  const host = config?.host;
  if (!host) throw new EvalPhoenixError("Falta PHOENIX_COLLECTOR_ENDPOINT para leer la traza.", 1);
  let trace;
  try {
    await assertPhoenixUp({ host }, { fetchImpl });
    const { spans } = await listSpans({ host, traceId, limit: 1000, maxPages: 5, fetchImpl });
    trace = selectTrace(spansToTraces(spans), traceId);
  } catch (e) {
    if (e instanceof PhoenixSpansError) throw new EvalPhoenixError(e.message, e.code ?? 1);
    throw e;
  }
  const attr = (span, key) => textOf(span.attributes?.[key]);
  const both = trace.spans.find((s) => attr(s, "input.value") && attr(s, "output.value"));
  const withInput = both ?? trace.spans.find((s) => attr(s, "input.value"));
  const span = withInput ?? trace.spans.find((s) => !s.parent_id) ?? trace.spans[0];
  return {
    input: attr(span, "input.value") || trace.name || traceId,
    expected: attr(span, "output.value"),
    spanId: span?.context?.span_id ?? null,
    raw: trace,
  };
}

function datasetPayload(dataset, envText, action) {
  const items = dataset.items;
  const payload = {
    action,
    name: dataset.name,
    description: dataset.description || "",
    inputs: items.map((item) => ({ text: maskSecrets(item.input, envText) })),
    outputs: items.map((item) => ({ text: maskSecrets(item.expected ?? "", envText) })),
    metadata: items.map((item) => ({
      source: item.source,
      itemId: item.id,
      actual: item.actual ? maskSecrets(item.actual, envText) : "",
    })),
    example_ids: items.map((item) => item.id),
  };
  const spanIds = items.map((item) => item.spanId || null);
  if (spanIds.some(Boolean)) payload.span_ids = spanIds;
  return payload;
}

/**
 * Sincroniza el dataset local con Phoenix. Sin PHOENIX_COLLECTOR_ENDPOINT, con Phoenix caído o con un
 * rechazo, no lanza: devuelve `synced: false` con el motivo y el dataset sigue sirviendo en local.
 * El `id` de cada ítem local es el `id` del ejemplo en Phoenix.
 */
export async function syncDatasetToPhoenix({ root, name, fetchImpl = globalThis.fetch }) {
  const dataset = loadDataset(root, name);
  if (!dataset) {
    throw new EvalPhoenixError(`No existe el dataset local ${name}. Usa upsert-dataset.`, 1);
  }
  const config = phoenixConfig(root);
  if (!config.enabled) {
    return { synced: false, reason: "PHOENIX_COLLECTOR_ENDPOINT ausente", dataset: dataset.name, items: 0 };
  }
  if (!dataset.items.length) {
    return { synced: false, reason: "el dataset no tiene ítems", dataset: dataset.name, items: 0 };
  }
  const envText = readEnvText(root);
  try {
    await assertPhoenixUp({ host: config.host }, { fetchImpl });
    const listed = await phoenixRequest(DATASETS_API, { host: config.host, query: { name: dataset.name }, fetchImpl });
    if (!listed.ok) {
      return { synced: false, reason: `Phoenix rechazó la lista de datasets (HTTP ${listed.status})`, dataset: dataset.name, items: 0 };
    }
    const found = (Array.isArray(listed.body?.data) ? listed.body.data : []).find((d) => d.name === dataset.name);
    const posted = await phoenixRequest(DATASETS_UPLOAD_API, {
      host: config.host,
      method: "POST",
      query: { sync: "true" },
      body: datasetPayload(dataset, envText, found ? "update" : "create"),
      fetchImpl,
    });
    if (!posted.ok) {
      return { synced: false, reason: `Phoenix rechazó el dataset ${dataset.name} (HTTP ${posted.status})`, dataset: dataset.name, items: 0 };
    }
    return {
      synced: true,
      dataset: dataset.name,
      id: posted.body?.data?.dataset_id ?? found?.id ?? null,
      items: dataset.items.length,
    };
  } catch (e) {
    if (e instanceof EvalPhoenixError || e instanceof PhoenixSpansError) {
      return { synced: false, reason: e.message, dataset: dataset.name, items: 0 };
    }
    throw e;
  }
}

export function buildJudgePrompt({ input, expected, actual }) {
  return [
    "Eres un juez de evaluación. Responde SOLO un JSON con las claves score (número 0 a 1) y reason (texto breve en español).",
    "Criterio: ¿la salida actual cumple lo esperado respecto a la entrada?",
    `Entrada:\n${input}`,
    `Esperado:\n${expected || "(sin esperado explícito)"}`,
    `Actual:\n${actual || "(vacío)"}`,
  ].join("\n\n");
}

export function parseJudgeResponse(text) {
  const raw = String(text ?? "").trim();
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fence ? fence[1].trim() : raw;
  try {
    const j = JSON.parse(candidate);
    const score = Number(j.score);
    if (!Number.isFinite(score) || score < 0 || score > 1) {
      throw new Error("score fuera de rango");
    }
    return { score, reason: String(j.reason ?? "").trim() || "sin motivo" };
  } catch {
    return { score: 0, reason: `Respuesta del juez no parseable: ${raw.slice(0, 200)}` };
  }
}

export async function callJudge({ model, prompt, baseUrl, apiKey = "", fetchImpl = globalThis.fetch } = {}) {
  const config = ensureJudgeConfig({ model, baseUrl });
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  let res;
  try {
    res = await fetchImpl(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        messages: [
          { role: "system", content: "Responde solo JSON válido." },
          { role: "user", content: prompt },
        ],
      }),
    });
  } catch (e) {
    throw new EvalPhoenixError(`Fallo al llamar al juez en ${config.baseUrl}: ${e.message}`, 1);
  }
  if (!res.ok) {
    const t = await res.text();
    throw new EvalPhoenixError(`Juez HTTP ${res.status}: ${t.slice(0, 200)}`, 1);
  }
  const body = await res.json();
  const content = body.choices?.[0]?.message?.content ?? "";
  return parseJudgeResponse(content);
}

export function experimentContract({ name, model, datasetName, results }) {
  const scores = results.map((r) => r.score);
  const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  return {
    name,
    dataset: datasetName,
    model,
    itemCount: results.length,
    averageScore: Number(avg.toFixed(4)),
    results,
    createdAt: new Date().toISOString(),
  };
}

function saveExperiment(root, contract) {
  const path = experimentPath(root, contract.name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(contract, null, 2)}\n`);
  return path;
}

/**
 * Registra el experimento en Phoenix: sincroniza el dataset, crea el experimento sobre su última versión,
 * una ejecución por ítem y la puntuación del juez con su motivo como evaluación de la ejecución
 * (`result.score` y `result.explanation`). Si el ítem viene de una traza, la puntuación también
 * queda como anotación del span de origen. Nunca lanza por Phoenix: devuelve `{ synced: false, reason }`.
 */
export async function syncExperimentToPhoenix({ root, contract, judge, fetchImpl = globalThis.fetch }) {
  const config = phoenixConfig(root);
  if (!config.enabled) return { synced: false, reason: "PHOENIX_COLLECTOR_ENDPOINT ausente" };
  const reject = (what, res) => ({ synced: false, reason: `Phoenix rechazó ${what} (HTTP ${res.status})` });
  try {
    const dataset = await syncDatasetToPhoenix({ root, name: contract.dataset, fetchImpl });
    if (!dataset.synced) return { synced: false, reason: dataset.reason };

    const created = await phoenixRequest(`${DATASETS_API}/${encodeURIComponent(dataset.id)}/experiments`, {
      host: config.host,
      method: "POST",
      body: {
        name: contract.name,
        description: `Juez ${judge}`,
        metadata: { judgeModel: judge, source: "delivery-workflow" },
      },
      fetchImpl,
    });
    if (!created.ok) return reject(`el experimento ${contract.name}`, created);
    const experimentId = created.body?.data?.id;

    // Las ejecuciones se identifican con el id global (`node_id`) del ejemplo, no con el id del ítem.
    const examples = await phoenixRequest(`${DATASETS_API}/${encodeURIComponent(dataset.id)}/examples`, {
      host: config.host,
      fetchImpl,
    });
    if (!examples.ok) return reject(`la lista de ejemplos de ${contract.dataset}`, examples);
    const exampleNodeIds = new Map(
      (Array.isArray(examples.body?.data?.examples) ? examples.body.data.examples : []).map((x) => [x.id, x.node_id]),
    );

    let runs = 0;
    let annotated = 0;
    for (const r of contract.results) {
      const exampleId = exampleNodeIds.get(r.itemId);
      if (!exampleId) return { synced: false, reason: `Phoenix no tiene el ejemplo del ítem ${r.itemId}`, experimentId, runs };
      const run = await phoenixRequest(`/v1/experiments/${encodeURIComponent(experimentId)}/runs`, {
        host: config.host,
        method: "POST",
        body: {
          dataset_example_id: exampleId,
          output: { text: r.actual ?? "" },
          repetition_number: 1,
          start_time: r.startedAt,
          end_time: r.endedAt,
        },
        fetchImpl,
      });
      if (!run.ok) return { ...reject(`la ejecución del ítem ${r.itemId}`, run), experimentId, runs };
      runs += 1;

      const evaluation = await phoenixRequest(EXPERIMENT_EVALUATIONS_API, {
        host: config.host,
        method: "POST",
        body: {
          experiment_run_id: run.body?.data?.id,
          name: JUDGE_NAME,
          annotator_kind: "LLM",
          start_time: r.endedAt,
          end_time: r.endedAt,
          result: { score: r.score, explanation: r.reason },
          metadata: { judgeModel: judge, itemId: r.itemId },
        },
        fetchImpl,
      });
      if (!evaluation.ok) return { ...reject(`la puntuación del ítem ${r.itemId}`, evaluation), experimentId, runs };

      if (r.spanId) {
        const annotation = await phoenixRequest(SPAN_ANNOTATIONS_API, {
          host: config.host,
          method: "POST",
          query: { sync: "true" },
          body: {
            data: [
              {
                span_id: r.spanId,
                name: JUDGE_NAME,
                annotator_kind: "LLM",
                identifier: `${contract.name}:${r.itemId}`.slice(0, 255),
                result: { score: r.score, explanation: r.reason },
                metadata: { experiment: contract.name, dataset: contract.dataset, judgeModel: judge },
              },
            ],
          },
          fetchImpl,
        });
        if (annotation.ok) annotated += 1;
      }
    }
    return { synced: true, datasetId: dataset.id, experimentId, runs, spanAnnotations: annotated };
  } catch (e) {
    if (e instanceof EvalPhoenixError || e instanceof PhoenixSpansError) return { synced: false, reason: e.message };
    throw e;
  }
}

export async function runExperiment({
  root,
  name: datasetName,
  experiment,
  model = null,
  judgeBaseUrl = null,
  judgeApiKey = null,
  noPhoenixSync = false,
  fetchImpl = globalThis.fetch,
  actualResolver = null,
}) {
  if (!datasetName) throw new EvalPhoenixError("Falta --name del dataset.", 2);
  const dataset = loadDataset(root, datasetName);
  if (!dataset) throw new EvalPhoenixError(`No existe el dataset local ${datasetName}. Usa upsert-dataset.`, 1);
  if (!dataset.items.length) throw new EvalPhoenixError(`El dataset ${datasetName} no tiene ítems.`, 1);

  const config = judgeConfig(root);
  const judge = model || config.model;
  const baseUrl = judgeBaseUrl || config.baseUrl;
  const apiKey = judgeApiKey || config.apiKey;
  ensureJudgeConfig({ model: judge, baseUrl });

  const envText = readEnvText(root);
  const results = [];
  for (const item of dataset.items) {
    const actual =
      typeof actualResolver === "function"
        ? await actualResolver(item)
        : item.actual != null
          ? String(item.actual)
          : item.expected || "";
    const prompt = buildJudgePrompt({
      input: item.input,
      expected: item.expected,
      actual,
    });
    const startedAt = new Date().toISOString();
    const judged = await callJudge({ model: judge, prompt, baseUrl, apiKey, fetchImpl });
    const endedAt = new Date().toISOString();
    results.push({
      itemId: item.id,
      score: judged.score,
      reason: maskSecrets(judged.reason, envText),
      traceId: item.traceId,
      spanId: item.spanId ?? null,
      input: maskSecrets(item.input, envText),
      expected: maskSecrets(item.expected, envText),
      actual: maskSecrets(actual, envText),
      startedAt,
      endedAt,
    });
  }

  const expName = experiment || `exp-${datasetName}-${Date.now()}`;
  const contract = experimentContract({
    name: expName,
    model: judge,
    datasetName,
    results,
  });
  const path = saveExperiment(root, contract);

  const phoenix = noPhoenixSync
    ? { synced: false, reason: "--no-phoenix-sync" }
    : await syncExperimentToPhoenix({ root, contract, judge, fetchImpl });
  if (phoenix.synced) {
    contract.phoenix = { datasetId: phoenix.datasetId, experimentId: phoenix.experimentId };
    saveExperiment(root, contract);
  }

  return { experiment: contract, path, model: judge, phoenix };
}

async function resolveRoot(opts) {
  if (opts.root) return resolve(opts.root);
  return process.cwd();
}

export async function runCli(argv, deps = {}) {
  const opts = parseArgs(argv);
  if (!opts.command || !["upsert-dataset", "add-item", "run"].includes(opts.command)) {
    throw new EvalPhoenixError(USAGE, 2);
  }
  const root = await resolveRoot(opts);
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;

  if (opts.command === "upsert-dataset") {
    const local = upsertDatasetLocal({ root, name: opts.name, description: opts.description });
    const synced = opts.noPhoenixSync ? null : await syncDatasetToPhoenix({ root, name: opts.name, fetchImpl });
    return { ...local, synced };
  }

  if (opts.command === "add-item") {
    let input = opts.input;
    let expected = opts.expected;
    let actual = opts.actual;
    let source = "manual";
    let traceId = opts.traceId;
    let spanId = null;
    if (opts.traceId) {
      const config = phoenixConfig(root);
      const fromTrace = await fetchTraceForItem(opts.traceId, config, fetchImpl);
      input = input ?? fromTrace.input;
      expected = expected ?? fromTrace.expected;
      actual = actual ?? fromTrace.expected;
      spanId = fromTrace.spanId;
      source = "trace";
      traceId = opts.traceId;
    }
    const local = addItemLocal({
      root,
      name: opts.name,
      input,
      expected,
      actual,
      id: opts.id,
      source,
      traceId,
      spanId,
    });
    const synced = opts.noPhoenixSync ? null : await syncDatasetToPhoenix({ root, name: opts.name, fetchImpl });
    return { ...local, synced };
  }

  const judgeBaseUrl =
    opts.judgeBaseUrl ||
    (opts.ollamaHost ? `${opts.ollamaHost.replace(/\/$/, "")}/v1` : null);

  return runExperiment({
    root,
    name: opts.name,
    experiment: opts.experiment,
    model: opts.model,
    judgeBaseUrl,
    judgeApiKey: opts.judgeApiKey,
    noPhoenixSync: opts.noPhoenixSync,
    fetchImpl,
    actualResolver: deps.actualResolver,
  });
}

async function main() {
  try {
    const out = await runCli(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  } catch (e) {
    if (e instanceof EvalPhoenixError) {
      process.stderr.write(`${e.message}\n`);
      process.exit(e.code ?? 1);
    }
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
