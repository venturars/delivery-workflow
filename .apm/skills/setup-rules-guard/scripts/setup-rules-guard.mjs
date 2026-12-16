#!/usr/bin/env node
// Instala, comprueba y quita el plugin de rules-guard de opencode en el proyecto.
// APM no despliega plugins ni hooks en `.opencode/`: la persona lo ejecuta una vez.
// Solo escribe dentro de `.opencode/plugins/delivery-workflow-rules-guard/`. Salida JSON por stdout.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export class SetupRulesGuardError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

const here = dirname(fileURLToPath(import.meta.url));
export const ASSETS_DIR = join(here, "..", "assets");
export const PLUGIN_TEMPLATE = join(ASSETS_DIR, "opencode-plugin", "index.ts");
export const RULES_DIR = join(ASSETS_DIR, "rules-guard");
export const PLUGIN_DIR = ".opencode/plugins/delivery-workflow-rules-guard";
export const MANIFEST = ".installed.json";

const hash = (buffer) => createHash("sha256").update(buffer).digest("hex");

/** Ficheros que `apply` deja, con su contenido: el plugin y la copia de las reglas. */
export function bundle() {
  const files = new Map([["index.ts", readFileSync(PLUGIN_TEMPLATE)]]);
  const walk = (rel) => {
    for (const entry of readdirSync(join(RULES_DIR, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path);
      else files.set(path, readFileSync(join(RULES_DIR, path)));
    }
  };
  walk("");
  return files;
}

function readManifest(dir) {
  try {
    const data = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8"));
    return data && typeof data === "object" && data.files && typeof data.files === "object" ? data.files : {};
  } catch {
    return {};
  }
}

/** Lee sin escribir: si el plugin está, si sus ficheros coinciden con la plantilla y cuáles se editaron a mano. */
export function detect(root) {
  const dir = join(root, PLUGIN_DIR);
  const manifest = readManifest(dir);
  const missing = [];
  const outdated = [];
  const edited = [];
  for (const [path, content] of bundle()) {
    const file = join(dir, path);
    if (!existsSync(file)) {
      missing.push(path);
      continue;
    }
    const current = hash(readFileSync(file));
    if (current === hash(content)) continue;
    outdated.push(path);
    // Sin registro de lo que escribió `apply`, un fichero distinto de la plantilla cuenta como editado.
    if (manifest[path] !== current) edited.push(path);
  }
  return {
    registered: existsSync(join(dir, "index.ts")) && existsSync(join(dir, "rules-guard.mjs")),
    upToDate: missing.length === 0 && outdated.length === 0,
    edited,
    missing,
    outdated,
    path: PLUGIN_DIR,
  };
}

/** Copia el plugin y las reglas. No pisa lo editado a mano: lo conserva y lo anota en `warnings`. */
export function apply(root) {
  const dir = join(root, PLUGIN_DIR);
  const state = detect(root);
  const previous = readManifest(dir);
  const written = [];
  const kept = [];
  const warnings = [];
  const files = {};
  for (const [path, content] of bundle()) {
    const file = join(dir, path);
    if (state.edited.includes(path)) {
      kept.push(path);
      warnings.push(`${PLUGIN_DIR}/${path} tiene cambios a mano: se conserva. Bórralo o ejecuta reset para recibir la plantilla.`);
      if (previous[path]) files[path] = previous[path];
      continue;
    }
    if (!existsSync(file) || hash(readFileSync(file)) !== hash(content)) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
      written.push(path);
    }
    files[path] = hash(content);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, MANIFEST), `${JSON.stringify({ files }, null, 2)}\n`);
  return { written, kept, warnings, path: PLUGIN_DIR };
}

/** Quita la carpeta del plugin. Sin plugin instalado no borra nada; en los dos casos avisa de que el ciclo no arranca. */
export function reset(root) {
  const dir = join(root, PLUGIN_DIR);
  const removed = existsSync(dir);
  if (removed) rmSync(dir, { recursive: true, force: true });
  const warnings = ["/delivery-workflow no arrancará el ciclo hasta volver a ejecutar apply."];
  return { removed, path: PLUGIN_DIR, warnings };
}

const USAGE = "Uso: setup-rules-guard.mjs <detect|apply|reset> [--root RUTA]";

export function main(argv) {
  const [order, ...rest] = argv;
  if (!["detect", "apply", "reset"].includes(order)) throw new SetupRulesGuardError(USAGE, 2);
  let root = process.cwd();
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--root" && rest[i + 1]) root = resolve(rest[++i]);
    else throw new SetupRulesGuardError(`Argumento no reconocido: ${rest[i]}. ${USAGE}`, 2);
  }
  try {
    const result = { detect, apply, reset }[order](root);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    if (error instanceof SetupRulesGuardError) throw error;
    throw new SetupRulesGuardError(`No se pudo ${order}: ${error.message}`, 5);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(error instanceof SetupRulesGuardError ? error.code : 1);
  }
}
