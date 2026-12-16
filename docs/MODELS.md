# Modelos de los agentes

Cada agente puede ejecutarse con un modelo distinto: uno de mayor capacidad para el que redacta la especificación y uno ligero para el que lanza un script. Como cada persona dispone de una suscripción diferente, el paquete no incluye el modelo: se elige con `/configure-models` ([cómo llamar a una skill](../README.md#uso)). Elegir modelo es opcional. En opencode hay que ejecutarlo antes de usar el flujo, porque además quita `skills:` de los agentes ([opencode](#después-de-apm-install-o-apm-update)).

Funciona con los agentes compatibles que tengan carpeta de agentes en el proyecto.

## Cómo se usa

1. `apm install` (o `apm update`).
2. `/configure-models` (sin argumentos hace `detect`: no pregunta qué orden quieres): detecta los modelos disponibles, propone un modelo y un esfuerzo por agente indicando el motivo y solicita confirmación una sola vez: «¿Los aceptas? [Enter = sí | nombre del agente para cambiarlo]».
3. Para cambiar uno, indica el nombre del agente y el modelo (de la lista o escrito a mano). Enter equivale a no asignar modelo, de modo que el agente hereda el del chat.

Las elecciones se guardan en `.git/delivery-workflow-models.json`: son personales y git no las registra. Sin la skill, desde la raíz del proyecto (la carpeta es `.agents/skills` en opencode, Cursor y Codex, y `.claude/skills` en Claude Code):

```bash
node .agents/skills/configure-models/scripts/configure-models.mjs apply --set code-developer=NOMBRE   # inherit = sin modelo
node .agents/skills/configure-models/scripts/configure-models.mjs reset                                # elimina todo
```

## Niveles

Cada agente tiene asignado un nivel y cada herramienta selecciona, entre los modelos disponibles, el que corresponde. El nivel de cada modelo sale de su nombre con una regla general, la misma en las cuatro herramientas ([cómo se recomienda](#cómo-se-recomienda)). La configuración está en [agent-profiles.json](../.apm/skills/configure-models/assets/agent-profiles.json): para modificar el criterio, edita ese archivo (las señales del nombre van en `classify`, y los modelos que no se quieren en `excluded`, ver [modelos excluidos](#modelos-excluidos)).

| Agente | Nivel | Por qué |
|---|---|---|
| `concept-developer` | pesado | Redacta la especificación y el plan: un error se propaga a todas las rondas posteriores. |
| `legal-advisor` | pesado | Responde las consultas legales con su fuente: una respuesta mal leída acaba como requisito en la especificación. |
| `pr-reviewer`, `pr-judge` | pesado | Revisan la pull request y deciden el resultado: un fallo que no ven puede llegar a fusionarse. |
| `pr-second-reviewer` | segunda opinión | Revisa la misma pull request con un modelo distinto del de `pr-reviewer`, que ve otros fallos. |
| `code-developer`, `code-tester`, `concept-tester` | estándar | Escriben código y pruebas y comparan la documentación con el código: un modelo insuficiente puede dar aprobaciones erróneas. |
| `repo-reader` | estándar | Lee y filtra el repositorio para la entrevista: con un modelo ligero, el resumen puede dejar fuera lo que importa y la entrevista pregunta lo que el repositorio ya responde. |

Los agentes `manage-issue`, `manage-pr`, `manage-branch` y `manage-commit` ya no existen: el orquestador lanza esas skills directamente, sin subagente. Si tu `configure-models` guardó modelos para ellos, se ignoran.

## Esfuerzo de razonamiento

Un modelo grande con el esfuerzo más alto es el más lento y el que más tokens gasta. Los proveedores lo desaconsejan como punto de partida: Anthropic dice que `max` «runs slower and costs more than at `xhigh`, often for only a small gain» ([Effort](https://platform.claude.com/docs/en/build-with-claude/effort)), OpenAI deja `medium` por defecto y `xhigh` solo si tus evaluaciones lo justifican ([Reasoning models](https://developers.openai.com/api/docs/guides/reasoning.md)) y Google avisa de que `xhigh` «increases latency and token use and can cause overthinking» ([Gemini thinking](https://aistudio.google.com/docs/thinking?generate-content=true)).

Por eso cada nivel lleva un esfuerzo, y ninguno `xhigh` ni `max`. Está en `efforts.levels` de [agent-profiles.json](../.apm/skills/configure-models/assets/agent-profiles.json), la única fuente: para cambiarlo, edita ese archivo y repite `apply`.

| Nivel | Esfuerzo | Por qué |
|---|---|---|
| pesado | `medium` | Razonamiento medio por defecto: un fallo aquí se repite en todas las rondas. Si hace falta más, se sube en el perfil. |
| segunda opinión | `medium` | Basta para ver fallos que el primer revisor no ve, con otro modelo. |
| estándar | `low` | Escribir código y tests a partir de una spec clara no necesita razonar más. |
| ligero | `low` | Tareas acotadas: razonar más solo añade espera. |

| Herramienta | Esfuerzo en el archivo del agente |
|---|---|
| Claude Code | `effort:` ([Subagents](https://code.claude.com/docs/en/sub-agents)): `low`, `medium`, `high`, `xhigh` o `max`, según el modelo. |
| Codex | `model_reasoning_effort`, clave de primer nivel del `.toml` ([Subagents](https://developers.openai.com/codex/subagents)). |
| opencode | No se escribe: solo admite el esfuerzo como sufijo del modelo (`modelo#variante`) y acepta una variante que no existe sin avisar. |
| Cursor | No se escribe: el esfuerzo va en el nombre del modelo, no en un campo del agente. Elígelo con `--set`. |

- `detect` enseña el esfuerzo y su motivo de cada agente. `apply` lo escribe junto al modelo y `reset` lo quita. Un agente sin modelo (hereda el del chat) no lleva esfuerzo.
- El esfuerzo no se guarda en `.git/delivery-workflow-models.json`: sale siempre del perfil.
- Bajar el esfuerzo reduce el razonamiento, pero en Opus 5 y Fable 5.2 no acorta la respuesta visible ([Prompting Opus 5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5)).
- Ninguna de las dos documentaciones dice qué pasa con un nivel que el modelo no admite. Con Claude Code 2.1.332, `effort:` se acepta sin error aunque el valor esté inventado (`bogus`) o el modelo sea Haiku con `xhigh`, y la salida no deja ver si se aplicó: una errata en el perfil no avisa, y por eso un test comprueba que los niveles por defecto sean `low`, `medium` o `high`. Codex no se probó, porque no estaba instalado.

## A dónde van los datos: la base de transferencia

Cuando un agente trabaja, manda texto de tu proyecto (código, issues, a veces nombres o correos) a los servidores de una empresa, que lo procesa y devuelve la respuesta. Ese texto puede llevar datos personales, y el RGPD dice a dónde pueden viajar ([capítulo V](https://eur-lex.europa.eu/eli/reg/2016/679/oj), artículos 44 a 49; CELEX `32016R0679`).

Lo que importa es el **proveedor**, no el modelo: la empresa en cuyos servidores se ejecuta y que recibe el texto. La misma familia de modelos se puede usar a través de proveedores distintos, con bases distintas. En opencode el proveedor es el prefijo del modelo (`proveedor/modelo`). En Claude Code, Codex y Cursor es la empresa de la herramienta: los fabricantes de los modelos son sus subencargados, que ella publica.

### La regla

Los datos personales pueden ir:

1. a la UE/EEE, sin transferencia (art. 44);
2. a un país con decisión de adecuación de la Comisión (art. 45). En EE. UU., solo a organizaciones de la lista del Marco de Privacidad de Datos, que es la que nombra la decisión;
3. a otro sitio con cláusulas contractuales tipo (art. 46, Decisión de Ejecución 2021/914, CELEX `32021D0914`).

La lista de países con decisión no se copia aquí: la mantiene la Comisión y `/configure-models` la lee en EUR-Lex cuando hace falta (las relaciones `basis_for` del RGPD y las de la Directiva 95/46, CELEX `31995L0046`, cuyas decisiones siguen valiendo por el art. 45.9). El criterio no nombra países ni modelos.

### Cómo se aplica al elegir modelos

- La base se declara por proveedor, con `apply --basis BASE --source URL` (en opencode, con `--provider`). Las bases son `eee`, `adecuacion`, `clausulas` y `ninguna`: salen de los artículos de arriba y están en `transfers.bases` de [agent-profiles.json](../.apm/skills/configure-models/assets/agent-profiles.json), la única fuente. `--source` es la URL del documento del proveedor que dice dónde procesa los datos: su contrato de tratamiento, su política o su lista de subencargados.
- Se guarda con la fecha en `.git/delivery-workflow-models.json`, junto al proveedor. Si alguien pregunta «¿por qué usáis este modelo?», se enseña la ley, la fuente del proveedor y la fecha. `reset` quita los modelos y conserva las bases.
- `detect` devuelve `transfer`: el proveedor, su base (o `null`) y las bases posibles. Sin base, `notes` dice «Falta la base de transferencia», `check-status` lo lista y el script no aplica ningún modelo de ese proveedor: los agentes heredan el del chat hasta que se declare.
- Los modelos guardados de un proveedor sin base se conservan en el fichero, también los escritos a mano, y `apply --basis` los aplica. Mientras tanto, `check-status` da esos agentes por al día y pide declarar la base.
- Con `ninguna`, el script no propone ni aplica ningún modelo de ese proveedor, y `--set` con uno de ellos falla. Lo guardado de ese proveedor se sustituye. La skill propone otro proveedor y decide la persona.
- Un proveedor local (por ejemplo, `ollama/…` en opencode) entra por la misma regla que uno remoto y también necesita base. Sin prioridad sobre los remotos. Un runtime en tu equipo, que no envía datos a ningún tercero, no tiene transferencia: se declara `eee` (art. 44). Un runtime alojado por otra organización dentro del EEE se declara también con base `eee`, y `--source` apunta al contrato o a la documentación de tratamiento de esa organización. El contrato del art. 28.3 es requisito aparte, no una base: esa organización es encargada (art. 4.8 y 28.3). Antes de declarar `eee`, comprueba que no hay subencargados, acceso remoto ni telemetría fuera del EEE; si los hay, procede `clausulas` (art. 46) o `ninguna`. El paquete no guarda ninguna URL fija: `--source` lo aporta quien configura (CL-02; RGPD 4.8, 28.3, 44). El criterio de CL-02 se mantiene. Hay transferencia si el encargado del EEE usa subencargados, acceso remoto o almacenamiento fuera del EEE; entonces procede `clausulas` o `ninguna`. Un encargado del EEE sujeto a legislación de un tercer país exige valorar el art. 28 antes de declarar `eee` (CL-03; RGPD 4.8, 4.10, 28.3, 44, 46).

Nota de fuentes: se leyeron completas la guía de la AEPD «Garantías para las transferencias de datos personales a terceros países u organizaciones internacionales», modificación de 19/6/2026, y el EDPB 05/2021 versión 2.0, adoptada el 14/2/2023 (PDF oficial de 24 páginas). Queda sin leer la versión 1.0 de 2021.

Cuando el proveedor es nuevo o cambia, la skill busca ella misma dónde procesa los datos, lo cruza con la regla leída en EUR-Lex y propone la base con su fuente. La persona solo confirma. Si la skill no encuentra la fuente, no declara base y no se aplican modelos de ese proveedor.

## El modelo del orquestador

El orquestador no es un agente con fichero propio: es la sesión donde llamas a `/delivery-workflow`. Necesita un modelo rápido:

- No escribe código: lanza scripts, rellena plantillas y decide el paso siguiente.
- Cada paso relee el chat entero. En sesiones reales, un modelo lento tardaba 8–9 segundos por paso vacío frente a 4 de uno rápido, con el mismo contexto.
- Lo pesado (la spec, el código, la revisión) lo hacen los subagentes con su propio modelo.

**En Claude Code, `/configure-models` también fija el modelo del orquestador.** Lo propone en la misma tabla que los agentes, como fila «orquestador», y la persona lo acepta, lo cambia o lo deja en `heredar` (`--set delivery-workflow=MODELO|inherit`); lo que elige se guarda. Escribe `model` y `effort` en `.claude/skills/delivery-workflow/SKILL.md`, con el nivel y el esfuerzo de `skills` en [agent-profiles.json](../.apm/skills/configure-models/assets/agent-profiles.json): con la base de Anthropic declarada, la regla da `haiku` con esfuerzo `low`; sin base declarada, el orquestador no lleva modelo. Claude Code usa ese modelo en el turno que empieza con `/delivery-workflow` escrito por la persona; si Claude abre la skill por su cuenta, la sesión sigue con el modelo del chat. El esfuerzo vale para el turno en curso.

Un subagente sin modelo hereda el de la sesión, y la skill cambia el de la sesión. Por eso el orquestador solo lleva modelo cuando todos los agentes llevan el suyo: si uno hereda (sin modelos detectados, sin base de transferencia o con `--set agente=inherit`), `apply` quita el modelo de la skill y las notas lo dicen. `reset` también lo quita. Un `model` o `effort` escrito a mano en el frontmatter de esa skill se sustituye en cada `apply`, igual que en los agentes: para cambiarlo, edita `skills` en `agent-profiles.json`.

**En opencode, Cursor y Codex** `/configure-models` fija el modelo de los agentes y propone el del orquestador en la misma tabla, pero no lo escribe: elígelo tú en el chat.

## Dos modelos para revisar pull requests

La [revisión](REVIEW-PR.md) usa dos modelos distintos. Dos versiones de un mismo modelo, como `composer-2.5` y `composer-2.5-fast` o `gpt-5` y `gpt-5-high`, no cuentan como distintos. En **Cursor**, «distinto» es por **familia** (`composer`, `grok` —incluido `cursor-grok`—, `claude`, `gpt`): `opus` y `sonnet` no bastan para la doble revisión. La propuesta da a `pr-second-reviewer` un modelo de otro proveedor que el de `pr-reviewer` (ver [cómo se recomienda](#cómo-se-recomienda)); si la herramienta no ofrece otro proveedor, otro modelo distinto de la misma herramienta, y la salida avisa. Si no queda ninguno distinto, lo deja sin modelo y las notas lo dicen. Puedes asignarlo a mano. Para ver qué llevan ahora los agentes de una herramienta, sin escribir nada:

```bash
node .agents/skills/configure-models/scripts/configure-models.mjs review-models --target codex
```

## Después de `apm install` o `apm update`

`apm install` elimina la línea `model` de los agentes sin avisar, y en opencode `apm install` y `apm update` reponen además `skills:`. La eliminación de `model` está verificada con `apm` 0.35.0 en Claude Code, Cursor y Codex. Por ello:

- `check-status` muestra `Modelos: desincronizado (opencode 0/9)`; si ningún agente lleva modelo, muestra `configurado, pero ningún agente lleva modelo`.
- Si los agentes de opencode llevan `skills:`, `check-status` lo dice y pide ejecutar `/configure-models`.
- `/configure-models` parte de lo guardado: con Enter (o `--yes`) se restaura. Sin la skill, `apply` sin argumentos lo hace sin preguntar. Un valor guardado se considera válido si el modelo sigue en la lista actual, si no se pudo leer la lista o si se escribió a mano (en este último caso se emite un aviso, pero se conserva). Si no había nada que proponer (herramienta no disponible, lista vacía), no se guarda nada y el siguiente `apply` vuelve a proponer. Solo `--set agente=inherit` registra «heredar».
- `apm audit` marcará esos agentes como modificados. Es el comportamiento esperado.

**Automatización (opt-in):** `/setup-auto-configure-models` escribe en el `apm.yml` del proyecto entradas `lifecycle` para `post-install` y `post-update` que ejecutan `post-apm-apply.mjs` (equivalente a `configure-models.mjs apply`). Tras el primer `/configure-models`, ejecuta `apm lifecycle trust` en la raíz para autorizar esos scripts en tu máquina. Sin confianza, APM omite el bloque. El paquete no ejecuta `apm lifecycle trust` por ti.

## Por qué no se suben a git

El modelo depende de la suscripción de cada persona: si se versionara, quien no lo tuviera recibiría un agente inoperativo. Por ello los agentes del paquete se tratan como resultado de la instalación y la línea `model` se deja fuera de los commits. Gestionar el `.gitignore` queda fuera del alcance de `/configure-models`.

## Cómo se recomienda

Cada modelo entra en un nivel por su nombre, con la misma regla en las cuatro herramientas:

- **Ligero** si el nombre trae una señal de velocidad (`flash`, `mini`, `haiku`, `lite`, `nano` o `fast`) o termina en esfuerzo bajo (`low`).
- **De capacidad** si el nombre trae una versión o es un alias conocido de la herramienta (`opus`, `sonnet` y `haiku` en Claude Code), y no trae señal de velocidad ni un uso que no sea chat (incrustación, audio, imagen, moderación).
- **Sin nivel** en cualquier otro caso: el modelo no se propone, el agente hereda el del chat y las notas lo dicen.

Así un modelo nuevo entra sin editar el paquete. Las versiones se comparan quitando los sufijos de fecha y los corchetes. Dentro de un nivel, entre variantes del mismo modelo gana la de esfuerzo más bajo (`fast` y `low`, luego `medium`, sin sufijo, `high`, `xhigh` y `max`); entre modelos de capacidad, la versión más alta. El pesado se elige primero. El estándar es el siguiente modelo de capacidad de otra base, o el mismo que el pesado si no hay otro. Con empate, vale el orden en que la herramienta lista los modelos.

- **Segunda opinión:** `pr-second-reviewer` recibe un proveedor distinto del de `pr-reviewer`. Si la herramienta no ofrece otro, recibe otro modelo de la misma herramienta y la salida lo dice.
- **Orquestador:** va en el nivel ligero en las cuatro herramientas. `/configure-models` lo recomienda en todas, pero solo Claude Code lo escribe en la skill (ver [El modelo del orquestador](#el-modelo-del-orquestador)).

Particularidades por herramienta, solo donde cambian cómo se escribe el modelo o el esfuerzo:

- **opencode** (verificado con 1.19.6 y 2.4.2): el modelo va como `proveedor/modelo`, en `--set`, `--models` y `model:`. El esfuerzo no se escribe: solo va como sufijo `modelo#variante`. Aquí el proveedor es el prefijo del modelo, así que `proveedor/*` en la clave de excluidos vale solo en opencode.
- **Cursor** (verificado con `cursor-agent` 2026.11.11): el nombre exacto de la lista es válido en el frontmatter. El esfuerzo va en el nombre del modelo, así que se elige con `--set`.
- **Claude Code** (verificado con 2.1.322): los alias `opus`, `sonnet` y `haiku` son válidos en el frontmatter, y el esfuerzo se escribe en `effort:`.
- **Codex** (**no verificado con un Codex real**): el modelo va en `model = "…"` y el esfuerzo en `model_reasoning_effort`, a continuación de `name` en `.codex/agents/<agente>.toml`.

## Modelos excluidos

La clave global `excluded` de [agent-profiles.json](../.apm/skills/configure-models/assets/agent-profiles.json) lista los modelos que no quieres usar. Admite ids exactos y, en opencode, `proveedor/*`. La lista llega vacía.

- Un modelo excluido no se propone ni se aplica en ningún nivel, ni como revisor ni como orquestador, aunque su proveedor tenga base de transferencia declarada.
- `--set` con un modelo excluido falla y dice por qué.
- Un modelo excluido que estaba guardado se sustituye por la propuesta en el siguiente `apply`, y la salida lo dice.
- Para trabajar solo con modelos locales, excluye los proveedores remotos: en opencode, con `proveedor/*`; en Cursor, Claude Code y Codex, con ids exactos, porque allí el proveedor no es el prefijo del modelo. Si todos los modelos están excluidos, todos los agentes heredan el del chat y las notas lo dicen.
- Se espera que `apm install` y `apm update` repongan el perfil, así que hay que volver a editar la clave tras cada actualización. Es el comportamiento esperado; no se ha comprobado en este cambio.
