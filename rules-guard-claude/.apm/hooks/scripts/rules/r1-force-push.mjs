import { gitCall, shortFlags } from "../lib/shell.mjs";

export const id = "R1";

const MESSAGE =
  "R1 · Sin force push: `git push` con `-f`, `--force`, `--force-with-lease` o un refspec con `+` reescribe la historia remota. Usa `launch-push`, que no admite force push.";

export function check(call) {
  for (const { argv } of call.commands) {
    const git = gitCall(argv);
    if (!git || git.sub !== "push") continue;
    for (const arg of git.args) {
      if (arg === "--") break;
      if (arg === "--force" || arg === "--force-if-includes" || arg.startsWith("--force-with-lease") || arg.startsWith("--force=")) return MESSAGE;
      if (shortFlags(arg, "o").includes("f")) return MESSAGE;
      if (!arg.startsWith("-") && arg.startsWith("+")) return MESSAGE;
    }
  }
  return null;
}
