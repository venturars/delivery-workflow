import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  versionFromRange,
  parsePackageLock,
  parsePnpmLock,
  parseYarnLock,
  parseTomlPackages,
  rangesFromManifest,
  detectRuntimes,
  buildInventory,
  buildRequest,
  serverEntry,
  registerServer,
  registerTools,
  unregisterServer,
  ensureRagDir,
  indexState,
  MAX_DOC_BYTES,
  projectDocFiles,
  projectVersion,
  checkRequirements,
  parseArgs,
  run,
  reset,
  SetupDocsRagError,
  precedenceBlock,
  PRECEDENCE_START,
  PRECEDENCE_END,
  reindex,
  projectSummary,
} from "../.apm/skills/setup-docs-rag/scripts/setup-docs-rag.mjs";

function project(tools = ["claude"]) {
  const root = mkdtempSync(join(tmpdir(), "rag-"));
  for (const t of tools) mkdirSync(join(root, `.${t}`, "agents"), { recursive: true });
  return root;
}
const write = (root, file, text) => {
  mkdirSync(join(root, file, ".."), { recursive: true });
  writeFileSync(join(root, file), typeof text === "string" ? text : JSON.stringify(text));
};
const homeOf = (root) => join(root, "_home");
const readHome = (root, file) => readFileSync(join(homeOf(root), file), "utf8");
// La huella por fichero que guarda el indexador: el texto con los CRLF ya normalizados.
const digest = (text) => createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
// uv doble en el PATH: anota la llamada (runIndexer lanza `uv run … docs_rag.indexer`) y responde JSON.
const fakeUv = (dir) => {
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "uv.log");
  writeFileSync(join(dir, "uv"), `#!/bin/sh\necho "$*" >>${JSON.stringify(log)}\necho '{"packages":{"project:x":{"status":"indexed","chunks":2}}}'\n`);
  chmodSync(join(dir, "uv"), 0o755);
  return { log };
};
const okProbes = { run: async () => ({ ok: true, out: "NAME ID\nnomic-embed-text:latest x" }), fetchImpl: async () => ({ ok: true }) };

test("versionFromRange toma la primera versión y dice si es exacta", () => {
  assert.deepEqual(versionFromRange("^19.0.0"), { version: "19.0.0", exact: false });
  assert.deepEqual(versionFromRange(">=3.12"), { version: "3.12", exact: false });
  assert.deepEqual(versionFromRange("==2.32.3"), { version: "2.32.3", exact: true });
  assert.deepEqual(versionFromRange("1.10.0"), { version: "1.10.0", exact: true });
  assert.equal(versionFromRange("latest"), null);
});

test("package-lock v3 y v1: solo primer nivel", () => {
  const v3 = { lockfileVersion: 3, packages: { "": {}, "node_modules/react": { version: "19.1.0" }, "node_modules/@types/node": { version: "20.1.0" }, "node_modules/a/node_modules/react": { version: "1.0.0" } } };
  const m = parsePackageLock(JSON.stringify(v3));
  assert.equal(m.get("react"), "19.1.0");
  assert.equal(m.get("@types/node"), "20.1.0");
  assert.equal(parsePackageLock(JSON.stringify({ lockfileVersion: 1, dependencies: { vue: { version: "3.4.0" } } })).get("vue"), "3.4.0");
});

test("pnpm-lock v9 (importers) y v5 (primer nivel)", () => {
  const v9 = `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      react:\n        specifier: ^19.0.0\n        version: 19.1.0\n      '@tanstack/query':\n        specifier: ^5\n        version: 5.2.0(react@19.1.0)\n  packages/b:\n    dependencies:\n      vue:\n        specifier: ^3\n        version: 3.0.0\n`;
  const m = parsePnpmLock(v9);
  assert.equal(m.get("react"), "19.1.0");
  assert.equal(m.get("@tanstack/query"), "5.2.0");
  assert.equal(m.has("vue"), false, "solo el importer raíz");
  const v5 = `lockfileVersion: 5.4\n\ndependencies:\n  react: 18.2.0\n  '@scope/x': 1.0.0_peer\n`;
  assert.equal(parsePnpmLock(v5).get("react"), "18.2.0");
});

test("yarn.lock v1 y berry", () => {
  const v1 = `# yarn lockfile v1\n\n"react@^18.2.0", react@^18.0.0:\n  version "18.2.0"\n  resolved "x"\n\n"@babel/core@^7.0.0":\n  version "7.24.0"\n`;
  const m = parseYarnLock(v1);
  assert.equal(m.get("react"), "18.2.0");
  assert.equal(m.get("@babel/core"), "7.24.0");
  const berry = `__metadata:\n  version: 8\n\n"react@npm:^19.0.0":\n  version: 19.1.0\n  resolution: "react@npm:19.1.0"\n`;
  assert.equal(parseYarnLock(berry).get("react@npm"), undefined);
  assert.equal(parseYarnLock(berry).get("react"), "19.1.0");
});

test("uv.lock, poetry.lock y Cargo.lock: [[package]] con name y version", () => {
  const uv = `version = 1\n\n[[package]]\nname = "FastAPI"\nversion = "0.115.0"\nsource = { registry = "x" }\n\n[[package]]\nname = "pydantic_core"\nversion = "2.20.1"\n`;
  const m = parseTomlPackages(uv, (n) => n.toLowerCase().replace(/[_.]+/g, "-"));
  assert.equal(m.get("fastapi"), "0.115.0");
  assert.equal(m.get("pydantic-core"), "2.20.1");
  assert.equal(parseTomlPackages(`[[package]]\nname = "serde"\nversion = "1.0.228"\n`).get("serde"), "1.0.228");
});

test("rangesFromManifest lee los rangos de cada manifiesto", () => {
  assert.equal(rangesFromManifest("package.json", JSON.stringify({ dependencies: { react: "^19.0.0" } })).get("react"), "^19.0.0");
  assert.equal(rangesFromManifest("requirements.txt", "Django>=5.0  # web\nrequests[socks]==2.32.3\n").get("requests"), "==2.32.3");
  assert.equal(rangesFromManifest("pyproject.toml", `[project]\ndependencies = ["fastapi>=0.110", "pydantic"]\n`).get("fastapi"), ">=0.110");
  assert.equal(rangesFromManifest("go.mod", "require (\n\tgithub.com/gin-gonic/gin v1.10.0\n)\n").get("github.com/gin-gonic/gin"), "1.10.0");
  assert.equal(rangesFromManifest("Cargo.toml", `[dependencies]\nserde = { version = "1.0", features = ["derive"] }\ntokio = "1.40"\n`).get("serde"), "1.0");
});

const SPANISH_KEYS = ["paquete", "paquetes", "ecosistema", "origen", "fuente", "dependencias", "descartadas", "avisos", "detalle", "motivo", "inventario", "requisitos", "indice", "herramientas", "existe", "coleccion", "indexados", "sin_doc", "fragmentos", "modelo"];
const keysOf = (value) => (Array.isArray(value) ? value.flatMap(keysOf) : value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]) : []);

test("detect da versiones del lockfile y runtimes, con las claves en inglés", () => {
  const root = project();
  write(root, "package.json", { dependencies: { react: "^19.0.0" }, devDependencies: { typescript: "^5" } });
  write(root, "package-lock.json", { lockfileVersion: 3, packages: { "node_modules/react": { version: "19.1.0" }, "node_modules/typescript": { version: "5.6.0" } } });
  write(root, ".nvmrc", "20\n");
  write(root, "pyproject.toml", `[project]\nname = "x"\nrequires-python = ">=3.12"\ndependencies = ["fastapi>=0.110"]\n`);
  const inv = buildInventory({ root });
  const react = inv.dependencies.find((d) => d.package === "react");
  assert.deepEqual([react.ecosystem, react.version, react.origin, react.source, react.runtime], ["npm", "19.1.0", "lockfile", "package-lock.json", false]);
  assert.deepEqual(inv.discarded.map((d) => d.package), ["typescript"]);
  const fastapi = inv.dependencies.find((d) => d.package === "fastapi");
  assert.deepEqual([fastapi.version, fastapi.origin], ["0.110", "range"]);
  assert.ok(inv.warnings.some((a) => a.includes("fastapi") && a.includes("mínima")));
  const rt = Object.fromEntries(inv.runtimes.map((r) => [r.package, r]));
  assert.equal(rt.node.version, "20");
  assert.equal(rt.node.origin, "pinned");
  assert.equal(rt.python.version, "3.12");
  assert.equal(rt.python.origin, "range");
  assert.ok(inv.warnings.some((a) => a.includes("python") && a.includes("rango")));
  assert.ok(inv.runtimes.every((r) => r.ecosystem === "runtime"));
  assert.deepEqual(keysOf(inv).filter((k) => SPANISH_KEYS.includes(k)), []);
});

test("detectRuntimes: alias no se indexa, toolchain de Go y rust-toolchain", () => {
  const root = project();
  write(root, ".nvmrc", "lts/iron\n");
  write(root, "go.mod", "module x\n\ngo 1.22\n\ntoolchain go1.22.3\n");
  write(root, "rust-toolchain.toml", `[toolchain]\nchannel = "1.80.0"\n`);
  const { runtimes, warnings } = detectRuntimes(root);
  assert.deepEqual(runtimes.map((r) => [r.package, r.version]).sort(), [["go", "1.22.3"], ["rust", "1.80.0"]]);
  assert.ok(warnings.some((a) => a.includes("alias") && a.includes("lts/iron")));
});

test("un lockfile roto avisa y usa el rango", () => {
  const root = project();
  write(root, "package.json", { dependencies: { react: "^19.0.0" } });
  write(root, "package-lock.json", "{roto");
  const inv = buildInventory({ root });
  assert.equal(inv.dependencies[0].origin, "range");
  assert.ok(inv.warnings.some((a) => a.includes("package-lock.json no se ha podido leer")));
});

test("detect lista el paquete del proyecto y excluye .env, AGENTS.md, .claude y apm_modules", () => {
  const root = project();
  write(root, "README.md", "# Demo\n");
  write(root, "docs/guia.md", "# Guía\n");
  write(root, "docs/sub/api.mdx", "# API\n");
  write(root, "docs/viejo.rst", "Viejo\n");
  // Excluidos: secretos, reglas de agente, lo que deja apm install, el índice y lo que pasa de 512 KB.
  write(root, ".env", "TOKEN=1\n");
  write(root, ".env.local", "X=1\n");
  write(root, "AGENTS.md", "# Reglas\n");
  write(root, "CLAUDE.md", "# Reglas\n");
  write(root, ".claude/agents/x.md", "x\n");
  write(root, "apm_modules/pkg/docs/d.md", "d\n");
  write(root, ".docs-rag/cache.md", "cache\n");
  write(root, "docs/AGENTS.md", "# Reglas\n");
  write(root, "docs/.env.dev", "X=1\n");
  write(root, "docs/big.md", "x".repeat(MAX_DOC_BYTES + 1));
  write(root, "docs/nota.txt", "nota\n");
  const files = ["README.md", "docs/guia.md", "docs/sub/api.mdx", "docs/viejo.rst"];
  assert.deepEqual(projectDocFiles(root), files);
  assert.deepEqual(buildInventory({ root }).project, { package: basename(root), ecosystem: "project", files });
  // Sin README ni ficheros válidos en docs/, el paquete no aparece (CB-02); --no-project tampoco lo lista.
  const vacio = project();
  write(vacio, ".env", "X=1\n");
  assert.equal("project" in buildInventory({ root: vacio }), false);
  assert.equal("project" in buildInventory({ root, withProject: false }), false);
});

test("buildRequest limita a las librerías confirmadas y quita runtimes si se pide", () => {
  const inv = { dependencies: [{ package: "react", ecosystem: "npm", version: "19.1.0" }, { package: "vue", ecosystem: "npm", version: "3.0.0" }, { package: "x", ecosystem: "npm", version: null }], runtimes: [{ package: "node", ecosystem: "runtime", version: "20", runtime: true }] };
  assert.deepEqual(buildRequest(inv).packages.map((p) => p.package), ["node", "react", "vue"]);
  assert.deepEqual(buildRequest(inv, { libs: ["react"], withRuntimes: false }).packages.map((p) => p.package), ["react"]);
  assert.deepEqual(Object.keys(buildRequest(inv).packages[1]), ["package", "ecosystem", "version", "origin", "source", "runtime"]);
});

test("buildRequest incluye el paquete del proyecto y --no-project lo quita", () => {
  const root = project();
  write(root, "README.md", "# Demo\n");
  write(root, "docs/uno.md", "# Uno\n");
  const inv = buildInventory({ root });
  const packages = buildRequest(inv, { root }).packages;
  assert.deepEqual(packages, [{ ...inv.project, version: projectVersion(root, inv.project.files), runtime: false }]);
  // --libs limita las dependencias, no el proyecto (CB-05); --no-project lo omite y lo indexado queda en delete.
  assert.ok(buildRequest(inv, { libs: ["react"], root }).packages.some((p) => p.ecosystem === "project"));
  assert.deepEqual(buildRequest(inv, { withProject: false, root }).packages, []);
  // La version del paquete es la huella del contenido: edita un fichero y cambia.
  write(root, "docs/uno.md", "# Uno editado\n");
  assert.notEqual(projectVersion(root, inv.project.files), packages[0].version);
});

test("registerServer pone docs-rag en la config del proyecto con rutas relativas y no toca lo demás", () => {
  const root = project(["claude", "cursor", "codex"]);
  write(root, ".mcp.json", { mcpServers: { context7: { type: "http", url: "u" }, otro: { command: "echo" } } });
  write(root, ".codex/config.toml", `[mcp_servers.otro]\ncommand = "echo"\n`);
  for (const tool of ["claude", "cursor", "codex"]) assert.equal(registerServer({ root, tool }).result, "changed");
  const claude = JSON.parse(readFileSync(join(root, ".mcp.json"), "utf8"));
  assert.deepEqual(Object.keys(claude.mcpServers).sort(), ["context7", "docs-rag", "otro"], "context7 y otro se quedan");
  assert.deepEqual(claude.mcpServers["docs-rag"], {
    type: "stdio",
    command: "uv",
    args: ["run", "--quiet", "--project", ".docs-rag/app", "python", "-m", "docs_rag.server"],
    env: { UV_PROJECT_ENVIRONMENT: "../venv" },
  });
  const cursor = JSON.parse(readFileSync(join(root, ".cursor/mcp.json"), "utf8")).mcpServers["docs-rag"];
  assert.ok(cursor.args.includes("${workspaceFolder}/.docs-rag/app"));
  assert.equal(cursor.env.UV_PROJECT_ENVIRONMENT, "${workspaceFolder}/.docs-rag/venv");
  assert.deepEqual(cursor.args.slice(-2), ["--root", "${workspaceFolder}"]);
  const codex = readFileSync(join(root, ".codex/config.toml"), "utf8");
  assert.match(codex, /\[mcp_servers\."docs-rag"\]\ncommand = "uv"/);
  assert.match(codex, /\[mcp_servers\.otro\]/);
  assert.equal(registerServer({ root, tool: "claude" }).result, "unchanged");
  assert.equal(unregisterServer({ root, tool: "claude" }).result, "changed");
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(root, ".mcp.json"), "utf8")).mcpServers).sort(), ["context7", "otro"]);
  assert.equal(unregisterServer({ root, tool: "cursor" }).result, "changed");
  assert.ok(!existsSync(join(root, ".cursor/mcp.json")), "solo tenía docs-rag");
  assert.equal(unregisterServer({ root, tool: "cursor" }).result, "missing");
});

test("serverEntry no lleva rutas absolutas de este ordenador", () => {
  for (const tool of ["claude", "codex", "cursor"]) {
    const e = serverEntry(tool);
    assert.equal(e.command, "uv");
    assert.ok([...e.args, e.env.UV_PROJECT_ENVIRONMENT].every((a) => !/^([A-Za-z]:|\/)/.test(a)), tool);
  }
});

test("registerTools registra docs-rag en el proyecto sin tocar ninguna config de usuario", () => {
  const root = project(["claude", "codex"]);
  const home = homeOf(root);
  // Una config de usuario con el docs-rag y el context7 que dejaban versiones anteriores: no se toca.
  write(home, ".claude.json", { numStartups: 2, mcpServers: { "docs-rag": { command: "C:/u/uv.exe" }, context7: { type: "http", url: "https://mcp.context7.com/mcp" } } });
  const out = registerTools({ root, tools: ["claude", "codex"] });
  const claudeUser = JSON.parse(readHome(root, ".claude.json"));
  assert.equal(claudeUser.numStartups, 2);
  assert.deepEqual(Object.keys(claudeUser.mcpServers).sort(), ["context7", "docs-rag"]);
  assert.ok(existsSync(join(root, ".mcp.json")) && existsSync(join(root, ".codex/config.toml")));
  assert.deepEqual(out.map((t) => t.config.file), [".mcp.json", ".codex/config.toml"]);
  assert.ok(out.every((t) => !("context7Removed" in t)));
  assert.ok(out.every((t) => t.rule.file === (t.tool === "claude" ? "CLAUDE.md" : "AGENTS.md") && t.rule.result === "changed"));
  assert.ok(out[0].notes.some((n) => n.includes("Recarga")));
  assert.ok(!existsSync(join(home, ".docs-rag")), "no se mira ni se borra ~/.docs-rag/");
});

test("apply escribe el bloque de precedencia, convive con el bloque de librerías y reset lo retira", async () => {
  const root = project(["claude"]);
  const home = homeOf(root);
  write(home, ".claude.json", { mcpServers: { context7: { type: "http", url: "https://mcp.context7.com/mcp" }, otro: { command: "echo" } } });
  // El bloque de librerías «Context7», de otra skill: se conserva.
  writeFileSync(join(root, "CLAUDE.md"), `# Proyecto\n\n<!-- delivery-workflow:context7 -->\n\n## Context7\n\n- zod\n\n<!-- /delivery-workflow:context7 -->\n`);
  const [out] = registerTools({ root, tools: ["claude"] });
  let md = readFileSync(join(root, "CLAUDE.md"), "utf8");
  assert.ok(md.includes("<!-- delivery-workflow:context7 -->") && md.includes("<!-- /delivery-workflow:context7 -->"), "el bloque de librerías se conserva");
  assert.ok(md.includes(PRECEDENCE_START) && md.includes(PRECEDENCE_END));
  assert.ok(md.includes("docs-rag") && md.includes("context7"));
  assert.ok(md.includes("no está indexado") && md.includes("versión indexada es distinta") && md.includes("documentación descargable"), "la cláusula de aviso nombra los tres motivos");
  assert.ok(md.includes("/setup-docs-rag"), "recomienda relanzar la skill");
  assert.deepEqual(out.rule, { file: "CLAUDE.md", result: "changed" });
  assert.deepEqual(Object.keys(JSON.parse(readHome(root, ".claude.json")).mcpServers).sort(), ["context7", "otro"], "la config de usuario no cambia");
  // Un segundo apply es idempotente: reemplaza el bloque de precedencia y conserva el de librerías.
  const [again] = registerTools({ root, tools: ["claude"] });
  assert.equal(again.rule.result, "unchanged");
  assert.equal(again.config.result, "unchanged");
  md = readFileSync(join(root, "CLAUDE.md"), "utf8");
  assert.equal(md.split(PRECEDENCE_START).length - 1, 1, "el bloque no se duplica");
  assert.ok(md.includes("- zod"));
  // reset retira el registro y el bloque; context7 queda como única fuente, sin tocar su config.
  const outReset = await reset({ root, tools: ["claude"], dropIndex: false });
  assert.deepEqual(outReset.tools[0].rule, { file: "CLAUDE.md", result: "changed" });
  md = readFileSync(join(root, "CLAUDE.md"), "utf8");
  assert.ok(!md.includes(PRECEDENCE_START) && !md.includes(PRECEDENCE_END));
  assert.ok(md.includes("<!-- delivery-workflow:context7 -->"), "el bloque de librerías sigue ahí");
  assert.deepEqual(Object.keys(JSON.parse(readHome(root, ".claude.json")).mcpServers).sort(), ["context7", "otro"]);
  assert.ok(!existsSync(join(root, ".mcp.json")), "solo tenía docs-rag: el fichero desaparece");
});

test("un JSON inválido en la config del proyecto no se modifica y el script avisa", () => {
  const root = project(["claude"]);
  write(root, ".mcp.json", "{roto");
  assert.throws(() => registerServer({ root, tool: "claude" }), (e) => e instanceof SetupDocsRagError && e.code === 3 && /no es un JSON válido/.test(e.message));
  assert.equal(readFileSync(join(root, ".mcp.json"), "utf8"), "{roto");
});

test("precedenceBlock usa delimitadores propios, distintos de los del bloque de librerías", () => {
  assert.equal(PRECEDENCE_START, "<!-- delivery-workflow:docs-precedencia -->");
  assert.equal(PRECEDENCE_END, "<!-- /delivery-workflow:docs-precedencia -->");
  assert.ok(!precedenceBlock().includes("delivery-workflow:context7"));
});

test("el bloque de precedencia trae la regla del proyecto y conserva el de librerías", () => {
  const block = precedenceBlock();
  assert.ok(block.includes("project:"), "la regla nombra el paquete del proyecto");
  assert.ok(block.includes("query_docs") && block.includes("lines"), "consulta el RAG y manda leer el rango que devuelve");
  const root = project(["claude"]);
  // El bloque de librerías «Context7», de otra skill: se conserva junto a la regla nueva.
  writeFileSync(join(root, "CLAUDE.md"), "# Proyecto\n\n<!-- delivery-workflow:context7 -->\n\n## Context7\n\n- zod\n\n<!-- /delivery-workflow:context7 -->\n");
  const [out] = registerTools({ root, tools: ["claude"] });
  const md = readFileSync(join(root, "CLAUDE.md"), "utf8");
  assert.equal(out.rule.result, "changed");
  assert.ok(md.includes("<!-- delivery-workflow:context7 -->") && md.includes("<!-- /delivery-workflow:context7 -->"), "el bloque de librerías se conserva");
  assert.ok(md.includes("project:"), "la regla nueva del paquete del proyecto queda escrita");
});

test("ensureRagDir crea .docs-rag/.gitignore con * y es idempotente", () => {
  const root = project();
  ensureRagDir(root);
  ensureRagDir(root);
  assert.equal(readFileSync(join(root, ".docs-rag/.gitignore"), "utf8"), "*\n");
});

test("indexState resume inventory.json y detecta el formato anterior", () => {
  const root = project();
  assert.deepEqual(indexState(root), { exists: false });
  write(root, ".docs-rag/inventario.json", { coleccion: "docs_x", paquetes: {} });
  assert.deepEqual(indexState(root), { exists: false, legacy: true });
  write(root, ".docs-rag/inventory.json", { collection: "docs_v2_x", updated: "hoy", packages: { "npm:react": { package: "react", status: "indexed", chunks: 10 }, "runtime:rust": { package: "rust", status: "no_docs", reason: "no hay" } } });
  const s = indexState(root);
  assert.equal(s.exists, true);
  assert.equal(s.collection, "docs_v2_x");
  assert.equal(s.indexed, 1);
  assert.equal(s.chunks, 10);
  assert.deepEqual(s.no_docs, [{ package: "rust", reason: "no hay" }]);
});

test("un fichero con CRLF indexado y sin tocar no cuenta como cambiado", () => {
  const root = project();
  const text = "# Guía\r\n\r\nTexto de prueba.\r\n";
  write(root, "README.md", text);
  const lf = text.replace(/\r\n/g, "\n");
  const digest = createHash("sha256").update(lf).digest("hex"); // lo que guarda el indexador de Python
  write(root, ".docs-rag/inventory.json", { collection: "docs_v2_x", updated: "hoy", packages: { "project:x": { package: "x", ecosystem: "project", status: "indexed", chunks: 1, files: { "README.md": digest } } } });
  assert.deepEqual(indexState(root).project, { files: 1, indexed: 1, changed: 0, new: 0 });
  write(root, "README.md", text + "Más.\r\n");
  assert.equal(indexState(root).project.changed, 1);
  // La versión del paquete no depende de los finales de línea.
  const a = projectVersion(root, ["README.md"]);
  write(root, "README.md", (text + "Más.\r\n").replace(/\r\n/g, "\n"));
  assert.equal(projectVersion(root, ["README.md"]), a);
});

test("checkRequirements traduce las respuestas de docker, ollama y uv", async () => {
  const fake = async (cmd, args) => {
    if (cmd === "docker" && args[0] === "info") return { ok: false, out: "", missing: false };
    if (cmd === "ollama") return { ok: true, out: "NAME ID\nnomic-embed-text:latest abc" };
    if (cmd === "uv") return { ok: false, out: "", missing: true };
    return { ok: false, out: "" };
  };
  const r = await checkRequirements(fake);
  assert.equal(r.docker.ok, false);
  assert.match(r.docker.detail, /no responde/);
  assert.equal(r.model.ok, true);
  assert.match(r.uv.detail, /no está instalado/);
});

test("detect reporta requisitos, inventario, índice y el registro de docs-rag en el proyecto", async () => {
  const root = project(["claude"]);
  write(root, ".mcp.json", { mcpServers: { "docs-rag": { command: "uv" }, context7: { type: "http", url: "u" } } });
  const out = JSON.parse(await run(["detect", "--root", root]));
  assert.deepEqual(Object.keys(out), ["inventory", "requirements", "index", "tools"]);
  assert.deepEqual(out.tools, [{ tool: "claude", name: "Claude Code", configFile: ".mcp.json", registered: true }]);
  assert.ok(!JSON.stringify(out).includes("channel"), "el concepto de canal desaparece");
  const vacio = project(["claude"]);
  const sinRegistro = JSON.parse(await run(["detect", "--root", vacio]));
  assert.equal(sinRegistro.tools[0].registered, false);
  assert.deepEqual(keysOf(out).filter((k) => SPANISH_KEYS.includes(k)), []);
});

test("parseArgs y run validan las órdenes y las herramientas", async () => {
  assert.equal(parseArgs(["apply", "--no-runtimes"]).withRuntimes, false);
  assert.deepEqual(parseArgs(["apply", "--libs", "react,vue"]).libs, ["react", "vue"]);
  assert.throws(() => parseArgs(["apply", "--nope"]), SetupDocsRagError);
  assert.throws(() => parseArgs(["apply", "--home", "/x"]), SetupDocsRagError, "sin configs de usuario, --home ya no existe");
  assert.deepEqual(parseArgs(["reindex", "--trigger", "commit"]), { command: "reindex", root: null, target: null, libs: [], trigger: "commit", withRuntimes: true, withProject: true, dropIndex: false });
  assert.equal(parseArgs(["reindex"]).trigger, "manual");
  await assert.rejects(run(["otra"]), (e) => e.code === 2);
  const empty = project([]);
  await assert.rejects(run(["detect", "--root", empty]), /apm install/);
});

test("detect lista todos los documentos del proyecto y excluye historiales, licencias, tests y ocultas", () => {
  const root = project();
  // A cualquier profundidad: la raíz, docs/, subcarpetas y una ADR suelta (RF-01).
  write(root, "README.md", "# Demo\n");
  write(root, "CONTRIBUTING.md", "# Cómo\n");
  write(root, "docs/guia.md", "# Guía\n");
  write(root, "docs/sub/api.mdx", "# API\n");
  write(root, "frontend/README.md", "# Front\n");
  write(root, "adr/0001.md", "# ADR\n");
  // Historiales, licencias y avisos, con cualquier extensión, y las reglas de agente: fuera (RF-02).
  write(root, "CHANGELOG.md", "x\n");
  write(root, "CHANGES.md", "x\n");
  write(root, "HISTORY.rst", "x\n");
  write(root, "LICENSE", "x\n");
  write(root, "LICENSE.md", "x\n");
  write(root, "NOTICE", "x\n");
  write(root, "AGENTS.md", "# Reglas\n");
  write(root, "CLAUDE.md", "# Reglas\n");
  write(root, "docs/AGENTS.md", "# Reglas\n");
  // Carpetas ocultas, módulos y datos de prueba, en cualquier nivel: fuera.
  write(root, ".github/x.md", "x\n");
  write(root, ".claude/a.md", "x\n");
  write(root, ".docs-rag/cache.md", "x\n");
  write(root, "node_modules/p/README.md", "x\n");
  write(root, "apm_modules/p/README.md", "x\n");
  write(root, "sub/node_modules/p/README.md", "x\n");
  write(root, "test/a.md", "x\n");
  write(root, "tests/a.md", "x\n");
  write(root, "fixtures/a.md", "x\n");
  write(root, "sub/__snapshots__/a.md", "x\n");
  // Secretos y un fichero de más de 512 KB: fuera sin abortar (RF-02, CB-03).
  write(root, ".env", "T=1\n");
  write(root, ".env.local", "T=1\n");
  write(root, "docs/.env.dev", "T=1\n");
  write(root, "docs/big.md", "x".repeat(MAX_DOC_BYTES + 1));
  write(root, "nota.txt", "x\n");
  const files = ["CONTRIBUTING.md", "README.md", "adr/0001.md", "docs/guia.md", "docs/sub/api.mdx", "frontend/README.md"];
  // Sin git, el recorrido por carpetas da la lista completa (CB-01).
  assert.deepEqual(projectDocFiles(root), files);
  // Con git, la misma lista: los que git conoce a cualquier profundidad (RF-01).
  execFileSync("git", ["init", "-q", root]);
  execFileSync("git", ["add", "-A"], { cwd: root });
  assert.deepEqual(projectDocFiles(root), files, "con git, la misma lista");
  // Un fichero nuevo que git aún no sigue también entra.
  write(root, "docs/nuevo.md", "# Nuevo\n");
  assert.deepEqual(projectDocFiles(root), [...files.slice(0, 4), "docs/nuevo.md", ...files.slice(4)]);
});

test("reindex sin cambios no conecta y con un cambio reescribe solo la entrada del proyecto", async () => {
  const root = project();
  write(root, "README.md", "# Demo\n");
  write(root, "docs/uno.md", "# Uno\n");
  write(root, ".docs-rag/inventory.json", {
    collection: "docs_v2_x",
    updated: "hoy",
    packages: {
      "npm:react": { package: "react", ecosystem: "npm", status: "indexed", chunks: 3 },
      "project:x": { package: "x", ecosystem: "project", status: "indexed", chunks: 2, files: { "README.md": digest("# Demo\n"), "docs/uno.md": digest("# Uno\n") } },
    },
  });
  const react = { package: "react", ecosystem: "npm", version: "19.1.0", origin: "lockfile", source: "package-lock.json", runtime: false };
  write(root, ".docs-rag/request.json", { packages: [react, { package: "x", ecosystem: "project", files: ["README.md", "docs/uno.md"], version: "vieja", runtime: false }] });
  // Sin cambios: ni Qdrant ni Ollama. Las sondas son dobles que cuentan sus llamadas.
  let sondas = 0;
  const cuenta = async () => { sondas++; return { ok: true, out: "" }; };
  const sinCambios = await reindex({ root, run: cuenta, fetchImpl: cuenta });
  assert.deepEqual([sinCambios.outcome, sinCambios.reason], ["skipped", "sin cambios"]);
  assert.equal(sondas, 0, "sin cambios no conecta con Qdrant ni con Ollama");
  assert.match(readFileSync(join(root, ".docs-rag/reindex.log"), "utf8"), / manual saltado: sin cambios\n$/);
  assert.equal(JSON.parse(readFileSync(join(root, ".docs-rag/request.json"), "utf8")).packages[1].version, "vieja", "no reescribe la petición si no hay cambios");
  // Con un cambio: lanza el indexador (uv doble en el PATH) y reescribe solo la entrada del proyecto.
  write(root, "docs/uno.md", "# Uno editado\n");
  const uv = fakeUv(join(root, "_uvbin"));
  const pathOriginal = process.env.PATH;
  process.env.PATH = `${join(root, "_uvbin")}:${pathOriginal}`;
  let conCambio;
  try {
    conCambio = await reindex({ root, trigger: "commit", run: okProbes.run, fetchImpl: okProbes.fetchImpl });
  } finally {
    process.env.PATH = pathOriginal;
  }
  assert.deepEqual(conCambio.files, { added: 0, changed: 1, deleted: 0 });
  assert.deepEqual(conCambio.index, { packages: { "project:x": { status: "indexed", chunks: 2 } } }, "devuelve el resumen del indexador");
  assert.ok(readFileSync(uv.log, "utf8").includes("docs_rag.indexer"), "lanza el indexador");
  assert.ok(readFileSync(uv.log, "utf8").includes("--project-only"), "el indexador va en modo solo proyecto");
  const request = JSON.parse(readFileSync(join(root, ".docs-rag/request.json"), "utf8"));
  assert.deepEqual(request.packages[0], react, "la dependencia queda tal como estaba");
  assert.deepEqual(request.packages[1], { package: "x", ecosystem: "project", files: projectDocFiles(root), version: projectVersion(root, projectDocFiles(root)), runtime: false });
  assert.match(readFileSync(join(root, ".docs-rag/reindex.log"), "utf8"), / commit reindexados 1 \(añadidos 0, cambiados 1, borrados 0\)\n$/);
  assert.equal(JSON.parse(readFileSync(join(root, ".docs-rag/reindex.state"), "utf8")).outcome, "reindexed");
  assert.ok(!existsSync(join(root, ".docs-rag/reindex.lock")), "el candado se quita al terminar");
  assert.ok(!existsSync(join(root, "CLAUDE.md")) && !existsSync(join(root, "AGENTS.md")), "no escribe nada fuera de .docs-rag/ (RF-15)");
  // El indexador dejó el inventario al día: otro reindex no encuentra cambios (RF-05).
  const inv = JSON.parse(readFileSync(join(root, ".docs-rag/inventory.json"), "utf8"));
  inv.packages["project:x"].files["docs/uno.md"] = digest("# Uno editado\n");
  write(root, ".docs-rag/inventory.json", inv);
  assert.equal((await reindex({ root, run: okProbes.run, fetchImpl: okProbes.fetchImpl })).reason, "sin cambios");
  // Un añadido y un borrado cuentan aparte.
  write(root, "docs/nuevo.md", "# Nuevo\n");
  rmSync(join(root, "README.md"));
  process.env.PATH = `${join(root, "_uvbin")}:${pathOriginal}`;
  try {
    const movida = await reindex({ root, run: okProbes.run, fetchImpl: okProbes.fetchImpl });
    assert.deepEqual(movida.files, { added: 1, changed: 0, deleted: 1 });
  } finally {
    process.env.PATH = pathOriginal;
  }
});

test("reindex con Qdrant u Ollama caídos lo anota, sale con 0 y no lanza el indexador", async () => {
  const root = project();
  write(root, "README.md", "# Demo\n");
  // El inventario conoce otro contenido: hay un cambio pendiente.
  write(root, ".docs-rag/inventory.json", { collection: "docs_v2_x", updated: "hoy", packages: { "project:x": { package: "x", ecosystem: "project", status: "indexed", chunks: 1, files: { "README.md": digest("# Otra cosa\n") } } } });
  write(root, ".docs-rag/request.json", { packages: [{ package: "x", ecosystem: "project", files: ["README.md"], version: "v", runtime: false }] });
  // Qdrant caído y Ollama bien: se anota y sale con 0, sin lanzar el indexador (RF-16).
  const apagado = await reindex({ root, run: okProbes.run, fetchImpl: async () => { throw new Error("sin respuesta"); } });
  assert.equal(apagado.outcome, "skipped");
  assert.match(apagado.reason, /^servicios apagados: Qdrant no responde/);
  assert.match(readFileSync(join(root, ".docs-rag/reindex.log"), "utf8"), / manual saltado: servicios apagados/);
  assert.ok(!existsSync(join(root, ".docs-rag/reindex.lock")), "el candado se quita al saltarse");
  // detect enseña el último reindexado y por qué se saltó (RF-09).
  const state = indexState(root);
  assert.deepEqual(state.project.reindex, apagado);
  // Candado vivo: otro reindexado en marcha no se espera (RF-17).
  writeFileSync(join(root, ".docs-rag/reindex.lock"), `${process.pid}\n`);
  const vivo = await reindex({ root, run: okProbes.run, fetchImpl: okProbes.fetchImpl });
  assert.equal(vivo.reason, "otro reindexado en marcha");
  assert.equal(readFileSync(join(root, ".docs-rag/reindex.lock"), "utf8"), `${process.pid}\n`, "el candado vivo no se toca");
  // Candado huérfano: no bloquea para siempre, se quita y se sigue (CB-08).
  const muerto = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]);
  writeFileSync(join(root, ".docs-rag/reindex.lock"), `${muerto.stdout}\n`);
  const huerfano = await reindex({ root, run: okProbes.run, fetchImpl: async () => { throw new Error("sin respuesta"); } });
  assert.equal(huerfano.reason, apagado.reason, "pasó del candado huérfano hasta la sonda");
  // request.json roto: lo anota y sale con 0 sin tocar el índice (CB-07).
  write(root, ".docs-rag/request.json", "{roto");
  assert.match((await reindex({ root, run: okProbes.run, fetchImpl: okProbes.fetchImpl })).reason, /request\.json no es un JSON válido/);
  // Sin paquete project en el inventario (montado con --no-project): nada que vigilar (CB-09).
  write(root, ".docs-rag/request.json", { packages: [] });
  write(root, ".docs-rag/inventory.json", { collection: "docs_v2_x", updated: "hoy", packages: { "npm:react": { package: "react", ecosystem: "npm", status: "indexed", chunks: 1 } } });
  assert.match((await reindex({ root, run: okProbes.run, fetchImpl: okProbes.fetchImpl })).reason, /sin paquete project indexado/);
  // El inventario roto también se anota (CB-06).
  write(root, ".docs-rag/inventory.json", "{roto");
  assert.match((await reindex({ root, run: okProbes.run, fetchImpl: okProbes.fetchImpl })).reason, /inventory\.json no es un JSON válido/);
});


test("projectSummary cuenta los ficheros nuevos", () => {
  const root = project();
  write(root, "README.md", "# Demo\n");
  write(root, "docs/uno.md", "# Uno\n");
  const files = projectDocFiles(root);
  assert.equal(projectSummary(root, files, null).new, files.length, "sin entrada del proyecto, new es files");
  const inv = { packages: { "project:x": { package: "x", ecosystem: "project", status: "indexed", files: { "README.md": digest("# Demo\n") } } } };
  assert.deepEqual(projectSummary(root, files, inv), { files: 2, indexed: 1, changed: 0, new: 1 });
});

test("reindex anota fallido y sale con 0", async () => {
  const root = project();
  write(root, "README.md", "# Demo\n");
  write(root, ".docs-rag/inventory.json", { packages: { "project:x": { package: "x", ecosystem: "project", status: "indexed", files: { "README.md": digest("# vieja\n") } } } });
  write(root, ".docs-rag/request.json", { packages: [{ package: "x", ecosystem: "project", files: ["README.md"], version: "v", runtime: false }] });
  const bin = join(root, "_uvbin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "uv"), "#!/bin/sh\necho roto >&2\nexit 1\n");
  chmodSync(join(bin, "uv"), 0o755);
  const pathOriginal = process.env.PATH;
  process.env.PATH = `${bin}:${pathOriginal}`;
  let estado;
  try {
    estado = await reindex({ root, trigger: "commit", run: okProbes.run, fetchImpl: okProbes.fetchImpl });
  } finally {
    process.env.PATH = pathOriginal;
  }
  assert.equal(estado.outcome, "failed");
  assert.match(readFileSync(join(root, ".docs-rag/reindex.log"), "utf8"), / commit fallido: .+\n$/);
  assert.equal(JSON.parse(readFileSync(join(root, ".docs-rag/reindex.state"), "utf8")).outcome, "failed");
  assert.ok(!existsSync(join(root, ".docs-rag/reindex.lock")));
});
