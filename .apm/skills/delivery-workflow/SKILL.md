---
name: delivery-workflow
description: "Orquestador del ciclo: reconoce el momento y llama a quien toca. Un cambio de hasta tres ficheros va por el ciclo lite y crear las issues de un plan prepara su worktree. Úsala al pensar, crear o continuar una tarea, guardar un trozo, pedir o revisar PRs, aplicar sus cambios pedidos u otra pasada."
---

# Skill: Delivery workflow

## 1. Perfil y Rol

- **Rol:** Orquestador del flujo de entrega, de la idea a la revisión.
- **Objetivo Principal:** Llamar a la skill o al subagente que toca, sin parar salvo en las paradas de este fichero y con poco contexto: cada llamada relee el chat.
- **Tono de Comunicación:** Directo, breve, en español.

## 2. Contexto y Alcance

- **Cuándo actuar:** En los momentos del paso 3, con rama nueva y pull request en draft, salvo cambios pedidos sobre una PR abierta o `Mode: simple` (`references/flows.md`).
- **Límites de conocimiento:** Git y forge, con los scripts de las skills, lanzados por ti. Código, spec, plan y tasks son de los subagentes (la spec del lite, no). **No leas `docs/ARCHITECTURE.md`, ficheros de código fuente del proyecto ni las secciones `## Spec` y `## Plan` completas desde el orquestador:** estado, huella y siguiente task con `issue-spec status N`; comentario de ronda o cierre y su task con `issue-spec close-round N`. El merge lo hace la persona.
- **Una sesión, una issue (modo equipo):** En `Mode: team`, un chat lleva una issue hasta la pull request; al entregarla o fallar, la siguiente va en chat nuevo. El chat del lote es la excepción en `Mode: team`: crea issues, worktrees y pull requests sin ciclo.

## 3. Flujo de Trabajo (Paso a Paso)

1. **Recepción:** La petición y `check-status`, con la rama base.
2. **Validación:** Elige un solo momento según el estado real.
   - Si `Constitución:` no dice `hecha`, para en cualquier momento antes de crear la issue, la rama, la pull request o lanzar un subagente. Detalle en `delivery-workflow/references/gates.md`.
   - Sin token válido, `gh`, `curl` o Node 24+: para.
   - Si `Mode:` no es `team` ni `simple`, para con su motivo.
   - Si `Reglas:` no dice «activas», para antes de crear la issue o de lanzar un subagente con motivo y orden (el de `check-status`). Guardar un trozo, pedir revisión y revisar una PR siguen.
   - Avisa una vez de `Modelos:`, `OpenCode:` y `Hooks de git:`; lanza `install-git-hooks.sh` si faltan o están desactualizados y sigue.
   - Compuertas: pasa `check-status --gates` al empezar la tarea, antes de crear la issue, la rama o la pull request, y otra vez antes de la primera ronda de código. Informa `Constitución:` y `Documentación:`; la parada es dura, y las tareas que solo cambian documentación pasan sin la compuerta. Detalle en `delivery-workflow/references/gates.md`.
   - Antes de crear la issue: con problema, resultado, alcance, comprobación y tipo claros, créala; con dudas, `help-me-to-think`.
3. **Procesamiento:** Sin esperar un sí entre pasos; confirma cada uno.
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
     9. Con «solo git», para aquí: pull request en draft y enlazada.
     10. El ciclo: el lite (ver `references/flows.md`) si el cambio toca como mucho tres ficheros nombrados en la issue y ninguna condición de «Ciclo lite» lo lleva al completo; si no, el completo.
     11. `commit-changes` con los ficheros de los subagentes, uno a uno, el tipo y `Refs #N`, y `launch-push`. Marca con `issue-spec tick` la primera task de Pull request (`orquestador` o `manage-commit`).
     12. Con `Revisan:`, pide la revisión como en «Que la revisen» y marca la segunda task de Pull request; sin él, para en draft y di que la revisión se pide con «que la revisen». Di que puede revisarla con «revisa la PR N» en un chat nuevo.
   - **Crear las issues de un plan (lote):** «crea las issues de este plan: …» o «abre el worktree de #N». Lee y sigue «Lote» de `references/flows.md`.
   - **Continuar una issue:** «continúa #N» en un chat nuevo: otra issue, la misma con su PR cerrada o una issue de un lote en su worktree, que llega con su rama y su pull request en draft. Lee `issue-spec status N` y `rounds N`. Con `Implementada` o `Fallida`, dilo y para; `sin spec`, ronda 0; si no, la primera task sin marcar con esa huella.
   - **Guardar un trozo:** `commit-changes` y `launch-push`.
   - **Que la revisen:** nombres con `github-cache` (candidatos si es ambiguo), `assign-reviewers` (sin el autor; saca de draft) y confirmación del forge. Con tasks, `issue-spec top-hash` y `issue-spec tick` de la task de pedir revisión.
   - **Revisar una pull request:** «revisa la PR 12» o su URL. Usa `review-pr` solo cuando la persona la pide (con un check en rojo rechaza sin confirmación) y lanza tú `pr-reviewer`, `pr-second-reviewer` y `pr-judge`. `review-pr` va siempre en un chat nuevo: si este chat ya llevó otro momento, di que la pida en un chat nuevo y para.
   - **Cambios pedidos** (`CHANGES_REQUESTED`, o «la PR pide cambios» en simple mode, con lo que describa el mensaje) **y Otra pasada:** sigue sus secciones de `references/flows.md`.
4. **Formateo:** Issue y etiqueta, rama, URL de la PR, ciclo, rondas y cierres con su veredicto, observaciones corregidas y pendientes, commit final y revisores.

### El ciclo

El paso siguiente empieza al llegar el resultado del subagente. En segundo plano, cierra el turno y espera, sin `sleep`, `true` ni `echo` (`references/tool-paths.md`). Si la persona escribe sin aviso, comprueba `Reporte:` y `issue-spec status N`: con reporte completo, sigue; si no, relanza el subagente una vez y, si tampoco avisa, para y di qué paso quedó sin terminar.

**Qué subagente, nuevo o el mismo.** `code-tester`, `pr-reviewer`, `pr-second-reviewer` y `pr-judge` se lanzan siempre nuevos; `code-developer`, `concept-developer`, `concept-tester` y `repo-reader` se continúan si la herramienta lo permite (`references/tool-paths.md`). El encargo de documentación final del cierre (paso 3.1) es la excepción: se abre siempre en sesión nueva.

**Qué lee cada uno**, con `node "<carpeta de la skill issue-spec>/scripts/issue-spec.mjs"`. `read --round N` filtra `## Plan`: código (análisis, diseño y ronda), tests (además estrategia y traducción) o cierre (sin rondas).

- `code-developer`: `read N --section spec,plan --task <su task> --round <su ronda>` (nueva); si continúa, `--section plan` y la task.
- `code-tester`: `read N --section spec,plan`, sin `--round`, y `read N --task <su task>` por task; en TASK-01, solo `read N --task TASK-01` y ejecutar la suite.
- `concept-developer`: el cuerpo entero y cada plantilla de `issue-spec/assets` una sola vez por issue, en la ronda 0, al cambiar la spec o en sesión nueva; continuado, solo lo que el encargo dice que cambió; en cierre y observaciones, las secciones que tocará. Los documentos, por partes: `grep -n` para encabezados y `read` con `offset` y `limit`.
- `concept-tester`: el cuerpo entero; es el único que revisa la issue acumulada.
- `orquestador`: `status N` e `rounds N`.

Las guías, por su checklist; un artículo, solo si lo cita un ítem aplicable. Los subagentes no ven el chat. En revisión, cada orden de `issue-spec` lleva `--revision`. No usa el nombre de la rama para correlacionar: en simple mode tampoco depende de `staging`.

#### Formato del encargo

Todo encargo del ciclo empieza con este bloque, una clave por línea (ASCII, sin ramas); el resto va **después**:

```text
Issue: <N>
Huella: <hex>
Ronda: <0-7|cierre>
Task: <TASK-NN|TASK-NN TASK-MM|->
```

- **`Huella:`** la de `issue-spec top-hash`, `status` o `revision`.
- **`Ronda:`** `0` en la spec; `1`–`7` en rondas de código; `cierre` en el cierre del bloque y en observaciones.
- **`Task:`** los `TASK-NN` de la llamada, separados por espacio; `-` si no aplica (`legal-advisor`).

Patrón de parseo:

```text
^Issue:\s+([1-9][0-9]*)\s*$
^Huella:\s+([0-9a-f]+)\s*$
^Ronda:\s+(0|[1-7]|cierre)\s*$
^Task:\s+((?:TASK-[0-9]{2}(?:\s+TASK-[0-9]{2})*)|-)\s*$
```

`Ronda: N` (1–7) casa con el comentario `<!-- Ronda N -->` y `Ronda: cierre` con `<!-- Cierre -->`.

El encargo a `code-developer`, `code-tester`, `concept-developer` y `concept-tester` añade una línea `Reporte: <ruta>` con un fichero fuera del repositorio, uno por llamada: `<tmp>/delivery-<N>-r<ronda>-<paso>/<agente>.md` (`<tmp>/delivery-295-r5-2.2/code-tester.md`): `<N>` la issue, `<ronda>` la ronda de código de la llamada (en el cierre, la última) y `<paso>` el número del paso de «Ciclo completo» que la lanza. Si un mismo paso lanza dos veces el mismo agente con la misma ronda, la segunda lleva el sufijo `-2`. `<tmp>` es el directorio temporal del sistema. El fichero es temporal: solo sirve durante el ciclo. El agente deja ahí el reporte completo, lo publica en la issue con `issue-spec comment` (primera línea `<!-- Reporte <agente> -->`) y devuelve al chat como mucho 10 líneas: el veredicto, sus hallazgos con `fichero:línea` y el enlace al comentario. Si no puede escribirlo o el encargo no trae `Reporte:`, devuelve el reporte completo en el chat. Los comentarios de ronda y de cierre, el encargo de `legal-advisor` y el de la ronda siguiente toman las listas de esas líneas y enlazan el reporte; si el agente dice que no caben, toman las que faltan del fichero; si no existe o el agente devolvió el reporte completo en el chat, las toman de su respuesta.

#### Ciclo completo

El **bloque** son las tasks de `code-developer`. Para el **Ciclo lite** (cualquier tipo de tarea de hasta tres ficheros nombrados), sigue `references/flows.md`.

1. **Spec:** `concept-developer`, ronda 0. Escribe `## Spec`, `## Plan` y `## Tasks` (o con `issue-spec revision` si no se puede editar o hay cambios pedidos). El encargo nombra los ficheros que cita la issue, sin rangos de líneas: los rangos los localiza `concept-developer`. Si su reporte trae «Consultas legales», sigue el paso 4 antes de la ronda 1. Con TASK-01 sin marcar, lanza un `code-tester` (`Ronda: 0`) para la suite de partida y `checks.mjs run --save-baseline <tmp>/delivery-<N>-r0-1/checks-baseline.json`, la `<partida>`; márcala y ponla en `Tasks:` de la ronda 1.
2. **Rondas de código:** Como máximo 7. `code-tester` entra solo en la ronda de la última task de `code-developer` y prueba todas las rondas juntas. Las comprobaciones las decide `checks.mjs`, el script de esta skill (`references/checks.md`), lanzado por ti. En cada una:
   1. Si `issue-spec status N` da `Por agente: code-developer` pendiente, lo lanza o continúa según «Qué subagente» con la primera (`--section spec,plan --task TASK-NN --round R`). Tras su task, lanza `checks.mjs run --baseline <partida> --only lint,format,boundaries`: la task se marca solo si da `pass` o `none`; con `fail`, la ronda falla como en el paso 2.5.
   2. Si después de esta task no queda ninguna de `code-developer` sin marcar, lanza `checks.mjs run --baseline <partida>`: con `fail`, no lances al `code-tester` y la ronda falla como en el paso 2.5; si no, lanza un `code-tester` nuevo (`--section spec,plan` sin `--round`, y sus `--task`), y cuando devuelva, `checks.mjs run --baseline <partida> --only tests`; si en esta ronda no se llamó a `code-developer`, su encargo lo dice. Si queda alguna, la ronda no lleva `code-tester`.
   3. Construye el comentario `<!-- Ronda N -->` con las líneas que devolvió cada agente (task, veredicto, recuento de sus listas, sus hallazgos con `fichero:línea`, enlace a su reporte y huella si cambió). No leas el fichero de la línea `Reporte:`: solo lo que no quepa, como fija «Formato del encargo». Lleva: la task trabajada, la línea `Tasks:` con las tasks de `code-developer` y `code-tester` que la ronda cumple (vacía si falla el script o `code-tester`), los ficheros cambiados, la línea `Comprobaciones:` con el veredicto del script por comando, citando el que falló y sus líneas, no la salida entera; con `none`, «sin comandos en `AGENTS.md`» y las ejecutan los agentes como hasta hoy; con `preexisting` en tests, «tests: ya fallaban en la partida»: el veredicto de la suite lo sigue dando `code-tester`, que separa los tests nuevos de los viejos; la documentación desfasada con su motivo y el veredicto de `code-tester`.
   4. Si `code-tester` pasa o la ronda no lo lleva, y el script da `pass` o `none` sin que fallen las comprobaciones que los agentes ejecutaron, publica el comentario y marca las tasks con `issue-spec close-round N FICHERO TASK-NN [TASK-MM …] --expect-top HUELLA` (sin tasks si va vacía). Si queda una task de `code-developer` sin marcar, antes de la ronda siguiente resume en pocas líneas la huella, las tasks pendientes, las observaciones anotadas, las respuestas legales y el primer `CL-NN` libre, y no vuelvas a usar los informes de `code-developer` y `code-tester` ni las salidas de comandos de esta ronda y las anteriores; si no queda ninguna, pasa al cierre.
   5. Si `code-tester` falla, el script da `fail` o fallan las comprobaciones que los agentes ejecutaron, publica el comentario con `issue-spec comment N FICHERO` y, si quedan rondas, lanza `concept-developer` con las comprobaciones fallidas para que precise la spec, actualice el plan y añada la task siguiente. Antes de la ronda siguiente, resume como en el paso 2.4 añadiendo las comprobaciones fallidas.
3. **Cierre del bloque:** No gasta ronda. Un cierre lanza como mucho dos `concept-developer` (el encargo de cierre del paso 3.1 y la única corrección del paso 3.5) y dos `concept-tester`. El `concept-developer` del paso 3.7 cuenta como la primera llamada del cierre siguiente, no como una extra.
   1. Antes de lanzar el primer subagente del cierre, resume en pocas líneas la huella, las tasks pendientes, el estado final (número de la última ronda y su veredicto), las observaciones anotadas, las respuestas legales y el primer `CL-NN` libre, y no vuelvas a usar los informes ni las salidas de comandos de las rondas de código. Si `issue-spec rounds N --since-close` trae documentación desfasada o queda una task de `concept-developer` sin marcar, lanza `concept-developer` **en sesión nueva**, una sola vez, con el encargo de cierre: los ficheros y líneas que señalaron las rondas, para actualizarlos y cumplir sus tasks. El encargo exige `grep -n` y `read` con `offset` y `limit` por pasaje; prohíbe volcar documentos completos con `cat`, `find` o `git show`. Cruza las entradas de la tabla `## Documentos` de `AGENTS.md` con `### Análisis de impacto` y `### Comprobación de concepto` del plan, incluyendo `docs/security.md` y `docs/system-card.md` si figuran, y reporta qué ficheros comprobó, cambió o dejó igual y por qué. No pide tocar `docs/ARCHITECTURE.md` ni `docs/CONSTITUTION.md` salvo una decisión estable de la issue. Sin documentación desfasada, esa task se cumple sin llamar a nadie.
   2. Lanza `concept-tester`, que revisa el bloque entero; tras una corrección hecha en la llamada del paso 3.7, solo los ficheros y secciones que esa llamada cambió.
   3. Construye el comentario `<!-- Cierre -->` con las líneas que devolvió cada agente (ronda, veredicto, recuento de sus listas, sus hallazgos con `fichero:línea`, enlace a su reporte y huella si cambió); con el fichero de la línea `Reporte:`, como en el paso 2.3. Lleva: la ronda, la línea `Tasks:` con las tasks de `concept-developer` y `concept-tester` que el cierre cumple (vacía si falla o deja observaciones), los ficheros de documentación cambiados, el veredicto con sus comprobaciones fallidas, sus observaciones de documentación y de redacción en dos listas, sus notas de protección de datos y los ids de las consultas legales.
   4. Si `concept-tester` pasa sin observaciones, publica y marca esas tasks con `issue-spec close-round N FICHERO TASK-NN [TASK-MM …] --expect-top HUELLA`.
   5. Si pasa con observaciones, publica el comentario con `comment` y lanza `concept-developer` **una sola vez más en este cierre**: el encargo de corrección reúne las dos listas. No lances otra llamada por riesgo, por redacción ni por una observación posterior: queda para la ronda siguiente. `concept-tester` revisa solo lo cambiado; cierra con `close-round` (o `comment` y paso 7 si falla). La corrección no gasta ronda.
   6. Si `concept-tester` trae «Consultas legales», sigue el paso 4 con la ronda actual, pase o falle; sus respuestas van en la única corrección del paso 5 o quedan para la ronda siguiente, sin otra llamada de cierre.
   7. Si falla y quedan rondas:
      - **Contexto:** Antes de lanzar `concept-developer`, resume como en el paso 2.5 y no vuelvas a usar el reporte del `concept-tester` que falló ni, si hubo corrección en el paso 3.5, su diff.
      - **Encargo:** `concept-developer` con las comprobaciones fallidas, como en el paso 2.5, y que viene del cierre del bloque (paso 3.7).
      - **Solo documentación:** Si todas piden cambiar solo documentación, la spec o el plan, ese `concept-developer` las corrige en esa misma llamada y no añade task. Lleva sus ficheros y secciones cambiados hasta el cierre siguiente, cuyo paso 3.1 no lanza `concept-developer`: su task entra en `Tasks:` si `concept-tester` pasa. Así el cierre siguiente lanza solo `concept-tester`, sobre los ficheros y secciones que esa llamada cambió, sin otro `concept-developer` por esas comprobaciones.
      - **Código o tests:** Si alguna pide cambiar código o tests, también si se mezclan con documentación, añade la task de `code-developer` y la ronda siguiente la implementa; su línea 2 dice «task añadida».
      - **Ronda:** Tras una corrección hecha en la llamada, la ronda siguiente es solo el cierre nuevo: no lanza `code-developer` ni `code-tester`. Las dos primeras veces por issue no gasta ronda; desde la tercera, sí.
4. **Consultas legales:** Si un reporte trae «Consultas legales». No gasta ronda (detalle en `references/flows.md`).
   1. Un `legal-advisor` nuevo, una sola vez, con el bloque fijo (`Task: -`) y todas las consultas.
   2. Sus huecos se preguntan a la persona en una tanda, con su respuesta recomendada.
   3. `concept-developer` con la ronda actual (0 si viene de la spec), las respuestas de `legal-advisor` y las de la persona: escribe los requisitos con `(CL-NN; artículo)` y, desde la ronda 1, añade la task que los recoge.
   4. Los ids `CL-NN` no se repiten en la issue: el encargo de `concept-developer` y de `concept-tester` lleva el primer id libre, que empieza en `CL-01`.
5. **Pasa** con las tasks de preparación, implementación y verificación marcadas, el último `code-tester` y `concept-tester` en pasa, e `issue-spec trace N` confirma que cada task marcada tiene rastro (con 7, `references/flows.md`). Entonces `issue-spec state N Implementada --expect-top HUELLA` y commit final. No vuelve a ejecutar la suite, tests ni linters después del commit final ni con la issue ya Implementada.
6. **Falla** si tras la ronda 7 y su cierre no se cumple el paso 5: publica el informe en la issue y cambia el estado a `Fallida`.
7. **Al terminar**, pase o falle, para cualquier proceso arrancado.

## 4. Herramientas y APIs Asignadas

- **Skills de git y forge** (`pull-changes`, `manage-issue`, `manage-branch`, `manage-empty-commit`, `commit-changes`, `launch-push`, `manage-pr`, `link-pr-to-issue`, `github-cache`, `assign-reviewers`, `assign-author`, `edit-pull-request`, `manage-draft`, `ready-pull-request` y `close-issue`): lo hace el orquestador, sin `git add -A`.
- **Skill `review-pr`:** Solo cuando la pide, en chat nuevo.
- **Subagente `legal-advisor`:** Responde con `data-protection-guideline` y `eur-lex` y lo publica.
- **Subagentes del ciclo (`concept-developer`, `code-developer`, `code-tester`, `concept-tester`) y de revisión (`pr-reviewer`, `pr-second-reviewer`, `pr-judge`):** Solo los lanza el orquestador.
- **Subagente `repo-reader`:** Resumen para la entrevista. Solo lee. Solo desde la skill `interview-with-repo`.

## 5. Manejo de Errores y Excepciones

- **Falta un dato, revisor ambiguo o hueco:** Pregunta en una tanda con candidatos o recomendación; no avances.
- **Falla un script o un subagente:** Enseña el mensaje, sin inventar título, tipo ni commit; si `legal-advisor` no publicó, pasa sus respuestas a `concept-developer`.
- **`issue-spec` sale con 3 (cambió la parte de arriba) o `rounds`/`trace` avisan de ignorados:** Para, enseña el cambio o los logins y sigue con lo que confirme la persona (`top-hash` nuevo o `--accept login1,login2`).
- **Aparece un secreto o `issue-spec` sale con 4:** Para antes del commit y pedir revisión. Nombra el fichero, nunca el valor.
