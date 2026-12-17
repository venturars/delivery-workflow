// Los comandos de las skills: cada skill de .apm/skills/ tiene su opencode-commands/.apm/prompts/<skill>.prompt.md
// y el generador los mantiene al día.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CommandsError, DEFAULT_ROOT, PROMPTS_PATH, diffPrompts, expectedPrompts, promptText, readSkillHeader, run,
} from "../.github/scripts/generate-skill-commands.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Un paquete mínimo: cada skill con su cabecera.
function packageWith(skills) {
  const dir = mkdtempSync(join(tmpdir(), "skill-commands-"));
  for (const [name, header] of Object.entries(skills)) {
    mkdirSync(join(dir, ".apm", "skills", name), { recursive: true });
    writeFileSync(join(dir, ".apm", "skills", name, "SKILL.md"), `---\n${header}\n---\n\n# ${name}\n`);
  }
  return dir;
}
const header = (name, description = `Hace ${name}.`) => `name: ${name}\ndescription: "${description}"`;

test("el generador apunta a la raíz de este repositorio", () => {
  assert.equal(DEFAULT_ROOT, root);
});

test("cada skill del paquete tiene su comando y ningún comando queda sin skill", () => {
  const diff = diffPrompts(root);
  assert.deepEqual(diff, { missing: [], extra: [], different: [] },
    "ejecuta node .github/scripts/generate-skill-commands.mjs y sube los cambios");
  assert.ok(expectedPrompts(root).size > 0);
});

test("los prompts del repositorio están al día", () => {
  // Escenario 24: --check no encuentra diferencias y hay un prompt por skill, incluidos los de setup-phoenix, start-phoenix y stop-phoenix.
  const out = execFileSync(process.execPath, [join(root, ".github/scripts/generate-skill-commands.mjs"), "--check", "--root", root], { encoding: "utf8" });
  assert.match(out, /al día/);
  const skills = expectedPrompts(root);
  assert.ok(skills.has("setup-phoenix"));
  assert.ok(skills.has("setup-rules-guard"));
  assert.match(readFileSync(join(root, PROMPTS_PATH, "setup-rules-guard.prompt.md"), "utf8"), /la skill `setup-rules-guard`/);
  assert.ok(existsSync(join(root, PROMPTS_PATH, "setup-phoenix.prompt.md")));
  assert.match(readFileSync(join(root, PROMPTS_PATH, "setup-phoenix.prompt.md"), "utf8"), /la skill `setup-phoenix`/);
  for (const name of ["start-phoenix", "stop-phoenix"]) {
    assert.ok(skills.has(name), `${name}: hay prompt esperado`);
    assert.ok(existsSync(join(root, PROMPTS_PATH, `${name}.prompt.md`)), `${name}: prompt generado`);
    const text = readFileSync(join(root, PROMPTS_PATH, `${name}.prompt.md`), "utf8");
    assert.match(text, new RegExp(`la skill \`${name}\``));
    assert.equal(text, skills.get(name), `${name}: igual que el generador`);
  }
  assert.equal(skills.size, 43);
  const prompts = readdirSync(join(root, PROMPTS_PATH)).filter((f) => f.endsWith(".prompt.md"));
  assert.equal(prompts.length, skills.size);
});

test("el comando lleva la descripción de la skill y carga la skill por su nombre", () => {
  for (const [name, text] of expectedPrompts(root)) {
    const skill = readSkillHeader(join(root, ".apm", "skills", name, "SKILL.md"));
    const file = readFileSync(join(root, PROMPTS_PATH, `${name}.prompt.md`), "utf8");
    assert.equal(file, text);
    assert.ok(file.startsWith(`---\ndescription: ${skill.description}\n---\n`), name);
    assert.ok(file.includes(`la skill \`${name}\``), name);
    assert.ok(file.includes("$ARGUMENTS"), name);
  }
});

test("un comando sale de la skill: nombre, descripción y argumentos", () => {
  assert.equal(
    promptText({ name: "demo", description: '"Hace demo."' }),
    '---\ndescription: "Hace demo."\n---\n\nCarga la skill `demo` y ejecútala con estos argumentos: $ARGUMENTS\n',
  );
});

test("--check dice qué comando falta, cuál sobra y cuál no coincide", () => {
  const dir = packageWith({ alfa: header("alfa"), beta: header("beta"), gamma: header("gamma") });
  run([], { root: dir });
  assert.equal(run(["--check"], { root: dir }), "Los comandos están al día con las skills.");

  rmPrompt(dir, "alfa");
  writeFileSync(join(dir, PROMPTS_PATH, "fantasma.prompt.md"), promptText({ name: "fantasma", description: '"Ya no existe."' }));
  writeFileSync(join(dir, PROMPTS_PATH, "beta.prompt.md"), "editado a mano\n");
  assert.deepEqual(diffPrompts(dir), { missing: ["alfa"], extra: ["fantasma"], different: ["beta"] });
  assert.throws(() => run(["--check"], { root: dir }), (e) => {
    assert.ok(e instanceof CommandsError);
    for (const line of [`falta ${PROMPTS_PATH}/alfa.prompt.md`, `sobra ${PROMPTS_PATH}/fantasma.prompt.md`, "no coincide con la skill beta"]) {
      assert.ok(e.message.includes(line), line);
    }
    return true;
  });
  assert.equal(existsSync(join(dir, PROMPTS_PATH, "alfa.prompt.md")), false, "--check no escribe");
});

test("sin opciones repone lo que falta, corrige lo que difiere y borra lo que sobra", () => {
  const dir = packageWith({ alfa: header("alfa"), beta: header("beta") });
  run([], { root: dir });
  rmPrompt(dir, "alfa");
  writeFileSync(join(dir, PROMPTS_PATH, "fantasma.prompt.md"), promptText({ name: "fantasma", description: '"Ya no existe."' }));
  writeFileSync(join(dir, PROMPTS_PATH, "beta.prompt.md"), "editado a mano\n");

  assert.equal(run([], { root: dir }), "Comandos escritos: 2. Borrados: 1.");
  assert.deepEqual(diffPrompts(dir), { missing: [], extra: [], different: [] });
  assert.equal(existsSync(join(dir, PROMPTS_PATH, "fantasma.prompt.md")), false);
});

test("un comando escrito a mano, sin skill, no se señala ni se borra", () => {
  const dir = packageWith({ alfa: header("alfa") });
  run([], { root: dir });
  const propio = join(dir, PROMPTS_PATH, "propio.prompt.md");
  writeFileSync(propio, "---\ndescription: Mío\n---\n\nHaz lo mío.\n");

  assert.deepEqual(diffPrompts(dir), { missing: [], extra: [], different: [] });
  assert.equal(run(["--check"], { root: dir }), "Los comandos están al día con las skills.");
  run([], { root: dir });
  assert.equal(readFileSync(propio, "utf8"), "---\ndescription: Mío\n---\n\nHaz lo mío.\n");
});

test("una skill nueva sin comando hace fallar --check con su nombre", () => {
  const dir = packageWith({ alfa: header("alfa") });
  run([], { root: dir });
  mkdirSync(join(dir, ".apm", "skills", "nueva"));
  writeFileSync(join(dir, ".apm", "skills", "nueva", "SKILL.md"), `---\n${header("nueva")}\n---\n`);
  assert.throws(() => run(["--check"], { root: dir }), /falta opencode-commands\/\.apm\/prompts\/nueva\.prompt\.md/);
});

test("una cabecera mal escrita para el generador da un error que dice dónde", () => {
  const noName = packageWith({ alfa: 'description: "Hace alfa."' });
  assert.throws(() => run(["--check"], { root: noName }), /faltan name o description/);

  const wrongFolder = packageWith({ alfa: header("otro") });
  assert.throws(() => run(["--check"], { root: wrongFolder }), /name es «otro» y la carpeta se llama «alfa»/);

  const unquoted = packageWith({ alfa: "name: alfa\ndescription: Hace alfa." });
  assert.throws(() => run(["--check"], { root: unquoted }), /entre comillas y en una sola línea/);
});

test("--root sin ruta da un error claro", () => {
  assert.throws(() => run(["--root"]), /--root pide una ruta/);
});

test("los comandos van en un paquete aparte solo para opencode, que apm.yml declara con ruta relativa", () => {
  const main = readFileSync(join(root, "apm.yml"), "utf8");
  const sub = readFileSync(join(root, "opencode-commands", "apm.yml"), "utf8");
  assert.match(main, /^dependencies:\n {2}apm:\n {4}- \.\/opencode-commands$/m);
  assert.match(sub, /^targets: \[opencode\]$/m);
  assert.equal(existsSync(join(root, ".apm", "prompts")), false, "los prompts no van en el paquete principal");
});

test("la ruta relativa no es una autodependencia: ni la comprobación ni el release la tocan", () => {
  const selfRelease = join(root, ".github/scripts/self-release.py");
  const repo = "venturars/delivery-workflow";
  const py = (...args) => execFileSync("python3", [selfRelease, ...args], { encoding: "utf8" });
  const manifest = join(root, "apm.yml");
  assert.equal(py("pin", repo, "--file", manifest), "", "la comprobación de la pull request no ve autodependencia");
  assert.equal(py("align", repo, "--check", "--file", manifest).trim(), "absent");

  // Lo que hace el release sobre staging: poner la versión y quitar la autodependencia.
  const copy = join(mkdtempSync(join(tmpdir(), "skill-commands-")), "apm.yml");
  writeFileSync(copy, readFileSync(manifest, "utf8"));
  py("set-version", "9.9.9", "--file", copy);
  py("align", repo, "--file", copy);
  const after = readFileSync(copy, "utf8");
  assert.match(after, /^version: "?9\.9\.9"?$/m);
  assert.match(after, /^dependencies:\n {2}apm:\n {4}- \.\/opencode-commands$/m);
});

function rmPrompt(dir, name) {
  rmSync(join(dir, PROMPTS_PATH, `${name}.prompt.md`));
}
