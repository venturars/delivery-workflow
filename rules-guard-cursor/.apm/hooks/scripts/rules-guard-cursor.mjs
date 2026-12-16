#!/usr/bin/env node
// Hooks de Cursor `preToolUse` y `beforeReadFile`: traduce la entrada a la llamada normalizada de las
// reglas, la evalúa con `evaluate` y responde en el formato de Cursor. `preToolUse` solo evalúa `Shell`:
// Cursor no documenta los campos de `tool_input` de las demás herramientas, así que pasan sin evaluarse.
// `beforeReadFile` documenta `file_path` y el rechazo con `permission: "deny"`, y llega como una llamada `Read`.
// Sin dependencias y sin estado. Si falla por un error propio, deja pasar la llamada y escribe el error por stderr.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { evaluate } from "./rules-guard.mjs";

/** Valor de `agent_type` de una llamada de subagente: Cursor no dice cuál es (R6 calla, R8 no coincide). */
const GENERIC_SUBAGENT = "subagent";

/** Primera carpeta de trabajo que trae la entrada. */
function workingDirectory(payload) {
  const roots = Array.isArray(payload.workspace_roots) ? payload.workspace_roots : [];
  return [payload.cwd, roots[0]].find((value) => typeof value === "string" && value);
}

/** Entrada de `beforeReadFile`: lleva `file_path` y ningún `tool_name`. El contenido del fichero no se lee. */
export function isReadFile(payload) {
  return Boolean(payload) && typeof payload === "object" && payload.hook_event_name === "beforeReadFile";
}

/** Traduce la entrada de un hook a la llamada normalizada, o null si no se evalúa. */
export function toCall(payload) {
  if (isReadFile(payload)) {
    if (typeof payload.file_path !== "string" || !payload.file_path) return null;
    const call = { tool_name: "Read", tool_input: { file_path: payload.file_path } };
    const cwd = workingDirectory(payload);
    if (cwd) call.cwd = cwd;
    return call;
  }
  if (!payload || typeof payload !== "object" || payload.tool_name !== "Shell") return null;
  const toolInput = payload.tool_input && typeof payload.tool_input === "object" ? payload.tool_input : {};
  if (typeof toolInput.command !== "string") return null;
  const cwd = workingDirectory(payload);
  const call = { tool_name: "Bash", tool_input: { command: toolInput.command } };
  if (cwd) call.cwd = cwd;
  if (typeof payload.parent_tool_call_id === "string" && payload.parent_tool_call_id) call.agent_type = GENERIC_SUBAGENT;
  return call;
}

/**
 * Respuesta de Cursor: rechazo con el motivo, o `allow` si es null. `beforeReadFile` solo admite
 * `permission` y `user_message`: una respuesta que no case con su esquema bloquea la lectura.
 */
export function respond(reason, readFile = false) {
  if (!reason) return { permission: "allow" };
  if (readFile) return { permission: "deny", user_message: reason };
  return { permission: "deny", user_message: reason, agent_message: reason };
}

async function main() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  const payload = JSON.parse(text);
  const call = toCall(payload);
  const reason = call ? await evaluate(call) : null;
  process.stdout.write(`${JSON.stringify(respond(reason, isReadFile(payload)))}\n`);
}

/** Ruta real, o la misma ruta si no se puede resolver. */
function real(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

if (process.argv[1] && real(fileURLToPath(import.meta.url)) === real(process.argv[1])) {
  main().catch((error) => {
    process.stderr.write(`rules-guard-cursor: error propio, la llamada pasa: ${error?.stack ?? error}\n`);
    process.stdout.write(`${JSON.stringify({ permission: "allow" })}\n`);
  });
}
