// Skill setup-rules-guard: `detect`, `apply` y `reset` del plugin de opencode, y el contrato de la skill.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PLUGIN_DIR, apply, bundle, detect, reset } from "../.apm/skills/setup-rules-guard/scripts/setup-rules-guard.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = join(root, ".apm/skills/setup-rules-guard");
const SCRIPT = join(SKILL, "scripts/setup-rules-guard.mjs");

const tmp = () => mkdtempSync(join(tmpdir(), "setup-rules-guard-"));
const CICLO_NO_ARRANCA = "/delivery-workflow no arrancará el ciclo hasta volver a ejecutar apply.";
const cli = (cwd, ...args) => spawnSync("node", [SCRIPT, ...args], { cwd, encoding: "utf8" });

test("apply_detect_reset_y_edicion_a_mano", () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, ".opencode"));
    assert.deepEqual(
      { registered: detect(dir).registered, upToDate: detect(dir).upToDate },
      { registered: false, upToDate: false },
    );
    // detect no escribe.
    assert.equal(existsSync(join(dir, PLUGIN_DIR)), false);

    const first = apply(dir);
    assert.deepEqual(first.warnings, []);
    const plugin = join(dir, PLUGIN_DIR);
    for (const file of ["index.ts", "rules-guard.mjs", "lib/shell.mjs", "lib/git-context.mjs", "rules/r1-force-push.mjs", "rules/r8-docs-by-concept.mjs"]) {
      assert.ok(existsSync(join(plugin, file)), file);
    }
    assert.deepEqual(detect(dir), { registered: true, upToDate: true, edited: [], missing: [], outdated: [], path: PLUGIN_DIR });
    // Un segundo apply sin cambios no reescribe nada.
    assert.deepEqual(apply(dir).written, []);

    // Edición a mano: se conserva y avisa.
    writeFileSync(join(plugin, "index.ts"), "// editado a mano\n");
    assert.deepEqual(detect(dir).edited, ["index.ts"]);
    assert.equal(detect(dir).upToDate, false);
    const second = apply(dir);
    assert.deepEqual(second.kept, ["index.ts"]);
    assert.equal(second.warnings.length, 1);
    assert.match(second.warnings[0], /index\.ts.*cambios a mano/);
    assert.equal(readFileSync(join(plugin, "index.ts"), "utf8"), "// editado a mano\n");
    // Lo conserva también en un tercer apply.
    assert.deepEqual(apply(dir).kept, ["index.ts"]);

    // Una copia de reglas vieja (sin editar por la persona) se actualiza.
    writeFileSync(join(plugin, "index.ts"), readFileSync(join(SKILL, "assets/opencode-plugin/index.ts")));
    writeFileSync(join(plugin, "rules/r1-force-push.mjs"), "// vieja\n");
    assert.deepEqual(detect(dir).edited, ["rules/r1-force-push.mjs"]);

    assert.deepEqual(reset(dir), { removed: true, path: PLUGIN_DIR, warnings: [CICLO_NO_ARRANCA] });
    assert.equal(existsSync(plugin), false);
    assert.equal(existsSync(join(dir, ".opencode")), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("apply_sin_carpeta_y_reset_sin_plugin", () => {
  const dir = tmp();
  try {
    assert.deepEqual(reset(dir), { removed: false, path: PLUGIN_DIR, warnings: [CICLO_NO_ARRANCA] });
    assert.equal(existsSync(join(dir, ".opencode")), false);
    const result = apply(dir);
    assert.deepEqual(result.warnings, []);
    assert.ok(existsSync(join(dir, PLUGIN_DIR, "index.ts")));
    assert.equal(detect(dir).upToDate, true);
    assert.equal(reset(dir).removed, true);
    assert.equal(reset(dir).removed, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reset_avisa_de_que_el_ciclo_no_arranca", () => {
  const con = tmp();
  const sin = tmp();
  try {
    apply(con);
    for (const [dir, removed] of [[con, true], [sin, false]]) {
      const result = reset(dir);
      assert.equal(result.removed, removed);
      assert.equal(result.warnings.length, 1);
      assert.match(result.warnings[0], /\/delivery-workflow no arrancará el ciclo hasta volver a ejecutar apply/);
    }
    // Por proceso, el aviso sale en la salida JSON.
    const viaCli = cli(sin, "reset");
    assert.equal(viaCli.status, 0, viaCli.stderr);
    assert.deepEqual(JSON.parse(viaCli.stdout).warnings, [CICLO_NO_ARRANCA]);
    // La skill documenta el aviso en su línea de reset.
    const skill = readFileSync(join(SKILL, "SKILL.md"), "utf8");
    assert.match(skill, /`reset`:.*`warnings`.*\/delivery-workflow. no arrancará el ciclo/);
  } finally {
    rmSync(con, { recursive: true, force: true });
    rmSync(sin, { recursive: true, force: true });
  }
});

test("el_script_responde_json_por_stdout_y_solo_escribe_en_su_carpeta", () => {
  const dir = tmp();
  try {
    writeFileSync(join(dir, "marca.txt"), "x");
    const before = cli(dir, "detect");
    assert.equal(before.status, 0, before.stderr);
    assert.equal(JSON.parse(before.stdout).registered, false);
    assert.equal(existsSync(join(dir, ".opencode")), false);

    const done = cli(dir, "apply");
    assert.equal(done.status, 0, done.stderr);
    assert.ok(JSON.parse(done.stdout).written.includes("index.ts"));
    assert.equal(JSON.parse(cli(dir, "detect").stdout).upToDate, true);

    const viaRoot = spawnSync("node", [SCRIPT, "reset", "--root", dir], { cwd: root, encoding: "utf8" });
    assert.equal(JSON.parse(viaRoot.stdout).removed, true);
    assert.equal(readFileSync(join(dir, "marca.txt"), "utf8"), "x");

    for (const args of [[], ["otra"], ["detect", "--foo"]]) {
      const bad = cli(dir, ...args);
      assert.equal(bad.status, 2, args.join(" "));
      assert.match(bad.stderr, /Uso|no reconocido/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("la_skill_sigue_el_contrato_del_repositorio", () => {
  const skill = readFileSync(join(SKILL, "SKILL.md"), "utf8");
  const name = /^name:\s*(\S+)\s*$/m.exec(skill);
  assert.equal(name?.[1], "setup-rules-guard");
  const description = /^description:\s*"?(.*?)"?\s*$/m.exec(skill)?.[1] ?? "";
  assert.ok(description.length > 0 && description.length <= 300, `descripción de ${description.length} caracteres`);
  assert.match(description, /úsala|cuando/i);
  assert.match(skill, /### Herramienta: SETUP_RULES_GUARD/);
  assert.match(skill, /scripts\/setup-rules-guard\.mjs/);
  assert.ok(existsSync(SCRIPT));
  assert.ok(existsSync(join(root, "opencode-commands/.apm/prompts/setup-rules-guard.prompt.md")));
  assert.ok(bundle().has("index.ts"));
  assert.ok(bundle().has("rules-guard.mjs"));
});
