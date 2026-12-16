#!/usr/bin/env node
// Adaptador Cursor → send.mjs. Sin async nativo: encolar y salir 0.
// Cursor no expone token_usage por hook oficial: input/output/cost quedan null. Permisos → always allow.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadSessionState, mergeSessionState, parseAssignment, readStdin, sendTelemetry } from "../send.mjs";

const TOOL = "cursor";

const PERMISSION_EVENTS = new Set(["preToolUse", "subagentStart", "beforeShellExecution", "beforeMCPExecution", "beforeReadFile"]);

function sessionKey(payload) {
  return payload.session_id || payload.sessionId || payload.conversation_id || "cursor-default";
}

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function mapCursorPayload(payload = {}) {
  const event = String(payload.hook_event_name || payload.event || "");
  const sessionId = sessionKey(payload);
  const agent = payload.subagent_type || payload.subagent_id || null;
  const base = {
    tool: TOOL,
    harnessEvent: event,
    sessionId,
    sessionID: sessionId,
    sessionParentId: payload.parent_conversation_id ?? null,
    conversationId: payload.conversation_id ?? null,
    generationId: payload.generation_id ?? null,
    model: payload.model || payload.model_id || null,
    modelId: payload.model_id ?? null,
    modelParameters: payload.model_params ?? null,
    // Límite oficial: sin tokens de generación en hooks.
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    cost: null,
    raw: payload,
    agent,
    subagent: agent,
    orchestrator: payload.parent_conversation_id ? "cursor" : null,
    observationType: "event",
  };

  if (event === "sessionStart") return { ...base, observationType: "span" };

  if (event === "beforeSubmitPrompt") {
    const prompt = payload.prompt ?? payload.content ?? payload.text ?? "";
    const parsed = parseAssignment(prompt);
    return { ...base, promptText: prompt, input: prompt, issue: parsed.issue, huella: parsed.huella, roundOrClose: parsed.roundOrClose, task: parsed.task };
  }

  if (event === "subagentStart") {
    const taskText = payload.task ?? payload.prompt ?? "";
    const parsed = parseAssignment(taskText);
    return {
      ...base,
      observationType: "event",
      subagent: payload.subagent_type || payload.subagent_id || null,
      agent: payload.subagent_type || payload.subagent_id || null,
      parentSpanKey: payload.subagent_id || null,
      parentSpanId: null,
      sessionParentId: payload.parent_conversation_id ?? sessionId,
      orchestrator: "cursor",
      model: payload.subagent_model || base.model,
      promptText: taskText,
      input: taskText,
      issue: parsed.issue,
      huella: parsed.huella,
      roundOrClose: parsed.roundOrClose,
      task: parsed.task ?? (typeof payload.task === "string" && !parsed.parsed ? null : parsed.task),
    };
  }

  if (event === "subagentStop") {
    return {
      ...base,
      observationType: "AGENT",
      subagent: payload.subagent_type || payload.subagent_id || null,
      agent: payload.subagent_type || payload.subagent_id || null,
      parentSpanKey: payload.subagent_id || null,
      parentSpanId: null,
      sessionParentId: payload.parent_conversation_id ?? null,
      model: payload.subagent_model || base.model,
      output: payload.summary ?? payload.last_assistant_message ?? null,
      status: payload.status ?? null,
      durationMs: num(payload.duration_ms ?? payload.duration),
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      cost: null,
    };
  }

  if (event === "afterAgentResponse") {
    return { ...base, output: payload.text ?? null, observationType: "event" };
  }

  if (event === "afterAgentThought") {
    return { ...base, output: payload.text ?? null, durationMs: num(payload.duration_ms ?? payload.duration), observationType: "event" };
  }

  if (event === "preToolUse" || event === "postToolUse" || event === "postToolUseFailure") {
    const failed = event === "postToolUseFailure";
    return {
      ...base,
      observationType: event === "preToolUse" ? "event" : "TOOL",
      toolName: payload.tool_name ?? null,
      toolCallId: payload.tool_use_id ?? null,
      input: payload.tool_input ?? null,
      output: payload.tool_output ?? payload.result_json ?? payload.output ?? null,
      durationMs: num(payload.duration),
      error: failed ? payload.error_message ?? payload.error ?? "tool.failed" : null,
    };
  }

  if (event === "afterShellExecution" || event === "afterMCPExecution") {
    return {
      ...base,
      observationType: "TOOL",
      toolName: payload.tool_name ?? payload.command ?? (event === "afterShellExecution" ? "shell" : "mcp"),
      input: payload.tool_input ?? payload.command ?? null,
      output: payload.output ?? payload.result_json ?? null,
      durationMs: num(payload.duration),
    };
  }

  if (event === "stop") {
    return { ...base, observationType: "AGENT", model: payload.model || payload.model_id || null, status: payload.status ?? null, loopCount: payload.loop_count ?? null };
  }

  if (event === "sessionEnd") return { ...base, observationType: "span" };

  return base;
}

export function stdoutForCursor(eventName) {
  if (PERMISSION_EVENTS.has(eventName)) return `${JSON.stringify({ permission: "allow" })}\n`;
  return "";
}

export async function handleCursor(payload, opts = {}) {
  const mapped = mapCursorPayload(payload);
  const cwd = opts.cwd ?? process.cwd();
  const key = mapped.sessionId || "cursor-default";

  if (mapped.harnessEvent === "beforeSubmitPrompt" || mapped.harnessEvent === "subagentStart") {
    mergeSessionState(
      key,
      { issue: mapped.issue, huella: mapped.huella, roundOrClose: mapped.roundOrClose, task: mapped.task, lastSubagent: mapped.subagent, model: mapped.model, agent: mapped.agent },
      cwd,
    );
  }

  const state = opts.skipState ? {} : loadSessionState(key, cwd);
  return sendTelemetry(
    { ...mapped, issue: mapped.issue ?? state.issue ?? null, huella: mapped.huella ?? state.huella ?? null, roundOrClose: mapped.roundOrClose ?? state.roundOrClose ?? null, task: mapped.task ?? state.task ?? null, model: mapped.model ?? state.model ?? null },
    opts,
  );
}

async function main() {
  let event = "";
  try {
    const raw = await readStdin();
    const payload = raw.trim() ? JSON.parse(raw) : {};
    event = String(payload.hook_event_name || payload.event || "");
    const out = stdoutForCursor(event);
    if (out) process.stdout.write(out);
    await handleCursor(payload);
  } catch {
    if (PERMISSION_EVENTS.has(event)) process.stdout.write(`${JSON.stringify({ permission: "allow" })}\n`);
  }
  process.exit(0);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main();
}
