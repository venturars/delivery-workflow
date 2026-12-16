// Codificador protobuf propio para ExportTraceServiceRequest (OTLP). Sin dependencias.
// Entrada: la petición en su forma JSON de OTLP. Tipos de valor: texto, booleano, entero de 64 bits,
// decimal y lista.

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LEN = 2;

const TRACE_ID_RE = /^[0-9a-fA-F]{32}$/;
const SPAN_ID_RE = /^[0-9a-fA-F]{16}$/;

export function varint(value) {
  let v = BigInt(value);
  if (v < 0n) throw new RangeError("varint sin signo: valor negativo");
  const out = [];
  while (v > 0x7fn) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}

export function tag(field, wire) {
  return varint((field << 3) | wire);
}

export function lengthDelimited(field, buf) {
  return Buffer.concat([tag(field, WIRE_LEN), varint(buf.length), buf]);
}

function stringField(field, text) {
  return lengthDelimited(field, Buffer.from(String(text), "utf8"));
}

function varintField(field, value) {
  return Buffer.concat([tag(field, WIRE_VARINT), varint(value)]);
}

function fixed64Field(field, value) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt.asUintN(64, BigInt(value)));
  return Buffer.concat([tag(field, WIRE_FIXED64), buf]);
}

function doubleField(field, value) {
  const buf = Buffer.alloc(8);
  buf.writeDoubleLE(value);
  return Buffer.concat([tag(field, WIRE_FIXED64), buf]);
}

function hexBytes(value, pattern, label) {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`${label} inválido: se esperan ${label === "traceId" ? 32 : 16} caracteres hexadecimales`);
  }
  return Buffer.from(value, "hex");
}

function anyValue(value) {
  if (value == null || typeof value !== "object") throw new Error("AnyValue inválido");
  if ("stringValue" in value) return stringField(1, value.stringValue);
  if ("boolValue" in value) return varintField(2, value.boolValue ? 1 : 0);
  if ("intValue" in value) return varintField(3, BigInt.asUintN(64, BigInt(value.intValue)));
  if ("doubleValue" in value) return doubleField(4, value.doubleValue);
  if ("arrayValue" in value) {
    const items = (value.arrayValue?.values ?? []).map((v) => lengthDelimited(1, anyValue(v)));
    return lengthDelimited(5, Buffer.concat(items));
  }
  throw new Error("AnyValue inválido: tipo no soportado");
}

function keyValue(kv) {
  return Buffer.concat([stringField(1, kv.key), lengthDelimited(2, anyValue(kv.value))]);
}

function keyValues(field, list) {
  return Buffer.concat((list ?? []).map((kv) => lengthDelimited(field, keyValue(kv))));
}

function status(st) {
  const parts = [];
  if (st?.message) parts.push(stringField(2, st.message));
  parts.push(varintField(3, st?.code ?? 0));
  return Buffer.concat(parts);
}

function span(s) {
  const parts = [
    lengthDelimited(1, hexBytes(s.traceId, TRACE_ID_RE, "traceId")),
    lengthDelimited(2, hexBytes(s.spanId, SPAN_ID_RE, "spanId")),
  ];
  if (s.parentSpanId) parts.push(lengthDelimited(4, hexBytes(s.parentSpanId, SPAN_ID_RE, "parentSpanId")));
  parts.push(
    stringField(5, s.name),
    varintField(6, s.kind ?? 1),
    fixed64Field(7, s.startTimeUnixNano),
    fixed64Field(8, s.endTimeUnixNano),
    keyValues(9, s.attributes),
    lengthDelimited(15, status(s.status)),
  );
  return Buffer.concat(parts);
}

function scopeSpans(ss) {
  const scope = Buffer.concat([stringField(1, ss.scope?.name ?? ""), stringField(2, ss.scope?.version ?? "")]);
  return Buffer.concat([lengthDelimited(1, scope), ...(ss.spans ?? []).map((s) => lengthDelimited(2, span(s)))]);
}

function resourceSpans(rs) {
  const resource = keyValues(1, rs.resource?.attributes);
  return Buffer.concat([lengthDelimited(1, resource), ...(rs.scopeSpans ?? []).map((ss) => lengthDelimited(2, scopeSpans(ss)))]);
}

/** Serializa la petición JSON de OTLP. Lanza un error si un identificador no es hexadecimal. */
export function encodeTraceRequest(request) {
  return Buffer.concat((request?.resourceSpans ?? []).map((rs) => lengthDelimited(1, resourceSpans(rs))));
}
