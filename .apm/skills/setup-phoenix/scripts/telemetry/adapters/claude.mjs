#!/usr/bin/env node
// Adaptador Claude Code → send.mjs. Observador: sin JSON de decisión, exit 0.
// Tokens solo cuando Claude los aporta (PostToolUse Agent foreground completed). No inventar usage.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readTranscriptAssignment, readTranscriptUsageDelta, resolveClaudeTranscriptPath } from "../claude-transcript-usage.mjs";
import { loadSessionState, mergeSessionState, parseAssignment, readStdin, sendTelemetry } from "../send.mjs";

const TOOL = "claude";
const ASSIGNMENT_KEYS = ["issue", "huella", "roundOrClose", "task"];

function hasAssignment(value) {
  return Boolean(value) && ASSIGNMENT_KEYS.some((key) => value[key] != null);
}

function assignmentOf(value) {
  return Object.fromEntries(ASSIGNMENT_KEYS.map((key) => [key, value?.[key] ?? null]));
}

function present(value) {
  return value !== null && value !== undefined && value !== "";
}

function sessionKey(payload) {
  return payload.session_id || payload.sessionId || "claude-default";
}

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function usageOf(usage) {
  return {
    inputTokens: num(usage.input_tokens ?? usage.inputTokens ?? usage.input ?? usage.prompt_tokens),
    outputTokens: num(usage.output_tokens ?? usage.outputTokens ?? usage.output ?? usage.completion_tokens),
    totalTokens: num(usage.total_tokens ?? usage.totalTokens ?? usage.totalTokens ?? usage.total),
    cacheReadTokens: num(usage.cache_read_input_tokens ?? usage.cacheReadInputTokens ?? usage.cache_read_tokens ?? usage.cacheReadTokens),
    cacheWriteTokens: num(usage.cache_creation_input_tokens ?? usage.cacheCreationInputTokens ?? usage.cache_write_tokens ?? usage.cacheWriteTokens),
  };
}

export function mapClaudePayload(payload = {}) {
  const event = String(payload.hook_event_name || payload.event || "");
  const sessionId = sessionKey(payload);
  const agent = payload.agent_type || payload.agent_id || null;
  const base = {
    tool: TOOL,
    harnessEvent: event,
    sessionId,
    sessionID: sessionId,
    raw: payload,
    agent,
    subagent: agent,
    parentSpanKey: payload.agent_id || null,
    sessionParentId: payload.parent_agent_id || payload.parent_conversation_id || null,
    orchestrator: payload.parent_agent_id ? "claude" : null,
    turnId: payload.turn_id ?? null,
    model: payload.model ?? null,
    observationType: "event",
  };

  if (event === "SessionStart") return { ...base, model: payload.model ?? null, subagent: null, agent: null, observationType: "span" };

  if (event === "UserPromptSubmit") {
    const prompt = payload.prompt ?? payload.user_prompt ?? payload.content ?? "";
    const parsed = parseAssignment(prompt);
    return { ...base, promptText: prompt, input: prompt, issue: parsed.issue, huella: parsed.huella, roundOrClose: parsed.roundOrClose, task: parsed.task };
  }

  if (event === "SubagentStart") {
    const prompt = payload.prompt ?? payload.tool_input?.prompt ?? "";
    const parsed = parseAssignment(prompt);
    return {
      ...base,
      subagent: payload.agent_type || payload.agent_id || null,
      agent: payload.agent_type || payload.agent_id || null,
      parentSpanKey: payload.agent_id || null,
      sessionParentId: payload.parent_agent_id || payload.parent_conversation_id || sessionId,
      orchestrator: "claude",
      model: payload.model ?? base.model,
      promptText: prompt,
      input: prompt,
      issue: parsed.issue,
      huella: parsed.huella,
      roundOrClose: parsed.roundOrClose,
      task: parsed.task,
    };
  }

  if (event === "PreModelSwitch" || event === "PostModelSwitch") {
    return { ...base, model: payload.to_model ?? payload.from_model ?? payload.model ?? null, responseModel: payload.to_model ?? null };
  }

  if (event === "PostToolUse" || event === "PostToolUseFailure") {
    const response = payload.tool_response ?? payload.response ?? {};
    const completed = response.status === "completed" || response.completed === true;
    const asyncLaunched = response.status === "async_launched" || response.async_launched === true;
    const isAgentTool = !payload.tool_name || payload.tool_name === "Agent" || payload.tool_name === "Task";
    const usage = response.usage ?? {};
    const usageMapped = usageOf(usage);
    const totalTokens = num(response.totalTokens ?? response.total_tokens ?? usageMapped.totalTokens);
    const output = response.content ?? response.output ?? response.text ?? response.result ?? null;
    const toolName = payload.tool_name ?? null;
    const failed = event === "PostToolUseFailure";

    // PostToolUse(Agent) foreground completed: usage + model del subagente. Async no inventa tokens.
    if (isAgentTool) {
      const toolPrompt = typeof payload.tool_input?.prompt === "string" ? payload.tool_input.prompt : "";
      const fromPrompt = parseAssignment(toolPrompt);
      return {
        ...base,
        ...(hasAssignment(fromPrompt) ? assignmentOf(fromPrompt) : {}),
        observationType: "AGENT",
        subagent: payload.agent_type || response.agent_type || response.agentType || null,
        agent: payload.agent_type || response.agent_type || response.agentType || null,
        parentSpanKey: payload.agent_id || response.agent_id || response.agentId || null,
        model: response.resolvedModel || response.model || response.modelsUsed?.[0] || payload.model || null,
        models: response.modelsUsed ?? null,
        inputTokens: !asyncLaunched && completed ? usageMapped.inputTokens : null,
        outputTokens: !asyncLaunched && completed ? usageMapped.outputTokens : null,
        totalTokens: !asyncLaunched && completed ? totalTokens : null,
        cacheReadTokens: !asyncLaunched && completed ? usageMapped.cacheReadTokens : null,
        cacheWriteTokens: !asyncLaunched && completed ? usageMapped.cacheWriteTokens : null,
        input: payload.tool_input ?? null,
        output,
        toolName,
        toolCallId: payload.tool_use_id ?? null,
        error: failed ? payload.error ?? "tool.failed" : null,
      };
    }

    return {
      ...base,
      observationType: "TOOL",
      toolName,
      toolCallId: payload.tool_use_id ?? null,
      input: payload.tool_input ?? null,
      output,
      durationMs: num(payload.duration_ms ?? payload.duration),
      error: failed ? payload.error ?? payload.error_message ?? "tool.failed" : null,
    };
  }

  if (event === "SubagentStop") {
    return {
      ...base,
      observationType: "AGENT",
      subagent: payload.agent_type || payload.agent_id || null,
      agent: payload.agent_type || payload.agent_id || null,
      parentSpanKey: payload.agent_id || null,
      output: payload.last_assistant_message ?? payload.summary ?? null,
      agentTranscriptPath: payload.agent_transcript_path ?? null,
      status: payload.status ?? null,
      durationMs: num(payload.duration_ms ?? payload.duration),
      // Claude no documenta token_usage en SubagentStop. No inventar.
      inputTokens: null,
      outputTokens: null,
    };
  }

  if (event === "Stop" || event === "StopFailure" || event === "SessionEnd") {
    return {
      ...base,
      observationType: event === "SessionEnd" ? "span" : "AGENT",
      model: payload.model ?? null,
      output: payload.last_assistant_message ?? null,
      status: payload.status ?? null,
      error: event === "StopFailure" ? payload.error ?? payload.error_message ?? event : null,
    };
  }

  return base;
}

function hasHookUsage(mapped) {
  return mapped.inputTokens != null || mapped.outputTokens != null || mapped.totalTokens != null;
}

function mergeTranscriptUsage(mapped, usage) {
  if (!usage) return mapped;
  if (hasHookUsage(mapped)) return mapped;
  return {
    ...mapped,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
  };
}

export function enrichClaudeUsageFromTranscript(mapped, payload, cwd) {
  const path = resolveClaudeTranscriptPath(payload, mapped.harnessEvent);
  if (!path) return mapped;
  const { usage } = readTranscriptUsageDelta(path, cwd);
  return mergeTranscriptUsage(mapped, usage);
}

export async function handleClaude(payload, opts = {}) {
  // Cursor importa los hooks de `.claude/`: dentro de Cursor este adaptador calla para no duplicar eventos.
  const env = opts.env ?? process.env;
  if (env.CURSOR_VERSION || env.CURSOR_TRACE_ID) return { sent: false, queued: false, reason: "dentro de Cursor: el adaptador de Claude no envía" };
  const cwd = opts.cwd ?? process.cwd();
  let mapped = mapClaudePayload(payload);
  const key = mapped.sessionId || "claude-default";

  const transcriptEvents = new Set(["Stop", "StopFailure", "SessionEnd", "SubagentStop", "PostToolUse", "PostToolUseFailure"]);
  if (transcriptEvents.has(mapped.harnessEvent)) {
    mapped = enrichClaudeUsageFromTranscript(mapped, payload, cwd);
  }

  // El hook de arranque del subagente no trae el texto del encargo: al pararse, el encargo sale de su transcripción.
  if (mapped.harnessEvent === "SubagentStop") {
    const fromTranscript = readTranscriptAssignment(payload.agent_transcript_path);
    if (hasAssignment(fromTranscript)) mapped = { ...mapped, ...assignmentOf(fromTranscript) };
  }

  if (mapped.harnessEvent === "UserPromptSubmit" || mapped.harnessEvent === "SubagentStart") {
    const patch = {};
    const withBlock = hasAssignment(mapped);
    for (const key of ASSIGNMENT_KEYS) {
      if (withBlock || present(mapped[key])) patch[key] = mapped[key] ?? null;
    }
    for (const key of ["subagent", "model", "agent"]) {
      if (present(mapped[key])) patch[key === "subagent" ? "lastSubagent" : key] = mapped[key];
    }
    mergeSessionState(key, patch, cwd);
  }

  if ((mapped.harnessEvent === "PreModelSwitch" || mapped.harnessEvent === "PostModelSwitch") && present(mapped.model)) {
    mergeSessionState(key, { model: mapped.model }, cwd);
  }

  const state = opts.skipState ? {} : loadSessionState(key, cwd);
  const assignment = hasAssignment(mapped) ? assignmentOf(mapped) : assignmentOf(state);
  return sendTelemetry(
    {
      ...mapped,
      ...assignment,
      model: mapped.model ?? state.model ?? null,
    },
    opts,
  );
}

async function main() {
  try {
    const raw = await readStdin();
    const payload = raw.trim() ? JSON.parse(raw) : {};
    await handleClaude(payload);
  } catch {
    /* no bloquear */
  }
  process.exit(0);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main();
}
