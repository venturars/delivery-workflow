# Simple mode

Una persona trabaja en `staging`, una tarea cada vez, sin ramas de tarea, draft ni revisores. Definición en [GLOSSARY.md](../GLOSSARY.md). Sin `.delivery-workflow.yml` en `origin/staging`, el proyecto está en team mode.

## Configurar

Con el paquete instalado, lanza `/setup-simple-mode`. Deja en `staging` `.delivery-workflow.yml` con `mode: simple` y lo sube a `origin`. El flujo lee ese fichero de `origin/staging`. `/check-status` debe decir `Mode: simple`.

En el forge:

- Impide borrar `staging` (regla de rama en GitHub o rama protegida en GitLab).
- Usa solo merge commit al fusionar.
- No exijas pull request para subir a `staging`.

No actives «Automatically delete head branches» si borraría `staging` al fusionar.

Para volver a team mode, pide a `/setup-simple-mode` que quite el fichero.

## Uso

- Con una pull request de `staging` a la rama por defecto abierta, el flujo no empieza otra tarea.
- La pull request sale lista, sin draft ni revisores. Fusiónala cuando el flujo lo indique.
- **Cambios pedidos:** di «La PR pide cambios» en el chat, en comentarios de la pull request o en ambos. El ciclo corrige en la misma pull request.
- **Cierre:** merge commit hacia la rama por defecto; la issue lleva `Closes #N`.

Un cambio posterior a la fusión va en una issue nueva.