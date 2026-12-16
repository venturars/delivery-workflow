// Decodificador mínimo de ExportTraceServiceRequest para los tests: lee los bytes protobuf que envía
// el emisor y devuelve los spans con sus atributos como objeto. Independiente del codificador del paquete.

function readVarint(buf, pos) {
  let result = 0n;
  let shift = 0n;
  for (;;) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [result, pos];
    shift += 7n;
  }
}

function fields(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    let key;
    [key, pos] = readVarint(buf, pos);
    const field = Number(key >> 3n);
    const wire = Number(key & 7n);
    if (wire === 0) {
      let value;
      [value, pos] = readVarint(buf, pos);
      out.push({ field, wire, value });
    } else if (wire === 1) {
      out.push({ field, wire, value: buf.subarray(pos, pos + 8) });
      pos += 8;
    } else if (wire === 2) {
      let len;
      [len, pos] = readVarint(buf, pos);
      out.push({ field, wire, value: buf.subarray(pos, pos + Number(len)) });
      pos += Number(len);
    } else {
      throw new Error(`tipo de cable no soportado: ${wire}`);
    }
  }
  return out;
}

const all = (list, field) => list.filter((f) => f.field === field).map((f) => f.value);
const first = (list, field) => all(list, field)[0];
const text = (buf) => (buf === undefined ? undefined : buf.toString("utf8"));

function anyValue(buf) {
  const [f] = fields(buf);
  if (f.field === 1) return f.value.toString("utf8");
  if (f.field === 2) return f.value === 1n;
  if (f.field === 3) {
    const n = BigInt.asIntN(64, f.value);
    return Number.isSafeInteger(Number(n)) ? Number(n) : n;
  }
  if (f.field === 4) return f.value.readDoubleLE(0);
  if (f.field === 5) return all(fields(f.value), 1).map(anyValue);
  throw new Error(`AnyValue desconocido: ${f.field}`);
}

function keyValues(list, field) {
  const out = {};
  for (const raw of all(list, field)) {
    const kv = fields(raw);
    out[text(first(kv, 1))] = anyValue(first(kv, 2));
  }
  return out;
}

function span(buf) {
  const f = fields(buf);
  const status = fields(first(f, 15) ?? Buffer.alloc(0));
  return {
    traceId: first(f, 1).toString("hex"),
    spanId: first(f, 2).toString("hex"),
    parentSpanId: first(f, 4)?.toString("hex") ?? null,
    name: text(first(f, 5)),
    kind: Number(first(f, 6) ?? 0n),
    startTimeUnixNano: first(f, 7).readBigUInt64LE(0).toString(),
    endTimeUnixNano: first(f, 8).readBigUInt64LE(0).toString(),
    attributes: keyValues(f, 9),
    status: { code: Number(first(status, 3) ?? 0n), message: text(first(status, 2)) ?? null },
  };
}

export function decodeTraceRequest(bytes) {
  const request = fields(Buffer.from(bytes));
  return all(request, 1).map((rsBuf) => {
    const rs = fields(rsBuf);
    const resource = fields(first(rs, 1) ?? Buffer.alloc(0));
    return {
      resource: keyValues(resource, 1),
      scopes: all(rs, 2).map((ssBuf) => {
        const ss = fields(ssBuf);
        const scope = fields(first(ss, 1) ?? Buffer.alloc(0));
        return { name: text(first(scope, 1)), version: text(first(scope, 2)), spans: all(ss, 2).map(span) };
      }),
    };
  });
}

// Primer span de la primera petición decodificada.
export function firstSpan(bytes) {
  return decodeTraceRequest(bytes)[0].scopes[0].spans[0];
}
