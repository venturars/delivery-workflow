// Rondas de código por capa, con code-tester una sola vez en la ronda de la última task de código.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const rounds = () =>
  read(".apm/skills/delivery-workflow/SKILL.md").split("2. **Rondas de código:**")[1]?.split("3. **Cierre del bloque:**")[0] ?? "";
const subStep = (text, n) => text.split(`   ${n}. `)[1]?.split(`   ${n + 1}. `)[0] ?? "";

test("code_tester_entra_solo_en_la_ronda_de_la_ultima_task", () => {
  const steps = rounds();
  assert.match(steps, /`code-tester` entra solo en la ronda de la última task de `code-developer` y prueba todas las rondas juntas/);
  assert.match(steps, /Las comprobaciones las decide `checks\.mjs`, el script de esta skill \(`references\/checks\.md`\), lanzado por ti/);
  // Escenario 10: la task de code-developer se marca solo si el script da pass o none.
  assert.match(subStep(steps, 1), /Tras su task, lanza `checks\.mjs run --baseline <partida> --only lint,format,boundaries`: la task se marca solo si da `pass` o `none`/);
  // Escenario 5: con `fail` antes del `code-tester`, no se lanza `code-tester`.
  assert.match(
    subStep(steps, 2),
    /Si después de esta task no queda ninguna de `code-developer` sin marcar, lanza `checks\.mjs run --baseline <partida>`: con `fail`, no lances al `code-tester` y la ronda falla como en el paso 2\.5/,
  );
  assert.match(
    read(".apm/skills/delivery-workflow/references/checks.md"),
    /con `fail` antes del `code-tester`, el `code-tester` no se lanza y la ronda falla/,
  );
  assert.match(subStep(steps, 2), /lanza un `code-tester` nuevo \(`--section spec,plan` sin `--round`, y sus `--task`\), y cuando devuelva, `checks\.mjs run --baseline <partida> --only tests`/);
  assert.match(subStep(steps, 2), /Si queda alguna, la ronda no lleva `code-tester`/);
  // La línea Comprobaciones: cita el comando que falló, no la salida entera.
  assert.match(subStep(steps, 3), /la línea `Comprobaciones:` con el veredicto del script por comando, citando el que falló y sus líneas, no la salida entera; con `none`, «sin comandos en `AGENTS.md`» y las ejecutan los agentes como hasta hoy/);
  assert.match(subStep(steps, 4), /Si `code-tester` pasa o la ronda no lo lleva, y el script da `pass` o `none` sin que fallen las comprobaciones que los agentes ejecutaron, publica el comentario/);
  assert.match(subStep(steps, 5), /Si `code-tester` falla, el script da `fail` o fallan las comprobaciones que los agentes ejecutaron, publica el comentario/);

  const codeTester = read(".apm/agents/code-tester.agent.md");
  assert.match(codeTester, /\*\*Cuándo actuar:\*\* En la ronda de la última task de `code-developer`/);
  assert.doesNotMatch(codeTester, /--round R --audience tests/);
  assert.match(read(".apm/skills/issue-spec/assets/tasks.md"), /code-tester entra solo en la ronda de la última task de código/);
  // Escenario 10, en la plantilla de tasks: el orquestador marca con el veredicto del script.
  assert.match(read(".apm/skills/issue-spec/assets/tasks.md"), /El orquestador marca la task de code-developer cuando checks\.mjs run da pass o none/);
});

test("rondas_de_codigo_siguen_por_capa", () => {
  assert.match(read(".apm/agents/concept-developer.agent.md"), /rondas cohesivas por capa arquitectónica o módulo \(objetivo orientativo de 2 a 4 rondas de código por issue\)/);
  // Escenario 1: entre rondas, code-developer se lanza o se continúa según la regla de sesión.
  assert.match(subStep(rounds(), 1), /lo lanza o continúa según «Qué subagente» con la primera \(`--section spec,plan --task TASK-NN --round R`\)/);
  assert.match(
    read(".apm/skills/delivery-workflow/SKILL.md"),
    /`code-developer`, `concept-developer`, `concept-tester` y `repo-reader` se continúan si la herramienta lo permite \(`references\/tool-paths\.md`\)/,
  );
  // Escenario 4: code-tester entra siempre nuevo, aunque code-developer se continúe.
  assert.match(subStep(rounds(), 2), /lanza un `code-tester` nuevo/);
});

test("paso_2_2_pasa_la_partida", () => {
  // Escenario 6: los checks.mjs run del paso 2.2 llevan --baseline con la partida.
  assert.match(subStep(rounds(), 2), /lanza `checks\.mjs run --baseline <partida>`/);
  assert.match(subStep(rounds(), 2), /cuando devuelva, `checks\.mjs run --baseline <partida> --only tests`/);
  // La partida se guarda en la ronda 0, junto al code-tester de la suite de partida.
  assert.match(
    read(".apm/skills/delivery-workflow/SKILL.md"),
    /lanza un `code-tester` \(`Ronda: 0`\) para la suite de partida y `checks\.mjs run --save-baseline <tmp>\/delivery-<N>-r0-1\/checks-baseline\.json`, la `<partida>`/,
  );
  // Con preexisting en tests, la línea Comprobaciones: lo dice y el veredicto de la suite sigue siendo de code-tester.
  assert.match(
    subStep(rounds(), 3),
    /con `preexisting` en tests, «tests: ya fallaban en la partida»: el veredicto de la suite lo sigue dando `code-tester`, que separa los tests nuevos de los viejos/,
  );
  // El ciclo lite alinea la partida con la misma ruta.
  assert.match(
    read(".apm/skills/delivery-workflow/references/flows.md"),
    /`checks\.mjs run --baseline <tmp>\/delivery-<N>-r0-1\/checks-baseline\.json` antes y `checks\.mjs run --baseline <tmp>\/delivery-<N>-r0-1\/checks-baseline\.json --only tests` después/,
  );
});

// Escenario 2 de la issue #418: las tres frases devueltas por la revisión quedan fijadas, para que un recorte futuro no las quite sin que se note.
test("frases_devueltas_del_recorte_quedan_fijadas", () => {
  const skill = read(".apm/skills/delivery-workflow/SKILL.md");
  const close = skill.split("3. **Cierre del bloque:**")[1]?.split("4. **Consultas legales:**")[0] ?? "";

  // Paso 5 «Pasa»: marcan las tasks de preparación, implementación y verificación, no «todas».
  assert.match(skill, /5\. \*\*Pasa\*\* con las tasks de preparación, implementación y verificación marcadas/);
  assert.doesNotMatch(skill, /con todas las tasks marcadas/);

  // Paso 3.7 «Solo documentación»: la task entra en `Tasks:` solo si `concept-tester` pasa.
  const soloDocs = close.match(/^\s+- \*\*Solo documentación:\*\* (.*)$/m)?.[1] ?? "";
  assert.match(
    soloDocs,
    /cuyo paso 3\.1 no lanza `concept-developer`: su task entra en `Tasks:` si `concept-tester` pasa/,
    "paso 3.7: la task entra en `Tasks:` si `concept-tester` pasa",
  );

  // Paso 2.3: la línea `Tasks:` va vacía si falla el script o `code-tester`.
  assert.match(
    subStep(rounds(), 3),
    /\(vacía si falla el script o `code-tester`\)/,
    "paso 2.3: Tasks: vacía si falla el script o code-tester",
  );
});
