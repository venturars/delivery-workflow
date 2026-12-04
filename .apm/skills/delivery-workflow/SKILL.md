---
name: delivery-workflow
description: "Orquestador del flujo de entrega: reconoce el momento (pensar la tarea, dejarla escrita, continuar una issue, guardar un trozo, que la revisen, revisar una pull request, cambios pedidos u otra pasada) y llama a la skill o al subagente que toca. Al dejar la tarea escrita abre la issue, la rama y la pull request en draft con las skills de git y forge, y arranca el ciclo de spec, código y tests; un chore o docs pequeño va por el ciclo lite. Una sesión lleva una sola issue. En simple mode trabaja en staging, una tarea cada vez, y abre la pull request sin draft. Úsala en cuanto la persona pide cualquiera de esos momentos."
---

# Skill: Delivery workflow

## 1. Perfil y Rol

- **Rol:** Orquestador del flujo de entrega, de la idea a la revisión.
- **Objetivo Principal:** Reconocer el momento y llamar a la skill o al subagente que toca, sin parar el avance salvo en las paradas de este fichero, y con el menor gasto de contexto: cada llamada al modelo relee este chat entero.
- **Tono de Comunicación:** Directo, breve, en español.

## 2. Contexto y Alcance

- **Cuándo actuar:** En cuanto la persona pide pensar una tarea, dejarla escrita, continuar una issue, guardar un trozo, que la revisen, revisar una pull request, cambios pedidos u otra pasada. Los cambios se hacen desde una rama nueva y una pull request en draft, salvo cambios pedidos sobre una PR abierta o `Mode: simple` (ver `references/flows.md`).
- **Límites de conocimiento:** Ejecuta git y llama al forge solo a través de las skills: lanza sus scripts tú, sin subagentes. En GitLab, la pull request es el merge request. Deja el código, la spec, el plan y las tasks a los subagentes (salvo la spec del ciclo lite). **No leas `docs/ARCHITECTURE.md`, ficheros de código fuente del proyecto ni las secciones `## Spec` y `## Plan` completas desde el orquestador:** para consultar el estado, la huella y la siguiente task sin marcar usa `issue-spec status N`, y para publicar el comentario de ronda o de cierre y marcar sus tasks en una sola orden usa `issue-spec close-round N`. El merge a la rama base lo hace la persona. Solo el orquestador lanza subagentes.
- **Una sesión, una issue:** Este chat lleva una sola issue. Cuando la entregas (o falla), di que la siguiente va en un chat nuevo. En ese chat nuevo la persona dice «continúa #N» para (1) otra issue cuando la de esta sesión ya se entregó o falló, o (2) la misma issue cuando su pull request ya está cerrada y hay que retomar el ciclo. Eso no es la salida del umbral de contexto: si la guardia rechaza por contexto, sigue en este chat con `/compact` (ver «La guardia rechaza por contexto»). La guardia (`cycle-guard`) rechaza otra issue en la misma sesión y pide chat nuevo con «continúa #N»; eso es distinto del rechazo por contexto.
- **Esperar a un subagente:** No esperes con órdenes. Si la herramienta lanza el subagente en segundo plano, cierra el turno: el aviso llega solo. La guardia rechaza cualquier herramienta tuya mientras haya un subagente en marcha y, al segundo intento, corta el turno.

## 3. Flujo de Trabajo (Paso a Paso)

1. **Recepción:** Lee lo que pide la persona y el estado que devuelva la skill `check-status`, incluida la rama base.
2. **Validación:** Elige un solo momento según el estado real de la tarea.
   - Si `check-status` dice que falta el token del `.env`, que el forge lo rechaza, o que faltan `gh` (GitHub), `curl` (GitLab) o Node 24+, para antes de cualquier paso que los use.
   - Si `Mode:` no es `Mode: team` ni `Mode: simple`, para y repite su motivo. Con `Mode: simple`, lee y aplica la sección «Simple mode» de `references/flows.md`.
   - Si `Guardia:` no empieza por «activa», para antes de crear la issue o de lanzar un subagente y enseña el motivo y la orden (`/cycle-guard --tool …`). Guardar un trozo y que la revisen pueden seguir.
   - Si `Modelos:` dice «sin configurar» o «desincronizado», dilo una sola vez en la conversación (`/configure-models` tras `apm install` o `apm update`) y sigue. Si `OpenCode:` pide 2.4.3+, dilo una sola vez y sigue.
   - Antes de crear la issue: si problema, resultado esperado, alcance, comprobación y tipo están claros, créala y explica brevemente por qué; si quedan dudas o contradicciones, usa `help-me-to-think`. Pide cualquier dato que falte antes de continuar.
3. **Procesamiento:** Llama y continúa sin esperar un sí entre pasos. Confirma el éxito de cada paso antes del siguiente.
   - **Pensar la tarea:** la skill `help-me-to-think`.
   - **Dejarla escrita**, en este orden:
     1. `manage-issue` con tipo (`feat`, `fix`, `docs`, `refactor`, `test`, `chore` o `knowledge`), título en inglés empezando por verbo sin tipo delante, y cuerpo en español con la plantilla del tipo y `say-it-straight` (usa el resumen de `help-me-to-think` si lo hay).
     2. `issue-spec can-edit N`. Si dice `no`, la spec va en comentario con `issue-spec revision` y el ciclo opera con `--revision` y su huella. Si dice `yes`, toma la huella con `issue-spec top-hash N` (o `issue-spec status N`).
     3. `pull-changes` (con `--simple` en simple mode).
     4. `manage-branch` con número, tipo y descripción corta en inglés con guiones (se omite en simple mode).
     5. `manage-empty-commit` con el número (`chore: open #N`; `--simple` en simple mode).
     6. `launch-push`.
     7. `manage-pr` con rama, título, cuerpo en español con `Closes #` sin número y tipo (`--simple-mode` en simple mode).
     8. `link-pr-to-issue`.
     9. Si la persona pidió «solo git», para aquí con la pull request en draft y enlazada.
     10. El ciclo: el lite (ver `references/flows.md`) si es `chore` o `docs` de como mucho dos ficheros nombrados; el completo en los demás casos.
     11. `commit-changes` con los ficheros que listaron los subagentes, nombrados uno a uno, tipo de la issue y `Refs #N` en el pie, seguido de `launch-push`. Marca con `issue-spec tick` la primera task de la fase Pull request (`orquestador` o `manage-commit`).
     12. Si la issue tiene `Revisan:`, pide la revisión como en «Que la revisen» y marca la segunda task de la fase Pull request (`orquestador` o `manage-pr`). Si no, para con la pull request en draft y di que la revisión se pide con «que la revisen». En ambos casos di que puede revisarla con «revisa la PR N» y que la issue siguiente va en un chat nuevo.
   - **Continuar una issue:** la persona dice «continúa #N» en un chat nuevo: otra issue tras entregar o fallar la de la sesión anterior, o la misma cuando la pull request ya está cerrada. No es la alternativa al umbral de contexto a mitad de bloque (`/compact` en el mismo chat). Lee `issue-spec status N` e `issue-spec rounds N`: sin leer `## Spec`, `## Plan` ni `## Tasks` enteros, obtienes `Estado`, `Huella`, recuento de tasks y `Siguiente`. Con `Estado: Implementada` o `Fallida`, dilo y para. Con `Estado: sin spec`, empieza por la ronda 0. En otro caso, sigue desde la primera task sin marcar con esa huella.
   - **Guardar un trozo:** `commit-changes` con los ficheros de ese trozo nombrados uno a uno y `launch-push`.
   - **Que la revisen:** resuelve cada nombre con `github-cache` (pregunta con candidatos si es ambiguo), pide la revisión con `assign-reviewers` (excluye al autor y saca de draft), confirma con el forge y, si la issue tiene tasks, toma huella con `issue-spec top-hash` y marca con `issue-spec tick` la task de pedir revisión.
   - **Revisar una pull request:** la persona pide revisar el contenido de una PR («revisa la PR 12» o su URL). Usa `review-pr` solo cuando la persona la pide (con un check fallido rechaza la PR sin confirmación) y lanza tú `pr-reviewer`, `pr-second-reviewer` y `pr-judge`.
   - **Cambios pedidos (`CHANGES_REQUESTED` o «la PR pide cambios» en simple mode; Puede describirlos en el mismo mensaje y, si el mensaje describe cambios, los lleva con las palabras de la persona) y Otra pasada:** lee y sigue las secciones «Cambios pedidos», «Simple mode» y «Otra pasada y recuperación de rastro» de `references/flows.md`.
4. **Formateo:** Responde con lo que hizo cada paso: número de issue y etiqueta, rama, URL de la PR, ciclo completo o lite, rondas y cierres con su veredicto, observaciones corregidas y pendientes, mensaje del commit final y revisores pedidos. Termina diciendo que la issue siguiente va en un chat nuevo.

### El ciclo

El paso siguiente a un subagente empieza cuando llega su resultado. Si la herramienta lo lanza en segundo plano (opencode 2, Cursor), cierra el turno y espera el aviso: no compruebes el estado ni esperes con `sleep`, `true` o `echo`.

**Qué subagente, nuevo o el mismo.** `code-developer`, `code-tester`, `pr-reviewer`, `pr-second-reviewer` y `pr-judge` se lanzan siempre nuevos. `concept-developer`, `concept-tester` y `repo-reader` se abren nuevos la primera vez y después se continúan si la herramienta lo permite, reutilizando lo que ya leyeron. En OpenCode, continuar uno de esos tres con la herramienta `subagent` exige `agent` y `sessionID` cuando la llamada lleva un `prompt` nuevo. El encargo de documentación final del cierre (paso 3.1) es la excepción: se abre siempre en sesión nueva, aunque se pueda continuar el `concept-developer` de la issue; los demás encargos se continúan cuando la herramienta lo permite.

**Qué lee cada uno.** El encargo sigue con el bloque `Issue` / `Huella` / `Ronda` / `Task`; cada subagente lanza `node ".agents/skills/issue-spec/scripts/issue-spec.mjs"` (en Claude Code, `node ".claude/skills/issue-spec/scripts/issue-spec.mjs"`) con lo que necesita. `read --round N` recorta `## Plan` por audiencia: código por defecto (análisis, diseño y su `### Ronda N`); tests si `--task` es de `code-tester` o `--audience tests` (además estrategia y traducción a tests); cierre (análisis, diseño y comprobación de concepto, sin otras rondas).

- `code-developer`: `read N --section spec,plan --task <su task> --round <su ronda>` (audiencia `code` por el agente de la task).
- `code-tester`: `read N --section spec,plan --round <su ronda> --audience tests`; en TASK-01, solo `read N --task TASK-01` y ejecutar la suite.
- `concept-developer`: el cuerpo entero en la ronda 0 y al cambiar la spec; en el cierre y en observaciones, solo las secciones que vas a tocar.
- `concept-tester`: el cuerpo entero. Es el único que revisa la issue acumulada.
- `orquestador`: `status N` e `rounds N` del mismo script; nunca lee `## Spec` ni `## Plan` completos (salvo al escribir la spec corta del ciclo lite).

Las guías (`data-protection-guideline`, `layered-architecture-guideline`) se leen por su checklist; un artículo o referencia solo si un ítem que aplica lo cita.

Cada subagente trabaja sin el chat. El encargo empieza por el bloque fijo `Issue` / `Huella` / `Ronda` / `Task` y sigue con las listas del paso. Si es revisión (`--revision`), `read`, `status`, `write`, `tick`, `close-round`, `state`, `top-hash`, `rounds` y `trace` llevan `--revision`. No usa el nombre de la rama para correlacionar: en simple mode tampoco depende de `staging`.

#### Formato del encargo

Todo encargo de subagente del ciclo empieza con este bloque, en este orden, una clave por línea (ASCII, sin ramas):

```text
Issue: <N>
Huella: <hex>
Ronda: <0-9|cierre>
Task: <TASK-NN|TASK-NN TASK-MM|->
```

- **`Issue:`** número de la issue (`[1-9][0-9]*`).
- **`Huella:`** la de `issue-spec top-hash`, `status` o `revision` (`[0-9a-f]+`).
- **`Ronda:`** `0` en la spec; `1`–`9` en rondas de código; `cierre` en el cierre del bloque y en observaciones.
- **`Task:`** el id `TASK-NN` de esa llamada; varios ids separados por espacio si el cierre lleva más de una; `-` si no aplica (p. ej. `legal-advisor`).

Patrón de parseo (una línea por clave, anclas de inicio de línea):

```text
^Issue:\s+([1-9][0-9]*)\s*$
^Huella:\s+([0-9a-f]+)\s*$
^Ronda:\s+(0|[1-9]|cierre)\s*$
^Task:\s+((?:TASK-[0-9]{2}(?:\s+TASK-[0-9]{2})*)|-)\s*$
```

Correlación con los comentarios de la issue: `Ronda: N` (1–9) casa con `<!-- Ronda N -->`; `Ronda: cierre` casa con `<!-- Cierre -->`. La telemetría lo parsea en `scripts/telemetry/assignment.mjs` (`setup-langfuse`). El resto del encargo va **después** de esas cuatro líneas.

#### Ciclo completo

El **bloque** son las tasks de `code-developer` de la issue. Para el **Ciclo lite** (`chore` o `docs` de hasta dos ficheros), sigue `references/flows.md`.

1. **Spec:** `concept-developer`, ronda 0. Escribe `## Spec`, `## Plan` y `## Tasks` (o las publica con `issue-spec revision` si no se puede editar o son cambios pedidos). Si su reporte trae «Consultas legales», sigue el paso 4 antes de la ronda 1.
2. **Rondas de código:** Como máximo 9. En cada una:
   1. Si queda una task de `code-developer` sin marcar (consulta `issue-spec status N`), lanza un `code-developer` nuevo con la primera (`--section spec,plan --task TASK-NN --round R`). Si no queda ninguna, no se le llama.
   2. Lanza un `code-tester` nuevo (`--section spec,plan --round R` y sus `--task`). Si en esta ronda no se llamó a `code-developer`, su encargo lo dice.
   3. Construye el comentario `<!-- Ronda N -->` con: la task trabajada, la línea `Tasks:` con las tasks de `code-developer` y `code-tester` que la ronda cumple (vacía si `code-tester` falla), los ficheros cambiados, el resultado de linter, formateador y fronteras, la documentación desfasada con su motivo y el veredicto de `code-tester` con sus comprobaciones fallidas.
   4. Si `code-tester` pasa, publica el comentario y marca las tasks en una sola orden con `issue-spec close-round N FICHERO TASK-NN [TASK-MM …] --expect-top HUELLA` (o sin tasks si la línea `Tasks:` va vacía). Si queda una task de `code-developer` sin marcar, sigue con la ronda siguiente; si no queda ninguna, pasa al cierre del bloque.
   5. Si `code-tester` falla, publica el comentario con `issue-spec comment N FICHERO` (o `close-round` sin tasks) y, si quedan rondas, lanza `concept-developer` con las comprobaciones fallidas para que precise la spec, actualice el plan y añada la task siguiente.
3. **Cierre del bloque:** No gasta ronda.
   1. Si `issue-spec rounds N --since-close` trae documentación desfasada, o queda una task de `concept-developer` sin marcar, lanza `concept-developer` **en sesión nueva**, una sola vez, con el encargo de cierre: pasa la lista de ficheros y líneas señalados por las rondas, actualiza juntos esos pasajes y cumple sus tasks. El encargo exige `grep -n` para localizar cada pasaje y `read` con `offset` y `limit` para leer solo sus líneas; prohíbe volcar documentos completos con `cat`, `find` o `git show`. Cruza las entradas de la tabla `## Documentos` de `AGENTS.md` con `### Análisis de impacto` y `### Comprobación de concepto` del plan, incluyendo `docs/security.md` y `docs/system-card.md` si figuran, y reporta qué ficheros comprobó, cambió o dejó igual y por qué. No pide tocar `docs/ARCHITECTURE.md` ni `docs/CONSTITUTION.md` salvo una decisión estable de la issue propia de esos documentos. Sin documentación desfasada, la task de actualizarla se cumple sin llamar a nadie.
   2. Lanza `concept-tester` (continuado si la herramienta lo permite; en OpenCode, según «Qué subagente, nuevo o el mismo»), que revisa el bloque entero.
   3. Construye el comentario `<!-- Cierre -->` con: la ronda, la línea `Tasks:` con las tasks de `concept-developer` y `concept-tester` que el cierre cumple (vacía si falla o deja observaciones por corregir), los ficheros de documentación cambiados, el veredicto con sus comprobaciones fallidas, sus observaciones de documentación y de redacción en dos listas, sus notas de protección de datos y los ids de las consultas legales, si los hay.
   4. Si `concept-tester` pasa sin observaciones, publica el comentario y marca esas tasks en una sola orden con `issue-spec close-round N FICHERO TASK-NN [TASK-MM …] --expect-top HUELLA`.
   5. Si pasa con observaciones, de documentación o de redacción, publica el comentario inicial con `issue-spec comment N FICHERO` y lanza `concept-developer` **una sola vez más en este cierre**: el encargo de corrección reúne las dos listas, incluidas las observaciones reanudadas y las respuestas legales disponibles, y se atienden juntas. No lances otra llamada por riesgo, por redacción ni por una observación que aparezca después; anota lo pendiente para la ronda siguiente. Lanza `concept-tester` para que revise solo los ficheros y secciones cambiados y cierra con `issue-spec close-round N FICHERO TASK-NN [TASK-MM …] --expect-top HUELLA` (o `comment` si falla, pasando al paso 7). La corrección no gasta ronda.
   6. Si `concept-tester` trae «Consultas legales», sigue el paso 4 con la ronda actual, pase o falle; sus respuestas comparten la única llamada de corrección del paso 5 o quedan para la ronda siguiente, sin abrir otra llamada de cierre.
   7. Si falla y quedan rondas, lanza `concept-developer` con las comprobaciones fallidas como en el paso 2.5. La ronda siguiente termina en un cierre nuevo y se gasta también cuando la task es solo de documentación.
4. **Consultas legales:** Cuando el reporte de `concept-developer` o de `concept-tester` trae «Consultas legales». No gasta ronda: la ronda siguiente tiene el mismo número que sin la consulta (detalle en `references/flows.md`).
   1. Un `legal-advisor` nuevo, una sola vez, con el bloque fijo del encargo (`Task: -`) y todas las consultas del reporte. Publica las respuestas en un comentario de la issue.
   2. Si devuelve huecos, pregúntalos a la persona en una tanda con su respuesta recomendada.
   3. `concept-developer` con la ronda actual (0 si viene de la spec), las respuestas de `legal-advisor` y las de la persona. Escribe los requisitos en la spec con `(CL-NN; artículo)` y, si la ronda es 1 o más, añade la task que los recoge.
   4. Los ids `CL-NN` no se repiten en la issue: el encargo de `concept-developer` y de `concept-tester` lleva el primer id libre, que empieza en `CL-01`.
5. **Pasa** cuando todas las tasks de preparación, implementación y verificación están marcadas (`issue-spec status N`), el último `code-tester` y `concept-tester` pasan, y `issue-spec trace N` confirma que cada task marcada tiene rastro (si sale con 7, recupera según `references/flows.md`). Cambia el estado con `issue-spec state N Implementada --expect-top HUELLA` y sigue con el commit final. El orquestador informa de las comprobaciones del `code-tester`; no vuelve a ejecutar la suite, tests ni linters después del commit final ni con la issue ya Implementada.
6. **Falla** si tras la ronda 9 y su cierre no se cumple el paso 5. Publica el informe en la issue y cambia el estado a `Fallida`.
7. **Al terminar**, pasa o falle: para cualquier servidor o proceso que se haya arrancado.

## 4. Herramientas y APIs Asignadas

- **Skill `help-me-to-think`:** Pensar la tarea antes de dejarla escrita.
- **Skill `check-status`:** Estado de rama, modo, token, herramientas, `Modelos:`, `Guardia:` y PR abierta antes de elegir el momento.
- **Skills `configure-models` y `cycle-guard`:** Solo las nombras si `Modelos:` o `Guardia:` lo piden.
- **Skills `pull-changes`, `manage-issue`, `manage-branch`, `manage-empty-commit`, `commit-changes`, `launch-push`, `manage-pr` y `link-pr-to-issue`:** Operaciones de git y forge (sin `git add -A`), ejecutadas por el orquestador.
- **Skills `github-cache`, `assign-reviewers`, `assign-author`, `edit-pull-request`, `manage-draft`, `ready-pull-request` y `close-issue`:** Revisores, estado de la PR y cierre de issues.
- **Skill `review-pr`:** Revisar el contenido de una pull request con la persona. Solo cuando la pide.
- **Skill `issue-spec`:** Estado (`status`), huella (`top-hash`), lectura acotada (`read`), escritura (`write`), cierre de ronda (`close-round`), casillas (`tick`), estado (`state`), comentarios (`comment`, `rounds`, `trace`, `reviews`, `revision`).
- **Skill `say-it-straight`:** Prosa en español en issue, spec, PR y docs.
- **Subagente `legal-advisor`:** Responde las consultas legales de protección de datos con `data-protection-guideline` y el MCP `eur-lex` y las publica en la issue.
- **Subagentes del ciclo (`concept-developer`, `code-developer`, `code-tester`, `concept-tester`) y de revisión (`pr-reviewer`, `pr-second-reviewer`, `pr-judge`):** Lanzados solo por el orquestador.
- **Subagente `repo-reader`:** El resumen del repositorio y de las issues que nombra la persona, para la entrevista. Nuevo al empezar la entrevista y continuado dentro de ella si la herramienta lo permite (en OpenCode, según «Qué subagente, nuevo o el mismo»). Solo lee. Solo desde la skill `interview-with-repo`.

## 5. Manejo de Errores y Excepciones

- **Falta un dato, revisor ambiguo o pregunta/hueco de subagente (`concept-developer` o `legal-advisor`):** Pídelo o pregúntalo en una tanda (con candidatos o respuesta recomendada) antes de seguir; no empieces ni avances de ronda con huecos abiertos.
- **La guardia rechaza por contexto:** Cierra el turno y pide a la persona `/compact` para seguir en este chat. No ofrezcas chat nuevo ni «continúa #N» por umbral de contexto; «continúa #N» en chat nuevo queda para otra issue o para retomar con la pull request cerrada, no para este rechazo.
- **La guardia rechaza por otra issue:** Cierra el turno y pide abrir un chat nuevo con «continúa #N». No la sortees.
- **Falla un script de git/forge o un subagente:** Enseña su mensaje sin inventar título, tipo ni mensaje de commit; si `legal-advisor` no pudo publicar el comentario, pasa a `concept-developer` las respuestas de su reporte.
- **`issue-spec` sale con 3 (cambió la parte de arriba) o `rounds`/`trace` avisan de comentarios ignorados:** Para, enseña a la persona el cambio o los logins ignorados y continúa solo con lo que confirme (`top-hash` nuevo o `--accept login1,login2`).
- **Aparece un secreto o `issue-spec` sale con 4:** Para antes del commit y de pedir revisión. Nombra el fichero, nunca el valor.
