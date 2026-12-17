---
name: setup-sonarqube
description: "Activa un SonarQube local en el proyecto con compose, configuración y esqueleto de tests. Úsala si la persona quiere análisis local; `review-pr` consulta `gate` antes de lanzar los revisores IA. Sin ella, `apm install` no añade nada."
---

### Herramienta: SETUP_SONARQUBE

- **Descripción**: Úsala para activar un SonarQube local en el proyecto que la lanza: escribir `docker-compose.sonarqube.yml` y `sonar-project.properties`, crear el esqueleto de tests si no hay, y analizar por compose. `review-pr` ejecuta `gate` antes de lanzar revisores IA. Sin esta skill no se añade ningún fichero de SonarQube. No hay SonarCloud, ni workflow de GitHub Actions, ni secretos de repositorio.
- **Comando de Terminal**: `node "<carpeta de esta skill>/scripts/setup-sonarqube.mjs" ORDEN [OPCIONES]`, desde la raíz del repositorio. La carpeta de esta skill es `setup-sonarqube`, la que contiene este `SKILL.md`.

El script no instala nada: no instala Docker, ni Java, ni el servidor, ni `pytest-cov`. Requiere Node 24+. `detect` y `apply` solo escriben ficheros; `analyze` y `gate` necesitan Docker con `docker compose`. Las rutas que se citan son las del repositorio, no las del paquete instalado.

#### Especificación de Argumentos

1. **Orden** _(Obligatorio)_:
   - `detect`: no escribe nada. Devuelve el ecosistema (`python`, `node`, `otro` o ninguno), el estado de `sonar-project.properties`, de `docker-compose.sonarqube.yml` y del esqueleto de tests (`ausente`, `igual` o `editado`), si `SONAR_TOKEN` está en el `.env` (`envFile.sonarTokenInEnv`, sin su valor), si el `.env` está en `.gitignore` (`envFile.envInGitignore`), el estado de Docker (`docker.daemon` y `docker.compose`) y si el servidor responde en `http://localhost:9000` (`server.up`). Cada punto trae su motivo cuando no está listo.
   - `apply`: escribe `docker-compose.sonarqube.yml`, `sonar-project.properties` y, si el proyecto no tiene tests del ecosistema, el esqueleto de tests. Cada fichero trae su `result`: `creado`, `igual`, `actualizado` o `conservado`. Repetirlo es seguro y converge. Requiere `--project-key`. No arranca el servidor, no ejecuta el scanner, no fija secretos y no hace commit, push ni PR. No escribe ni crea el `.env`. Solo lee el `.env` para sus avisos (token ausente o `.env` fuera de `.gitignore`), sin imprimir el token.
   - `reset`: quita los ficheros con la marca de la skill y el hash intacto (compose, properties y esqueleto de tests que no se han editado). Conserva y avisa de los editados o sin marca. No quita tests ajenos ni carpetas con contenido, y quita `tests/` solo si queda vacía. Cada elemento trae su `result`: `quitado`, `ausente` o `conservado`. No hace commit.
   - `analyze`: sube el análisis al servidor local. Valida antes de lanzar nada y después corre el scanner por compose. Sale con código 2 si falta `SONAR_TOKEN`, sin llamar a la API, y con código 6 si falla cualquier validación o el scanner, con el motivo y el token redactado.
   - `gate`: comprueba el análisis local y devuelve en JSON los problemas abiertos en líneas añadidas entre `--base` y `--head`. Acepta `--base`, `--head` y `--timeout` solo en esta orden. El uso, los pasos y la clasificación están en [la referencia del gate](references/review-gate.md).
2. **`--project-key CLAVE`** _(Obligatorio en `apply`)_: el `sonar.projectKey`. No es un secreto: puede ir por el chat. Letras, números y «_ . : -», empezando por letra o número.
3. **`--root RUTA`** _(Opcional)_: raíz del proyecto; por defecto la del repositorio git o el directorio actual si no hay git.

Las opciones retiradas (`--host-url`, `--organization`, `--via` y `--skip-snapshot`) salen con código 2 y el motivo, sin escribir nada. `--base`, `--head` y `--timeout` solo se aceptan con `gate`.

#### Flujo

0. **Servidor local y token.** Antes de pedir nada, lanza `detect`. Si `envFile.envInGitignore` es `false`, avísalo antes de pedir el token: `.env` tiene que estar en `.gitignore`.
1. **Arranque.** La persona arranca el servidor con `docker compose -f docker-compose.sonarqube.yml up -d`. Si `detect` dice que Docker o el servidor no están listos, dilo y guíala para arrancarlo; no lo arranques tú.
2. **Token.** La persona genera el token en su SonarQube local (My Account → Security) y lo copia a su `.env` como `SONAR_TOKEN=…`. El token nunca pasa por el chat ni lo escribes tú. Si el `.env` no lo tiene, `detect` lo marca como `sonarTokenInEnv: false`.
3. Pregunta `sonar.projectKey`. Puede ir por el chat. Sugerencia: si el proyecto es `owner/repo`, la clave `owner_repo`.
4. Lanza `apply --project-key CLAVE` y muestra la tabla con el `result` de cada fichero y los avisos. Si el ecosistema es `otro`, di que los tests y la cobertura quedan manuales. Si `apply` falla, di qué quedó escrito y propón repetirlo.
5. **Proyecto en el servidor.** Antes de `analyze`, la persona crea el proyecto en su SonarQube local con la misma clave que `sonar.projectKey`, en la UI (Projects → Create Project). `analyze` no crea el proyecto: si no existe, sale con código 6, aunque el token sea válido.
6. Con el servidor arriba, el token en el `.env` y el proyecto creado, lanza `analyze`. Muestra el resultado. Si sale con código 2 o 6, lee el motivo y comunícalo; no reintentes a ciegas. Si el host es Linux y su UID o GID no son 1000, `analyze` hereda el entorno: exporta antes `export USER_ID=$(id -u) GROUP_ID=$(id -g)`, o lanza el scanner directamente con `USER_ID=$(id -u) GROUP_ID=$(id -g) docker compose -f docker-compose.sonarqube.yml run --rm sonar-scanner`. El compose fija `user: ${USER_ID:-1000}:${GROUP_ID:-1000}` y el scanner necesita crear `.scannerwork` en el bind mount del proyecto; con otro UID y permisos 755 el análisis falla al escribir `.scannerwork`.
7. Recuérdale que el análisis corre solo por el compose del scanner y que las exclusiones del `sonar-project.properties` son suyas: el scanner no respeta `.gitignore`.

#### Ecosistemas y esqueleto de tests

- **Python** (`pyproject.toml`, `setup.py` o `requirements*.txt`): `sonar.python.coverage.reportPaths=coverage.xml`. La cabecera del properties trae el comando de pytest con cobertura. El esqueleto son `tests/conftest.py` y `tests/test_ejemplo.py`. El test de ejemplo no usa `conftest.py`: solo `tmp_path`. El auxiliar se crea aunque no se necesite. La persona instala `pytest-cov` con el gestor de su proyecto; la skill no lo instala.
- **Node** (`package.json`): `sonar.javascript.lcov.reportPaths=coverage/lcov.info`. La cabecera trae el comando de `node:test` con cobertura. El esqueleto son `tests/fixtures/ejemplo.mjs` y `tests/ejemplo.test.mjs`. El test de ejemplo no importa `fixtures/ejemplo.mjs`: define su configuración inline. El auxiliar se crea aunque no se necesite.
- Si un proyecto tiene `test_*.py` o `*.test.mjs` bajo `tests/`, no se crea esqueleto y no se toca nada.
- El esqueleto solo comprueba algo trivial del propio esqueleto. No hay tests de negocio: escribirlos es tarea de la persona.
- **Otro ecosistema** (Go, Java u otros): se escribe el compose y un properties sin propiedades de cobertura. No hay esqueleto. Los tests y la cobertura quedan manuales.

Los comandos exactos de análisis y cobertura están en `references/local-analysis.md`.

#### Reglas de Invocación Críticas

- **Tú hablas, el script no**: El script nunca pregunta. Las preguntas las haces tú y le pasas las respuestas como opciones.
- **El token nunca pasa por el chat**: La persona lo genera en su SonarQube local y lo añade a su `.env` ella misma. El script lo lee del entorno o del `.env` y nunca lo imprime ni lo escribe en un fichero del proyecto.
- **La skill no instala nada**: Ni el servidor, ni Docker, ni dependencias de test. Si falta algo, lo dices y la persona lo instala.
- **No hay Cloud, workflow ni secretos de repositorio**: No se usa `gh`, `FORGE_TOKEN`, GitHub Actions ni SonarCloud.
- **Los ficheros editados se conservan**: Un fichero sin marca o con el hash roto cuenta como editado y no se pisa; dilo.
- **Procesamiento de respuestas**: El script escribe JSON por stdout, con las claves en inglés. Los textos para la persona van en español. Si el código de salida no es 0, lee el error y comunícalo. Usa solo lo que devuelve el script.
