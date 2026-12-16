// Línea `Reglas:` de check-status y parada del orquestador: estado por herramienta, proceso y estructura.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rulesLine } from "../.apm/skills/check-status/scripts/rules-status.mjs";
import { apply } from "../.apm/skills/setup-rules-guard/scripts/setup-rules-guard.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(root, ".apm/skills/check-status/scripts/rules-status.mjs");
const read = (path) => readFileSync(join(root, path), "utf8");

const project = () => mkdtempSync(join(tmpdir(), "rules-status-"));
const put = (dir, file, content) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), typeof content === "string" ? content : JSON.stringify(content));
};
const cli = (dir, ...args) => spawnSync("node", [SCRIPT, "--root", dir, ...args], { encoding: "utf8", cwd: tmpdir() });

// Hook registrado como lo deja `apm install`, por herramienta.
const REGISTERED = {
  claude: [".claude/settings.json", { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node .claude/hooks/rules-guard-claude/scripts/rules-guard.mjs" }] }] } }],
  cursor: [".cursor/hooks.json", { version: 1, hooks: { preToolUse: [{ command: "node .cursor/hooks/rules-guard-cursor/scripts/rules-guard-cursor.mjs" }] } }],
  codex: [".codex/hooks.json", { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node .codex/hooks/rules-guard-codex/scripts/rules-guard-codex.mjs" }] }] } }],
};

function withDir(fn) {
  const dir = project();
  return Promise.resolve(fn(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("reglas_activas_por_herramienta", async () => {
  for (const [tool, [file, content]] of Object.entries(REGISTERED)) {
    await withDir(async (dir) => {
      put(dir, file, content);
      const line = await rulesLine({ root: dir, tool });
      if (tool === "codex") {
        assert.match(line, /^activas\. /);
        assert.match(line, /confiar en el proyecto/);
        assert.match(line, /no se comprueba/);
      } else {
        assert.equal(line, "activas", tool);
      }
      // Por proceso: la misma línea, sin prefijo y con salida 0.
      const run = cli(dir, "--tool", tool);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, `${line}\n`);
    });
  }
});

test("reglas_faltan_por_herramienta", async () => {
  for (const [tool, [file]] of Object.entries(REGISTERED)) {
    await withDir(async (dir) => {
      const orders = (line) => {
        assert.match(line, /^faltan/, tool);
        assert.ok(line.includes(file), `${tool}: nombra ${file}`);
        assert.ok(line.includes(`apm install --target ${tool}`), `${tool}: apm install`);
        assert.match(line, /apm approve --pending/);
        assert.match(line, /apm approve con el nombre que muestra/);
      };
      // Sin fichero.
      orders(await rulesLine({ root: dir, tool }));
      // Fichero sin el comando del hook de reglas.
      put(dir, file, tool === "cursor" ? { hooks: { preToolUse: [{ command: "node otro.mjs" }] } } : { hooks: { PreToolUse: [{ hooks: [{ command: "node otro.mjs" }] }] } });
      orders(await rulesLine({ root: dir, tool }));
      assert.match(cli(dir, "--tool", tool).stdout, /^faltan/);
    });
  }
});

test("reglas_opencode_sigue_a_detect", async () => {
  await withDir(async (dir) => {
    mkdirSync(join(dir, ".opencode"));
    const before = await rulesLine({ root: dir, tool: "opencode" });
    assert.match(before, /^faltan/);
    assert.match(before, /\/setup-rules-guard apply/);
    apply(dir);
    assert.equal(await rulesLine({ root: dir, tool: "opencode" }), "activas");
    assert.equal(cli(dir, "--tool", "opencode").stdout, "activas\n");
    // Copia de reglas vieja: sigue en activas y recomienda otro apply.
    writeFileSync(join(dir, ".opencode/plugins/delivery-workflow-rules-guard/rules/r1-force-push.mjs"), "// vieja\n");
    const stale = await rulesLine({ root: dir, tool: "opencode" });
    assert.match(stale, /^activas/);
    assert.match(stale, /otro \/setup-rules-guard apply/);
  });
});

test("reglas_no_se_pudo_comprobar", async () => {
  await withDir(async (dir) => {
    // Fichero de hooks que no es JSON.
    for (const [tool, [file]] of Object.entries(REGISTERED)) {
      put(dir, file, "{ no es json");
      const line = await rulesLine({ root: dir, tool });
      assert.match(line, /^no se pudo comprobar/, tool);
      assert.ok(line.includes(file), tool);
    }
    // Herramienta desconocida o ausente.
    assert.match(await rulesLine({ root: dir, tool: "vim" }), /^no se pudo comprobar.*desconocida \(vim\)/);
    assert.match(await rulesLine({ root: dir, tool: "" }), /^no se pudo comprobar.*herramienta activa/);
    const hint = await rulesLine({ root: dir, tool: "" });
    assert.match(hint, /GIT_WORKFLOW_TOOL/);
    assert.match(hint, /\.env/);
    for (const tool of ["opencode", "claude", "cursor", "codex"]) assert.match(hint, new RegExp(`\\b${tool}\\b`), tool);
    const bad = cli(dir, "--tool", "vim");
    assert.equal(bad.status, 0);
    assert.match(bad.stdout, /^no se pudo comprobar/);
    // Raíz que no existe: no lanza.
    assert.match(await rulesLine({ root: join(dir, "no-existe"), tool: "claude" }), /^(faltan|no se pudo comprobar)/);
  });
});

test("reglas_opencode_sin_detect_no_se_pudo_comprobar", async () => {
  // Sin la skill (no se puede borrar la del repo): se comprueba por estructura que ambos caminos existen.
  const source = read(".apm/skills/check-status/scripts/rules-status.mjs");
  assert.match(source, /no se pudo comprobar: falta la skill setup-rules-guard/);
  assert.match(source, /no se pudo comprobar: detect de setup-rules-guard falló/);
});

test("reglas_solo_cuenta_el_hook_de_la_herramienta", async () => {
  await withDir(async (dir) => {
    // El hook de otra herramienta, o su script en otro evento, no cuenta.
    put(dir, ".claude/settings.json", { hooks: { PreToolUse: [{ hooks: [{ command: "node rules-guard-cursor.mjs" }] }] } });
    assert.match(await rulesLine({ root: dir, tool: "claude" }), /^faltan/);
    put(dir, ".claude/settings.json", { hooks: { PostToolUse: [{ hooks: [{ command: "node rules-guard.mjs" }] }] } });
    assert.match(await rulesLine({ root: dir, tool: "claude" }), /^faltan/);
    put(dir, ".cursor/hooks.json", { hooks: { postToolUse: [{ command: "node rules-guard-cursor.mjs" }] } });
    assert.match(await rulesLine({ root: dir, tool: "cursor" }), /^faltan/);
    put(dir, ".codex/hooks.json", { hooks: { PreToolUse: [{ hooks: [{ command: "node rules-guard.mjs" }] }] } });
    assert.match(await rulesLine({ root: dir, tool: "codex" }), /^faltan/);
  });
});

test("reglas_ficheros_vacios_o_sin_hooks", async () => {
  await withDir(async (dir) => {
    for (const [tool, [file]] of Object.entries(REGISTERED)) {
      for (const content of [{}, { hooks: {} }, { hooks: null }, [], { hooks: { PreToolUse: "x", preToolUse: 3 } }, { hooks: { PreToolUse: [null, 1, {}, { hooks: "x" }] } }]) {
        put(dir, file, content);
        assert.match(await rulesLine({ root: dir, tool }), /^faltan/, `${tool} ${JSON.stringify(content)}`);
      }
      put(dir, file, "");
      assert.match(await rulesLine({ root: dir, tool }), /^no se pudo comprobar/, `${tool} vacío`);
    }
  });
});

test("reglas_mira_solo_la_herramienta_activa", async () => {
  await withDir(async (dir) => {
    // Registrado en Cursor y Codex, no en Claude: con Claude activo faltan.
    put(dir, ...REGISTERED.cursor);
    put(dir, ...REGISTERED.codex);
    assert.match(await rulesLine({ root: dir, tool: "claude" }), /^faltan: \.claude\/settings\.json/);
    assert.equal(await rulesLine({ root: dir, tool: "cursor" }), "activas");
    // Un fichero roto de otra herramienta no afecta a la activa.
    put(dir, ".claude/settings.json", "{ roto");
    assert.equal(await rulesLine({ root: dir, tool: "cursor" }), "activas");
    // Mira la carpeta dada (el worktree), no el directorio de trabajo del proceso.
    const run = cli(dir, "--tool", "cursor");
    assert.equal(run.stdout, "activas\n");
  });
});

test("check_status_escribe_la_linea_reglas", () => {
  const script = read(".apm/skills/check-status/scripts/check-status.sh");
  const lines = script.split(/\r?\n/);
  const at = (re) => lines.findIndex((line) => re.test(line));
  const hooks = at(/^hooks_line\b/);
  const rules = at(/^echo "Reglas: /);
  const models = at(/^echo "Modelos: /);
  assert.ok(hooks !== -1 && rules !== -1 && models !== -1, "hooks_line, Reglas: y Modelos: existen");
  assert.ok(hooks < rules && rules < models, "Reglas: va después de Hooks de git: y antes de Modelos:");
  assert.equal(lines.filter((line) => /echo "Reglas: /.test(line)).length, 1);

  // Lanza rules-status.mjs con la raíz de trabajo y la herramienta activa, y un fallo no para el script.
  const block = lines.slice(hooks, models).join("\n");
  assert.match(block, /rules-status\.mjs/);
  assert.match(block, /--root "\$root"/);
  assert.match(block, /--tool "\$active_tool"/);
  assert.match(block, /node "\$rules_script"[^\n]*\|\| rules=""/);
  assert.doesNotMatch(block, /\bexit\b/);
  assert.match(block, /\$\{rules:-no se pudo comprobar/);
  // Sin el script, la línea sigue (no depende de `set -e`).
  assert.match(block, /\[\[ -f "\$rules_script" \]\] && command -v node/);

  // La línea, en el orden de salida de la skill.
  const skill = read(".apm/skills/check-status/SKILL.md");
  const order = (needle) => skill.indexOf(needle);
  assert.ok(order("`Hooks de git:`") < order("`Reglas:`") && order("`Reglas:`") < order("`Modelos:`"));
  assert.match(skill, /\*\*Si `Reglas:` no dice «activas»\*\*/);
  assert.match(skill, /`activas`, `faltan` o `no se pudo comprobar`/);

  // Y por proceso, el script existe donde check-status.sh lo busca.
  const run = spawnSync("node", ["--check", SCRIPT], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});

const validacionOrquestador = () => {
  const skill = read(".apm/skills/delivery-workflow/SKILL.md");
  const validacion = skill.slice(skill.indexOf("2. **Validación:**"), skill.indexOf("3. **Procesamiento:**"));
  assert.ok(validacion.length > 0, "existe la sección Validación");
  return validacion;
};

test("el_orquestador_para_sin_constitucion_en_cualquier_momento", () => {
  const validacion = validacionOrquestador();
  const bullet = validacion
    .split(/\r?\n/)
    .find((line) => /^\s*- /.test(line) && /Constitución:/.test(line));
  assert.ok(bullet, "Validación tiene la viñeta de Constitución:");
  assert.match(bullet, /no dice `hecha`|`ausente`/, "condición: la constitución no está hecha");
  assert.match(bullet, /cualquier momento/, "aplica en cualquier momento del flujo");
  assert.match(bullet, /antes de crear la issue/, "para antes de crear la issue");
  assert.match(bullet, /rama/, "no crea la rama");
  assert.match(bullet, /pull request/, "no crea la pull request");
  assert.match(bullet, /subagente|continuar una tarea/, "no lanza subagentes ni continúa tareas");
  assert.match(bullet, /references\/gates\.md/, "enlaza la referencia de compuertas");
  assert.ok(validacion.indexOf("Constitución:") < validacion.indexOf("Antes de crear la issue"));

  // El detalle (motivo, paso, artefactos y CLAUDE.md fuera) vive en references/gates.md, sección «## Constitución».
  const gates = read(".apm/skills/delivery-workflow/references/gates.md");
  const section = gates.split(/^## Constitución\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  assert.ok(section.length > 0, "references/gates.md tiene la sección ## Constitución");
  assert.match(section, /\/setup-constitution/, "indica /setup-constitution");
  assert.match(section, /motivo/, "enseña el motivo");
  assert.match(section, /artefactos/, "la compuerta depende de los artefactos");
  assert.match(section, /no de haber ejecutado la skill/, "no depende de haber ejecutado la skill");
  assert.match(section, /en cualquier momento/, "aplica en cualquier momento del flujo");
  assert.match(section, /antes de crear la issue/, "para antes de crear la issue");
  assert.match(section, /subagente/, "no lanza subagentes");
  assert.doesNotMatch(section, /CLAUDE\.md/, "CLAUDE.md no participa en la compuerta de constitución");
});

test("el_orquestador_para_sin_reglas_activas", () => {
  const skill = read(".apm/skills/delivery-workflow/SKILL.md");
  const validacion = skill.slice(skill.indexOf("2. **Validación:**"), skill.indexOf("3. **Procesamiento:**"));
  assert.ok(validacion.length > 0, "existe la sección Validación");
  const bullet = validacion.split(/\r?\n/).find((line) => line.includes("`Reglas:`") || line.includes("Reglas:"));
  assert.ok(bullet, "Validación tiene la viñeta de Reglas:");
  assert.match(bullet, /^\s*- /);
  // Condición, parada antes de la issue y de cualquier subagente, y qué enseña.
  assert.match(bullet, /Reglas:.*no dice «activas»/);
  assert.match(bullet, /para antes de crear la issue/);
  assert.match(bullet, /lanzar un subagente/);
  assert.match(bullet, /motivo/);
  assert.match(bullet, /orden/);
  // Lo que sigue permitido.
  assert.match(bullet, /Guardar un trozo/);
  assert.match(bullet, /pedir revisión/);
  assert.match(bullet, /revisar una PR siguen/);
  // La parada va antes de crear la issue (viñeta de «Antes de crear la issue»).
  assert.ok(validacion.indexOf("Reglas:") < validacion.indexOf("Antes de crear la issue"));
  // No nombra la guardia del ciclo.
  assert.doesNotMatch(skill, /cycle-guard|Guardia:/i);
  // Los momentos que siguen permitidos existen en el flujo.
  assert.match(skill, /\*\*Guardar un trozo:\*\*/);
});

test("git_ignora_el_fichero_de_hooks_de_cursor", () => {
  const ignored = (path) => spawnSync("git", ["check-ignore", "-q", path], { cwd: root }).status === 0;
  assert.equal(ignored(".cursor/hooks.json"), true);
  assert.equal(ignored(".cursor/hooks/rules-guard-cursor/scripts/rules-guard-cursor.mjs"), true);
  assert.equal(ignored(".codex/hooks.json"), true);
  // Lo que `apm install` genera además para cada herramienta; `.codex/*` ya cubre el de Codex.
  assert.equal(ignored(".claude/hooks/rules-guard-claude/scripts/rules-guard.mjs"), true);
  assert.equal(ignored(".claude/apm-hooks.json"), true);
  assert.equal(ignored(".cursor/apm-hooks.json"), true);
  assert.equal(ignored(".codex/apm-hooks.json"), true);
  assert.equal(ignored(".opencode/agents/code-developer.md"), true);
  assert.equal(ignored(".agents/skills/check-status/SKILL.md"), true);
  assert.equal(ignored(".claude/agents/code-developer.md"), true);
  assert.equal(ignored(".cursor/agents/code-developer.md"), true);
  assert.equal(ignored(".claude/settings.json"), false);
  assert.equal(ignored(".codex/config.toml"), false);
  assert.equal(ignored(".claude/sandbox.json"), false);
});
