// configure-models escribe `disallowedTools` solo en los agentes del ciclo de Claude Code, para que no cargue los
// esquemas de las herramientas integradas que no usan. opencode, Cursor y Codex no reciben la línea.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  applyToFiles,
  disallowedToolsFor,
  loadProfiles,
  namedTools,
  run,
  setDisallowedToolsMd,
  statusLine,
} from "../.apm/skills/configure-models/scripts/configure-models.mjs";

const REPO = new URL("..", import.meta.url).pathname;
const AGENTS = join(REPO, ".apm/agents");
const profiles = loadProfiles();
const CANDIDATES = profiles.tools.claude.disallowedTools.tools;
const CYCLE_AGENTS = ["concept-developer", "code-developer", "code-tester", "concept-tester"];
// Las que usan en el ciclo, o pueden usar en un proyecto con notebooks: no pueden quedar bloqueadas.
const USED = ["Bash", "Read", "Edit", "Write", "NotebookEdit", "Grep", "Glob", "WebFetch", "WebSearch", "Skill", "ToolSearch"];

const frontmatter = (text) => text.replace(/\r\n/g, "\n").split("\n---\n")[0];
const disallowedLines = (text) => frontmatter(text).split("\n").filter((l) => l.startsWith("disallowedTools:"));
const listed = (text) => disallowedLines(text)[0]?.slice("disallowedTools:".length).split(",").map((t) => t.trim()) ?? null;

// Proyecto con los agentes y las skills del paquete copiados a las carpetas de la herramienta.
function project(tool) {
  const root = mkdtempSync(join(tmpdir(), "cm-dt-"));
  const dir = join(root, profiles.tools[tool].agentsDir);
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(AGENTS)) copyFileSync(join(AGENTS, f), join(dir, f.replace(".agent.md", ".md")));
  const skillsDir = profiles.tools[tool].skillsDir;
  if (skillsDir) {
    for (const skill of readdirSync(join(REPO, ".apm/skills"))) {
      mkdirSync(join(root, skillsDir, skill), { recursive: true });
      copyFileSync(join(REPO, ".apm/skills", skill, "SKILL.md"), join(root, skillsDir, skill, "SKILL.md"));
    }
  }
  return root;
}
const agentFile = (root, tool, agent) => join(root, profiles.tools[tool].agentsDir, `${agent}.md`);
const read = (root, tool, agent) => readFileSync(agentFile(root, tool, agent), "utf8");
const noModels = Object.fromEntries(Object.keys(profiles.agents).map((a) => [a, null]));
const applyClaude = (root) => applyToFiles({ profiles, root, tool: "claude", choices: noModels, restrict: true });

test("las candidatas no incluyen ninguna herramienta que el ciclo usa, NotebookEdit ni un MCP", () => {
  assert.deepEqual([...profiles.tools.claude.disallowedTools.agents].sort(), [...CYCLE_AGENTS].sort());
  assert.equal(new Set(CANDIDATES).size, CANDIDATES.length, "sin repetidas");
  for (const t of USED) assert.ok(!CANDIDATES.includes(t), `no debe bloquear ${t}`);
  assert.ok(!CANDIDATES.some((t) => t.startsWith("mcp__")), "no debe bloquear MCP");
});

test("namedTools cuenta la palabra entera y no una etiqueta con «:» ni otra palabra que la contiene", () => {
  assert.deepEqual(namedTools("Usa `Monitor` para esperar.", CANDIDATES), ["Monitor"]);
  assert.deepEqual(namedTools("Task: TASK-01\nSubagente y TaskStopper", CANDIDATES), []);
  assert.deepEqual(namedTools("Lanza un Agent y luego TaskStop.", CANDIDATES), ["Agent", "TaskStop"]);
});

test("los agentes del paquete no llevan disallowedTools: opencode reenviaría el campo al proveedor", () => {
  for (const f of readdirSync(AGENTS)) assert.deepEqual(disallowedLines(readFileSync(join(AGENTS, f), "utf8")), [], f);
});

test("hoy los cuatro agentes del ciclo reciben la lista entera y ningún otro agente la recibe", () => {
  const root = project("claude");
  applyClaude(root);
  for (const agent of Object.keys(profiles.agents)) {
    const tools = listed(read(root, "claude", agent));
    if (CYCLE_AGENTS.includes(agent)) assert.deepEqual(tools, CANDIDATES, agent);
    else assert.equal(tools, null, agent);
  }
});

test("un agente que nombra Monitor en su cuerpo no lo bloquea", () => {
  const root = project("claude");
  const file = agentFile(root, "claude", "code-tester");
  writeFileSync(file, `${readFileSync(file, "utf8")}\n- Espera al servidor con \`Monitor\`.\n`);
  applyClaude(root);
  const tools = listed(read(root, "claude", "code-tester"));
  assert.ok(!tools.includes("Monitor"));
  assert.deepEqual(tools, CANDIDATES.filter((t) => t !== "Monitor"));
});

test("una skill precargada que nombra una herramienta la desbloquea en ese agente", () => {
  const root = project("claude");
  const skill = join(root, profiles.tools.claude.skillsDir, "issue-spec", "SKILL.md");
  writeFileSync(skill, `${readFileSync(skill, "utf8")}\nAvisa con PushNotification.\n`);
  applyClaude(root);
  for (const agent of CYCLE_AGENTS) assert.ok(!listed(read(root, "claude", agent)).includes("PushNotification"), agent);
});

test("si el agente las nombra todas, no se escribe la línea", () => {
  const root = project("claude");
  const file = agentFile(root, "claude", "code-developer");
  writeFileSync(file, `${readFileSync(file, "utf8")}\n${CANDIDATES.join(" ")}\n`);
  applyClaude(root);
  assert.deepEqual(disallowedLines(read(root, "claude", "code-developer")), []);
});

test("apply dos veces deja una sola línea y los archivos iguales", () => {
  const root = project("claude");
  applyClaude(root);
  const first = CYCLE_AGENTS.map((a) => read(root, "claude", a));
  const again = applyClaude(root);
  assert.ok(again.every((f) => f.result === "igual"));
  CYCLE_AGENTS.forEach((a, i) => {
    assert.equal(read(root, "claude", a), first[i]);
    assert.equal(disallowedLines(first[i]).length, 1, a);
  });
});

for (const tool of ["opencode", "cursor", "codex"]) {
  test(`apply en ${tool} no escribe disallowedTools`, () => {
    for (const agent of Object.keys(profiles.agents)) assert.equal(disallowedToolsFor(profiles, tool, agent), null, agent);
    if (profiles.tools[tool].extension !== "md") return;
    const root = project(tool);
    applyToFiles({ profiles, root, tool, choices: noModels, strip: true, restrict: true });
    for (const agent of Object.keys(profiles.agents)) assert.deepEqual(disallowedLines(read(root, tool, agent)), [], agent);
  });
}

test("apply con la orden escribe la línea y reset la quita", async () => {
  const root = project("claude");
  execFileSync("git", ["init", "-q"], { cwd: root });
  const original = read(root, "claude", "code-tester");
  const exec = async (args) =>
    JSON.parse(await run([...args, "--target", "claude", "--root", root], { run: async () => ({ status: "missing", stdout: "" }) }));
  await exec(["apply"]);
  assert.equal(disallowedLines(read(root, "claude", "code-tester")).length, 1);
  await exec(["reset"]);
  assert.equal(read(root, "claude", "code-tester"), original);
});

test("setDisallowedToolsMd pone la línea antes del cierre y con null o sin herramientas la quita", () => {
  const text = "---\nname: x\nskills:\n  - a\n---\n# Cuerpo\ndisallowedTools: no es del frontmatter\n";
  const set = setDisallowedToolsMd(text, ["Task", "Agent"]);
  assert.equal(set, "---\nname: x\nskills:\n  - a\ndisallowedTools: Task, Agent\n---\n# Cuerpo\ndisallowedTools: no es del frontmatter\n");
  assert.equal(setDisallowedToolsMd(set, ["Task", "Agent"]), set);
  assert.equal(setDisallowedToolsMd(set, null), text);
  assert.equal(setDisallowedToolsMd(set, []), text);
});

// Segunda red: ningún fichero del paquete nombra como herramienta una candidata, salvo las menciones conocidas
// que no son de los agentes del ciclo. Si un agente empieza a necesitar una, apply ya la desbloquea; este test
// avisa para revisar la lista.
const KNOWN = {
  // La propia lista de candidatas.
  ".apm/skills/configure-models/assets/agent-profiles.json": CANDIDATES,
  // El orquestador nombra el campo `Task` del encargo en una lista de etiquetas, sin «:».
  ".apm/skills/delivery-workflow/SKILL.md": ["Task"],
  // tool-paths describe cómo continúa subagentes cada herramienta: `Agent` y `SendMessage` en Claude Code, `resume` en `Task` en Cursor.
  ".apm/skills/delivery-workflow/references/tool-paths.md": ["Agent", "SendMessage", "Task"],
  // report-feedback escribe la línea «Task» del encargo.
  ".apm/skills/report-feedback/scripts/report-feedback.mjs": ["Task"],
  // Mensajes de error de la API de GitHub sobre artefactos de Actions.
  ".apm/skills/setup-discord-notifications/assets/discord-pr-notifications/state.mjs": ["Artifact"],
};
// La telemetría de Phoenix lee los lanzamientos de subagentes del orquestador (`Agent`, `Task`).
// El plugin de opencode y la copia de las reglas de setup-rules-guard traducen y evalúan las llamadas `Task` y `Agent` (R7).
const KNOWN_DIRS = { ".apm/skills/setup-phoenix/": ["Agent", "Task"], ".apm/skills/setup-rules-guard/": ["Agent", "Task"] };

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

test("ningún agente ni skill del paquete nombra una herramienta bloqueada fuera de las menciones conocidas", () => {
  const found = [];
  for (const file of [...walk(join(REPO, ".apm/agents")), ...walk(join(REPO, ".apm/skills"))]) {
    const path = relative(REPO, file);
    const allowed = new Set([
      ...(KNOWN[path] ?? []),
      ...Object.entries(KNOWN_DIRS).flatMap(([dir, tools]) => (path.startsWith(dir) ? tools : [])),
    ]);
    for (const name of namedTools(readFileSync(file, "utf8"), CANDIDATES)) if (!allowed.has(name)) found.push(`${path}: ${name}`);
  }
  assert.deepEqual(found, []);
});

test("check-status avisa si a un agente del ciclo de Claude Code le falta la línea, como tras apm install", async () => {
  const root = project("claude");
  execFileSync("git", ["init", "-q"], { cwd: root });
  await run(["apply", "--target", "claude", "--root", root], { run: async () => ({ status: "missing", stdout: "" }) });
  const status = () => statusLine({ profiles, root, tool: "claude" });
  assert.doesNotMatch(status(), /disallowedTools/);
  const file = agentFile(root, "claude", "code-tester");
  writeFileSync(file, setDisallowedToolsMd(readFileSync(file, "utf8"), null));
  assert.match(status(), /no llevan al día «disallowedTools:»/);
  assert.match(status(), /\/configure-models/);
});
