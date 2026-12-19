# Esquema de map.json

`render.py` lee `<repo>/.repo-map/map.json`. Los campos marcados (req) son obligatorios; el resto es opcional y su sección se oculta cuando está vacía.

## Refs

Una ref es `"ruta"`, `"ruta:línea"` o `"ruta:inicio-fin"`, con la ruta relativa a la raíz del repo. Una ruta sola (sin línea) vale para ficheros enteros, notebooks y plantillas de config; usa línea siempre que apuntes a algo concreto.
- `render.py` comprueba que el fichero existe y que las líneas están dentro.
- También comprueba cualquier `ruta.ext:línea` escrita dentro de la prosa, así que no escribas un `fichero:línea` que no hayas verificado. Las refs en prosa necesitan la ruta completa desde la raíz: `actions.ts:12` falla aunque solo haya un fichero con ese nombre.
- Pon las refs donde prueban lo que dicen: las refs de un paso están donde ese paso ocurre.
- La `ref` de una función es su **línea de declaración**: la línea con `def`, `function`, `func`, `fn` o `const nombre =`, no una línea de su cuerpo ni la que la llama. `render.py` comprueba que el nombre aparece a menos de 4 líneas de la ref, así que una línea del cuerpo o una desplazada falla. Para apuntar a una línea dentro de una función, ponla en `refs`, no en su `ref`.

Cualquier objeto puede llevar `"guess": true` → se muestra con la insignia de suposición. Úsalo para todo lo que inferiste en vez de leer.

## Nivel superior

```jsonc
{
  "meta": {                         // (req)
    "title": "job-helper",          // (req)
    "one_liner": "CLI que busca ofertas de LinkedIn y las puntúa con un LLM local",  // (req)
    "commit": "1054648…",           // (req) git rev-parse HEAD
    "branch": "staging",            // null en un detached HEAD
    "dirty": false,                 // cambios sin commitear al mapear
    "previous_commit": null,        // se pone en modo actualización
    "generated": "2026-12-07",
    "languages": "TypeScript (Node 22), Python 3.12",
    "built_with": "survey (js-reader + ctags) · docs: Context7"   // herramientas usadas: hasta dónde pudo llegar el mapa
  },
  "overview": {
    "what_it_does": "2–4 frases en llano.",            // (req)
    "how_to_run": ["pnpm dev", {"cmd": "pnpm prisma generate", "guess": true, "note": "hace falta antes de la primera corrida"}],
    "big_picture": "Cómo encajan las piezas, 3–6 frases. Nombra el estilo de arquitectura si lo hay."
  },
  "layers": [                        // grupos de ficheros; en repos sin capas, carpetas o áreas.
                                     // Los ficheros fuera de las capas de la arquitectura reciben su propio grupo:
                                     // "entry" (CLI/main/notebooks), "root" (raíz de composición),
                                     // "config" (plantillas, ajustes), "scripts" (shell/herramientas)
    {"id": "domain", "name": "Dominio", "role": "Reglas de negocio puras; no importa nada más.",
     "may_import": ["shared"], "kind": "logic"},   // kind (opc): entry | logic | data | infra | test → el icono de la banda
                                                  // las flechas del diagrama de capas salen del grafo de la encuesta;
                                                  // nunca escribas aristas, recuentos ni el diagrama a mano
  ],
  "files": [                         // (req) los ficheros que importan; sáltate __init__/config triviales
    {"path": "src/x/scoring.py", "layer": "domain",
     "job": "Una frase: de qué responde este fichero.",
     "functions": [
        {"name": "weighted_total", "ref": "src/x/scoring.py:31",
         "signature": "def weighted_total(scores: dict[str, int], weights: Weights) -> float",
         "in": "puntuaciones 0–100 por criterio y los pesos",
         "out": "un número 0–100",
         "does": "Multiplica cada puntuación por su peso y las suma."}
      ],
      "uses": ["src/x/models.py"],     // opcional: render.py rellena uses/used_by desde la encuesta
      "used_by": ["src/x/score_step.py"]}  //   si los dejas fuera
  ],
  "contracts": [                     // interfaces/puertos/clases abstractas y quién las implementa
    {"name": "JobSource", "ref": "src/x/ports.py:98", "purpose": "De dónde vienen las ofertas.",
     "implementations": [{"name": "LinkedInSource", "ref": "src/x/linkedin/source.py:40"}]}
  ],
  "flows": [                         // (req) 1–3
    {"id": "daily", "title": "Una corrida diaria", "trigger": "uv run job-helper",
     "stops": [                      // 5–12, en orden de ejecución
        {"title": "Buscar", "layer": "infrastructure",   // id de capa → etiqueta coloreada en la tarjeta
         "what": [                                       // 2–5 bullets; un string simple también vale.
                                                         // Un bullet puede ser {"text": "…", "guess": true}
           "Teclea cada palabra clave en el buscador de LinkedIn.",
           "Lee las tarjetas de resultados con `CARDS_SCRIPT`."],
         "refs": ["src/x/graph.py:120-138"],             // se muestra como «Código»
         "functions": [                                  // «Funciones a leer»: la cadena de llamadas, hasta 4, en orden
           {"name": "search_node", "ref": "src/x/graph.py:120", "in": "criterios", "out": "lista de tarjetas"}],
         "in": "Criterios (palabras clave, lugar).",     // «In y out» del paso entero;
         "out": "Tarjetas en bruto, sin filtrar.",       //   por defecto, primer fn.in / último fn.out
         "example": "Ejemplo trabajado opcional para ESTE paso: números reales o entrada → salida.",
         "on_fail": [                                    // «Si algo sale mal»; lista o string; los items pueden ser {"text","guess"}
           "Sin sesión: LoginRequiredError, la corrida para.",
           "Señal de riesgo (captcha): RunBlockedError, corridas bloqueadas 24 h."]}
      ],
      "example": "Ejemplo opcional para el flujo entero, en el último paso."}
  ],
  "other_flows": [                   // flujos que no trazaste (apps grandes); tabla bajo los flujos
    {"title": "Archivar una empresa", "ref": "src/app/companies/actions.ts:29",   // (req) título y ref = dónde empieza
     "why": "Misma forma que «Crear empresa»; buen ejercicio para trazar tú."}
  ],
  "glossary": [                      // (req) cada librería/herramienta/concepto que un junior pueda no conocer
    {"term": "LangGraph", "kind": "library",       // library | tool | concept | pattern | language
     "source": "docs", "docs": "langgraph 0.6",    // "docs" = comprobado en la documentación (herramienta + versión); "code" = solo desde el repo
     "what": "Qué es, en una o dos frases.",
     "why_here": "Por qué ESTE repo la usa (con ref).",
     "refs": ["src/x/graph.py:230"]}
  ],
  "findings": [                      // bugs / riesgos / olores vistos al leer (opcional, pero lista lo que viste)
    {"title": "Los nombres con espacios nunca casan con el filtro", "severity": "bug",   // bug | risk | security | smell
     "what": "El filtro convierte \"united kingdom\" en \"UnitedKingdom\", pero los datos guardan \"United Kingdom\".",
     "why": "Quien usa la app ve una lista vacía y sin error.", "refs": ["src/x/utils.ts:31"]}
  ],
  "reading_order": [                 // (req) 5–10 ficheros que leer, en orden
    {"ref": "src/x/cli.py:1", "why": "Empieza donde empieza la persona."}
  ],
  "exercises": [                     // (req) 5–8
    {"title": "Cambia un peso", "level": "easy",  // easy | medium | hard
     "task": "Qué hacer.", "hint": "Dónde mirar.", "answer": "Qué debería pasar / esbozo de solución.",
     "refs": ["templates/criteria.example.yaml:1"]}
  ],
  "quiz": [                          // (req) 8–10; el renderer baraja las opciones
                                     // al construir la página, así que escríbelas en el orden que quieras
    {"q": "¿Qué nodo corre justo después de dedupe?", "options": ["score", "card_filter", "write"],
     "answer": 1, "explain": "Por qué, con ref.", "refs": ["src/x/graph.py:225"]}
  ],
  "changes": [                       // solo en modo actualización
    {"title": "Memoria Mem0 de las ofertas puntuadas", "commits": ["d894b83"],
     "what": "Qué añade y dónde se engancha.", "why": "El problema que resuelve.",
     "refs": ["src/x/memory.py:1"]}
  ],
  "unknowns": [                      // lo que no leíste o no pudiste confirmar
    "No leí tests/; el comportamiento ante errores de red, sin verificar."
  ]
}
```
