#!/usr/bin/env node
// Calcula la línea `Reglas:` de check-status: si el hook de reglas está registrado en la herramienta activa.
// Solo lee ficheros: no ejecuta `apm` ni el hook. Nunca lanza y sale siempre con 0.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SETUP_SCRIPT = fileURLToPath(new URL("../../setup-rules-guard/scripts/setup-rules-guard.mjs", import.meta.url));

// Fichero de hooks, evento y script que cuenta como registrado, por herramienta.
const FILE_TOOLS = {
  claude: { file: ".claude/settings.json", event: "PreToolUse", script: "rules-guard.mjs", nested: true },
  cursor: { file: ".cursor/hooks.json", event: "preToolUse", script: "rules-guard-cursor.mjs", nested: false },
  codex: { file: ".codex/hooks.json", event: "PreToolUse", script: "rules-guard-codex.mjs", nested: true },
};

function commandsOf(entries, nested) {
  if (!Array.isArray(entries)) return [];
  const items = nested ? entries.flatMap((entry) => (Array.isArray(entry?.hooks) ? entry.hooks : [])) : entries;
  return items.map((item) => item?.command).filter((command) => typeof command === "string");
}

function missingReason(tool, spec) {
  return (
    `faltan: ${spec.file} no registra el hook de reglas (${spec.script}). ` +
    `Ejecuta apm install --target ${tool}. Si APM aparcó el hook por la aprobación de ejecutables, ` +
    `ejecuta apm approve --pending, luego apm approve con el nombre que muestra y otro apm install.`
  );
}

async function opencodeLine(root) {
  if (!existsSync(SETUP_SCRIPT)) return "no se pudo comprobar: falta la skill setup-rules-guard.";
  let state;
  try {
    const { detect } = await import(pathToFileURL(SETUP_SCRIPT).href);
    state = detect(root);
  } catch (error) {
    return `no se pudo comprobar: detect de setup-rules-guard falló (${error.message}).`;
  }
  if (state?.registered !== true) {
    return "faltan: el plugin de reglas no está en .opencode/plugins/delivery-workflow-rules-guard/. Ejecuta /setup-rules-guard apply.";
  }
  if (state.upToDate === false) {
    return "activas. La copia de las reglas no está al día: conviene otro /setup-rules-guard apply.";
  }
  return "activas";
}

/** Texto de la línea `Reglas:` sin el prefijo. Nunca lanza. */
export async function rulesLine({ root, tool }) {
  try {
    if (!tool) {
      return "no se pudo comprobar: no se conoce la herramienta activa. Fija GIT_WORKFLOW_TOOL en el .env o en el entorno, con opencode, claude, cursor o codex.";
    }
    if (tool === "opencode") return await opencodeLine(root);
    const spec = FILE_TOOLS[tool];
    if (!spec) return `no se pudo comprobar: herramienta desconocida (${tool}).`;
    const file = join(root, spec.file);
    if (!existsSync(file)) return missingReason(tool, spec);
    let data;
    try {
      data = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return `no se pudo comprobar: ${spec.file} no es JSON válido.`;
    }
    const commands = commandsOf(data?.hooks?.[spec.event], spec.nested);
    if (!commands.some((command) => command.includes(spec.script))) return missingReason(tool, spec);
    if (tool === "codex") {
      return "activas. Codex además tiene que confiar en el proyecto; eso no se comprueba.";
    }
    return "activas";
  } catch (error) {
    return `no se pudo comprobar: ${error?.message ?? error}.`;
  }
}

async function main(argv) {
  let root = process.cwd();
  let tool = "";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root" && argv[i + 1]) root = resolve(argv[++i]);
    else if (argv[i] === "--tool") tool = argv[++i] ?? "";
  }
  process.stdout.write(`${await rulesLine({ root, tool })}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stdout.write(`no se pudo comprobar: ${error?.message ?? error}.\n`);
  });
}
