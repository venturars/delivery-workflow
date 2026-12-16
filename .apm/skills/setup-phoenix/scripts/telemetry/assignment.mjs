// Parseo del formato fijo Issue/Huella/Ronda/Task (delivery-workflow «Formato del encargo»).

export const ASSIGNMENT_PATTERNS = {
  Issue: /^Issue:\s+([1-9][0-9]*)\s*$/m,
  Huella: /^Huella:\s+([0-9a-f]+)\s*$/m,
  Ronda: /^Ronda:\s+(0|[1-7]|cierre)\s*$/m,
  Task: /^Task:\s+((?:TASK-[0-9]{2}(?:\s+TASK-[0-9]{2})*)|-)\s*$/m,
};

/**
 * Extrae issue/huella/ronda/task del texto de encargo.
 * @returns {{ issue: string|null, huella: string|null, roundOrClose: string|null, task: string|null, parsed: boolean }}
 */
export function parseAssignment(text) {
  const empty = { issue: null, huella: null, roundOrClose: null, task: null, parsed: false };
  if (typeof text !== "string" || !text.trim()) return empty;

  const issue = ASSIGNMENT_PATTERNS.Issue.exec(text)?.[1] ?? null;
  const huella = ASSIGNMENT_PATTERNS.Huella.exec(text)?.[1] ?? null;
  const ronda = ASSIGNMENT_PATTERNS.Ronda.exec(text)?.[1] ?? null;
  const task = ASSIGNMENT_PATTERNS.Task.exec(text)?.[1] ?? null;

  if (!issue && !huella && !ronda && !task) return empty;

  let roundOrClose = null;
  if (ronda === "cierre") roundOrClose = "cierre";
  else if (ronda != null) roundOrClose = `ronda ${ronda}`;

  return {
    issue,
    huella,
    roundOrClose,
    task: task === "-" ? null : task,
    parsed: Boolean(issue && huella && ronda && task),
  };
}
