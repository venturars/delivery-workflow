# Guía de redacción

Quien lee es una persona junior. Construyó este código con ayuda de IA y sabe ejecutarlo, pero aún no sabe explicarlo. El mapa tiene que ayudarle a explicarlo.

## Voz

- Palabras llanas y frases cortas. Explica un término la primera vez que aparece, o llévalo al glosario.
- Di qué hace el código antes de cómo lo hace.
- Sé concreto. Nombra la función real, el fichero real y el valor real, por ejemplo «min_score 65, de `templates/criteria.example.yaml:12`».
- Sin palabras de marketing («potente», «robusto», «sin fisuras») y sin especular sobre intenciones salvo que lleven `guess`.
- Nombra el patrón cuando el repo usa uno: ports and adapters, inyección de dependencias, una máquina de estados o grafo, un repositorio, caché. Y enseña dónde está, con refs.

## Qué entra

- **Ficheros.** Los 15–40 que cargan con la lógica. Sáltate los `__init__` triviales, el código generado, los lockfiles y los tests, salvo que enseñen algo.
- **Funciones.** Las que hay que entender para seguir un flujo, normalmente 1–5 por fichero. Usa la firma de la encuesta y escribe `in`, `out` y `does` tras leer el cuerpo.
- **Capas.** Si el repo declara capas (import-linter, docs, nombres de carpeta), úsalas. Si no, agrupa por carpeta o responsabilidad y dilo en `big_picture`. Formas habituales: ports and adapters (dominio / aplicación / infraestructura), una API por capas (rutas → controladores → servicios → acceso a datos), una app de UI (páginas/rutas → componentes → hooks/estado → cliente de API). En un monorepo, las áreas (p. ej. `backend`, `web`) suelen ir primero y las capas dentro.
  - **Partir una capa documentada.** Cuando la documentación nombra una capa demasiado ancha para colorear un flujo con provecho (un `lib/` con consultas a la base de datos y reglas de negocio a la vez, y todos los pasos del mismo color), pártela en subcapas con ids que conserven el nombre documentado (`lib-data`, `lib-rules`), y di en el `role` de cada subcapa a qué capa documentada pertenece. No inventes capas que el código no muestre.
- **Glosario.** Añade cada librería externa de los manifiestos que el código importe de verdad, más cada concepto que necesite quien lee (una interfaz, middleware, un alias de rutas, una migración de ORM, componente server vs client, …). Lo importante es `why_here`: por qué este repo la usa, no qué es la librería en general. Pon `source` a `docs` si la comprobaste en su documentación, y a `code` si no.
- **Unknowns.** Lista lo que te saltaste. Ser honesto con los huecos es parte del mapa.

## Flujos

- **Elegir flujos en una app grande.** Muchas rutas o acciones, y como mucho 3 flujos trazados. Elige por: (1) aquel del que va el README o la pantalla principal; (2) uno que escriba datos (crear, importar, generar), porque cruza más capas; (3) uno que llame a un servicio externo (una API, un modelo de IA, correo) o que traiga un finding. Sáltate los flujos que repitan la forma de uno trazado (otro CRUD). Lista 3–8 de los saltados en `other_flows`, cada uno con dónde empieza y por qué importa, para que quien lea pueda trazarlos solo.
- Sigue la ruta de llamadas real, empezando donde actúa la persona: un comando de CLI, una ruta HTTP, un trabajo programado.
- Cada paso es una tarjeta de tres columnas: llénalas todas.
  - **Qué pasa:** 2–5 bullets cortos (`what` como lista). Un hecho por bullet, en forma de «quién hace qué a quién». Nombra la función real, los valores reales (límites, umbrales, temperature, formatos) y qué se guarda o devuelve. No metas varios hechos en una frase a base de comas. Cada bullet corto (una frase, 25 palabras como mucho); si necesita más, son dos hechos.
  - **Funciones a leer:** la cadena de llamadas de este paso, hasta 4 en orden de llamada, cada una con `in` y `out` en pocas palabras. Cualifica el nombre con su módulo o clase (`rubric.weighted_total`), para que quien lee sepa dónde mirar.
  - **In y out:** `in`/`out` del paso entero, en llano. Después **Si algo sale mal:** `on_fail` con 1–3 bullets, cada uno nombrando el error y qué hace entonces el programa.
  - **Ejemplo trabajado** (`example`) solo en el paso que calcula o transforma algo: números reales o una entrada y salida reales. Sáltalo en pasos que solo llaman o muestran.
  - Un bullet que infirieras en vez de leerlo puede ser `{"text": "…", "guess": true}`.
  - Los valores reales salen del código y las plantillas commiteadas, nunca de la config ni los datos privados de la persona.
- Háblale a quien lee («tu perfil», «tus criterios») cuando la herramienta trabaja con sus datos.
- Un término que un junior pueda no conocer (salida estructurada, middleware, un alias de rutas, una migración) recibe una explicación corta en el bullet o su entrada en el glosario.
- Da una `layer` a cada paso. La línea del flujo colorea cada punto por su capa, y quien lee ve la corrida moverse por la arquitectura. Elige la capa donde ocurre el trabajo real del paso, no el fichero que solo lo despacha: un nodo de infraestructura que llama a una regla de puntuación de aplicación es un paso de aplicación.
- Si el flujo se ramifica, describe la rama principal y menciona la otra en `what`.
- Un `example` trabajado con números reales (una puntuación calculada paso a paso) enseña más que prosa.

### Paso modelo

Este paso es el listón a igualar. Viene de un mapa hecho a mano de otro repo, un puntuador de ofertas:

```json
{"title": "Puntuar con Ollama", "layer": "application",
 "what": [
   "`OllamaScorer.score` manda el perfil, los criterios y la oferta al modelo local a temperature 0: la misma oferta recibe la misma respuesta.",
   "La respuesta tiene que casar con un esquema Pydantic: cinco notas de 0 a 10, cada una con su motivo. `salary` puede ser null.",
   "`to_ranked` tira la nota de salario cuando la oferta no lo muestra, y `weighted_total` convierte las notas en un total de 0 a 100.",
   "La oferta se guarda en el almacén como `scored`."],
 "functions": [
   {"name": "OllamaScorer.score", "ref": "…", "in": "oferta, perfil, criterios", "out": "SubScores"},
   {"name": "daily_steps.to_ranked", "ref": "…", "in": "oferta, SubScores", "out": "RankedJob"},
   {"name": "rubric.weighted_total", "ref": "…", "in": "SubScores, pesos", "out": "float 0–100"}],
 "in": "Ofertas abiertas.", "out": "Ofertas puntuadas con sus totales.",
 "example": "stack 8, seniority 7, workplace 9, sin salario, tamaño de empresa 6 → (40·8 + 20·7 + 20·9 + 8·6) ÷ 88 × 10 = 78.2",
 "on_fail": [
   "El modelo devuelve una mala respuesta: `InvalidScoreError`, la oferta se anota y se salta.",
   "Ollama caído: `ScorerUnavailableError` para la corrida."]}
```

El idioma no importa; la forma sí. El mismo listón para un paso de una API web (ejemplo genérico):

```json
{"title": "Crear el pedido", "layer": "services",
 "what": [
   "`orderService.create` comprueba primero que el carrito no está vacío; un carrito vacío lanza `ValidationError`.",
   "Calcula el total desde las líneas del carrito: precio × cantidad, más el 21 % de IVA.",
   "`db.order.create` guarda el pedido con estado `pending` y lo devuelve con su `id` nuevo."],
 "functions": [
   {"name": "orderService.create", "ref": "…", "in": "userId, carrito", "out": "Order"},
   {"name": "pricing.total", "ref": "…", "in": "líneas del carrito", "out": "número (centimos)"},
   {"name": "db.order.create", "ref": "…", "in": "datos del pedido", "out": "Order guardado"}],
 "in": "Un carrito válido desde el controlador.", "out": "El pedido guardado, devuelto como JSON con estado 201.",
 "example": "2 × 1000 + 1 × 500 = 2500 centimos; + 21 % = 3025 centimos",
 "on_fail": ["Carrito vacío: `ValidationError` → middleware de error → 400.", "Base de datos caída: el error llega al middleware de error → 500."]}
```

Comparación con una versión delgada del mismo paso, que no es aceptable: `"what": "OllamaScorer pide al modelo las notas (salida estructurada), luego to_ranked calcula el total y guarda la oferta."` Es correcto, pero quien lee no podría explicarlo de vuelta sin abrir el código.

## Explicar un cambio (change.json)

Quien lee es el mismo junior, con otra pregunta: «qué está pasando en mi PR, y lo entiendo antes de commitear o pedir revisión». Escribe para que pueda explicar el cambio de vuelta sin abrir el diff.

- **Empieza por lo que el cambio hace por la app**, no por los ficheros. `summary.what` lleva 2–4 frases; el `one_liner` es el cambio entero en una línea.
- **Un item por cambio, no por fichero.** Un item es un comportamiento («el corte fuerte pasa de 70 a 80», «una acción nueva de archivar»). Agrupa los ficheros pequeños que lo sirven. Ordena los items para que cada uno tenga sentido tras el anterior.
- **Di qué había antes y qué hay ahora** con los valores reales («`label` exigía más de 70, ahora más de 80»). Para el código borrado, di qué hacía y quién lo usaba.
- **Lleva aparte lo commiteado y lo sin commitear** con `block`. Cuando una edición sin commitear cambia algo que un commit ya cambió, usa `both` y di qué hizo cada versión («el commit añadió 5; la edición aún sin commitear lo lleva a 10»).
- **Cómo se conecta:** quién llama al código cambiado (de `--query impact`: `affects`, `callers_outside_change`), qué llama, en qué flujo o ruta está, y qué significa para quien usa la app («cada reporte usa ya el corte nuevo»). Nombra las funciones reales.
- **Qué podría romperse:** solo cosas que puedas señalar (un caller que asume el comportamiento viejo, un test que lo comprobaba, una columna que la query vieja leía). Sin riesgos genéricos.
- **Double-check = pistas confirmadas.** Cada entrada dice qué viste, dónde, y la pregunta que queda para quien lee. Una pista sin confirmar va a `unknowns`, o a `double_check` con `guess: true` y las palabras «sin confirmar».
- **Tests:** qué tests ejercitan el código cambiado (`covering`), y qué comportamiento no tiene ninguno. Di «ningún test encontrado por import» en vez de «sin tests»: la encuesta casa imports, no cobertura.
- **Preguntas para hacerte (2–4):** cada una respondible desde la página y el código, apuntando a la intención («¿por qué la edición cambia el 5 por un 10?»), nunca trivia.
- Nunca juzgues el trabajo ni a quien lo hizo. La página explica y pregunta; decide quien lee.

### Cambio modelo

```json
{"title": "El corte fuerte pasa de 70 a 80", "block": "committed", "status": "modified",
 "files": ["src/toy/scoring.py"],
 "what": ["`label` devuelve \"strong\" solo cuando el total pasa de 80; antes era 70.",
          "`make_report` llama a `label` en cada reporte, así que todos usan ya el corte nuevo."],
 "why": "No lo dice el mensaje del commit (guess: un listón más alto para la etiqueta strong).",
 "refs": ["src/toy/scoring.py:6"]}
```

## Ejercicios (5–8)

Mezcla los niveles:
- **Fácil.** Leer y encontrar. «¿Dónde se lee min_score? ¿Qué pasa si lo pones a 90?»
- **Medio.** Cambiar y predecir. «Añade un criterio nuevo. ¿Qué ficheros tienen que cambiar? Corre los tests.»
- **Difícil.** Extender. «Añade una segunda implementación de una interfaz que el repo ya tiene (otra fuente de datos, otro proveedor de pagos). ¿Qué métodos debe proporcionar?»

Cada ejercicio lleva una pista que apunta a un fichero y una respuesta con la que comprobar el trabajo. Prefiere ejercicios que se comprueben corriendo el código o los tests.

## Quiz (8–10)

- Pregunta por comprensión, no por trivialidades. Buenas: «¿Por qué el servicio recibe el repositorio en vez de crearlo?» y «¿Qué middleware corre antes del handler?». Mala: «¿En qué línea está X?».
- Escribe 3–4 opciones. Las incorrectas deben ser errores verosímiles.
- `explain` dice por qué la correcta lo es y apunta a una ref.
- No intentes colocar la correcta en una posición: el renderer baraja las opciones al construir la página. Escríbelas en el orden que lea mejor.

## Orden de lectura

Lista 5–10 paradas, de fuera adentro: el punto de entrada, luego la raíz de composición, el flujo principal, el dominio y los adaptadores. El `why` de cada una, en una frase.
