// Uso de tokens desde transcripciones JSONL de Claude Code (lectura incremental por byte offset).
import { existsSync, mkdirSync, openSync, readSync, closeSync, fstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { parseAssignment } from "./assignment.mjs";

const OFFSET_DIR = ".phoenix/transcript-offsets";

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function usageFromAssistantMessage(usage) {
  if (!usage || typeof usage !== "object") return null;
  const input = num(usage.input_tokens ?? usage.inputTokens ?? usage.input);
  const output = num(usage.output_tokens ?? usage.outputTokens ?? usage.output);
  const cacheRead = num(usage.cache_read_input_tokens ?? usage.cacheReadInputTokens ?? usage.cache_read_tokens);
  const cacheWrite = num(
    usage.cache_creation_input_tokens ?? usage.cacheCreationInputTokens ?? usage.cache_write_tokens,
  );
  if (!input && !output && !cacheRead && !cacheWrite) return null;
  return {
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
  };
}

export function usageFromTranscriptLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let row;
  try {
    row = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const msg = row.message ?? row;
  if (!msg || msg.role !== "assistant") return null;
  return usageFromAssistantMessage(msg.usage);
}

export function sumUsage(parts) {
  const out = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 };
  let seen = false;
  for (const part of parts) {
    if (!part) continue;
    seen = true;
    out.inputTokens += num(part.inputTokens);
    out.outputTokens += num(part.outputTokens);
    out.cacheReadTokens += num(part.cacheReadTokens);
    out.cacheWriteTokens += num(part.cacheWriteTokens);
    out.totalTokens += num(part.totalTokens);
  }
  return seen ? out : null;
}

function offsetKey(transcriptPath) {
  return createHash("sha256").update(transcriptPath).digest("hex").slice(0, 32);
}

function offsetPath(transcriptPath, cwd) {
  return join(cwd, OFFSET_DIR, `${offsetKey(transcriptPath)}.json`);
}

function loadOffset(transcriptPath, cwd) {
  const path = offsetPath(transcriptPath, cwd);
  if (!existsSync(path)) return 0;
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    return typeof data.offset === "number" && data.offset >= 0 ? data.offset : 0;
  } catch {
    return 0;
  }
}

function saveOffset(transcriptPath, offset, cwd) {
  const dir = join(cwd, OFFSET_DIR);
  mkdirSync(dir, { recursive: true });
  const path = offsetPath(transcriptPath, cwd);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ path: transcriptPath, offset, updatedAt: Date.now() })}\n`, "utf8");
  renameSync(tmp, path);
}

/**
 * Lee solo bytes nuevos desde la última posición y suma usage de mensajes assistant completos.
 */
export function readTranscriptUsageDelta(transcriptPath, cwd = process.cwd()) {
  if (!transcriptPath || typeof transcriptPath !== "string" || !existsSync(transcriptPath)) {
    return { usage: null, newOffset: null };
  }

  let offset = loadOffset(transcriptPath, cwd);
  let fd;
  try {
    fd = openSync(transcriptPath, "r");
  } catch {
    return { usage: null, newOffset: null };
  }

  try {
    const size = fstatSync(fd).size;
    if (size < offset) offset = 0;
    const toRead = size - offset;
    if (toRead <= 0) return { usage: null, newOffset: offset };

    const buf = Buffer.alloc(toRead);
    readSync(fd, buf, 0, toRead, offset);

    let start = 0;
    if (offset > 0) {
      const prev = Buffer.alloc(1);
      readSync(fd, prev, 0, 1, offset - 1);
      if (prev[0] !== 0x0a) {
        const firstNl = buf.indexOf(0x0a);
        if (firstNl === -1) return { usage: null, newOffset: offset };
        start = firstNl + 1;
      }
    }

    let end = buf.length;
    const lastNl = buf.lastIndexOf(0x0a);
    if (lastNl !== -1 && lastNl < buf.length - 1) {
      end = lastNl + 1;
    } else if (lastNl === -1 && offset > 0) {
      return { usage: null, newOffset: offset };
    }

    const chunk = buf.subarray(start, end).toString("utf8");
    const lines = chunk.split("\n").filter((l) => l.length > 0);
    const parts = lines.map((line) => usageFromTranscriptLine(line));
    const usage = sumUsage(parts);
    const newOffset = offset + end;
    if (newOffset > offset) saveOffset(transcriptPath, newOffset, cwd);
    return { usage, newOffset };
  } catch {
    // Una transcripción ilegible no debe hacer fallar el hook: el span se envía sin uso.
    return { usage: null, newOffset: null };
  } finally {
    closeSync(fd);
  }
}

export function resolveClaudeTranscriptPath(payload = {}, harnessEvent = "") {
  const agentPath = typeof payload.agent_transcript_path === "string" && payload.agent_transcript_path ? payload.agent_transcript_path : null;
  const sessionPath = typeof payload.transcript_path === "string" && payload.transcript_path ? payload.transcript_path : null;
  // El uso de un subagente sale solo de su transcripción: sin ella no hay uso y el offset de la sesión no se toca.
  if (harnessEvent === "SubagentStop") return agentPath;
  return sessionPath ?? agentPath;
}
function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part === "string" ? part : part && typeof part.text === "string" ? part.text : ""))
    .join("\n");
}

/**
 * Lee el encargo (Issue/Huella/Ronda/Task) del primer mensaje de usuario de la transcripción del subagente.
 * Lee como mucho `maxBytes` desde el principio y devuelve solo las cuatro claves con formato válido, o null.
 * No toca los offsets de uso y nunca lanza.
 */
export function readTranscriptAssignment(transcriptPath, { maxBytes = 65536 } = {}) {
  if (!transcriptPath || typeof transcriptPath !== "string") return null;
  let fd;
  try {
    fd = openSync(transcriptPath, "r");
    const size = fstatSync(fd).size;
    const toRead = Math.min(size, maxBytes);
    if (toRead <= 0) return null;
    const buf = Buffer.alloc(toRead);
    const read = readSync(fd, buf, 0, toRead, 0);
    let end = read;
    if (size > maxBytes) {
      const lastNl = buf.subarray(0, read).lastIndexOf(0x0a);
      if (lastNl === -1) return null;
      end = lastNl + 1;
    }
    for (const line of buf.subarray(0, end).toString("utf8").split("\n")) {
      if (!line.trim()) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (row?.type !== "user" || row?.message?.role !== "user") continue;
      const parsed = parseAssignment(contentText(row.message.content));
      const { issue, huella, roundOrClose, task } = parsed;
      return issue || huella || roundOrClose || task ? { issue, huella, roundOrClose, task } : null;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* sin efecto */
      }
    }
  }
}
