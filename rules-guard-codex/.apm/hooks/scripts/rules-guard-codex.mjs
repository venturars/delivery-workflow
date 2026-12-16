#!/usr/bin/env node
// Adaptador del hook PreToolUse de Codex: traduce la entrada a la llamada normalizada de las reglas
// (`evaluate` de rules-guard.mjs) y responde con el formato de Codex. Sin dependencias y sin estado.
// Si el adaptador falla por un error propio, deja pasar la llamada y escribe el error por stderr.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { evaluate } from "./rules-guard.mjs";

/** Cabeceras de `apply_patch` que nombran un fichero. */
const PATCH_HEADER = /^\*\*\* (?:Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/gm;

/** Rutas que nombra un parche de `apply_patch`, en orden y sin repetir. */
export function patchPaths(patch) {
  if (typeof patch !== "string") return [];
  const paths = [];
  for (const match of patch.matchAll(PATCH_HEADER)) if (!paths.includes(match[1])) paths.push(match[1]);
  return paths;
}

/** Traduce la entrada de Codex a la lista de llamadas normalizadas. Vacía si no se evalúa. */
export function toCalls(payload) {
  const toolInput = payload?.tool_input && typeof payload.tool_input === "object" ? payload.tool_input : {};
  let agentType;
  if (typeof payload.agent_type === "string" && payload.agent_type) agentType = payload.agent_type;
  else if (payload.agent_id) agentType = "subagent";
  const base = { ...(agentType ? { agent_type: agentType } : {}), ...(typeof payload.cwd === "string" && payload.cwd ? { cwd: payload.cwd } : {}) };

  switch (payload.tool_name) {
    case "Bash":
      return [{ ...base, tool_name: "Bash", tool_input: { command: toolInput.command } }];
    case "apply_patch":
      return patchPaths(toolInput.command).map((file) => ({ ...base, tool_name: "Edit", tool_input: { file_path: file } }));
    case "spawn_agent": {
      const items = Array.isArray(toolInput.items)
        ? toolInput.items.filter((item) => typeof item?.text === "string").map((item) => item.text).join("\n")
        : "";
      const prompt = typeof toolInput.message === "string" ? toolInput.message : items;
      return [{ ...base, tool_name: "Agent", tool_input: { subagent_type: toolInput.agent_type, prompt } }];
    }
    default:
      return [];
  }
}

/** Respuesta de rechazo en el formato de Codex. */
export function respond(reason) {
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
}

/** Devuelve el motivo del primer rechazo, o null si la llamada pasa. */
export async function check(payload, onError) {
  for (const call of toCalls(payload)) {
    const reason = await evaluate(call, undefined, onError);
    if (reason) return reason;
  }
  return null;
}

async function main() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  const payload = JSON.parse(text);
  if (!payload || typeof payload !== "object" || typeof payload.tool_name !== "string") return;
  const reason = await check(payload);
  if (reason) process.stdout.write(`${JSON.stringify(respond(reason))}\n`);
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
    process.stderr.write(`rules-guard-codex: error propio, la llamada pasa: ${error?.stack ?? error}\n`);
  });
}
