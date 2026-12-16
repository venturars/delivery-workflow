## Plan

### Análisis de impacto

- **Archivos a modificar:**
  - `ruta/al/archivo_1.ext`
- **Archivos a crear:**
  - `ruta/al/nuevo_archivo.ext`

### Diseño técnico

<!-- Funciones a crear, firmas, tipos o cambios en los contratos que ya usa el proyecto. Las operaciones nuevas, con los términos del negocio que ya usa el código. -->

### Estrategia de testing

<!--
  Di qué tipos aplican a este cambio y con qué framework del proyecto.
  Lógica de negocio son los escenarios de la spec.
  Si hace falta UI o punta a punta y el proyecto no tiene framework, propón uno aquí.
-->

- **Unitarios:** <!-- framework, o «No aplica» -->
- **Lógica de negocio:** <!-- framework, o «No aplica» -->
- **UI:** <!-- framework, o «No aplica» -->
- **Punta a punta:** <!-- framework, o «No aplica» -->
- **Comando:** <!-- de docs/COMMANDS.md o del manifiesto del proyecto -->

### Riesgos y mitigaciones

- **Riesgo:** [Ej: romper compatibilidad hacia atrás] → **Mitigación:** [Ej: mantener la ruta anterior]

### Capas

<!-- Solo si docs/ARCHITECTURE.md define capas. Qué capa cambia y a cuál llama. Si no, «No aplica». -->

### Traducción a tests

<!--
  Cada nombre de escenario de la spec apunta a un test o a «Comprobación de concepto».
  El test lo escribe code-tester y comprueba estructura o comportamiento: secciones presentes,
  claves, tipos, valores, que git ignore un fichero. No compara la redacción.
  Un escenario sobre documentación o prosa va a «Comprobación de concepto», sin test.
-->

- **Escenario 1:** [Nombre] → `ruta/del/test::nombre_del_test`
- **Escenario 2:** [Nombre] → Comprobación de concepto

### Comprobación de concepto

<!--
  Qué tiene que decir la documentación para coincidir con el código: «el README explica cómo
  copiar las plantillas». Describe el contenido, no la frase exacta. Un texto literal solo si
  la issue lo pide o es un contrato. No es un test: lo revisa concept-tester.
-->

- **Documento:** `docs/<fichero>.md`
  - **Tiene que decir:** [Qué explica el documento]
  - **Código:** `ruta/al/fichero.ext`

### Estilo

<!-- Las reglas de docs/STYLE.md que este cambio toca, y el linter o formateador del proyecto. Si no hay, «No aplica». -->

### Ronda 1

<!--
  Si el cambio tiene más de una ronda de código, detalla cada ronda bajo «### Ronda N» (de 1 a 7).
  issue-spec read --round N filtra por audiencia: code-developer (análisis, diseño y su ronda),
  code-tester (además estrategia y traducción a tests), cierre (análisis, diseño y comprobación de concepto).
  --task TASK-NN infiere la audiencia del agente de la task; --audience la fija explícitamente.
-->
