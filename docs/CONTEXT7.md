# Context7

Context7 es la fuente base de documentación: el MCP `context7` viene con el paquete y `apm install` lo registra en la config del proyecto de la herramienta activa, junto al resto de los MCP, sin pasos manuales. Para comparar con el RAG local, ver [Fuentes de documentación](DEPENDENCY-DOCS.md#fuentes-de-documentación).

[Context7](https://context7.com) da a los agentes la documentación actual y de la versión concreta de cada librería, para que no escriban código para versiones antiguas. Arranca en stdio con `npx -y @upstash/context7-mcp@4.9.9`, la versión fijada en `apm.yml`; se sube en un mantenimiento posterior, nunca `latest`. Repetir `apm install` no duplica la entrada ni toca otros MCP.

`AGENTS.md` o `CLAUDE.md` puede traer un bloque de librerías «Context7», entre `<!-- delivery-workflow:context7 -->` y `<!-- /delivery-workflow:context7 -->`: las dependencias que el agente consulta por defecto. Lo mantiene quien quiera: añadirlas a mano al bloque delimitado o pedírselo al agente de la sesión en una frase. Si una dependencia directa del manifiesto no está en el bloque, `code-developer` la nombra al cerrar con esa misma receta. El aviso no modifica el bloque ni la configuración.

opencode lee también `opencode.jsonc`, que `apm install` no modifica. En opencode 2.x, reinicia opencode tras instalar para que cargue el MCP.

La clave es opcional: sin ella, el límite de peticiones es menor. Para usarla, crea una clave gratis en context7.com/dashboard y añádela al `.env`, junto al token del forge:

```dotenv
CONTEXT7_API_KEY=tu-clave
```

El paquete lee la variable de entorno `CONTEXT7_API_KEY`. Ningún archivo de config lleva su valor: `apm.yml` declara solo el nombre de la variable en el bloque `env` de la dependencia MCP, y apm lo traduce a la forma de cada herramienta al escribir la config del proyecto. Los editores no leen el `.env` solos. Antes de abrir el editor, cárgalo en la terminal y ábrelo desde ahí:

```bash
set -a; source .env; set +a
opencode      # o claude, cursor ., o codex
```

Con el RAG local montado, la regla de precedencia manda: toda dependencia indexada se consulta en `docs-rag` y `context7` respalda el resto ([RAG local](RAG-LOCAL.md)).
