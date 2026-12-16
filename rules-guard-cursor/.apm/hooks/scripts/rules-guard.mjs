#!/usr/bin/env node
// Hook PreToolUse de Claude Code: rechaza las llamadas que rompen las reglas del flujo.
// Sin dependencias y sin estado. Cada regla vive en `rules/` y devuelve null o el motivo del rechazo.
// Si el script falla por un error propio, deja pasar la llamada y escribe el error por stderr.
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseCommands } from "./lib/shell.mjs";

/** Reglas activas, en orden. Añadir una es añadir su fichero a esta lista. */
export const RULE_FILES = [
  "r1-force-push.mjs",
  "r2-no-verify.mjs",
  "r3-named-files.mjs",
  "r4-merge-by-person.mjs",
  "r5-env-file.mjs",
  "r6-empty-wait.mjs",
  "r7-encargo.mjs",
  "r8-docs-by-concept.mjs",
];

/** Llamada normalizada que reciben las reglas. */
export function normalize(input) {
  const toolInput = input.tool_input && typeof input.tool_input === "object" ? input.tool_input : {};
  return {
    tool: String(input.tool_name ?? ""),
    input: toolInput,
    agentType: typeof input.agent_type === "string" && input.agent_type ? input.agent_type : null,
    cwd: typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd(),
    commands: input.tool_name === "Bash" ? parseCommands(toolInput.command) : [],
  };
}

/** Devuelve el motivo del primer rechazo, o null si la llamada pasa. */
export async function evaluate(input, files = RULE_FILES, onError = (message) => process.stderr.write(`${message}\n`)) {
  const call = normalize(input);
  for (const file of files) {
    try {
      const rule = await import(pathToFileURL(fileURLToPath(new URL(`./rules/${file}`, import.meta.url))).href);
      const reason = rule.check(call);
      if (reason) return reason;
    } catch (error) {
      onError(`rules-guard: la regla ${file} falló y se ignora: ${error?.stack ?? error}`);
    }
  }
  return null;
}

async function main() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  const payload = JSON.parse(text);
  // Dentro de Cursor responde su propio hook: este, importado de `.claude/settings.json`, calla.
  if ((typeof payload?.cursor_version === "string" && payload.cursor_version) || process.env.CURSOR_VERSION) return;
  const reason = await evaluate(payload);
  if (reason) {
    process.stdout.write(
      `${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } })}\n`,
    );
  }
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
    process.stderr.write(`rules-guard: error propio, la llamada pasa: ${error?.stack ?? error}\n`);
  });
}
