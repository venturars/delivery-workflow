#!/usr/bin/env node
// Calcula la línea `RAG:` de check-status: al día, cuántos documentos del proyecto esperan un
// reindexado o qué servicio no responde. La lista y el resumen son los de setup-docs-rag (la misma
// vigilancia que reindex) y Qdrant y Ollama se comprueban con la misma sonda, sin arrancar nada.
// Nunca lanza: siempre escribe una línea y sale con 0.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { INVENTORY_FILE, RAG_DIR, probeServices, projectDocFiles, projectSummary } from "../../setup-docs-rag/scripts/setup-docs-rag.mjs";

// Documentos del proyecto que esperan un reindexado: los cambiados o borrados respecto al
// inventario (projectSummary) más los nuevos que el inventario no conoce. Sin paquete `project`
// indexado (--no-project) no hay pendientes: no hay nada de él que vigilar.
export function pendingDocs(root, docFiles, inv) {
  const summary = projectSummary(root, docFiles, inv);
  if (!summary) return 0;
  const entry = Object.values(inv?.packages ?? {}).find((p) => p && p.ecosystem === "project" && p.status === "indexed");
  const added = entry ? docFiles.filter((rel) => !(rel in (entry.files ?? {}))).length : 0;
  return summary.changed + added;
}

// El cálculo de la línea, separado de la sonda para probarlo con dobles: con lo que falta si
// Qdrant u Ollama no responden, con los pendientes si responden, o al día.
export function ragLineValue({ pending, services }) {
  const apagados = [!services.qdrant.ok && services.qdrant.detail, !services.ollama.ok && services.ollama.detail].filter(Boolean);
  if (apagados.length) return `apagado (${apagados.join(" ")})`;
  return pending ? `${pending} documento${pending === 1 ? "" : "s"} sin reindexar` : "al día";
}

/** Texto de la línea `RAG:` sin el prefijo. Nunca lanza. */
export async function ragLine({ root, run, fetchImpl }) {
  try {
    let inv;
    try {
      inv = JSON.parse(readFileSync(join(root, RAG_DIR, INVENTORY_FILE), "utf8"));
    } catch {
      return `no se pudo comprobar: falta ${RAG_DIR}/${INVENTORY_FILE} o no es un JSON válido.`;
    }
    const docFiles = projectDocFiles(root);
    const pending = pendingDocs(root, docFiles, inv);
    const services = await probeServices(run, fetchImpl);
    return ragLineValue({ pending, services });
  } catch (error) {
    return `no se pudo comprobar: ${error?.message ?? error}.`;
  }
}

async function main(argv) {
  let root = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root" && argv[i + 1]) root = resolve(argv[++i]);
  }
  process.stdout.write(`${await ragLine({ root })}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stdout.write(`no se pudo comprobar: ${error?.message ?? error}.\n`);
  });
}
