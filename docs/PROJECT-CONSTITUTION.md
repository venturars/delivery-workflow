# Constitución del proyecto

`/setup-constitution` genera los documentos que los agentes leen primero para entender tu proyecto: `docs/CONSTITUTION.md`, `AGENTS.md` y, con Claude Code instalado, `CLAUDE.md`. Escribe los que faltan; de los que existen, solo añade la línea `@AGENTS.md` a `CLAUDE.md`. La lanzas tú tras `apm install` (en Codex, `$setup-constitution`; [cómo llamar a una skill](../README.md#uso)); la instalación no la ejecuta. La constitución es requisito para usar el flujo: si falta `docs/CONSTITUTION.md` o `AGENTS.md` no tiene contenido fuera del bloque Context7, `check-status --gates` indica `Constitución: ausente` y el orquestador se detiene antes de continuar. La primera tarea tras `apm install` es ejecutar esta skill. Lánzala antes de `/setup-compliance`, que lee la sección `## Datos personales` de la constitución.

## Ficheros que genera

| Fichero | Qué trae |
|---|---|
| `docs/CONSTITUTION.md` | `## Objetivo`, `## Alcance` (lo que entra y lo que queda fuera), `## Principios` y, si el proyecto trata datos personales, `## Datos personales`. |
| `AGENTS.md` | Una frase de identificación, el enlace a `docs/CONSTITUTION.md`, y `## Documentos` (una línea por fichero existente, cada uno con un rol distinto: README uso y comandos, constitución normas, arquitectura capas y fronteras, etc.), `## Comandos`, `## Cómo se trabaja` (modo y rama base) y `## Idioma`. Sin listar `.gitignore` ni artefactos APM. |
| `CLAUDE.md` | La línea `@AGENTS.md`, para que Claude Code lea `AGENTS.md`. Solo si Claude Code está instalado en el proyecto (`.claude/agents`). |

`## Datos personales` sale de la plantilla `assets/datos-personales.md` de `data-protection-guideline`, con sus cuatro campos: rol en el tratamiento, interesados, categorías especiales y estado de la DPIA. Con esa sección, la guía actúa en cada tarea ([Protección de datos](DATA-PROTECTION.md)).

## Qué lee

La skill toma el modo de trabajo y la rama base de `/check-status`. `check-status --gates` también informa si la constitución está hecha o ausente; esa comprobación depende de los ficheros, no de que se haya ejecutado esta skill. Después, la orden `detect` de su script lee el proyecto sin escribir nada y sin abrir el `.env`:

- Si existen `docs/CONSTITUTION.md`, `AGENTS.md` y `CLAUDE.md`; si la constitución tiene `## Datos personales` (`personalData`); y si `CLAUDE.md` ya tiene `@AGENTS.md`. El encabezado `## Datos personales` se reconoce en cualquier combinación de mayúsculas, como en `/setup-compliance`, y no cuenta si está dentro de un bloque de código.
- Los manifiestos y sus comandos: los `scripts` de `package.json`, con el gestor que indica su lockfile (pnpm, yarn o bun; sin lockfile, npm); `[project.scripts]` de `pyproject.toml`, con uv o poetry si hay lockfile; y los objetivos de un `Makefile`. De `requirements.txt`, `go.mod` y `Cargo.toml` solo saca el ecosistema. En un repositorio git busca en los ficheros que git conoce y no ignora; sin git, recorre hasta 3 niveles.
- Cuáles de `README.md`, `docs/ARCHITECTURE.md`, `docs/STYLE.md` y `docs/COMMANDS.md` existen.
- Las herramientas instaladas (opencode, Claude Code, Cursor y Codex), por la carpeta de agentes que deja `apm install`.

## La entrevista

Si falta algún fichero, la skill pregunta en tandas de 3 a 5 preguntas lo que necesitan los ficheros que faltan: objetivo, alcance, principios, datos personales, qué responde cada documento que existe, comandos e idioma. Para objetivo, alcance y principios no copia el README: reformula normas; del README sí saca comandos y la lista de `## Documentos`. En `## Principios`, el comentario de la plantilla sugiere reglas comprobables; un ejemplo es que la documentación y los comentarios del código no citan issues ni pull requests (el enlace al forge queda en la PR y los commits). Si README y lo que dices chocan, pregunta. Cada pregunta trae una respuesta recomendada salvo el rol en el tratamiento, y Enter la acepta. No pregunta lo que ya responden `detect` o `/check-status`; la rama base, solo si `/check-status` no la da. Los comandos de `AGENTS.md` son los que confirmas; si el manifiesto no declara ninguno, la skill propone los del ecosistema.

Si `docs/CONSTITUTION.md` y `AGENTS.md` existen, no pregunta nada, con Claude Code o sin él: solo se ocupa de `CLAUDE.md` y muestra la tabla. Los dos ficheros salen `conservado`. `CLAUDE.md` sale `creado` si faltaba, `actualizado` si le añade la línea `@AGENTS.md`, `conservado` si ya la tenía y `omitido` sin Claude Code.

### Datos personales

- Los campos se preguntan solo si falta la constitución, no cuando solo falta `AGENTS.md`.
- El rol en el tratamiento no se deduce ni trae respuesta recomendada: la skill escribe lo que dices.
- Si dices que el proyecto no trata datos personales, te muestra antes la definición de la guía: datos que identifican a una persona o permiten identificarla, también registros, analítica e identificadores. Si mantienes la respuesta, la constitución sale sin `## Datos personales` y la skill avisa de que `data-protection-guideline` no actúa.
- Un campo que no sabes queda con el comentario de la plantilla. La skill avisa de que es un hueco que el ciclo de spec tiene que cerrar.
- Si `docs/CONSTITUTION.md` ya existe sin la sección, la skill no la añade: avisa de que la guía no actúa y de que la sección se copia a mano desde la plantilla de la guía. El aviso sale también al repetir la skill, cuando no pregunta nada.
- Si no encuentra la plantilla de la guía, te pide que ejecutes `apm install`.

## Resultados

La skill escribe la constitución, después `AGENTS.md` y después `CLAUDE.md`, porque los enlaces de cada fichero se comprueban contra los anteriores. Al terminar muestra una tabla con cada fichero y su resultado, los huecos que quedan y, si la constitución no tiene `## Datos personales`, que la guía no actúa.

| Resultado | Significado |
|---|---|
| `creado` | El fichero no existía y la skill lo escribió. |
| `conservado` | El fichero ya existía y la skill no lo tocó. En `CLAUDE.md`, ya tenía la línea `@AGENTS.md`, o `CLAUDE.md` y `AGENTS.md` son el mismo fichero porque uno es un enlace simbólico al otro. |
| `actualizado` | Solo en `CLAUDE.md`: existía sin `@AGENTS.md` y la skill añadió la línea arriba, sin cambiar el resto. |
| `omitido` | Solo en `CLAUDE.md`: Claude Code no está instalado y la skill no crea el fichero. |

### Cuándo no escribe

Un fichero que existe sale `conservado` sin mirar el contenido nuevo. Para uno que falta, el script rechaza el contenido, no escribe nada y nombra cada problema cuando:

- falta una sección `##` de la plantilla, o una sección de la plantilla no tiene más texto que espacios y comentarios HTML hasta la siguiente. El código en línea y los bloques de código cuentan como texto. Un encabezado `##` dentro de un bloque de código no cuenta como sección: no abre ni cierra ninguna, tampoco `## Datos personales`;
- `AGENTS.md` conserva el título `#` de la plantilla;
- a `AGENTS.md` le falta el enlace a `docs/CONSTITUTION.md` antes de su primera sección;
- queda un comentario HTML (`<!-- … -->`) fuera de `## Datos personales`, o dentro de la sección un comentario no es todo el valor de un campo. Un campo con solo el comentario de la plantilla vale; `- **Rol en el tratamiento:** responsable <!-- … -->` no;
- un enlace relativo no lleva a un fichero o una carpeta del proyecto. Se resuelve desde la carpeta del fichero (`docs/` en la constitución), sin su ancla y decodificado: `mi%20doc.md` lleva a `mi doc.md`, y un `%` que no se puede decodificar se busca tal como está escrito. El destino llega hasta el paréntesis que cierra el enlace, así que `app/(auth)/page.md` se lee entero. Los enlaces con esquema, como `https:` o `mailto:`, las anclas (`#…`) y lo que está en código en línea o en un bloque de código no se comprueban;
- `## Datos personales` no trae uno de sus cuatro campos. El encabezado se reconoce en cualquier combinación de mayúsculas.

La skill corrige el contenido y repite.

El script tampoco escribe nada, y el error nombra la causa, cuando:

- la carpeta de destino, una vez resueltos los enlaces simbólicos, queda fuera del proyecto o es un enlace roto. Un `docs/` que es un enlace a otra carpeta del proyecto vale;
- el temporal en el que escribe antes de renombrarlo al destino, `<destino>.<pid>.tmp` en la misma carpeta, ya existe: un fichero, una carpeta o un enlace simbólico, roto o no. El script no lo sigue, no lo pisa ni lo borra, y el error nombra esa ruta; la skill te pide que la borres antes de repetir;
- al escribir `CLAUDE.md` con Claude Code instalado, `AGENTS.md` falta o solo tiene el bloque de Context7;
- `--root`, `--doc` o `--from` llegan sin valor. Sale con código 2, también con `detect`.

Si la escritura falla después de crear el temporal, al escribirlo o al renombrarlo, el script borra ese temporal, deja el destino como estaba y sale con el error.

## El bloque de Context7

El bloque de librerías «Context7» vive en `AGENTS.md` o en `CLAUDE.md`, entre `<!-- delivery-workflow:context7 -->` y `<!-- /delivery-workflow:context7 -->`: las dependencias que el agente consulta por defecto. `/setup-constitution` lo crea al escribir ese fichero en la entrevista, con las librerías que la persona confirma, y no lo vuelve a tocar: un fichero que ya existe sale `conservado`. Antes de la primera ronda de código, `check-status --gates` contrasta el bloque con las dependencias directas y el orquestador puede añadir las ausentes dentro de los delimitadores, solo tras confirmación. Quien no confirme la actualización no empieza el código. `code-developer` sigue nombrando al cerrar las dependencias que faltan y no escribe el bloque. El bloque de precedencia de `docs-rag` usa otros delimitadores: cada skill deja el bloque de la otra. Un `AGENTS.md` que solo tiene el bloque de Context7 cuenta como ausente: el fichero nuevo lleva el contenido y, al final, el bloque tal como estaba. En `CLAUDE.md`, `@AGENTS.md` va arriba; si el fichero se crea en la entrevista y hay librerías confirmadas, el bloque va debajo. La excepción de reescribir es solo de `AGENTS.md`: una `docs/CONSTITUTION.md` que existe sale `conservado` aunque esté vacía o solo tenga el bloque.

## Después de la skill

La skill no regenera ni completa un fichero que existe: para cambiarlo, edítalo a mano, porque al repetirla sale `conservado`. Los agentes del ciclo leen `docs/CONSTITUTION.md` y no la cambian al cerrar una tarea: solo la tocan si la issue lo pide. No hace commit ni ejecuta los comandos que escribe en `AGENTS.md`: revisa los ficheros y haz tú el commit.
