import { basename, gitCall } from "../lib/shell.mjs";
import { currentBranch, defaultBranch, workflowMode } from "../lib/git-context.mjs";
import { resolve } from "node:path";

export const id = "R4";

const MESSAGE_MERGE = "R4 · El merge lo hace la persona: no mergees la pull request. Sube tu rama con `launch-push` y deja el merge a la persona.";
const MESSAGE_PUSH = (branch) =>
  `R4 · El merge lo hace la persona: no subas directamente a \`${branch}\`. Sube tu rama con \`launch-push\` y deja el merge a la persona.`;

const FORGE_TOOLS = new Set(["gh", "glab", "gh.sh"]);

function isForgeMerge(argv) {
  // `gh pr merge`, `glab mr merge`, `gh.sh pr merge` y `bash ruta/gh.sh pr merge`.
  const at = FORGE_TOOLS.has(basename(argv[0])) ? 0 : /^(bash|sh|zsh)$/.test(basename(argv[0])) && argv[1] && basename(argv[1]) === "gh.sh" ? 1 : -1;
  if (at === -1) return false;
  const rest = argv.slice(at + 1);
  const noun = rest.findIndex((a) => a === "pr" || a === "mr");
  return noun !== -1 && rest.slice(noun + 1).includes("merge");
}

// `gh api` y `glab api` hacia el endpoint de merge hacen el mismo merge que `gh pr merge`.
const MERGE_ENDPOINT = /(^|\/)(pulls|merge_requests)\/\d+\/merge\/?(\?.*)?$/;

function isForgeApiMerge(argv) {
  const at = FORGE_TOOLS.has(basename(argv[0])) ? 0 : /^(bash|sh|zsh)$/.test(basename(argv[0])) && argv[1] && basename(argv[1]) === "gh.sh" ? 1 : -1;
  if (at === -1) return false;
  const rest = argv.slice(at + 1);
  const api = rest.indexOf("api");
  return api !== -1 && rest.slice(api + 1).some((arg) => MERGE_ENDPOINT.test(arg));
}

/** Rama de destino de un refspec de push, o null si no se puede saber. */
function destination(refspec, current) {
  const spec = refspec.replace(/^\+/, "");
  const dst = spec.includes(":") ? spec.slice(spec.indexOf(":") + 1) : spec;
  const branch = dst.replace(/^refs\/heads\//, "");
  return branch === "HEAD" ? current : branch;
}

export function check(call) {
  for (const { argv } of call.commands) {
    if (isForgeMerge(argv) || isForgeApiMerge(argv)) return MESSAGE_MERGE;
    const git = gitCall(argv);
    if (!git || git.sub !== "push") continue;

    const dir = git.dirs.reduce((acc, d) => resolve(acc, d), call.cwd);
    const positional = [];
    let everyBranch = false;
    let afterDashes = false;
    for (let i = 0; i < git.args.length; i++) {
      const arg = git.args[i];
      if (!afterDashes && arg === "--") afterDashes = true;
      else if (!afterDashes && (arg === "--all" || arg === "--mirror")) everyBranch = true;
      else if (!afterDashes && arg === "-o") i++;
      else if (!afterDashes && /^--(repo|receive-pack|exec|push-option|signed|recurse-submodules)$/.test(arg)) i++;
      else if (afterDashes || !arg.startsWith("-")) positional.push(arg);
    }
    const [, ...refspecs] = positional; // el primero es el remoto
    const current = currentBranch(dir);
    const targets = everyBranch ? ["staging"] : refspecs.length ? refspecs.map((r) => destination(r, current)) : [current];
    const protectedBranches = new Set();
    const main = defaultBranch(dir);
    if (main) protectedBranches.add(main);
    if (workflowMode(dir) === "team") protectedBranches.add("staging");
    if (everyBranch) {
      // --all y --mirror suben todas las ramas, también las protegidas.
      const hit = [...protectedBranches][0];
      if (hit) return MESSAGE_PUSH(hit);
    }
    for (const target of targets) if (target && protectedBranches.has(target)) return MESSAGE_PUSH(target);
  }
  return null;
}
