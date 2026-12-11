// Skills que se reinyectan más cortas, reportes en la issue y testers con ejecuciones dirigidas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (path) => join(root, path);
const read = (path) => readFileSync(at(path), "utf8");

test("delivery-workflow/SKILL.md pesa menos de 21762 bytes", () => {
  assert.ok(statSync(at(".apm/skills/delivery-workflow/SKILL.md")).size < 21762);
});

test("las skills se acortan en su propio SKILL.md, sin mandar su texto a references", () => {
  // Se recorta prosa, no se mueve: cada SKILL.md conserva sus secciones.
  for (const moved of [
    "delivery-workflow/references/cycle-close.md",
    "delivery-workflow/references/encargo.md",
    "review-pr/references",
    "check-status/references",
  ]) {
    assert.ok(!existsSync(at(`.apm/skills/${moved}`)), moved);
  }
  const workflow = read(".apm/skills/delivery-workflow/SKILL.md");
  for (const kept of ["3. **Cierre del bloque:**", "4. **Consultas legales:**", "Un `legal-advisor` nuevo", "Patrón de parseo"]) {
    assert.ok(workflow.includes(kept), `delivery-workflow: ${kept}`);
  }
  const review = read(".apm/skills/review-pr/SKILL.md");
  for (const kept of ["#### Cómo se presenta", "#### Dónde va cada comentario", "#### Checks en rojo"]) {
    assert.ok(review.includes(kept), `review-pr: ${kept}`);
  }
  assert.ok(statSync(at(".apm/skills/review-pr/SKILL.md")).size < 16268, "review-pr más corto que en staging");
  const status = read(".apm/skills/check-status/SKILL.md");
  for (const kept of ["**Si falta el token del forge**", "**Si la red está bloqueada**", "**Si `Modelos:` dice"]) {
    assert.ok(status.includes(kept), `check-status: ${kept}`);
  }
  assert.ok(statSync(at(".apm/skills/check-status/SKILL.md")).size < 7070, "check-status más corto que en staging");
});

test("review-pr se lanza siempre en un chat nuevo", () => {
  assert.match(read(".apm/skills/review-pr/SKILL.md"), /Siempre en un chat nuevo/);
  const skill = read(".apm/skills/delivery-workflow/SKILL.md");
  assert.match(skill, /`review-pr` va siempre en un chat nuevo: si este chat ya llevó otro momento, di que la pida en un chat nuevo y para/);
  assert.match(skill, /«revisa la PR N» en un chat nuevo/);
});

test("los revisores de PR siguen con su fichero de reporte, fuera del forge", () => {
  // El reporte en la issue es solo del ciclo; la revisión de la PR de otra persona no publica nada sin su sí.
  for (const name of ["pr-reviewer", "pr-second-reviewer", "pr-judge"]) {
    assert.doesNotMatch(read(`.apm/agents/${name}.agent.md`), /<!-- Reporte/, name);
  }
  assert.match(read(".apm/skills/review-pr/SKILL.md"), /no se publican en el forge ni se copian al repositorio/);
});

test("code-tester ejecuta el test dirigido en cada task y la suite y el linter una sola vez", () => {
  const tester = read(".apm/agents/code-tester.agent.md");
  assert.match(tester, /Mientras trabajas cada task, ejecuta solo su test dirigido \(el fichero o el nombre del test\), no la suite completa ni el linter/);
  assert.match(tester, /al terminar, ejecuta una sola vez la suite completa con el comando del plan/);
  assert.match(tester, /en el ciclo lite, su única ronda/);
  assert.match(tester, /localiza el pasaje con `grep -n` y lee solo su rango con `sed -n` o con `read` \(`offset` y `limit`\); no vuelques ficheros enteros con `cat`/);
  assert.match(read(".apm/skills/delivery-workflow/references/flows.md"), /esa ronda es el cierre del bloque de código: ejecuta ahí, una sola vez, la suite completa y el linter/);
});

test("concept-tester lee por rangos y no ejecuta la suite", () => {
  const tester = read(".apm/agents/concept-tester.agent.md");
  assert.match(tester, /`grep -n` y `sed -n`/);
  assert.match(tester, /No ejecutas la suite, los tests ni el linter: eso es de `code-tester`/);
});

test("issue-spec documenta la cabecera del reporte y la dirección del comentario", () => {
  const skill = read(".apm/skills/issue-spec/SKILL.md");
  assert.match(skill, /El reporte de un agente del ciclo empieza por `<!-- Reporte <agente> -->`: no cuenta como comentario de ronda/);
  assert.match(skill, /`comentario publicado: URL`/);
});
