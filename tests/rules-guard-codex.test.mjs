// Adaptador del hook PreToolUse de Codex: traducción de Bash, apply_patch y spawn_agent y formato de rechazo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { patchPaths, respond, toCalls } from "../rules-guard-codex/.apm/hooks/scripts/rules-guard-codex.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ADAPTER = join(root, "rules-guard-codex/.apm/hooks/scripts/rules-guard-codex.mjs");

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Repositorio desechable con origin/HEAD → main, en una rama de trabajo. */
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "rules-guard-codex-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git(dir, "update-ref", "refs/remotes/origin/staging", "HEAD");
  git(dir, "checkout", "-q", "-B", "work");
  return dir;
}

const repo = makeRepo();
test.after(() => rmSync(repo, { recursive: true, force: true }));

/** Ejecuta el adaptador como proceso. Devuelve la decisión de rechazo o null si no escribió nada. */
function run(input, raw) {
  const result = spawnSync("node", [ADAPTER], { input: raw ?? JSON.stringify(input), encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const out = result.stdout.trim();
  return { response: out ? JSON.parse(out) : null, stdout: result.stdout, stderr: result.stderr };
}

const bash = (command, extra = {}) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd: repo, ...extra });
const patch = (body, extra = {}) => ({
  hook_event_name: "PreToolUse",
  tool_name: "apply_patch",
  tool_input: { command: `*** Begin Patch\n${body}\n*** End Patch` },
  cwd: repo,
  ...extra,
});
const spawn = (message, agentType = "code-tester") => ({
  hook_event_name: "PreToolUse",
  tool_name: "spawn_agent",
  tool_input: { agent_type: agentType, message },
  cwd: repo,
});

function denial(response) {
  assert.ok(response, "se esperaba un rechazo");
  assert.deepEqual(Object.keys(response), ["hookSpecificOutput"]);
  const out = response.hookSpecificOutput;
  assert.equal(out.hookEventName, "PreToolUse");
  assert.equal(out.permissionDecision, "deny");
  return out.permissionDecisionReason;
}

test("codex_rechaza_force_push_con_formato_codex", () => {
  const { response, stdout } = run(bash("git push --force origin work"));
  assert.match(denial(response), /^R1 ·/);
  assert.doesNotMatch(stdout, /"continue"/);
  const pass = run(bash("git status"));
  assert.equal(pass.stdout, "");
});

test("codex_apply_patch_aplica_r5_y_r8", () => {
  assert.match(denial(run(patch("*** Update File: .env\n@@\n-A=1\n+A=2")).response), /^R5 ·/);
  const r8 = run(patch("*** Update File: README.md\n@@\n-a\n+b", { agent_type: "code-developer", agent_id: "a1" }));
  assert.match(denial(r8.response), /^R8 ·/);
  assert.equal(run(patch("*** Update File: README.md\n@@\n-a\n+b")).stdout, "");
});

test("codex_apply_patch_varios_ficheros_manda_el_primer_rechazo", () => {
  const body = "*** Add File: src/ok.txt\n+x\n*** Update File: .env\n@@\n-A=1\n+A=2\n*** Update File: README.md\n@@\n-a\n+b";
  const reason = denial(run(patch(body, { agent_type: "code-developer", agent_id: "a1" })).response);
  assert.match(reason, /^R5 ·/);
});

test("codex_traduce_apply_patch_y_spawn_agent", () => {
  const body = "*** Add File: a.txt\n+x\n*** Update File: b.txt\n*** Move to: c.txt\n*** Delete File: d.txt";
  const calls = toCalls(patch(body, { agent_type: "code-developer" }));
  assert.deepEqual(
    calls.map((c) => [c.tool_name, c.tool_input.file_path, c.agent_type, c.cwd]),
    ["a.txt", "b.txt", "c.txt", "d.txt"].map((f) => ["Edit", f, "code-developer", repo]),
  );
  assert.deepEqual(patchPaths("*** Update File: x.txt\n*** Update File: x.txt"), ["x.txt"]);

  assert.deepEqual(toCalls(spawn("hola")), [{ cwd: repo, tool_name: "Agent", tool_input: { subagent_type: "code-tester", prompt: "hola" } }]);
  const items = toCalls({ tool_name: "spawn_agent", tool_input: { agent_type: "code-tester", items: [{ type: "text", text: "uno" }, { type: "image" }, { type: "text", text: "dos" }] } });
  assert.equal(items[0].tool_input.prompt, "uno\ndos");
  assert.deepEqual(toCalls(bash("ls"))[0].tool_input, { command: "ls" });
  assert.equal(toCalls({ tool_name: "Bash", tool_input: { command: "ls" }, agent_id: "a1" })[0].agent_type, "subagent");
  assert.equal("agent_type" in toCalls(bash("ls"))[0], false);
  assert.equal(respond("R1 · x").hookSpecificOutput.permissionDecisionReason, "R1 · x");
});

test("codex_spawn_agent_aplica_r7", () => {
  assert.match(denial(run(spawn("Haz la task.")).response), /^R7 ·/);
  const ok = "Issue: 390\nHuella: 1a2b\nRonda: 1\nTask: TASK-01\nReporte: /tmp/x.md\nHaz la task.";
  assert.equal(run(spawn(ok)).stdout, "");
});

test("codex_r6_solo_en_chat_principal", () => {
  assert.match(denial(run(bash("sleep 30")).response), /^R6 ·/);
  assert.equal(run(bash("sleep 30", { agent_id: "a1", agent_type: "code-tester" })).stdout, "");
  assert.equal(run(bash("sleep 30", { agent_id: "a1" })).stdout, "");
});

test("codex_parche_sin_ficheros_pasa", () => {
  assert.equal(run(patch("sin cabeceras reconocibles")).stdout, "");
  assert.equal(run({ tool_name: "apply_patch", tool_input: {}, cwd: repo }).stdout, "");
  assert.deepEqual(toCalls(patch("nada")), []);
});

test("codex_herramienta_fuera_de_lista_pasa", () => {
  for (const tool of ["Read", "Write", "mcp__x__y", "view_image"]) {
    assert.equal(run({ tool_name: tool, tool_input: { file_path: ".env" }, cwd: repo }).stdout, "", tool);
  }
});

test("codex_cwd_resuelve_rutas_relativas_del_parche", () => {
  const inside = patch("*** Update File: docs/a.md\n@@\n-a\n+b", { agent_type: "code-developer", agent_id: "a1" });
  assert.match(denial(run(inside).response), /^R8 ·/);
  const outside = patch("*** Update File: ../fuera/README.md\n@@\n-a\n+b", { agent_type: "code-developer", agent_id: "a1" });
  assert.equal(run(outside).stdout, "");
});

test("codex_entrada_invalida_pasa", () => {
  for (const raw of ["", "no es json", "{}", "null", JSON.stringify({ tool_input: { command: "git push --force" } })]) {
    const { stdout, stderr } = run(null, raw);
    assert.equal(stdout, "", JSON.stringify(raw));
    if (raw === "" || raw === "no es json") assert.match(stderr, /rules-guard-codex/);
  }
});
