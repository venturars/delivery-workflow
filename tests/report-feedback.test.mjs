// report-feedback: borrador enmascarado desde los spans de Phoenix, URL issues/new, plantilla y etiqueta.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FEEDBACK_LABEL,
  FEEDBACK_LABEL_DESCRIPTION,
  FEEDBACK_REPO,
  MAX_URL_BYTES,
  NEW_ISSUE_BASE,
  ReportFeedbackError,
  buildDraftFields,
  buildIssuesNewUrl,
  defaultTitle,
  draftFeedback,
  ensureFeedbackLabel,
  findSimilarIssues,
  formatDraftMarkdown,
  parseArgs,
  run,
} from "../.apm/skills/report-feedback/scripts/report-feedback.mjs";
import { PhoenixSpansError, selectTrace } from "../.apm/skills/report-feedback/scripts/phoenix-spans.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = join(root, ".apm/skills/report-feedback");
const TEMPLATE = join(root, ".github/ISSUE_TEMPLATE/feedback.yml");
const ENSURE_SH = join(SKILL, "scripts/ensure-feedback-label.sh");
const SPANS_RESPONSE = JSON.parse(readFileSync(join(root, "tests/fixtures/phoenix/spans-response.json"), "utf8"));
const TRACE_RECENT = "ab0acad0f041948919bae22e1d10d59c";
const TRACE_OLD = "4227acf4ec834d2cd5ef237a56bccc25";
const GITHUB_TOKEN = "ghp_abcdefghijklmnopqrstuvwxyz012345";
const ENV_SECRET = "valor-secreto-del-env-99";

// El interruptor también se lee de process.env: los tests parten sin él.
delete process.env.PHOENIX_COLLECTOR_ENDPOINT;

function project() {
  return mkdtempSync(join(tmpdir(), "report-feedback-"));
}

function writeEnv(dir, values) {
  writeFileSync(join(dir, ".env"), `${Object.entries(values).map(([k, v]) => `${k}=${v}`).join("\n")}\n`);
}

const ENDPOINT = "http://127.0.0.1:6006";

// API de Phoenix simulada: salud y spans filtrables por trace_id.
function phoenixFetch({ healthOk = true, spans = SPANS_RESPONSE.data, failNetwork = false, status = 200, requests = [] } = {}) {
  return async (url) => {
    requests.push(String(url));
    if (failNetwork) throw new Error("ECONNREFUSED");
    const u = new URL(String(url));
    const reply = (ok, code, value) => ({ ok, status: code, text: async () => (typeof value === "string" ? value : JSON.stringify(value)) });
    if (u.pathname === "/healthz") return healthOk ? reply(true, 200, "OK") : reply(false, 503, "down");
    if (u.pathname === "/v1/projects/delivery-workflow/spans") {
      if (status !== 200) return reply(false, status, "");
      const wanted = u.searchParams.getAll("trace_id");
      return reply(true, 200, { data: spans.filter((sp) => !wanted.length || wanted.includes(sp.context.trace_id)), next_cursor: null });
    }
    return reply(false, 404, "missing");
  };
}

function draftOpts(dir, extra = {}) {
  return {
    command: "draft",
    root: dir,
    expected: "La skill debía abrir issues/new con borrador.",
    happened: "El ciclo se detuvo.",
    title: null,
    limit: 20,
    noOpen: true,
    traceId: null,
    repo: FEEDBACK_REPO,
    ...extra,
  };
}

function ghExec(dir, issues = [], calls = []) {
  return async (cmd, args) => {
    calls.push([cmd, ...(args ?? [])]);
    if (cmd === "git" && args?.[0] === "rev-parse") return { ok: true, out: dir };
    if (cmd === "gh" && args?.[0] === "issue") return { ok: true, out: JSON.stringify(issues) };
    return { ok: false, out: `sin simulación: ${cmd}` };
  };
}

test("parseArgs exige orden y valida flags", async () => {
  assert.equal(parseArgs(["draft", "--no-open"]).command, "draft");
  assert.equal(parseArgs(["draft", "--limit", "5"]).limit, 5);
  assert.equal(parseArgs(["draft", "--trace-id", TRACE_OLD]).traceId, TRACE_OLD);
  assert.throws(() => parseArgs(["draft", "--limit", "x"]), (e) => e instanceof ReportFeedbackError && e.code === 2);
  assert.throws(() => parseArgs(["draft", "--root"]), (e) => e.code === 2);
  assert.throws(() => parseArgs(["draft", "--trace-id"]), (e) => e.code === 2 && /--trace-id necesita/.test(e.message));
  await assert.rejects(() => run(["otra"]), (e) => e instanceof ReportFeedbackError && e.code === 2 && /Uso:/.test(e.message));
});

test("draft desde spans de Phoenix", async () => {
  // Escenario 17: con y sin --trace-id; sin conversación completa; la URL lleva labels=feedback.
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: ENDPOINT });
  const ghCalls = [];
  const requests = [];
  const opened = [];
  const deps = {
    exec: ghExec(dir, [{ number: 99, title: "Report claude concept-tester TASK-05", body: "falló concept-tester en TASK-05 con claude 0.0.0-test", url: `https://github.com/${FEEDBACK_REPO}/issues/99` }], ghCalls),
    fetchImpl: phoenixFetch({ requests }),
    openBrowser: async (url) => {
      opened.push(url);
      return { ok: true };
    },
  };

  // Sin --trace-id: la traza más reciente.
  const latest = await draftFeedback(draftOpts(dir, { noOpen: false }), deps);
  const f = latest.draft.fields;
  assert.equal(f.traceId, TRACE_RECENT);
  assert.equal(f.subagent, "concept-tester");
  assert.equal(f.roundOrClose, "5");
  assert.equal(f.packageVersion, "0.0.0-test");
  assert.equal(f.tool, "claude");
  assert.equal(f.model, "claude-opus-4-7");
  assert.equal(f.issue, "381");
  assert.equal(f.task, "TASK-05");
  assert.equal(f.huella, "0123456789abcdef");
  const body = latest.draft.body;
  for (const text of ["Qué se esperaba", "Qué pasó", "concept-tester", "claude-opus-4-7", "381", "TASK-05", "0123456789abcdef", TRACE_RECENT, "0.0.0-test"]) {
    assert.ok(body.includes(text), `el borrador debe incluir ${text}`);
  }
  assert.ok(!body.includes("Implementa la task de ejemplo"), "sin el encargo ni la conversación completa");
  assert.ok(!body.includes("Hecho. Sin hallazgos."), "sin la salida del subagente");
  assert.match(body, /Sin transcripción completa/);
  assert.match(latest.url, new RegExp(`^${NEW_ISSUE_BASE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.equal(new URL(latest.url).searchParams.get("labels"), "feedback");
  assert.equal(latest.opened, true);
  assert.equal(opened.length, 1);
  assert.ok(latest.urlBytes <= MAX_URL_BYTES);
  assert.ok(!requests.some((u) => new URL(u).searchParams.has("trace_id")), "sin --trace-id no filtra por traza");
  assert.equal(latest.similarIssues[0].number, 99);
  assert.ok(ghCalls.some((a) => a.includes("feedback")), "busca issues con la etiqueta feedback");

  // Con --trace-id: esa traza, filtrada en el servidor.
  requests.length = 0;
  const chosen = await draftFeedback(draftOpts(dir, { traceId: TRACE_OLD }), deps);
  assert.equal(chosen.draft.fields.traceId, TRACE_OLD);
  assert.equal(chosen.draft.fields.issue, "380");
  assert.equal(chosen.draft.fields.huella, "d3ec148274c2abbb");
  assert.equal(chosen.draft.fields.subagent, "code-tester");
  assert.equal(chosen.draft.fields.model, "claude-sonnet-5-5");
  assert.ok(requests.some((u) => new URL(u).searchParams.get("trace_id") === TRACE_OLD));
  assert.equal(chosen.opened, false);
});

test("draft sin Phoenix falla", async () => {
  // Escenario 18: Phoenix no responde, responde con error o falta la variable. Sin borrador y con el nombre de la variable.
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: ENDPOINT });
  let ghCalls = 0;
  const exec = async (cmd) => {
    if (cmd === "gh") ghCalls += 1;
    return { ok: true, out: dir };
  };
  const opened = [];
  const openBrowser = async (url) => opened.push(url);

  for (const fetchImpl of [phoenixFetch({ failNetwork: true }), phoenixFetch({ healthOk: false })]) {
    await assert.rejects(
      () => draftFeedback(draftOpts(dir, { noOpen: false }), { fetchImpl, exec, openBrowser }),
      (e) => e instanceof PhoenixSpansError && /PHOENIX_COLLECTOR_ENDPOINT/.test(e.message),
    );
  }
  assert.equal(ghCalls, 0, "sin Phoenix no se busca nada ni se inventa un borrador");
  assert.deepEqual(opened, []);

  const sinVariable = project();
  writeFileSync(join(sinVariable, ".env"), "FOO=1\n");
  await assert.rejects(
    () => draftFeedback(draftOpts(sinVariable), { fetchImpl: phoenixFetch(), exec: async () => ({ ok: true, out: sinVariable }) }),
    (e) => e instanceof ReportFeedbackError && /PHOENIX_COLLECTOR_ENDPOINT/.test(e.message),
  );
});

test("draft enmascara", async () => {
  // Escenario 19: un token y un valor del .env en los campos de la traza no llegan al borrador ni a la URL.
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: ENDPOINT, GITHUB_TOKEN: ENV_SECRET });
  const spans = structuredClone(SPANS_RESPONSE.data);
  const withSecrets = spans.find((sp) => sp.context.trace_id === TRACE_RECENT && sp.attributes["metadata.task"]);
  withSecrets.attributes["metadata.task"] = `TASK-05 ${GITHUB_TOKEN}`;
  withSecrets.attributes["gen_ai.request.model"] = ENV_SECRET;
  withSecrets.attributes["metadata.subagent"] = "Bearer abcdefghijklmnopqrstuvwxyz0123456789";

  const result = await draftFeedback(
    draftOpts(dir, { happened: `Falló con ${GITHUB_TOKEN} y ${ENV_SECRET}`, title: `Report con ${ENV_SECRET}` }),
    { fetchImpl: phoenixFetch({ spans }), exec: ghExec(dir) },
  );
  const everything = JSON.stringify(result);
  for (const secret of [GITHUB_TOKEN, ENV_SECRET, "abcdefghijklmnopqrstuvwxyz0123456789"]) {
    assert.ok(!everything.includes(secret), `no debe aparecer ${secret.slice(0, 8)}`);
    assert.ok(!decodeURIComponent(result.url).includes(secret));
  }
  assert.match(result.draft.body, /\[REDACTED\]/);
});

test("draft con un id de traza que no existe o sin spans falla con mensaje claro", async () => {
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: ENDPOINT });
  const deps = { fetchImpl: phoenixFetch(), exec: ghExec(dir) };
  // CB-08
  await assert.rejects(
    () => draftFeedback(draftOpts(dir, { traceId: "f".repeat(32) }), deps),
    (e) => e instanceof PhoenixSpansError && e.message.includes("f".repeat(32)),
  );
  // CB-09: Phoenix responde sin spans.
  await assert.rejects(
    () => draftFeedback(draftOpts(dir), { ...deps, fetchImpl: phoenixFetch({ spans: [] }) }),
    (e) => e instanceof PhoenixSpansError && /no hay spans/.test(e.message) && /ciclo/.test(e.message) && /PHOENIX_COLLECTOR_ENDPOINT/.test(e.message),
  );
  // El proyecto aún no existe en Phoenix.
  await assert.rejects(
    () => draftFeedback(draftOpts(dir), { ...deps, fetchImpl: phoenixFetch({ status: 404 }) }),
    /proyecto delivery-workflow/,
  );
});

test("CB-04: URL larga se acorta y avisa", () => {
  const huge = "x".repeat(12000);
  const built = buildIssuesNewUrl({
    title: "Report oversized feedback body",
    body: `## Qué pasó\n\n${huge}\n`,
  });
  assert.equal(built.truncated, true);
  assert.ok(built.bytes <= MAX_URL_BYTES);
  assert.match(built.body, /acortado|8KB/i);
});

test("selectTrace y formatDraftMarkdown sin inventar transcripción", () => {
  assert.throws(() => selectTrace([]), /no hay spans/i);
  const traces = [{ id: "a", traceId: "a" }, { id: "b", traceId: "b" }];
  assert.equal(selectTrace(traces, "b").id, "b");
  const fields = buildDraftFields({
    expected: "ok",
    happened: "ko",
    meta: {
      subagent: "code-tester",
      roundOrClose: "1",
      packageVersion: "1.0.0",
      tool: "cursor",
      model: "gpt",
      issue: "1",
      task: "TASK-01",
      huella: "abc",
      traceId: "tr",
      name: "n",
    },
  });
  const md = formatDraftMarkdown(fields);
  assert.match(md, /Sin transcripción completa/);
  assert.match(md, /Traza de Phoenix:\*\* tr/);
  assert.match(defaultTitle(fields), /^Report /);
  assert.match(formatDraftMarkdown(buildDraftFields({ expected: "", happened: "", meta: {} })), /Hueco/);
});

test("findSimilarIssues puntúa por señales", () => {
  const similar = findSimilarIssues(
    [
      { number: 1, title: "Unrelated", body: "nada", url: "u1" },
      { number: 2, title: "Report code-developer", body: "paquete 2.3.1 en claude", url: "u2" },
    ],
    {
      packageVersion: "2.3.1",
      subagent: "code-developer",
      tool: "claude",
      task: "TASK-06",
      model: "",
      happened: "falló",
      expected: "",
    },
    { minScore: 2 },
  );
  assert.equal(similar[0].number, 2);
});

test("ensure-label crea o reporta existente", async () => {
  const calls = [];
  const execExists = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args.includes("list")) return { ok: true, out: JSON.stringify([{ name: "feedback" }]) };
    return { ok: false, out: "no create" };
  };
  const exists = await ensureFeedbackLabel({ exec: execExists });
  assert.equal(exists.result, "exists");

  const execCreate = async (cmd, args) => {
    if (args.includes("list")) return { ok: true, out: JSON.stringify([]) };
    if (args.includes("create")) return { ok: true, out: "" };
    return { ok: false, out: "x" };
  };
  const created = await ensureFeedbackLabel({ exec: execCreate, repo: FEEDBACK_REPO });
  assert.equal(created.result, "created");
  assert.equal(created.label, FEEDBACK_LABEL);
});

test("run draft --no-open imprime JSON", async () => {
  const dir = project();
  writeEnv(dir, { PHOENIX_COLLECTOR_ENDPOINT: ENDPOINT });
  const out = await run(["draft", "--root", dir, "--expected", "e", "--happened", "h", "--no-open"], {
    fetchImpl: phoenixFetch(),
    exec: async (cmd) => {
      if (cmd === "git") return { ok: true, out: dir };
      if (cmd === "gh") return { ok: true, out: "[]" };
      return { ok: false, out: cmd };
    },
    openBrowser: async () => ({ ok: true }),
  });
  const json = JSON.parse(out);
  assert.equal(json.opened, false);
  assert.ok(json.url.startsWith(NEW_ISSUE_BASE));
  assert.equal(json.phoenix.host, ENDPOINT);
  assert.equal(json.draft.fields.traceId, TRACE_RECENT);
});

test("plantilla y etiqueta de feedback presentes y citan Phoenix", () => {
  assert.ok(existsSync(join(SKILL, "SKILL.md")), "SKILL.md de report-feedback");
  const skill = readFileSync(join(SKILL, "SKILL.md"), "utf8");
  assert.match(skill, /^name:\s*report-feedback\s*$/m);
  assert.match(skill, /delivery-workflow\/references\/tool-paths\.md/);
  assert.match(skill, /PHOENIX_COLLECTOR_ENDPOINT/);
  assert.match(skill, /Phoenix/);

  assert.ok(existsSync(TEMPLATE), "plantilla .github/ISSUE_TEMPLATE/feedback.yml");
  const tpl = readFileSync(TEMPLATE, "utf8");
  assert.match(tpl, /labels:\s*\[["']feedback["']\]/);
  assert.match(tpl, /Phoenix/);
  for (const label of ["Qué se esperaba", "Qué pasó", "Subagente", "Versión del paquete", "Herramienta", "Modelo"]) assert.match(tpl, new RegExp(label));

  assert.ok(existsSync(ENSURE_SH), "ensure-feedback-label.sh");
  const sh = readFileSync(ENSURE_SH, "utf8");
  assert.match(sh, /label=feedback/);
  assert.match(sh, /gh label create/);
  assert.match(sh, /Phoenix/);
  assert.match(FEEDBACK_LABEL_DESCRIPTION, /Phoenix/);
  assert.ok(statSync(ENSURE_SH).mode & 0o111, "el script es ejecutable");
});
