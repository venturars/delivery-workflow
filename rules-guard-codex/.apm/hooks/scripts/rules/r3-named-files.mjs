import { gitCall, shortFlags } from "../lib/shell.mjs";

export const id = "R3";

const MESSAGE =
  "R3 · Solo los ficheros nombrados en un commit: `git add -A`, `--all`, `.`, `:/` y `git commit -a` meten ficheros que nadie ha elegido. Usa `commit-changes` con los ficheros uno a uno.";

const WHOLE_TREE = new Set([".", "./", ":/", ":/.", ":(top)", "*"]);

export function check(call) {
  for (const { argv } of call.commands) {
    const git = gitCall(argv);
    if (!git) continue;
    if (git.sub === "add") {
      for (const arg of git.args) {
        if (arg === "--all" || shortFlags(arg, "").includes("A") || WHOLE_TREE.has(arg)) return MESSAGE;
      }
    } else if (git.sub === "commit") {
      for (const arg of git.args) {
        if (arg === "--") break;
        if (arg === "--all" || shortFlags(arg).includes("a")) return MESSAGE;
      }
    }
  }
  return null;
}
