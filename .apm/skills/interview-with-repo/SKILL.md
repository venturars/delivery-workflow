---
name: interview-with-repo
description: "Entrevista en tandas de preguntas para afilar un cambio que vive en este repositorio, leyendo el código en vez de preguntar lo que ya responde. La llama help-me-to-think."
---

### Herramienta: INTERVIEW_WITH_REPO

- **Descripción**: Úsala cuando el cambio vive en este proyecto. Va la primera. Si al terminar quedan decisiones que el proyecto no responde, `help-me-to-think` sigue con `interview-free`. Para crear la issue, la rama o la pull request, usa los subagentes `manage-issue`, `manage-branch` o `manage-pr`.
- **Inspiración**: [grill-with-docs](https://www.skills.sh/mattpocock/skills/grill-with-docs), de Matt Pocock. Esta versión cambia la forma: tandas de preguntas con respuesta recomendada, y deja el resultado en el resumen en vez de en ficheros. La original no hace falta instalarla.

#### Cómo entrevistar

1. Haz las preguntas que necesites en cada tanda, cada una con su respuesta recomendada. Espera las respuestas antes de la tanda siguiente.
2. Si la respuesta está en el repositorio, léelo y no preguntes eso.
3. Cuando un término quede claro, dilo con las palabras del proyecto.
4. Devuelve qué hay que hacer, cómo se comprueba y qué decisiones no están en el proyecto. Deja los términos y las decisiones en ese resumen, no en ficheros de glosario ni de decisión. El resumen único lo cierra `help-me-to-think` cuando ya no quede otra entrevista.
