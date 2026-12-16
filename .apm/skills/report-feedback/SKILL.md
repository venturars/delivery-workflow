---
name: report-feedback
description: "Genera un borrador de feedback enmascarado desde los spans de Phoenix local y abre `issues/new` del paquete con issues parecidas. Úsala para reportar fallos o mejoras con evidencia; exige Phoenix arriba."
---

### Herramienta: REPORT_FEEDBACK

- **Descripción**: Úsala para abrir feedback hacia `venturars/delivery-workflow` a partir de una traza local de Phoenix. Hace esto:
  - Comprueba que Phoenix local responde en la dirección de `PHOENIX_COLLECTOR_ENDPOINT` del `.env`.
  - Lee los spans del proyecto `delivery-workflow`, los agrupa por traza, toma la más reciente o la de `--trace-id` y arma un borrador estructurado: qué se esperaba, qué pasó, subagente, ronda, versión del paquete, herramienta y modelo. Sin transcripción completa del chat.
  - Enmascara secretos detectables y valores del `.env`.
  - Busca issues abiertas con etiqueta `feedback` en `venturars/delivery-workflow` y lista las parecidas para reutilizar o comentar.
  - Abre en el navegador `https://github.com/venturars/delivery-workflow/issues/new?title=&body=` (y `labels=feedback`). Si el cuerpo supera ~8KB en la URL, lo acorta y avisa.

  Sin Phoenix arriba, el script falla con mensaje claro y no inventa el borrador. No crea la issue por API con el token del consumidor.
- **Comando de Terminal**: `node "<carpeta de esta skill>/scripts/report-feedback.mjs" ORDEN [OPCIONES]`, desde la raíz del repositorio.

La carpeta de esta skill es la que contiene este `SKILL.md`. Rutas por herramienta: `delivery-workflow/references/tool-paths.md`. Requiere Node 24+, Phoenix local (`setup-phoenix apply`) y `gh` para la búsqueda de issues parecidas.

#### Especificación de Argumentos

1. **Orden** _(Obligatorio)_:
   - `draft`: genera el borrador, busca issues parecidas y abre la URL (salvo `--no-open`).
   - `ensure-label`: crea la etiqueta `feedback` en el repositorio destino si falta (mantenimiento de este repo).
2. **`--expected TEXTO`** _(recomendado con `draft`)_: qué se esperaba.
3. **`--happened TEXTO`** _(recomendado con `draft`)_: qué pasó.
4. **`--trace-id ID`** _(Opcional)_: traza concreta; sin ella usa la más reciente del listado.
5. **`--title TEXTO`** _(Opcional)_: título en inglés; si falta, el script propone uno corto.
6. **`--limit N`** _(Opcional)_: cuántas trazas listar (por defecto 20).
7. **`--no-open`** _(Opcional)_: no abre el navegador; solo devuelve la URL en el JSON.
8. **`--root RUTA`** _(Opcional)_: raíz del proyecto; por defecto la del repositorio git.
9. **`--repo OWNER/NAME`** _(Opcional, solo `ensure-label`)_: por defecto `venturars/delivery-workflow`.

#### Etiqueta y plantilla

- Plantilla de issue: `.github/ISSUE_TEMPLATE/feedback.yml` en este repositorio.
- Etiqueta `feedback`: `node …/report-feedback.mjs ensure-label` o `bash "<carpeta de esta skill>/scripts/ensure-feedback-label.sh" [OWNER/NAME]`.

#### Reglas de Invocación Críticas

- **Tú hablas, el script no**: El script nunca pregunta. Pregunta a la persona qué se esperaba y qué pasó, y pásalo con `--expected` y `--happened`.
- **Flujo**:
  1. Confirma que hubo monitoreo (`setup-phoenix`) y que hay trazas útiles.
  2. Pregunta qué se esperaba y qué pasó (texto corto; sin pegar el chat completo).
  3. Lanza `draft` con esos textos. Si hay `--trace-id` claro, úsalo.
  4. Muestra el borrador del JSON (`draft.body`) y la lista `similarIssues`. Si hay parecidas, ofrece reutilizar o comentar en una existente antes de abrir otra.
  5. Si `truncated` es true, avisa del recorte por límite de URL (~8KB) y pide completar el formulario en el navegador.
  6. Si el script ya abrió el navegador (`opened`), no lo vuelvas a abrir a mano salvo que falle.
- **Sin Phoenix**: Si Phoenix no está arriba o falta `PHOENIX_COLLECTOR_ENDPOINT`, comunica el error del script y para. No inventes el borrador.
- **Secretos**: el borrador ya va enmascarado; no pegues tokens ni el `.env` en el chat ni en la issue.
- **Procesamiento de respuestas**: El script escribe JSON por stdout, claves en inglés, textos para la persona en español. Si el código de salida no es 0, lee el error y comunícalo.
