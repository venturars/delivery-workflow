// Datos del repositorio que algunas reglas necesitan. Cada función devuelve null si no puede responder.
import { execFileSync } from "node:child_process";

function git(dir, args) {
  try {
    return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim();
  } catch {
    return null;
  }
}

export const toplevel = (dir) => git(dir, ["rev-parse", "--show-toplevel"]);
export const currentBranch = (dir) => git(dir, ["branch", "--show-current"]) || null;

/** Rama por defecto de origin: origin/HEAD, o main o master (como en check-status). */
export function defaultBranch(dir) {
  const head = git(dir, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (head) return head.replace(/^origin\//, "");
  for (const name of ["main", "master"]) {
    if (git(dir, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${name}`]) !== null) return name;
  }
  return null;
}

/** «team» o «simple», de `.delivery-workflow.yml` en origin/staging. Sin fichero o con uno no válido, team. */
export function workflowMode(dir) {
  if (git(dir, ["show-ref", "--verify", "--quiet", "refs/remotes/origin/staging"]) === null) return "team";
  const text = git(dir, ["cat-file", "blob", "origin/staging:.delivery-workflow.yml"]);
  if (text === null) return "team";
  const entry = /^mode:[ \t]+(?:"(team|simple)"|'(team|simple)'|(team|simple))(?:[ \t]+#.*)?[ \t]*$/;
  let value = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\r$/, "");
    if (/^[ \t]*(#.*)?$/.test(line)) continue;
    const m = entry.exec(line);
    if (!m || value !== null) return "team";
    value = m[1] ?? m[2] ?? m[3];
  }
  return value ?? "team";
}
