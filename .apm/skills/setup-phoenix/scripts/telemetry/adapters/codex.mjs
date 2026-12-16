#!/usr/bin/env node
// Adaptador Codex → send.mjs. `GENERATION` por PostModelRequest. No contar usage dos veces.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadSessionState, mergeSessionState, parseAssignment, readStdin, sendTelemetry } from "../send.mjs";

const TOOL = "codex";
const JSON_STDOUT_EVENTS = new Set(["SubagentStop", "Stop"]);

function sessionKey(payload) {
  return payload.session_id || payload.sessionId || "codex-default";
}

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function usageOf(usage) {
  return {
    inputTokens: num(usage.input_tokens ?? usage.inputTokens ?? usage.input ?? usage.prompt_tokens ?? usage.inputTokens ?? usage.input_tokens),
    outputTokens: num(usage.output_tokens ?? usage.outputTokens ?? usage.output ?? usage.completion_tokens),
    totalTokens: num(usage.total_tokens ?? usage.totalTokens ?? usage.total_tokens ?? usage.total),
    reasoningTokens: num(usage.reasoning_tokens ?? usage.reasoningTokens ?? usage.reasoning_output_tokens ?? usage.reasoning_output_tokens ?? usage.reasoningTokens),
    cacheReadTokens: num(usage.cached_input_tokens ?? usage.cache_read_input_tokens ?? usage.cache_read_tokens ?? usage.cacheReadTokens ?? usage.cache_read),
    cacheWriteTokens: num(usage.cache_write_tokens ?? usage.cacheCreationTokens ?? usage.cache_creation_tokens ?? usage.cacheWriteTokens ?? usage.cache_write),
    usageDetails: usage && typeof usage === "object" ? usage : null,
  };
}

export function mapCodexPayload(payload = {}) {
  const event = String(payload.hook_event_name || payload.event || "");
  const sessionId = sessionKey(payload);
  const agent = payload.agent_type || payload.agent_id || null;
  const base = {
    tool: TOOL,
    harnessEvent: event,
    sessionId,
    sessionID: sessionId,
    model: payload.model ?? null,
    raw: payload,
    agent,
    subagent: agent,
    parentSpanKey: payload.agent_id || null,
    sessionParentId: sessionId,
    orchestrator: payload.agent_id ? "codex" : null,
    turnId: payload.turn_id ?? null,
    observationType: "event",
  };

  if (event === "SessionStart" || event === "SessionEnd") return { ...base, observationType: "span" };

  if (event === "UserPromptSubmit") {
    const prompt = payload.prompt ?? payload.user_prompt ?? payload.content ?? "";
    const parsed = parseAssignment(prompt);
    return { ...base, promptText: prompt, input: prompt, issue: parsed.issue, huella: parsed.huella, roundOrClose: parsed.roundOrClose, task: parsed.task };
  }

  if (event === "SubagentStart") {
    const prompt = payload.prompt ?? "";
    const parsed = parseAssignment(prompt);
    return {
      ...base,
      subagent: payload.agent_type || payload.agent_id || null,
      agent: payload.agent_type || payload.agent_id || null,
      parentSpanKey: payload.agent_id || null,
      sessionParentId: payload.session_id ?? sessionId,
      orchestrator: "codex",
      model: payload.model ?? base.model,
      promptText: prompt,
      input: prompt,
      issue: parsed.issue,
      huella: parsed.huella,
      roundOrClose: parsed.roundOrClose,
      task: parsed.task,
    };
  }

  if (event === "PreModelRequest") {
    return { ...base, observationType: "event", model: payload.model ?? base.model, turnId: payload.turn_id ?? null };
  }

  if (event === "PostModelRequest") {
    const usage = payload.token_usage ?? payload.usage ?? null;
    const mapped = usage && typeof usage === "object" ? usageOf(usage) : { inputTokens: null, outputTokens: null, totalTokens: null, reasoningTokens: null, cacheReadTokens: null, cacheWriteTokens: null, usageDetails: null };
    return {
      ...base,
      observationType: "GENERATION",
      subagent: payload.agent_type || null,
      agent: payload.agent_type || null,
      parentSpanKey: payload.agent_id || null,
      sessionParentId: payload.agent_id ? payload.session_id ?? sessionId : sessionId,
      orchestrator: payload.agent_id ? "codex" : null,
      model: payload.model ?? base.model,
      turnId: payload.turn_id ?? null,
      status: payload.status ?? null,
      error: payload.error ?? null,
      inputTokens: mapped.inputTokens,
      outputTokens: mapped.outputTokens,
      totalTokens: mapped.totalTokens,
      reasoningTokens: mapped.reasoningTokens,
      cacheReadTokens: mapped.cacheReadTokens,
      cacheWriteTokens: mapped.cacheWriteTokens,
      usageDetails: mapped.usageDetails,
      // no inventar usage si token_usage=null
    };
  }

  if (event === "PreToolUse" || event === "PostToolUse") {
    const failed = false;
    return {
      ...base,
      observationType: event === "PreToolUse" ? "event" : "TOOL",
      toolName: payload.tool_name ?? null,
      toolCallId: payload.tool_use_id ?? null,
      turnId: payload.turn_id ?? null,
      input: payload.tool_input ?? null,
      output: event === "PostToolUse" ? payload.tool_response ?? null : null,
      error: failed ? "tool.failed" : null,
    };
  }

  if (event === "SubagentStop") {
    return {
      ...base,
      observationType: "AGENT",
      subagent: payload.agent_type || payload.agent_id || null,
      agent: payload.agent_type || payload.agent_id || null,
      parentSpanKey: payload.agent_id || null,
      sessionParentId: payload.session_id ?? sessionId,
      output: payload.last_assistant_message ?? null,
      agentTranscriptPath: payload.agent_transcript_path ?? null,
      status: payload.status ?? null,
      // No contar `PostModelRequest` + `SubagentStop`. Tokens solo en GENERATION.
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
    };
  }

  if (event === "Stop") {
    return {
      ...base,
      observationType: "AGENT",
      output: payload.last_assistant_message ?? null,
      status: payload.status ?? null,
      stopHookActive: payload.stop_hook_active ?? null,
      // No contar `PostModelRequest` + `Stop`.
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
    };
  }

  return base;
}

export function stdoutForCodex(eventName) {
  if (JSON_STDOUT_EVENTS.has(eventName)) return "{}\n";
  return "";
}

function keyFor(payload) {
  const session = sessionKey(payload);
  const agent = payload.agent_id ? `:${payload.agent_id}` : "";
  const turn = payload.turn_id ? `:${payload.turn_id}` : "";
  return `${session}${agent}${turn}`;
}

export async function handleCodex(payload, opts = {}) {
  const mapped = mapCodexPayload(payload);
  const cwd = opts.cwd ?? process.cwd();
  const key = keyFor(payload);

  if (mapped.harnessEvent === "UserPromptSubmit" || mapped.harnessEvent === "SubagentStart") {
    mergeSessionState(key, { issue: mapped.issue, huella: mapped.huella, roundOrClose: mapped.roundOrClose, task: mapped.task, lastSubagent: mapped.subagent, model: mapped.model, agent: mapped.agent }, cwd);
  }

  if (mapped.harnessEvent === "PreModelRequest") {
    mergeSessionState(key, { modelRequestStarted: Date.now(), model: mapped.model }, cwd);
  }

  if (mapped.harnessEvent === "PostModelRequest") {
    // Guardar agregados para inspección, pero NO emitirlos en SubagentStop/Stop.
    const prev = loadSessionState(key, cwd);
    const inputTokens = (prev.inputTokens ?? 0) + (mapped.inputTokens ?? 0);
    const outputTokens = (prev.outputTokens ?? 0) + (mapped.outputTokens ?? 0);
    mergeSessionState(
      key,
      {
        inputTokens: mapped.inputTokens == null && mapped.outputTokens == null ? prev.inputTokens : inputTokens,
        outputTokens: mapped.inputTokens == null && mapped.outputTokens == null ? prev.outputTokens : outputTokens,
        model: mapped.model ?? prev.model,
        lastAgentId: mapped.parentSpanKey ?? prev.lastAgentId,
      },
      cwd,
    );
  }

  const state = opts.skipState ? {} : loadSessionState(key, cwd);
  const event = {
    ...mapped,
    issue: mapped.issue ?? state.issue ?? null,
    huella: mapped.huella ?? state.huella ?? null,
    roundOrClose: mapped.roundOrClose ?? state.roundOrClose ?? null,
    task: mapped.task ?? state.task ?? null,
    model: mapped.model ?? state.model ?? null,
    agent: mapped.agent ?? state.agent ?? null,
    subagent: mapped.subagent ?? state.lastSubagent ?? null,
  };

  if (mapped.harnessEvent === "PostModelRequest" && state.modelRequestStarted != null) {
    const ended = Date.now();
    event.started = state.modelRequestStarted;
    event.startTimeUnixNano = String(state.modelRequestStarted * 1_000_000);
    event.endTimeUnixNano = String(ended * 1_000_000);
    event.eventCreated = ended;
    event.created = ended;
  }

  // No añadir agregados a SubagentStop/Stop si ya se emiten GENERATION por PostModelRequest.
  return sendTelemetry(event, opts);
}

async function main() {
  let event = "";
  try {
    const raw = await readStdin();
    const payload = raw.trim() ? JSON.parse(raw) : {};
    event = String(payload.hook_event_name || payload.event || "");
    const out = stdoutForCodex(event);
    if (out) process.stdout.write(out);
    await handleCodex(payload);
  } catch {
    if (JSON_STDOUT_EVENTS.has(event)) process.stdout.write("{}\n");
  }
  process.exit(0);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main();
}
