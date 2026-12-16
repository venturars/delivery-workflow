// Plugin de opencode: traducción de `execute.before` a la llamada normalizada y rechazo lanzando un error.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PLUGIN_DIR, apply } from "../.apm/skills/setup-rules-guard/scripts/setup-rules-guard.mjs";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Proyecto desechable con repositorio git y el plugin instalado por `apply`. */
const project = mkdtempSync(join(tmpdir(), "rules-guard-opencode-"));
git(project, "init", "-q", "-b", "main");
git(project, "config", "user.email", "t@example.com");
git(project, "config", "user.name", "t");
writeFileSync(join(project, "a.txt"), "a\n");
git(project, "add", "a.txt");
git(project, "commit", "-q", "-m", "init");
git(project, "update-ref", "refs/remotes/origin/main", "HEAD");
git(project, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
git(project, "update-ref", "refs/remotes/origin/staging", "HEAD");
git(project, "checkout", "-q", "-B", "work");
apply(project);
test.after(() => rmSync(project, { recursive: true, force: true }));

const plugin = await import(pathToFileURL(join(project, PLUGIN_DIR, "index.ts")).href);

/** Registra el plugin con un contexto falso y devuelve el hook y el emisor de eventos de sesión. */
async function load() {
  let hook;
  const queue = [];
  let wake;
  const ctx = {
    location: { directory: project },
    tool: { hook: (name, cb) => { assert.equal(name, "execute.before"); hook = cb; } },
    event: {
      subscribe: ({ signal }) => ({
        async *[Symbol.asyncIterator]() {
          while (!signal.aborted) {
            if (queue.length) yield queue.shift();
            else await new Promise((r) => { wake = r; setTimeout(r, 20); });
          }
        },
      }),
    },
  };
  const dispose = await plugin.default.setup(ctx);
  return {
    hook,
    emit: async (event) => { queue.push(event); wake?.(); await new Promise((r) => setTimeout(r, 80)); },
    dispose,
  };
}

const rejects = async (hook, event, rule) => {
  await assert.rejects(async () => hook(event), (error) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, new RegExp(`^${rule} ·`));
    return true;
  });
};

test("opencode_rechaza_lanzando_error", async () => {
  const { hook, dispose } = await load();
  try {
    assert.equal(plugin.id, "delivery-workflow.rules-guard");
    assert.equal(plugin.default.id, plugin.id);
    await rejects(hook, { tool: "shell", input: { command: "git push --force origin work" }, sessionID: "root" }, "R1");
    await hook({ tool: "shell", input: { command: "git status" }, sessionID: "root" });
    await rejects(hook, { tool: "shell", input: { command: "git add -A" }, sessionID: "root" }, "R3");
    await rejects(hook, { tool: "read", input: { filePath: ".env" }, sessionID: "root" }, "R5");
    await rejects(hook, { tool: "grep", input: { path: ".env" }, sessionID: "root" }, "R5");
    await hook({ tool: "read", input: { filePath: ".env.example" }, sessionID: "root" });
    await rejects(hook, { tool: "shell", input: { command: "sleep 30" }, sessionID: "root" }, "R6");
    await rejects(hook, { tool: "subagent", input: { agent: "code-tester", prompt: "sin bloque" }, sessionID: "root" }, "R7");
    const ok = "Issue: 390\nHuella: 1a2b\nRonda: 1\nTask: TASK-01\nReporte: /tmp/x.md";
    await hook({ tool: "subagent", input: { agent: "code-tester", prompt: ok }, sessionID: "root" });
    // Herramientas fuera de la lista pasan.
    await hook({ tool: "webfetch", input: { url: "https://x" }, sessionID: "root" });
  } finally {
    dispose();
  }
});

test("opencode_distingue_sesion_raiz_de_hija", async () => {
  const { hook, emit, dispose } = await load();
  try {
    await emit({ type: "session.created", properties: { sessionID: "child", parentID: "root" } });
    // En una sesión hija R6 calla y R8 mira el agente.
    await hook({ tool: "shell", input: { command: "sleep 30" }, sessionID: "child", agent: "code-tester" });
    await rejects(hook, { tool: "write", input: { filePath: join(project, "README.md") }, sessionID: "child", agent: "code-developer" }, "R8");
    await hook({ tool: "write", input: { filePath: join(project, "README.md") }, sessionID: "root", agent: "code-developer" });
    await rejects(hook, { tool: "shell", input: { command: "sleep 30" }, sessionID: "root", agent: "code-tester" }, "R6");
  } finally {
    dispose();
  }
});

test("opencode_traduce_herramientas", () => {
  const cwd = "/p";
  const t = (event) => plugin.toCall(event, cwd);
  assert.deepEqual(t({ tool: "shell", input: { command: "ls" } }), { tool_name: "Bash", tool_input: { command: "ls" }, cwd });
  assert.deepEqual(t({ tool: "read", input: { filePath: "a" } }).tool_input, { file_path: "a" });
  assert.equal(t({ tool: "write", input: { filePath: "a" } }).tool_name, "Write");
  assert.equal(t({ tool: "edit", input: { filePath: "a" } }).tool_name, "Edit");
  assert.equal(t({ tool: "patch", input: { filePath: "a" } }).tool_name, "Edit");
  assert.deepEqual(t({ tool: "grep", input: { path: "a" } }).tool_input, { path: "a" });
  assert.deepEqual(t({ tool: "subagent", input: { agent: "x", prompt: "p" } }), { tool_name: "Task", tool_input: { subagent_type: "x", prompt: "p" }, cwd });
  assert.equal(t({ tool: "otra", input: {} }), null);
  assert.equal("agent_type" in t({ tool: "shell", input: { command: "ls" }, sessionID: "s", agent: "x" }), false);
});

test("opencode_lee_los_campos_reales_de_opencode", () => {
  // Campos capturados con opencode 2.4.3: las herramientas de fichero usan `path`.
  const t = (event) => plugin.toCall(event, "/p");
  assert.deepEqual(t({ tool: "read", input: { path: ".env" } }).tool_input, { file_path: ".env" });
  assert.deepEqual(t({ tool: "write", input: { path: ".env", content: "x" } }).tool_input, { file_path: ".env" });
  assert.deepEqual(t({ tool: "edit", input: { path: ".env", oldString: "a", newString: "b" } }).tool_input, { file_path: ".env" });
  assert.deepEqual(t({ tool: "grep", input: { pattern: "x", path: ".env" } }).tool_input, { path: ".env" });
  assert.deepEqual(t({ tool: "shell", input: { command: "ls", timeout: 5 } }).tool_input, { command: "ls" });
  assert.deepEqual(t({ tool: "subagent", input: { agent: "x", description: "d", prompt: "p" } }).tool_input, { subagent_type: "x", prompt: "p" });
  assert.deepEqual(t({ tool: "read", input: { path: "real", filePath: "otro" } }).tool_input, { file_path: "real" });
});

test("opencode_error_propio_no_rechaza", async () => {
  const { hook, dispose } = await load();
  try {
    // Entrada que rompe la traducción: no lanza, pasa.
    await hook({ tool: "shell", input: null, sessionID: "root" });
    await hook({});
    await hook({ tool: "read", input: "no es objeto" });
  } finally {
    dispose();
  }
});

test("opencode_plugin_sin_reglas_junto_a_el_pasa", async () => {
  const lone = mkdtempSync(join(tmpdir(), "rules-guard-opencode-lone-"));
  try {
    mkdirSync(join(lone, "p"));
    writeFileSync(join(lone, "p", "index.ts"), readFileSync(join(project, PLUGIN_DIR, "index.ts")));
    const lonePlugin = await import(pathToFileURL(join(lone, "p", "index.ts")).href);
    let hook;
    await lonePlugin.default.setup({ location: { directory: lone }, tool: { hook: (_n, cb) => { hook = cb; } } });
    await hook({ tool: "shell", input: { command: "git push --force" } });
  } finally {
    rmSync(lone, { recursive: true, force: true });
  }
});
