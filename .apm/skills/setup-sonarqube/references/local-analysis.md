# Análisis local de SonarQube

El análisis local es un SonarQube que corre en la máquina de la persona, en `http://localhost:9000`. El servidor lo arranca ella con `docker compose -f docker-compose.sonarqube.yml up -d`. El análisis lo sube el scanner del mismo compose, con `docker compose -f docker-compose.sonarqube.yml run --rm sonar-scanner`, desde la raíz del proyecto. Nada de esto pasa por la nube ni por el forge.

## Comando repetible

```sh
docker compose -f docker-compose.sonarqube.yml run --rm sonar-scanner
```

En Linux con un UID o GID distinto de 1000, lanza el scanner con el usuario de la sesión:

```sh
USER_ID=$(id -u) GROUP_ID=$(id -g) docker compose -f docker-compose.sonarqube.yml run --rm sonar-scanner
```

El compose fija `user: ${USER_ID:-1000}:${GROUP_ID:-1000}`, y el scanner necesita crear `.scannerwork` dentro del bind mount del proyecto. Con otro UID y permisos 755 en el checkout, el análisis falla al escribir `.scannerwork`. `analyze` hereda el entorno del proceso: si lo usas en vez del comando directo, exporta `export USER_ID=$(id -u) GROUP_ID=$(id -g)` antes. El compose no cambia.

La URL del servidor la fijan dos sitios: `sonar.host.url` de `sonar-project.properties` (`http://localhost:9000`) y `SONAR_HOST_URL` del servicio `sonar-scanner` del compose (`http://sonarqube:9000`). Gana `SONAR_HOST_URL`: el escáner CLI 5.0.1 carga primero las properties del proyecto y después las variables de entorno, que las sobrescriben. El escáner corre dentro de la red del compose, donde el servidor se llama `sonarqube`; `localhost` dentro de ese contenedor sería el propio escáner. La `localhost` del properties sirve para ejecuciones desde el host y no cambia el comando repetible.

El token va en el entorno, leído de `SONAR_TOKEN` del `.env`. Nunca va como argumento ni en `sonar-project.properties`. El comando de arranque es `docker compose -f docker-compose.sonarqube.yml up -d`: no necesita token. Solo el análisis lo necesita.

El compose fija las imágenes: `sonarqube:10.6.0-community` y `sonarsource/sonar-scanner-cli:5.0.1`. El servidor publica solo en `127.0.0.1:9000`. En Linux, hay que subir `vm.max_map_count` a 262144 en el host; en Docker Desktop no hace falta.

## Qué valida `analyze` y en qué orden

`analyze` no sube nada hasta pasar todas las validaciones:

1. **Token** (código 2): `SONAR_TOKEN` en el entorno o en el `.env` de la raíz. Si falta, sale con código 2 y no llama a la API.
2. **Properties** (código 2): `sonar-project.properties` existe en la raíz y declara `sonar.projectKey`. Si falta, sale con código 2.
3. **Servidor** (código 6): `GET /api/system/status` en `http://localhost:9000` responde con `status` `UP`. Si no, sale con código 6 y recuerda el comando de arranque.
4. **Token válido** (código 6): `/api/authentication/validate` responde con `valid: true`. Si no, sale con código 6 y pide generar un token nuevo y actualizar el `.env`.
5. **Proyecto visible** (código 6): `/api/projects/search?projects=CLAVE` devuelve el proyecto de `sonar.projectKey`. Si no, sale con código 6: la clave es distinta, el token no lo ve, o el proyecto no se ha creado todavía. `analyze` no crea el proyecto: créalo antes en la UI del servidor (Projects → Create Project) con la misma clave.
6. **Scanner** (código 6): `docker compose -f docker-compose.sonarqube.yml run --rm sonar-scanner`, con el token en el entorno. Antes comprueba que el daemon de Docker y `docker compose` responden. Si el scanner falla, sale con código 6 con la cola de su salida redactada; lo escrito por `apply` queda en pie.

Los motivos de los códigos 6 llevan el token redactado. Ninguna salida imprime el token.

## Exclusiones: el scanner no respeta `.gitignore`

Lo que el scanner escanea, lo sube. Por eso `sonar-project.properties` trae `sonar.exclusions` con `.env`, `.scannerwork/**` y los directorios generados de cada ecosistema:

- Python: `.venv/**`, `venv/**`, `**/__pycache__/**`, `build/**`, `dist/**`.
- Node: `node_modules/**`, `coverage/**`, `dist/**`, `build/**`.

Revisa esa lista antes del primer análisis y añade lo que tu proyecto genere (carpetas de build, artefactos, informes). No quites `.env`. Si el proyecto guarda secretos en otro fichero, añádelo también.

## Cobertura por ecosistema

El esqueleto de tests (Python: `tests/conftest.py` y `tests/test_ejemplo.py`; Node: `tests/fixtures/ejemplo.mjs` y `tests/ejemplo.test.mjs`) se crea solo si no hay tests del ecosistema. Su test de ejemplo es autocontenido: no usa el auxiliar, que se crea aunque no se necesite.

La cobertura sale de los tests. El scanner la lee del fichero que escribe el comando de tests, y ese fichero es la ruta que declara `sonar-project.properties`.

**Python** (`pyproject.toml`, `setup.py` o `requirements*.txt`): la persona instala `pytest-cov` con el gestor de su proyecto. La skill no lo instala. Comando:

```sh
pytest --cov=<sources> --cov-report=xml:coverage.xml
```

`<sources>` es la carpeta de código de `sonar.sources` (por ejemplo, `src`, o `.` si no hay `src`). Escribe `coverage.xml` en Cobertura XML, que es el `sonar.python.coverage.reportPaths=coverage.xml`.

**Node** (`package.json`): el comando usa el runner de `node:test` y escribe LCOV en `coverage/lcov.info`:

```sh
mkdir -p coverage && node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info
```

El `mkdir -p coverage &&` es necesario: Node no crea la carpeta de destino y sin ella falla con `ENOENT`. El requisito declarado es Node 24+ (RNF-01). El comando se verificó con Node 24.24.0 y con Node 26.13.0: en ambos sale con 0 y escribe `coverage/lcov.info` con `SF`, `FN`, `DA` y `BRDA`. Si en otra versión difiere, se corrige aquí y en la cabecera de `sonar-project.properties`.

Si el proyecto tiene los dos ecosistemas, `sonar-project.properties` trae las dos rutas de cobertura.

## Límite: ecosistemas sin soporte

Go, Java y otros ecosistemas no tienen plantilla de tests ni propiedades de cobertura. `apply` escribe el compose y un `sonar-project.properties` sin propiedades de cobertura, y no crea esqueleto. La configuración de tests y de cobertura queda manual, y la persona la añade al properties y a su pipeline de tests por su cuenta.
