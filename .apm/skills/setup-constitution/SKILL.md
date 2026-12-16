---
name: setup-constitution
description: "Genera `docs/CONSTITUTION.md`, `AGENTS.md` y, con Claude Code, `CLAUDE.md` a partir del proyecto y una entrevista. Úsala tras `apm install`, antes de `/setup-compliance`; activa la guía de datos personales."
---

### Herramienta: SETUP_CONSTITUTION

- **Descripción**: Úsala para dejar escritos los documentos que los agentes leen primero: `docs/CONSTITUTION.md` (objetivo, alcance, principios y, si el proyecto trata datos personales, `## Datos personales`), `AGENTS.md` y, con Claude Code instalado, `CLAUDE.md` con la línea `@AGENTS.md`. Funciona en la herramienta donde instalaste el paquete con APM.
- **Comando de Terminal**: `node "<carpeta de esta skill>/scripts/setup-constitution.mjs" ORDEN [OPCIONES]`, desde la raíz del repositorio.

La carpeta de esta skill es la que contiene este `SKILL.md`. Rutas por herramienta: `delivery-workflow/references/tool-paths.md`. La lanzas con `/setup-constitution` (en Codex, `$setup-constitution`). Requiere Node 24 o superior. `apm install` no la ejecuta: la lanza la persona.

#### Especificación de Argumentos

1. **Orden** _(Obligatorio)_:
   - `detect`: no escribe nada. Devuelve JSON con:
     - `files`: el estado (`ausente` o `existe`) de `docs/CONSTITUTION.md`, `AGENTS.md` y `CLAUDE.md`. Un `AGENTS.md` que fuera del bloque de Context7 solo tiene espacios sale `ausente` y con `context7: true`. De `docs/CONSTITUTION.md` dice además si tiene `## Datos personales`, sin distinguir mayúsculas y sin contar un encabezado dentro de un bloque de código (`personalData`: `true` o `false`, y `false` si el fichero falta). De `CLAUDE.md` dice además si tiene `@AGENTS.md` (`importsAgents`).
     - `manifests`: cada manifiesto con `file`, `ecosystem`, `manager` y `commands`; uno ilegible trae `error` y no para el resto.
     - `docs`: cuáles de `README.md`, `docs/ARCHITECTURE.md`, `docs/STYLE.md` y `docs/COMMANDS.md` existen.
     - `tools`: las herramientas instaladas (`opencode`, `claude`, `cursor`, `codex`).
   - `write`: escribe un documento y devuelve JSON con `doc`, `file` y `result`: `creado`, `conservado`, `actualizado` u `omitido`.
2. **`--doc constitution|agents|claude`** _(con `write`)_: `constitution` escribe `docs/CONSTITUTION.md`, `agents` escribe `AGENTS.md` y `claude` escribe `CLAUDE.md`.
3. **`--from FICHERO`** _(con `write`, obligatorio para `constitution` y `agents`)_: el contenido ya relleno.
4. **`--root RUTA`** _(Opcional)_: la raíz del proyecto, si no es el repositorio actual.
5. **`--libs a,b,c`** _(Opcional, con `write` de `agents` o `claude`)_: las librerías que la persona confirmó. Si el fichero se crea y no traía ya el bloque, el script añade al final el bloque «Context7» con esos nombres y sus delimitadores. Si el fichero sale `conservado`, o ya traía el bloque, `--libs` no lo cambia. Un nombre con espacios o comillas se rechaza y no se escribe nada. Sin librerías confirmadas, no pases `--libs`.

`--root`, `--doc`, `--from` y `--libs` necesitan un valor: si falta, está vacío o va seguido de otra opción `--`, el script sale con código 2, nombra la opción y no escribe nada, también en `detect`.

#### Plantillas

Están en `<carpeta de esta skill>/assets/`:

- `CONSTITUTION.template.md`: `## Objetivo`, `## Alcance` y `## Principios`, cada una con su comentario guía.
- `AGENTS.template.md`: una frase de identificación, el enlace a `docs/CONSTITUTION.md`, y `## Documentos`, `## Comandos` (las cuatro líneas fijas `- Lint:`, `- Formato:`, `- Tests:` e `- Instalar:`), `## Cómo se trabaja` y `## Idioma`.
- `## Datos personales` no está en la plantilla de la constitución: sale de `assets/datos-personales.md` de `data-protection-guideline`, que esta skill no copia. La lees en la carpeta instalada de esa skill (rutas en `delivery-workflow/references/tool-paths.md`).

#### Reglas de Invocación Críticas

- **Tú hablas, el script no**: El script nunca pregunta. Las preguntas las haces tú y le pasas el contenido con `--from`.
- **Nunca pisa**: Si el fichero existe, `write` devuelve `conservado` sin tocarlo. La skill no regenera ni completa ficheros que existen. Una `docs/CONSTITUTION.md` que existe sale `conservado` aunque esté vacía o solo tenga el bloque de Context7; esa excepción es solo de `AGENTS.md`. Si `CLAUDE.md` y `AGENTS.md` son el mismo fichero (uno es un enlace simbólico al otro), `write --doc claude` devuelve `conservado` y no toca ninguno.
- **Rechazos**: `write` sale con código distinto de 0, sin escribir, y nombra cada problema en stderr cuando:
  - falta una sección `##` de la plantilla, o una sección de la plantilla no tiene más texto que espacios y comentarios HTML (el código cuenta como texto). Un encabezado `##` dentro de un bloque de código no cuenta como sección, ni abre ni cierra `## Datos personales`;
  - `AGENTS.md` conserva el título `#` de la plantilla, o le falta el enlace a `docs/CONSTITUTION.md` antes de su primera sección;
  - a `## Datos personales` (el encabezado se reconoce sin distinguir mayúsculas) le falta uno de sus cuatro campos, o un campo trae un comentario HTML que no es todo su valor;
  - un enlace relativo apunta a algo que no existe. Los destinos se leen decodificados (`mi%20doc.md`) y con paréntesis equilibrados, y no cuenta lo que está en código en línea o en un bloque de código;
  - la carpeta de destino, con su ruta real, queda fuera de la raíz del proyecto;
  - la ruta del temporal junto al destino (`<destino>.<pid>.tmp`) ya existe, sea fichero, carpeta o enlace simbólico: `write` no la sigue, no la pisa ni la borra, y el error nombra esa ruta. No se arregla corrigiendo el contenido: díselo a la persona para que la borre y repitas;
  - `--root`, `--doc` o `--from` llegan sin valor. Sale con código 2, también en `detect` (ver «Especificación de Argumentos»).

  Corrige el contenido y repite.
- **Flujo**:
  1. Toma el modo de trabajo y la rama base de `check-status`. Si no da la rama base, pregúntala en la entrevista.
  2. Lanza `detect`. Si falla, comunica el error.
  3. Si `docs/CONSTITUTION.md` y `AGENTS.md` existen, no entrevistes, con Claude Code o sin él: lanza `write --doc claude` y salta al paso 9. En la tabla, los dos ficheros salen `conservado` y `CLAUDE.md` sale con el `result` de ese `write` (`creado` si Claude Code está instalado y `CLAUDE.md` falta, `actualizado` si Claude Code está instalado y su `CLAUDE.md` no tiene `@AGENTS.md`, `conservado` si ya lo tiene, `omitido` sin Claude Code). El paso 5bis se aplica también aquí.
  4. Entrevista en tandas de 3 a 5 preguntas, solo sobre lo que necesitan los ficheros ausentes. Con la constitución existente y `AGENTS.md` ausente, no preguntes los campos de datos personales. Para **objetivo, alcance y principios**, no pegues el README ni lo uses como respuesta recomendada: reformula en normas (para quién, éxito, entra/queda fuera, reglas en PR). En **principios**, la respuesta recomendada puede incluir «La documentación y los comentarios del código no citan issues ni pull requests» si el equipo no tiene otra regla parecida; no la fuerces si la persona la rechaza. Como mucho usa el README para extraer una frase de meta, sin requisitos ni comandos. Del README, de los manifiestos y de los documentos que existen (`detect.docs`) sí saca **comandos** y la lista de **## Documentos** en `AGENTS.md`: una línea por fichero, cada uno con un rol distinto (`README.md`: requisitos, comandos y uso local; `docs/CONSTITUTION.md`: objetivo, alcance, principios y datos personales; `docs/ARCHITECTURE.md`: capas, módulos y fronteras; `docs/STYLE.md` y `docs/COMMANDS.md` si existen). Si el README y lo que dice la persona chocan, pregunta; no fusiones en silencio. Cada pregunta trae respuesta recomendada (`[Enter = recomendada]`), salvo el rol en el tratamiento. Temas: objetivo, alcance, principios, datos personales, documentos (solo ficheros que existen), comandos, idioma y, si vas a crear el fichero de regla, las librerías de Context7. No preguntes lo que ya responden `detect` o `check-status`. Los comandos que se preguntan son cuatro y van en líneas fijas de `## Comandos`: `- Lint:`, `- Formato:` (en modo comprobación: el comando que no reescribe ficheros), `- Tests:` e `- Instalar:`; cada una se escribe con el comando que la persona confirma o `no hay`. Si el manifiesto no declara ninguno, propón los del ecosistema. El de fronteras no se pregunta aquí: sigue en `- Comando:` de `docs/ARCHITECTURE.md`.
  5. Datos personales, solo si falta la constitución:
     - Lee `assets/datos-personales.md` de `data-protection-guideline` y pregunta cada campo. El rol en el tratamiento no se deduce ni se recomienda: escribe lo que dice la persona. Escribe la sección con las cuatro etiquetas tal cual y sin el comentario de cabecera.
     - Si la persona dice que el proyecto no trata datos personales, muéstrale antes la definición: datos que identifican a una persona o permiten identificarla, también registros, analítica e identificadores. Si mantiene la negativa, escribe la constitución sin `## Datos personales` y avisa de que `data-protection-guideline` no actúa.
     - Un campo que la persona no sabe queda con el comentario de la plantilla. Avisa de que es un hueco que el ciclo de spec tiene que cerrar.
     - Si no encuentras la plantilla de la guía, pide a la persona que ejecute `apm install`.
  5bis. Aviso de la constitución que existe sin la sección: si `detect` da `docs/CONSTITUTION.md` `existe` con `personalData: false`, no añadas `## Datos personales`. Al final avisa de que `data-protection-guideline` no actúa y de que la sección se copia a mano desde la plantilla de la guía. Vale en todos los caminos, también en el atajo del paso 3.
  6. `AGENTS.md` lleva cinco bloques: identificación breve y enlace a `docs/CONSTITUTION.md` (sin reescribir Objetivo), `## Documentos` (una línea por fichero existente, rol distinto por documento), `## Comandos` (las cuatro líneas fijas de la plantilla), cómo se trabaja (modo y rama base) e idioma. Librerías de Context7, solo si vas a crear `AGENTS.md` o `CLAUDE.md`: propone las dependencias directas de los manifiestos que `detect` encontró, pregunta una vez si las acepta y pasa las confirmadas con `--libs` en el `write` del fichero de regla (`delivery-workflow/references/tool-paths.md`). El bloque queda al final, con sus delimitadores. No hay orden de refresco: si el fichero ya existe, no pases `--libs`.
  7. Rellena cada plantilla en un fichero temporal, sin los comentarios guía.
  8. Escribe en este orden, porque los enlaces de cada fichero se comprueban contra los anteriores: `write --doc constitution --from FICHERO`, `write --doc agents --from FICHERO` y `write --doc claude`. Un `AGENTS.md` que solo tenía el bloque de Context7 lo conserva al final, tal como estaba, aunque pases otras `--libs`. Si el fichero no lo tenía y `--libs` trae nombres, el bloque nuevo queda al final. El bloque de precedencia de `docs-rag` se queda: esta skill no lo retira. `write --doc claude --libs` añade el bloque bajo `@AGENTS.md` solo cuando crea `CLAUDE.md`.
  9. Muestra una tabla con cada fichero y su `result`, los huecos que quedan y, si la constitución no tiene `## Datos personales` (por `personalData` si ya existía, o por lo que escribiste), que `data-protection-guideline` no actúa. Recuerda a la persona que revise y commitee los ficheros.
- **Sin commit y sin ejecutar comandos**: La skill no hace commit ni ejecuta los comandos que escribe en `AGENTS.md`.
- **Procesamiento de respuestas**: El script escribe JSON. Si el código de salida no es 0, lee el error y comunícalo; un `write` rechazado no escribe nada. Usa solo los resultados que devuelve el script.
