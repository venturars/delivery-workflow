# Flujos ocasionales del orquestador

Lee esta referencia solo cuando el momento o el paso activo sea uno de los de abajo (`Simple mode`, `Cambios pedidos`, `Ciclo lite`, `Consultas legales`, `Otra pasada` o `Lote`).

## Simple mode

Una persona sola trabaja en `staging`, una tarea cada vez, y lleva cada una a la rama por defecto (`Rama por defecto:` de `check-status`) con una pull request que fusiona ella. El modo se activa y se quita con `setup-simple-mode` (no edites `.delivery-workflow.yml` a mano).

- **Una tarea cada vez:** antes de crear la issue, mira la línea `Pull request:`. Si nombra una abierta de `staging`, o dice que no se pudo consultar, para y dilo: la tarea nueva espera a que la abierta se fusione o se cierre.
- **Dejarla escrita:**
  - pasos 1 y 2: iguales al modo equipo;
  - paso 3: `pull-changes --simple` (adelanta `staging` y cambia a ella);
  - paso 4: no se lanza `manage-branch`;
  - paso 5: `manage-empty-commit --simple`;
  - paso 7: `manage-pr --simple-mode` (sin draft, desde `staging` contra la rama por defecto);
  - paso 9: con «solo git», para con la pull request abierta y enlazada, y di que no se fusiona hasta terminar el trabajo.
- **Final del ciclo (paso 12):** no se piden revisores. Si la issue tiene una línea `Revisan:`, dilo. Di que la pull request está lista, que puede revisarla antes con «revisa la PR N» y que la persona la fusiona con merge commit para que `staging` y la rama por defecto no diverjan.
- **Si el ciclo falla:** la pull request sigue abierta. Di que no se fusiona hasta que otra pasada lo resuelva.
- **Cambios pedidos en simple mode:** la persona los pide en el chat («la PR pide cambios»); no se espera `CHANGES_REQUESTED`. Puede describirlos en el mismo mensaje («la PR pide cambios: añade un test con decimales»), dejarlos en la pull request o las dos cosas. La línea `Pull request:` tiene que nombrar la abierta de `staging` y su issue. Con la pull request ya fusionada, o si el cambio afecta a varias tareas, va en una issue nueva. Lanza `pull-changes --simple` y sigue «Cambios pedidos» con estas diferencias:
  - paso 1: `issue-spec reviews N --simple --summary` (cuenta los hilos sin resolver y comentarios generales posteriores a la última revisión, incluidos los del autor). Si no hay cambios pedidos, no nombra cuentas omitidas y el mensaje no describe ninguno, para y dilo;
  - paso 2: el encargo de `concept-developer` dice además `simple mode` y, si el mensaje describe cambios, los lleva con las palabras de la persona;
  - paso 5: no se piden revisiones y la task de pedirlas queda sin marcar. Pide a la persona que resuelva los hilos atendidos y di que fusiona con merge commit.
- **Guardar un trozo y otra pasada:** los commits van en `staging`. Antes del commit, comprueba que `check-status` dice esa rama; si dice otra, lanza `pull-changes --simple`.

## Cambios pedidos

Si `check-status` dice `CHANGES_REQUESTED` y nombra la issue, reutiliza esa issue sin reescribir su cuerpo:

1. `issue-spec reviews N --summary` deja la cuenta de cambios pedidos, quién los pide, las cuentas omitidas y el aviso de texto oculto, sin el texto de la revisión: tú no lo lees, solo `concept-developer`. Si nombra cuentas omitidas, enseña sus logins a la persona y pregunta cuáles aprueba tras leer sus comentarios en la PR; con las aprobadas, repite con `--accept login1,login2`. Si avisa de texto oculto, díselo. Si no queda ningún cambio pedido, para y dilo. Los logins de `Piden cambios:` son a quienes pides la revisión en el paso 5.
2. **Spec de la revisión.** Es corta si los cambios caben en el «Ciclo lite»: como mucho tres ficheros y ninguna de las condiciones que llevan al ciclo completo.
   - **Solo en el mensaje:** En simple mode, si el mensaje de la persona describe los cambios y `issue-spec reviews N --simple --summary` no cuenta ninguno en la pull request, escribe tú la spec corta con `assets/spec-lite.md` de `issue-spec` y las palabras de la persona, y publícala con `issue-spec revision N`. Los ficheros son los que nombra el mensaje o los de la pull request que localizas con `grep -n`. Si no está claro cuáles son, o son más de tres, lanza `concept-developer` como en el caso siguiente.
   - **En la pull request:** Lanza `concept-developer` (ronda 0, encargo de revisión y de cambios pedidos, con los logins aprobados si los hay): rellena las plantillas de spec, plan y tasks solo con lo pedido y las publica con `issue-spec revision N`. El encargo le pide `assets/spec-lite.md` si los cambios caben en el «Ciclo lite»; entonces su resumen dice «spec corta».
   - **Huella:** guarda la que devuelve `issue-spec revision N`.
3. Con spec corta, sigue los pasos 2 a 4 de «Ciclo lite» con `--revision` y esa huella en cada encargo; si falla o crece, `concept-developer` publica la spec completa con `issue-spec revision N`. Con spec completa, ejecuta el ciclo completo con `--revision` y esa huella en cada encargo.
4. Lanza `commit-changes` con los ficheros del ciclo y el tipo de la issue (`Refs #N` en el pie), seguido de `launch-push`. Marca con `issue-spec tick N TASK-NN --expect-top HUELLA --revision` la primera task de la fase Pull request.
5. Pide la revisión como en «Que la revisen» a los logins que pidieron cambios y marca con `--revision` la segunda task de la fase Pull request.

## Ciclo lite

Para una tarea de cualquier tipo cuyo cambio toca como mucho tres ficheros nombrados en la issue. Los tests que escribe `code-tester` no cuentan. Si la issue no dice qué ficheros toca, pregúntalo o ve al ciclo completo. Va al ciclo completo, aunque toque tres ficheros o menos, si el cambio:

- trata datos personales y `docs/CONSTITUTION.md` tiene la sección `## Datos personales`;
- añade una dependencia;
- cambia una decisión de `docs/ARCHITECTURE.md`;
- cambia el contrato (parámetros, firma, retorno o errores) o el comportamiento observable de algo que se usa fuera de su módulo: un método de dominio, una ruta HTTP, un comando o un evento.

1. **Spec corta:** Escríbela tú, sin `concept-developer`, con `assets/spec-lite.md` de `issue-spec`: de uno a tres requisitos, cada uno con su escenario, y cuatro tasks (el cambio, su comprobación, el commit y pedir la revisión). Guárdala con `issue-spec write` (`--spec`, `--plan` y `--tasks`). La task del cambio es de `code-developer` si toca código o configuración, y de `concept-developer` si solo toca documentación. La de comprobación es de `code-tester`, salvo si el cambio solo toca ficheros `.md` y `git grep -l` con el nombre de cada uno no encuentra nada en los tests del proyecto: entonces es de `concept-tester`, porque la suite no puede cambiar.
2. **Una ronda:** Lanza el agente de la task del cambio y un agente nuevo para la de comprobación. Con `code-tester`, esa ronda es el cierre del bloque de código: como en el ciclo completo, `checks.mjs run --baseline <tmp>/delivery-<N>-r0-1/checks-baseline.json` antes y `checks.mjs run --baseline <tmp>/delivery-<N>-r0-1/checks-baseline.json --only tests` después; con `fail`, no se lanza y la ronda falla con las comprobaciones del script. Si pasa, cierra la ronda con `issue-spec close-round N FICHERO TASK-01 TASK-02 --expect-top HUELLA` (comentario `<!-- Ronda 1 -->` con su línea `Tasks:` y su línea `Comprobaciones:`).
   - **Comprobación de `concept-tester`:** Revisa la documentación cambiada contra los escenarios y anota la documentación desfasada en sus observaciones. Si pasa con observaciones, `concept-developer` las corrige una sola vez, `concept-tester` revisa solo lo cambiado, como en el paso 3.5 del cierre del bloque, y la ronda se cierra entonces. No hay otro cierre: sigue con `issue-spec trace N`, el estado `Implementada` y el commit final, como en el paso 3.
3. **Cierre solo con documentación desfasada:** Con la comprobación de `code-tester`, si su reporte anota documentación desfasada, haz una vez el cierre del bloque del ciclo completo (paso 3 de «Ciclo completo»), con la línea `Tasks:` vacía: la spec corta no tiene tasks de `concept-developer` ni de `concept-tester`. Si no la anota, no hay cierre, `concept-tester` ni observaciones. Después, comprueba con `issue-spec trace N`, cambia el estado a `Implementada` y sigue con el commit final.
4. **Si falla o crece:** Si la ronda falla o el cambio necesita más de tres ficheros, pasa al ciclo completo: `concept-developer` (ronda 0, con las comprobaciones fallidas) sustituye la spec corta por la completa. La ronda gastada cuenta.

## Consultas legales

Cuando el reporte de `concept-developer` o de `concept-tester` trae «Consultas legales» (no gasta ronda):

1. Lanza un `legal-advisor` nuevo, una sola vez, con el bloque fijo del encargo (`Task: -`) y todas las consultas del reporte. Publica las respuestas en un comentario de la issue.
2. Si devuelve huecos, pregúntalos a la persona en una tanda, cada uno con su respuesta recomendada si la hay.
3. Lanza `concept-developer` con la ronda actual (`0` si viene de la spec), las respuestas de `legal-advisor` y las de la persona. Escribe los requisitos en la spec con `(CL-NN; artículo)` y, si la ronda es 1 o más, añade la task que los recoge. Si las respuestas llegan durante el cierre, inclúyelas en la única llamada de corrección de observaciones; si esa llamada ya se gastó, anótalas para la ronda siguiente sin repetir el cierre. Si era la ronda 7, el ciclo falla como cualquier ronda 7 con tasks pendientes.
4. Los ids `CL-NN` no se repiten en la issue: el encargo de `concept-developer` y de `concept-tester` lleva el primer id libre, que empieza en `CL-01`.

## Otra pasada y recuperación de rastro

- **Otra pasada:** Solo si la última pasada terminó `Fallida` y la persona lo confirma en este chat («otra pasada», «sí, otra»). `concept-developer` actualiza la spec y el plan con el informe y el ciclo vuelve a la ronda 1 (con `--revision` si era una revisión).
- **Rastro (`issue-spec trace N` sale con 7):** Si una ronda o un cierre cumplió esas tasks con veredicto de pasa, publica el comentario que falta (`<!-- Ronda N -->` o `<!-- Cierre -->` con su línea `Tasks:`) y repite `trace`. Si alguna no se cumplió así, para y pregunta a la persona.

## Lote

Crea de una vez las issues de un plan y prepara para trabajar en paralelo las que no esperan a otra, cada una en su worktree y en su chat. Solo en team mode: con `Mode: simple`, para y di que el lote necesita team mode, porque simple mode lleva una tarea cada vez. Este chat crea issues, worktrees y pull requests, y no ejecuta ningún ciclo.

1. **Reparto:** Lee el plan que da la persona, en un fichero o en el mensaje, y repártelo en issues que se revisan por separado, cada una con problema, resultado esperado, alcance, comprobación, tipo y los ficheros que toca. Si falta alguno de esos datos o hay contradicciones, usa `help-me-to-think` una sola vez para todo el lote. Una issue depende de otra si necesita su código o toca sus mismos ficheros: así dos ramas en paralelo no cambian lo mismo.
2. **Confirmación:** Enseña la lista en una tabla (título, tipo, ficheros y de qué issue depende) y créalas solo cuando la persona la confirme.
3. **Issues:** `manage-issue` para cada una, en el orden de la lista, con la dependencia antes que la issue que depende de ella. La que depende lleva al final del cuerpo la línea `Depende de: #N`.
4. **Worktrees:** `pull-changes` una vez. Para cada issue sin dependencias pendientes, `manage-branch` con número, tipo, descripción y `--worktree`. Dentro del worktree (`cd` a la ruta de su línea `Worktree:`), lanza la orden de su línea `Dependencias:` si la trae y los pasos 5 a 8 de «Dejarla escrita»: commit vacío, push, pull request en draft y enlace. Si un paso falla, para en esa issue, di cuál y sigue con las demás.
5. **Respuesta:** Una tabla con cada issue preparada, la URL de su pull request, la ruta de su worktree y la orden para abrir el agente allí y decir «continúa #N». En Claude Code, `cd RUTA && claude "/delivery-workflow continúa #N"`; en Codex, `cd RUTA && codex '$delivery-workflow continúa #N'`; en opencode y Cursor, abre la carpeta del worktree y escribe `/delivery-workflow continúa #N`. Después, las issues que esperan, con su dependencia. Di que cada chat lleva su issue hasta la pull request, y que «abre el worktree de #N» prepara una issue que esperaba cuando su dependencia esté fusionada.
6. **Issues que esperan:** Cuando la persona dice que la pull request de la dependencia está fusionada y pide «abre el worktree de #N», repite el paso 4 para esa issue: `pull-changes` primero, para que la rama salga de la base con la dependencia. La pull request lleva el título de la issue: si no está en este chat, pídelo.
