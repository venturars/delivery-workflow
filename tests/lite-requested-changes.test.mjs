// Cambios pedidos pequeños: spec corta y ciclo lite con --revision.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

// Sección «Cambios pedidos» de references/flows.md, hasta la sección siguiente.
const changes = () =>
  read(".apm/skills/delivery-workflow/references/flows.md").split("\n## Cambios pedidos")[1]?.split(/\n## /)[0] ?? "";
const step = (text, n) => text.split(`\n${n}. `)[1]?.split(`\n${n + 1}. `)[0] ?? "";

test("spec_corta_la_escribe_el_orquestador_en_simple_mode", () => {
  const s2 = step(changes(), 2);
  assert.ok(s2, "Cambios pedidos debe tener el paso 2");
  assert.match(s2, /Es corta si los cambios caben en el «Ciclo lite»/);
  assert.match(s2, /En simple mode, si el mensaje de la persona describe los cambios y `issue-spec reviews N --simple --summary` no cuenta ninguno en la pull request/);
  assert.match(s2, /escribe tú la spec corta con `assets\/spec-lite\.md`/);
  assert.match(s2, /publícala con `issue-spec revision N`/);
  // Si no está claro o no cabe, concept-developer como hoy.
  assert.match(s2, /Si no está claro cuáles son, o son más de tres, lanza `concept-developer`/);
  // El orquestador sigue sin leer el texto de las revisiones.
  assert.match(step(changes(), 1), /sin el texto de la revisión: tú no lo lees, solo `concept-developer`/);
});

test("concept_developer_usa_spec_lite_si_cabe", () => {
  const s2 = step(changes(), 2);
  assert.match(s2, /\*\*En la pull request:\*\* Lanza `concept-developer`/);
  assert.match(s2, /El encargo le pide `assets\/spec-lite\.md` si los cambios caben en el «Ciclo lite»/);
  const agent = read(".apm/agents/concept-developer.agent.md");
  const entry = agent.split("**Cambios pedidos:**")[1]?.split("\n")[0] ?? "";
  assert.match(entry, /usa `assets\/spec-lite\.md` en vez de las plantillas completas/);
  assert.match(entry, /«spec corta» en la línea 2 de tu resumen/);
  assert.match(entry, /comportamiento observable de algo que se usa fuera de su módulo/);
});

test("spec_corta_sigue_el_ciclo_lite_con_revision", () => {
  const text = changes();
  assert.match(step(text, 3), /Con spec corta, sigue los pasos 2 a 4 de «Ciclo lite» con `--revision`/);
  assert.match(step(text, 3), /si falla o crece, `concept-developer` publica la spec completa/);
  assert.match(step(text, 3), /Con spec completa, ejecuta el ciclo completo con `--revision`/);
  assert.match(step(text, 5), /marca con `--revision` la segunda task de la fase Pull request/);
  assert.doesNotMatch(step(text, 5), /La spec corta no tiene esa task/, "la spec corta también tiene la task de pedir la revisión");
});
