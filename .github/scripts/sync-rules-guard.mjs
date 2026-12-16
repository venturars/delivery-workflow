#!/usr/bin/env node
// Copia el script de reglas (`rules-guard.mjs`, `lib/`, `rules/`) de su fuente, el subpaquete de
// Claude Code, a cada sitio que lo necesita: APM despliega solo la carpeta `scripts/` que va junto
// al fichero de hooks de cada subpaquete, y la skill `setup-rules-guard` lleva su copia en `assets/`.
// Solo para quien mantiene el paquete.
//
// Uso: node .github/scripts/sync-rules-guard.mjs [--check] [--root RUTA]
//   sin opciones  escribe las copias y borra los ficheros que ya no están en la fuente
//   --check       no escribe: sale con 1 y lista cada copia ausente, desfasada o sobrante
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Carpeta fuente, relativa a la raíz del repositorio. */
export const SOURCE = "rules-guard-claude/.apm/hooks/scripts";

/** Carpetas de copia, relativas a la raíz. Cada una recibe `rules-guard.mjs`, `lib/` y `rules/`. */
export const COPIES = [
  "rules-guard-cursor/.apm/hooks/scripts",
  "rules-guard-codex/.apm/hooks/scripts",
  ".apm/skills/setup-rules-guard/assets/rules-guard",
];

/** Ficheros que se copian de la fuente, con rutas relativas a la carpeta y separador `/`. */
export function sourceFiles(root) {
  const base = join(root, SOURCE);
  const files = ["rules-guard.mjs"];
  for (const dir of ["lib", "rules"]) {
    for (const name of readdirSync(join(base, dir)).sort()) files.push(`${dir}/${name}`);
  }
  return files;
}

/** Ficheros de la copia que gestiona este script (el resto de `scripts/`, como los adaptadores, es propio). */
function managedFiles(dir) {
  const files = [];
  if (existsSync(join(dir, "rules-guard.mjs"))) files.push("rules-guard.mjs");
  for (const sub of ["lib", "rules"]) {
    if (existsSync(join(dir, sub))) for (const name of readdirSync(join(dir, sub))) files.push(`${sub}/${name}`);
  }
  return files;
}

/** Lista lo que difiere de la fuente. Con `write`, además lo corrige. */
export function sync(root, write) {
  const files = sourceFiles(root);
  const problems = [];
  for (const copy of COPIES) {
    const dir = join(root, copy);
    for (const file of files) {
      const from = join(root, SOURCE, file);
      const to = join(dir, file);
      if (!existsSync(to)) problems.push(`falta ${copy}/${file}`);
      else if (!readFileSync(from).equals(readFileSync(to))) problems.push(`difiere ${copy}/${file}`);
      else continue;
      if (write) {
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to);
      }
    }
    for (const file of managedFiles(dir)) {
      if (files.includes(file)) continue;
      problems.push(`sobra ${copy}/${file}`);
      if (write) rmSync(join(dir, file));
    }
  }
  return problems;
}

function main(argv) {
  const check = argv.includes("--check");
  const rootIndex = argv.indexOf("--root");
  const root = resolve(rootIndex >= 0 ? argv[rootIndex + 1] : join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
  const problems = sync(root, !check);
  for (const problem of problems) console.log(problem);
  if (check && problems.length) {
    console.error("Las copias del script de reglas están desfasadas: ejecuta node .github/scripts/sync-rules-guard.mjs");
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exit(main(process.argv.slice(2)));
}
