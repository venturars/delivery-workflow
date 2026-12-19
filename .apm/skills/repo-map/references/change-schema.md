# Esquema de change.json («explica mis cambios»)

`render.py <repo> --change` lee `<repo>/.repo-map/change.json` y escribe `.repo-map/change.html`. Las reglas de refs son las de `map-schema.md` (una ref es `ruta`, `ruta:línea` o `ruta:inicio-fin`, desde la raíz del repo; debe existir en el **árbol de trabajo**; la ref de una función es su línea de declaración; `guess: true` en lo que infieras).

Diferencias importantes con el mapa completo:
- Las refs apuntan al código **como está ahora**. El código borrado no tiene línea: descríbelo en texto y pon `"removed": true` en el item. No escribas `ruta:línea` para un fichero borrado (el renderer lo rechaza).
- Las claves de nivel superior `files`, `flows`, `changes` y `overview` no se usan aquí (son del mapa completo). Los cambios van en `items`.
- Cubre cada fichero cambiado: `changes.py` los lista, y el renderer avisa de cualquier fichero que ningún item mencione. Los ficheros pequeños y relacionados pueden compartir item.

```jsonc
{
  "kind": "change",                       // (req) exactamente esto
  "meta": {                               // (req)
    "title": "Cambios en `staging`",      // (req)
    "one_liner": "Añade la acción de archivar y una tabla de notas",   // (req) el cambio entero en una línea
    "commit": "<head sha>",               // (req) range.head_sha de change-survey.json
    "branch": "staging",                  // null en un detached HEAD
    "base": "main",                       // contra qué se comparó (range.base)
    "dirty": true,                        // true cuando hay cambios sin commitear
    "generated": "2026-12-08",
    "built_with": "changes.py (python-ast, js-reader)"
  },
  "range": {                              // (req) copiado de change-survey.json → range
    "line": "Compared `staging` against `main` (merge-base 27f0f6f): …",   // (req) cópialo tal cual
    "how": "closest",                     // closest | explicit | only-uncommitted | pr | since-pr
    "note": "…",                          // copia range.note cuando exista (se muestra con pr / since-pr)
    "pr": {"number": 44, "title": "…", "url": "https://github.com/…", "state": "OPEN",
           "checks": [{"name": "ci", "result": "success"}]},   // solo con --pr: cópialo tal cual (la página lo muestra)
    "commits": [{"sha": "b751941", "subject": "feat: bonus"}]   // los commits reales (ni vacíos ni de merge)
  },
  "summary": {                            // (req)
    "what": "2–4 frases en llano: qué hace el cambio por quien usa la app.",   // (req)
    "why": "Por qué se hizo: de los mensajes de commit, del texto de la PR o issue que diera la persona, o marcado guess.",
    "guess": false
  },
  "items": [                              // (req) uno por cambio, en el orden en que conviene leerlos
    {"title": "Nueva acción `archiveCompany`",          // (req)
     "block": "uncommitted",              // committed | uncommitted | both (en commits Y editado de nuevo)
     "status": "added",                   // added | modified | deleted | renamed
     "files": ["src/app/companies/actions.ts"],       // ficheros cambiados que cubre este item
     "what": ["2–5 bullets, un hecho por cada uno, en llano."],      // (req)
     "why": "Opcional: por qué este cambio.",
     "functions": [{"name": "archiveCompany", "ref": "src/app/companies/actions.ts:9", "in": "id de empresa", "out": "el id"}],
     "refs": ["src/app/companies/actions.ts:9-12"],   // (req salvo removed) las líneas nuevas
     "removed": false,                    // true para código borrado (entonces refs puede ir vacío)
     "guess": false}
  ],
  "connections": [                        // cómo se conecta el cambio con el resto
    {"title": "`label` lo usa el reporte", "what": ["Quién lo llama, qué llama, en qué flujo está."], "refs": ["src/toy/report.py:6"]}
  ],
  "could_break": [{"text": "Qué podría dejar de funcionar, y por qué.", "refs": ["src/toy/report.py:6"]}],
  "double_check": [                       // pistas de la encuesta que CONFIRMASTE en el código (nunca copies una pista sin leerla)
    {"title": "La acción nueva no comprueba sesión", "kind": "auth",   // kind: auth | rls | untested | callers | removed | dependency | overlap | other; opcional
     "severity": "risk",                  // opcional: security | bug | risk | smell (colorea la etiqueta, sale primero)
     "what": ["Qué viste y por qué importa."], "refs": ["src/app/companies/actions.ts:9"], "guess": false}
  ],
  "tests": ["Qué tests cubren el cambio, y qué comportamiento no tiene ninguno."],
  "ask_yourself": [{"q": "Una pregunta que quien lee pueda responder tras entender el cambio.", "hint": "Dónde mirar.", "refs": []}],
  "unknowns": ["Lo que no leíste o no pudiste confirmar."]
}
```

Orden de la página: Resumen → Qué cambió (agrupado por `block`) → Cómo se conecta → Qué conviene comprobar → Tests → Preguntate → Huecos. Las secciones sin datos se ocultan.
