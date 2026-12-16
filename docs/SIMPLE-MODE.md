# Simple mode

Para un proyecto de una sola persona: trabajas en `staging`, una tarea cada vez, sin ramas de tarea, draft ni revisores. Definición en [GLOSSARY.md](../GLOSSARY.md). Sin `.delivery-workflow.yml` en `origin/staging`, el proyecto está en team mode.

## Configurar

Con el paquete [instalado](INSTALLATION.md), lanza `/setup-simple-mode`. Deja en `staging` el fichero `.delivery-workflow.yml` con la línea `mode: simple` y lo sube a `origin`; si falta `staging`, pregunta si la crea desde la rama por defecto. El flujo lee el fichero de `origin/staging`, así que da igual la rama en la que estés. `/check-status` tiene que decir `Mode: simple`; si añade un motivo, corrígelo antes de pedir una tarea.

En los ajustes del repositorio, impide que se borre `staging` (en GitHub, una regla de rama con «Restrict deletions»; en GitLab, una rama protegida) y deja solo el merge commit. Al fusionar, GitHub ofrece borrar la rama, y el ajuste «Automatically delete head branches» la borra solo. No exijas pull request para subir a `staging`: el flujo sube ahí sus commits.

Para volver a team mode, pide a `/setup-simple-mode` que quite el fichero. Un cambio posterior a la fusión va en una issue nueva.

## Uso

- **Una tarea cada vez:** con la pull request de `staging` a la rama por defecto abierta, el flujo no empieza otra.
- **Pull request:** sin draft ni revisores. Fusiónala cuando el flujo diga que está lista.
- **Cambios:** escribe «La PR pide cambios» y descríbelos en el mismo mensaje, en comentarios de la pull request o en los dos. El flujo corrige en la misma pull request. Resuelve los hilos atendidos.
- **Fusión:** con merge commit, para que `staging` y la rama por defecto no divergan. La issue se cierra.