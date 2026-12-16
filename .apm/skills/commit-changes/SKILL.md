---
name: commit-changes
description: "Hace un commit solo con los ficheros nombrados, en conventional commit inglés. Úsala para guardar un trozo; el commit vacío lo hace `manage-empty-commit`."
---

### Herramienta: COMMIT_CHANGES

- **Descripción**: Úsala para guardar un trozo con ficheros nombrados. El commit vacío de apertura es de `manage-empty-commit`. Nombra cada fichero: `git add -A` y el directorio entero quedan fuera porque arrastran cambios ajenos al trozo.
- **Comando de Terminal**: `bash "<carpeta de esta skill>/scripts/commit-changes.sh" "[MENSAJE]" "[FICHERO_1]" "[FICHERO_2]"`

El comando se lanza desde la raíz del repositorio git, porque las rutas de los ficheros son relativas a ella. La carpeta de esta skill es la que contiene este `SKILL.md`. Rutas por herramienta: `delivery-workflow/references/tool-paths.md`.

Fuente: un commit es un conventional commit, como en [github-pr](https://www.skills.sh/gentleman-programming/gentleman-skills/github-pr). En este paquete caben varios commits pequeños en la misma pull request.

#### Especificación de Argumentos

1. **MENSAJE** _(Obligatorio)_: Conventional commit en inglés, `tipo: descripción`. El tipo es el de la tarea (`feat`, `fix`, `docs`, `refactor`, `test`, `chore` o `knowledge`) o, si describe mejor el trozo, `build`, `ci`, `perf`, `style` o `revert`.
2. **FICHERO** _(Obligatorio, uno o más)_: Ruta desde la raíz del repo. Repite el argumento por cada fichero del trozo. Tras un `git mv`, basta nombrar el path nuevo: el script registra la eliminación del path viejo y el contenido del nuevo. Nombrar también el path viejo (que ya no existe en el directorio de trabajo) vale igual y termina en 0.

#### Reglas de Invocación Críticas

- **Mensaje técnico:** Primera línea `tipo: descripción` o `tipo(ámbito): descripción`, en inglés, en imperativo, sin punto final. Dice qué cambió con un verbo concreto (`add`, `fix`, `remove`). Apunta a 50 caracteres, máximo 72. Nombra la acción, no el fichero: `update files` o `added` no dicen nada. Un cambio incompatible lleva `!` tras el tipo: `feat(api)!: …`. El commit vacío sigue siendo `chore: open #N`, sin cuerpo.
- **Desglose:** Tras una línea en blanco, el detalle técnico de este commit, en inglés. Cada línea cabe en 72 caracteres. Nombra las funciones, los campos o los ficheros implicados. Explica por qué se hizo y, si el diff no lo deja claro, qué cambió. No repite la primera línea. Si la pull request tiene varios commits, cubre solo este. En un commit trivial puede omitirse.
- **Pie:** Tras otra línea en blanco, la referencia a la issue: `Closes #N` o `Refs #N`. Si el tipo lleva `!`, añade `BREAKING CHANGE:` y qué deja de funcionar.
- **Ejemplo:** Muestra la forma. Adapta el contenido al cambio.

  ```
  feat(reports): print the stored total

  printTotal recomputed the sum from report.lines on every call, so it
  ignored the discounts addLine already applies to report.total.
  src/reports/print-total.js now reads report.total instead of reducing
  lines; the sum helper is removed.

  Closes #42
  ```
- **Comprobación del mensaje:** Antes del commit, el script comprueba el mensaje con `scripts/check-commit.sh`: uno de esos tipos, asunto en ASCII, descripción en minúscula sin punto final y, con `!`, `BREAKING CHANGE:` en el cuerpo. Si no pasa, escribe el motivo y no crea el commit.
- **Escapado de caracteres**: Si el mensaje contiene comillas dobles (`"`), escápalas como `\"`.
- **Procesamiento de respuestas**: El script lista el mensaje y los ficheros. El commit lleva solo esos ficheros: lo que ya estuviera preparado se queda preparado; el comportamiento con un `git mv` está en el argumento `FICHERO`. Si el código de salida no es 0, reintenta solo con los ficheros que nombró la persona.

### Herramienta: INSTALL_GIT_HOOKS

- **Descripción**: Instala cuatro hooks de git. `commit-msg` y `pre-commit` comprueban cada commit, lo cree la skill, la persona a mano u otra herramienta: el primero pasa el mensaje por `check-commit.sh` (no comprueba merges, `fixup!` ni `squash!`); el segundo rechaza cualquier fichero preparado que se llame `.env`, en cualquier carpeta (`.env.example` y parecidos pasan; el mensaje de error nombra la ruta, nunca el contenido). `post-commit` y `post-merge` mantienen al día el RAG local: si el proyecto tiene el paquete `project:` indexado, lanzan su reindexado en segundo plano y nunca bloquean.
- **Comando de Terminal**: `bash "<carpeta de esta skill>/scripts/install-git-hooks.sh"`

#### Reglas de Invocación Críticas

- **Dónde escribe**: En la carpeta de hooks común del repositorio (`git rev-parse --git-common-dir`), así valen también en los worktrees. Cada hook lleva en la línea 2 `# delivery-workflow: git hook`. Es idempotente: lanzarlo otra vez no cambia nada.
- **Qué llaman**: `commit-msg` busca `commit-changes/scripts/check-commit.sh` en `.claude/skills/` y en `.agents/skills/`, primero en la raíz del worktree y después en la copia principal. Sin la skill instalada deja pasar el commit y avisa por stderr: quitar el paquete no bloquea commits. `post-commit` y `post-merge` buscan `setup-docs-rag/scripts/setup-docs-rag.mjs` igual y, antes de lanzar `node`, comprueban en shell que `.docs-rag/inventory.json` tenga un paquete `project` indexado: sin la skill, sin RAG o montado con `--no-project`, salen con 0 sin decir nada.
- **No pisa nada**: Con `core.hooksPath` no escribe y lo dice. Con un hook que no es suyo no lo toca y escribe la línea que lo encadena, que lanza `install-git-hooks.sh --run commit-msg "$1"` (`pre-commit` y `post-commit` con `"$@"`; `post-merge` con `"$1"`, el indicador de squash que git da al hook). La línea lleva la ruta absoluta del script en esa máquina: en un `core.hooksPath` versionado, cada máquina la ajusta a la suya. Si el script no está en esa ruta, avisa por stderr y deja pasar el commit. Con esa línea ya en el hook, no hay nada más que hacer.
- **`--status`**: Escribe `instalados`, `faltan`, `desactualizados` u `otro gestor`. `desactualizados` es un hook del paquete que ya no coincide con el actual o que perdió el permiso de ejecución: lanzar el script lo reescribe. `check-status` lo muestra en `Hooks de git:`.
- **`--run HOOK [ARG…]`**: Ejecuta el hook del paquete (uno de los cuatro) con esos argumentos, sin instalar nada. Es lo que lanza la línea de encadenado.
- **Salida**: Al instalar y con `--status`, 0 si instaló, ya estaba o explicó por qué no escribe; 1 si no es un repositorio git, no puede escribir o el uso es incorrecto. Con `--run`, el del hook: 0 deja pasar el commit y 1 lo rechaza; un hook que no existe es uso incorrecto y sale con 1. Con `--no-verify` git salta estos hooks: el flujo no lo usa.
