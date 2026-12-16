---
name: setup-rules-guard
description: "Instala en opencode el plugin que aplica las reglas R1 a R8 del paquete, o lo quita. Úsala una vez tras `apm install` si usas opencode: APM no despliega plugins ni hooks en `.opencode/`."
---

### Herramienta: SETUP_RULES_GUARD

- **Descripción**: Úsala para dejar en opencode el mismo guardián de reglas que Claude Code, Cursor y Codex reciben por hook. APM no despliega plugins ni hooks en `.opencode/`, así que no hay camino automático: la persona la ejecuta una vez. Copia a `.opencode/plugins/delivery-workflow-rules-guard/` el plugin (`index.ts`) y una copia del script de reglas (`rules-guard.mjs`, `lib/`, `rules/`). El plugin rechaza lanzando un error con el motivo de la regla. Sin lanzarla, opencode sigue sin hook. No lee ni escribe fuera de esa carpeta.
- **Quién ejecuta cada orden**: lanzas tú `detect`, `apply` y `reset`. El script no pregunta.
- **Comando de Terminal**: `node "<carpeta de esta skill>/scripts/setup-rules-guard.mjs" ORDEN [--root RUTA]`, desde la raíz del proyecto.

La carpeta de esta skill es la que contiene este `SKILL.md`. Rutas por herramienta: `delivery-workflow/references/tool-paths.md`. Requiere Node 24+.

#### Especificación de Argumentos

1. **Orden** _(Obligatorio)_:
   - `detect`: no escribe nada. Devuelve `registered` (el plugin y las reglas están), `upToDate` (coinciden con la plantilla de la skill), `edited` (ficheros cambiados a mano), `missing` y `outdated`.
   - `apply`: crea `.opencode/` si no existe y copia el plugin y las reglas. No pisa un fichero editado a mano: lo conserva y lo anota en `warnings`. Repetirlo no cambia nada. Devuelve `written`, `kept` y `warnings`.
   - `reset`: borra `.opencode/plugins/delivery-workflow-rules-guard/`. Sin plugin instalado termina sin error. Devuelve `removed`, `path` y `warnings`: repite el aviso de que `/delivery-workflow` no arrancará el ciclo hasta volver a ejecutar `apply`.
2. **`--root RUTA`** _(Opcional)_: raíz del proyecto.

#### Reglas de Invocación Críticas

- **Flujo**: lanza `detect`; si `registered` es `false` o `upToDate` es `false`, di qué hará `apply` y lánzalo; vuelve a lanzar `detect` y confirma `registered` y `upToDate`. Si `apply` devuelve `warnings`, repítelos a la persona: sus ediciones se conservan.
- **Nunca escribas a mano** el plugin ni las reglas: la copia sale de esta skill. Para cambiar una regla se cambia la fuente del paquete.
- **Cuándo se actualiza**: tras `apm update`, vuelve a lanzar `detect`. Si `upToDate` es `false`, lanza `apply`.
- **Alcance**: opencode aplica las reglas con la sesión raíz como chat principal; el plugin sigue las sesiones hijas con `session.created`. Qué reglas aplica cada herramienta está en `docs/RULES-GUARD.md`.
- **Procesamiento de respuestas**: JSON por stdout si sale con 0. Si no, el error va por stderr: 2 es un argumento mal escrito, 5 un fallo al escribir (dilo con el mensaje; no escribas a mano).
