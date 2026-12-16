// Adaptador del hook preToolUse de Cursor: traducción, formato de respuesta y silencio del hook de Claude Code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { respond, toCall } from "../rules-guard-cursor/.apm/hooks/scripts/rules-guard-cursor.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ADAPTER = join(root, "rules-guard-cursor/.apm/hooks/scripts/rules-guard-cursor.mjs");
const CLAUDE = join(root, "rules-guard-claude/.apm/hooks/scripts/rules-guard.mjs");

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Repositorio desechable con origin/HEAD → main, en una rama de trabajo. */
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "rules-guard-cursor-"));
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

/** Ejecuta el adaptador como proceso: stdin → stdout. */
function runAdapter(input, raw) {
  const result = spawnSync("node", [ADAPTER], { input: raw ?? JSON.stringify(input), encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const out = result.stdout.trim();
  return { response: out ? JSON.parse(out) : null, stderr: result.stderr, stdout: result.stdout };
}

const shell = (command, extra = {}) => ({ tool_name: "Shell", tool_input: { command }, cwd: repo, ...extra });

test("cursor_rechaza_force_push_con_formato_cursor", () => {
  const { response } = runAdapter(shell("git push --force origin work"));
  assert.equal(response.permission, "deny");
  assert.match(response.user_message, /^R1 ·/);
  assert.equal(response.agent_message, response.user_message);
  assert.equal("hookSpecificOutput" in response, false);
  assert.deepEqual(Object.keys(response).sort(), ["agent_message", "permission", "user_message"]);
});

test("cursor_deja_pasar_git_status_con_allow", () => {
  assert.deepEqual(runAdapter(shell("git status")).response, { permission: "allow" });
});

test("cursor_rechaza_env_y_git_add_all", () => {
  const env = runAdapter(shell("cat .env")).response;
  assert.equal(env.permission, "deny");
  assert.match(env.user_message, /^R5 ·/);
  const add = runAdapter(shell("git add -A")).response;
  assert.equal(add.permission, "deny");
  assert.match(add.user_message, /^R3 ·/);
  assert.deepEqual(runAdapter(shell("cat .env.example")).response, { permission: "allow" });
});

test("cursor_r6_solo_en_chat_principal", () => {
  const main = runAdapter(shell("sleep 30")).response;
  assert.equal(main.permission, "deny");
  assert.match(main.user_message, /^R6 ·/);
  assert.deepEqual(runAdapter(shell("sleep 30", { parent_tool_call_id: "call_1" })).response, { permission: "allow" });
});

test("cursor_solo_evalua_shell", () => {
  for (const extra of [{}, { parent_tool_call_id: "call_1" }]) {
    for (const [tool, input] of [
      ["Write", { file_path: "README.md", contents: "x" }],
      ["Read", { file_path: ".env" }],
      ["Grep", { pattern: "x", path: ".env" }],
      ["Task", { subagent_type: "code-tester", prompt: "sin bloque" }],
      ["MCP:foo", {}],
      ["Delete", { file_path: ".env" }],
    ]) {
      assert.equal(toCall({ tool_name: tool, tool_input: input, cwd: repo, ...extra }), null, tool);
      assert.deepEqual(runAdapter({ tool_name: tool, tool_input: input, cwd: repo, ...extra }).response, { permission: "allow" }, tool);
    }
  }
});

test("claude_calla_dentro_de_cursor", () => {
  const input = { tool_name: "Bash", tool_input: { command: "git push --force" }, cwd: repo };
  const run = (payload, env = {}) =>
    spawnSync("node", [CLAUDE], { input: JSON.stringify(payload), encoding: "utf8", env: { ...process.env, CURSOR_VERSION: "", ...env } });
  const withVersion = run({ ...input, cursor_version: "1.7.0" });
  assert.equal(withVersion.status, 0);
  assert.equal(withVersion.stdout, "");
  const withEnv = run(input, { CURSOR_VERSION: "1.7.0" });
  assert.equal(withEnv.status, 0);
  assert.equal(withEnv.stdout, "");
  // Fuera de Cursor sigue rechazando.
  const outside = run(input);
  assert.equal(JSON.parse(outside.stdout).hookSpecificOutput.permissionDecision, "deny");
});

test("cursor_traduce_cwd_y_subagente", () => {
  assert.deepEqual(toCall({ tool_name: "Shell", tool_input: { command: "ls" }, cwd: "/a", workspace_roots: ["/b"] }), {
    tool_name: "Bash",
    tool_input: { command: "ls" },
    cwd: "/a",
  });
  assert.equal(toCall({ tool_name: "Shell", tool_input: { command: "ls" }, workspace_roots: ["/b", "/c"] }).cwd, "/b");
  const child = toCall({ tool_name: "Shell", tool_input: { command: "ls" }, cwd: "/a", parent_tool_call_id: "x" });
  assert.equal(child.agent_type, "subagent");
  assert.notEqual(child.agent_type, "code-developer");
  assert.equal("agent_type" in toCall({ tool_name: "Shell", tool_input: { command: "ls" }, cwd: "/a" }), false);
  assert.deepEqual(respond(null), { permission: "allow" });
  assert.deepEqual(respond("R1 · x"), { permission: "deny", user_message: "R1 · x", agent_message: "R1 · x" });
});

test("cursor_entrada_invalida_pasa", () => {
  for (const raw of ["", "no es json", "{}", "null", JSON.stringify({ tool_input: { command: "git push --force" } })]) {
    const { response, stderr } = runAdapter(null, raw);
    assert.deepEqual(response, { permission: "allow" }, JSON.stringify(raw));
    if (raw === "" || raw === "no es json") assert.match(stderr, /rules-guard-cursor/);
  }
  assert.equal(toCall(null), null);
  assert.equal(toCall({ tool_name: "Shell" }), null);
});

test("cursor_no_filtra_contenido_en_la_respuesta", () => {
  const { stdout } = runAdapter(shell("cat .env", { tool_input: { command: "cat .env", contents: "SECRETO=abc123" } }));
  assert.doesNotMatch(stdout, /abc123/);
});

const readFile = (file, extra = {}) => ({ hook_event_name: "beforeReadFile", file_path: file, content: "SECRETO=abc123", workspace_roots: [repo], ...extra });

test("cursor_before_read_file_rechaza_el_env", () => {
  const { response, stdout } = runAdapter(readFile(join(repo, ".env")));
  assert.equal(response.permission, "deny");
  assert.match(response.user_message, /^R5/);
  // Su esquema solo admite permission y user_message: otra clave bloquearía la lectura.
  assert.deepEqual(Object.keys(response).sort(), ["permission", "user_message"]);
  assert.doesNotMatch(stdout, /abc123/);
});

test("cursor_before_read_file_deja_leer_lo_demas", () => {
  for (const file of [join(repo, ".env.example"), join(repo, "a.txt")]) {
    assert.deepEqual(runAdapter(readFile(file)).response, { permission: "allow" }, file);
  }
  // Sin file_path no se evalúa, y una entrada que no es de beforeReadFile no se toma por una lectura.
  assert.deepEqual(runAdapter(readFile(undefined, { file_path: undefined })).response, { permission: "allow" });
  assert.deepEqual(runAdapter({ file_path: join(repo, ".env") }).response, { permission: "allow" });
});

test("cursor_before_read_file_se_traduce_a_read", () => {
  assert.deepEqual(toCall(readFile("/p/.env")), { tool_name: "Read", tool_input: { file_path: "/p/.env" }, cwd: repo });
  assert.equal(toCall(readFile("")), null);
  assert.deepEqual(respond("R5 · x", true), { permission: "deny", user_message: "R5 · x" });
  assert.deepEqual(respond(null, true), { permission: "allow" });
});

test("cursor_registra_before_read_file_sin_matcher", () => {
  const hooks = JSON.parse(readFileSync(join(root, "rules-guard-cursor/.apm/hooks/rules-guard.json"), "utf8")).hooks;
  assert.deepEqual(Object.keys(hooks).sort(), ["beforeReadFile", "preToolUse"]);
  assert.equal(hooks.preToolUse[0].matcher, "Shell");
  assert.equal(hooks.beforeReadFile[0].command, "node ./scripts/rules-guard-cursor.mjs");
  assert.equal("matcher" in hooks.beforeReadFile[0], false);
});
