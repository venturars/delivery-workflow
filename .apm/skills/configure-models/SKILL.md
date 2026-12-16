---
name: configure-models
description: "Elige el modelo de cada agente según la suscripción y lo escribe en sus ficheros. Úsala tras `apm install` o `apm update`, o al cambiar el modelo de un agente."
---

### Herramienta: CONFIGURE_MODELS

- **Descripción**: Úsala para elegir, con la persona, el modelo de cada agente (`concept-developer`, `code-developer`, …). Sin esta configuración los agentes usan el modelo del chat y nada falla. Funciona en la herramienta donde instalaste el paquete con APM. En opencode, además, quita el campo `skills:` de los agentes del paquete.
- **Comando de Terminal**: `node "<carpeta de esta skill>/scripts/configure-models.mjs" ORDEN [OPCIONES]`, desde la raíz del repositorio git.

La carpeta de esta skill es la que contiene este `SKILL.md`. Rutas por herramienta: `delivery-workflow/references/tool-paths.md`.

#### Especificación de Argumentos

1. **Orden** _(Opcional; sin orden, `detect`)_: si la persona no da ninguna, lanza `detect` y no le preguntes cuál quiere.
   - `detect`: lee los modelos y devuelve, por herramienta, la propuesta de cada agente (modelo, esfuerzo, nivel, motivo y si viene de lo guardado). No escribe nada.
   - `apply`: escribe el modelo y su esfuerzo en cada agente y guarda la elección del modelo. Sin `--set` usa lo guardado o, si no hay nada, la propuesta.
   - `reset`: quita el modelo y el esfuerzo de todos los agentes y borra lo guardado.
   - `review-models`: con `--target`, dice qué modelo llevan `pr-reviewer`, `pr-second-reviewer` y `pr-judge` y si los dos que revisan usan modelos distintos (`distinct` y `reason`). No escribe nada. La usa la skill `review-pr`.
2. **`--set agente=modelo`** _(Opcional, repetible)_: el modelo de ese agente. `inherit` quita el modelo (el agente usa el del chat). Exige `--target` si hay más de una herramienta: cada herramienta nombra sus modelos a su manera.
3. **`--yes` / `-y`** _(Opcional)_: acepta la propuesta sin preguntar.
4. **`--target opencode|cursor|claude|codex`** _(Opcional)_: una sola herramienta. Por defecto, todas las que tengan carpeta de agentes.
5. **`--models id1,id2,...`** _(Opcional)_: la lista de modelos de la herramienta, para cuando el script no puede leerla (por ejemplo, `cursor-agent` no está instalado). Sustituye a la detección y el script propone por nivel igual que si la hubiera leído. Exige `--target` si hay más de una herramienta. Úsala en `detect` y repítela en `apply`. En opencode los ids van como `proveedor/modelo`.
6. **`--provider nombre`** _(Opcional, solo opencode)_: el proveedor del que salen las propuestas. Se guarda con las elecciones, también cuando ningún agente lleva modelo. Un proveedor que no está en la lista es un error que nombra los disponibles.
7. **`--basis BASE --source URL`** _(Opcional, solo `apply`)_: declara la base de transferencia del proveedor (RGPD cap. V) y la fuente que lo dice. Las bases son las claves de `transfer.bases` que devuelve `detect`. Exige `--target` si hay más de una herramienta y, en opencode, `--provider`. Se guarda con la fecha, junto a las elecciones, y `reset` no la borra. Con `ninguna` no se aplica ningún modelo de ese proveedor.

#### Base de transferencia del proveedor

Cada agente manda texto del proyecto, que puede llevar datos personales, al **proveedor** del modelo: la empresa en cuyos servidores se ejecuta, no quien lo fabricó. El RGPD (cap. V) dice a dónde pueden ir esos datos. La base se declara por proveedor: en opencode es el prefijo del modelo (`proveedor/modelo`); en Claude Code, Codex y Cursor, la empresa de la herramienta. `detect` devuelve `transfer`: el `provider`, su `record` (`null` si no está declarada), las `bases` posibles y las `declared`.

Si `transfer.record` es `null`, o la persona cambia de proveedor, antes de aplicar. La búsqueda la haces tú, no la persona: ella no aporta datos, solo confirma lo que encuentres.

1. **Averigua dónde procesa los datos.** Usa solo documentación oficial del proveedor: su contrato de tratamiento de datos, su política de privacidad o su lista de subencargados. En opencode Zen, también el ajuste de región de opencode. Apunta la URL.
2. **Lee la regla con el MCP `eur-lex`:** el capítulo V del RGPD (`32016R0679`, artículos 44 a 49) con `eurlex_get_document` y `select`. Las decisiones de adecuación se leen en el momento, no de memoria: `eurlex_get_relations` sobre `32016R0679` con `relation_types: ["basis_for"]` y `related_sectors: ["3"]`, y te quedas con las que hablan de «adequate protection». Haz lo mismo con la Directiva 95/46 (`31995L0046`): sus decisiones siguen valiendo (art. 45.9). Comprueba `in_force`, no `is_superseded`. Las cláusulas contractuales tipo son la Decisión 2021/914 (`32021D0914`).
3. **EE. UU.:** la decisión de adecuación (`32023D1795`) cubre solo a las organizaciones de la lista del Marco de Privacidad de Datos. Esa lista no está en EUR-Lex: busca al proveedor en dataprivacyframework.gov/list con tus herramientas web. Si no puedes leerla, no des por buena la certificación: deja la base sin declarar y dilo.
4. **Propón una base** de `transfer.bases` con la URL de la fuente que la respalda y pide a la persona solo una confirmación (sí o no). Guárdala con `apply --basis BASE --source URL` (en opencode, con `--provider`).
5. **`ninguna`:** el script no aplica modelos de ese proveedor. Propón otro proveedor; decide la persona.

Sin base declarada, el script no aplica ningún modelo de ese proveedor: `notes` dice «Falta la base de transferencia» y `check-status` lo lista. No inventes la base si no la encuentras: déjala sin declarar, dilo y no apliques modelos de ese proveedor.

Límites que debes decir:

- EUR-Lex solo tiene derecho de la UE. No dice dónde procesa un proveedor ni si está en la lista del Marco.
- La base la propone el agente con su fuente y la confirma la persona; el script no la verifica.
- El resultado es orientativo y no certifica cumplimiento. El rol en el tratamiento y la evaluación de impacto los decide la persona responsable.
- Sin el MCP (necesita Node 24 o superior), di que no pudiste leer la regla y no propongas base.
- Esta base es la de la ley. opencode aplica su propia regla de región y puede rechazar un modelo que la ley permite: el error de opencode es el que manda al arrancar el agente.

#### Niveles y regla general

Un solo criterio por nombre vale para las cuatro herramientas (opencode, Cursor, Claude Code y Codex). Está en `classify` de `assets/agent-profiles.json`; el script no tiene reglas por herramienta para clasificar por nivel. La distinción de familias de la segunda opinión en Cursor sí usa el nombre de la herramienta.

- **Ligero**: el nombre trae una señal de velocidad (`flash`, `mini`, `haiku`, `lite`, `nano` o `fast`) o termina en `low`. El token se compara entero: `gemini` no lleva `mini`.
- **Capacidad** (pesado, estándar y segunda opinión): el nombre trae una versión, o es un alias de la herramienta (`opus` y `sonnet` en Claude Code; `haiku` cae en ligero por su señal), y no trae señal de velocidad ni un uso que no sea chat (incrustación, audio, imagen, moderación). Un nombre de uso que no es chat no entra en ningún nivel de capacidad, aunque traiga versión.
- Las versiones se comparan sin la fecha ni los parámetros entre corchetes: dos versiones del mismo modelo no son dos modelos.

Dentro de un nivel:

- Entre variantes del mismo modelo gana la de esfuerzo o velocidad más baja: `fast` y `low`, luego `medium`, luego sin sufijo, y `high`, `xhigh` y `max` al final.
- Entre modelos de capacidad gana la versión más alta.
- El pesado se elige primero. El estándar es el siguiente modelo de capacidad de otra base; si no hay, el mismo que el pesado.
- Con empate, vale el orden en que la herramienta lista los modelos.

#### Modelos excluidos

La clave global `excluded` de `assets/agent-profiles.json` lista los modelos que la persona no quiere: ids exactos y, en opencode, `proveedor/*`. Llega vacía. Un modelo excluido no se propone ni se aplica en ningún nivel, ni como revisor ni como orquestador, aunque su proveedor tenga base declarada.

- `--set` con un modelo excluido falla y la salida dice por qué.
- Un modelo excluido que estaba guardado se sustituye por la propuesta en el siguiente `apply`, y la salida lo dice.
- Para trabajar solo con modelos locales, excluye los proveedores remotos: en opencode, con `proveedor/*` (aquí el proveedor es el prefijo del modelo); en Cursor, Claude Code y Codex, solo con ids exactos. Un proveedor local entra por la misma regla que uno remoto y necesita base declarada; no tiene prioridad.
- Se espera que `apm install` y `apm update` repongan el perfil: vuelve a editar la clave tras cada actualización. Es el comportamiento esperado; no se ha comprobado en este cambio.

#### Modelo sin encaje

Un modelo detectado que no entra en ningún nivel no se propone, y `notes` lo nombra con «no encaja en ningún nivel». Si un nivel queda sin candidatos, `notes` nombra el nivel: sus agentes heredan el del chat. Esto nunca falla. Si la lista llega vacía o la detección falla, todos los agentes heredan el del chat y las notas lo dicen.

#### Esfuerzo de razonamiento

Un modelo grande con el esfuerzo más alto es el más lento y el que más tokens gasta, y los proveedores lo desaconsejan como punto de partida. Por eso cada nivel de agente lleva un esfuerzo en `efforts.levels` de `agent-profiles.json`, la única fuente, y nunca `xhigh` ni `max` por defecto. Para cambiarlo, edita ese archivo.

- `detect` devuelve en cada agente `effort` y `effortWhy` (el motivo), y por herramienta `effort`: `{ supported: true, key }` si el archivo del agente lo acepta o `{ supported: false, reason }` si no.
- `apply` lo escribe junto al modelo: `effort:` en Claude Code y `model_reasoning_effort` en Codex. Un agente sin modelo (hereda el del chat) no lleva esfuerzo. El esfuerzo no se guarda: sale siempre del perfil, así que un cambio en `agent-profiles.json` llega en el siguiente `apply`.
- opencode y Cursor no lo aceptan en el archivo del agente y `notes` lo dice. El esfuerzo de esas herramientas queda con el criterio de modelo: no lo inventes.
- Bajar el esfuerzo reduce el razonamiento, no la longitud de la respuesta visible en Opus 5 y Fable 5.2.
- Ninguna documentación dice qué pasa con un nivel que el modelo no admite. Claude Code acepta sin error un valor inventado, así que no esperes un aviso: si el agente falla o el esfuerzo no parece aplicarse, revisa el nivel en `agent-profiles.json`.

#### Revisión de pull requests

`pr-second-reviewer` recibe un proveedor distinto del de `pr-reviewer`. Si la herramienta no ofrece otro proveedor que encaje, recibe otro modelo de la misma herramienta, distinto del de `pr-reviewer`. En Cursor ese otro modelo es de **familia** distinta (`composer`, `grok`, `claude`, `gpt`), no solo otro nivel de Claude. Si no queda ninguno distinto, queda sin modelo.

- Cuando usa otro modelo del mismo proveedor, `notes` lo dice y avisa: la revisión doble no cambia de proveedor. Enséñalo.
- Si la persona deja los dos iguales o sin modelo, las `notes` lo dicen: enséñalo. No es un error: `review-pr` pregunta antes de revisar con uno solo.

#### Orquestador

`delivery-workflow` usa el nivel ligero en las cuatro herramientas. Es una recomendación en todas, y se escribe en la skill solo donde la herramienta lo admite (Claude Code, `where: "skill"`). En las demás (`where: "chat"`) la persona lo elige en el chat de `/delivery-workflow`: díselo así. Si la skill no lleva modelo, hereda el del chat, como hoy.

#### opencode

- **Modelos**: salen de `opencode models`, lanzado en la raíz del proyecto, como `proveedor/modelo`. Si `opencode` no está en el PATH, en macOS se usa el comando que trae la app de escritorio (`OpenCode.app`).
- **Varios proveedores**: la salida trae `providers` y, mientras no haya uno elegido, las propuestas van vacías. Pregunta a la persona cuál usa y repite `detect` y `apply` con `--provider`. La lista incluye los modelos gratuitos del proveedor `opencode` aunque no tenga credenciales, así que no elijas por ella.
- **`skills:`**: `apply` lo quita de los 12 agentes del paquete en `.opencode/agents/`, haya o no modelos que escribir. opencode no precarga esas skills y envía el campo al proveedor del modelo en las peticiones `openai-compatible`; cada agente carga las skills que su texto nombra. Tras `apply`, `check-status` dice «configurado» aunque ningún agente lleve modelo. `apm install` y `apm update` reponen el campo: hay que repetir `apply`, y `check-status` lo avisa. `reset` no lo repone.

#### Claude Code

- **`disallowedTools:`**: `apply` lo escribe en `.claude/agents/` en los cuatro agentes del ciclo (`concept-developer`, `code-developer`, `code-tester` y `concept-tester`), haya o no modelos que escribir. Bloquea las herramientas integradas que esos agentes no usan, para que Claude Code no cargue sus esquemas en cada llamada. Las candidatas están en `tools.claude.disallowedTools` de `assets/agent-profiles.json`. En cada `apply`, de las candidatas se quitan las que nombra el cuerpo del agente o el `SKILL.md` de una skill que precarga: la palabra entera y sin «:» detrás, así que `Task: TASK-01` no cuenta. Si no queda ninguna, no se escribe la línea. `NotebookEdit` no es candidata: un proyecto con notebooks de Jupyter puede necesitarla. No va en `.apm/agents/` porque opencode envía al proveedor los campos del frontmatter que no conoce, como pasa con `skills:`. En opencode, Cursor y Codex no se escribe. `apm install` y `apm update` quitan la línea: hay que repetir `apply`, y `check-status` lo avisa. `reset` la quita.

#### Reglas de Invocación Críticas

- **Sin orden**: es `detect`. No preguntes qué orden quiere: lanza `detect` y sigue «Sin `--yes`», que enseña la tabla y pregunta una vez si acepta la propuesta.
- **Tú hablas, el script no**: El script nunca pregunta. Las preguntas las haces tú y le pasas la respuesta con `--set`.
- **Con `--yes`**: Lanza `detect` y después `apply --yes` sin `--set`, sin preguntar nada. Muestra la tabla final. Si opencode tiene varios proveedores y ninguno guardado, sus agentes heredan el modelo del chat: dilo con las `notes`. Si falta la base de transferencia del proveedor, dilo también y no la inventes.
- **Sin `--yes`**:
  1. Lanza `detect`. Si falla porque no hay carpeta de agentes, dile a la persona que ejecute `apm install`. Si opencode trae varios `providers` y `provider` es `null`, pregunta cuál usa y repite `detect` con `--provider`. Si `transfer.record` es `null`, resuelve antes la base del proveedor (sección «Base de transferencia del proveedor»).
  2. Muestra una tabla por herramienta con las columnas agente, modelo (`heredar` si es `null`), esfuerzo (`—` si es `null`) y motivo (el del nivel y, si hay esfuerzo, el suyo). Si la salida trae `skills`, añade una última fila «orquestador» con su modelo, esfuerzo y motivo: es el modelo del chat de `/delivery-workflow`. Con `where: "chat"` la herramienta no lo acepta en un fichero: di que es una recomendación y que la persona lo elige en el chat. Debajo, las `notes`. Si la detección es `unknown`, di el motivo, que ningún agente tiene modelo propuesto y que la persona puede escribir uno a mano.
  3. Pregunta **una vez**: «¿Los aceptas? [Enter = sí | nombre del agente o «orquestador» para cambiarlo]». Si hay `saved`, di que son los modelos guardados.
  4. Si responde con el nombre de un agente, pregunta su modelo. Enséñale los de la lista detectada y acepta cualquier otro escrito a mano; Enter = `inherit`. Si responde «orquestador», igual: `inherit` deja el chat con el modelo que elija la persona. Repite la pregunta hasta que acepte.
  5. Lanza `apply` con un `--set` por cada cambio; el del orquestador es `--set delivery-workflow=MODELO` o `=inherit`. Si hay varias herramientas, un `apply --target T` por cada una, con solo sus cambios, y las que no cambian con un `apply` sin `--set`. Muestra la tabla final con lo que devuelve el script.
- **Si la detección es `unknown`** (por ejemplo, falta `cursor-agent`): no dejes todos los agentes en «heredar» ni calcules la propuesta a mano. Si tu propia sesión conoce los modelos que admite la herramienta para subagentes, pásalos con `--target T --models id1,id2,...` en `detect` y repite la misma lista en `apply`; la propuesta y las `notes` salen igual que con una lista leída. Usa solo ids que tu sesión liste de verdad; si no tienes una lista fiable, pídesela a la persona o déjalos heredar. Los modelos salen de una lista real.
- **Un modelo escrito a mano**: Avisa de que si la herramienta no lo reconoce, Cursor usará el modelo del chat sin decir nada, y Claude Code y opencode darán un error al llamar al agente. El script ya añade este aviso en `notes` si el modelo no está en la lista.
- **Después de `apm install` o `apm update`**: Instalar borra las líneas `model`. Si ya hay elecciones guardadas, `apply` sin argumentos las vuelve a poner sin preguntar nada. Dilo así a la persona. Para automatizarlo en el `apm.yml` del proyecto, remite a `/setup-auto-configure-models`.
- **Procesamiento de respuestas**: El script escribe JSON. `result` vale `cambiado`, `igual` o `ausente` (falta el archivo: pide `apm install`). Si el código de salida no es 0, lee el error y comunícalo. Usa solo los modelos y resultados que devuelve el script.
