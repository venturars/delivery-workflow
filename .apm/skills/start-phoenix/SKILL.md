---
name: start-phoenix
description: "Arranca Phoenix local con `uvx arize-phoenix==23.0.0 serve` en segundo plano, solo en `127.0.0.1`, y guarda su PID. Úsala tras `/setup-phoenix apply` para ver las trazas del ciclo; es idempotente."
---

### Herramienta: START_PHOENIX

- **Descripción**: Úsala para arrancar Phoenix en el equipo después de `/setup-phoenix apply`. Hace esto:
  - Comprueba `uv` con `uv --version`. Si falta, sale con código 3 sin lanzar nada y `install` trae la orden del instalador oficial (`curl -LsSf https://astral.sh/uv/install.sh | sh`).
  - Lanza `uvx arize-phoenix==23.0.0 serve` en segundo plano, en un grupo de procesos propio, con la raíz del proyecto como directorio y la salida en `.phoenix/phoenix.log`. El entorno fija `PHOENIX_HOST=127.0.0.1`, `PHOENIX_PORT=6006`, `PHOENIX_ENABLE_AUTH=false`, `PHOENIX_TELEMETRY_ENABLED=false`, `PHOENIX_ALLOW_EXTERNAL_RESOURCES=false` y `PHOENIX_WORKING_DIR` con la ruta absoluta de `.phoenix/data/`.
  - Guarda el PID en `.phoenix/phoenix.pid` y espera a `GET /healthz`.
  - La web y la API (6006) y el receptor gRPC (4317) escuchan solo en `127.0.0.1`. La web entra sin usuario ni contraseña.
  - La primera ejecución descarga `arize-phoenix` y sus dependencias de PyPI (`pypi.org` y `files.pythonhosted.org`), y un Python de 3.11 a 3.15 si no hay ninguno: puede tardar más que la espera.
- **Comando de Terminal**: `node "<carpeta de esta skill>/scripts/start-phoenix.mjs" [OPCIONES]`, desde la raíz del repositorio.

La carpeta de esta skill es la que contiene este `SKILL.md`. Rutas por herramienta: `delivery-workflow/references/tool-paths.md`. Requiere Node 24+ y `uv`.

#### Especificación de Argumentos

1. **`--root RUTA`** _(Opcional)_: raíz del proyecto; por defecto la del repositorio git.
2. **`--timeout SEGUNDOS`** _(Opcional)_: espera máxima a `/healthz`; 90 por defecto.

#### Códigos de salida

- `0`: `started` (responde), `starting` (el proceso sigue vivo sin responder al acabar la espera, como en la primera descarga) o `running` (ya había un proceso guardado vivo; no lanza otro).
- `2`: uso incorrecto o falta `.phoenix/`: lanza `/setup-phoenix apply`.
- `3`: falta `uv`; `install` trae la orden.
- `4`: `port-in-use` (`/healthz` responde sin PID guardado: otra instancia, p. ej. de otro proyecto) o `exited` (Phoenix terminó antes de responder; el PID se borra y `log` nombra `.phoenix/phoenix.log`).

#### Reglas de Invocación Críticas

- **Fuera del sandbox**: la orden se lanza fuera del sandbox de la herramienta: el proceso sigue vivo al terminar, escucha en `127.0.0.1` y `uv` escribe su caché fuera del proyecto. Pide a la persona que apruebe la salida del sandbox.
- **Con `starting`**: no es un fallo. Espera y repite la orden: informa del estado sin lanzar otro.
- **Un PID guardado que ya no vive**: lo borra y lanza de nuevo.
- **Solo una instancia**: dos proyectos a la vez chocan en el puerto 6006.
- **Procesamiento de respuestas**: El script escribe JSON por stdout con las claves en inglés (`result`, `pid`, `url`, `log`). Los textos para la persona van en español. Si el código de salida no es 0, lee el resultado y comunícalo.
