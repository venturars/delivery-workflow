# Delivery workflow

El paquete lleva una tarea desde que se piensa hasta que se pide su revisión: la deja escrita, abre su rama y su pull request, la especifica, la implementa y la comprueba por rondas.

## Momentos

**Momento**:
Cada punto del trabajo en el que el orquestador interviene. Hay nueve: pensar la tarea, dejarla escrita, lote, continuar una issue, guardar un trozo, que la revisen, revisar una pull request, cambios pedidos y otra pasada.
_Evitar_: paso, fase, etapa

**Pensar la tarea**:
Momento en que una entrevista afila la idea hasta que se puede dejar escrita.

**Dejarla escrita**:
Momento en que la tarea queda como issue. Arranca todo lo demás sin esperar: la rama, la pull request en draft y el ciclo. En simple mode no hay rama nueva y la pull request no queda en draft.

**Continuar una issue**:
Momento en que la persona dice «continúa #N» en un chat nuevo. El orquestador lee el estado de la issue (Estado, casillas y último comentario de ronda o de cierre) y sigue desde la primera task sin marcar.
_Evitar_: reanudar (en el chat), resume

**Lote**:
Momento en que el orquestador crea de una vez las issues de un plan y prepara en un worktree, con su rama y su pull request en draft, cada una que no depende de otra sin fusionar. Cada issue sigue en el chat de su worktree con «continúa #N». Solo en team mode.
_Evitar_: batch, épica

**Sesión**:
Un chat del orquestador. Lleva una sola issue: la siguiente va en otro chat. El chat de un lote crea varias issues, pero no ejecuta ningún ciclo. Phoenix agrupa en una traza todo lo que pasa en una sesión.
_Evitar_: conversación (para el chat del orquestador)

**Guardar un trozo**:
Momento en que una parte del trabajo queda en un commit y en el remoto, a petición de la persona.

**Que la revisen**:
Momento en que la pull request recibe revisores y sale de draft.

**Revisar una pull request**:
Momento en que la persona pide que el agente revise el contenido de una pull request. La skill [`review-pr`](.apm/skills/review-pr/SKILL.md) mira los checks, lanza a los revisores y al juez, explica cada problema y la persona decide. Pedir revisión a otras personas es «que la revisen».
_Evitar_: code review, revisión automática

**Cambios pedidos**:
Momento en que la pull request abierta tiene `CHANGES_REQUESTED`. En GitLab basta un hilo sin resolver de alguien distinto del autor. En simple mode es cuando la persona los pide en el chat. Spec, plan y tasks van en un comentario de la issue y se repite el ciclo.

**Revisión** (comentario):
El comentario de la issue que empieza por `<!-- Revisión N -->` y lleva las plantillas de spec, plan y tasks de lo que pidió la persona revisora.

**Cuenta aceptada**:
La cuenta cuyo texto `issue-spec` entrega a los agentes desde la revisión. Cuáles son lo dice la skill [`issue-spec`](.apm/skills/issue-spec/SKILL.md).

**Revisor**:
Cada uno de los dos subagentes, `pr-reviewer` y `pr-second-reviewer`, que revisan una pull request con modelos distintos. La persona a la que se pide revisión en el forge no es este revisor.

**Juez**:
El subagente `pr-judge`, que contrasta lo que encuentran los dos revisores con el código y entrega el resultado.
_Evitar_: árbitro, tercer revisor

**Rechazo**:
El comentario que `/review-pr` publica con un check en rojo. Empieza por `## Revisión rechazada: checks en rojo` y nombra el commit.

**Advertencia**:
El comentario `## Advertencia de revisión` sobre un punto que se queda sin cambiar. No cuenta como cambio pedido.

**Otra pasada**:
Momento en que la persona confirma que el ciclo vuelve a empezar después de que falle la séptima ronda o su cierre.

**Solo git**:
La forma de dejar la tarea escrita que para con la pull request enlazada, sin ciclo, para trabajar a mano. La pull request queda en draft, salvo en simple mode.

## Modos

**Modo**:
La forma de trabajo de todo el proyecto, que `check-status` lee de `.delivery-workflow.yml` en `origin/staging`: team o simple.

**Team mode**:
El modo por defecto. Cada tarea tiene su rama de trabajo y su pull request, en draft hasta que sale a revisión.
_Evitar_: team mode

**Simple mode**:
Una persona sola trabaja en `staging`, una tarea cada vez, y lleva cada una a la rama por defecto con una pull request que fusiona ella.
_Evitar_: modo simple, modo solo, modo individual, modo unipersonal

## Forge

**Forge**:
El servicio donde viven las issues y las pull requests del proyecto: GitHub o GitLab.
_Evitar_: proveedor, plataforma

**Merge request**:
El nombre que GitLab da a la pull request. El flujo dice pull request para los dos forges.

## Tarea

**Tarea**:
Lo que se quiere hacer, desde la idea hasta la revisión. Tiene una issue, una pull request y, en team mode, una rama de trabajo.
_Evitar_: ticket, historia

**Tipo**:
La clase de la tarea: `feat`, `fix`, `docs`, `refactor`, `test`, `chore` o `knowledge`. Decide la plantilla, la etiqueta y el nombre de la rama. Los commits usan el mismo o uno que describa mejor el trozo, como `ci` o `perf`.
_Evitar_: categoría

**Etiqueta**:
La marca del forge que lleva el nombre exacto del tipo, en la issue y en la pull request.
_Evitar_: label (en español), tag

**Spec**:
La sección de la issue que dice qué tiene que hacer el cambio y cómo se comprueba, sin decir cómo se construye.
_Evitar_: especificación (como fichero), requisitos

**Plan**:
La sección de la issue que dice cómo se construye el cambio y qué tests lo comprueban.
_Evitar_: diseño

**Tasks**:
La sección de la issue con la lista de pasos del cambio, cada uno marcado cuando se cumple.
_Evitar_: tareas (se confunde con la tarea), checklist

**Hueco**:
Un dato que la spec necesita y que el proyecto no responde. Para el ciclo hasta que la persona lo contesta.
_Evitar_: duda, TODO

**Consulta legal**:
Una duda de protección de datos que la guía `data-protection-guideline` no resuelve. La devuelven `concept-developer` o `concept-tester` con un id `CL-NN`, la responde `legal-advisor` en un comentario de la issue con su fuente, y lo que decide entra en la spec como requisito. Si no tiene respuesta, pasa a ser un hueco. No gasta ronda.
_Evitar_: consulta jurídica, dictamen

## Ciclo

**Ciclo**:
La sucesión de rondas y cierres que convierte la spec en código comprobado. Lo abre `concept-developer` y termina cuando un cierre pasa sin tasks pendientes o falla la séptima ronda o su cierre.
_Evitar_: bucle, pipeline

**Ciclo lite**:
El ciclo de una tarea de cualquier tipo que toca como mucho tres ficheros nombrados en la issue, sin datos personales, dependencias nuevas, decisiones de arquitectura ni cambios del contrato o del comportamiento observable de algo que se usa fuera de su módulo: una spec corta que escribe el orquestador, una ronda y un test. Solo hace el cierre del bloque si `code-tester` anota documentación desfasada. Un cambio pedido en una pull request que cabe en esos límites también va por él, con `--revision`. Si falla o el cambio crece, pasa al ciclo completo.
_Evitar_: ciclo rápido, modo ligero

**Ronda**:
Una vuelta del ciclo: una task de código. `code-tester` entra en la ronda de la última y prueba todas juntas. Hay siete como máximo.
_Evitar_: iteración, intento

**Pasada**:
Un ciclo completo de hasta siete rondas. Una pasada nueva solo empieza con la confirmación de la persona.
_Evitar_: ejecución, run

**Bloque**:
Las tasks de código de la issue, que se comprueban juntas contra la documentación.

**Cierre del bloque**:
Lo que sigue a la última task de código: `concept-developer` actualiza la documentación pendiente y `concept-tester` comprueba el bloque. Las observaciones de documentación y de redacción se corrigen y se vuelven a comprobar una vez. No gasta ronda.

**Reporte**:
Lo que deja cada agente del ciclo al terminar su llamada: un comentario de la issue que empieza por `<!-- Reporte <agente> -->`, con sus listas una por línea. Al chat solo vuelven el veredicto, los hallazgos con `fichero:línea` y el enlace a ese comentario. No cuenta como comentario de ronda.

**Veredicto**:
Lo que concluye un tester: pasa o falla, con las comprobaciones que fallaron. `concept-tester` puede concluir que pasa con observaciones.
_Evitar_: resultado

**Observación**:
Un hallazgo de `concept-tester` que no bloquea: de documentación (un desajuste menor que no engaña a quien lee) o de redacción (`say-it-straight`).
_Evitar_: aviso, nota

## Piezas

**Orquestador**:
La pieza que reconoce el momento y llama a quien toca. Lanza los scripts de las skills de git y forge, sin subagentes. No escribe código ni la spec, salvo la spec corta del ciclo lite.
_Evitar_: agente principal, coordinador

**Hook de reglas**:
El hook que rechaza la llamada que rompe una regla del flujo (force push, `git add -A`, merge, lectura del `.env`…) y dice qué hacer en su lugar. En Claude Code, Cursor y Codex lo registra `apm install`; en opencode es un plugin que instala `/setup-rules-guard`. Todas las herramientas usan las mismas reglas, aunque no todas comprueban cada una. No guarda estado ni corta la sesión. El ciclo lo necesita: `check-status` dice en `Reglas:` si está activo en la herramienta en la que se trabaja, y el orquestador no crea la issue ni lanza un subagente hasta que lo esté.
_Evitar_: guardia, cycle-guard

**Trozo**:
Un conjunto pequeño de ficheros nombrados que se guarda en un solo commit.
_Evitar_: cambio, parte, chunk

**Hooks de git**:
Los cuatro hooks que instala `install-git-hooks.sh` de `commit-changes`: `commit-msg` y `pre-commit` comprueban el mensaje de cada commit y rechazan un `.env` preparado, lo cree el agente, la persona o cualquier herramienta; `post-commit` y `post-merge` reindexan en segundo plano la documentación del proyecto en el RAG local, si lo hay, sin bloquear nunca. `check-status` dice si están `instalados`, si `faltan`, si están `desactualizados` o si hay `otro gestor`.
_Evitar_: git hooks, ganchos

**Rama base**:
La rama de la que salen las ramas de trabajo y contra la que se abren las pull requests.
_Evitar_: staging (cuando se habla en general), rama principal

**Rama por defecto**:
La rama que el repositorio tiene como predeterminada en el forge. Fusionar en ella una pull request con `Closes #N` cierra la issue. Puede ser la rama base u otra.
_Evitar_: rama principal

**Rama de trabajo**:
La rama `número-tipo-descripcion` de una issue.
_Evitar_: feature branch

**Worktree**:
Otra carpeta de trabajo del mismo repositorio, con su propia rama. El lote crea una por issue, por defecto `../<repositorio>-<N>`, con los agentes y las skills de la copia principal.
_Evitar_: clon, copia

**Commit vacío**:
El primer commit de una tarea, `chore: open #N`, que permite abrir la pull request antes de tener cambios.
_Evitar_: commit inicial

**Entrevista**:
La conversación con la que se piensa la tarea, en tandas de preguntas con respuesta recomendada. Hay dos: con el repositorio y libre. En la del repositorio, las lecturas de código, documentación e issues las hace el subagente `repo-reader`, y el orquestador pregunta con su resumen.
_Evitar_: grill

**Tanda**:
El grupo de preguntas que una entrevista hace de una vez antes de esperar las respuestas.
_Evitar_: ronda (es del ciclo)

**Documentos que mandan**:
Los ficheros de documentación del proyecto que el cambio tiene que obedecer y contra los que se compara el código.
_Evitar_: referencias, fuentes

**Mapa de capas**:
El fichero `docs/ARCHITECTURE.md` del proyecto, que dice dónde va cada capa y qué reglas de fronteras comprueba.

**Verificación de fronteras**:
La comprobación automática de que los imports respetan las capas del mapa. La herramienta y el comando los elige cada proyecto y se anotan en `docs/ARCHITECTURE.md`.

**Mapa del repo**:
La página `.repo-map/index.html` que la skill `repo-map` escribe a petición de la persona: flujos, ficheros, capas, glosario y quiz del repositorio, con cada afirmación anclada a un `fichero:línea` validado. No es el mapa de capas: ese es documentación del proyecto. Ningún momento del flujo lo requiere.
_Evitar_: map, documentación generada

**Ficha**:
La página `.repo-map/change.html` que la skill `repo-map` escribe sobre un cambio o una pull request: qué toca, cómo se conecta con el resto, qué puede afectar y qué conviene comprobar. La pide la persona; ningún momento del flujo la requiere ni la espera.
_Evitar_: reporte (ya existe en el ciclo), resumen del cambio

**Say it straight**:
Skill del paquete que fija la prosa en español de issues, spec, PRs y docs: declarativa, sin relleno defensivo. No rige commits ni el chat del orquestador. **Fuera de esto** en una issue es alcance, no disclaimer.
_Evitar_: prose, copywriting

## Modelos

**Nivel**:
Grado de exigencia de la tarea de un agente: pesado, estándar o ligero. Cada herramienta determina qué modelo, entre los disponibles, corresponde a cada nivel.
