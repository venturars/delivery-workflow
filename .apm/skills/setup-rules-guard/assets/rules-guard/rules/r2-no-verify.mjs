import { gitCall, shortFlags } from "../lib/shell.mjs";

export const id = "R2";

const MESSAGE =
  "R2 · Sin saltarse los hooks de git: `--no-verify`, `git commit -n` y `-c core.hooksPath=…` apagan las comprobaciones. Las comprobaciones no se saltan: arregla lo que fallan.";

export function check(call) {
  for (const { argv } of call.commands) {
    const git = gitCall(argv);
    if (!git) continue;
    // `git -c core.hooksPath=/dev/null …` apaga los hooks de git sin decir --no-verify.
    if (git.configs.some((entry) => /^core\.hookspath(=|$)/i.test(entry))) return MESSAGE;
    for (const arg of git.args) {
      if (arg === "--") break;
      if (arg === "--no-verify") return MESSAGE;
      if (git.sub === "commit" && shortFlags(arg).includes("n")) return MESSAGE;
    }
  }
  return null;
}
