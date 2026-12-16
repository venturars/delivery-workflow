// Copias del script de reglas, subpaquetes por herramienta y comando `--check` de sync-rules-guard.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { COPIES, SOURCE, sourceFiles, sync } from "../.github/scripts/sync-rules-guard.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(root, ".github/scripts/sync-rules-guard.mjs");

/** Fichero a fichero: la copia es igual a la fuente. */
function compare(copy) {
  const problems = [];
  for (const file of sourceFiles(root)) {
    const to = join(root, copy, file);
    if (!existsSync(to)) problems.push(`falta ${copy}/${file}`);
    else if (!readFileSync(join(root, SOURCE, file)).equals(readFileSync(to))) problems.push(`difiere ${copy}/${file}`);
  }
  return problems;
}

test("las_copias_son_iguales_a_la_fuente", () => {
  assert.ok(sourceFiles(root).includes("rules-guard.mjs"));
  assert.ok(sourceFiles(root).some((f) => f.startsWith("lib/")));
  assert.ok(sourceFiles(root).filter((f) => f.startsWith("rules/")).length >= 8);
  for (const copy of COPIES) assert.deepEqual(compare(copy), [], copy);
  assert.deepEqual(sync(root, false), []);
  const result = spawnSync("node", [SCRIPT, "--check"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("las_copias_cubren_cursor_codex_y_la_skill", () => {
  assert.deepEqual([...COPIES].sort(), [
    ".apm/skills/setup-rules-guard/assets/rules-guard",
    "rules-guard-codex/.apm/hooks/scripts",
    "rules-guard-cursor/.apm/hooks/scripts",
  ]);
});

test("la_copia_de_la_skill_es_igual_a_la_fuente", () => {
  assert.deepEqual(compare(".apm/skills/setup-rules-guard/assets/rules-guard"), []);
});

test("check_falla_con_una_copia_modificada_ausente_o_sobrante", () => {
  const tmp = mkdtempSync(join(tmpdir(), "rules-guard-sync-"));
  try {
    for (const dir of [SOURCE, ...COPIES]) cpSync(join(root, dir), join(tmp, dir), { recursive: true });
    const check = () => spawnSync("node", [SCRIPT, "--check", "--root", tmp], { encoding: "utf8" });
    assert.equal(check().status, 0);

    for (const copy of COPIES) {
      writeFileSync(join(tmp, copy, "rules/r1-force-push.mjs"), "// modificada\n");
      const changed = check();
      assert.equal(changed.status, 1, copy);
      assert.match(changed.stdout, new RegExp(`difiere ${copy.replace(/[.]/g, "\\.")}/rules/r1-force-push\\.mjs`));
      cpSync(join(root, copy, "rules/r1-force-push.mjs"), join(tmp, copy, "rules/r1-force-push.mjs"));

      rmSync(join(tmp, copy, "lib/shell.mjs"));
      assert.match(check().stdout, /falta .*lib\/shell\.mjs/);
      assert.equal(check().status, 1);
      cpSync(join(root, copy, "lib/shell.mjs"), join(tmp, copy, "lib/shell.mjs"));

      writeFileSync(join(tmp, copy, "rules/r9-extra.mjs"), "export {};\n");
      assert.match(check().stdout, /sobra .*rules\/r9-extra\.mjs/);
      rmSync(join(tmp, copy, "rules/r9-extra.mjs"));
    }
    assert.equal(check().status, 0);

    // Sin --check, regenera.
    writeFileSync(join(tmp, COPIES[0], "rules-guard.mjs"), "// vieja\n");
    assert.equal(spawnSync("node", [SCRIPT, "--root", tmp], { encoding: "utf8" }).status, 0);
    assert.equal(check().status, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("los_adaptadores_son_propios_y_no_se_copian", () => {
  const files = sourceFiles(root);
  assert.equal(files.some((f) => /rules-guard-(cursor|codex)/.test(f)), false);
  assert.ok(existsSync(join(root, "rules-guard-cursor/.apm/hooks/scripts/rules-guard-cursor.mjs")));
  assert.ok(existsSync(join(root, "rules-guard-codex/.apm/hooks/scripts/rules-guard-codex.mjs")));
  assert.equal(existsSync(join(root, "rules-guard-cursor/.apm/hooks/scripts/rules-guard-codex.mjs")), false);
  assert.equal(existsSync(join(root, "rules-guard-codex/.apm/hooks/scripts/rules-guard-cursor.mjs")), false);
});

/** Líneas `- …` de dependencies.apm de un manifiesto. */
function dependencies(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^ {2}apm:\s*$/.test(line));
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (/^ {0,2}\S/.test(line)) break;
    const m = /^ {4}- (.+)$/.exec(line);
    if (m) out.push(m[1].trim());
  }
  return out;
}

test("cada_subpaquete_declara_solo_su_herramienta", () => {
  const manifest = readFileSync(join(root, "apm.yml"), "utf8");
  const deps = dependencies(manifest);
  for (const tool of ["claude", "cursor", "codex"]) {
    assert.ok(deps.includes(`./rules-guard-${tool}`), `apm.yml declara rules-guard-${tool}`);
    const pkg = readFileSync(join(root, `rules-guard-${tool}/apm.yml`), "utf8");
    assert.match(pkg, new RegExp(`^targets: \\[${tool}\\]$`, "m"), `rules-guard-${tool} solo llega a ${tool}`);
    assert.equal(pkg.match(/^targets:/gm).length, 1);
  }
  // opencode no entra como hook: lo despliega la skill setup-rules-guard.
  assert.equal(deps.some((d) => /rules-guard-opencode/.test(d)), false);
  assert.equal(existsSync(join(root, "rules-guard-opencode")), false);
});

test("cada_hook_se_registra_en_su_herramienta", () => {
  const cursor = JSON.parse(readFileSync(join(root, "rules-guard-cursor/.apm/hooks/rules-guard.json"), "utf8"));
  assert.equal(cursor.version, 1);
  assert.equal(cursor.hooks.preToolUse.length, 1);
  assert.equal(cursor.hooks.preToolUse[0].matcher, "Shell");
  assert.equal(cursor.hooks.preToolUse[0].command, "node ./scripts/rules-guard-cursor.mjs");
  assert.equal(cursor.hooks.preToolUse[0].timeout, 10);
  assert.equal("failClosed" in cursor.hooks.preToolUse[0], false);
  assert.deepEqual(Object.keys(cursor.hooks).sort(), ["beforeReadFile", "preToolUse"]);
  assert.deepEqual(cursor.hooks.beforeReadFile, [{ command: "node ./scripts/rules-guard-cursor.mjs", timeout: 10 }]);

  const codex = JSON.parse(readFileSync(join(root, "rules-guard-codex/.apm/hooks/rules-guard.json"), "utf8"));
  assert.deepEqual(Object.keys(codex.hooks), ["PreToolUse"]);
  const entry = codex.hooks.PreToolUse[0];
  assert.equal(entry.matcher, "^(Bash|apply_patch|spawn_agent)$");
  assert.deepEqual(entry.hooks, [{ type: "command", command: "node ./scripts/rules-guard-codex.mjs", timeout: 10 }]);
  for (const [dir, adapter] of [["rules-guard-cursor", "rules-guard-cursor.mjs"], ["rules-guard-codex", "rules-guard-codex.mjs"]]) {
    assert.ok(existsSync(join(root, dir, ".apm/hooks/scripts", adapter)), adapter);
  }
});
