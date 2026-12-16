// Lector de spans de Phoenix local (API REST). Lo comparten `report-feedback` y `eval`:
// esta copia y la de `report-feedback/scripts/` son idénticas (las compara un test).
// Solo módulos node:*. La petición no lleva cabecera de autenticación: Phoenix corre sin ella en 127.0.0.1.

export const PHOENIX_PROJECT = "delivery-workflow";
export const HEALTH_PATH = "/healthz";
export const SPANS_PATH = `/v1/projects/${PHOENIX_PROJECT}/spans`;
export const MAX_SPANS_PER_PAGE = 1000;
export const DEFAULT_TIMEOUT_MS = 10000;

export class PhoenixSpansError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.name = "PhoenixSpansError";
    this.code = code;
  }
}

/**
 * GET a Phoenix local. `query` admite valores escalares y listas (un parámetro repetido por elemento).
 * @returns {{ ok: boolean, status: number, body: any, url: string }}
 */
export async function phoenixFetch(path, { host, query, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!host) throw new PhoenixSpansError("Falta PHOENIX_COLLECTOR_ENDPOINT.", 1);
  const base = host.replace(/\/+$/, "");
  const url = new URL(`${base}${path.startsWith("/") ? path : `/${path}`}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item == null || item === "") continue;
      url.searchParams.append(key, String(item));
    }
  }
  let res;
  try {
    res = await fetchImpl(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new PhoenixSpansError(
      `Phoenix no responde en ${base}. Arranca el monitoreo con setup-phoenix apply o comprueba PHOENIX_COLLECTOR_ENDPOINT. (${e.message})`,
      1,
    );
  }
  const text = await res.text();
  let body = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* cuerpo de texto (por ejemplo, el de /healthz) */
  }
  return { ok: res.ok, status: res.status, body, url: url.toString() };
}

/**
 * Falla claro si Phoenix no está arriba. No se inventa nada con Phoenix caído.
 */
export async function assertPhoenixUp(config, { fetchImpl = globalThis.fetch } = {}) {
  const health = await phoenixFetch(HEALTH_PATH, { ...config, fetchImpl });
  if (health.ok) return { endpoint: "healthz", status: health.status };
  throw new PhoenixSpansError(
    `Phoenix no está arriba o rechaza la API (HTTP ${health.status}). Arranca con setup-phoenix apply y revisa PHOENIX_COLLECTOR_ENDPOINT.`,
    1,
  );
}

/**
 * Lista spans del proyecto, de los más recientes a los más antiguos.
 * `traceId` (uno o varios) filtra en el servidor. Sigue `next_cursor` hasta `maxPages` páginas.
 * @returns {{ spans: object[], nextCursor: string|null }}
 */
export async function listSpans({
  host,
  limit = 100,
  cursor = null,
  traceId = null,
  maxPages = 1,
  fetchImpl = globalThis.fetch,
} = {}) {
  const spans = [];
  let next = cursor;
  for (let page = 0; page < maxPages; page += 1) {
    const res = await phoenixFetch(SPANS_PATH, {
      host,
      fetchImpl,
      query: { limit: Math.min(limit, MAX_SPANS_PER_PAGE), cursor: next, trace_id: traceId },
    });
    if (res.status === 404) {
      throw new PhoenixSpansError(
        `Phoenix no tiene el proyecto ${PHOENIX_PROJECT}. Ejecuta un ciclo con el monitoreo activo antes de pedir spans.`,
        1,
      );
    }
    if (!res.ok) {
      throw new PhoenixSpansError(`Phoenix rechazó la lectura de spans (HTTP ${res.status}).`, 1);
    }
    spans.push(...(Array.isArray(res.body?.data) ? res.body.data : []));
    next = res.body?.next_cursor ?? null;
    if (!next) break;
  }
  return { spans, nextCursor: next };
}

const META_KEYS = {
  tool: "metadata.tool",
  issue: "metadata.issue",
  huella: "metadata.huella",
  round: "metadata.round",
  task: "metadata.task",
  subagent: "metadata.subagent",
  packageVersion: "metadata.package_version",
  harnessEvent: "metadata.harness_event",
  durationMs: "metadata.duration_ms",
};

function present(value) {
  return value != null && value !== "";
}

function startOf(span) {
  return String(span?.start_time ?? "");
}

/**
 * Agrupa spans por traza. Cada traza lleva sus spans (de más antiguo a más reciente) y sus metadatos:
 * por cada clave manda el valor del span más reciente que la trae.
 * Las trazas salen de la más reciente a la más antigua.
 */
export function spansToTraces(spans) {
  const byTrace = new Map();
  for (const span of Array.isArray(spans) ? spans : []) {
    const id = span?.context?.trace_id;
    if (!id) continue;
    if (!byTrace.has(id)) byTrace.set(id, []);
    byTrace.get(id).push(span);
  }
  const traces = [];
  for (const [id, group] of byTrace) {
    const ordered = [...group].sort((a, b) => startOf(a).localeCompare(startOf(b)));
    const metadata = {};
    for (const span of ordered) {
      const attrs = span.attributes ?? {};
      for (const [field, key] of Object.entries(META_KEYS)) {
        if (present(attrs[key])) metadata[field] = attrs[key];
      }
      const model = attrs["gen_ai.request.model"] ?? attrs["llm.model_name"];
      if (present(model)) metadata.model = model;
      const sessionId = attrs["session.id"];
      if (present(sessionId)) metadata.sessionId = sessionId;
    }
    const root = ordered.find((s) => !s.parent_id) ?? ordered[0];
    traces.push({
      id,
      traceId: id,
      name: root?.name ?? null,
      startTime: startOf(ordered[0]) || null,
      lastTime: startOf(ordered[ordered.length - 1]) || null,
      metadata,
      spans: ordered,
    });
  }
  return traces.sort((a, b) => String(b.lastTime ?? "").localeCompare(String(a.lastTime ?? "")));
}

/**
 * Elige la traza por id o, sin id, la más reciente.
 */
export function selectTrace(traces, traceId = null) {
  const list = Array.isArray(traces) ? traces : [];
  if (traceId) {
    const found = list.find((t) => t?.id === traceId || t?.traceId === traceId);
    if (!found) throw new PhoenixSpansError(`No hay traza con id ${traceId} en Phoenix local.`, 1);
    return found;
  }
  if (list.length === 0) {
    throw new PhoenixSpansError(
      "Phoenix responde pero no hay spans. Ejecuta un ciclo con PHOENIX_COLLECTOR_ENDPOINT activo antes de pedir spans.",
      1,
    );
  }
  return list[0];
}
