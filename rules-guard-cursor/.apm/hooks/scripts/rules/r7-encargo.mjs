export const id = "R7";

// Patrón de «Formato del encargo» en .apm/skills/delivery-workflow/SKILL.md.
const BLOCK = [
  ["Issue", /^Issue:\s+([1-9][0-9]*)\s*$/],
  ["Huella", /^Huella:\s+([0-9a-f]+)\s*$/],
  ["Ronda", /^Ronda:\s+(0|[1-7]|cierre)\s*$/],
  ["Task", /^Task:\s+((?:TASK-[0-9]{2}(?:\s+TASK-[0-9]{2})*)|-)\s*$/],
];
const NEED_REPORT = new Set(["concept-developer", "code-developer", "code-tester", "concept-tester"]);
const NEED_BLOCK = new Set([...NEED_REPORT, "legal-advisor"]);

const REMINDER = "Usa el patrón de «Formato del encargo» de `delivery-workflow`: `Issue:`, `Huella:`, `Ronda:` y `Task:`, una por línea y al principio, y `Reporte:` si el agente lo exige.";

export function check(call) {
  if (call.tool !== "Agent" && call.tool !== "Task") return null;
  const agent = String(call.input.subagent_type ?? "").split(":").pop();
  if (!NEED_BLOCK.has(agent)) return null;

  const prompt = String(call.input.prompt ?? "");
  const lines = prompt.replace(/^\s+/, "").split(/\r?\n/);
  for (let i = 0; i < BLOCK.length; i++) {
    const [key, pattern] = BLOCK[i];
    if (!pattern.test(lines[i] ?? "")) {
      return `R7 · Todo encargo del ciclo empieza con el bloque fijo: al encargo a \`${agent}\` le falta la línea \`${key}:\` (o no es la ${i + 1}.ª del prompt, o no cumple el formato). ${REMINDER}`;
    }
  }
  if (NEED_REPORT.has(agent) && !/^Reporte:[ \t]+\S/m.test(prompt)) {
    return `R7 · El encargo a \`${agent}\` lleva el bloque, pero le falta la línea \`Reporte: <ruta>\`. ${REMINDER}`;
  }
  return null;
}
