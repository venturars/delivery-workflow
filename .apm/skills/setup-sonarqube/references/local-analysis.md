# Análisis local de SonarQube

El análisis local es un SonarQube que corre en la máquina de la persona, en `http://localhost:9000`. El servidor lo arranca ella con `docker compose -f docker-compose.sonarqube.yml up -d`. El análisis lo sube el scanner del mismo compose, con `docker compose -f docker-compose.sonarqube.yml run --rm sonar-scanner`, desde la raíz del proyecto. Nada de esto pasa por la nube ni por el forge.

## Primer arranque del servidor

En una instancia nueva, el primer login en `http://localhost:9000` es con usuario `admin` y contraseña `admin`. SonarQube fuerza el cambio de contraseña al entrar. La instancia es local (`127.0.0.1`): la contraseña solo protege esa instancia.

El recorrido hasta el primer análisis es:

1. **Arranque:** `docker compose -f docker-compose.sonarqube.yml up -d`.
2. **Token:** en My Account → Security, genera un token. Cualquiera de los tres tipos vale para el scanner; el User token es el recomendado, porque actúa con los permisos de la cuenta. Pégalo como valor de la clave `SONAR_TOKEN=` del `.env` del proyecto; nunca lo pases por el chat.
3. **Proyecto:** en Projects → Create project, crea el proyecto con la misma clave exacta que `sonar.projectKey`. `analyze` no lo crea: si no existe, sale con código 6 aunque el token sea válido.

`apply` devuelve estos pasos en `primeros_pasos`, junto a `siguiente`, para que el agente que lo lanza los comunique sin depender de memoria. El script no pregunta ni imprime secretos: solo describe el recorrido.

## Comando repetible

```sh
docker compose -f docker-compose.sonarqube.yml run --rm sonar-scanner
```

En Linux con un UID o GID distinto de 1000, lanza el scanner con el usuario de la sesión:

```sh
USER_ID=$(id -u) GROUP_ID=$(id -g) docker compose -f docker-compose.sonarqube.yml run --rm sonar-scanner
```

El compose fija `user: ${USER_ID:-1000}:${GROUP_ID:-1000}`, y el scanner necesita crear `.scannerwork` dentro del bind mount del proyecto. Con otro UID y permisos 755 en el checkout, el análisis falla al escribir `.scannerwork`. `analyze` hereda el entorno del proceso: si lo usas en vez del comando directo, exporta `export USER_ID=$(id -u) GROUP_ID=$(id -g)` antes. El compose no cambia. Los artefactos que el scanner escribe en `.scannerwork/` quedan fuera de git si `apply` preparó la carpeta con su `.gitignore` interno.

La URL del servidor la fijan dos sitios: `sonar.host.url` de `sonar-project.properties` y `SONAR_HOST_URL` del servicio `sonar-scanner` del compose. El properties que escribe `apply` declara `sonar.host.url=http://sonarqube:9000`, que es el nombre del servicio del servidor en la red del compose, y el compose declara `SONAR_HOST_URL: http://sonarqube:9000`. En `sonar-scanner-cli` 5.0.1 las properties del proyecto ganan a `SONAR_HOST_URL` del entorno: la variable no las sobrescribe. Por eso el valor del properties es el que manda en el scanner y `analyze` funciona sin editar nada a mano. Si un properties editado a mano conserva `http://localhost:9000`, cámbialo a `http://sonarqube:9000` o quita la línea `sonar.host.url`: dentro del contenedor del scanner, `localhost` sería el propio escáner. La UI y la API desde el host siguen en `http://localhost:9000`.

El compose fija las imágenes: `sonarqube:10.6.0-community` y `sonarsource/sonar-scanner-cli:5.0.1`. El servidor publica solo en `127.0.0.1:9000`. En Linux, hay que subir `vm.max_map_count` a 262144 en el host; en Docker Desktop no hace falta.

## Token, .env y .scannerwork

`apply` prepara el trabajo de secretos sin escribir ningún valor:

- Crea el `.env` si no existe con la clave vacía `SONAR_TOKEN=`. Si existe y le falta la clave, la añade al final respetando el resto del fichero y su valor si ya lo tiene. Nunca escribe un valor del token.
- Documenta `SONAR_TOKEN` comentada en `.env.example`, creándolo si falta con la cabecera de copia. Si el fichero ya menciona `SONAR_TOKEN`, no lo cambia. `.env.example` es versionado y no lleva valor.
- Crea `.scannerwork/` con un `.gitignore` interno que contiene `*` y la marca de la skill, para que los artefactos del scanner no aparezcan en git. No toca el `.gitignore` de la raíz del proyecto. `.scannerwork/**` sigue en `sonar.exclusions`.

`detect` expone el estado de `SONAR_TOKEN` en `envFile.sonarTokenState`: `set` si tiene valor, `empty` si la clave está vacía y `absent` si la clave no está. `envFile.sonarTokenInEnv` es `true` solo cuando el estado es `set`. En `empty`, `envFile.sonarTokenDetail` pide pegar el token generado en SonarQube como valor de `SONAR_TOKEN=` en el `.env`. `detect` nunca devuelve el valor del token. Si `envFile.envInGitignore` es `false`, el `.env` tiene que añadirse a `.gitignore` antes de nada.

`reset` quita los ficheros con la marca y el hash intactos y conserva los editados o sin marca con aviso. Con `.scannerwork/`, quita la carpeta si solo contiene el `.gitignore` íntegro de la skill o está vacía; si tiene contenido del scanner o un `.gitignore` editado o sin marca, conserva la carpeta y su `.gitignore` y lo avisa. `reset` no toca el `.env` ni el `.env.example`: el token es de la persona.

El token va en el entorno o se lee de `SONAR_TOKEN` del `.env`. Nunca va como argumento ni en `sonar-project.properties`. El comando de arranque es `docker compose -f docker-compose.sonarqube.yml up -d`: no necesita token. Solo el análisis lo necesita.

## Qué valida `analyze` y en qué orden

`analyze` no sube nada hasta pasar todas las validaciones:

1. **Token** (código 2): `SONAR_TOKEN` en el entorno o en el `.env` de la raíz. Si falta, sale con código 2 y no llama a la API. Si el entorno no lo trae y la clave del `.env` está vacía, sale con código 2 con un mensaje que nombra `SONAR_TOKEN` y pide pegar el token generado en SonarQube, también sin llamar a la API. Si el entorno trae el token, se usa aunque la clave del `.env` esté vacía.
2. **Properties** (código 2): `sonar-project.properties` existe en la raíz y declara `sonar.projectKey`. Si falta, sale con código 2.
3. **Servidor** (código 6): `GET /api/system/status` en `http://localhost:9000` responde con `status` `UP` y el puerto lo publica el contenedor gestionado de este proyecto. Si nada responde o no está `UP`, sale con código 6 y recuerda el comando de arranque. Si el 9000 lo publica un contenedor de otro compose o un servicio ajeno (`server.owner` `other-compose` o `foreign`), sale con código 6 antes de validar el token y el proyecto y sin lanzar el scanner, diciendo que el 9000 responde un SonarQube que no es el de este proyecto y que el token y el proyecto de este proyecto no están ahí. Si no se pudo comprobar con Docker qué contenedor lo publica (`owner` `unknown`), sale con código 6 antes de token y proyecto: con el motivo de Docker si el daemon no responde o falta `docker compose`, o con el motivo de estado desconocido si Docker responde y falló `docker ps`/`docker inspect`.
4. **Token válido** (código 6): `/api/authentication/validate` responde con `valid: true`. Si no, sale con código 6 y pide generar un token nuevo y actualizar el `.env`.
5. **Proyecto visible** (código 6): `/api/projects/search?projects=CLAVE` devuelve el proyecto de `sonar.projectKey`. Si no, sale con código 6: la clave es distinta, el token no lo ve, o el proyecto no se ha creado todavía. `analyze` no crea el proyecto: créalo antes en la UI del servidor (Projects → Create project) con la misma clave.
6. **Scanner** (código 6): `docker compose -f docker-compose.sonarqube.yml run --rm sonar-scanner`, con el token en el entorno. Antes comprueba que el daemon de Docker y `docker compose` responden. Si el scanner falla, sale con código 6 con la cola de su salida redactada; los fallos de red del scanner Java (`ConnectException`, `Failed to connect`, `can not be reached`, `UnknownHostException`) y los errno de Node se clasifican como motivo de red (`El scanner no llegó al servidor: revisa la red y que el servidor esté arriba.`), y un fallo no reconocido mantiene el genérico `El scanner falló.`. No imprime el stdout completo ni el token. Lo escrito por `apply` queda en pie.

Los motivos de los códigos 6 llevan el token redactado. Ninguna salida imprime el token.

## Convivencia entre proyectos

Con la arquitectura actual, el servidor es el compose de cada proyecto publicado en `127.0.0.1:9000`. El puerto 9000 es uno: solo un servidor corre a la vez (turno del puerto). Cada proyecto tiene sus propios volúmenes, su proyecto y su token, y no comparte servidor con otro; si el 9000 lo ocupa otro proyecto o un SonarQube montado a mano, este proyecto espera a que se libere o se para el otro servidor.

`detect` identifica quién ocupa el 9000 en `server.owner`: `none` si ningún contenedor publica el 9000 y nada responde en el puerto, `managed` si es el contenedor gestionado de este proyecto, `other-compose` si es un contenedor de otro compose, `foreign` si es un servicio ajeno no gestionado y `unknown` si no se pudo comprobar con Docker y el 9000 responde. Cuando el dueño no es el de este proyecto, `server.motivo` nombra el estado (contenedor de otro compose o servicio ajeno). `analyze` y `gate` avisan de servidor ajeno antes de lanzar el scanner, porque el token y el proyecto de este proyecto no están ahí.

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
