# GitLab

Lo que cambia al usar el flujo con GitLab. La instalación del paquete es la de [INSTALLATION.md](INSTALLATION.md). En GitLab, la pull request es el merge request.

## Requisitos

Necesitas `curl`. No hace falta `gh`: sáltate los pasos de [INSTALLATION.md](INSTALLATION.md) que lo instalan.

## Token y forge

1. Crea un token propio con el permiso `api`.
2. Añade esta línea al [fichero `.env`](INSTALLATION.md#el-fichero-env):

   ```
   FORGE_TOKEN=tu_token
   ```

   Un `.env` con `GITLAB_TOKEN` sigue valiendo si no tiene `FORGE_TOKEN`.

La sesión de `glab` y los tokens en variables de la terminal no cuentan.

El flujo usa GitLab cuando `origin` está en `gitlab.com`. En una instancia propia, declara `GIT_WORKFLOW_FORGE=gitlab`. Si la web no está en el host de `origin`, añade `GIT_WORKFLOW_FORGE_URL` con su dirección `https://`. Las dos valen en el entorno o en el `.env`.

`/setup-sandbox` escribe en la copia el preset de red en Claude Code, Cursor y Codex: allowlist con el host de `origin` y, si `GIT_WORKFLOW_FORGE_URL` apunta a otro host, también ese; no usa `github.com` ni `api.github.com`. Además añade los registros de paquetes (`registry.npmjs.org`, `nodejs.org`, `pypi.org` y `files.pythonhosted.org`) en esas tres herramientas. opencode, si hay local, recibe reglas `shell` de permiso, no dominios. Ver [Sandbox](SANDBOX.md).

## Diferencias con GitHub

- **Cambios pedidos:** los marca un revisor, o queda sin resolver un hilo de alguien distinto del autor. En simple mode se piden en el chat y cuentan también los hilos y comentarios del autor.
- **Aprobado:** hay al menos una aprobación y ninguna pendiente.
- **Checks de `/review-pr`:** cuentan los del pipeline del último commit o los de su mezcla con la rama base. Si no puede comprobar que la mezcla contiene ese commit, los trata como sin ejecutar. Con el pipeline parado en un paso manual y ningún fallo, la revisión nombra el paso, pide lanzarlo y para.
- **Rechazo de `/review-pr`:** en el merge request de otra persona abre un hilo sin resolver, que cuenta como cambio pedido. Para que impida fusionar, el proyecto tiene que exigir los hilos resueltos. Un job que admite fallo, uno manual y uno cancelado no rechazan: el cancelado detiene la revisión hasta que se relanza.
- **Revisores:** algunos planes admiten solo uno. El flujo nombra a quien queda sin pedir.
- **Cierre de una issue:** GitLab no guarda el motivo.
- **Etiquetas:** crearlas pide el rol Planner o superior. Sin él, la issue y el merge request quedan sin etiqueta.
- **Comandos:** el flujo rechaza una línea nueva que empieza por un comando de GitLab, como `/close`, porque GitLab la ejecutaría. También en bloques de código y comentarios HTML. Con un espacio delante de la barra, la envía. Conserva la que ya estaba guardada sin cambios delante.
- **Tamaño:** 1 048 576 caracteres en la issue y 1 000 000 por comentario. En GitHub, 65 536.
- **Forks:** no se admiten. `check-status` y la creación del merge request avisan.
