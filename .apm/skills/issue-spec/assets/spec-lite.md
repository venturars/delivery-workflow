## Spec

<!--
  Ciclo lite: tarea de cualquier tipo que toca como mucho tres ficheros nombrados en la issue.
  De uno a tres requisitos, cada uno con su escenario, y las tasks de una sola ronda. Si el cambio crece, pasa al ciclo completo.
-->

> Estado: **Borrador** · Creada: AAAA-MM-DD · Aprobada: —

### Requerimientos funcionales

- [ ] **RF-01:** [Qué cambia, en una frase]

### Criterios de aceptación

- **Escenario 1:** [Nombre]
  - **Dado que:** [Estado inicial]
  - **Cuando:** [Acción]
  - **Entonces:** [Resultado que se puede comprobar]

### Documentos que mandan

- `README.md`

## Plan

### Análisis de impacto

- **Archivos a modificar:**
  - `ruta/al/archivo.ext`

### Traducción a tests

<!-- Un test, o «Comprobación de la suite» si el cambio no tiene comportamiento propio (un .gitignore, una versión). -->

- **Escenario 1:** [Nombre] → `ruta/del/test::nombre_del_test`

- **Comando:** <!-- de docs/COMMANDS.md o del manifiesto del proyecto -->

## Tasks

### Fase 2: Implementación

- [ ] **TASK-01:** [El cambio del plan]
  - **Agente:** `code-developer`

### Fase 3: Verificación

<!-- `concept-tester` si el cambio solo toca ficheros .md que ningún test nombra: comprueba la documentación contra los escenarios. -->

- [ ] **TASK-02:** Escribir o ejecutar el test del plan y la suite
  - **Agente:** `code-tester`

### Fase 4: Pull request

- [ ] **TASK-03:** Generar el mensaje de commit y guardar el trozo
  - **Agente:** `orquestador`
- [ ] **TASK-04:** Pedir la revisión si la issue nombra revisores
  - **Agente:** `orquestador`
