// Tests de la skill setup-anythingllm (solo local): Docker, lsof, la API de AnythingLLM y node son dobles; sin red ni servicios reales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  API_KEY_VAR,
  COMMANDS,
  CONTAINER_NAME,
  DEFAULT_URL,
  ENTRYPOINT_WRAPPER,
  IMAGE,
  LOCK_FILE,
  LOG_FILE,
  MAX_DOC_BYTES,
  STATE_FILE,
  SetupAnythingLlmError,
  URL_VAR,
  VOLUME_NAME,
  dockerRunArgs,
  documentHash,
  ensureContainer,
  parseAnythingLlmUrl,
  parseArgs,
  projectDocuments,
  redact,
  run,
  setEnvExample,
  setEnvUrl,
  slugifyWorkspace,
  uploadFilename,
  workspaceName,
  workspaceNameFromRemote,
} from "../.apm/skills/setup-anythingllm/scripts/setup-anythingllm.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS_SH = join(repo, ".apm/skills/commit-changes/scripts/install-git-hooks.sh");
const CHECK_SH = join(repo, ".apm/skills/check-status/scripts/check-status.sh");
const KEY = "sk-llm-clave-MUY-secreta-789";
const SLUG = "venturars-delivery-workflow";
const git = (root, args) => execFileSync("git", args, { cwd: root });
const walk = (root) =>
  readdirSync(root, { recursive: true }).filter((f) => String(f) !== ".git" && !String(f).startsWith(".git/")).sort();
const hash = (root, rel) => documentHash(root, rel);
const readState = (root) => JSON.parse(readFileSync(join(root, ".git", STATE_FILE), "utf8"));
const writeState = (root, state) => {
  mkdirSync(join(root, ".git"), { recursive: true });
  writeFileSync(join(root, ".git", STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
};

// Proyecto desechable con git, remoto opcional, .env falso en el directorio temporal y ficheros extra.
function project({ env = null, gitignore = null, files = {}, remote = null, commit = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "allm-"));
  git(root, ["init", "-q", "-b", "main"]);
  if (remote) git(root, ["remote", "add", "origin", remote]);
  if (gitignore !== null) writeFileSync(join(root, ".gitignore"), gitignore);
  if (env !== null) writeFileSync(join(root, ".env"), env);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  if (commit) {
    git(root, ["config", "user.email", "t@example.com"]);
    git(root, ["config", "user.name", "T"]);
    git(root, ["add", ...(gitignore !== null ? [".gitignore"] : []), ...Object.keys(files)]);
    git(root, ["commit", "-q", "-m", "init"]);
  }
  return root;
}

// probe doble: docker (info/ps/run/start/rm), lsof y el instalador de hooks; anota cada llamada.
function fakeDocker({ daemon = true, container = null, occupied = {}, hooks = true, missing = false } = {}) {
  const calls = [];
  const fn = async (cmd, args = [], opts = {}) => {
    calls.push({ cmd, args, cwd: opts?.cwd ?? null });
    if (cmd === "docker") {
      if (args[0] === "info") {
        return daemon ? { ok: true, stdout: "Server Version: 27\n", stderr: "" } : { ok: false, stdout: "", stderr: "", missing, message: "daemon caído" };
      }
      if (args[0] === "ps") {
        if (!container) return { ok: true, stdout: "", stderr: "" };
        return { ok: true, stdout: `${container.status}|${container.image}|${container.ports}\n`, stderr: "" };
      }
      if (["run", "start", "rm"].includes(args[0])) return { ok: true, stdout: "", stderr: "" };
      throw new Error(`llamada docker inesperada: ${args.join(" ")}`);
    }
    if (cmd === "lsof") {
      const port = /-iTCP:(\d+)/.exec(args.join(" "))?.[1];
      const who = occupied[port];
      return who
        ? { ok: true, stdout: `COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\n${who} 123 root 4u IPv6 0x1 0t0 TCP *:${port} (LISTEN)\n`, stderr: "" }
        : { ok: true, stdout: "", stderr: "" };
    }
    if (cmd === "bash") return hooks ? { ok: true, stdout: "post-commit: instalado.\n", stderr: "" } : { ok: false, stdout: "", stderr: "sin permisos" };
    throw new Error(`binario inesperado: ${cmd}`);
  };
  return { fn, calls };
}

// API de AnythingLLM doble: registra cada llamada, sirve las rutas del script y guarda subidas, borrados
// y el cuerpo de cada creación de workspace.
// `reject` responde por ruta con un rechazo ({ status, body }) o lanza como si no hubiera red ({ down: true }).
// `acceptedFileTypes` fija la respuesta del collector de documentos ({ status, body }); con `notReadyTimes`
// las primeras N llamadas a esa ruta responden 503 y el resto la respuesta fijada (200 por defecto).
const json = (status, body) => ({ status, json: async () => body });
function fakeApi({
  slug = SLUG,
  auth = true,
  workspaceExists = false,
  documents = [],
  down = false,
  deleteStatus = null,
  reject = {},
  acceptedFileTypes = null,
  notReadyTimes = 0,
} = {}) {
  const calls = [];
  const uploads = [];
  const embeddings = [];
  const removed = [];
  const deletes = [];
  const accepted = [];
  const creates = [];
  let acceptedCalls = 0;
  const fn = async (url, opts = {}) => {
    const method = String(opts?.method ?? "GET").toUpperCase();
    const path = new URL(url).pathname;
    calls.push({ method, path, auth: opts?.headers?.Authorization ?? null });
    if (down) throw new TypeError("fetch failed");
    if (path === "/api/v1/auth") return json(auth ? 200 : 401, { authenticated: auth });
    if (path === "/api/v1/document/accepted-file-types") {
      acceptedCalls += 1;
      if (acceptedCalls <= notReadyTimes) {
        accepted.push(503);
        return json(503, { success: false });
      }
      const ready = acceptedFileTypes ?? { status: 200, body: { types: ["text/plain", "application/json"] } };
      accepted.push(ready.status);
      return json(ready.status, ready.body ?? {});
    }
    if (path === "/api/v1/system") return json(200, { currentVersion: "1.21.0" });
    if (path === "/api/v1/document/upload") {
      const form = opts.body;
      const file = form.get("file");
      uploads.push({
        rel: decodeURIComponent(file.name),
        filename: file.name,
        content: await file.text(),
        addToWorkspaces: form.get("addToWorkspaces"),
        metadata: JSON.parse(form.get("metadata")),
      });
      const rejection = reject[decodeURIComponent(file.name)];
      if (rejection?.down) throw new TypeError("fetch failed");
      if (rejection) return json(rejection.status, rejection.body ?? {});
      return json(200, { documents: [{ location: `custom-documents/${file.name}.txt`, title: decodeURIComponent(file.name) }] });
    }
    if (path === "/api/v1/system/remove-documents") {
      removed.push(...JSON.parse(String(opts.body)).names);
      if (deleteStatus) return json(deleteStatus, { success: false });
      return json(200, { success: true });
    }
    if (path.endsWith("/update-embeddings")) {
      embeddings.push(...JSON.parse(String(opts.body)).deletes);
      return json(200, { success: true });
    }
    if (path === "/api/v1/workspace/new") {
      creates.push({ body: JSON.parse(String(opts.body)), auth: opts?.headers?.Authorization ?? null });
      return json(201, { workspace: { name: slug, slug } });
    }
    const ws = /^\/api\/v1\/workspace\/([^/]+)$/.exec(path);
    if (ws) {
      const target = decodeURIComponent(ws[1]);
      if (method === "DELETE") {
        deletes.push(target);
        if (deleteStatus) return json(deleteStatus, { success: false });
        if (!workspaceExists) return json(404, { error: "not found" });
        return json(200, { success: true });
      }
      if (target !== slug || !workspaceExists) return json(404, { error: "not found" });
      return json(200, { workspace: { name: target, slug: target, documents } });
    }
    throw new Error(`ruta inesperada: ${method} ${path}`);
  };
  return { fn, calls, uploads, embeddings, removed, deletes, accepted, creates };
}

// Repo con los hooks de verdad instalados y, opcionalmente, inventario de docs-rag y estado de sincronización.
function hookProject({ state = false, rag = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "allm-hook-"));
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.email", "t@example.com"]);
  git(root, ["config", "user.name", "T"]);
  writeFileSync(join(root, "f.txt"), "x\n");
  git(root, ["add", "f.txt"]);
  git(root, ["commit", "-q", "-m", "init"]);
  git(root, ["remote", "add", "origin", "https://github.com/venturars/delivery-workflow.git"]);
  git(root, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  for (const rel of [".claude/skills/setup-docs-rag/scripts/setup-docs-rag.mjs", ".agents/skills/setup-anythingllm/scripts/setup-anythingllm.mjs"]) {
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(join(root, rel), "// doble\n");
  }
  if (rag) {
    mkdirSync(join(root, ".docs-rag"), { recursive: true });
    writeFileSync(join(root, ".docs-rag/inventory.json"), JSON.stringify({ collection: "c", packages: { "project:x": { package: "x", ecosystem: "project", status: "indexed", chunks: 1 } } }));
  }
  if (state) writeFileSync(join(root, ".git", STATE_FILE), "{}\n");
  const install = spawnSync("bash", [HOOKS_SH], { cwd: root, encoding: "utf8" });
  assert.equal(install.status, 0, install.stderr);
  return root;
}

// Lanza un hook con un node doble en el PATH que anota sus llamadas; el hook nunca bloquea.
async function runHook(root, name = "post-commit", { env = {}, expect = 0, hookDir = join(root, ".git", "hooks") } = {}) {
  const bin = mkdtempSync(join(tmpdir(), "allm-node-"));
  const log = join(bin, "node.log");
  writeFileSync(join(bin, "node"), `#!/bin/sh\nprintf '%s\\n' "$*" >>"${log}"\nexit 0\n`);
  chmodSync(join(bin, "node"), 0o755);
  const r = spawnSync("sh", [join(hookDir, name)], { cwd: root, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env } });
  assert.equal(r.status, 0, `${name} nunca bloquea: sale con 0`);
  const deadline = expect > 0 ? 2000 : 400;
  for (let ms = 0; ms < deadline; ms += 25) {
    if (existsSync(log) && readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean).length >= expect) break;
    await new Promise((done) => setTimeout(done, 25));
  }
  const lines = existsSync(log) ? readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean) : [];
  rmSync(bin, { recursive: true, force: true });
  return { lines };
}

// --- Unitarios: argumentos, .env.example y rutas ---

test("parseArgs valida la orden y las opciones, y run rechaza lo desconocido con código 2", async () => {
  assert.deepEqual(parseArgs(["detect"]), { command: "detect", root: null, trigger: "manual" });
  assert.deepEqual(parseArgs(["sync", "--root", "/x", "--trigger", "commit"]), { command: "sync", root: "/x", trigger: "commit" });
  assert.deepEqual(COMMANDS, ["detect", "apply", "sync", "reset"]);
  assert.throws(() => parseArgs(["sync", "--root"]), (e) => e instanceof SetupAnythingLlmError && e.code === 2 && /--root necesita una ruta/.test(e.message));
  assert.throws(() => parseArgs(["sync", "--trigger"]), (e) => e.code === 2 && /--trigger necesita un motivo/.test(e.message));
  assert.throws(() => parseArgs(["detect", "--otro"]), (e) => e.code === 2 && /Argumento desconocido/.test(e.message));
  await assert.rejects(run(["generate", "--root", "/x"]), (e) => e instanceof SetupAnythingLlmError && e.code === 2 && /Uso: setup-anythingllm/.test(e.message));
});

test("env_example_documenta_las_dos_variables_comentadas_y_vacias", () => {
  const text = readFileSync(join(repo, ".env.example"), "utf8");
  for (const name of [URL_VAR, API_KEY_VAR]) {
    assert.match(text, new RegExp(`^# ${name}=$`, "m"), `${name} comentada y vacía`);
    assert.doesNotMatch(text, new RegExp(`^${name}=`, "m"), `${name} no se declara activa`);
  }
});

// --- Escenario 1: Detección sin configuración ---

test("detect_reports_missing_container_and_never_exposes_env_values", async () => {
  const root = project({ gitignore: ".env\n", files: { "README.md": "# Demo\n" } });
  const before = walk(root);
  const api = fakeApi();
  // Máquina sin contenedor: dice que no existe y no escribe nada (punto 1).
  const out = await run(["detect", "--root", root], { probe: fakeDocker().fn, fetchFn: api.fn });
  assert.deepEqual(walk(root), before, "detect no escribe nada");
  const r = JSON.parse(out);
  assert.deepEqual(Object.keys(r), ["docker", "container", "port", "envFile", "auth", "system", "workspace", "sync"]);
  assert.equal(r.docker.daemon.ok, true);
  assert.equal(r.container.exists, false);
  assert.match(r.container.detail, /no existe todavía/);
  assert.deepEqual([r.port.occupied, r.port.free], [false, true]);
  // Sin .env lo dice sin valores (CB-01).
  assert.deepEqual(r.envFile, { exists: false, apiKeyInEnv: false, urlInEnv: false, envInGitignore: true });
  assert.match(r.auth.detail, /Falta ANYTHINGLLM_API_KEY/);
  assert.equal(r.auth.checked, false);
  assert.equal(api.calls.length, 0, "sin clave no consulta la API");
  assert.equal(r.sync.last, null);
  // Docker caído: lo dice sin instalar nada.
  const caido = JSON.parse(await run(["detect", "--root", root], { probe: fakeDocker({ daemon: false, missing: true }).fn, fetchFn: api.fn }));
  assert.equal(caido.docker.daemon.ok, false);
  assert.match(caido.docker.daemon.detail, /Docker no está instalado/);
  assert.match(caido.container.detail, /No se ha podido consultar Docker/);
  // .env sin clave: lo indica; fuera de .gitignore: avisa.
  const sinClave = project({ env: `ANYTHINGLLM_URL=http://127.0.0.1:3001\n`, files: { "README.md": "# Demo\n" } });
  const s = JSON.parse(await run(["detect", "--root", sinClave], { probe: fakeDocker().fn, fetchFn: fakeApi().fn }));
  assert.deepEqual([s.envFile.exists, s.envFile.apiKeyInEnv, s.envFile.urlInEnv, s.envFile.envInGitignore], [true, false, true, false]);
  assert.match(s.auth.detail, /Falta ANYTHINGLLM_API_KEY/);
  // URL no válida: el error queda en envFile y no se consulta la API (CB-01).
  const rota = project({ env: `ANYTHINGLLM_API_KEY=${KEY}\nANYTHINGLLM_URL=no-es-url\n`, gitignore: ".env\n" });
  const m = JSON.parse(await run(["detect", "--root", rota], { probe: fakeDocker().fn, fetchFn: fakeApi().fn }));
  assert.match(m.envFile.urlError, /no es una URL válida/);
  assert.equal(m.auth.checked, false);
  assert.ok(!JSON.stringify(m).includes(KEY), "sin valores del .env en la salida");
});

test("detect_authenticates_with_env_key_without_exposing_it", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n" },
  });
  writeState(root, { workspace: SLUG, updated: "2026-12-17T10:00:00.000Z", documents: {} });
  const docker = fakeDocker({ container: { status: "Up 2 hours", image: IMAGE, ports: "127.0.0.1:2556->3001/tcp" } });
  const api = fakeApi({ workspaceExists: true, documents: [] });
  const out = await run(["detect", "--root", root], { probe: docker.fn, fetchFn: api.fn });
  assert.ok(!out.includes(KEY), "la salida no lleva la clave");
  const r = JSON.parse(out);
  assert.deepEqual([r.docker.daemon.ok, r.container.exists, r.container.running, r.container.port], [true, true, true, 2556]);
  assert.deepEqual([r.port.occupied, r.port.ours, r.port.owner], [true, true, CONTAINER_NAME], "el contenedor administrado en su puerto es nuestro");
  assert.deepEqual([r.auth.checked, r.auth.ok, r.auth.status], [true, true, 200]);
  assert.equal(r.system.ok, true);
  assert.deepEqual([r.workspace.name, r.workspace.exists], [SLUG, true]);
  assert.equal(r.sync.last.workspace, SLUG, "enseña la última sincronización");
  // La clave solo viaja en la cabecera Bearer hacia el servicio local.
  assert.ok(api.calls.length > 0 && api.calls.every((c) => c.auth === `Bearer ${KEY}`));
});

// --- Escenario 2: Aplicación e idempotencia ---

test("apply_creates_or_reuses_container_workspace_and_hooks", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n", "AGENTS.md": "# Reglas\n", "package.json": '{"name":"app"}\n' },
  });
  const docker = fakeDocker();
  const api = fakeApi();
  const out = await run(["apply", "--root", root], { probe: docker.fn, fetchFn: api.fn, sleep: async () => {}, platform: "darwin" });
  assert.ok(!out.includes(KEY), "la salida no lleva la clave");
  const r = JSON.parse(out);
  assert.equal(r.container.result, "created");
  const runCall = docker.calls.find((c) => c.args[0] === "run");
  assert.ok(runCall, "crea el contenedor");
  const args = runCall.args;
  assert.ok(args.includes("127.0.0.1:2556:3001"), "publicado solo en loopback en el puerto propio");
  assert.ok(args.some((a, i) => args[i - 1] === "--restart" && a === "unless-stopped"));
  assert.ok(args.includes(`${VOLUME_NAME}:/app/server/storage`), "volumen con nombre");
  assert.ok(args.includes("STORAGE_DIR=/app/server/storage") && args.includes("UID=1000") && args.includes("GID=1000"));
  assert.ok(args.includes(IMAGE) && !args.join(" ").includes(":latest"), "imagen fijada, sin latest");
  assert.ok(args.includes(ENTRYPOINT_WRAPPER), "el .env del contenedor enlaza al del volumen");
  assert.deepEqual([r.url.port, r.url.changed, r.url.envFile.result], [2556, true, "updated"], "la URL se escribe siempre, no solo si difiere del default");
  assert.deepEqual([r.workspace.slug, r.workspace.result], [SLUG, "created"]);
  assert.equal(r.hooks.ok, true);
  assert.ok(docker.calls.some((c) => c.cmd === "bash" && c.args[0].endsWith("commit-changes/scripts/install-git-hooks.sh")), "instala los hooks");
  // Carga inicial: los tres documentos, con su ruta en metadatos y al workspace owner-repo.
  assert.equal(r.sync.outcome, "synced");
  assert.deepEqual(r.sync.files, { added: 3, updated: 0, deleted: 0 });
  assert.deepEqual(api.uploads.map((u) => u.rel), ["AGENTS.md", "README.md", "package.json"]);
  assert.ok(api.uploads.every((u) => u.addToWorkspaces === SLUG));
  const agents = api.uploads.find((u) => u.rel === "AGENTS.md");
  assert.equal(agents.content, "# Reglas\n");
  assert.deepEqual(agents.metadata, { title: "AGENTS.md", url: "AGENTS.md", docSource: "AGENTS.md", description: "AGENTS.md" });
  assert.deepEqual(r.warnings, []);
  const state = readState(root);
  assert.deepEqual([state.workspace, state.trigger, state.outcome], [SLUG, "apply", "synced"]);
  assert.equal(readFileSync(join(root, ".env"), "utf8"), `ANYTHINGLLM_API_KEY=${KEY}\nANYTHINGLLM_URL=http://127.0.0.1:2556\n`, "el .env queda con la clave de la persona y la URL escrita");
  // Un segundo proyecto de la misma máquina reutiliza el contenedor y crea su propio workspace (punto 4).
  const otro = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "git@github.com:otro/app.git",
    files: { "README.md": "# Otro\n" },
  });
  const dockerB = fakeDocker({ container: { status: "Up 2 hours", image: IMAGE, ports: "127.0.0.1:3001->3001/tcp" } });
  const apiB = fakeApi({ slug: "otro-app" });
  const b = JSON.parse(await run(["apply", "--root", otro], { probe: dockerB.fn, fetchFn: apiB.fn, sleep: async () => {} }));
  assert.equal(b.container.result, "reused");
  assert.ok(!dockerB.calls.some((c) => c.args[0] === "run"), "no crea otro contenedor");
  // Un contenedor de otra época en 3001 se reusa con su puerto y la URL fija ese puerto en el .env (migración).
  assert.deepEqual([b.url.port, b.url.changed, b.url.envFile.result], [3001, true, "updated"]);
  assert.match(readFileSync(join(otro, ".env"), "utf8"), /^ANYTHINGLLM_URL=http:\/\/127\.0\.0\.1:3001$/m, "la URL del .env sigue al contenedor existente");
  assert.deepEqual([b.workspace.slug, b.workspace.result], ["otro-app", "created"]);
  assert.ok(apiB.uploads.every((u) => u.addToWorkspaces === "otro-app"), "cada proyecto solo ve sus documentos");
  // Sin clave en el .env: prepara el contenedor, dice qué falta y para antes del workspace (RF-03).
  const sinClave = project({ env: "OTRA=1\n", gitignore: ".env\n" });
  const dockerSinClave = fakeDocker();
  const apiSinClave = fakeApi();
  await assert.rejects(
    run(["apply", "--root", sinClave], { probe: dockerSinClave.fn, fetchFn: apiSinClave.fn }),
    (e) => e instanceof SetupAnythingLlmError && e.code === 2 && /Falta ANYTHINGLLM_API_KEY/.test(e.message),
  );
  assert.ok(dockerSinClave.calls.some((c) => c.args[0] === "run"), "crea el contenedor aunque falte la clave");
  assert.equal(apiSinClave.calls.length, 0, "no llama a la API: se detiene antes del workspace");
  await assert.rejects(run(["apply", "--root", project({ gitignore: ".env\n" })], { probe: dockerSinClave.fn, fetchFn: apiSinClave.fn }), /Falta ANYTHINGLLM_API_KEY en el \.env/);
});

test("apply_is_idempotent", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n" },
  });
  const first = JSON.parse(
    await run(["apply", "--root", root], { probe: fakeDocker().fn, fetchFn: fakeApi().fn, sleep: async () => {} }),
  );
  assert.equal(first.container.result, "created");
  // Segunda pasada con el contenedor en marcha y el workspace existente: converge sin duplicar nada.
  const docker = fakeDocker({ container: { status: "Up 2 hours", image: IMAGE, ports: "127.0.0.1:2556->3001/tcp" } });
  const api = fakeApi({ workspaceExists: true, documents: [] });
  const again = JSON.parse(await run(["apply", "--root", root], { probe: docker.fn, fetchFn: api.fn, sleep: async () => {} }));
  assert.equal(again.container.result, "reused");
  assert.ok(!docker.calls.some((c) => ["run", "start", "rm"].includes(c.args[0])), "no toca el contenedor");
  assert.deepEqual([again.workspace.slug, again.workspace.result], [SLUG, "reused"]);
  assert.ok(!api.calls.some((c) => c.method === "POST" && c.path === "/api/v1/workspace/new"), "no duplica el workspace");
  assert.deepEqual([again.url.changed, again.url.envFile.result], [false, "unchanged"]);
  assert.equal(again.sync.outcome, "synced");
  assert.deepEqual(again.sync.files, { added: 0, updated: 0, deleted: 0 });
  assert.equal(api.uploads.length, 0, "no resube documentos");
  assert.deepEqual(again.warnings, []);
});

// --- Escenario 3: Selección de documentos ---

test("sync_selects_project_manifests_and_package_docs", () => {
  const root = project({
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: {
      "README.md": "# Demo\n",
      "docs/guia.md": "# Guía\n",
      "sub/README.md": "# Sub\n",
      "AGENTS.md": "# Reglas\n",
      "CLAUDE.md": "# Reglas\n",
      "package.json": '{"name":"app"}\n',
      "go.mod": "module app\n",
      "apm_modules/venturars/delivery-workflow/README.md": "# Paquete\n",
      "apm_modules/venturars/delivery-workflow/GLOSSARY.md": "# Glosario\n",
      "apm_modules/venturars/delivery-workflow/docs/guia-paquete.md": "# Guía del paquete\n",
      "apm_modules/venturars/delivery-workflow/.apm/skills/demo/SKILL.md": "# Skill\n",
      "apm_modules/venturars/delivery-workflow/.apm/agents/x.agent.md": "# Agente\n",
    },
  });
  // RF-05: projectDocFiles, AGENTS.md y CLAUDE.md, los manifiestos que conoce git y la documentación
  // del paquete instalado: README.md, GLOSSARY.md, docs/ y los SKILL.md y *.agent.md.
  assert.deepEqual(projectDocuments(root), [
    "AGENTS.md",
    "CLAUDE.md",
    "README.md",
    "apm_modules/venturars/delivery-workflow/.apm/agents/x.agent.md",
    "apm_modules/venturars/delivery-workflow/.apm/skills/demo/SKILL.md",
    "apm_modules/venturars/delivery-workflow/GLOSSARY.md",
    "apm_modules/venturars/delivery-workflow/README.md",
    "apm_modules/venturars/delivery-workflow/docs/guia-paquete.md",
    "docs/guia.md",
    "go.mod",
    "package.json",
    "sub/README.md",
  ]);
  // Dos rutas con el mismo basename no colisionan (CB-05).
  assert.equal(uploadFilename("sub/README.md"), "sub%2FREADME.md");
  assert.notEqual(uploadFilename("README.md"), uploadFilename("sub/README.md"));
});

test("sync_removes_excluded_and_oversized_files", () => {
  const root = project({
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: {
      "README.md": "# Demo\n",
      "CHANGELOG.md": "x\n",
      "LICENSE": "x\n",
      "LICENSE.md": "x\n",
      ".env.local": "T=1\n",
      "docs/.env.dev": "T=1\n",
      "docs/big.md": "x".repeat(MAX_DOC_BYTES + 1),
      "AGENTS.md": "x".repeat(MAX_DOC_BYTES + 1),
      "tests/a.md": "x\n",
      "node_modules/p/README.md": "x\n",
      "sub/package-lock.json": "{}\n",
      "src/main.py": "print('hola')\n",
    },
  });
  assert.deepEqual(projectDocuments(root), ["README.md"], "sin historiales, licencias, .env*, tests, lockfiles ni código");
});

// --- Escenario 4: Aislamiento y reemplazo por ruta ---

test("workspace_name_uses_origin_owner_repo_or_folder_fallback", async () => {
  for (const [remote, want] of [
    ["git@github.com:venturars/delivery-workflow.git", SLUG],
    ["https://github.com/venturars/delivery-workflow.git", SLUG],
    ["ssh://git@host/venturars/delivery-workflow.git", SLUG],
    ["/ruta/local/venturars/delivery-workflow", SLUG],
    ["https://github.com/owner/repo", "owner-repo"],
  ]) {
    assert.equal(workspaceNameFromRemote(remote), want, remote);
  }
  assert.equal(slugifyWorkspace("¡!--"), "project");
  // Con origin: owner-repo; sin remoto: el nombre de la carpeta (CL-01).
  assert.equal(await workspaceName({ root: project({ remote: "git@github.com:venturars/delivery-workflow.git" }) }), SLUG);
  const sinRemoto = project({});
  assert.equal(await workspaceName({ root: sinRemoto }), slugifyWorkspace(basename(sinRemoto)));
  // Dos clones del mismo remoto comparten workspace (CL-01).
  const clonA = project({ remote: "https://github.com/venturars/delivery-workflow.git" });
  const clonB = project({ remote: "git@github.com:venturars/delivery-workflow.git" });
  assert.equal(await workspaceName({ root: clonA }), await workspaceName({ root: clonB }));
});

test("upload_replaces_workspace_document_with_same_route_without_local_state", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "AGENTS.md": "# Reglas\n" },
  });
  // Sin estado local, pero el workspace ya tiene un AGENTS.md ajeno: se reemplaza por ruta (RF-12).
  const api = fakeApi({
    workspaceExists: true,
    documents: [{ docpath: "custom-documents/agents-ajeno.txt", metadata: JSON.stringify({ title: "AGENTS.md", url: "AGENTS.md", docSource: "AGENTS.md" }) }],
  });
  const out = JSON.parse(await run(["sync", "--root", root], { fetchFn: api.fn }));
  assert.equal(out.outcome, "synced");
  assert.deepEqual(api.uploads.map((u) => u.rel), ["AGENTS.md"]);
  assert.deepEqual(api.embeddings, ["custom-documents/agents-ajeno.txt"], "quita el de la misma ruta antes de subir");
  assert.deepEqual(api.removed, ["custom-documents/agents-ajeno.txt"]);
  assert.equal(readState(root).documents["AGENTS.md"].location, "custom-documents/AGENTS.md.txt");
});

// --- Escenario 5: Puerto ocupado ---

test("detect_refuses_unmanaged_anythingllm_and_apply_chooses_free_port", async () => {
  // La URL solo vale por http, loopback y con puerto.
  assert.deepEqual(parseAnythingLlmUrl("http://127.0.0.1:3001"), { url: "http://127.0.0.1:3001", port: 3001 });
  assert.deepEqual(parseAnythingLlmUrl("http://localhost:3005"), { url: "http://127.0.0.1:3005", port: 3005 });
  for (const bad of ["https://127.0.0.1:3001", "http://0.0.0.0:3001", "http://127.0.0.1", "no-es-url"]) {
    assert.throws(() => parseAnythingLlmUrl(bad), SetupAnythingLlmError, bad);
  }
  // Un AnythingLLM ajeno en el puerto por defecto: no se adopta ni se consulta su API (CB-02).
  // El Desktop de AnythingLLM vive en 3001, que ya no es el puerto del paquete.
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
  });
  const api = fakeApi({ workspaceExists: true });
  const r = JSON.parse(
    await run(["detect", "--root", root], { probe: fakeDocker({ occupied: { 2556: "AnythingLLM" } }).fn, fetchFn: api.fn }),
  );
  assert.deepEqual([r.port.occupied, r.port.ours, r.port.owner], [true, false, "AnythingLLM"]);
  assert.equal(r.port.alternativePort, 2557);
  assert.equal(r.auth.checked, false);
  assert.match(r.auth.detail, /lo ocupa otro servicio \(AnythingLLM\)/);
  assert.equal(api.calls.length, 0, "no consulta la API de un servidor ajeno");
  // Con el default ocupado por otro programa, apply elige el primer puerto libre (CB-02).
  const docker = fakeDocker({ occupied: { 2556: "python" } });
  const a = JSON.parse(await run(["apply", "--root", root], { probe: docker.fn, fetchFn: fakeApi().fn, sleep: async () => {} }));
  assert.equal(a.container.result, "created");
  assert.ok(docker.calls.find((c) => c.args[0] === "run").args.includes("127.0.0.1:2557:3001"), "publica el puerto libre en loopback");
  assert.deepEqual([a.url.port, a.url.changed], [2557, true]);
  assert.match(readFileSync(join(root, ".env"), "utf8"), /^ANYTHINGLLM_URL=http:\/\/127\.0\.0\.1:2557$/m);
});

test("apply_updates_only_anythingllm_url_and_preserves_env_lines", async () => {
  // La unidad de escritura del .env: crea, actualiza y no toca las demás líneas (RF-13).
  assert.deepEqual(setEnvUrl(null, "http://127.0.0.1:3002"), { text: "ANYTHINGLLM_URL=http://127.0.0.1:3002\n", result: "created" });
  assert.deepEqual(setEnvUrl("A=1\n", "http://127.0.0.1:3002"), { text: "A=1\nANYTHINGLLM_URL=http://127.0.0.1:3002\n", result: "updated" });
  assert.equal(setEnvUrl("ANYTHINGLLM_URL=http://127.0.0.1:3002\n", "http://127.0.0.1:3002").result, "unchanged");
  assert.deepEqual(setEnvUrl("A=1\r\nANYTHINGLLM_URL=http://127.0.0.1:1\r\nB=2\r\n", "http://127.0.0.1:3002"), {
    text: "A=1\r\nANYTHINGLLM_URL=http://127.0.0.1:3002\r\nB=2\r\n",
    result: "updated",
  });
  // End to end: la URL configurada (3001) está ocupada por otro programa y apply reescribe solo esa línea.
  const envBefore = ["# comentario del proyecto", `ANYTHINGLLM_API_KEY=${KEY}`, "OTRA_VAR=se queda", "ANYTHINGLLM_URL=http://127.0.0.1:3001"].join("\n");
  const root = project({
    env: envBefore,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n" },
  });
  const out = await run(["apply", "--root", root], { probe: fakeDocker({ occupied: { 3001: "python" } }).fn, fetchFn: fakeApi().fn, sleep: async () => {} });
  assert.ok(!out.includes(KEY), "la salida no lleva la clave");
  assert.equal(
    readFileSync(join(root, ".env"), "utf8"),
    ["# comentario del proyecto", `ANYTHINGLLM_API_KEY=${KEY}`, "OTRA_VAR=se queda", "ANYTHINGLLM_URL=http://127.0.0.1:3002"].join("\n"),
    "solo cambia la línea ANYTHINGLLM_URL; las demás quedan byte a byte",
  );
  assert.deepEqual(JSON.parse(out).url.envFile, { path: ".env", result: "updated" });
});

// --- Escenario 6: Sincronización incremental y ramas ---

test("sync_uploads_changes_and_deletes_old_locations", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "git@github.com:venturars/delivery-workflow.git",
    files: { "README.md": "# Demo v1\n", "docs/guia.md": "# Guía\n", "docs/viejo.md": "# Viejo\n", "AGENTS.md": "# Reglas\n" },
  });
  writeState(root, {
    workspace: SLUG,
    commit: null,
    documents: {
      "README.md": { hash: hash(root, "README.md"), location: "custom-documents/readme-v1.txt" },
      "docs/guia.md": { hash: hash(root, "docs/guia.md"), location: "custom-documents/guia.txt" },
      "docs/viejo.md": { hash: hash(root, "docs/viejo.md"), location: "custom-documents/viejo.txt" },
      "AGENTS.md": { hash: hash(root, "AGENTS.md"), location: "custom-documents/agents.txt" },
    },
  });
  // Cambios: README.md editado, docs/viejo.md borrado y sub/README.md nuevo (mismo basename que el de raíz).
  writeFileSync(join(root, "README.md"), "# Demo v2\n");
  rmSync(join(root, "docs/viejo.md"));
  mkdirSync(join(root, "sub"));
  writeFileSync(join(root, "sub/README.md"), "# Sub\n");
  // En el workspace hay una versión ajena de README.md que el estado no conoce: también se reemplaza.
  const api = fakeApi({
    workspaceExists: true,
    documents: [{ docpath: "custom-documents/readme-ajeno.txt", metadata: JSON.stringify({ title: "README.md", url: "README.md", docSource: "README.md" }) }],
  });
  const out = JSON.parse(await run(["sync", "--root", root], { fetchFn: api.fn }));
  assert.equal(out.outcome, "synced");
  assert.deepEqual(out.files, { added: 1, updated: 1, deleted: 1 });
  assert.deepEqual(out.paths, { added: ["sub/README.md"], updated: ["README.md"], deleted: ["docs/viejo.md"] });
  // Sube solo el cambiado y el nuevo; el basename repetido no colisiona (CB-05).
  assert.deepEqual(api.uploads.map((u) => u.rel), ["README.md", "sub/README.md"]);
  assert.deepEqual([api.uploads[0].filename, api.uploads[1].filename], ["README.md", "sub%2FREADME.md"]);
  assert.deepEqual(api.uploads[1].metadata, { title: "sub/README.md", url: "sub/README.md", docSource: "sub/README.md", description: "sub/README.md" });
  assert.ok(api.uploads.every((u) => u.addToWorkspaces === SLUG));
  // La versión anterior del modificado, la ajena con la misma ruta y la del borrado se quitan.
  for (const location of ["custom-documents/readme-v1.txt", "custom-documents/readme-ajeno.txt", "custom-documents/viejo.txt"]) {
    assert.ok(api.embeddings.includes(location), location);
  }
  assert.deepEqual(api.removed, api.embeddings, "lo quitado del workspace también se borra del sistema");
  // El estado queda por ruta: la location nueva, sin el borrado y el intacto conserva la suya.
  const state = readState(root);
  assert.ok(state.documents["README.md"].location.startsWith("custom-documents/README.md"));
  assert.ok(state.documents["sub/README.md"].location.startsWith("custom-documents/sub%2FREADME.md"));
  assert.equal("docs/viejo.md" in state.documents, false);
  assert.equal(state.documents["docs/guia.md"].location, "custom-documents/guia.txt");
  assert.equal(state.documents["AGENTS.md"].location, "custom-documents/agents.txt");
  assert.match(
    readFileSync(join(root, ".git", LOG_FILE), "utf8"),
    /sincronizado: añadidos 1 \(sub\/README\.md\), actualizados 1 \(README\.md\), borrados 1 \(docs\/viejo\.md\)/,
  );
});

test("hook_branch_detection_matches_check_status_detect_base", () => {
  // El bloque de rama base del hook instalado y detect_base de check-status.sh, tal cual.
  const scratch = hookProject();
  const hook = readFileSync(join(scratch, ".git", "hooks", "post-commit"), "utf8");
  const block = hook.slice(hook.indexOf("  base_branch="), hook.indexOf("  current_branch=$(git symbolic-ref"));
  const checkSrc = readFileSync(CHECK_SH, "utf8");
  const fn = checkSrc.slice(checkSrc.indexOf("detect_base() {"), checkSrc.indexOf("# Rama por defecto de origin:"));
  rmSync(scratch, { recursive: true, force: true });
  const detectBaseOf = (root, env = {}) => {
    const r = spawnSync("bash", ["-c", `${fn}\ndetect_base`], { cwd: root, encoding: "utf8", env: { ...process.env, ...env } });
    return { base: r.stdout.trim(), ok: r.status === 0 };
  };
  const hookBaseOf = (root, env = {}) =>
    spawnSync("sh", ["-c", `${block}\nprintf '%s\\n' "$base_branch"`], { cwd: root, encoding: "utf8", env: { ...process.env, ...env } }).stdout.trim();
  const baseRepo = ({ refs = [], symbolicHead = null } = {}) => {
    const root = mkdtempSync(join(tmpdir(), "allm-base-"));
    git(root, ["init", "-q", "-b", "main"]);
    git(root, ["config", "user.email", "t@example.com"]);
    git(root, ["config", "user.name", "T"]);
    writeFileSync(join(root, "f.txt"), "x\n");
    git(root, ["add", "f.txt"]);
    git(root, ["commit", "-q", "-m", "init"]);
    for (const ref of refs) git(root, ["update-ref", `refs/remotes/origin/${ref}`, "HEAD"]);
    if (symbolicHead) git(root, ["symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${symbolicHead}`]);
    return root;
  };
  const cases = [
    { name: "GIT_WORKFLOW_BASE manda", env: { GIT_WORKFLOW_BASE: "main" }, want: "main" },
    { name: "GIT_WORKFLOW_BASE quita origin/", env: { GIT_WORKFLOW_BASE: "origin/staging" }, want: "staging" },
    { name: "GIT_WORKFLOW_BASE inválido: sin base", env: { GIT_WORKFLOW_BASE: "mal clave" }, want: null },
    { name: "origin/staging gana a origin/HEAD y a main", refs: ["staging", "main"], symbolicHead: "main", want: "staging" },
    { name: "origin/HEAD manda sobre main y master", refs: ["troncal", "main", "master"], symbolicHead: "troncal", want: "troncal" },
    { name: "solo origin/main", refs: ["main"], want: "main" },
    { name: "solo origin/master", refs: ["master"], want: "master" },
    { name: "sin remoto: sin base", want: null },
  ];
  for (const c of cases) {
    const root = baseRepo({ refs: c.refs, symbolicHead: c.symbolicHead });
    const fromCheck = detectBaseOf(root, c.env);
    const fromHook = hookBaseOf(root, c.env);
    if (c.want === null) {
      assert.equal(fromCheck.ok, false, c.name);
      assert.equal(fromHook, "", `${c.name}: sin base detectable, el hook no lanza node`);
    } else {
      assert.equal(fromCheck.base, c.want, c.name);
      assert.equal(fromHook, c.want, c.name);
    }
    rmSync(root, { recursive: true, force: true });
  }
});

// --- Escenario 7: Fallo, candado y log ---

test("hook_skips_without_state_and_keeps_docs_rag_independent", async () => {
  // Sin estado ni RAG: nada que hacer, y el hook sale con 0 (CB-06).
  const nada = hookProject();
  assert.deepEqual((await runHook(nada, "post-commit")).lines, [], "sin estado no lanza node para este servicio");
  // Solo docs-rag: reindexa igual que antes, sin AnythingLLM (punto 7).
  const rag = hookProject({ rag: true });
  const ragLines = (await runHook(rag, "post-commit")).lines;
  assert.deepEqual(ragLines.map((l) => /reindex --trigger commit/.test(l)), [true]);
  // Solo AnythingLLM: sincroniza sin docs-rag (punto 7).
  const allm = hookProject({ state: true });
  const allmLines = (await runHook(allm, "post-commit")).lines;
  assert.deepEqual(allmLines.map((l) => /sync --trigger commit/.test(l)), [true]);
  // Los dos servicios a la vez: comprobaciones independientes, sin importar cuál escribe primero.
  const ambos = hookProject({ rag: true, state: true });
  const ambas = (await runHook(ambos, "post-commit", { expect: 2 })).lines;
  assert.equal(ambas.length, 2);
  assert.match(ambas.join("\n"), /reindex --trigger commit/);
  assert.match(ambas.join("\n"), /sync --trigger commit/);
  // En otra rama no se lanza node para AnythingLLM; docs-rag sigue como siempre (punto 6).
  git(ambos, ["checkout", "-q", "-b", "2-feat-cosas"]);
  const enRama = (await runHook(ambos, "post-commit")).lines;
  assert.equal(enRama.length, 1, JSON.stringify(enRama));
  assert.match(enRama[0], /reindex --trigger commit/);
  assert.ok(!enRama.some((l) => /sync/.test(l)), "en otra rama no lanza node para AnythingLLM");
  // post-merge en la base: mismo disparo con merge (punto 6).
  const mergeLines = (await runHook(allm, "post-merge", { expect: 1 })).lines;
  assert.equal(mergeLines.length, 1);
  assert.match(mergeLines[0], /setup-anythingllm\.mjs sync --trigger merge/);
  // La skill está solo en la copia principal: un worktree la encuentra igual (RF-07).
  const main = hookProject({ state: true });
  const wt = join(dirname(main), `${basename(main)}-wt`);
  git(main, ["worktree", "add", "-q", "-b", "wt-demo", wt]);
  const wtLines = (await runHook(wt, "post-commit", { env: { GIT_WORKFLOW_BASE: "wt-demo" }, expect: 1, hookDir: join(main, ".git", "hooks") })).lines;
  assert.equal(wtLines.length, 1);
  assert.equal(
    realpathSync(wtLines[0].split(" ")[0]),
    realpathSync(join(main, ".agents/skills/setup-anythingllm/scripts/setup-anythingllm.mjs")),
    "busca primero en el worktree y después en la copia principal",
  );
  assert.match(wtLines[0], /sync --trigger commit/);
});

test("sync_is_nonblocking_and_retries_after_api_failure", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n" },
  });
  writeState(root, { workspace: SLUG, commit: null, documents: { "README.md": { hash: "viejo", location: "custom-documents/viejo.txt" } } });
  writeFileSync(join(root, "README.md"), "# Demo editado\n");
  const statusBefore = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).stdout;
  // AnythingLLM no responde: sale sin error, anota el motivo y conserva lo pendiente (CB-03, punto 8).
  // El preflight del collector es quien lo detecta ahora, antes de tocar el workspace (RF-01).
  const failed = JSON.parse(await run(["sync", "--root", root], { fetchFn: fakeApi({ down: true, workspaceExists: true }).fn }));
  assert.equal(failed.outcome, "failed");
  assert.match(failed.reason, /AnythingLLM no está disponible: GET \/v1\/document\/accepted-file-types respondió sin respuesta/);
  assert.equal(readState(root).outcome, "failed");
  assert.deepEqual(readState(root).documents, { "README.md": { hash: "viejo", location: "custom-documents/viejo.txt" } }, "lo pendiente queda para reintentar");
  assert.match(readFileSync(join(root, ".git", LOG_FILE), "utf8"), /fallido: AnythingLLM no está disponible/);
  assert.equal(spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).stdout, statusBefore, "git status queda igual: nada versionado");
  // Al volver el servicio, sube lo pendiente.
  const api = fakeApi({ workspaceExists: true });
  const retry = JSON.parse(await run(["sync", "--root", root], { fetchFn: api.fn }));
  assert.equal(retry.outcome, "synced");
  assert.deepEqual(retry.files, { added: 0, updated: 1, deleted: 0 });
  assert.deepEqual(api.uploads.map((u) => u.rel), ["README.md"]);
});

test("sync_recovers_dead_lock_and_serializes_runs", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n" },
  });
  // Candado vivo: no se esperan dos sincronizaciones a la vez y el candado no se toca.
  mkdirSync(join(root, ".git"), { recursive: true });
  writeFileSync(join(root, ".git", LOCK_FILE), `${process.pid}\n`, { flag: "wx" });
  const api = fakeApi({ workspaceExists: true });
  const skipped = JSON.parse(await run(["sync", "--root", root], { fetchFn: api.fn }));
  assert.equal(skipped.outcome, "skipped");
  assert.match(skipped.reason, /otro sync en marcha/);
  assert.equal(readFileSync(join(root, ".git", LOCK_FILE), "utf8"), `${process.pid}\n`, "el candado vivo queda intacto");
  assert.equal(api.calls.length, 0, "no llega a llamar a la API");
  assert.match(readFileSync(join(root, ".git", LOG_FILE), "utf8"), /saltado: otro sync en marcha/);
  // Candado de un proceso que ya no existe: se retira y se sigue (CB-06).
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]);
  writeFileSync(join(root, ".git", LOCK_FILE), `${dead.stdout}\n`);
  const ok = JSON.parse(await run(["sync", "--root", root], { fetchFn: api.fn }));
  assert.equal(ok.outcome, "synced");
  assert.ok(api.uploads.length > 0, "pasó del candado muerto y sincronizó");
  assert.ok(!existsSync(join(root, ".git", LOCK_FILE)), "el candado se quita al terminar");
});

test("api_key_is_never_written_to_output_log_or_sync_state", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n" },
  });
  const outs = [];
  outs.push(await run(["apply", "--root", root], { probe: fakeDocker().fn, fetchFn: fakeApi().fn, sleep: async () => {} }));
  outs.push(await run(["detect", "--root", root], { probe: fakeDocker().fn, fetchFn: fakeApi({ workspaceExists: true }).fn }));
  outs.push(await run(["sync", "--root", root], { fetchFn: fakeApi({ workspaceExists: true }).fn }));
  for (const out of outs) assert.ok(!out.includes(KEY), "ninguna salida lleva la clave");
  // Estado, candado y log viven en .git y nunca llevan la clave.
  for (const rel of [STATE_FILE, LOG_FILE]) {
    assert.ok(!readFileSync(join(root, ".git", rel), "utf8").includes(KEY), rel);
  }
  // Ningún otro fichero del proyecto la lleva: solo el .env, que escribe la persona.
  for (const rel of walk(root)) {
    if (String(rel) === ".env") continue;
    assert.ok(!readFileSync(join(root, String(rel)), "utf8").includes(KEY), String(rel));
  }
  assert.match(readFileSync(join(root, ".env"), "utf8"), new RegExp(`^${API_KEY_VAR}=${KEY}$`, "m"), "el .env conserva la clave tal cual");
  // Si la clave no valida, el error dice el HTTP sin el valor.
  const rechazo = project({ env: `ANYTHINGLLM_API_KEY=${KEY}\n`, gitignore: ".env\n", files: {} });
  await assert.rejects(
    run(["apply", "--root", rechazo], { probe: fakeDocker().fn, fetchFn: fakeApi({ auth: false }).fn, sleep: async () => {} }),
    (e) => e instanceof SetupAnythingLlmError && e.code === 5 && /HTTP 401/.test(e.message) && !e.message.includes(KEY),
  );
});

test("log_never_contains_api_key", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n" },
  });
  // Tres desenlaces: sincronizado, saltado por candado vivo y fallido sin conexión.
  const api = fakeApi({ workspaceExists: true });
  await run(["sync", "--root", root], { fetchFn: api.fn });
  mkdirSync(join(root, ".git"), { recursive: true });
  writeFileSync(join(root, ".git", LOCK_FILE), `${process.pid}\n`, { flag: "wx" });
  await run(["sync", "--root", root], { fetchFn: api.fn });
  rmSync(join(root, ".git", LOCK_FILE));
  await run(["sync", "--root", root], { fetchFn: fakeApi({ down: true, workspaceExists: true }).fn });
  const log = readFileSync(join(root, ".git", LOG_FILE), "utf8");
  assert.ok(!log.includes(KEY), "el log nunca lleva la clave");
  for (const kind of [/sincronizado: /, /saltado: otro sync en marcha/, /fallido: /]) assert.match(log, kind);
  assert.ok(!readFileSync(join(root, ".git", STATE_FILE), "utf8").includes(KEY), "el estado tampoco");
  // Y si un mensaje ajeno trajera la clave, sale tapada.
  assert.equal(redact(`Bearer ${KEY} rechazado`, KEY), "Bearer **** rechazado");
});

// --- Escenario de revisión: rechazos por fichero, reintento por hash y fallos globales ---

test("sync_marks_rejected_file_and_continues_uploading_later_files", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "git@github.com:venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n", "docs/vacio.md": "", "docs/z.md": "# Zeta\n" },
  });
  // El estado conocía una versión anterior de docs/vacio.md: hay que quitarla del workspace aunque la subida falle.
  writeState(root, {
    workspace: SLUG,
    commit: null,
    documents: { "docs/vacio.md": { hash: "anterior", location: "custom-documents/vacio-viejo.txt" } },
  });
  const api = fakeApi({ workspaceExists: true, reject: { "docs/vacio.md": { status: 500, body: { success: false } } } });
  const out = JSON.parse(await run(["sync", "--root", root], { fetchFn: api.fn }));
  // El rechazo es solo de ese fichero: el resultado global sigue siendo synced (RF-01, RF-04).
  assert.equal(out.outcome, "synced");
  assert.deepEqual(out.failed, { count: 1, paths: ["docs/vacio.md"] });
  // La cola no se corta: docs/z.md se sube aunque docs/vacio.md, antes en orden alfabético, haya fallado.
  assert.deepEqual(api.uploads.map((u) => u.rel), ["README.md", "docs/vacio.md", "docs/z.md"]);
  // La versión anterior de la ruta rechazada se quita del workspace (RF-01).
  assert.ok(api.embeddings.includes("custom-documents/vacio-viejo.txt"), "la ruta anterior se quita del workspace");
  assert.deepEqual(api.removed, api.embeddings, "y también se borra del sistema");
  // El estado guarda el rechazo con su hash y su motivo; los demás quedan subidos con su location.
  const state = readState(root);
  assert.deepEqual(Object.keys(state.documents), ["README.md", "docs/vacio.md", "docs/z.md"]);
  assert.equal(state.documents["docs/vacio.md"].hash, hash(root, "docs/vacio.md"));
  assert.match(state.documents["docs/vacio.md"].failed, /HTTP 500/);
  assert.ok(state.documents["README.md"].location.startsWith("custom-documents/README.md"));
  assert.ok(state.documents["docs/z.md"].location.startsWith("custom-documents/docs%2Fz.md"));
});

test("sync_skips_same_failed_hash_and_retries_changed_content", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "git@github.com:venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n", "docs/vacio.md": "", "docs/z.md": "# Zeta\n" },
  });
  writeState(root, {
    workspace: SLUG,
    commit: null,
    documents: {
      "README.md": { hash: hash(root, "README.md"), location: "custom-documents/README.md.txt" },
      "docs/vacio.md": { hash: hash(root, "docs/vacio.md"), failed: "HTTP 500" },
      "docs/z.md": { hash: hash(root, "docs/z.md"), location: "custom-documents/docs%2Fz.md.txt" },
    },
  });
  // Segunda sincronización sin cambios: el hash fallido no se reintenta y el resto está intacto (RF-02).
  const api = fakeApi({ workspaceExists: true });
  const first = JSON.parse(await run(["sync", "--root", root], { fetchFn: api.fn }));
  assert.equal(first.outcome, "synced");
  assert.deepEqual(api.uploads, [], "no llama a upload");
  assert.deepEqual(first.failed, { count: 1, paths: ["docs/vacio.md"] }, "el rechazo sigue visible");
  assert.match(readFileSync(join(root, ".git", LOG_FILE), "utf8"), /sincronizado: sin cambios, failed 1 \(docs\/vacio\.md\)/);
  const kept = readState(root).documents["docs/vacio.md"];
  assert.equal(kept.hash, hash(root, "docs/vacio.md"));
  assert.match(kept.failed, /HTTP 500/);
  // El contenido cambia y con él el hash: se reintenta la subida y el estado fallido se sustituye (RF-02).
  writeFileSync(join(root, "docs/vacio.md"), "# Ahora tiene contenido\n");
  const retryApi = fakeApi({ workspaceExists: true });
  const second = JSON.parse(await run(["sync", "--root", root], { fetchFn: retryApi.fn }));
  assert.equal(second.outcome, "synced");
  assert.deepEqual(retryApi.uploads.map((u) => u.rel), ["docs/vacio.md"], "solo reintenta el fichero cambiado");
  assert.deepEqual(second.failed, { count: 0, paths: [] });
  const entry = readState(root).documents["docs/vacio.md"];
  assert.equal("failed" in entry, false);
  assert.equal(entry.hash, hash(root, "docs/vacio.md"));
  assert.ok(entry.location.startsWith("custom-documents/docs%2Fvacio.md"));
});

test("sync_stops_on_network_error_and_auth_statuses", async () => {
  // Sin respuesta o con HTTP 401/403, toda la sincronización se interrumpe: no son rechazos por fichero (RF-03).
  const cases = [
    { name: "sin respuesta al subir", reject: { "README.md": { down: true } }, reason: /no responde/ },
    { name: "HTTP 401 al subir", reject: { "README.md": { status: 401, body: {} } }, reason: /HTTP 401/ },
    { name: "HTTP 403 al subir", reject: { "README.md": { status: 403, body: {} } }, reason: /HTTP 403/ },
  ];
  for (const c of cases) {
    const root = project({
      env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
      gitignore: ".env\n",
      remote: "git@github.com:venturars/delivery-workflow.git",
      files: { "README.md": "# Demo\n", "docs/z.md": "# Zeta\n" },
    });
    writeState(root, {
      workspace: SLUG,
      commit: null,
      documents: { "README.md": { hash: "viejo", location: "custom-documents/readme-viejo.txt" } },
    });
    const api = fakeApi({ workspaceExists: true, reject: c.reject });
    const out = JSON.parse(await run(["sync", "--root", root], { fetchFn: api.fn }));
    assert.equal(out.outcome, "failed", c.name);
    assert.match(out.reason, c.reason, c.name);
    assert.equal(out.failed, undefined, `${c.name}: el error global no se presenta como rechazo por fichero`);
    // La cola se corta: docs/z.md, después en orden alfabético, nunca se intenta.
    assert.deepEqual(api.uploads.map((u) => u.rel), ["README.md"], `${c.name}: la cola se corta antes de docs/z.md`);
    // El error no queda como fallo aislado: el estado conserva la entrada anterior y marca outcome failed.
    const state = readState(root);
    assert.equal(state.outcome, "failed", c.name);
    assert.deepEqual(
      state.documents,
      { "README.md": { hash: "viejo", location: "custom-documents/readme-viejo.txt" } },
      `${c.name}: sin failed por documento, lo pendiente queda para reintentar`,
    );
    assert.match(readFileSync(join(root, ".git", LOG_FILE), "utf8"), /fallido: /);
  }
});

test("sync_reports_failed_count_and_paths_and_detect_counts_failed_files", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n", "docs/vacio.md": "", "docs/z.md": "# Zeta\n" },
  });
  // Un 200 sin location también es un rechazo del fichero (CB-01) y no corta la cola (RF-01).
  const api = fakeApi({ workspaceExists: true, reject: { "docs/vacio.md": { status: 200, body: { success: true, documents: [] } } } });
  const out = JSON.parse(await run(["sync", "--root", root], { fetchFn: api.fn }));
  assert.equal(out.outcome, "synced");
  assert.deepEqual(out.failed, { count: 1, paths: ["docs/vacio.md"] });
  assert.match(readFileSync(join(root, ".git", LOG_FILE), "utf8"), /failed 1 \(docs\/vacio\.md\)/);
  // detect informa del recuento de ficheros en failed sin enseñar la clave (RF-04, RNF-03).
  const docker = fakeDocker({ container: { status: "Up 2 hours", image: IMAGE, ports: "127.0.0.1:3001->3001/tcp" } });
  const r = JSON.parse(await run(["detect", "--root", root], { probe: docker.fn, fetchFn: api.fn }));
  assert.equal(r.sync.failed, 1, "detect cuenta los ficheros fallidos");
  assert.equal(r.sync.last.failed.count, 1);
  assert.ok(!JSON.stringify(r).includes(KEY), "la salida no lleva la clave");
});

// --- Escenario de revisión 2: disponibilidad del collector y reintentos de apply ---

test("sync_skips_all_mutations_when_accepted_file_types_is_not_ready", async () => {
  // Sin 200 del endpoint de tipos aceptados, sync no toca nada: ni sube, ni borra, ni marca (RF-01, CB-01).
  for (const status of [404, 503]) {
    const root = project({
      env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
      gitignore: ".env\n",
      remote: "git@github.com:venturars/delivery-workflow.git",
      files: { "README.md": "# Demo\n", "docs/vacio.md": "", "docs/nuevo.md": "# Nuevo\n" },
    });
    const initial = {
      "README.md": { hash: hash(root, "README.md"), location: "custom-documents/README.md.txt" },
      "docs/vacio.md": { hash: hash(root, "docs/vacio.md"), failed: "HTTP 500" },
    };
    writeState(root, { workspace: SLUG, commit: null, documents: initial });
    const api = fakeApi({ workspaceExists: true, acceptedFileTypes: { status } });
    // run resuelve: el comando sale con 0 aunque no sincronice.
    const out = JSON.parse(await run(["sync", "--root", root], { fetchFn: api.fn }));
    assert.ok(!JSON.stringify(out).includes(KEY), `HTTP ${status}: la salida no lleva la clave`);
    assert.equal(out.outcome, "failed", `HTTP ${status}`);
    assert.match(out.reason, new RegExp(`accepted-file-types respondió HTTP ${status}`), `HTTP ${status}`);
    // La única llamada a la API es el preflight, con la clave y antes de cualquier mutación.
    assert.deepEqual(api.calls, [
      { method: "GET", path: "/api/v1/document/accepted-file-types", auth: `Bearer ${KEY}` },
    ], `HTTP ${status}: nada más se consulta`);
    assert.deepEqual([api.uploads, api.embeddings, api.removed], [[], [], []], `HTTP ${status}: ni sube ni borra`);
    // El estado conserva documents tal cual, con el failed previo incluido, y anota el motivo en el log.
    const state = readState(root);
    assert.equal(state.outcome, "failed", `HTTP ${status}`);
    assert.deepEqual(state.documents, initial, `HTTP ${status}: documents queda igual`);
    assert.match(readFileSync(join(root, ".git", LOG_FILE), "utf8"), /fallido: AnythingLLM no está disponible/);
  }
});

test("sync_stops_on_collector_not_online_without_marking_file_failed", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "git@github.com:venturars/delivery-workflow.git",
    files: { "docs/a.md": "# A\n", "docs/ok.md": "# OK\n", "docs/z.md": "# Zeta\n" },
  });
  const initial = { "docs/ok.md": { hash: hash(root, "docs/ok.md"), location: "custom-documents/docs%2Fok.md.txt" } };
  writeState(root, { workspace: SLUG, commit: null, documents: initial });
  // El preflight pasa, pero al subir el collector contesta 5xx «not online» (RF-03, CB-02).
  const api = fakeApi({
    workspaceExists: true,
    reject: { "docs/a.md": { status: 500, body: { success: false, error: "Document processing API is not online. Please wait a moment." } } },
  });
  const out = JSON.parse(await run(["sync", "--root", root], { fetchFn: api.fn }));
  assert.equal(out.outcome, "failed");
  assert.match(out.reason, /no está procesando documentos/);
  assert.match(out.reason, /not online/i);
  assert.equal(out.failed, undefined, "el fallo de conexión no se presenta como rechazo por fichero");
  // La cola se corta: docs/z.md, después en orden alfabético, nunca se intenta.
  assert.deepEqual(api.uploads.map((u) => u.rel), ["docs/a.md"]);
  // Nada queda marcado como failed: el estado de documentos queda intacto para reintentar.
  const state = readState(root);
  assert.equal(state.outcome, "failed");
  assert.deepEqual(state.documents, initial, "sin failed por documento, lo pendiente queda para reintentar");
  assert.match(readFileSync(join(root, ".git", LOG_FILE), "utf8"), /fallido: .*no está procesando documentos/);
});

test("apply_waits_for_collector_and_retries_failed_hash", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n", "docs/vacio.md": "# Con contenido\n" },
  });
  writeState(root, {
    workspace: SLUG,
    commit: null,
    documents: {
      "README.md": { hash: hash(root, "README.md"), location: "custom-documents/README.md.txt" },
      "docs/vacio.md": { hash: hash(root, "docs/vacio.md"), failed: "HTTP 500" },
    },
  });
  // El collector tarda: las dos primeras consultas responden 503 y la tercera ya 200 (RF-02, escenario 3).
  const docker = fakeDocker({ container: { status: "Up 2 hours", image: IMAGE, ports: "127.0.0.1:3001->3001/tcp" } });
  const api = fakeApi({ workspaceExists: true, notReadyTimes: 2 });
  const sleeps = [];
  const out = await run(["apply", "--root", root], {
    probe: docker.fn,
    fetchFn: api.fn,
    sleep: async (ms) => sleeps.push(ms),
    timeoutMs: 60000,
  });
  assert.ok(!out.includes(KEY), "la salida no lleva la clave");
  const r = JSON.parse(out);
  assert.deepEqual(r.warnings, [], "con el collector a tiempo no hay avisos");
  // Espera con la misma pausa que /v1/auth: dos 503, dos pausas de 1000 y a la tercera pasa (RF-02).
  assert.deepEqual(api.accepted, [503, 503, 200, 200], "tres consultas de espera y el preflight del sync");
  assert.deepEqual(sleeps, [1000, 1000], "la pausa es la misma que usa la espera de autenticación");
  // No carga antes del 200: la subida llega después de la tercera consulta al endpoint.
  const acceptedIdx = api.calls.map((c, i) => (c.path === "/api/v1/document/accepted-file-types" ? i : -1)).filter((i) => i >= 0);
  const firstUpload = api.calls.findIndex((c) => c.path === "/api/v1/document/upload");
  assert.ok(firstUpload > acceptedIdx[2], "la carga inicial espera al primer 200 del collector");
  // apply reintenta el failed aunque el hash no haya cambiado y, al aceptarse, deja de estar en failed (RF-04).
  assert.equal(r.sync.outcome, "synced");
  assert.deepEqual(r.sync.paths, { added: [], updated: ["docs/vacio.md"], deleted: [] });
  assert.deepEqual(api.uploads.map((u) => u.rel), ["docs/vacio.md"]);
  assert.deepEqual(r.sync.failed, { count: 0, paths: [] });
  const entry = readState(root).documents["docs/vacio.md"];
  assert.equal("failed" in entry, false);
  assert.ok(entry.location.startsWith("custom-documents/docs%2Fvacio.md"));
  // Si el 200 nunca llega dentro del plazo, apply lo dice y no carga nada (RF-02, CB-03).
  const nunca = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n" },
  });
  const dockerNunca = fakeDocker({ container: { status: "Up 2 hours", image: IMAGE, ports: "127.0.0.1:3001->3001/tcp" } });
  const apiNunca = fakeApi({ workspaceExists: true, acceptedFileTypes: { status: 503 } });
  const r2 = JSON.parse(
    await run(["apply", "--root", nunca], { probe: dockerNunca.fn, fetchFn: apiNunca.fn, sleep: async () => {}, timeoutMs: 0 }),
  );
  assert.equal(r2.sync.outcome, "skipped");
  assert.match(r2.sync.reason, /no respondió 200 en GET \/v1\/document\/accepted-file-types \(HTTP 503\)/);
  assert.match(r2.warnings.join("\n"), /No se ha iniciado la carga inicial/);
  assert.deepEqual(apiNunca.uploads, [], "sin 200 no se carga nada");
  assert.equal(apiNunca.accepted.length, 1, "el plazo vencido corta la espera tras una consulta");
  assert.ok(!existsSync(join(nunca, ".git", STATE_FILE)), "apply sin carga no deja estado de sincronización");
});

test("hook_sync_keeps_skipping_same_failed_hash", async () => {
  // La llamada del hook no lleva opción de reintentos y la CLI tampoco la ofrece (RF-04, escenario 4).
  const hooked = hookProject({ state: true });
  const lines = (await runHook(hooked, "post-commit", { expect: 1 })).lines;
  const syncLine = lines.find((l) => /sync --trigger commit/.test(l)) ?? "";
  assert.match(syncLine, /setup-anythingllm\.mjs sync --trigger commit$/);
  assert.doesNotMatch(syncLine, /retry/i, "el hook no pide reintentos");
  assert.throws(() => parseArgs(["sync", "--trigger", "commit", "--retry-failed", "1"]), (e) => e.code === 2 && /Argumento desconocido/.test(e.message));
  rmSync(hooked, { recursive: true, force: true });
  // Con el collector listo, el sync de hooks sigue sin reintentar el hash fallido sin cambios.
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "git@github.com:venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n", "docs/vacio.md": "" },
  });
  writeState(root, {
    workspace: SLUG,
    commit: null,
    documents: {
      "README.md": { hash: hash(root, "README.md"), location: "custom-documents/README.md.txt" },
      "docs/vacio.md": { hash: hash(root, "docs/vacio.md"), failed: "HTTP 500" },
    },
  });
  const api = fakeApi({ workspaceExists: true });
  const out = JSON.parse(await run(["sync", "--root", root, "--trigger", "commit"], { fetchFn: api.fn }));
  assert.deepEqual(api.accepted, [200], "el collector está listo y el preflight pasa");
  assert.deepEqual(api.uploads, [], "no vuelve a subir el fichero fallido con el mismo hash");
  assert.deepEqual(out.failed, { count: 1, paths: ["docs/vacio.md"] });
  const kept = readState(root).documents["docs/vacio.md"];
  assert.match(kept.failed, /HTTP 500/);
  assert.equal(kept.hash, hash(root, "docs/vacio.md"));
});

// --- Escenario 8: Persistencia y reconstrucción ---

test("container_recreation_reuses_volume_and_storage_env", async () => {
  // Contenedor parado con el puerto ocupado por otro programa: se recrea con el mismo volumen (punto 9).
  const docker = fakeDocker({ container: { status: "Exited (0) 2 minutes ago", image: IMAGE, ports: "" } });
  const out = await ensureContainer({ port: 3002, probe: docker.fn, recreate: true });
  assert.equal(out.result, "created");
  assert.deepEqual(docker.calls.map((c) => c.args[0]), ["ps", "rm", "run"], "retira el parado y crea otro");
  const runArgs = docker.calls.find((c) => c.args[0] === "run").args;
  assert.ok(runArgs.includes(`${VOLUME_NAME}:/app/server/storage`), "el mismo volumen conserva base de datos, documentos y workspaces");
  assert.ok(runArgs.includes("STORAGE_DIR=/app/server/storage"));
  assert.ok(runArgs.includes(ENTRYPOINT_WRAPPER), "recrea con el mismo enlace del .env del volumen");
  assert.match(ENTRYPOINT_WRAPPER, /ln -s "\$STORAGE_DIR\/\.env" \/app\/server\/\.env/);
  assert.match(ENTRYPOINT_WRAPPER, /exec \/bin\/bash \/usr\/local\/bin\/docker-entrypoint\.sh/);
  assert.ok(runArgs.includes("UID=1000") && runArgs.includes("GID=1000"));
  assert.ok(!runArgs.join(" ").includes(":latest"), "imagen fijada, sin latest");
  // Parado sin conflicto de puerto: solo se arranca y reutiliza.
  const docker2 = fakeDocker({ container: { status: "Exited (0) 2 minutes ago", image: IMAGE, ports: "127.0.0.1:3001->3001/tcp" } });
  const started = await ensureContainer({ port: 3001, probe: docker2.fn });
  assert.equal(started.result, "started");
  assert.deepEqual(docker2.calls.map((c) => c.args[0]), ["ps", "start"]);
  // host-gateway para Ollama solo en Linux; el puerto, siempre en loopback.
  assert.ok(dockerRunArgs(3001, { platform: "linux" }).includes("host.docker.internal:host-gateway"));
  assert.ok(!dockerRunArgs(3001, { platform: "darwin" }).some((a) => /host-gateway/.test(a)));
  assert.ok(dockerRunArgs(3001, { platform: "darwin" }).includes("127.0.0.1:3001:3001"));
});

test("sync_rebuilds_missing_workspace", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n", "docs/guia.md": "# Guía\n" },
  });
  // El workspace desapareció (p. ej. volumen borrado): carga completa desde cero (CB-04, punto 9).
  writeState(root, {
    workspace: SLUG,
    commit: null,
    documents: {
      "README.md": { hash: hash(root, "README.md"), location: "custom-documents/viejo.txt" },
      "docs/borrado.md": { hash: "x", location: "custom-documents/borrado.txt" },
    },
  });
  const api = fakeApi({ workspaceExists: false });
  const out = JSON.parse(await run(["sync", "--root", root], { fetchFn: api.fn }));
  assert.equal(out.outcome, "synced");
  assert.ok(api.calls.some((c) => c.method === "POST" && c.path === "/api/v1/workspace/new"), "recrea el workspace");
  assert.deepEqual(api.uploads.map((u) => u.rel), ["README.md", "docs/guia.md"], "carga completa");
  assert.deepEqual(api.embeddings, [], "sin borrados: reconstruye desde cero");
  const state = readState(root);
  assert.equal("docs/borrado.md" in state.documents, false);
  assert.ok(state.documents["README.md"].location.startsWith("custom-documents/README.md"));
});

// --- Escenario 9: Reset limitado ---

test("reset_deletes_only_current_workspace_and_sync_state", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n" },
  });
  writeState(root, { workspace: SLUG, documents: {} });
  const api = fakeApi({ workspaceExists: true });
  const out = await run(["reset", "--root", root], { fetchFn: api.fn });
  assert.ok(!out.includes(KEY), "la salida no lleva la clave");
  const r = JSON.parse(out);
  assert.deepEqual(r.workspace, { name: SLUG, slug: SLUG, result: "deleted" });
  assert.deepEqual(r.state, { file: STATE_FILE, result: "removed" });
  assert.deepEqual(api.deletes, [SLUG], "solo borra el workspace de este proyecto");
  assert.ok(api.calls.every((c) => c.method === "DELETE"), "ni contenedor ni volumen: reset no toca Docker");
  assert.ok(!existsSync(join(root, ".git", STATE_FILE)));
  // Un workspace que ya no existe también cierra el reset (CB-04).
  writeState(root, { workspace: SLUG, documents: {} });
  const missing = JSON.parse(await run(["reset", "--root", root], { fetchFn: fakeApi({ workspaceExists: false }).fn }));
  assert.deepEqual([missing.workspace.result, missing.state.result], ["missing", "removed"]);
  // Si el borrado falla, conserva el estado local para reintentar (CB-04).
  writeState(root, { workspace: SLUG, documents: {} });
  await assert.rejects(
    run(["reset", "--root", root], { fetchFn: fakeApi({ workspaceExists: true, deleteStatus: 500 }).fn }),
    (e) => e instanceof SetupAnythingLlmError && e.code === 5 && /se conserva el estado local para reintentar/.test(e.message),
  );
  assert.ok(existsSync(join(root, ".git", STATE_FILE)), "el estado queda para reintentar");
  // Sin clave, no borra nada.
  const sinClave = project({ gitignore: ".env\n" });
  const apiNada = fakeApi();
  await assert.rejects(run(["reset", "--root", sinClave], { fetchFn: apiNada.fn }), (e) => e.code === 2 && /Falta ANYTHINGLLM_API_KEY/.test(e.message));
  assert.deepEqual(apiNada.deletes, []);
});

// --- Escenario 10: Independencia del ciclo ---

test("hooks_do_not_modify_check_status_contract", () => {
  const root = mkdtempSync(join(tmpdir(), "allm-status-"));
  git(root, ["init", "-q", "-b", "1-feat-demo"]);
  git(root, ["remote", "add", "origin", "https://github.com/venturars/delivery-workflow.git"]);
  const env = { ...process.env, GITHUB_TOKEN: "", GH_TOKEN: "", GIT_WORKFLOW_TOOL: "claude", GIT_WORKFLOW_BASE: "main" };
  const status = (args) => spawnSync(CHECK_SH, args, { cwd: root, encoding: "utf8", env }).stdout;
  const sinHooks = status([]);
  const gatesAntes = status(["--gates"]);
  assert.match(sinHooks, /^Hooks de git: faltan$/m);
  assert.equal(spawnSync("bash", [HOOKS_SH], { cwd: root, encoding: "utf8" }).status, 0, "instala los hooks ampliados");
  const conHooks = status([]);
  const gatesDespues = status(["--gates"]);
  const sinLineaDeHooks = (text) => text.split(/\r?\n/).filter((line) => !/^Hooks de git:/.test(line));
  assert.deepEqual(sinLineaDeHooks(conHooks), sinLineaDeHooks(sinHooks), "la salida por defecto mantiene sus líneas");
  assert.deepEqual(sinLineaDeHooks(gatesDespues), sinLineaDeHooks(gatesAntes), "--gates mantiene sus líneas");
  assert.match(conHooks, /^Hooks de git: instalados$/m, "solo puede variar el valor de la línea de hooks");
  assert.doesNotMatch(conHooks + gatesDespues, /anythingllm/i, "check-status no menciona el servicio nuevo");
  assert.doesNotMatch(readFileSync(CHECK_SH, "utf8"), /anythingllm/i, "ni una compuerta nueva en check-status.sh");
});

// --- Escenario 12: Aplicar antes de configurar la clave ---

test("apply_without_api_key_starts_container_before_workspace", async () => {
  // Sin .env y .gitignore sin protegerlo: crea el contenedor, escribe la línea de URL y culpa de la clave (RF-03).
  const sinEnv = project({ gitignore: "node_modules\n" });
  const dockerCrea = fakeDocker();
  const apiNada = fakeApi();
  await assert.rejects(
    run(["apply", "--root", sinEnv], { probe: dockerCrea.fn, fetchFn: apiNada.fn }),
    (e) =>
      e instanceof SetupAnythingLlmError && e.code === 2 &&
      /Falta ANYTHINGLLM_API_KEY en el \.env/.test(e.message) &&
      /\.env no está en \.gitignore/.test(e.message) &&
      /no se ha creado el workspace/.test(e.message),
  );
  assert.ok(dockerCrea.calls.some((c) => c.args[0] === "run"), "crea el contenedor antes de exigir la clave");
  assert.equal(apiNada.calls.length, 0, "sin clave no llama a la API");
  assert.match(readFileSync(join(sinEnv, ".env"), "utf8"), /^ANYTHINGLLM_URL=http:\/\/127\.0\.0\.1:2556$/m, "la URL se escribe aunque falte la clave");
  assert.ok(!readFileSync(join(sinEnv, ".env"), "utf8").includes(API_KEY_VAR), "la clave la escribe la persona, no apply");
  assert.ok(!existsSync(join(sinEnv, ".git", STATE_FILE)), "no deja estado de sincronización");
  // Contenedor parado y .env sin clave: lo arranca y se detiene antes del workspace.
  const sinClave = project({ env: "OTRA=1\n", gitignore: ".env\n" });
  const dockerArranca = fakeDocker({ container: { status: "Exited (0) 5 minutes ago", image: IMAGE, ports: "" } });
  await assert.rejects(
    run(["apply", "--root", sinClave], { probe: dockerArranca.fn, fetchFn: apiNada.fn }),
    (e) =>
      e instanceof SetupAnythingLlmError && e.code === 2 &&
      /Falta ANYTHINGLLM_API_KEY/.test(e.message) &&
      !/\.gitignore/.test(e.message),
  );
  assert.ok(dockerArranca.calls.some((c) => c.args[0] === "start"), "arranca el contenedor aunque falte la clave");
  assert.ok(!dockerArranca.calls.some((c) => c.args[0] === "run"), "no recrea el contenedor existente");
  assert.equal(apiNada.calls.length, 0, "sin clave tampoco llega a llamar a la API");
  assert.ok(!existsSync(join(sinClave, ".git", STATE_FILE)), "no deja estado de sincronización");
});

test("apply_with_api_key_continues_to_workspace", async () => {
  // La pasada sin clave dejó el contenedor listo; al escribir la clave, apply continúa hasta el workspace.
  const root = project({ gitignore: ".env\n", remote: "https://github.com/venturars/delivery-workflow.git", files: { "README.md": "# Demo\n" } });
  const dockerPre = fakeDocker();
  await assert.rejects(run(["apply", "--root", root], { probe: dockerPre.fn, fetchFn: fakeApi().fn }), /Falta ANYTHINGLLM_API_KEY en el \.env/);
  assert.ok(dockerPre.calls.some((c) => c.args[0] === "run"), "la pasada sin clave prepara el contenedor");
  assert.match(readFileSync(join(root, ".env"), "utf8"), /^ANYTHINGLLM_URL=http:\/\/127\.0\.0\.1:2556$/m, "la pasada sin clave deja la URL escrita");
  // La persona escribe la clave a mano en el .env y repite apply.
  writeFileSync(join(root, ".env"), `ANYTHINGLLM_API_KEY=${KEY}\n`);
  const dockerUp = fakeDocker({ container: { status: "Up 2 hours", image: IMAGE, ports: "127.0.0.1:3001->3001/tcp" } });
  const api = fakeApi();
  const out = await run(["apply", "--root", root], { probe: dockerUp.fn, fetchFn: api.fn, sleep: async () => {} });
  assert.ok(!out.includes(KEY), "la salida no lleva la clave");
  const r = JSON.parse(out);
  assert.equal(r.container.result, "reused");
  assert.ok(!dockerUp.calls.some((c) => c.args[0] === "run"), "no crea otro contenedor");
  assert.deepEqual([r.workspace.slug, r.workspace.result], [SLUG, "created"]);
  assert.ok(api.calls.some((c) => c.method === "POST" && c.path === "/api/v1/workspace/new"), "continúa hasta crear el workspace");
  assert.equal(r.hooks.ok, true);
  assert.equal(r.sync.outcome, "synced");
  assert.equal(readFileSync(join(root, ".env"), "utf8"), `ANYTHINGLLM_API_KEY=${KEY}\nANYTHINGLLM_URL=http://127.0.0.1:3001\n`, "el .env gana la URL del contenedor reusado");
});

test("apply_reloads_everything_when_it_creates_the_workspace", async () => {
  // Estado al día de una vida anterior + workspace borrado (p. ej., volumen nuevo): apply crea el
  // workspace vacío y la carga inicial es completa; el estado viejo describe un workspace que ya no está.
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n", "docs/guia.md": "# Guía\n" },
  });
  const docker = fakeDocker({ container: { status: "Up 2 hours", image: IMAGE, ports: "127.0.0.1:3001->3001/tcp" } });
  // Primera vida: el workspace existe y queda estado al día.
  const vida1 = fakeApi({ workspaceExists: true, documents: [] });
  const out1 = JSON.parse(await run(["apply", "--root", root], { probe: docker.fn, fetchFn: vida1.fn, sleep: async () => {} }));
  assert.equal(out1.workspace.result, "reused");
  assert.deepEqual(out1.sync.paths.added.sort(), ["README.md", "docs/guia.md"], "la primera carga sube todo");
  const state1 = JSON.parse(readFileSync(join(root, ".git", STATE_FILE), "utf8"));
  assert.equal(Object.keys(state1.documents).length, 2, "queda estado con las dos rutas");
  // Volumen borrado: el workspace ya no existe, apply lo crea y debe recargar aunque el estado diga «sincronizado».
  const volumenNuevo = fakeApi({ workspaceExists: false });
  const out2 = JSON.parse(await run(["apply", "--root", root], { probe: docker.fn, fetchFn: volumenNuevo.fn, sleep: async () => {} }));
  assert.equal(out2.workspace.result, "created");
  assert.equal(out2.sync.outcome, "synced");
  assert.deepEqual(out2.sync.paths.added.sort(), ["README.md", "docs/guia.md"], "al crear el workspace recarga todo, no «sin cambios»");
  assert.deepEqual(out2.sync.files.added, 2);
  assert.equal(volumenNuevo.uploads.length, 2, "la API recibe las dos subidas");
  // Workspace reusado: la comparación incremental sigue igual y no resube nada.
  const state2 = JSON.parse(readFileSync(join(root, ".git", STATE_FILE), "utf8"));
  const documents = Object.entries(state2.documents).map(([rel, entry]) => ({ docpath: entry.location, metadata: { docSource: rel } }));
  const reuso = fakeApi({ workspaceExists: true, documents });
  const out3 = JSON.parse(await run(["apply", "--root", root], { probe: docker.fn, fetchFn: reuso.fn, sleep: async () => {} }));
  assert.equal(out3.workspace.result, "reused");
  assert.deepEqual(out3.sync.files, { added: 0, updated: 0, deleted: 0 }, "un workspace reusado no fuerza la recarga");
  assert.equal(reuso.uploads.length, 0, "no vuelve a subir lo que ya está");
});

// --- Configuración inicial: plantilla de .env.example, ajustes del workspace, clave y reintento ---

test("apply_documents_env_example_idempotently", async () => {
  // La unidad de escritura: crea el fichero, conserva lo propio y no duplica (RF-01, CB-01).
  const created = setEnvExample(null);
  assert.equal(created.result, "created");
  for (const name of [URL_VAR, API_KEY_VAR]) {
    assert.match(created.text, new RegExp(`^# ${name}=$`, "m"), `${name} comentada y vacía`);
    assert.doesNotMatch(created.text, new RegExp(`^${name}=`, "m"), `${name} no se declara activa`);
  }
  // La variable ya declarada, aunque sea activa, no se duplica: solo se añade la que falta.
  const own = "# Config del proyecto\r\nANYTHINGLLM_URL=http://127.0.0.1:3001\r\nOTRA=se queda\r\n";
  const partial = setEnvExample(own);
  assert.equal(partial.result, "updated");
  assert.ok(partial.text.startsWith(own), "las líneas previas quedan byte a byte, también con CRLF");
  assert.doesNotMatch(partial.text, /^# ANYTHINGLLM_URL=$/m, "no añade la variable que ya está declarada");
  assert.match(partial.text, /^# ANYTHINGLLM_API_KEY=$/m, "solo añade la que falta");
  // Repetir la operación con todo documentado no cambia nada.
  assert.deepEqual(setEnvExample(partial.text), { text: partial.text, result: "unchanged" });
  // End to end: sin .env.example lo crea; con contenido propio lo conserva; al repetir, no añade nada.
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n" },
  });
  const first = JSON.parse(await run(["apply", "--root", root], { probe: fakeDocker().fn, fetchFn: fakeApi().fn, sleep: async () => {} }));
  assert.deepEqual(first.envExample, { path: ".env.example", result: "created" });
  const example = readFileSync(join(root, ".env.example"), "utf8");
  assert.ok(!example.includes(KEY), "la plantilla no lleva valores (RNF-01)");
  for (const name of [URL_VAR, API_KEY_VAR]) {
    assert.equal(example.match(new RegExp(`^# ${name}=$`, "gm")).length, 1, `${name} documentada una sola vez`);
    assert.doesNotMatch(example, new RegExp(`^${name}=`, "m"), `${name} no queda activa`);
  }
  assert.equal(readFileSync(join(root, ".env"), "utf8"), `ANYTHINGLLM_API_KEY=${KEY}\nANYTHINGLLM_URL=http://127.0.0.1:2556\n`, "el .env siempre lleva la URL del proyecto");
  const plantilla = "# Plantilla propia\nDATABASE_URL=postgres://local\n";
  const conContenido = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n", ".env.example": plantilla },
  });
  const second = JSON.parse(await run(["apply", "--root", conContenido], { probe: fakeDocker().fn, fetchFn: fakeApi().fn, sleep: async () => {} }));
  assert.equal(second.envExample.result, "updated");
  const kept = readFileSync(join(conContenido, ".env.example"), "utf8");
  assert.ok(kept.startsWith(plantilla), "el contenido propio se conserva");
  const dockerUp = fakeDocker({ container: { status: "Up 2 hours", image: IMAGE, ports: "127.0.0.1:3001->3001/tcp" } });
  const apiUp = fakeApi({ workspaceExists: true, documents: [] });
  const third = JSON.parse(await run(["apply", "--root", conContenido], { probe: dockerUp.fn, fetchFn: apiUp.fn, sleep: async () => {} }));
  assert.equal(third.envExample.result, "unchanged");
  assert.equal(readFileSync(join(conContenido, ".env.example"), "utf8"), kept, "la repetición no añade ni altera nada");
});

test("apply_creates_configured_workspace_and_preserves_existing_settings", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n" },
  });
  const docker = fakeDocker();
  const api = fakeApi();
  const out = await run(["apply", "--root", root], { probe: docker.fn, fetchFn: api.fn, sleep: async () => {} });
  assert.ok(!out.includes(KEY), "la salida no lleva la clave");
  const r = JSON.parse(out);
  // El workspace nuevo se pide con el modo chat y 10 fragmentos (RF-02); el primer apply
  // crea también al reconstruir el sync y toda creación lleva los mismos ajustes.
  assert.equal(r.workspace.result, "created");
  assert.ok(api.creates.length > 0, "se pide la creación del workspace");
  for (const c of api.creates) {
    assert.deepEqual(c.body, { name: SLUG, chatMode: "chat", topN: 10 }, "la creación pide el modo chat y 10 fragmentos");
    assert.equal(c.auth, `Bearer ${KEY}`, "la creación se autentica con la clave del .env");
  }
  // El workspace ya existe: se reutiliza sin enviar ajustes ni tocar el contenedor (RF-02, RNF-02).
  const dockerUp = fakeDocker({ container: { status: "Up 2 hours", image: IMAGE, ports: "127.0.0.1:3001->3001/tcp" } });
  const apiUp = fakeApi({ workspaceExists: true, documents: [] });
  const again = JSON.parse(await run(["apply", "--root", root], { probe: dockerUp.fn, fetchFn: apiUp.fn, sleep: async () => {} }));
  assert.deepEqual([again.workspace.slug, again.workspace.result], [SLUG, "reused"]);
  assert.equal(apiUp.creates.length, 0, "no vuelve a crear el workspace existente");
  assert.ok(apiUp.calls.every((c) => c.method === "GET"), "el reuse no envía ninguna actualización de ajustes");
  assert.ok(!dockerUp.calls.some((c) => ["run", "start", "rm"].includes(c.args[0])), "el contenedor no se toca");
});

test("apply_reports_missing_key_after_alternative_port", async () => {
  // Sin .env y con el default ocupado: apply elige 2557, crea .env con la URL y culpa de la clave, no del fichero (RF-03).
  const root = project({ gitignore: ".env\n", remote: "https://github.com/venturars/delivery-workflow.git", files: { "README.md": "# Demo\n" } });
  const docker = fakeDocker({ occupied: { 2556: "python" } });
  const api = fakeApi();
  await assert.rejects(
    run(["apply", "--root", root], { probe: docker.fn, fetchFn: api.fn }),
    (e) =>
      e instanceof SetupAnythingLlmError && e.code === 2 &&
      /Falta ANYTHINGLLM_API_KEY en el \.env/.test(e.message) &&
      !/Falta \.env en la raíz/.test(e.message),
  );
  assert.equal(api.calls.length, 0, "sin clave no llama a la API");
  assert.ok(docker.calls.find((c) => c.args[0] === "run").args.includes("127.0.0.1:2557:3001"), "el contenedor usa el puerto libre");
  const envAfter = readFileSync(join(root, ".env"), "utf8");
  assert.match(envAfter, /^ANYTHINGLLM_URL=http:\/\/127\.0\.0\.1:2557$/m, "el .env recién creado lleva la URL elegida");
  assert.ok(!envAfter.includes(API_KEY_VAR), "la clave la escribe la persona, no apply (RNF-01)");
  // Esa misma ejecución documenta el .env.example (RF-01).
  assert.match(readFileSync(join(root, ".env.example"), "utf8"), /^# ANYTHINGLLM_API_KEY=$/m);
  // Con .env propio sin clave: conserva sus líneas y sigue señalando la clave, no al fichero.
  const conEnv = project({ env: "# propio\nOTRA=se queda\n", gitignore: ".env\n", remote: "https://github.com/venturars/delivery-workflow.git" });
  await assert.rejects(
    run(["apply", "--root", conEnv], { probe: fakeDocker({ occupied: { 2556: "python" } }).fn, fetchFn: fakeApi().fn }),
    (e) => e instanceof SetupAnythingLlmError && e.code === 2 && /Falta ANYTHINGLLM_API_KEY en el \.env/.test(e.message),
  );
  assert.equal(
    readFileSync(join(conEnv, ".env"), "utf8"),
    "# propio\nOTRA=se queda\nANYTHINGLLM_URL=http://127.0.0.1:2557\n",
    "el .env conserva sus líneas y gana solo la URL del puerto elegido",
  );
});

test("apply_retry_failure_is_not_counted_as_updated", async () => {
  const root = project({
    env: `ANYTHINGLLM_API_KEY=${KEY}\n`,
    gitignore: ".env\n",
    remote: "https://github.com/venturars/delivery-workflow.git",
    files: { "README.md": "# Demo\n", "docs/vacio.md": "" },
  });
  writeState(root, {
    workspace: SLUG,
    commit: null,
    documents: {
      "README.md": { hash: hash(root, "README.md"), location: "custom-documents/README.md.txt" },
      "docs/vacio.md": { hash: hash(root, "docs/vacio.md"), failed: "HTTP 500" },
    },
  });
  // apply reintenta el fichero en failed y el collector vuelve a rechazarlo (RF-04, CB-02).
  const docker = fakeDocker({ container: { status: "Up 2 hours", image: IMAGE, ports: "127.0.0.1:3001->3001/tcp" } });
  const api = fakeApi({ workspaceExists: true, reject: { "docs/vacio.md": { status: 500, body: { success: false } } } });
  const out = await run(["apply", "--root", root], { probe: docker.fn, fetchFn: api.fn, sleep: async () => {} });
  assert.ok(!out.includes(KEY), "la salida no lleva la clave");
  const r = JSON.parse(out);
  assert.equal(r.sync.outcome, "synced");
  assert.deepEqual(api.uploads.map((u) => u.rel), ["docs/vacio.md"], "sí se reintenta la subida");
  // El reintento rechazado no se cuenta ni se lista como actualizado en el JSON.
  assert.deepEqual(r.sync.files, { added: 0, updated: 0, deleted: 0 });
  assert.deepEqual(r.sync.paths, { added: [], updated: [], deleted: [] });
  assert.deepEqual(r.sync.failed, { count: 1, paths: ["docs/vacio.md"] });
  // El log usa los mismos recuentos: el fichero queda solo como failed.
  const log = readFileSync(join(root, ".git", LOG_FILE), "utf8");
  assert.match(log, /apply sincronizado: sin cambios, failed 1 \(docs\/vacio\.md\)/);
  assert.doesNotMatch(log, /actualizados? 1/);
  // El estado conserva el fallo con el hash vigente y el documento subido antes sigue intacto.
  const state = readState(root);
  assert.equal(state.documents["docs/vacio.md"].hash, hash(root, "docs/vacio.md"));
  assert.match(state.documents["docs/vacio.md"].failed, /HTTP 500/);
  assert.ok(state.documents["README.md"].location.startsWith("custom-documents/README.md"));
});
