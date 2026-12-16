// Plugin OpenCode V2: eventos `event.data`, spans completos y correlación de sesión/subagente.
import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const id = "delivery-workflow-phoenix";

const EVENT_TYPES = [
  "session.created",
  "session.agent.selected",
  "session.model.selected",
  "session.inbox.enqueued",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.step.started",
  "session.step.first-token",
  "session.step.streamed",
  "session.step.ended",
  "session.step.failed",
  "session.text.ended",
  "session.reasoning.ended",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
  "session.usage.updated",
  "session.usage.recorded",
] as const;

type JsonRecord = Record<string, unknown>;
type ModelRef = { id?: string; providerID?: string; variant?: string } | string;
type TokenUsage = { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } };
type Assignment = {
  issue: string | null;
  huella: string | null;
  roundOrClose: string | null;
  task: string | null;
  parsed: boolean;
};

type PluginCtx = {
  location?: { directory?: string };
  event?: {
    subscribe: (opts: { types?: string[]; signal?: AbortSignal }) => AsyncIterable<{ type?: string; properties?: JsonRecord; data?: JsonRecord; created?: number }>;
  };
};

type SessionState = {
  sessionID: string;
  parentID: string | null;
  agent: string | null;
  model: string | null;
  modelParameters?: unknown;
  traceId: string;
  sessionSpanId: string;
  executionSpanId?: string;
  executionStarted?: number;
  lastPrompt?: unknown;
  lastOutput?: unknown;
  traceName?: string;
  assignment: Assignment | null;
  // Encargo del prompt de un tool `subagent` aún sin hija: lo recibe la próxima hija con este parentID.
  pendingAssignment?: Assignment | null;
};

type StepState = {
  assistantMessageID: string;
  sessionID: string;
  agent: string | null;
  model: string | null;
  modelParameters?: unknown;
  started?: number;
  eventCreated?: number;
  spanId: string;
  parentSpanId?: string;
  traceId: string;
  completionStartTime?: number;
};

type ToolState = { started?: number; input?: unknown; name?: string; toolCallId?: string; spanId: string; parentSpanId?: string; traceId: string };

const sessionState = new Map<string, SessionState>();
const stepState = new Map<string, StepState>();
const toolState = new Map<string, ToolState>();

function hexId(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

function nowMs(): number {
  return Date.now();
}

function msToNano(value: number | null | undefined): string | undefined {
  return typeof value === "number" && Number.isFinite(value) ? String(Math.trunc(value) * 1_000_000) : undefined;
}

function modelName(modelRef: ModelRef | undefined | null): string | null {
  if (!modelRef) return null;
  if (typeof modelRef === "string") return modelRef;
  if (!modelRef.id) return null;
  const provider = modelRef.providerID ? `${modelRef.providerID}/` : "";
  const variant = modelRef.variant ? `#${modelRef.variant}` : "";
  return `${provider}${modelRef.id}${variant}`;
}

function eventProps(event: { type?: string; properties?: JsonRecord; data?: JsonRecord; created?: number } | JsonRecord): JsonRecord {
  if (!event || typeof event !== "object") return {};
  if (event.data && typeof event.data === "object") return event.data;
  if ((event as { properties?: JsonRecord }).properties && typeof (event as { properties?: JsonRecord }).properties === "object") return (event as { properties?: JsonRecord }).properties!;
  return event as JsonRecord;
}

function sessionIdFrom(props: JsonRecord): string {
  return String(props.sessionID ?? props.sessionId ?? props.session_id ?? "");
}

function eventCreatedMs(event: { created?: number } | JsonRecord, props: JsonRecord): number | null {
  const created = (event as { created?: number }).created ?? props.created ?? props.eventCreated ?? props.started;
  return typeof created === "number" && Number.isFinite(created) ? created : null;
}

// Mismo formato fijo que scripts/telemetry/assignment.mjs. Va en el plugin porque
// `apply` copia solo index.ts a .opencode/plugins/, sin las rutas del paquete.
const ASSIGNMENT_PATTERNS = {
  Issue: /^Issue:\s+([1-9][0-9]*)\s*$/m,
  Huella: /^Huella:\s+([0-9a-f]+)\s*$/m,
  Ronda: /^Ronda:\s+(0|[1-7]|cierre)\s*$/m,
  Task: /^Task:\s+((?:TASK-[0-9]{2}(?:\s+TASK-[0-9]{2})*)|-)\s*$/m,
};

export function parseAssignment(text: unknown): Assignment {
  const empty: Assignment = { issue: null, huella: null, roundOrClose: null, task: null, parsed: false };
  if (typeof text !== "string" || !text.trim()) return empty;

  const issue = ASSIGNMENT_PATTERNS.Issue.exec(text)?.[1] ?? null;
  const huella = ASSIGNMENT_PATTERNS.Huella.exec(text)?.[1] ?? null;
  const ronda = ASSIGNMENT_PATTERNS.Ronda.exec(text)?.[1] ?? null;
  const task = ASSIGNMENT_PATTERNS.Task.exec(text)?.[1] ?? null;
  if (!issue && !huella && !ronda && !task) return empty;

  const roundOrClose = ronda === "cierre" ? "cierre" : ronda != null ? `ronda ${ronda}` : null;
  return {
    issue,
    huella,
    roundOrClose,
    task: task === "-" ? null : task,
    parsed: Boolean(issue && huella && ronda && task),
  };
}

function textFrom(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return null;
  const obj = value as JsonRecord;
  if (typeof obj.text === "string") return obj.text;
  if (typeof obj.prompt === "string") return obj.prompt;
  if (Array.isArray(obj.parts)) {
    const parts = obj.parts
      .map((part: unknown) => (typeof part === "string" ? part : part && typeof part === "object" ? (part as JsonRecord).text : null))
      .filter((part: unknown): part is string => typeof part === "string" && part.length > 0);
    if (parts.length) return parts.join("\n");
  }
  return null;
}

/** OpenCode V2 pone el texto en item.payload.text; versiones anteriores lo ponían en item.text. */
function inboxText(props: JsonRecord): string {
  const item = props.item ?? props.message ?? props.content;
  const payload = item && typeof item === "object" ? (item as JsonRecord).payload : null;
  const candidates = [textFrom(payload), textFrom(item), textFrom(props.text), textFrom(props.prompt), textFrom(props)];
  const texts = candidates.filter((candidate): candidate is string => typeof candidate === "string" && candidate.length > 0);
  return texts.length ? texts.join("\n") : "";
}

function propagateAssignment(parentID: string, parsed: Assignment): void {
  const seen = new Set<string>([parentID]);
  const queue: string[] = [parentID];
  while (queue.length) {
    const current = queue.shift()!;
    for (const child of sessionState.values()) {
      if (child.parentID !== current || seen.has(child.sessionID)) continue;
      seen.add(child.sessionID);
      if (child.assignment?.parsed) continue; // el hijo ya trae su propio encargo
      child.assignment = parsed;
      queue.push(child.sessionID);
    }
  }
}

/** Guarda el encargo en la sesión y en sus hijas, sin emitir spans nuevos. */
function applyAssignment(sessionID: string, parsed: Assignment, parentID?: string | null): void {
  if (!parsed.parsed || !sessionID) return;
  let state = sessionState.get(sessionID);
  if (!state) {
    const parent = parentID ? sessionState.get(String(parentID)) : null;
    state = {
      sessionID,
      parentID: parentID ? String(parentID) : null,
      agent: null,
      model: null,
      modelParameters: null,
      traceId: parent?.traceId ?? hexId(16),
      sessionSpanId: hexId(8),
      assignment: parsed,
      traceName: undefined,
    };
    sessionState.set(sessionID, state);
  } else {
    if (parentID && !state.parentID) {
      state.parentID = String(parentID);
      const parent = sessionState.get(String(parentID));
      if (parent) state.traceId = parent.traceId;
      if (parent && !state.assignment?.parsed) state.assignment = parent.assignment ?? null;
    }
    if (!state.assignment?.parsed) state.assignment = parsed;
  }
  propagateAssignment(sessionID, parsed);
}

/** Encargo que hereda una hija: el pendiente del prompt de `subagent` si lo hay, o el de la sesión padre. */
function inheritedAssignment(parent: SessionState | null | undefined): Assignment | null {
  if (!parent) return null;
  if (parent.pendingAssignment?.parsed) {
    const pending = parent.pendingAssignment;
    parent.pendingAssignment = null;
    return pending;
  }
  return parent.assignment ?? null;
}

function ensureSession(props: JsonRecord): SessionState | null {
  const sessionID = sessionIdFrom(props);
  if (!sessionID) return null;
  let state = sessionState.get(sessionID);
  if (!state) {
    const parentID = props.parentID ? String(props.parentID) : null;
    const parent = parentID ? sessionState.get(parentID) : null;
    state = {
      sessionID,
      parentID,
      agent: props.agent ? String(props.agent) : null,
      model: modelName(props.model as ModelRef | undefined),
      modelParameters: props.modelParameters ?? null,
      traceId: parent?.traceId ?? hexId(16),
      sessionSpanId: hexId(8),
      assignment: inheritedAssignment(parent),
      traceName: props.title ? String(props.title) : undefined,
    };
    sessionState.set(sessionID, state);
  }
  if (props.parentID) {
    const nextParentID = String(props.parentID);
    if (state.parentID !== nextParentID) {
      state.parentID = nextParentID;
      const parent = sessionState.get(nextParentID);
      if (parent) {
        state.traceId = parent.traceId;
        if (!state.assignment?.parsed) state.assignment = inheritedAssignment(parent);
      }
    }
  }
  if (props.agent) state.agent = String(props.agent);
  const model = modelName(props.model as ModelRef | undefined);
  if (model) state.model = model;
  if (props.modelParameters) state.modelParameters = props.modelParameters;
  return state;
}

const LOG_PREFIX = "[delivery-workflow.phoenix]";
const MAX_STDERR = 2000;
const REDACTED = "[REDACTED]";

// Secretos conocidos en texto libre de diagnóstico. No se imprime payload ni .env.
const SECRET_PATTERNS: RegExp[] = [
  /\bghp_[A-Za-z0-9_]{8,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{8,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{8,}\b/g,
  /\bgho_[A-Za-z0-9_]{8,}\b/g,
  /\bghs_[A-Za-z0-9_]{8,}\b/g,
  /\bsk-lf-[A-Za-z0-9_-]{4,}\b/g,
  /\bpk-lf-[A-Za-z0-9_-]{4,}\b/g,
  /\bsk-[A-Za-z0-9]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9._\-+=/]{8,}\b/gi,
];
const SECRET_ASSIGNMENT = /\b([A-Za-z_][A-Za-z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD)[A-Za-z0-9_]*)\s*=\s*("[^"]*"|'[^']*'|\S+)/gi;

export type SpawnTelemetryResult = {
  ok: boolean;
  code: number | null;
  signal: string | null;
  stderr: string;
  error?: string;
  result?: { sent?: boolean; queued?: boolean; reason?: string | null } | null;
};

function redactSecrets(text: string): string {
  let out = String(text ?? "");
  for (const re of SECRET_PATTERNS) out = out.replace(re, REDACTED);
  out = out.replace(SECRET_ASSIGNMENT, (_m, name: string) => `${name}=${REDACTED}`);
  return out;
}

function truncate(text: string, max = MAX_STDERR): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function logDiagnostic(message: string): void {
  try {
    console.error(`${LOG_PREFIX} ${truncate(redactSecrets(message))}`);
  } catch {
    /* noop */
  }
}

function findSendScript(root: string): string | null {
  const candidates = [
    join(root, ".agents/skills/setup-phoenix/scripts/telemetry/send.mjs"),
    join(root, ".claude/skills/setup-phoenix/scripts/telemetry/send.mjs"),
  ];
  for (const path of candidates) if (existsSync(path)) return path;
  return null;
}

function parseResultLine(stdout: string): SpawnTelemetryResult["result"] {
  const lines = stdout.trim().split("\n").filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line) as { sent?: boolean; queued?: boolean; reason?: string | null };
      return { sent: parsed.sent === true, queued: parsed.queued === true, reason: parsed.reason ?? null };
    } catch {
      /* sigue buscando */
    }
  }
  return null;
}

/**
 * Lanza `node send.mjs`, pasa el evento por JSON en stdin y nunca rompe el agente.
 * No usa `process.execPath`: en OpenCode Desktop/Electron no es Node.
 * Ejecutable: `process.env.NODE ?? "node"`.
 */
export function spawnTelemetry(
  script: string,
  payload: Record<string, unknown>,
  cwd: string,
  opts: { spawn?: typeof nodeSpawn; env?: NodeJS.ProcessEnv } = {},
): Promise<SpawnTelemetryResult> {
  const spawn = opts.spawn ?? nodeSpawn;
  const env = opts.env ?? process.env;

  return new Promise((resolvePromise) => {
    let child: ReturnType<typeof nodeSpawn>;
    try {
      child = spawn(process.env.NODE ?? "node", [script], { cwd, stdio: ["pipe", "pipe", "pipe"], env });
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      logDiagnostic(`no se pudo lanzar ${process.env.NODE ?? "node"} para ${script}: ${message}`);
      resolvePromise({ ok: false, code: null, signal: null, stderr: "", error: message });
      return;
    }

    let stderr = "";
    let stdout = "";
    let settled = false;
    let exitCode: number | null = null;
    let exitSignal: string | null = null;
    let spawnError: string | undefined;

    const finish = () => {
      if (settled) return;
      settled = true;
      const ok = !spawnError && exitCode === 0;
      if (!ok) {
        const parts = [`código ${exitCode ?? "-"}`];
        if (exitSignal) parts.push(`señal ${exitSignal}`);
        if (spawnError) parts.push(spawnError);
        const safeStderr = stderr.trim() ? `; stderr: ${truncate(redactSecrets(stderr.trim()))}` : "";
        logDiagnostic(`envío de telemetría no completado (${parts.join(", ")})${safeStderr}`);
      }
      resolvePromise({ ok, code: exitCode, signal: exitSignal, stderr: redactSecrets(stderr), error: spawnError, result: parseResultLine(stdout) });
    };

    try {
      child.stderr?.setEncoding?.("utf8");
      child.stderr?.on("data", (d: Buffer | string) => {
        stderr += String(d);
        if (stderr.length > MAX_STDERR) stderr = stderr.slice(-MAX_STDERR);
      });
      child.stdout?.setEncoding?.("utf8");
      child.stdout?.on("data", (d: Buffer | string) => {
        stdout += String(d);
      });
      child.on("error", (err: Error) => {
        spawnError = redactSecrets(err?.message ?? String(err));
        logDiagnostic(`error al lanzar el proceso de telemetría: ${spawnError}`);
      });
      child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
        exitCode = code;
        exitSignal = signal ? String(signal) : null;
      });
      child.on("close", () => finish());
      child.stdin?.on("error", () => {});
      try {
        child.stdin?.end(`${JSON.stringify(payload)}\n`);
      } catch {
        /* stdin cerrado */
      }
    } catch (err) {
      spawnError = redactSecrets(err instanceof Error ? err.message : String(err));
      finish();
    }
  });
}

function fireAndForget(script: string, payload: Record<string, unknown>, cwd: string): void {
  void spawnTelemetry(script, payload, cwd).catch((err) => {
    logDiagnostic(`error interno del spawn de telemetría: ${err instanceof Error ? err.message : String(err)}`);
  });
}

export function mapOpenCodeEvent(
  event: { type?: string; properties?: Record<string, unknown>; data?: Record<string, unknown>; created?: number } | Record<string, unknown>,
  options: { emit?: boolean } = {},
) {
  const type = String((event as { type?: string }).type ?? "");
  const props = eventProps(event);
  const sessionID = sessionIdFrom(props);
  const session = ensureSession(props);

  // El encargo llega en el inbox de la sesión raíz o en el prompt del tool
  // `subagent`. Se guarda antes de construir el mapa para que viaje en cada span.
  let assignmentText: string | null = null;
  if (type === "session.inbox.enqueued") {
    assignmentText = inboxText(props);
    const parsed = parseAssignment(assignmentText);
    if (parsed.parsed && session) {
      session.assignment = parsed;
      propagateAssignment(sessionID, parsed);
    }
  } else if (type === "session.tool.called") {
    const input = props.input && typeof props.input === "object" ? (props.input as JsonRecord) : null;
    assignmentText = input
      ? textFrom(input.prompt) ?? textFrom(input.message) ?? textFrom(input.text) ?? textFrom(input.task) ?? textFrom(input.description)
      : null;
    const parsed = parseAssignment(assignmentText);
    const targetID = input?.sessionID ? String(input.sessionID) : null;
    if (targetID) {
      // Una continuación pasa solo `sessionID`: conserva el encargo de la sesión que llama.
      const effective = parsed.parsed ? parsed : session?.assignment ?? null;
      if (effective?.parsed) applyAssignment(targetID, effective, sessionID);
    } else if (parsed.parsed && session && String(props.name ?? "subagent") === "subagent") {
      // El prompt de `subagent` es el encargo de la hija que va a crear, no de la sesión que llama.
      session.pendingAssignment = parsed;
    }
  }
  const assignment = session?.assignment ?? null;

  const parentID = props.parentID ? String(props.parentID) : session?.parentID ?? null;
  const agent = props.agent ? String(props.agent) : session?.agent ?? null;
  const model = modelName(props.model as ModelRef | undefined) ?? session?.model ?? null;
  const eventCreated = eventCreatedMs(event as { created?: number }, props) ?? nowMs();
  const assistantMessageID = props.assistantMessageID ? String(props.assistantMessageID) : null;

  const base = {
    tool: "opencode",
    harnessEvent: type,
    sessionId: sessionID || null,
    sessionID: sessionID || null,
    sessionParentId: parentID,
    parentSpanKey: parentID,
    subagent: agent,
    agent,
    orchestrator: parentID ? "opencode" : null,
    model,
    modelParameters: props.modelParameters ?? session?.modelParameters ?? null,
    traceId: session?.traceId ?? null,
    issue: assignment?.issue ?? null,
    huella: assignment?.huella ?? null,
    roundOrClose: assignment?.roundOrClose ?? null,
    task: assignment?.task ?? null,
    eventCreated,
    created: eventCreated,
    eventId: props.id ? String(props.id) : null,
    assistantMessageID,
    observationType: "event",
    name: type,
    traceName: session?.traceName ?? `opencode/${sessionID || "session"}`,
  };

  // Eventos de actualización no se reenvían como spans incompletos; se usan para correlación.
  if (
    type === "session.agent.selected" ||
    type === "session.model.selected" ||
    type === "session.execution.started" ||
    type === "session.step.started" ||
    type === "session.step.first-token" ||
    type === "session.step.streamed" ||
    type === "session.text.started" ||
    type === "session.reasoning.started" ||
    type === "session.tool.called" ||
    type === "session.tool.input.started" ||
    type === "session.tool.input.ended"
  ) {
    if (type === "session.execution.started" && session) {
      session.executionSpanId = hexId(8);
      session.executionStarted = eventCreated;
    }
    if (type === "session.step.started" && assistantMessageID && session) {
      const key = `${sessionID}:${assistantMessageID}`;
      const parentSpanId = session.executionSpanId ?? session.sessionSpanId;
      const spanId = hexId(8);
      stepState.set(key, {
        assistantMessageID,
        sessionID,
        agent,
        model,
        modelParameters: base.modelParameters,
        started: typeof props.started === "number" ? props.started : eventCreated,
        eventCreated,
        spanId,
        parentSpanId,
        traceId: session.traceId,
      });
    }
    if (type === "session.step.first-token" && assistantMessageID) {
      const key = `${sessionID}:${assistantMessageID}`;
      const st = stepState.get(key);
      if (st) st.completionStartTime = eventCreated;
    }
    if (type === "session.tool.called" && props.id && session) {
      const toolCallId = String(props.id);
      toolState.set(toolCallId, {
        started: eventCreated,
        input: props.input ?? null,
        name: props.name ? String(props.name) : undefined,
        toolCallId,
        spanId: hexId(8),
        parentSpanId: session.executionSpanId ?? session.sessionSpanId,
        traceId: session.traceId,
      });
    }
    // Para compatibilidad, devuelve el mapa pero no lo emite.
    return { ...base, observationType: "event", output: null, input: props.input ?? null };
  }

  if (type === "session.created") {
    const s = ensureSession(props);
    return {
      ...base,
      observationType: "event",
      spanId: s?.sessionSpanId ?? null,
      parentSpanId: parentID ? sessionState.get(parentID)?.sessionSpanId ?? null : null,
      started: eventCreated,
      endTimeUnixNano: msToNano(eventCreated),
      startTimeUnixNano: msToNano(eventCreated),
    };
  }

  if (type === "session.inbox.enqueued") {
    const text = assignmentText ?? "";
    if (session) session.lastPrompt = text;
    return {
      ...base,
      observationType: "event",
      input: text,
      promptText: text,
      spanId: hexId(8),
      parentSpanId: session?.sessionSpanId ?? null,
      startTimeUnixNano: msToNano(eventCreated),
      endTimeUnixNano: msToNano(eventCreated),
    };
  }

  if (type === "session.text.ended" || type === "session.reasoning.ended") {
    const text = props.text ? String(props.text) : null;
    if (session && type === "session.text.ended") session.lastOutput = text;
    return {
      ...base,
      observationType: "event",
      output: text,
      spanId: hexId(8),
      parentSpanId: session?.executionSpanId ?? session?.sessionSpanId ?? null,
      startTimeUnixNano: msToNano(eventCreated),
      endTimeUnixNano: msToNano(eventCreated),
    };
  }

  if (type === "session.step.ended" || type === "session.step.failed") {
    const key = `${sessionID}:${assistantMessageID ?? ""}`;
    const st = assistantMessageID ? stepState.get(key) : null;
    const tokens = props.tokens as TokenUsage | undefined;
    const native = props.native && typeof props.native === "object" ? (props.native as JsonRecord) : {};
    const nativeInput = native.input ?? (native as { messages?: unknown }).messages ?? null;
    const nativeOutput = native.output ?? (native as { response?: unknown }).response ?? null;
    const output = nativeOutput ?? props.output ?? session?.lastOutput ?? null;
    const input = nativeInput ?? props.input ?? session?.lastPrompt ?? null;
    const started = st?.started ?? eventCreated;
    const spanId = st?.spanId ?? hexId(8);
    const parentSpanId = st?.parentSpanId ?? session?.executionSpanId ?? session?.sessionSpanId ?? null;
    const traceId = st?.traceId ?? session?.traceId ?? null;
    if (assistantMessageID) stepState.delete(key);

    return {
      ...base,
      observationType: "GENERATION",
      name: `opencode/${type}`,
      input,
      output,
      spanId,
      parentSpanId,
      traceId,
      started,
      eventCreated,
      startTimeUnixNano: msToNano(started),
      endTimeUnixNano: msToNano(eventCreated),
      completionStartTime: st?.completionStartTime ? new Date(st.completionStartTime).toISOString() : null,
      timeToFirstTokenMs: st?.completionStartTime ? st.completionStartTime - started : null,
      model: modelName(props.model as ModelRef | undefined) ?? st?.model ?? model,
      agent: st?.agent ?? agent,
      subagent: st?.agent ?? agent,
      modelParameters: st?.modelParameters ?? base.modelParameters,
      inputTokens: typeof tokens?.input === "number" ? tokens.input : null,
      outputTokens: typeof tokens?.output === "number" ? tokens.output : null,
      reasoningTokens: typeof tokens?.reasoning === "number" ? tokens.reasoning : null,
      cacheReadTokens: typeof tokens?.cache?.read === "number" ? tokens.cache.read : null,
      cacheWriteTokens: typeof tokens?.cache?.write === "number" ? tokens.cache.write : null,
      cost: typeof props.cost === "number" ? props.cost : null,
      error: type === "session.step.failed" ? props.error ?? "step.failed" : null,
    };
  }

  if (type === "session.tool.success" || type === "session.tool.failed") {
    const toolCallId = props.id ? String(props.id) : null;
    const ts = toolCallId ? toolState.get(toolCallId) : null;
    const started = ts?.started ?? eventCreated;
    const output = type === "session.tool.success" ? props.content ?? null : props.content ?? props.error ?? null;
    const name = props.name ? String(props.name) : ts?.name ?? null;
    if (toolCallId) toolState.delete(toolCallId);
    return {
      ...base,
      observationType: "TOOL",
      name: `opencode/${name ?? type}`,
      toolName: name,
      toolCallId,
      input: ts?.input ?? props.input ?? null,
      output,
      spanId: ts?.spanId ?? hexId(8),
      parentSpanId: ts?.parentSpanId ?? session?.executionSpanId ?? session?.sessionSpanId ?? null,
      traceId: ts?.traceId ?? session?.traceId ?? null,
      started,
      eventCreated,
      startTimeUnixNano: msToNano(started),
      endTimeUnixNano: msToNano(eventCreated),
      error: type === "session.tool.failed" ? props.error ?? "tool.failed" : null,
    };
  }

  if (type === "session.usage.updated" || type === "session.usage.recorded") {
    // `session.step.ended` es la única fuente de tokens y coste: estos eventos no llevan uso.
    return {
      ...base,
      observationType: "event",
      inputTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      cost: null,
      spanId: hexId(8),
      parentSpanId: session?.executionSpanId ?? session?.sessionSpanId ?? null,
      startTimeUnixNano: msToNano(eventCreated),
      endTimeUnixNano: msToNano(eventCreated),
    };
  }

  if (type === "session.execution.succeeded" || type === "session.execution.failed" || type === "session.execution.interrupted") {
    const started = session?.executionStarted ?? eventCreated;
    const spanId = session?.executionSpanId ?? hexId(8);
    const parentSpanId = session?.parentID ? sessionState.get(session.parentID)?.sessionSpanId ?? null : null;
    const result = {
      ...base,
      observationType: "AGENT",
      name: `opencode/${type}`,
      input: session?.lastPrompt ?? null,
      output: type === "session.execution.succeeded" ? session?.lastOutput ?? null : null,
      spanId,
      parentSpanId,
      started,
      eventCreated,
      startTimeUnixNano: msToNano(started),
      endTimeUnixNano: msToNano(eventCreated),
      error: type === "session.execution.succeeded" ? null : props.error ?? type,
    };
    if (session) {
      session.executionSpanId = undefined;
      session.executionStarted = undefined;
    }
    return result;
  }

  return base;
}

export async function setup(ctx: PluginCtx = {}) {
  const root = ctx.location?.directory || process.cwd();
  const script = findSendScript(root);
  if (!script || !ctx.event?.subscribe) return () => {};

  const controller = new AbortController();
  void (async () => {
    try {
      for await (const event of ctx.event!.subscribe({ types: [...EVENT_TYPES], signal: controller.signal })) {
        try {
          const props = eventProps(event);
          const type = String(event.type ?? "");
          const mapped = mapOpenCodeEvent(event);

          // No emitir eventos de actualización ni spans incompletos.
          if (
            type === "session.agent.selected" ||
            type === "session.model.selected" ||
            type === "session.execution.started" ||
            type === "session.step.started" ||
            type === "session.step.first-token" ||
            type === "session.step.streamed" ||
            type === "session.text.started" ||
            type === "session.reasoning.started" ||
            type === "session.tool.called" ||
            type === "session.tool.input.started" ||
            type === "session.tool.input.ended"
          ) {
            continue;
          }

          // `session.created` sirve para correlación; no se emite span incompleto.
          if (type === "session.created") continue;

          // `session.step.started` no se emite.
          if (type === "session.step.started") continue;

          fireAndForget(script, mapped as Record<string, unknown>, root);
        } catch {
          /* evento individual */
        }
      }
    } catch {
      /* abort */
    }
  })();

  return () => controller.abort();
}

/** Forma compatible con Plugin.define({ id, setup }) de OpenCode V2. */
export default { id, setup };
