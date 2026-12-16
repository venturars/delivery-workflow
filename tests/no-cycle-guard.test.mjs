// El paquete ya no lleva la guardia del ciclo: ni entradas en apm.yml ni artefactos en el árbol.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const at = (path) => join(root, path);
const read = (path) => readFileSync(at(path), "utf8");
const rows = (path) => read(path).split(/\r?\n/);

/** Entradas `- …` de `dependencies.apm`, hasta la siguiente clave del manifiesto. */
function apmDependencies(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^ {2}apm:\s*$/.test(line));
  assert.notEqual(start, -1, "apm.yml declara dependencies.apm");
  const entries = [];
  for (const line of lines.slice(start + 1)) {
    if (/^ {0,2}\S/.test(line)) break;
    const entry = /^ {4}- (.+)$/.exec(line);
    if (entry) entries.push(entry[1].trim());
  }
  return entries;
}

const AUSENTES = [
  ".apm/skills/cycle-guard",
  "cycle-guard-claude",
  "cycle-guard-cursor",
  "cycle-guard-codex",
  "opencode-commands/.apm/prompts/cycle-guard.prompt.md",
  ".github/scripts/sync-cycle-guard.mjs",
  "tests/cycle-guard.test.mjs",
];

test("el_manifiesto_no_declara_paquetes_de_guardia", () => {
  const manifest = read("apm.yml");
  assert.deepEqual(apmDependencies(manifest), ["./opencode-commands", "./rules-guard-claude", "./rules-guard-cursor", "./rules-guard-codex"]);
  assert.match(manifest, /^ {2}mcp:\r?\n {4}- name: eur-lex$/m);
  assert.doesNotMatch(manifest, /cycle-guard/i);
  assert.doesNotMatch(manifest, /^hooks:/m);
  assert.match(manifest, /^targets: \[opencode, claude, cursor, codex\]$/m);
  assert.match(manifest, /^version: /m);
});

test("el_arbol_no_lleva_la_guardia", () => {
  for (const path of AUSENTES) assert.equal(existsSync(at(path)), false, `${path} sigue en el paquete`);

  // Ni skill, ni comando, ni script de sincronía, ni paquete de hooks de la guardia.
  for (const dir of [".apm/skills", "opencode-commands/.apm/prompts", ".github/scripts"]) {
    assert.deepEqual(readdirSync(at(dir)).filter((name) => /cycle-guard/i.test(name)), [], dir);
  }
  assert.deepEqual(readdirSync(at(".")).filter((name) => /^cycle-guard-/i.test(name)), [], "raíz del paquete");

  // No queda ningún hook ni plugin de guardia que `apm install` pueda registrar.
  assert.equal(existsSync(at(".apm/skills/cycle-guard/assets/opencode-plugin")), false);
  for (const tool of ["claude", "cursor", "codex"]) {
    assert.equal(existsSync(at(`cycle-guard-${tool}/.apm/hooks/cycle-guard.json`)), false, tool);
  }

  // `apm install` genera estos ficheros y carpetas para los hooks de reglas de Claude Code y de Cursor: son las únicas líneas admitidas.
  const rulesHooks = [".claude/hooks/", ".claude/apm-hooks.json", ".cursor/apm-hooks.json", ".cursor/hooks.json", ".cursor/hooks/"];
  const ignore = rows(".gitignore")
    .filter((line) => /cycle-guard|guardia|apm-hooks|\.claude\/hooks|\.cursor\/hooks/i.test(line))
    .filter((line) => !rulesHooks.includes(line.trim()));
  assert.deepEqual(ignore, [], ".gitignore conserva reglas de la guardia");
  for (const line of rulesHooks) {
    assert.ok(rows(".gitignore").some((row) => row.trim() === line), `.gitignore ignora ${line}`);
  }
});

test("check_status_no_escribe_la_linea_de_guardia", () => {
  const script = read(".apm/skills/check-status/scripts/check-status.sh");
  const skill = read(".apm/skills/check-status/SKILL.md");

  // El script ya no consulta la guardia ni escribe su línea, y la skill ya no la anuncia ni para por ella.
  assert.doesNotMatch(script, /cycle-guard/i);
  assert.doesNotMatch(script, /Guardia:/);
  assert.doesNotMatch(script, /guard_script|guard=""/);
  assert.doesNotMatch(skill, /Guardia:/);
  assert.doesNotMatch(skill, /cycle-guard/i);
  assert.doesNotMatch(skill, /no empieza por «activa»/);
  assert.doesNotMatch(skill, /El ciclo de `delivery-workflow` no arranca/);

  // Modelos: se conserva, con el resto de la salida en su orden y sin línea que sustituya a la guardia.
  assert.match(script, /^echo "Modelos: /m);
  const models = script.indexOf('echo "Modelos:');
  const remote = script.indexOf('echo "Remoto:', models);
  assert.notEqual(remote, -1, "check-status.sh conserva la línea Remoto:");
  assert.equal(
    script.slice(models, remote).split(/\r?\n/).filter((line) => /^echo\b/.test(line)).length,
    1,
    "entre Modelos: y Remoto: no se cuela otra línea de salida",
  );
  assert.match(
    skill,
    /los modelos de los agentes de la herramienta activa \(`Modelos:`: sin configurar, configurado o desincronizado; si `GIT_WORKFLOW_TOOL` no es válido, dice cómo corregirlo\), `Context7 remoto:` solo si la config de usuario de la herramienta activa declara el servidor remoto, el remoto con los commits/,
  );
  assert.match(skill, /\*\*Si `Modelos:` dice/);
  assert.match(script, /^[ \t]*echo "Último commit: /m);
});

test("el_orquestador_no_nombra_la_guardia", () => {
  const skill = read(".apm/skills/delivery-workflow/SKILL.md");

  // La skill deja de nombrar la guardia, el hook y el compactado, y pierde sus dos reglas de rechazo.
  for (const clave of [
    /cycle-guard/i,
    /Guardia:/,
    /\/compact\b/,
    /CYCLE_GUARD_CONTEXT_LIMIT/,
    /model_auto_compact_token_limit/,
    /La guardia rechaza por contexto/,
    /La guardia rechaza por otra issue/,
  ]) {
    assert.doesNotMatch(skill, clave, `el orquestador conserva ${clave}`);
  }
});
