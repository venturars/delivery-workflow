// Ciclo lite: cualquier tipo de tarea de hasta tres ficheros nombrados, con cierre solo si hay documentación desfasada.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_DIR = join(root, ".apm/skills/delivery-workflow");
const SKILL = join(SKILL_DIR, "SKILL.md");
const referencesDir = join(SKILL_DIR, "references");

// Sección «Ciclo lite» de references/flows.md, hasta la sección siguiente.
const liteSection = () => {
  const flows = readFileSync(join(referencesDir, "flows.md"), "utf8");
  return flows.split("## Ciclo lite")[1]?.split(/\n## /)[0] ?? "";
};

test("ciclo_lite_admite_cualquier_tipo_hasta_tres_ficheros", () => {
  const lite = liteSection();
  assert.ok(lite, "flows.md debe tener la sección Ciclo lite");
  assert.match(lite, /cualquier tipo/, "el ciclo lite no se limita a chore o docs");
  assert.match(lite, /como mucho tres ficheros nombrados en la issue/);
  assert.match(lite, /tests que escribe `code-tester` no cuentan/);
  assert.doesNotMatch(lite, /dos ficheros/, "el límite ya no es de dos ficheros");
  // Las cuatro condiciones que llevan al ciclo completo.
  assert.match(lite, /`## Datos personales`/);
  assert.match(lite, /añade una dependencia/);
  assert.match(lite, /decisión de `docs\/ARCHITECTURE\.md`/);
  assert.match(lite, /comportamiento observable/);
  assert.match(lite, /fuera de su módulo/);
  assert.match(lite, /de uno a tres requisitos/);
  assert.match(lite, /más de tres ficheros, pasa al ciclo completo/);
});

test("ciclo_lite_cierra_el_bloque_con_documentacion_desfasada", () => {
  const lite = liteSection();
  const step = lite.split("3. **")[1]?.split("4. **")[0] ?? "";
  assert.ok(step, "el ciclo lite debe tener el paso 3");
  assert.match(step, /documentación desfasada/);
  assert.match(step, /una vez el cierre del bloque/);
  assert.match(step, /línea `Tasks:` vacía/);
  assert.match(step, /issue-spec trace N/);
});

test("ciclo_lite_alineado_en_skill_plantilla_readme_y_glosario", () => {
  const skill = readFileSync(SKILL, "utf8");
  const description = skill.match(/^description: "(.*)"$/m)?.[1] ?? "";
  assert.match(description, /hasta tres ficheros va por el ciclo lite/);
  assert.doesNotMatch(description, /chore o docs pequeño/);
  assert.match(skill, /10\. El ciclo: el lite \(ver `references\/flows\.md`\) si el cambio toca como mucho tres ficheros nombrados/);
  assert.match(skill, /\*\*Ciclo lite\*\* \(cualquier tipo de tarea de hasta tres ficheros nombrados\)/);

  const others = {
    "assets/spec-lite.md": readFileSync(join(root, ".apm/skills/issue-spec/assets/spec-lite.md"), "utf8"),
    "README.md": readFileSync(join(root, "README.md"), "utf8"),
    "GLOSSARY.md": readFileSync(join(root, "GLOSSARY.md"), "utf8"),
  };
  for (const [name, text] of Object.entries(others)) {
    assert.match(text, /tres ficheros/, `${name}: el ciclo lite admite hasta tres ficheros`);
    assert.doesNotMatch(text, /`?chore`? o `?docs`? (que toca|pequeño|de como mucho|de hasta)/, `${name}: el ciclo lite no se limita a chore o docs`);
  }
});

// La spec corta tiene las mismas tasks de Pull request que la completa: commit y pedir la revisión.
test("spec_corta_trae_la_task_de_pedir_la_revision", () => {
  const assets = join(root, ".apm/skills/issue-spec/assets");
  const pullRequest = (file) => readFileSync(join(assets, file), "utf8").split("### Fase 4: Pull request")[1] ?? "";
  const tasks = (file) => [...pullRequest(file).matchAll(/^- \[ \] \*\*TASK-\d+:\*\* (.+)$/gm)].map((m) => m[1].trim());
  assert.deepEqual(tasks("spec-lite.md"), tasks("tasks.md"), "la spec corta y la completa piden lo mismo en Pull request");
  assert.ok(tasks("spec-lite.md").some((title) => /^Pedir la revisión/.test(title)), "la spec corta trae la task de pedir la revisión");
  assert.equal((pullRequest("spec-lite.md").match(/\*\*Agente:\*\* `orquestador`/g) ?? []).length, 2, "las dos son del orquestador");
  const stepOne = liteSection().split("\n1. ")[1]?.split("\n2. ")[0] ?? "";
  assert.match(stepOne, /cuatro tasks \(el cambio, su comprobación, el commit y pedir la revisión\)/);
});

test("ciclo_lite_lanza_el_script_antes_y_despues_del_code_tester", () => {
  // Escenario 11: como en el ciclo completo, el script va antes del code-tester y --only tests después.
  const lite = liteSection();
  const step = lite.split("2. **")[1]?.split("3. **")[0] ?? "";
  assert.ok(step, "el ciclo lite debe tener el paso 2");
  assert.match(step, /esa ronda es el cierre del bloque de código: como en el ciclo completo, `checks\.mjs run --baseline <tmp>\/delivery-<N>-r0-1\/checks-baseline\.json` antes y `checks\.mjs run --baseline <tmp>\/delivery-<N>-r0-1\/checks-baseline\.json --only tests` después; con `fail`, no se lanza y la ronda falla con las comprobaciones del script/);
  assert.match(step, /comentario `<!-- Ronda 1 -->` con su línea `Tasks:` y su línea `Comprobaciones:`/);
});
