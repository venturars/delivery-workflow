import { realpathSync } from "node:fs";
import { dirname, join, relative, resolve, basename } from "node:path";
import { toplevel } from "../lib/git-context.mjs";

export const id = "R8";

const MESSAGE = (file) =>
  `R8 · \`code-developer\` no toca la documentación: \`${file}\` es de \`concept-developer\`. Esa documentación la cambia \`concept-developer\`: nómbrala al cerrar como desfasada.`;

/** Ruta real del fichero aunque aún no exista: resuelve el ancestro más cercano que sí existe (enlaces como /var → /private/var). */
function real(path) {
  const tail = [];
  let current = path;
  for (;;) {
    try {
      return join(realpathSync(current), ...tail);
    } catch {
      const parent = dirname(current);
      if (parent === current) return path;
      tail.unshift(basename(current));
      current = parent;
    }
  }
}

const ROOT_FILES = new Set(["README.md", "AGENTS.md", "CLAUDE.md"]);

export function check(call) {
  if (!["Edit", "MultiEdit", "Write"].includes(call.tool)) return null;
  if (String(call.agentType ?? "").split(":").pop() !== "code-developer") return null;
  const path = call.input.file_path;
  if (typeof path !== "string" || !path) return null;

  const root = real(toplevel(call.cwd) ?? call.cwd);
  const rel = relative(root, real(resolve(call.cwd, path))).split("\\").join("/");
  if (rel.startsWith("..")) return null;
  return ROOT_FILES.has(rel) || rel.startsWith("docs/") ? MESSAGE(rel) : null;
}
