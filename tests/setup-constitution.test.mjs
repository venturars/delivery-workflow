import { test, mock } from "node:test";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run as runCompliance } from "../.apm/skills/setup-compliance/scripts/setup-compliance.mjs";
import { run, CONTEXT7_START, CONTEXT7_END, context7Block } from "../.apm/skills/setup-constitution/scripts/setup-constitution.mjs";

function project({ git = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "scn-"));
  if (git) execFileSync("git", ["init", "-q"], { cwd: root });
  return root;
}
const put = (root, file, text = "") => {
  mkdirSync(join(root, file, ".."), { recursive: true });
  writeFileSync(join(root, file), text);
};
const detect = (root) => JSON.parse(run(["detect", "--root", root]));
const listing = (root) => readdirSync(root, { recursive: true }).sort();

test("detect en un proyecto vacío", () => {
  const root = project({ git: true });
  const before = listing(root);
  const r = detect(root);
  assert.equal(r.files.constitution.state, "ausente");
  assert.equal(r.files.agents.state, "ausente");
  assert.equal(r.files.claude.state, "ausente");
  assert.deepEqual(r.manifests, []);
  assert.deepEqual(r.docs, []);
  assert.deepEqual(r.tools, []);
  assert.equal("gitignore" in r, false);
  assert.deepEqual(listing(root), before);
});

test("detect con ficheros que ya existen", () => {
  const root = project({ git: true });
  put(root, "docs/CONSTITUTION.md", "# C\n");
  put(root, "AGENTS.md", "Texto propio\n");
  put(root, "CLAUDE.md", "@AGENTS.md\n");
  put(root, "README.md", "# R\n");
  put(root, "docs/ARCHITECTURE.md", "# A\n");
  put(root, "package.json", JSON.stringify({ scripts: { test: "x", lint: "y" } }));
  put(root, "pnpm-lock.yaml", "");
  put(root, ".claude/agents/a.md", "");
  put(root, ".gitignore", ".env\nnode_modules/\n");
  const r = detect(root);
  assert.equal(r.files.constitution.state, "existe");
  assert.equal(r.files.agents.state, "existe");
  assert.equal(r.files.claude.state, "existe");
  assert.equal(r.files.claude.importsAgents, true);
  assert.deepEqual(r.docs, ["README.md", "docs/ARCHITECTURE.md"]);
  const pkg = r.manifests.find((m) => m.file === "package.json");
  assert.equal(pkg.manager, "pnpm");
  assert.deepEqual(pkg.commands.map((c) => c.run), ["pnpm run test", "pnpm run lint"]);
  assert.deepEqual(r.tools, ["claude"]);
  assert.equal("gitignore" in r, false);
});

test("detect da AGENTS.md ausente con solo el bloque de Context7", () => {
  const root = project();
  const block = `${CONTEXT7_START}\nbloque\n${CONTEXT7_END}`;
  put(root, "AGENTS.md", `\n\n${block}\n\n`);
  const r = detect(root);
  assert.equal(r.files.agents.state, "ausente");
  assert.equal(r.files.agents.context7, true);
});

test("detect marca un package.json inválido con error y sigue con el resto", () => {
  const root = project({ git: true });
  put(root, "package.json", "{no json");
  put(root, "Makefile", "test:\n\techo\n");
  const r = detect(root);
  assert.ok(r.manifests.find((m) => m.file === "package.json").error);
  assert.deepEqual(r.manifests.find((m) => m.file === "Makefile").commands.map((c) => c.run), ["make test"]);
});

test("detect con git ignora los manifiestos que git ignora; sin git recorre 3 niveles sin carpetas de dependencias", () => {
  const g = project({ git: true });
  put(g, ".gitignore", "ignorado/\n");
  put(g, "ignorado/package.json", "{}");
  put(g, "app/package.json", "{}");
  assert.deepEqual(detect(g).manifests.map((m) => m.file), ["app/package.json"]);

  const n = project();
  put(n, "a/b/c/package.json", "{}");
  put(n, "a/b/c/d/package.json", "{}");
  put(n, "node_modules/package.json", "{}");
  assert.deepEqual(detect(n).manifests.map((m) => m.file), ["a/b/c/package.json"]);
});

// --- write ---

const PD = (dpia = "pendiente") =>
  `## Datos personales

- **Rol en el tratamiento:** responsable
- **Interesados:** alumnado
- **Categorías especiales:** no
- **Estado de la DPIA:** ${dpia}
`;
const CONSTITUTION = (extra = PD()) =>
  `# Constitución

## Objetivo

Gestionar tareas.

## Alcance

Entra: tareas. Queda fuera: facturación.

## Principios

Sin dependencias nuevas.

${extra}`;
const AGENTS = (link = "[docs/CONSTITUTION.md](docs/CONSTITUTION.md)", extra = "") =>
  `# Proyecto

Gestor de tareas.

Objetivo, alcance y principios: ${link}.

## Documentos

${extra}Lo que hay.

## Comandos

- Lint: no hay
- Formato: no hay
- Tests: \`npm test\`
- Instalar: no hay

## Cómo se trabaja

Staging.

## Idioma

Español.
`;
const src = (root, text, name = "_src.md") => {
  const f = join(root, name);
  writeFileSync(f, text);
  return f;
};
const write = (root, doc, text, libs) =>
  JSON.parse(run(["write", "--doc", doc, ...(text === undefined ? [] : ["--from", src(root, text)]), ...(libs === undefined ? [] : ["--libs", libs]), "--root", root]));
const rejects = (fn, re) => assert.throws(fn, (e) => e.code === 2 && re.test(e.message));
const read = (root, f) => readFileSync(join(root, f), "utf8");
const BLOCK = `${CONTEXT7_START}\nbloque\n${CONTEXT7_END}`;

test("write crea la constitución", () => {
  const root = project();
  const text = CONSTITUTION();
  assert.deepEqual(write(root, "constitution", text), { doc: "constitution", file: "docs/CONSTITUTION.md", result: "creado" });
  assert.equal(read(root, "docs/CONSTITUTION.md"), text);
});

test("write conserva un fichero que existe", () => {
  const root = project();
  put(root, "docs/CONSTITUTION.md", "propio\n");
  put(root, "AGENTS.md", "propio\n");
  assert.equal(write(root, "constitution", CONSTITUTION()).result, "conservado");
  assert.equal(write(root, "agents", AGENTS()).result, "conservado");
  assert.equal(read(root, "docs/CONSTITUTION.md"), "propio\n");
  assert.equal(read(root, "AGENTS.md"), "propio\n");
});

test("write conserva antes de validar el contenido (CB-01)", () => {
  const root = project();
  put(root, "AGENTS.md", `Texto propio\n\n${BLOCK}\n`);
  assert.equal(write(root, "agents", "inválido").result, "conservado");
  assert.equal(detect(root).files.agents.state, "existe");
});

test("write rechaza un contenido sin una sección", () => {
  const root = project();
  rejects(() => write(root, "constitution", CONSTITUTION().replace("## Principios", "## Otro")), /## Principios/);
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), false);
});

test("write rechaza un comentario de la plantilla", () => {
  const root = project();
  rejects(() => write(root, "constitution", CONSTITUTION().replace("Gestionar tareas.", "<!-- guía -->\nGestionar tareas.")), /comentario/i);
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), false);
});

test("write rechaza un enlace roto", () => {
  const root = project();
  put(root, "docs/CONSTITUTION.md", "x");
  rejects(() => write(root, "agents", AGENTS(undefined, "[Estilo](docs/STYLE.md)\n")), /docs\/STYLE\.md/);
  assert.equal(existsSync(join(root, "AGENTS.md")), false);
});

test("write rechaza AGENTS.md sin el enlace a la constitución antes de su primera sección", () => {
  const root = project();
  rejects(() => write(root, "agents", AGENTS("nada")), /docs\/CONSTITUTION\.md/);
  assert.equal(existsSync(join(root, "AGENTS.md")), false);
});

test("write conserva el bloque de Context7 al final", () => {
  const root = project();
  put(root, "docs/CONSTITUTION.md", "x");
  put(root, "AGENTS.md", `\n\n${BLOCK}\n\n`);
  assert.equal(write(root, "agents", AGENTS()).result, "creado");
  assert.equal(read(root, "AGENTS.md"), `${AGENTS().trimEnd()}\n\n${BLOCK}\n`);
});

test("write crea el bloque de Context7 con las librerías confirmadas", () => {
  const root = project();
  put(root, "docs/CONSTITUTION.md", "x");
  assert.equal(write(root, "agents", AGENTS(), "zod,@scope/pkg,zod").result, "creado");
  const text = read(root, "AGENTS.md");
  assert.equal(text, `${AGENTS().trimEnd()}\n\n${context7Block(["zod", "@scope/pkg"])}\n`);
  assert.equal(text.includes("delivery-workflow:docs-precedencia"), false);
});

test("write reengancha el bloque de Context7 y no lo refresca", () => {
  const root = project();
  put(root, "docs/CONSTITUTION.md", "x");
  put(root, "AGENTS.md", `\n\n${BLOCK}\n\n`);
  assert.equal(write(root, "agents", AGENTS(), "zod").result, "creado");
  const text = read(root, "AGENTS.md");
  assert.equal(text, `${AGENTS().trimEnd()}\n\n${BLOCK}\n`);
  assert.equal(text.includes("zod"), false);
});

test("write no retira el bloque de precedencia ni el de Context7", () => {
  const root = project();
  const precedence = "<!-- delivery-workflow:docs-precedencia -->\nregla\n<!-- /delivery-workflow:docs-precedencia -->";
  const own = `${AGENTS()}\n${precedence}\n\n${BLOCK}\n`;
  put(root, "AGENTS.md", own);
  assert.equal(write(root, "agents", AGENTS(), "zod").result, "conservado");
  assert.equal(read(root, "AGENTS.md"), own);
});

test("write rechaza una librería con espacios y no escribe", () => {
  const root = project();
  put(root, "docs/CONSTITUTION.md", "x");
  rejects(() => write(root, "agents", AGENTS(), "zod mal"), /Librería no válida/);
  assert.equal(existsSync(join(root, "AGENTS.md")), false);
});

test("write de la constitución ignora --libs", () => {
  const root = project();
  const text = CONSTITUTION();
  assert.equal(write(root, "constitution", text, "zod").result, "creado");
  assert.equal(read(root, "docs/CONSTITUTION.md"), text);
  assert.equal(read(root, "docs/CONSTITUTION.md").includes(CONTEXT7_START), false);
});

test("write crea CLAUDE.md con @AGENTS.md", () => {
  const root = project();
  put(root, ".claude/agents/a.md");
  put(root, "AGENTS.md", "texto\n");
  assert.equal(write(root, "claude").result, "creado");
  assert.equal(read(root, "CLAUDE.md"), "@AGENTS.md\n");
});

test("write crea CLAUDE.md con el bloque de Context7 bajo @AGENTS.md", () => {
  const root = project();
  put(root, ".claude/agents/a.md");
  put(root, "AGENTS.md", "texto\n");
  assert.equal(write(root, "claude", undefined, "zod").result, "creado");
  assert.equal(read(root, "CLAUDE.md"), `@AGENTS.md\n\n${context7Block(["zod"])}\n`);
});

test("write no añade el bloque a un CLAUDE.md que ya existe", () => {
  const root = project();
  put(root, ".claude/agents/a.md");
  put(root, "AGENTS.md", "texto\n");
  put(root, "CLAUDE.md", "@AGENTS.md\n");
  assert.equal(write(root, "claude", undefined, "zod").result, "conservado");
  assert.equal(read(root, "CLAUDE.md"), "@AGENTS.md\n");
});

test("write añade @AGENTS.md arriba de CLAUDE.md", () => {
  const root = project();
  put(root, ".claude/agents/a.md");
  put(root, "AGENTS.md", "texto\n");
  const own = `Propio\n\n${BLOCK}\n`;
  put(root, "CLAUDE.md", own);
  assert.equal(write(root, "claude").result, "actualizado");
  const text = read(root, "CLAUDE.md");
  assert.equal(text.split("\n")[0], "@AGENTS.md");
  assert.ok(text.endsWith(own));
});

test("write omite CLAUDE.md sin Claude Code", () => {
  const root = project();
  put(root, "AGENTS.md", "texto\n");
  assert.equal(write(root, "claude").result, "omitido");
  assert.equal(existsSync(join(root, "CLAUDE.md")), false);
});

test("write claude rechaza si AGENTS.md falta o solo tiene el bloque", () => {
  const root = project();
  put(root, ".claude/agents/a.md");
  rejects(() => write(root, "claude"), /AGENTS\.md/);
  put(root, "AGENTS.md", `${BLOCK}\n`);
  rejects(() => write(root, "claude"), /AGENTS\.md/);
  assert.equal(existsSync(join(root, "CLAUDE.md")), false);
});

test("write claude conserva un CLAUDE.md con @AGENTS.md que no está en la primera línea (CB-02)", () => {
  const root = project();
  put(root, ".claude/agents/a.md");
  put(root, "AGENTS.md", "texto\n");
  put(root, "CLAUDE.md", "Propio\n  @AGENTS.md  \n");
  assert.equal(write(root, "claude").result, "conservado");
  assert.equal(read(root, "CLAUDE.md"), "Propio\n  @AGENTS.md  \n");
});

test("write acepta una constitución sin datos personales", () => {
  const root = project();
  assert.equal(write(root, "constitution", CONSTITUTION("")).result, "creado");
  assert.doesNotMatch(read(root, "docs/CONSTITUTION.md"), /Datos personales/);
});

const HOLE = "<!-- pendiente de la persona responsable -->";

test("write acepta un campo hueco y setup-compliance lo lee vacío", () => {
  const root = project();
  assert.equal(write(root, "constitution", CONSTITUTION(PD(HOLE))).result, "creado");
  assert.ok(read(root, "docs/CONSTITUTION.md").includes(`**Estado de la DPIA:** ${HOLE}`));
  const pd = JSON.parse(runCompliance(["detect", "--root", root])).personalData;
  assert.equal(pd.declared, true);
  assert.equal(pd.dpiaStatus, null);
  assert.equal(pd.role, "responsable");
});

test("setup-compliance lee los cuatro campos", () => {
  const root = project();
  write(root, "constitution", CONSTITUTION());
  const pd = JSON.parse(runCompliance(["detect", "--root", root])).personalData;
  assert.deepEqual(pd, { declared: true, role: "responsable", dataSubjects: "alumnado", specialCategories: "no", dpiaStatus: "pendiente" });
});

test("write rechaza datos personales sin uno de los cuatro campos", () => {
  const root = project();
  rejects(() => write(root, "constitution", CONSTITUTION(PD().replace(/- \*\*Interesados:.*\n/, ""))), /Interesados/);
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), false);
});

test("write rechaza un comentario fuera del valor de un campo", () => {
  const root = project();
  rejects(() => write(root, "constitution", CONSTITUTION(`## Datos personales\n\n<!-- copia -->\n${PD().split("\n").slice(2).join("\n")}`)), /comentario/i);
});

test("repetir write conserva los tres ficheros", () => {
  const root = project();
  put(root, ".claude/agents/a.md");
  write(root, "constitution", CONSTITUTION());
  write(root, "agents", AGENTS());
  write(root, "claude");
  const before = ["docs/CONSTITUTION.md", "AGENTS.md", "CLAUDE.md"].map((f) => read(root, f));
  assert.deepEqual(["constitution", "agents", "claude"].map((d) => write(root, d, d === "claude" ? undefined : "x").result), ["conservado", "conservado", "conservado"]);
  assert.deepEqual(["docs/CONSTITUTION.md", "AGENTS.md", "CLAUDE.md"].map((f) => read(root, f)), before);
});

test("write con --doc desconocido, --from inexistente o sin --from sale con error y no escribe (CB-03)", () => {
  const root = project();
  const before = listing(root);
  rejects(() => run(["write", "--doc", "otro", "--from", src(root, "x"), "--root", root]), /--doc/);
  rejects(() => run(["write", "--doc", "constitution", "--from", join(root, "no.md"), "--root", root]), /no\.md/);
  rejects(() => run(["write", "--doc", "agents", "--root", root]), /--from/);
  rejects(() => run(["write", "--doc", "constitution", "--root", root]), /--from/);
  assert.deepEqual(listing(root), [...before, "_src.md"].sort());
  assert.equal(existsSync(join(root, "docs")), false);
});

test("write no comprueba enlaces externos ni anclas y resuelve los relativos desde docs/ (CB-04)", () => {
  const root = project();
  put(root, "README.md", "x");
  put(root, "docs/OTRO.md", "x");
  const links = "[a](https://x.y/z) [b](http://x.y) [c](mailto:a@b.c) [d](#ancla) [e](../README.md#seccion) [f](OTRO.md)\n";
  assert.equal(write(root, "constitution", CONSTITUTION("").replace("Gestionar tareas.", `Gestionar tareas. ${links}`)).result, "creado");
  const root2 = project();
  rejects(() => write(root2, "constitution", CONSTITUTION("").replace("Gestionar tareas.", "[f](OTRO.md)")), /OTRO\.md/);
});

test("write de la constitución con datos personales sin la plantilla de la guía sale con error que nombra la ruta (CB-10)", () => {
  // La plantilla vive en .apm/skills/data-protection-guideline; se copia el script a un árbol sin ella.
  const base = realpathSync(mkdtempSync(join(tmpdir(), "scn-skill-")));
  const skill = join(base, "setup-constitution");
  const from = new URL("../.apm/skills/setup-constitution/", import.meta.url).pathname;
  execFileSync("cp", ["-R", from, skill]);
  const root = project();
  const f = src(root, CONSTITUTION());
  assert.throws(
    () => execFileSync("node", [join(skill, "scripts", "setup-constitution.mjs"), "write", "--doc", "constitution", "--from", f, "--root", root], { stdio: "pipe" }),
    (e) => e.status !== 0 && /data-protection-guideline[\\/]assets[\\/]datos-personales\.md/.test(String(e.stderr)),
  );
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), false);
});

test("write crea docs/ si falta y no deja temporales", () => {
  const root = project();
  write(root, "constitution", CONSTITUTION());
  assert.deepEqual(readdirSync(join(root, "docs")), ["CONSTITUTION.md"]);
});

test("lanzado por una ruta con enlace simbólico, detect escribe y write rechazado sale con error (CB-12)", () => {
  const real = realpathSync(new URL("../.apm/skills/setup-constitution/scripts/setup-constitution.mjs", import.meta.url).pathname);
  const links = mkdtempSync(join(tmpdir(), "scn-link-"));
  const link = join(links, "skills");
  symlinkSync(join(real, "..", "..", ".."), link);
  const script = join(link, "setup-constitution", "scripts", "setup-constitution.mjs");
  const root = project();
  const out = execFileSync("node", [script, "detect", "--root", root], { encoding: "utf8" });
  assert.equal(JSON.parse(out).files.constitution.state, "ausente");
  const f = src(root, CONSTITUTION().replace("## Principios", "## Otra"));
  assert.throws(
    () => execFileSync("node", [script, "write", "--doc", "constitution", "--from", f, "--root", root], { encoding: "utf8", stdio: "pipe" }),
    (e) => e.status !== 0 && /Principios/.test(String(e.stderr)),
  );
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), false);
});

test("write claude conserva CLAUDE.md enlazado a AGENTS.md", () => {
  const root = project();
  put(root, ".claude/agents/a.md");
  put(root, "AGENTS.md", "texto propio\n");
  symlinkSync("AGENTS.md", join(root, "CLAUDE.md"));
  assert.equal(write(root, "claude").result, "conservado");
  assert.equal(lstatSync(join(root, "CLAUDE.md")).isSymbolicLink(), true);
  assert.equal(read(root, "AGENTS.md"), "texto propio\n");
});

test("write claude conserva AGENTS.md enlazado a CLAUDE.md", () => {
  const root = project();
  put(root, ".claude/agents/a.md");
  put(root, "CLAUDE.md", "texto propio\n");
  symlinkSync("CLAUDE.md", join(root, "AGENTS.md"));
  assert.equal(write(root, "claude").result, "conservado");
  assert.equal(lstatSync(join(root, "AGENTS.md")).isSymbolicLink(), true);
  assert.equal(read(root, "CLAUDE.md"), "texto propio\n");
});

test("write claude sin Claude Code devuelve omitido aunque CLAUDE.md y AGENTS.md sean el mismo fichero (CB-01)", () => {
  const root = project();
  put(root, "AGENTS.md", "texto propio\n");
  symlinkSync("AGENTS.md", join(root, "CLAUDE.md"));
  assert.equal(write(root, "claude").result, "omitido");
  assert.equal(read(root, "AGENTS.md"), "texto propio\n");
});

test("write conserva una constitución vacía o con solo el bloque de Context7", () => {
  for (const text of ["", `${BLOCK}\n`]) {
    const root = project();
    put(root, "docs/CONSTITUTION.md", text);
    assert.equal(write(root, "constitution", CONSTITUTION()).result, "conservado");
    assert.equal(read(root, "docs/CONSTITUTION.md"), text);
    assert.equal(detect(root).files.constitution.state, "existe");
  }
});

test("una opción sin valor sale con código 2 y no escribe", () => {
  const root = project();
  const other = project({ git: true });
  const f = src(root, CONSTITUTION());
  const casos = [
    [["write", "--doc", "constitution", "--from", f, "--root"], /--root/],
    [["write", "--root", "--doc", "constitution", "--from", f], /--root/],
    [["write", "--root", "", "--doc", "constitution", "--from", f], /--root/],
    [["write", "--doc", "--from", f], /--doc/],
    [["write", "--doc", "agents", "--from"], /--from/],
    [["detect", "--root"], /--root/],
  ];
  const before = [listing(root), listing(other)];
  for (const [args, re] of casos) {
    const r = spawnSync("node", [new URL("../.apm/skills/setup-constitution/scripts/setup-constitution.mjs", import.meta.url).pathname, ...args], { cwd: other, encoding: "utf8" });
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, re);
  }
  assert.deepEqual([listing(root), listing(other)], before);
});

test("write rechaza docs/ enlazado fuera del proyecto", () => {
  const root = project();
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "scn-out-")));
  symlinkSync(outside, join(root, "docs"));
  rejects(() => write(root, "constitution", CONSTITUTION()), new RegExp(outside.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.deepEqual(readdirSync(outside), []);
});

test("write rechaza docs/ enlazado a una ruta rota (CB-02)", () => {
  const root = project();
  symlinkSync(join(root, "no-existe"), join(root, "docs"));
  rejects(() => write(root, "constitution", CONSTITUTION()), /docs/);
  assert.equal(existsSync(join(root, "no-existe")), false);
});

test("write acepta docs/ enlazado dentro del proyecto", () => {
  const root = project();
  mkdirSync(join(root, "otra"));
  symlinkSync("otra", join(root, "docs"));
  assert.equal(write(root, "constitution", CONSTITUTION()).result, "creado");
  assert.equal(existsSync(join(root, "otra", "CONSTITUTION.md")), true);
});

test("una raíz alcanzada por un enlace simbólico no cuenta como fuera del proyecto (CB-03)", () => {
  const root = project();
  const links = mkdtempSync(join(tmpdir(), "scn-rootlink-"));
  const link = join(links, "p");
  symlinkSync(root, link);
  assert.equal(write(link, "constitution", CONSTITUTION()).result, "creado");
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), true);
});

test("write valida ## Datos Personales con otras mayúsculas", () => {
  const root = project();
  rejects(() => write(root, "constitution", CONSTITUTION("## Datos Personales\n\n- **Rol en el tratamiento:** responsable\n")), /Interesados.*Categorías especiales.*Estado de la DPIA|Interesados/s);
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), false);
});

test("write acepta un campo hueco bajo ## Datos Personales y setup-compliance lo lee", () => {
  const root = project();
  assert.equal(write(root, "constitution", CONSTITUTION(PD(HOLE).replace("## Datos personales", "## Datos Personales"))).result, "creado");
  const pd = JSON.parse(runCompliance(["detect", "--root", root])).personalData;
  assert.deepEqual(pd, { declared: true, role: "responsable", dataSubjects: "alumnado", specialCategories: "no", dpiaStatus: null });
});

test("write rechaza un comentario detrás del valor de un campo", () => {
  const root = project();
  rejects(() => write(root, "constitution", CONSTITUTION(PD().replace("responsable", "responsable <!-- … -->"))), /comentario/i);
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), false);
});

test("write acepta enlaces codificados, con paréntesis y dentro de código", () => {
  const root = project();
  put(root, "docs/CONSTITUTION.md", "x");
  put(root, "mi doc.md", "x");
  put(root, "app/(auth)/page.md", "x");
  const extra = "[a](mi%20doc.md) [b](app/(auth)/page.md) `[x](no-existe.md)`\n\n```\n[y](no-existe.md)\n```\n\n";
  assert.equal(write(root, "agents", AGENTS(undefined, extra)).result, "creado");
});

test("write nombra entero un enlace roto con paréntesis", () => {
  const root = project();
  rejects(() => write(root, "agents", AGENTS(undefined, "[a](app/(auth)/nada.md)\n\n")), /app\/\(auth\)\/nada\.md/);
  assert.equal(existsSync(join(root, "AGENTS.md")), false);
});

test("write rechaza una sección vacía de la plantilla", () => {
  const root = project();
  rejects(() => write(root, "constitution", CONSTITUTION("").replace("Sin dependencias nuevas.\n", "")), /Principios/);
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), false);
});

test("write acepta una sección cuyo único contenido es código", () => {
  const root = project();
  write(root, "constitution", CONSTITUTION("").replace("Sin dependencias nuevas.\n", "```\nsin dependencias\n```\n"));
  assert.match(read(root, "docs/CONSTITUTION.md"), /sin dependencias/);
  const root2 = project();
  write(root2, "constitution", CONSTITUTION(""));
  const agents = AGENTS().replace("Lo que hay.\n", "`docs/CONSTITUTION.md`\n");
  write(root2, "agents", agents);
  assert.match(read(root2, "AGENTS.md"), /## Documentos/);
});

test("write rechaza AGENTS.md con el título de la plantilla", () => {
  const root = project();
  rejects(() => write(root, "agents", AGENTS().replace("# Proyecto", "# Nombre del proyecto")), /Nombre del proyecto/);
  assert.equal(existsSync(join(root, "AGENTS.md")), false);
});

test("detect dice si la constitución tiene datos personales", () => {
  const root = project();
  assert.equal(detect(root).files.constitution.personalData, false);
  put(root, "docs/CONSTITUTION.md", "# C\n");
  assert.equal(detect(root).files.constitution.personalData, false);
  put(root, "docs/CONSTITUTION.md", "# C\n\n## datos PERSONALES\n\n- **Rol en el tratamiento:** x\n");
  assert.equal(detect(root).files.constitution.personalData, true);
});

test("la skill trae SKILL.md, plantillas y script", () => {
  const dir = join(import.meta.dirname, "..", ".apm", "skills", "setup-constitution");
  for (const f of ["SKILL.md", "assets/CONSTITUTION.template.md", "assets/AGENTS.template.md", "scripts/setup-constitution.mjs"]) {
    assert.ok(existsSync(join(dir, f)), f);
  }
  const skill = readFileSync(join(dir, "SKILL.md"), "utf8");
  assert.match(skill, /^---\nname: setup-constitution\ndescription: /);
});

test("plantillas y SKILL anclan cinco bloques en AGENTS y contrato anti-redundancia", () => {
  const dir = join(import.meta.dirname, "..", ".apm", "skills", "setup-constitution");
  const skill = readFileSync(join(dir, "SKILL.md"), "utf8");
  const agentsTpl = readFileSync(join(dir, "assets/AGENTS.template.md"), "utf8");
  const constitutionTpl = readFileSync(join(dir, "assets/CONSTITUTION.template.md"), "utf8");
  assert.doesNotMatch(agentsTpl, /Lo que no se commitea/);
  assert.doesNotMatch(skill, /seis secciones/);
  assert.match(skill, /cinco bloques/);
  assert.match(skill, /no pegues el README|no pegar párrafos del README/);
  assert.match(agentsTpl, /No reescribir Objetivo/);
  assert.match(constitutionTpl, /no pegar párrafos del README/);
  assert.match(constitutionTpl, /no citan issues ni pull requests/);
  assert.match(skill, /no citan issues ni pull requests/);
  assert.match(skill, /README\.md`.*requisitos/);
  assert.match(skill, /ARCHITECTURE\.md`.*fronteras/);
  assert.match(agentsTpl, /fronteras/);
});

test("write --doc agents no exige la sección antigua de gitignore", () => {
  const root = project();
  put(root, "docs/CONSTITUTION.md", "x");
  assert.equal(write(root, "agents", AGENTS()).result, "creado");
  assert.doesNotMatch(read(root, "AGENTS.md"), /Lo que no se commitea/);
});

test("write no sigue un enlace simbólico en la ruta del temporal", () => {
  const root = project();
  mkdirSync(join(root, "docs"));
  const victim = join(root, "victima.txt");
  writeFileSync(victim, "intacto\n");
  const tmp = join(root, "docs", `CONSTITUTION.md.${process.pid}.tmp`);
  symlinkSync(victim, tmp);
  rejects(() => write(root, "constitution", CONSTITUTION()), new RegExp(`${process.pid}\\.tmp`));
  assert.equal(read(root, "victima.txt"), "intacto\n");
  assert.equal(lstatSync(tmp).isSymbolicLink(), true);
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), false);
});

test("write no sigue un enlace simbólico roto en la ruta del temporal", () => {
  const root = project();
  mkdirSync(join(root, "docs"));
  const tmp = join(root, "docs", `CONSTITUTION.md.${process.pid}.tmp`);
  symlinkSync(join(root, "no-existe.txt"), tmp);
  rejects(() => write(root, "constitution", CONSTITUTION()), /\.tmp/);
  assert.equal(existsSync(join(root, "no-existe.txt")), false);
  assert.equal(lstatSync(tmp).isSymbolicLink(), true);
});

test("write no pisa ni borra un fichero en la ruta del temporal", () => {
  const root = project();
  const tmp = join(root, "docs", `CONSTITUTION.md.${process.pid}.tmp`);
  put(root, `docs/CONSTITUTION.md.${process.pid}.tmp`, "ajeno\n");
  rejects(() => write(root, "constitution", CONSTITUTION()), new RegExp(`${process.pid}\\.tmp`));
  assert.equal(readFileSync(tmp, "utf8"), "ajeno\n");
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), false);
});

test("write borra su temporal si el renombrado falla", () => {
  const root = project();
  put(root, "docs/.keep", "");
  mock.method(fs, "renameSync", () => {
    throw new Error("rename simulado");
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => write(root, "constitution", CONSTITUTION()), /rename simulado/);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), false);
  assert.deepEqual(readdirSync(join(root, "docs")), [".keep"]);
  assert.equal(write(root, "constitution", CONSTITUTION()).result, "creado");
});

test("write no cuenta una sección de la plantilla dentro de un bloque de código", () => {
  const root = project();
  const text = CONSTITUTION("").replace("## Principios\n\nSin dependencias nuevas.\n", "```\n## Principios\n\nSin dependencias nuevas.\n```\n");
  rejects(() => write(root, "constitution", text), /Principios/);
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), false);
});

test("write nombra las secciones que siguen a un bloque de código sin cerrar (CB-02)", () => {
  const root = project();
  const text = CONSTITUTION("").replace("## Principios", "```\n## Principios");
  rejects(() => write(root, "constitution", text), /Principios/);
  assert.equal(existsSync(join(root, "docs/CONSTITUTION.md")), false);
});

test("detect no cuenta ## Datos personales dentro de un bloque de código", () => {
  const root = project();
  put(root, "docs/CONSTITUTION.md", "# C\n\n```\n## Datos personales\n\n- **Rol en el tratamiento:** x\n```\n");
  assert.equal(detect(root).files.constitution.personalData, false);
});

test("write acepta una constitución cuyo ## Datos personales solo está en un bloque de código", () => {
  const root = project();
  const text = CONSTITUTION("```\n## Datos personales\n```\n");
  assert.equal(write(root, "constitution", text).result, "creado");
});

test("un encabezado dentro de código no cierra ## Datos personales", () => {
  const root = project();
  const withCode = PD().replace("- **Interesados:", "```\n## Ejemplo\n```\n\n- **Interesados:");
  assert.equal(write(root, "constitution", CONSTITUTION(withCode)).result, "creado");
  const pd = JSON.parse(runCompliance(["detect", "--root", root])).personalData;
  assert.equal(pd.declared, true);
  assert.equal(detect(root).files.constitution.personalData, true);
});

test("un encabezado dentro de código no abre ## Datos personales ni exige sus campos", () => {
  const root = project();
  const text = CONSTITUTION("```\n## Datos personales\n\n- sin campos\n```\n");
  assert.equal(write(root, "constitution", text).result, "creado");
});

test("un acento grave suelto en dos secciones no oculta las que hay entre ellas (CB-03)", () => {
  const root = project();
  const text = CONSTITUTION("")
    .replace("Gestionar tareas.", "Gestionar ` tareas.")
    .replace("Sin dependencias nuevas.", "Sin ` dependencias nuevas.");
  assert.equal(write(root, "constitution", text).result, "creado");
});

test("la plantilla y la entrevista traen las cuatro líneas fijas de Comandos", () => {
  // Escenario 9: la plantilla lleva las cuatro líneas y la entrevista las pregunta y las escribe con ese formato.
  const dir = join(import.meta.dirname, "..", ".apm", "skills", "setup-constitution");
  const agentsTpl = readFileSync(join(dir, "assets/AGENTS.template.md"), "utf8");
  assert.match(agentsTpl, /## Comandos\n\n(?:<!--[^>]*-->\n\n)?- Lint: no hay\n- Formato: no hay\n- Tests: no hay\n- Instalar: no hay\n/);
  const skill = readFileSync(join(dir, "SKILL.md"), "utf8");
  assert.match(skill, /las cuatro líneas fijas `- Lint:`, `- Formato:`, `- Tests:` e `- Instalar:`/);
  assert.match(skill, /Los comandos que se preguntan son cuatro y van en líneas fijas de `## Comandos`: `- Lint:`, `- Formato:` \(en modo comprobación: el comando que no reescribe ficheros\), `- Tests:` e `- Instalar:`; cada una se escribe con el comando que la persona confirma o `no hay`/);
  assert.match(skill, /El de fronteras no se pregunta aquí: sigue en `- Comando:` de `docs\/ARCHITECTURE\.md`/);
});
