import { basename, gitCall } from "../lib/shell.mjs";

export const id = "R5";

const MESSAGE =
  "R5 · El `.env` no se lee ni se sube: guarda el token y las claves. Los scripts leen el token solos. Nombra el fichero, nunca el valor.";

const READERS = new Set([
  "cat", "head", "tail", "less", "more", "grep", "egrep", "fgrep", "rg", "bat", "source", ".",
  "sed", "awk", "cut", "sort", "nl", "tac", "xxd", "od", "strings", "base64", "diff", "cp", "mv", "scp",
]);

// Solo el fichero que se llama exactamente `.env`, en cualquier carpeta: `.env.example` y parecidos se leen.
const isEnv = (path) => typeof path === "string" && basename(path) === ".env";

export function check(call) {
  if (["Read", "Edit", "MultiEdit", "Write"].includes(call.tool) && isEnv(call.input.file_path)) return MESSAGE;
  // Grep lleva el fichero en `path`: buscar dentro del `.env` también lo lee.
  if (call.tool === "Grep" && isEnv(call.input.path)) return MESSAGE;
  for (const { argv } of call.commands) {
    if (READERS.has(basename(argv[0])) && argv.slice(1).some(isEnv)) return MESSAGE;
    const git = gitCall(argv);
    if (git?.sub === "add" && git.args.some(isEnv)) return MESSAGE;
  }
  return null;
}
