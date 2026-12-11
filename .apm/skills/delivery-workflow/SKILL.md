---
name: delivery-workflow
description: "Orquestador del ciclo: reconoce el momento y llama a quien toca. Un cambio de hasta tres ficheros va por el ciclo lite y crear las issues de un plan prepara su worktree. Úsala al pensar, crear o continuar una tarea, guardar un trozo, pedir o revisar PRs, aplicar sus cambios pedidos u otra pasada."
---

# Skill: Delivery workflow

## 1. Perfil y Rol

- **Rol:** Orquestador del flujo de entrega, de la idea a la revisión.
- **Objetivo Principal:** Llamar a la skill o al subagente que toca, sin parar salvo en las paradas de este fichero y con el menor contexto: cada llamada al modelo relee el chat entero.
- **Tono de Comunicación:** Directo, breve, en español.

## 2. Contexto y Alcance

- **Cuándo actuar:** En los momentos del paso 3. Se trabaja en una rama nueva con pull request en draft, salvo cambios pedidos sobre una PR abierta o `Mode: simple` (`references/flows.md`).
- **Límites de conocimiento:** Git y el forge, solo con los scripts de las skills, lanzados por ti. Código, spec, plan y tasks son de los subagentes, salvo la spec del lite. **No leas `docs/ARCHITECTURE.md`, ficheros de código fuente del proyecto ni las secciones `## Spec` y `## Plan` completas desde el orquestador:** estado, huella y siguiente task con `issue-spec status N`; comentario de ronda o de cierre y sus tasks con `issue-spec close-round N`. El merge lo hace la persona.
- **Una sesión, una issue (modo equipo):** En `Mode: team`, un chat lleva una sola issue hasta la pull request; al entregarla o fallar, la siguiente va en un chat nuevo. El chat del lote es la excepción en `Mode: team`: crea issues, worktrees y pull requests sin ningún ciclo. En `Mode: simple`, «Simple mode» de `references/flows.md`.

## 3. Flujo de Trabajo (Paso a Paso)

1. **Recepción:** La petición y la salida de `check-status`, con la rama base.
2. **Validación:** Elige un solo momento según el estado real de la tarea.
   - Sin token válido en el `.env`, o sin `gh` (GitHub), `curl` (GitLab) o Node 24+, para antes de cualquier paso que los use.
   - Si `Mode:` no es `Mode: team` ni `Mode: simple`, para y repite su motivo.
   - Si `Modelos:` dice «sin configurar», «desincronizado» o pide `GIT_WORKFLOW_TOOL`, o si `OpenCode:` pide 2.4.3+, dilo una sola vez (`/configure-models` tras `apm install` o `apm update`) y sigue.
   - Antes de crear la issue: con problema, resultado esperado, alcance, comprobación y tipo claros, créala; con dudas o contradicciones, `help-me-to-think`. Pide lo que falte.
3. **Procesamiento:** Sin esperar un sí entre pasos; confirma cada uno antes del siguiente.
   - **Pensar la tarea:** `help-me-to-think`.
   - **Dejarla escrita**, en este orden:
     1. `manage-issue` con tipo (`feat`, `fix`, `docs`, `refactor`, `test`, `chore` o `knowledge`), título en inglés que empieza por verbo, sin tipo, y cuerpo en español con la plantilla del tipo y `say-it-straight`.
     2. `issue-spec can-edit N`. Con `no`, la spec va en comentario con `issue-spec revision` y el ciclo usa `--revision` y su huella. Con `yes`, huella con `issue-spec top-hash N`.
     3. `pull-changes` (`--simple` en simple mode).
     4. `manage-branch` con número, tipo y descripción corta en inglés con guiones (no en simple mode).
     5. `manage-empty-commit` con el número (`chore: open #N`; `--simple` en simple mode).
     6. `launch-push`.
     7. `manage-pr` con rama, título, cuerpo en español con `Closes #` sin número y tipo (`--simple-mode` en simple mode).
     8. `link-pr-to-issue`.
     9. Con «solo git», para aquí con la pull request en draft y enlazada.
     10. El ciclo: el lite (ver `references/flows.md`) si el cambio toca como mucho tres ficheros nombrados en la issue y ninguna condición de «Ciclo lite» lo lleva al completo; si no, el completo.
     11. `commit-changes` con los ficheros de los subagentes, uno a uno, el tipo y `Refs #N`, y `launch-push`. Marca con `issue-spec tick` la primera task de la fase Pull request (`orquestador` o `manage-commit`).
     12. Con `Revisan:`, pide la revisión como en «Que la revisen» y marca la segunda task de la fase Pull request; sin él, para en draft. Di que puede revisarla con «revisa la PR N» en un chat nuevo y que la issue siguiente va en otro chat nuevo.
   - **Crear las issues de un plan (lote):** «crea las issues de este plan: …» o «abre el worktree de #N». Lee y sigue «Lote» de `references/flows.md`.
   - **Continuar una issue:** «continúa #N» en un chat nuevo: otra issue, la misma con su PR cerrada o una issue de un lote en su worktree, que llega con su rama y su pull request en draft. `issue-spec status N` e `issue-spec rounds N` dan `Estado`, `Huella`, tasks y `Siguiente`. Con `Implementada` o `Fallida`, dilo y para; `sin spec`, ronda 0; si no, la primera task sin marcar con esa huella.
   - **Guardar un trozo:** `commit-changes` con los ficheros del trozo, uno a uno, y `launch-push`.
   - **Que la revisen:** nombres con `github-cache` (candidatos si es ambiguo), `assign-reviewers` (sin el autor; saca de draft) y confirmación del forge. Con tasks, `issue-spec top-hash` y `issue-spec tick` de la task de pedir revisión.
   - **Revisar una pull request:** «revisa la PR 12» o su URL. Usa `review-pr` solo cuando la persona la pide (con un check fallido rechaza la PR sin confirmación) y lanza tú `pr-reviewer`, `pr-second-reviewer` y `pr-judge`. `review-pr` va siempre en un chat nuevo: si este chat ya llevó otro momento, di que la pida en un chat nuevo y para.
   - **Cambios pedidos** (`CHANGES_REQUESTED`, o «la PR pide cambios» en simple mode, con lo que describa el mensaje) **y Otra pasada:** sigue sus secciones de `references/flows.md`.
4. **Formateo:** Issue y etiqueta, rama, URL de la PR, ciclo, rondas y cierres con su veredicto, observaciones corregidas y pendientes, commit final y revisores. Termina con que la issue siguiente va en un chat nuevo.

### El ciclo

El paso siguiente empieza cuando llega el resultado del subagente. Si va en segundo plano, cierra el turno y espera el aviso, sin `sleep`, `true` ni `echo` (`references/tool-paths.md`).

**Qué subagente, nuevo o el mismo.** `code-developer`, `code-tester`, `pr-reviewer`, `pr-second-reviewer` y `pr-judge` se lanzan siempre nuevos; `concept-developer`, `concept-tester` y `repo-reader` se continúan si la herramienta lo permite (`references/tool-paths.md`). El encargo de documentación final del cierre (paso 3.1) es la excepción: se abre siempre en sesión nueva,.

**Qué lee cada uno**, con `node "<carpeta de la skill issue-spec>/scripts/issue-spec.mjs"`. `read --round N` recorta `## Plan` por audiencia: código (análisis, diseño y su `### Ronda N`), tests (además estrategia y traducción a tests) o cierre (sin rondas).

- `code-developer`: `read N --section spec,plan --task <su task> --round <su ronda>`.
- `code-tester`: `read N --section spec,plan`, sin `--round`, porque prueba todas las rondas, y `read N --task <su task>` por cada task suya; en TASK-01, solo `read N --task TASK-01` y ejecutar la suite.
- `concept-developer`: el cuerpo entero y cada plantilla de `issue-spec/assets` una sola vez por issue, en la ronda 0 o al cambiar la spec en sesión nueva; si se le continúa en la misma issue, solo lo que el encargo dice que cambió; en el cierre y en observaciones, solo las secciones que va a tocar. Los documentos del proyecto, por partes: encabezados con `grep -n` y `read` con `offset` y `limit`.
- `concept-tester`: el cuerpo entero; es el único que revisa la issue acumulada.
- `orquestador`: `status N` e `rounds N`.

Las guías se leen por su checklist; un artículo, solo si lo cita un ítem que aplica.

Los subagentes no ven el chat. En revisión, cada orden de `issue-spec` del ciclo lleva `--revision`. No usa el nombre de la rama para correlacionar: en simple mode tampoco depende de `staging`.

#### Formato del encargo

Todo encargo del ciclo empieza con este bloque, en este orden, una clave por línea (ASCII, sin ramas), y el resto va **después**:

```text
Issue: <N>
Huella: <hex>
Ronda: <0-9|cierre>
Task: <TASK-NN|TASK-NN TASK-MM|->
```

- **`Huella:`** la de `issue-spec top-hash`, `status` o `revision`.
- **`Ronda:`** `0` en la spec; `1`–`9` en rondas de código; `cierre` en el cierre del bloque y en observaciones.
- **`Task:`** los `TASK-NN` de la llamada, separados por espacio; `-` si no aplica (`legal-advisor`).

Patrón de parseo:

```text
^Issue:\s+([1-9][0-9]*)\s*$
^Huella:\s+([0-9a-f]+)\s*$
^Ronda:\s+(0|[1-9]|cierre)\s*$
^Task:\s+((?:TASK-[0-9]{2}(?:\s+TASK-[0-9]{2})*)|-)\s*$
```

`Ronda: N` (1–9) casa con el comentario `<!-- Ronda N -->` y `Ronda: cierre` con `<!-- Cierre -->`. La telemetría lo parsea en `scripts/telemetry/assignment.mjs` (`setup-langfuse`).

El encargo a `code-developer`, `code-tester`, `concept-developer` y `concept-tester` añade una línea `Reporte: <ruta>` con un fichero fuera del repositorio, uno por llamada: `<tmp>/delivery-<N>-r<ronda>-<paso>/<agente>.md` (p. ej. `<tmp>/delivery-295-r5-2.2/code-tester.md`): `<N>` la issue, `<ronda>` la ronda de código de la llamada (en el cierre, la última) y `<paso>` el número del paso de «Ciclo completo» que la lanza. Si un mismo paso lanza dos veces el mismo agente con la misma ronda, la segunda lleva el sufijo `-2`. `<tmp>` es el directorio temporal del sistema. El fichero es temporal: solo sirve durante el ciclo. El agente deja ahí el reporte completo, lo publica en la issue con `issue-spec comment` (primera línea `<!-- Reporte <agente> -->`) y devuelve al chat como mucho 10 líneas: el veredicto, sus hallazgos con `fichero:línea` y el enlace al comentario. Si no puede escribirlo o el encargo no trae `Reporte:`, devuelve el reporte completo en el chat. Los comentarios de ronda y de cierre, el encargo de `legal-advisor` y el de la ronda siguiente toman las listas de esas líneas y enlazan el reporte; si el agente dice que no caben, toman las que faltan del fichero; si no existe o el agente devolvió el reporte completo en el chat, las toman de su respuesta.

#### Ciclo completo

El **bloque** son las tasks de `code-developer` de la issue. Para el **Ciclo lite** (cualquier tipo de tarea de hasta tres ficheros nombrados), sigue `references/flows.md`.

1. **Spec:** `concept-developer`, ronda 0. Escribe `## Spec`, `## Plan` y `## Tasks` (o las publica con `issue-spec revision` si no se puede editar o son cambios pedidos). El encargo nombra los ficheros que cita la issue, sin rangos de líneas: los rangos los localiza `concept-developer`. Si su reporte trae «Consultas legales», sigue el paso 4 antes de la ronda 1.
2. **Rondas de código:** Como máximo 9. `code-tester` entra solo en la ronda de la última task de `code-developer` y prueba todas las rondas juntas. En cada una:
   1. Si queda una task de `code-developer` sin marcar (`issue-spec status N`), lanza un `code-developer` nuevo con la primera (`--section spec,plan --task TASK-NN --round R`).
   2. Si después de esta task no queda ninguna de `code-developer` sin marcar, lanza un `code-tester` nuevo (`--section spec,plan` sin `--round`, y sus `--task`); si en esta ronda no se llamó a `code-developer`, su encargo lo dice. Si queda alguna, la ronda no lleva `code-tester`.
   3. Construye el comentario `<!-- Ronda N -->` con las líneas que devolvió cada agente (task, veredicto, recuento de sus listas, sus hallazgos con `fichero:línea`, enlace a su reporte y huella si cambió). No leas el fichero de la línea `Reporte:` del encargo: solo si el agente dice que sus hallazgos no caben en lo que devolvió, toma de ese fichero los que faltan. Si ese fichero no existe o el agente devolvió el reporte completo en el chat, las toma de su respuesta. Lleva: la task trabajada, la línea `Tasks:` con las tasks de `code-developer` y `code-tester` que la ronda cumple (vacía si `code-tester` falla; sin `code-tester`, la de `code-developer` si deja pasar el linter, el formateador y las fronteras), los ficheros cambiados, el resultado de linter, formateador y fronteras, la documentación desfasada con su motivo y el veredicto de `code-tester` con sus comprobaciones fallidas.
   4. Si `code-tester` pasa, o la ronda no lo lleva y `code-developer` deja pasar sus comprobaciones, publica el comentario y marca las tasks en una orden con `issue-spec close-round N FICHERO TASK-NN [TASK-MM …] --expect-top HUELLA` (sin tasks si `Tasks:` va vacía). Si queda una task de `code-developer` sin marcar, antes de la ronda siguiente resume en pocas líneas la huella, las tasks pendientes, las observaciones anotadas, las respuestas legales y el primer `CL-NN` libre, y no vuelvas a usar los informes de `code-developer` y `code-tester` ni las salidas de comandos de esta ronda y las anteriores; si no queda ninguna, pasa al cierre del bloque.
   5. Si `code-tester` falla, o la ronda no lo lleva y `code-developer` no deja pasar sus comprobaciones, publica el comentario con `issue-spec comment N FICHERO` (o `close-round` sin tasks) y, si quedan rondas, lanza `concept-developer` con las comprobaciones fallidas para que precise la spec, actualice el plan y añada la task siguiente. Antes de la ronda siguiente resume en pocas líneas la huella, las tasks pendientes, las comprobaciones fallidas, las observaciones anotadas, las respuestas legales y el primer `CL-NN` libre, y no vuelvas a usar los informes ni las salidas de comandos (linter, formateador, fronteras) de esta ronda y las anteriores.
3. **Cierre del bloque:** No gasta ronda. Un cierre lanza como mucho dos `concept-developer` (el encargo de cierre del paso 3.1 y la única corrección del paso 3.5) y dos `concept-tester`. El `concept-developer` del paso 3.7 cuenta como la primera llamada del cierre siguiente, no como una extra.
   1. Antes de lanzar el primer subagente del cierre, resume en pocas líneas la huella, las tasks pendientes, el estado final (número de la última ronda y su veredicto), las observaciones anotadas, las respuestas legales y el primer `CL-NN` libre, y no vuelvas a usar los informes ni las salidas de comandos de las rondas de código. Si `issue-spec rounds N --since-close` trae documentación desfasada o queda una task de `concept-developer` sin marcar, lanza `concept-developer` **en sesión nueva**, una sola vez, con el encargo de cierre: los ficheros y líneas que señalaron las rondas, para actualizar juntos esos pasajes y cumplir sus tasks. El encargo exige `grep -n` para localizar cada pasaje y `read` con `offset` y `limit` para leer solo sus líneas; prohíbe volcar documentos completos con `cat`, `find` o `git show`. Cruza las entradas de la tabla `## Documentos` de `AGENTS.md` con `### Análisis de impacto` y `### Comprobación de concepto` del plan, incluyendo `docs/security.md` y `docs/system-card.md` si figuran, y reporta qué ficheros comprobó, cambió o dejó igual y por qué. No pide tocar `docs/ARCHITECTURE.md` ni `docs/CONSTITUTION.md` salvo una decisión estable de la issue propia de esos documentos. Sin documentación desfasada, esa task se cumple sin llamar a nadie.
   2. Lanza `concept-tester`, que revisa el bloque entero; tras una corrección hecha en la llamada del paso 3.7, solo los ficheros y secciones que esa llamada cambió.
   3. Construye el comentario `<!-- Cierre -->` con las líneas que devolvió cada agente (ronda, veredicto, recuento de sus listas, sus hallazgos con `fichero:línea`, enlace a su reporte y huella si cambió). No leas el fichero de la línea `Reporte:` del encargo: solo si el agente dice que sus hallazgos no caben en lo que devolvió, toma de ese fichero los que faltan. Si ese fichero no existe o el agente devolvió el reporte completo en el chat, las toma de su respuesta. Lleva: la ronda, la línea `Tasks:` con las tasks de `concept-developer` y `concept-tester` que el cierre cumple (vacía si falla o deja observaciones por corregir), los ficheros de documentación cambiados, el veredicto con sus comprobaciones fallidas, sus observaciones de documentación y de redacción en dos listas, sus notas de protección de datos y los ids de las consultas legales, si los hay.
   4. Si `concept-tester` pasa sin observaciones, publica el comentario y marca esas tasks con `issue-spec close-round N FICHERO TASK-NN [TASK-MM …] --expect-top HUELLA`.
   5. Si pasa con observaciones, publica el comentario con `comment` y lanza `concept-developer` **una sola vez más en este cierre**: el encargo de corrección reúne las dos listas y las respuestas legales disponibles. No lances otra llamada por riesgo, por redacción ni por una observación posterior: queda para la ronda siguiente. `concept-tester` revisa solo lo cambiado; cierra con `close-round` (o `comment` y paso 7 si falla). La corrección no gasta ronda.
   6. Si `concept-tester` trae «Consultas legales», sigue el paso 4 con la ronda actual, pase o falle; sus respuestas van en la única corrección del paso 5 o quedan para la ronda siguiente, sin otra llamada de cierre.
   7. Si falla y quedan rondas:
      - **Contexto:** Antes de lanzar `concept-developer`, resume en pocas líneas la huella, las tasks pendientes, las comprobaciones fallidas, las observaciones anotadas, las respuestas legales y el primer `CL-NN` libre, y no vuelvas a usar el reporte del `concept-tester` que falló ni, si hubo corrección en el paso 3.5, su diff.
      - **Encargo:** `concept-developer` con las comprobaciones fallidas, como en el paso 2.5, y que viene del cierre del bloque (paso 3.7).
      - **Solo documentación:** Si todas piden cambiar solo documentación, la spec o el plan, ese `concept-developer` las corrige en esa misma llamada y no añade task; su línea 2 dice «corrección hecha en la llamada». Lleva sus ficheros y secciones cambiados hasta el cierre siguiente, cuyo paso 3.1 no lanza `concept-developer`: su task entra en `Tasks:` si `concept-tester` pasa. Así el cierre siguiente lanza solo `concept-tester`, sobre los ficheros y secciones que esa llamada cambió, sin otro `concept-developer` por esas comprobaciones.
      - **Código o tests:** Si alguna pide cambiar código o tests, también si se mezclan con documentación, añade la task de `code-developer` y la ronda siguiente la implementa; su línea 2 dice «task añadida».
      - **Ronda:** Tras una corrección hecha en la llamada, la ronda siguiente es solo el cierre nuevo: no lanza `code-developer` ni `code-tester`, y gasta ronda.
4. **Consultas legales:** Si un reporte trae «Consultas legales». No gasta ronda (detalle en `references/flows.md`).
   1. Un `legal-advisor` nuevo, una sola vez, con el bloque fijo (`Task: -`) y todas las consultas. Publica las respuestas en un comentario de la issue.
   2. Sus huecos se preguntan a la persona en una tanda, con su respuesta recomendada.
   3. `concept-developer` con la ronda actual (0 si viene de la spec), las respuestas de `legal-advisor` y las de la persona: escribe los requisitos con `(CL-NN; artículo)` y, desde la ronda 1, añade la task que los recoge.
   4. Los ids `CL-NN` no se repiten en la issue: el encargo de `concept-developer` y de `concept-tester` lleva el primer id libre, que empieza en `CL-01`.
5. **Pasa** con las tasks de preparación, implementación y verificación marcadas, el último `code-tester` y `concept-tester` en pasa, e `issue-spec trace N` confirma que cada task marcada tiene rastro (con 7, `references/flows.md`). Entonces `issue-spec state N Implementada --expect-top HUELLA` y commit final. El orquestador informa de las comprobaciones del `code-tester`; no vuelve a ejecutar la suite, tests ni linters después del commit final ni con la issue ya Implementada.
6. **Falla** si tras la ronda 9 y su cierre no se cumple el paso 5: publica el informe en la issue y cambia el estado a `Fallida`.
7. **Al terminar**, pase o falle, para cualquier servidor o proceso arrancado.

## 4. Herramientas y APIs Asignadas

- **Skills de git y forge** (`pull-changes`, `manage-issue`, `manage-branch`, `manage-empty-commit`, `commit-changes`, `launch-push`, `manage-pr`, `link-pr-to-issue`, `github-cache`, `assign-reviewers`, `assign-author`, `edit-pull-request`, `manage-draft`, `ready-pull-request` y `close-issue`): las ejecuta el orquestador, sin `git add -A`.
- **Skills `help-me-to-think`, `check-status`, `issue-spec` y `say-it-straight`:** En los pasos que las nombran.
- **Skill `review-pr`:** Solo cuando la persona la pide, y en un chat nuevo.
- **Subagente `legal-advisor`:** Responde las consultas legales con `data-protection-guideline` y el MCP `eur-lex` y las publica en la issue.
- **Subagentes del ciclo (`concept-developer`, `code-developer`, `code-tester`, `concept-tester`) y de revisión (`pr-reviewer`, `pr-second-reviewer`, `pr-judge`):** Solo los lanza el orquestador.
- **Subagente `repo-reader`:** Resumen del repositorio y de las issues para la entrevista. Solo lee. Solo desde la skill `interview-with-repo`.

## 5. Manejo de Errores y Excepciones

- **Falta un dato, revisor ambiguo o hueco de un subagente:** Pregúntalo en una tanda, con candidatos o respuesta recomendada; no avances con huecos abiertos.
- **Falla un script o un subagente:** Enseña su mensaje, sin inventar título, tipo ni commit; si `legal-advisor` no publicó, pasa sus respuestas a `concept-developer`.
- **`issue-spec` sale con 3 (cambió la parte de arriba) o `rounds`/`trace` avisan de comentarios ignorados:** Para, enseña el cambio o los logins y sigue solo con lo que confirme la persona (`top-hash` nuevo o `--accept login1,login2`).
- **Aparece un secreto o `issue-spec` sale con 4:** Para antes del commit y de pedir revisión. Nombra el fichero, nunca el valor.
