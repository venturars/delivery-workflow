// Enmascarado de secretos antes de enviar o encolar (RF-07).

const OBVIOUS = [
  /\bghp_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bgho_[A-Za-z0-9_]{20,}\b/g,
  /\bghu_[A-Za-z0-9_]{20,}\b/g,
  /\bghs_[A-Za-z0-9_]{20,}\b/g,
  /\bghr_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk-[A-Za-z0-9]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._\-+=/]{20,}\b/gi,
];

const REDACTED = "[REDACTED]";

function parseEnvValues(envText) {
  const values = [];
  if (!envText) return values;
  for (const raw of envText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim().replace(/\s+#.*$/, "").trim();
    value = value.replace(/^(["'])(.*)\1$/, "$2");
    if (value.length >= 8) values.push(value);
  }
  return values;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Enmascara patrones obvios y valores del .env (longitud ≥ 8).
 * @param {unknown} value
 * @param {string|null} envText
 */
export function maskSecrets(value, envText = null) {
  if (value == null) return value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((v) => maskSecrets(v, envText));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = maskSecrets(v, envText);
    return out;
  }

  let text = String(value);
  for (const re of OBVIOUS) {
    text = text.replace(re, REDACTED);
  }
  const envValues = parseEnvValues(envText).sort((a, b) => b.length - a.length);
  for (const secret of envValues) {
    if (!secret || secret.length < 8) continue;
    text = text.split(secret).join(REDACTED);
    // También valores entre comillas escapadas de forma simple
    try {
      text = text.replace(new RegExp(escapeRegExp(secret), "g"), REDACTED);
    } catch {
      /* ignore */
    }
  }
  return text;
}
