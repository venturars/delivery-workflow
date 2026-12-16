import { basename } from "../lib/shell.mjs";

export const id = "R6";

const MESSAGE =
  "R6 · El orquestador no espera con órdenes vacías: `sleep`, `true` y `:` no hacen nada útil mientras corre un subagente. Cierra el turno y espera el aviso del subagente.";

// `sleep` con cualquier argumento; `true` y `:` solos. `echo` siempre pasa.
const isEmpty = ({ argv, redirect }) => {
  if (redirect) return false;
  const name = basename(argv[0]);
  return name === "sleep" || ((name === "true" || name === ":") && argv.length === 1);
};

// Solo en el chat principal (sin agent_type) y solo si la orden entera es una de estas.
export function check(call) {
  if (call.tool !== "Bash" || call.agentType || !call.commands.length) return null;
  return call.commands.every(isEmpty) ? MESSAGE : null;
}
