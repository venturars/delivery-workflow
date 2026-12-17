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

test("las skills se acortan en su propio SKILL.md; el detalle de las compuertas sí va a references/gates.md", () => {
  // Se recorta prosa, no se mueve: cada SKILL.md conserva sus secciones. gates.md es el detalle nuevo de Validación.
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

test("review-pr integra el gate de SonarQube entre los checks y los agentes, con sus límites", () => {
  const review = read(".apm/skills/review-pr/SKILL.md");
  // Ubicación estructural: párrafo propio después de «Mirar los checks» y antes de «Revisar con los agentes».
  const checks = review.indexOf("2. **Mirar los checks**");
  const agents = review.indexOf("3. **Revisar con los agentes**");
  const sonar = review.indexOf("**SonarQube.**");
  assert.ok(checks !== -1, "existe el paso de los checks");
  assert.ok(agents !== -1, "existe el paso de los agentes");
  assert.ok(sonar !== -1, "existe el párrafo de SonarQube");
  assert.ok(checks < sonar && sonar < agents, "el paso va entre los checks y los agentes");
  assert.match(review.slice(sonar, agents), /gate --base BASE --head COMMIT/, "lanza gate con la base y el commit de status");
  // Texto: con `blocking`, enseña la lista y para antes de lanzar los agentes.
  const paso = review.slice(sonar, agents);
  assert.match(paso, /Con `blocking`, enseña la lista y para antes de los agentes/, "con blocking, enseña la lista y para antes de lanzar los agentes");
  assert.match(paso, /solo sigue si la persona lo pide, y lo indica en el resumen/, "solo sigue a petición de la persona, y el resumen lo indica");
  // Texto: sin graves, `other` va a los tres encargos bajo «Sonar ya encontró», con tope y recuento.
  assert.match(paso, /Sin graves, pasa hasta 30 problemas de `other` a los tres encargos bajo «Sonar ya encontró»/, "other en los tres encargos bajo «Sonar ya encontró», hasta 30");
  assert.match(paso, /contando los omitidos/, "cuenta los omitidos");
  // Límites: el fichero sigue por debajo del techo y sin carpeta de referencias nueva.
  assert.ok(statSync(at(".apm/skills/review-pr/SKILL.md")).size < 16268, "menos de 16 268 bytes");
  assert.ok(!existsSync(at(".apm/skills/review-pr/references")), "sin review-pr/references/");
});

test("los revisores de PR siguen con su fichero de reporte, fuera del forge", () => {
  // El reporte en la issue es solo del ciclo; la revisión de la PR de otra persona no publica nada sin su sí.
  for (const name of ["pr-reviewer", "pr-second-reviewer", "pr-judge"]) {
    assert.doesNotMatch(read(`.apm/agents/${name}.agent.md`), /<!-- Reporte/, name);
  }
  assert.match(read(".apm/skills/review-pr/SKILL.md"), /no se publican en el forge ni se copian al repositorio/);
});

test("code-tester ejecuta solo su test dirigido y ya no lanza las comprobaciones", () => {
  // Escenario 6: el code-tester escribe sus tests y ejecuta solo los dirigidos; las comprobaciones las lanza el orquestador.
  const tester = read(".apm/agents/code-tester.agent.md");
  assert.match(tester, /Mientras trabajas cada task, ejecuta solo su test dirigido \(el fichero o el nombre del test\), no la suite completa\./);
  assert.match(tester, /la suite completa, el linter, el formateador y las fronteras ya no los lanzas tú, los lanza el orquestador con `checks\.mjs run` \(contrato en `delivery-workflow\/references\/checks\.md`\)/);
  assert.match(tester, /sin comandos en `AGENTS.md`, ejecuta una sola vez la suite completa con el comando del plan/);
  assert.match(tester, /en el ciclo lite, su única ronda/);
  assert.match(tester, /localiza el pasaje con `grep -n` y lee solo su rango con `sed -n` o con `read` \(`offset` y `limit`\); no vuelques ficheros enteros con `cat`/);
  assert.match(read(".apm/skills/delivery-workflow/references/flows.md"), /esa ronda es el cierre del bloque de código: como en el ciclo completo, `checks\.mjs run --baseline <tmp>\/delivery-<N>-r0-1\/checks-baseline\.json` antes y `checks\.mjs run --baseline <tmp>\/delivery-<N>-r0-1\/checks-baseline\.json --only tests` después; con `fail`, no se lanza y la ronda falla con las comprobaciones del script/);
});

test("review-pr sin checks que decidan comprueba en local y con fail para sin agentes", () => {
  // Escenario 7: con el HEAD en el commit de la pull request, el script antes de los revisores.
  const review = read(".apm/skills/review-pr/SKILL.md");
  assert.match(
    review,
    /Si el `HEAD` de la copia local \(`git rev-parse HEAD`\) es el commit de la pull request \(el `Commit:` de `status`\), lanza antes de los revisores `node "<carpeta de la skill delivery-workflow>\/scripts\/checks\.mjs" run`, sin cambiar de rama/,
  );
  assert.match(review, /con `fail`, enseña el comando que falló con las líneas que devuelve el script y para sin lanzar los agentes, como el corte de \[Checks en rojo\]\(#checks-en-rojo\)/);
  assert.match(review, /Si la copia está en otro commit, di «sin CI y sin comprobación local» y sigue como con `verde`/);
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
