# Revisar una pull request

`/review-pr` revisa una pull request contigo cuando lo pides, tuya o de otra persona. La revisan dos agentes con modelos distintos y un tercero decide el resultado. Usa el token del [fichero `.env`](INSTALLATION.md#el-fichero-env), en GitHub y en [GitLab](GITLAB.md). En GitLab, la pull request es el merge request. Lánzala en un chat nuevo: el chat de una issue ya lleva su contexto. Los pasos que sigue el agente están en la skill [`review-pr`](../.apm/skills/review-pr/SKILL.md).

## Antes de la primera revisión

1. Instala el paquete (`apm install`), que deja la skill y los agentes.
2. Ejecuta `/configure-models` y comprueba que `pr-reviewer` y `pr-second-reviewer` llevan modelos distintos ([Modelos de los agentes](MODELS.md)).

## Cómo se lanza

| Escribes | Qué revisa |
|---|---|
| `/review-pr` | La pull request de la rama en la que estás. Si no estás en ninguna, pide el número. |
| `/review-pr N` | La pull request número `N`. |
| `/review-pr URL` | La pull request de esa dirección. |

Cambia `N` y `URL` por los de tu pull request. Por ejemplo, `/review-pr 12` o `/review-pr https://github.com/equipo/proyecto/pull/12`. El número y el proyecto son inventados.

La dirección tiene que ser del proyecto en el que estás. La de otro proyecto se rechaza sin revisar nada.

En Codex es `$review-pr`. También puedes pedirla a [`/delivery-workflow`](../README.md#uso): «Revisa la PR 12».

## Checks

La revisión empieza por los checks: los de GitHub Actions o los del pipeline de GitLab. Si alguien sube cambios antes de que empiecen los agentes, vuelve a leerlos. Cuando los checks y las comprobaciones locales permiten seguir, `review-pr` consulta SonarQube local antes de lanzar los agentes. Si encuentra problemas graves en líneas añadidas, muestra la lista y para; solo sigue si lo pides, y publicar una advertencia en la pull request de otra persona requiere confirmación. Sin graves, pasa hasta 30 problemas restantes a los encargos de los agentes. Si SonarQube no está disponible, informa del motivo y continúa.

| Estado | Qué pasa |
|---|---|
| Alguno falla | Explica cómo repararlo, pregunta si quieres rechazar la pull request y para. Con tu sí, en la de otra persona pide cambios; en la tuya deja un comentario y la pasa a draft. Sin tu sí no publica nada. Cada commit se rechaza una sola vez. |
| Alguno sin terminar | Lo dice y para. |
| GitLab está parado en un paso manual | No rechaza: nombra el paso, pide lanzarlo y para. |
| Alguno cancelado y ninguno fallido | No rechaza: nombra los cancelados, pide relanzarlos y para. |
| Ninguno ha terminado bien | Lo dice y para. En algunos proyectos los checks no corren en draft. |
| En GitHub, el proyecto no tiene workflows activos | Dice `sin checks que decidan`. Si el `HEAD` local es el commit de la pull request, ejecuta antes de los revisores el script de comprobaciones de `delivery-workflow`: con `fail`, nombra el comando que falló y corta como con los checks en rojo, sin lanzar agentes; si no, sigue con la revisión. En otro commit, dice «sin CI y sin comprobación local» y sigue con la revisión. Un workflow desactivado no cuenta como activo, ni uno dinámico de GitHub que no vive en `.github/workflows/`, como CodeQL o Dependabot. Los checks de otras apps, como los de seguridad, no deciden. |
| En verde | Sigue con la revisión. |

## Los tres agentes

| Agente | Qué hace | Qué devuelve al chat |
|---|---|---|
| `pr-reviewer` | Revisa el cambio con un modelo. | Como mucho 5 líneas: la ruta de su reporte, cuántos puntos hay que arreglar y cuántos son opcionales, y los ficheros sin revisar. |
| `pr-second-reviewer` | Revisa lo mismo con otro modelo, sin ver lo que encuentra el primero. | Lo mismo que `pr-reviewer`. |
| `pr-judge` | Lee los reportes de los dos, comprueba sus puntos contra el código, junta los repetidos, resuelve las contradicciones, descarta los que el código no sostiene y entrega una sola lista. | La ruta de su reporte, la tabla del resumen con una línea por punto, cuántos puntos descartó y los ficheros sin revisar. |

Los dos que revisan comprueban que el cambio responde a la issue, la calidad del código y la coherencia con el proyecto. Leen la lista de ficheros cambiados y después cada fichero, por tramos si hace falta, y dicen cuáles no han revisado.

Cada agente escribe su reporte completo en un fichero: `pr-reviewer.md`, `pr-second-reviewer.md` y `pr-judge.md`. Cada ejecución crea una carpeta temporal exclusiva `review-pr-<N>-<commit>-<único>` fuera del repositorio, con el número de la pull request y el commit revisado. Dos revisiones simultáneas del mismo commit conservan sus propios informes. Los reportes no se publican en el forge.

Cada punto del reporte empieza por `### Problema N`, y la revisión lee del fichero del juez un punto cada vez, cuando te lo explica. Si un agente no puede escribir su fichero, devuelve el reporte completo en el chat y la revisión usa ese texto.

Los tres no publican, no editan el código y no lo ejecutan. Su única escritura es su fichero de reporte.

Cada revisión lanza tres agentes, así que consume más que una con uno solo.

### Con un solo modelo

Si los dos que revisan no tienen modelo, o tienen el mismo, la revisión lo dice, recomienda `/configure-models` y pregunta si sigue con uno solo. Con tu sí, revisa `pr-reviewer`, no se lanza `pr-judge`, los puntos se leen del fichero de `pr-reviewer` y el resultado indica que fue con un solo modelo.

La comprobación compara los nombres escritos en los agentes. No puede saber qué modelo usa la herramienta al lanzarlos: dos nombres distintos pueden ser el mismo modelo, y Cursor usa el del chat sin avisar si no reconoce un nombre ([Cómo se recomienda](MODELS.md#cómo-se-recomienda)).

## Resultado y decisión

La revisión va en el idioma del chat. El código, las rutas y los encabezados de los comentarios no se traducen.

1. Si hay ficheros sin revisar, los nombra. Dice cuántos puntos descartó `pr-judge` y da el motivo si lo pides.
2. Enseña un resumen: qué puede pasarte, cómo se arregla y qué importancia tiene cada punto.
3. Explica un problema cada vez, como a una persona junior: un ejemplo, qué pasa hoy y qué debería pasar, ficheros, líneas y arreglo.
4. Preguntas lo que no entiendas y decides punto por punto.
5. Por lo que se quede sin cambiar, sugiere un comentario `## Advertencia de revisión`, que no cuenta como cambio pedido.

Un punto o una advertencia que habla de un fragmento concreto se publica como comentario en esa línea del código, en una sola revisión. Lo que no depende de una línea va en el resumen de esa revisión.

Si un agente falla, o su fichero de reporte falta o está vacío y no devolvió el reporte en el chat, la revisión lo dice y pregunta si lo repite. No presenta como completa una revisión a medias.

## Final

- **Team mode:** si la pull request es de otra persona, ofrece publicar los puntos que elijas, cada uno en su línea. Pide cambios solo si tú lo pides. Después te recomienda avisar a mano a la otra parte.
- **Simple mode:** si es la pull request de la tarea abierta, los cambios que aceptes siguen «La PR pide cambios» del [flujo](../README.md#uso) y [SIMPLE-MODE.md](SIMPLE-MODE.md). Los de otra pull request solo se listan.

## Límites

- Los comentarios, los rechazos y los cambios pedidos se publican solo si los confirmas. Los agentes no piden cambios por su cuenta.
- La revisión no aprueba, no retira un rechazo, no edita código y no avisa a nadie.
- Un rechazo lo retira la persona: saca su pull request de draft, aprueba o descarta la revisión en GitHub, o resuelve el hilo en GitLab.
