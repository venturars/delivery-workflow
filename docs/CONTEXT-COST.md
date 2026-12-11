# Coste de contexto

Cada sesión y cada subagente arrancan con el mismo prefijo: instrucciones del sistema, esquemas de herramientas, instrucciones de los MCP y la lista de skills y agentes con sus descripciones. Ese prefijo se relee en cada llamada. El paquete ya mantiene cortas las descripciones de sus skills y agentes; lo que suele pesar más son los conectores y plugins que cada persona tiene activos.

El ciclo solo necesita el forge: `git` y `gh` en GitHub o `curl` en GitLab. Los MCP `eur-lex` y `context7` vienen con el paquete: `apm install` los registra de serie —`eur-lex` para las consultas legales, `context7` para la documentación de las dependencias— y, si el proyecto no los usa, se pueden desactivar. El RAG local es el extra opcional para que las consultas no salgan del ordenador ([fuentes de documentación](DEPENDENCY-DOCS.md#fuentes-de-documentación), [Context7](CONTEXT7.md), [RAG local](RAG-LOCAL.md)). Figma, Gamma, Slack, Drive, Docs, Socket y conectores parecidos no intervienen en el ciclo.

Este paquete no toca la configuración personal de MCP ni de plugins de nadie. Cada persona decide qué desactiva en su equipo. Antes de cambiar algo, identifica si la entrada viene del proyecto (compartida) o de tu usuario (la usas en todos tus proyectos).

## Medir en Claude Code

1. Abre un chat nuevo en el proyecto con la configuración que quieres medir.
2. Escribe `/context`. La salida desglosa el contexto por categorías: prompt del sistema, herramientas del sistema, herramientas MCP, subagentes con su origen, archivos de memoria, skills y mensajes de la conversación.
3. Si usas el modo pantalla completa, escribe `/context all` para ver el desglose por elemento.
4. Para saber cuánto añade un plugin antes de instalarlo, abre su ficha en la pestaña **Marketplaces** de `/plugin`: los plugins del marketplace oficial muestran **Context cost**. Ya instalado, ejecuta en la terminal `claude plugin details <nombre>`; la línea **Always-on** es lo que suma a cada sesión y las filas por componente señalan qué skill o agente aporta más.
5. Repite los pasos 2 y 3 en un chat nuevo tras el cambio y anota las dos cifras: la de `skills` y la de herramientas MCP. Compara también `/mcp`, que lista los servidores conectados y su estado.

`/context` muestra lo que hay en la sesión; `claude plugin details` estima el coste de un plugin. Ni uno ni otro sustituyen a la medición del consumo real de tokens.

Fuentes: [depurar la configuración](https://code.claude.com/docs/en/debug-your-config.md), [medir el coste de un plugin](https://code.claude.com/docs/en/plugins/measure.md), [MCP](https://code.claude.com/docs/en/mcp.md) y [plugins](https://code.claude.com/docs/en/plugins/overview.md).

## Desactivar conectores y plugins

Las cuatro herramientas soportadas guardan la configuración en sitios distintos. Desactiva primero lo que no usa el ciclo en el proyecto donde trabajas; no borres entradas de otros proyectos ni las de tus herramientas de uso general.

### Claude Code

- `/mcp` muestra los servidores y permite desactivar uno sin borrarlo. El conmutador es **por proyecto**: Claude lo guarda en `disabledMcpServers` de `~/.claude.json`. Para volver a conectarlo, abre `/mcp` y actívalo.
- `claude mcp list` y `claude mcp get <nombre>` muestran el origen y el estado de cada servidor. `claude mcp remove <nombre> --scope local|project|user` lo quita del ámbito elegido.
- Los servidores declarados en `.mcp.json` de la raíz del proyecto requieren aprobación; `disabledMcpjsonServers` en `settings.json` los rechaza sin preguntar.
- `/plugin`, pestaña **Installed**, desactiva un plugin sin desinstalarlo. En la terminal, `claude plugin disable <nombre> [--scope local|project|user]`. Tras cambiar plugins en la sesión, ejecuta `/reload-plugins` o abre uno nuevo.

### opencode

- La configuración de proyecto va en `opencode.json` u `opencode.jsonc` (también en `.opencode/`); la de usuario, en `~/.config/opencode/opencode.json(c)`.
- Cada servidor está en `mcp.servers.<nombre>`. Añade `"disabled": true` a esa entrada para dejarlo configurado sin que conecte. `opencode mcp list` muestra el estado; `/mcps` permite desconectar o autenticar. Para quitarlo, elimina su entrada del fichero donde se añadió.
- Los plugins se listan en el array `plugins`. Antepón `-` al identificador para desactivarlo (`"*", "-mi-plugin"`); un identificador posterior lo vuelve a activar. `opencode plugin list` lista los instalados.

### Cursor

- El proyecto lee `.cursor/mcp.json` y el usuario `~/.cursor/mcp.json`. Cada servidor es una entrada bajo `mcpServers`.
- En **Customize** puedes activar o desactivar servidores con el conmutador; los desactivados no cargan ni aparecen en el chat. Para quitar uno, elimina su entrada del `mcp.json` correspondiente.
- La interfaz de terminal lee la misma configuración que el editor: para desconectar un servidor sin borrarlo, ejecuta `agent mcp disable <identificador>`; también vale eliminar su entrada del mismo `mcp.json` del punto anterior.

### Codex

- La configuración de usuario está en `~/.codex/config.toml`; la de proyecto, en `.codex/config.toml` de proyectos de confianza. Cada servidor es una tabla `[mcp_servers.<nombre>]`.
- `enabled = false` deja el servidor configurado pero apagado. `enabled_tools` y `disabled_tools` limitan las herramientas que expone sin desconectarlo. `codex mcp list` muestra los servidores.
- Los MCP que aporta un plugin se ajustan en `[plugins."<plugin>".mcp_servers.<servidor>]` con el mismo campo `enabled`.

## Medir las descripciones del paquete

Desde la raíz de este repositorio:

```bash
node .github/scripts/measure-descriptions.mjs
```

Imprime el número de caracteres de cada descripción y los totales de skills, agentes y conjunto. `tests/description-length.test.mjs` comprueba que ninguna pasa de 300 caracteres.

## Comprobar el resultado

1. Reinicia la herramienta para que vuelva a cargar la configuración.
2. Vuelve a medir con los pasos de la sección anterior. La cifra de herramientas MCP y, si desactivaste plugins, la de skills tiene que bajar.
3. Ejecuta `/check-status` y una tarea pequeña en un repositorio desechable. El ciclo tiene que seguir funcionando: el forge no depende de los conectores que quitaste.
4. Si una skill o un agente del paquete deja de activarse, restaura solo esa entrada: no era innecesaria para tu proyecto.
