// Plugin OpenCode V2 de rules-guard: aplica las reglas R1 a R8 antes de cada herramienta.
// Traduce lo que recibe `execute.before` a la llamada normalizada de `rules-guard.mjs` (que `apply`
// deja en esta misma carpeta) y rechaza lanzando un error con el motivo de la regla.
// Un error propio no rechaza: se escribe por stderr y la llamada pasa.

export const id = "delivery-workflow.rules-guard";

type JsonRecord = Record<string, unknown>;
type ToolEvent = { tool?: string; input?: unknown; sessionID?: string; agent?: string };
type Call = { tool_name: string; tool_input: JsonRecord; agent_type?: string; cwd: string };
type PluginCtx = {
  location?: { directory?: string };
  event?: {
    subscribe: (opts: { types?: string[]; signal?: AbortSignal }) => AsyncIterable<{ type?: string; properties?: JsonRecord; data?: JsonRecord }>;
  };
  tool: { hook: (name: "execute.before", callback: (event: ToolEvent) => Promise<void> | void) => unknown };
};

/** Sesiones hijas (subagentes), por `session.created` con `parentID`. */
const childSessions = new Set<string>();

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/** Traduce una herramienta de opencode a la llamada normalizada, o null si no se evalúa. */
export function toCall(event: ToolEvent, cwd: string): Call | null {
  const input = event.input && typeof event.input === "object" ? (event.input as JsonRecord) : {};
  const file = text(input.path) ?? text(input.filePath) ?? text(input.file_path);
  let call: Call | null = null;
  switch (event.tool) {
    case "shell":
      call = { tool_name: "Bash", tool_input: { command: input.command }, cwd };
      break;
    case "read":
      call = { tool_name: "Read", tool_input: { file_path: file }, cwd };
      break;
    case "write":
      call = { tool_name: "Write", tool_input: { file_path: file }, cwd };
      break;
    case "edit":
    case "patch":
      call = { tool_name: "Edit", tool_input: { file_path: file }, cwd };
      break;
    case "grep":
      call = { tool_name: "Grep", tool_input: { path: file }, cwd };
      break;
    case "subagent":
      call = { tool_name: "Task", tool_input: { subagent_type: text(input.agent), prompt: text(input.prompt) }, cwd };
      break;
    default:
      return null;
  }
  // `event.agent` no distingue chat principal de subagente: solo cuenta si la sesión es hija.
  const agent = text(event.agent);
  if (event.sessionID && childSessions.has(event.sessionID)) call.agent_type = agent ?? "subagent";
  return call;
}

export async function setup(ctx: PluginCtx) {
  const cwd = ctx.location?.directory || process.cwd();
  const controller = new AbortController();

  if (ctx.event?.subscribe) {
    void (async () => {
      try {
        for await (const event of ctx.event!.subscribe({ types: ["session.created"], signal: controller.signal })) {
          const props = (event.data ?? event.properties ?? {}) as JsonRecord;
          const sessionID = text(props.sessionID) ?? text(props.sessionId);
          if (sessionID && props.parentID) childSessions.add(sessionID);
        }
      } catch {
        /* abort */
      }
    })();
  }

  await ctx.tool.hook("execute.before", async (event) => {
    let reason: string | null = null;
    try {
      const call = toCall(event, cwd);
      if (!call) return;
      const guard = await import(new URL("./rules-guard.mjs", import.meta.url).href);
      reason = await guard.evaluate(call);
    } catch (error) {
      process.stderr.write(`rules-guard: error propio, la llamada pasa: ${(error as Error)?.stack ?? error}\n`);
      return;
    }
    if (reason) throw new Error(reason);
  });

  return () => controller.abort();
}

/** Forma compatible con Plugin.define({ id, setup }) de OpenCode V2. */
export default { id, setup };
