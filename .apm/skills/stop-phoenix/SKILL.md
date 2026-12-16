---
name: stop-phoenix
description: "Para el Phoenix local que arrancó `/start-phoenix`, por el PID guardado en `.phoenix/phoenix.pid`. Úsala al terminar de ver las trazas o antes de `reset --drop-data`; no borra datos."
---

### Herramienta: STOP_PHOENIX

- **Descripción**: Úsala para parar el Phoenix que lanzó `/start-phoenix`. Hace esto:
  - Lee el PID de `.phoenix/phoenix.pid`, envía `SIGTERM` a su grupo de procesos (al PID, donde no hay grupos), espera hasta 10 s y, si sigue vivo, envía `SIGKILL`. Después borra `.phoenix/phoenix.pid`.
  - Nunca busca procesos por nombre ni usa `pkill` o `killall`.
  - No borra datos: `.phoenix/data/` queda como estaba. Para borrarlos está `/setup-phoenix reset --drop-data`.
- **Comando de Terminal**: `node "<carpeta de esta skill>/scripts/stop-phoenix.mjs" [OPCIONES]`, desde la raíz del repositorio.

La carpeta de esta skill es la que contiene este `SKILL.md`. Rutas por herramienta: `delivery-workflow/references/tool-paths.md`. Requiere Node 24+.

#### Especificación de Argumentos

1. **`--root RUTA`** _(Opcional)_: raíz del proyecto; por defecto la del repositorio git.

#### Códigos de salida

- `0`: `stopped` (con `signal`), `stale` (el PID ya no vivía: borra el fichero) o `not-running` (sin PID guardado).
- `2`: uso incorrecto.
- `4`: `invalid-pid`: el fichero no trae un PID válido; no se envía ninguna señal.

#### Reglas de Invocación Críticas

- **Fuera del sandbox**: la orden envía señales a un proceso que lanzó `/start-phoenix` fuera del sandbox; lánzala también fuera de él.
- **Procesamiento de respuestas**: El script escribe JSON por stdout con las claves en inglés (`result`, `pid`, `pidFile`, `signal`). Los textos para la persona van en español. Si el código de salida no es 0, lee el resultado y comunícalo.
