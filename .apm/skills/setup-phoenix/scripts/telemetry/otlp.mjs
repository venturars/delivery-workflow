// Construcción de la petición OTLP para Phoenix y envío a {PHOENIX_COLLECTOR_ENDPOINT}/v1/traces.
// Spans completos e inmutables. No se reenvían `raw`, `promptText` sin mapear ni secretos.

import { randomBytes } from "node:crypto";

import { maskSecrets } from "./mask.mjs";
import { encodeTraceRequest } from "./protobuf.mjs";

export const DEFAULT_TIMEOUT_MS = 2000;
export const PHOENIX_PROJECT = "delivery-workflow";
export const SCOPE_NAME = "delivery-workflow.setup-phoenix";

function hexId(bytes) {
  return randomBytes(bytes).toString("hex");
}

function nowNano() {
  return BigInt(Date.now()) * 1_000_000n;
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nanoString(value) {
  if (value == null) return null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value)).toString();
  if (typeof value === "string" && /^-?\d+$/.test(value)) return value;
  return null;
}

function nanoFromEpochMs(value) {
  const n = finiteNumber(value);
  return n == null ? null : (BigInt(Math.trunc(n)) * 1_000_000n).toString();
}

function nanoFromIso(value) {
  if (value == null) return null;
  if (typeof value === "number") return nanoFromEpochMs(value);
  const s = String(value);
  if (/^-?\d+$/.test(s)) return nanoFromEpochMs(Number(s));
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? nanoFromEpochMs(ms) : null;
}

function pickNano(...values) {
  for (const v of values) {
    const direct = nanoString(v);
    if (direct != null) return direct;
    const iso = nanoFromIso(v);
    if (iso != null) return iso;
  }
  return null;
}

function scalarArray(values) {
  return values
    .filter((v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")
    .map((v) => (typeof v === "number" ? { doubleValue: v } : typeof v === "boolean" ? { boolValue: v } : { stringValue: v }));
}

function attr(key, value) {
  if (value == null) return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    return Number.isInteger(value) ? { key, value: { intValue: String(value) } } : { key, value: { doubleValue: value } };
  }
  if (typeof value === "bigint") return { key, value: { intValue: value.toString() } };
  if (typeof value === "boolean") return { key, value: { boolValue: value } };
  if (Array.isArray(value)) {
    const values = scalarArray(value.map((v) => maskSecrets(v)));
    return values.length ? { key, value: { arrayValue: { values } } } : null;
  }
  return { key, value: { stringValue: String(maskSecrets(value)) } };
}

function attrs(map) {
  return Object.entries(map)
    .map(([k, v]) => attr(k, v))
    .filter(Boolean);
}


function textValue(value) {
  if (value == null) return undefined;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

// "ronda 2" → "2"; "cierre" se conserva.
function roundValue(value) {
  if (value == null) return undefined;
  return String(value).replace(/^ronda\s+/i, "");
}

/**
 * Construye la petición OTLP en su forma JSON (ExportTraceServiceRequest).
 * `traceId`, `spanId`, `parentSpanId`, `startTimeUnixNano` y `endTimeUnixNano` son estables si se pasan.
 */
export function buildOtlpExport(
  event,
  { traceId, spanId, parentSpanId, startTimeUnixNano, endTimeUnixNano } = {},
) {
  const safe = maskSecrets(event ?? {});

  const tid = traceId ?? safe.traceId ?? hexId(16);
  const sid = spanId ?? safe.spanId ?? hexId(8);
  const pid = parentSpanId ?? safe.parentSpanId ?? null;

  const explicitStart = pickNano(
    startTimeUnixNano,
    safe.startTimeUnixNano,
    safe.startTimeUnixNanoString,
    safe.started,
    safe.startTimeMs,
    safe.startTime,
    safe.startedAt,
  );
  const durationMs = typeof safe.durationMs === "number" && Number.isFinite(safe.durationMs) && safe.durationMs >= 0 ? safe.durationMs : null;
  const end =
    pickNano(endTimeUnixNano, safe.endTimeUnixNano, safe.endTimeUnixNanoString, safe.endTimeMs, safe.endTime, safe.endedAt) ??
    (explicitStart && durationMs !== null ? (BigInt(explicitStart) + BigInt(Math.round(durationMs)) * 1_000_000n).toString() : null) ??
    pickNano(safe.eventCreated, safe.created) ??
    nowNano().toString();
  // Sin inicio explícito, la duración lo fija hacia atrás desde el final.
  const start =
    explicitStart ??
    (durationMs !== null ? (BigInt(end) - BigInt(Math.round(durationMs)) * 1_000_000n).toString() : null) ??
    pickNano(safe.eventCreated, safe.created) ??
    end;

  const nameParts = [safe.tool, safe.harnessEvent || safe.subagent || "event"].filter(Boolean);
  const spanName = safe.name ?? nameParts.join("/");
  const sessionId = safe.rootSessionId ?? safe.sessionId ?? safe.sessionID ?? null;
  const model = safe.model ?? safe.modelName ?? null;
  const input = textValue(safe.input ?? safe.inputText ?? safe.promptText);
  const output = textValue(safe.output ?? safe.outputText);

  const values = {
    "openinference.span.kind": "AGENT",
    "session.id": sessionId ?? undefined,
    "gen_ai.request.model": model ?? undefined,
    "gen_ai.usage.input_tokens": finiteNumber(safe.inputTokens) ?? undefined,
    "gen_ai.usage.output_tokens": finiteNumber(safe.outputTokens) ?? undefined,
    "input.value": input,
    "output.value": output,
    "metadata.tool": safe.tool ?? undefined,
    "metadata.issue": safe.issue ?? undefined,
    "metadata.huella": safe.huella ?? undefined,
    "metadata.round": roundValue(safe.roundOrClose),
    "metadata.task": safe.task ?? undefined,
    "metadata.subagent": safe.subagent ?? undefined,
    "metadata.package_version": safe.packageVersion ?? undefined,
    "metadata.harness_event": safe.harnessEvent ?? undefined,
    "metadata.duration_ms": durationMs ?? undefined,
  };

  const span = {
    traceId: tid,
    spanId: sid,
    name: spanName || "event",
    kind: 1,
    startTimeUnixNano: String(start),
    endTimeUnixNano: String(end),
    attributes: attrs(values),
    status: safe.error ? { code: 2, message: String(safe.error) } : { code: 1 },
  };
  if (pid) span.parentSpanId = pid;

  return {
    resourceSpans: [
      {
        resource: {
          attributes: attrs({
            "service.name": PHOENIX_PROJECT,
            "service.version": safe.packageVersion ?? "unknown",
          }),
        },
        scopeSpans: [{ scope: { name: SCOPE_NAME, version: "1" }, spans: [span] }],
      },
    ],
  };
}

export function otlpEndpoint(host) {
  const base = String(host).replace(/\/+$/, "");
  return `${base}/v1/traces`;
}

/**
 * POST OTLP/HTTP protobuf. `body` es la petición JSON y se codifica aquí.
 * Un identificador inválido devuelve `invalid: true` sin hacer la petición. `fetchImpl` es inyectable.
 */
export async function postOtlp({ host, body, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = globalThis.fetch }) {
  if (typeof fetchImpl !== "function") return { ok: false, status: 0, error: "fetch no disponible" };
  let payload;
  try {
    payload = encodeTraceRequest(typeof body === "string" ? JSON.parse(body) : body);
  } catch (e) {
    return { ok: false, status: 0, invalid: true, error: String(e?.message ?? e) };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(otlpEndpoint(host), {
      method: "POST",
      headers: { "Content-Type": "application/x-protobuf", "x-project-name": PHOENIX_PROJECT },
      body: payload,
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    return { ok: true, status: res.status };
  } catch (e) {
    return { ok: false, status: 0, error: String(e?.message ?? e) };
  } finally {
    clearTimeout(timer);
  }
}
