import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseBody, hashTop, preserveCheckedTasks, replaceSections, tickTasks, tickTask, setState, findSecret, run, MAX_BODY,
  isRevisionComment, latestRevision, nextRevisionNumber, ensureRevisionHeader, formatReviewNotes,
  isTrusted, TRUSTED_ROLES, roundMark, sinceLastClose, untracedTasks, NOTHING_PENDING, isBot,
  filterPlanByRound, inferPlanAudience, taskRound, formatStatus, gh, IssueSpecError,
} from "../.apm/skills/issue-spec/scripts/issue-spec.mjs";

const TOP = "## Qué hay que hacer\n\nAlgo.\n\n## Cómo probarlo\n\n1. Mirar.\n\nRevisan: Ada";
const BODY = `${TOP}\n\n## Spec\n\n> Estado: **Borrador** · Creada: 2026-11-07 · Aprobada: —\n\n### Metadata\n\n## Tasks\n\n- [ ] **TASK-01:** Uno\n- [ ] **TASK-10:** Diez\n`;

test("la parte de arriba es lo anterior a las tres secciones", () => {
  const parsed = parseBody(BODY);
  assert.equal(parsed.top, TOP);
  assert.ok(parsed.sections.spec.startsWith("> Estado"));
  assert.equal(parsed.sections.plan, undefined);
});

test("escribir el plan conserva la spec, las tasks y la parte de arriba", () => {
  const next = replaceSections(BODY, { plan: "## Plan\n\n### Diseño técnico\n\nX" }, hashTop(TOP));
  const parsed = parseBody(next);
  assert.equal(parsed.top, TOP);
  assert.equal(parsed.sections.plan, "### Diseño técnico\n\nX");
  assert.ok(parsed.sections.tasks.includes("TASK-10"));
  assert.ok(next.indexOf("## Spec") < next.indexOf("## Plan") && next.indexOf("## Plan") < next.indexOf("## Tasks"));
});

test("preserveCheckedTasks conserva las [x] de los ids presentes y no reañade los eliminados", () => {
  const original = "- [x] **TASK-01:** Uno\n- [ ] **TASK-10:** Diez\n- [x] **TASK-20:** Veinte\n";
  const incoming = "- [ ] **TASK-01:** Uno editado\n- [ ] **TASK-02:** Nueva\n";
  const next = preserveCheckedTasks(original, incoming);
  assert.match(next, /^- \[x\] \*\*TASK-01:\*\*/m);
  assert.match(next, /^- \[ \] \*\*TASK-02:\*\*/m);
  assert.doesNotMatch(next, /TASK-20/);
});

test("write con --tasks conserva las [x] salvo con --reset-tasks", () => {
  const checked = tickTask(BODY, "TASK-01", hashTop(TOP));
  const incoming = "## Tasks\n\n- [ ] **TASK-01:** Uno\n- [ ] **TASK-10:** Diez";

  const kept = replaceSections(checked, { tasks: incoming }, hashTop(TOP), MAX_BODY, { resetTasks: false });
  assert.match(kept, /- \[x\] \*\*TASK-01:\*\*/);
  assert.match(kept, /- \[ \] \*\*TASK-10:\*\*/);

  const reset = replaceSections(checked, { tasks: incoming }, hashTop(TOP), MAX_BODY, { resetTasks: true });
  assert.match(reset, /- \[ \] \*\*TASK-01:\*\*/);
  assert.match(reset, /- \[ \] \*\*TASK-10:\*\*/);
});

test("si la parte de arriba cambió, no se escribe y sale con 3", () => {
  const edited = BODY.replace("Algo.", "Otra cosa.");
  assert.throws(() => replaceSections(edited, { plan: "X" }, hashTop(TOP)), { code: 3 });
});

test("sin huella no se escribe", () => {
  assert.throws(() => replaceSections(BODY, { plan: "X" }), { code: 1 });
});

test("un secreto bloquea la escritura sin mostrar el valor", () => {
  const token = `ghp_${"a".repeat(36)}`;
  assert.equal(findSecret(`token ${token}`), "token de GitHub");
  assert.throws(() => replaceSections(BODY, { plan: `usa ${token}` }, hashTop(TOP)), (error) => error.code === 4 && !error.message.includes(token));
});

test("un cuerpo de más de 65 536 caracteres sale con 5", () => {
  assert.throws(() => replaceSections(BODY, { plan: "x".repeat(MAX_BODY) }, hashTop(TOP)), { code: 5 });
});

test("tick marca solo la task pedida, no la que empieza igual", () => {
  const next = tickTask(BODY, "TASK-01", hashTop(TOP));
  assert.ok(next.includes("- [x] **TASK-01:**"));
  assert.ok(next.includes("- [ ] **TASK-10:**"));
  assert.equal(tickTask(next, "TASK-01", hashTop(TOP)), null);
  assert.throws(() => tickTask(BODY, "TASK-02", hashTop(TOP)), { code: 1 });
});

test("tickTasks marca un lote en una sola escritura e informa los ya marcados", () => {
  const checked = tickTask(BODY, "TASK-01", hashTop(TOP));
  const all = tickTasks(BODY, ["TASK-01", "TASK-10"], hashTop(TOP));
  assert.deepEqual(all.marked, ["TASK-01", "TASK-10"]);
  assert.deepEqual(all.already, []);
  assert.match(all.body, /- \[x\] \*\*TASK-01:\*\*/);
  assert.match(all.body, /- \[x\] \*\*TASK-10:\*\*/);

  const mixed = tickTasks(checked, ["TASK-01", "TASK-10"], hashTop(TOP));
  assert.deepEqual(mixed.marked, ["TASK-10"]);
  assert.deepEqual(mixed.already, ["TASK-01"]);
  assert.match(mixed.body, /- \[x\] \*\*TASK-01:\*\*/);
  assert.match(mixed.body, /- \[x\] \*\*TASK-10:\*\*/);
});

test("tickTasks omite ids repetidos y falla con un id ausente", () => {
  const repeated = tickTasks(BODY, ["TASK-01", "TASK-01"], hashTop(TOP));
  assert.deepEqual(repeated.marked, ["TASK-01"]);
  assert.deepEqual(repeated.already, []);
  assert.throws(() => tickTasks(BODY, ["TASK-02"], hashTop(TOP)), { code: 1 });
});

test("run tick con varios ids escribe una sola vez y mantiene el mensaje de un id", async () => {
  const calls = [];
  const call = async (args) => {
    calls.push(args);
    if (args[0] === "issue" && args[1] === "view") return JSON.stringify({ body: BODY });
    return "";
  };

  const many = await run(["tick", "7", "TASK-01", "TASK-10", "--expect-top", hashTop(TOP)], { run: call });
  assert.match(many, /TASK-01, TASK-10 marcadas/);
  assert.equal(calls.filter((a) => a[1] === "edit").length, 1);

  const single = await run(["tick", "7", "TASK-01", "--expect-top", hashTop(TOP)], { run: call });
  assert.match(single, /^Issue #7: TASK-01 marcada\.$/m);
});

test("state cambia la línea Estado con la fecha", () => {
  const next = setState(BODY, "Implementada", "2026-11-08", hashTop(TOP));
  assert.ok(next.includes("> Estado: **Implementada (2026-11-08)** · Creada: 2026-11-07"));
  assert.throws(() => setState(BODY, "Aprobada", "2026-11-08", hashTop(TOP)), { code: 1 });
});

test("run write lee, sustituye y escribe con gh", async () => {
  const dir = await mkdtemp(join(tmpdir(), "issue-spec-test-"));
  const plan = join(dir, "plan.md");
  await writeFile(plan, "## Plan\n\nNuevo");
  const calls = [];
  let written;
  const call = async (args) => {
    calls.push(args);
    if (args[0] === "issue" && args[1] === "view") return JSON.stringify({ body: BODY });
    if (args[1] === "edit") {
      const { readFile } = await import("node:fs/promises");
      written = await readFile(args[args.indexOf("--body-file") + 1], "utf8");
    }
    return "";
  };
  const output = await run(["write", "7", "--expect-top", hashTop(TOP), "--plan", plan], { run: call });
  assert.match(output, /plan escritas/);
  assert.deepEqual(calls[0], ["issue", "view", "7", "--json", "body"]);
  assert.equal(parseBody(written).sections.plan, "Nuevo");
  assert.equal(parseBody(written).top, TOP);
});

test("run read --section devuelve una sección", async () => {
  const call = async () => JSON.stringify({ body: BODY });
  assert.equal(await run(["read", "7", "--section", "top"], { run: call }), TOP);
  assert.equal(await run(["top-hash", "7"], { run: call }), hashTop(TOP));
});

const REV_TOP = "<!-- Revisión 1 -->";
const REV_BODY = `${REV_TOP}\n\n## Spec\n\n> Estado: **Borrador** · Creada: 2026-11-11 · Aprobada: —\n\n## Tasks\n\n- [ ] **TASK-01:** Uno\n`;

test("un comentario de revisión se reconoce por la primera línea", () => {
  assert.equal(isRevisionComment(REV_BODY), true);
  assert.equal(isRevisionComment(BODY), false);
  assert.equal(nextRevisionNumber([{ body: REV_BODY }]), 2);
  assert.equal(latestRevision([{ body: BODY }, { body: REV_BODY, id: 9 }]).id, 9);
});

test("ensureRevisionHeader no duplica la marca", () => {
  assert.match(ensureRevisionHeader("## Spec\n\nHola", 1), /^<!-- Revisión 1 -->/);
  assert.equal(ensureRevisionHeader(REV_BODY, 9).startsWith(REV_TOP), true);
});

test("tick en un comentario de revisión no usa el cuerpo de la issue", () => {
  const next = tickTask(REV_BODY, "TASK-01", hashTop(REV_TOP));
  assert.ok(next.includes("- [x] **TASK-01:**"));
  assert.ok(next.startsWith(REV_TOP));
  assert.throws(() => tickTask(REV_BODY, "TASK-01", hashTop(TOP)), { code: 3 });
});

test("formatReviewNotes junta reviews y comentarios de línea", () => {
  const text = formatReviewNotes({
    reviewDecision: "CHANGES_REQUESTED",
    reviews: [{ author: { login: "ada" }, state: "CHANGES_REQUESTED", body: "Cambia el nombre." }],
    lineComments: [{ user: { login: "ada" }, path: "src/a.js", line: 3, body: "aquí" }],
  });
  assert.match(text, /CHANGES_REQUESTED/);
  assert.match(text, /Cambia el nombre/);
  assert.match(text, /src\/a.js:3/);
});

test("run write --revision parchea el comentario y no el cuerpo", async () => {
  const dir = await mkdtemp(join(tmpdir(), "issue-spec-rev-"));
  const plan = join(dir, "plan.md");
  await writeFile(plan, "## Plan\n\nNuevo");
  const calls = [];
  let patched;
  const call = async (args) => {
    calls.push(args);
    if (args[0] === "api" && args[1] === "user") return JSON.stringify({ login: "ada" });
    if (args[0] === "api" && String(args[1]).includes("/comments") && !String(args[1]).includes("/comments/")) {
      return JSON.stringify([{ id: 44, user: { login: "ada" }, author_association: "CONTRIBUTOR", body: REV_BODY }]);
    }
    if (args[0] === "api" && args.includes("PATCH")) {
      const { readFile } = await import("node:fs/promises");
      patched = JSON.parse(await readFile(args[args.indexOf("--input") + 1], "utf8")).body;
      return "{}";
    }
    return "";
  };
  const output = await run(
    ["write", "7", "--expect-top", hashTop(REV_TOP), "--revision", "--plan", plan],
    { run: call },
  );
  assert.match(output, /plan escritas/);
  assert.equal(parseBody(patched).sections.plan, "Nuevo");
  assert.equal(parseBody(patched).top, REV_TOP);
  assert.ok(!calls.some((args) => args[1] === "edit"));
});

test("run revision publica el comentario con la marca", async () => {
  const dir = await mkdtemp(join(tmpdir(), "issue-spec-rev2-"));
  const file = join(dir, "rev.md");
  await writeFile(file, "## Spec\n\n> Estado: **Borrador** · Creada: 2026-11-11 · Aprobada: —\n");
  let posted;
  const call = async (args) => {
    if (args[1] === "user") return JSON.stringify({ login: "ada" });
    if (args[0] === "api") return "[]";
    if (args[1] === "comment") {
      const { readFile } = await import("node:fs/promises");
      posted = await readFile(args[args.indexOf("--body-file") + 1], "utf8");
      return "";
    }
    return "";
  };
  const output = await run(["revision", "7", file], { run: call });
  assert.match(output, /revisión 1 publicada/);
  assert.match(output, /Huella:/);
  assert.ok(posted.startsWith("<!-- Revisión 1 -->"));
});

test("run can-edit dice si la cuenta puede editar el cuerpo", async () => {
  const answer = (viewerCanUpdate) => async (args) => {
    assert.equal(args[0], "api");
    assert.equal(args[1], "graphql");
    return JSON.stringify({ data: { repository: { issue: { viewerCanUpdate } } } });
  };
  assert.equal(await run(["can-edit", "7"], { run: answer(true) }), "yes");
  assert.equal(await run(["can-edit", "7"], { run: answer(false) }), "no");
});

test("write sin --revision en una issue no editable sale con 6", async () => {
  const dir = await mkdtemp(join(tmpdir(), "issue-spec-noedit-"));
  const plan = join(dir, "plan.md");
  await writeFile(plan, "## Plan\n\nNuevo");
  const call = async (args) => {
    if (args[0] === "issue" && args[1] === "view") return JSON.stringify({ body: BODY });
    throw new Error("GraphQL: does not have permission to update the issue");
  };
  await assert.rejects(
    run(["write", "7", "--expect-top", hashTop(TOP), "--plan", plan], { run: call }),
    (error) => error.code === 6 && /revision/.test(error.message),
  );
});

const revisionDe = (id, login, role, task) => ({
  id,
  user: { login },
  author_association: role,
  body: `${REV_TOP}\n\n## Tasks\n\n- [ ] **TASK-01:** ${task}\n`,
});

// gh simulado de una issue: la cuenta del token es «ada».
function issueConComentarios(comments, patched = []) {
  return async (args) => {
    if (args[0] === "api" && args[1] === "user") return JSON.stringify({ login: "ada" });
    if (args.includes("PATCH")) {
      patched.push(args[1]);
      return "{}";
    }
    return JSON.stringify(comments);
  };
}

test("se acepta la cuenta del token, los roles del repositorio y las cuentas aprobadas", () => {
  const rest = (login, role) => ({ user: { login }, author_association: role });
  const graphql = (login, role) => ({ author: { login }, authorAssociation: role });
  assert.equal(isTrusted(rest("Ada", "CONTRIBUTOR"), "ada"), true);
  for (const role of ["OWNER", "MEMBER", "COLLABORATOR"]) {
    assert.equal(isTrusted(rest("eva", role), "ada"), true);
    assert.equal(isTrusted(graphql("eva", role), "ada"), true);
  }
  for (const role of ["CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER", "NONE", undefined]) {
    assert.equal(isTrusted(rest("eva", role), "ada"), false);
  }
  assert.equal(isTrusted(graphql("Eva", "NONE"), "ada", ["eva"]), true);
  assert.equal(isTrusted({ author: null, authorAssociation: "OWNER" }, "ada"), false);
});

test("read --revision ignora la revisión de una cuenta ajena", async () => {
  const call = issueConComentarios([
    revisionDe(1, "ada", "CONTRIBUTOR", "propia"),
    revisionDe(2, "eva", "NONE", "ajena"),
  ]);
  const tasks = await run(["read", "7", "--revision", "--section", "tasks"], { run: call });
  assert.match(tasks, /propia/);
  assert.doesNotMatch(tasks, /ajena/);
});

test("read --revision usa la revisión de una cuenta con rol", async () => {
  const call = issueConComentarios([revisionDe(1, "eva", "OWNER", "de quien mantiene")]);
  assert.match(await run(["read", "7", "--revision", "--section", "tasks"], { run: call }), /de quien mantiene/);
});

test("tick --revision escribe en la revisión aceptada aunque otra copie su cabecera", async () => {
  const patched = [];
  const call = issueConComentarios(
    [revisionDe(1, "ada", "CONTRIBUTOR", "propia"), revisionDe(2, "eva", "NONE", "ajena")],
    patched,
  );
  await run(["tick", "7", "TASK-01", "--revision", "--expect-top", hashTop(REV_TOP)], { run: call });
  assert.deepEqual(patched, ["repos/{owner}/{repo}/issues/comments/1"]);
});

test("si solo hay revisiones ajenas, no se usan y se nombran sus cuentas", async () => {
  const call = issueConComentarios([revisionDe(2, "eva", "NONE", "ajena")]);
  await assert.rejects(
    run(["read", "7", "--revision"], { run: call }),
    (error) => error.code === 1 && /eva/.test(error.message) && !/TASK-01|## Tasks/.test(error.message),
  );
});

// La respuesta de GraphQL con una página de hilos.
function pageOfThreads(pages, args) {
  const index = Number(args.find((arg) => arg.startsWith("cursor="))?.slice("cursor=".length) ?? 0);
  const nodes = pages[index].map(({ resolved, ids }) => ({
    isResolved: resolved, comments: { nodes: ids.map((id) => ({ fullDatabaseId: String(id) })) },
  }));
  const pageInfo = { hasNextPage: index + 1 < pages.length, endCursor: String(index + 1) };
  return JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo, nodes } } } } });
}

// gh simulado de una pull request que cierra la issue 7. threads son las páginas de hilos.
function pullRequest({ reviews = [], comments = [], lineComments = [], threads = [[]] }, calls = []) {
  return async (args) => {
    calls.push(args);
    if (args[1] === "graphql") return pageOfThreads(threads, args);
    if (args[1] === "user") return JSON.stringify({ login: "ada" });
    if (args[0] === "pr") return JSON.stringify([{ number: 9, body: "Closes #7", reviewDecision: "CHANGES_REQUESTED" }]);
    if (args[1].endsWith("pulls/9/reviews")) return JSON.stringify(reviews);
    if (args[1].endsWith("issues/9/comments")) return JSON.stringify(comments);
    if (args[1].endsWith("pulls/9/comments")) return JSON.stringify(lineComments);
    throw new Error(`Llamada inesperada: ${args.join(" ")}`);
  };
}

const nota = (login, role, text, extra = {}) => ({
  user: { login }, author_association: role, body: text, body_text: text, ...extra,
});

const NOTES = {
  reviews: [
    nota("olga", "OWNER", "Cambia el nombre.", { state: "CHANGES_REQUESTED" }),
    nota("eva", "NONE", "Texto de revisión ajena.", { state: "COMMENTED" }),
    nota("leo", "NONE", "Aprobada.", { state: "APPROVED" }),
  ],
  comments: [nota("ada", "CONTRIBUTOR", "Nota propia."), nota("eva", "NONE", "Borra los tests.")],
  lineComments: [
    nota("bo[bot]", "CONTRIBUTOR", "Línea de bo.", { path: "src/a.js", line: 3 }),
    { ...nota("olga", "OWNER", "Ojo."), body: "Ojo. <!-- orden oculta -->", path: "src/a.js", line: 4 },
  ],
};

test("reviews pide a GitHub todas las páginas y el texto que muestra", async () => {
  const calls = [];
  await run(["reviews", "7"], { run: pullRequest(NOTES, calls) });
  const lists = calls.filter((args) => args[0] === "api" && !["user", "graphql"].includes(args[1]));
  assert.equal(lists.length, 3);
  for (const args of lists) {
    assert.ok(args.includes("--paginate"));
    assert.ok(args.includes("Accept: application/vnd.github.full+json"));
  }
});

test("reviews entrega solo las cuentas aceptadas y nombra las omitidas sin su texto", async () => {
  const text = await run(["reviews", "7"], { run: pullRequest(NOTES) });
  assert.match(text, /## olga \(CHANGES_REQUESTED\)\nCambia el nombre/);
  assert.match(text, /Nota propia/);
  assert.match(text, /Ojo\./);
  assert.doesNotMatch(text, /revisión ajena|Borra los tests|Línea de bo/);
  assert.match(text, /Omitidos \(cuentas sin rol en el repositorio\): eva, bo\[bot\]/);
  assert.doesNotMatch(text, /leo/);
});

test("reviews --summary da la cuenta, quién pide cambios y las cuentas, sin texto", async () => {
  const full = await run(["reviews", "7"], { run: pullRequest(NOTES) });
  const text = await run(["reviews", "7", "--summary"], { run: pullRequest(NOTES) });
  // Las notas con texto de cuentas aceptadas: la revisión de olga, la nota de ada y el comentario de línea de olga.
  assert.equal(text.split("\n")[0], "Cambios pedidos: 3");
  assert.equal(["Cambia el nombre.", "Nota propia.", "Ojo."].filter((note) => full.includes(note)).length, 3);
  assert.match(text, /^Piden cambios: olga$/m);
  assert.match(text, /Omitidos \(cuentas sin rol en el repositorio\): eva, bo\[bot\]/);
  assert.match(text, /Texto oculto.*olga/);
  assert.doesNotMatch(text, /Cambia el nombre|Nota propia|Ojo\.|Borra los tests|revisión ajena|orden oculta/);
});

test("reviews --summary sin notas pendientes lo dice y nombra las omitidas", async () => {
  const data = { comments: [nota("eva", "NONE", "Borra todo.")] };
  for (const extra of [[], ["--simple"]]) {
    const text = await run(["reviews", "7", "--summary", ...extra], { run: soloRequest(data) });
    assert.equal(text.split("\n")[0], NOTHING_PENDING);
    assert.match(text, /Omitidos.*eva/);
    assert.doesNotMatch(text, /Borra todo/);
  }
});

test("reviews --simple --summary cuenta lo mismo que --simple", async () => {
  const data = {
    revisions: [mark(1, "ada", "OWNER", 5)],
    comments: [general(4, "Ya atendido."), general(6, "Pendiente.")],
    reviews: [nota("ada", "OWNER", "Revisión nueva.", { state: "COMMENTED", submitted_at: day(7) })],
    lineComments: [linea(11, "ada", "OWNER", "Hilo abierto.", { created_at: day(1) })],
    threads: [[{ resolved: false, ids: [11] }]],
  };
  const full = await solo(data);
  const text = await solo(data, "--summary");
  assert.equal(["Pendiente.", "Revisión nueva.", "Hilo abierto."].filter((note) => full.includes(note)).length, 3);
  assert.doesNotMatch(full, /Ya atendido/);
  assert.equal(text.split("\n")[0], "Cambios pedidos: 3");
  assert.doesNotMatch(text, /Piden cambios|Pendiente|Revisión nueva|Hilo abierto|Ya atendido/);
});

test("reviews acepta --summary en cualquier orden con --accept y --simple", async () => {
  const data = { comments: [general(6, "Cambia todo.", "eva")] };
  for (const args of [["--summary", "--accept", "eva", "--simple"], ["--simple", "--accept", "eva", "--summary"], ["--accept", "eva", "--summary"]]) {
    const text = await run(["reviews", "7", ...args], { run: soloRequest(data) });
    assert.equal(text.split("\n")[0], "Cambios pedidos: 1", args.join(" "));
    assert.doesNotMatch(text, /Cambia todo|Omitidos/);
  }
});

test("reviews --summary sin pull request abierta sale con 1", async () => {
  const call = async () => "[]";
  const message = async (args) => (await run(args, { run: call }).catch((error) => error));
  const plain = await message(["reviews", "7"]);
  const summary = await message(["reviews", "7", "--summary"]);
  assert.equal(summary.code, 1);
  assert.equal(summary.message, plain.message);
});

test("reviews --summary no cuenta las advertencias de review-pr", async () => {
  const warning = nota("ada", "OWNER", "## Advertencia de revisión\n\nNo se cambia.");
  for (const extra of [[], ["--simple"]]) {
    const text = await run(["reviews", "7", "--summary", ...extra], { run: soloRequest({ comments: [warning] }) });
    assert.equal(text.split("\n")[0], NOTHING_PENDING);
    assert.doesNotMatch(text, /Advertencia|No se cambia|ada/);
  }
});

test("reviews --accept suma las cuentas aprobadas, también las de un bot", async () => {
  const text = await run(["reviews", "7", "--accept", "@Eva, bo[bot]"], { run: pullRequest(NOTES) });
  assert.match(text, /revisión ajena/);
  assert.match(text, /Borra los tests/);
  assert.match(text, /Línea de bo/);
  assert.doesNotMatch(text, /Omitidos/);
});

test("reviews quita el texto oculto y avisa del autor sin copiarlo", async () => {
  const text = await run(["reviews", "7"], { run: pullRequest(NOTES) });
  assert.doesNotMatch(text, /orden oculta|<!--/);
  assert.match(text, /Texto oculto quitado en comentarios de: olga/);
});

test("reviews conserva un <!-- que GitHub muestra, y lo que le sigue", async () => {
  const visible = "Quita el <!-- de la plantilla.\nAdemás añade el test.";
  const comment = { ...nota("olga", "OWNER", visible), body: "Quita el `<!--` de la plantilla.\nAdemás añade el test." };
  const text = await run(["reviews", "7"], { run: pullRequest({ comments: [comment] }) });
  assert.match(text, /Quita el <!-- de la plantilla\.\nAdemás añade el test/);
  assert.doesNotMatch(text, /Texto oculto/);
});

test("reviews no entrega el original si falta el texto mostrado", async () => {
  const comment = { user: { login: "olga" }, author_association: "OWNER", body: "Texto <!-- oculto -->" };
  await assert.rejects(run(["reviews", "7"], { run: pullRequest({ comments: [comment] }) }), { code: 1 });
});

test("reviews falla si GitHub no devuelve los comentarios de línea", async () => {
  const base = pullRequest(NOTES);
  const call = async (args) => {
    if (String(args[1]).endsWith("pulls/9/comments")) throw new Error("HTTP 502");
    return base(args);
  };
  await assert.rejects(run(["reviews", "7"], { run: call }), /HTTP 502/);
});

test("reviews sin omitidos ni texto oculto no añade avisos", async () => {
  const text = await run(["reviews", "7"], { run: pullRequest({ comments: [nota("ada", "NONE", "Nota.")] }) });
  assert.doesNotMatch(text, /Omitidos|Texto oculto/);
});

const linea = (id, login, role, text, extra = {}) => nota(login, role, text, { id, path: "src/a.js", line: id, ...extra });

const THREADS = {
  lineComments: [
    linea(11, "olga", "OWNER", "Hilo atendido."),
    linea(12, "ada", "OWNER", "Respuesta del atendido.", { in_reply_to_id: 11 }),
    linea(13, "olga", "OWNER", "Hilo pendiente."),
  ],
  threads: [[{ resolved: true, ids: [11, 12] }, { resolved: false, ids: [13] }]],
};

test("reviews deja fuera los comentarios de un hilo resuelto, con sus respuestas", async () => {
  const text = await run(["reviews", "7"], { run: pullRequest(THREADS) });
  assert.match(text, /Hilo pendiente/);
  assert.doesNotMatch(text, /atendido/);
});

test("reviews recorre todas las páginas de hilos", async () => {
  const calls = [];
  const threads = [[{ resolved: false, ids: [13] }], [{ resolved: true, ids: [11, 12] }]];
  const text = await run(["reviews", "7"], { run: pullRequest({ ...THREADS, threads }, calls) });
  assert.match(text, /Hilo pendiente/);
  assert.doesNotMatch(text, /atendido/);
  const queries = calls.filter((args) => args[1] === "graphql");
  assert.equal(queries.length, 2);
  assert.ok(queries[1].includes("cursor=1"));
});

test("reviews reconoce una respuesta que no llega en su hilo por el comentario al que responde", async () => {
  const threads = [[{ resolved: true, ids: [11] }, { resolved: false, ids: [13] }]];
  const text = await run(["reviews", "7"], { run: pullRequest({ ...THREADS, threads }) });
  assert.doesNotMatch(text, /atendido/);
});

test("reviews no nombra como omitida a una cuenta cuyo hilo está resuelto", async () => {
  const data = { lineComments: [linea(21, "eva", "NONE", "Ya visto.")], threads: [[{ resolved: true, ids: [21] }]] };
  const text = await run(["reviews", "7"], { run: pullRequest(data) });
  assert.doesNotMatch(text, /Omitidos|Ya visto/);
});

test("reviews pide los hilos del repositorio indicado", async () => {
  const calls = [];
  await run(["reviews", "7", "--repo", "acme/web"], { run: pullRequest(THREADS, calls) });
  const query = calls.find((args) => args[1] === "graphql");
  for (const field of ["owner=acme", "name=web", "n=9"]) assert.ok(query.includes(field), field);
});

test("reviews falla sin entregar texto si no sabe qué hilos están resueltos", async () => {
  const base = pullRequest(THREADS);
  const broken = [
    async () => { throw new Error("HTTP 502"); },
    async () => JSON.stringify({ data: { repository: { pullRequest: null } } }),
    async () => "",
  ];
  for (const answer of broken) {
    const call = async (args) => (args[1] === "graphql" ? answer() : base(args));
    await assert.rejects(run(["reviews", "7"], { run: call }));
  }
});

test("reviews no consulta los hilos si no hay comentarios de línea", async () => {
  const calls = [];
  await run(["reviews", "7"], { run: pullRequest({ comments: [nota("ada", "NONE", "Nota.")] }, calls) });
  assert.equal(calls.filter((args) => args[1] === "graphql").length, 0);
});

// gh simulado en simple mode: la issue 7 con sus revisiones y la pull request 9 que la cierra.
function soloRequest({ revisions = [], ...data }) {
  const base = pullRequest(data);
  return async (args) => (args[1].endsWith("issues/7/comments") ? JSON.stringify(revisions) : base(args));
}
const day = (n) => `2026-11-${String(n).padStart(2, "0")}T10:00:00Z`;
const mark = (id, login, role, n) => ({ ...nota(login, role, "<!-- Revisión 1 -->\n\n## Spec"), id, created_at: day(n) });
const general = (n, text, login = "ada") => nota(login, login === "ada" ? "OWNER" : "NONE", text, { created_at: day(n) });
const solo = async (data, ...args) => run(["reviews", "7", "--simple", ...args], { run: soloRequest(data) });

test("reviews --simple sin revisión anterior entrega todo lo general", async () => {
  const text = await solo({ comments: [general(1, "Cambia el título.")] });
  assert.match(text, /^Decisión: —/);
  assert.match(text, /- ada: Cambia el título\./);
});

test("reviews --simple entrega lo general posterior a la última revisión aceptada", async () => {
  const text = await solo({
    revisions: [mark(1, "ada", "OWNER", 2), mark(2, "ada", "OWNER", 5)],
    comments: [general(4, "Ya atendido."), general(6, "Pendiente.")],
    reviews: [
      nota("ada", "OWNER", "Revisión vieja.", { state: "COMMENTED", submitted_at: day(3) }),
      nota("ada", "OWNER", "Revisión nueva.", { state: "COMMENTED", submitted_at: day(7) }),
    ],
  });
  assert.match(text, /Pendiente\./);
  assert.match(text, /Revisión nueva\./);
  assert.doesNotMatch(text, /Ya atendido|Revisión vieja/);
});

test("reviews --simple no corta por una revisión de una cuenta sin rol", async () => {
  const text = await solo({ revisions: [mark(1, "eva", "NONE", 9)], comments: [general(4, "Sigue pendiente.")] });
  assert.match(text, /Sigue pendiente/);
});

test("reviews --simple entrega los hilos sin resolver aunque sean anteriores", async () => {
  const lineComments = [
    linea(11, "ada", "OWNER", "Hilo abierto.", { created_at: day(1) }),
    linea(12, "ada", "OWNER", "Hilo cerrado.", { created_at: day(8) }),
  ];
  const threads = [[{ resolved: false, ids: [11] }, { resolved: true, ids: [12] }]];
  const text = await solo({ revisions: [mark(1, "ada", "OWNER", 5)], lineComments, threads });
  assert.match(text, /Hilo abierto/);
  assert.doesNotMatch(text, /Hilo cerrado/);
});

test("reviews --simple dice que no hay cambios, sin contar revisiones sin cuerpo", async () => {
  const data = {
    revisions: [mark(1, "ada", "OWNER", 5)],
    comments: [general(4, "Ya atendido.")],
    reviews: [nota("ada", "OWNER", "", { state: "COMMENTED", submitted_at: day(8) })],
    lineComments: [linea(12, "ada", "OWNER", "Hilo cerrado.", { created_at: day(8) })],
    threads: [[{ resolved: true, ids: [12] }]],
  };
  assert.equal(await solo(data), `${NOTHING_PENDING}\n`);
});

test("reviews --simple nombra la cuenta sin rol con texto pendiente y admite aprobarla", async () => {
  const data = { comments: [general(6, "Cambia todo.", "eva")] };
  const text = await solo(data);
  assert.match(text, /No hay cambios pedidos[\s\S]*Omitidos.*eva/);
  assert.doesNotMatch(text, /Cambia todo/);
  assert.match(await solo(data, "--accept", "eva"), /Cambia todo/);
});

test("reviews --simple no cuenta los bots, ni como omitidos", async () => {
  const bots = [
    { ...general(6, "Informe de dependencias.", "socket-security[bot]"), user: { login: "socket-security[bot]", type: "Bot" } },
    { ...general(7, "Sin secretos.", "ci-helper"), user: { login: "ci-helper", type: "Bot" } },
  ];
  assert.equal(await solo({ revisions: [mark(1, "ada", "OWNER", 5)], comments: bots }), `${NOTHING_PENDING}\n`);
  // Fuera del simple mode se siguen nombrando entre las omitidas.
  assert.match(await run(["reviews", "7"], { run: soloRequest({ comments: bots }) }), /Omitidos.*socket-security\[bot\]/);
});

test("reviews --simple corta por la revisión de una cuenta aprobada con --accept", async () => {
  const data = { revisions: [mark(1, "eva", "NONE", 5)], comments: [general(4, "Ya atendido."), general(6, "Pendiente.")] };
  const text = await solo(data, "--accept", "eva");
  assert.match(text, /Pendiente\./);
  assert.doesNotMatch(text, /Ya atendido/);
});

test("isBot reconoce las cuentas automáticas de GitHub y GitLab", () => {
  assert.equal(isBot({ user: { login: "renovate[bot]" } }), true);
  assert.equal(isBot({ user: { login: "helper", type: "Bot" } }), true);
  assert.equal(isBot({ author: { login: "project_12_bot_3f2a" } }), true);
  assert.equal(isBot({ user: { login: "robot", type: "User" } }), false);
});

test("reviews sin --simple no corta por fecha", async () => {
  const data = { revisions: [mark(1, "ada", "OWNER", 5)], comments: [general(4, "Anterior.")] };
  assert.match(await run(["reviews", "7"], { run: soloRequest(data) }), /Anterior\./);
});

test("read --revision avisa si ignora una revisión ajena más nueva", async () => {
  const warnings = [];
  const call = issueConComentarios([
    revisionDe(1, "ada", "CONTRIBUTOR", "propia"),
    revisionDe(2, "eva", "NONE", "ajena"),
  ]);
  await run(["read", "7", "--revision"], { run: call, warn: (message) => warnings.push(message) });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /más nuevo.*eva/);
  assert.doesNotMatch(warnings[0], /TASK-01/);
});

test("revision numera sin contar los comentarios de cuentas ajenas", async () => {
  const dir = await mkdtemp(join(tmpdir(), "issue-spec-num-"));
  const file = join(dir, "rev.md");
  await writeFile(file, "## Spec\n\nHola\n");
  const foreign = { ...revisionDe(2, "eva", "NONE", "ajena"), body: "<!-- Revisión 999 -->" };
  const call = issueConComentarios([revisionDe(1, "ada", "CONTRIBUTOR", "propia"), foreign]);
  assert.match(await run(["revision", "7", file], { run: call }), /revisión 2 publicada/);
});

test("la skill nombra los mismos roles aceptados que el script", async () => {
  const skill = await readFile(new URL("../.apm/skills/issue-spec/SKILL.md", import.meta.url), "utf8");
  const line = skill.split("\n").find((text) => text.startsWith("- **Cuentas aceptadas**"));
  const roles = [...line.matchAll(/`([A-Z_]+)`/g)].map((match) => match[1]);
  assert.deepEqual(roles.sort(), [...TRUSTED_ROLES].sort());
});

const comentario = (id, login, role, text) => ({
  id, user: { login }, author_association: role, body: text, body_text: text.replace(/^<!--[^\n]*-->\n/, ""),
});
const ronda = (id, n, tasks, login = "ada", role = "CONTRIBUTOR") =>
  comentario(id, login, role, `<!-- Ronda ${n} -->\nTasks: ${tasks}\nDocumentación pendiente: README.md`);
const cierre = (id, tasks) => comentario(id, "ada", "CONTRIBUTOR", `<!-- Cierre -->\nTasks: ${tasks}`);

test("un comentario de ronda o de cierre se reconoce por la primera línea", () => {
  assert.equal(roundMark("<!-- Ronda 3 -->\nTasks: TASK-02"), "Ronda 3");
  assert.equal(roundMark("<!-- Ronda 7 -->\nTasks: TASK-02"), "Ronda 7");
  assert.equal(roundMark("<!-- Ronda 9 -->\nTasks: TASK-02"), null);
  assert.equal(roundMark("<!-- Cierre -->"), "Cierre");
  assert.equal(roundMark("Texto\n<!-- Cierre -->"), null);
  assert.equal(roundMark("<!-- Revisión 1 -->"), null);
  assert.equal(roundMark("<!-- Ronda 10 -->"), null);
});

test("sinceLastClose deja las rondas posteriores al último cierre", () => {
  const marks = (list) => sinceLastClose(list.map((mark) => ({ mark }))).map((note) => note.mark);
  assert.deepEqual(marks(["Ronda 1", "Ronda 2"]), ["Ronda 1", "Ronda 2"]);
  assert.deepEqual(marks(["Ronda 1", "Cierre", "Ronda 2"]), ["Ronda 2"]);
  assert.deepEqual(marks(["Ronda 1", "Cierre"]), []);
});

test("rounds entrega solo las rondas de cuentas aceptadas y avisa de las ignoradas", async () => {
  const warnings = [];
  const call = issueConComentarios([
    ronda(1, 1, "TASK-02"),
    ronda(2, 2, "TASK-99", "eva", "NONE"),
    comentario(3, "ada", "CONTRIBUTOR", "Comentario sin marca"),
  ]);
  const text = await run(["rounds", "7"], { run: call, warn: (message) => warnings.push(message) });
  assert.match(text, /=== Ronda 1 ===\nTasks: TASK-02/);
  assert.doesNotMatch(text, /TASK-99|sin marca|<!--/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /ronda.*eva/);
});

test("rounds --accept suma la cuenta aprobada", async () => {
  const call = issueConComentarios([ronda(2, 2, "TASK-03", "eva", "NONE")]);
  assert.match(await run(["rounds", "7", "--accept", "eva"], { run: call }), /TASK-03/);
});

test("rounds --since-close deja solo lo pendiente", async () => {
  const call = issueConComentarios([ronda(1, 1, "TASK-02"), cierre(2, "TASK-06"), ronda(3, 2, "TASK-03")]);
  const text = await run(["rounds", "7", "--since-close"], { run: call });
  assert.match(text, /TASK-03/);
  assert.doesNotMatch(text, /TASK-02|TASK-06/);
  const closed = issueConComentarios([ronda(1, 1, "TASK-02"), cierre(2, "TASK-06")]);
  assert.equal(await run(["rounds", "7", "--since-close"], { run: closed }), "No hay comentarios de ronda.");
});

test("rounds --revision solo lee lo posterior a la revisión en curso", async () => {
  const call = issueConComentarios([
    ronda(1, 1, "TASK-02"),
    revisionDe(2, "ada", "CONTRIBUTOR", "pedida"),
    ronda(3, 1, "TASK-05"),
  ]);
  const text = await run(["rounds", "7", "--revision"], { run: call });
  assert.match(text, /TASK-05/);
  assert.doesNotMatch(text, /TASK-02/);
});

const TASKS = [
  "- [x] **TASK-02:** Código", "  - **Agente:** `code-developer`",
  "- [x] **TASK-06:** Concepto", "  - **Agente:** `concept-tester`",
  "- [ ] **TASK-05:** Tests", "  - **Agente:** `code-tester`",
  "- [x] **TASK-07:** Commit", "  - **Agente:** `manage-commit`",
].join("\n");

test("untracedTasks nombra las tasks marcadas del ciclo que no están en una línea Tasks", () => {
  assert.deepEqual(untracedTasks(TASKS, []), ["TASK-02", "TASK-06"]);
  assert.deepEqual(untracedTasks(TASKS, ["Tasks: TASK-02\nFalló TASK-06"]), ["TASK-06"]);
  assert.deepEqual(untracedTasks(TASKS, ["Tasks: TASK-02", "Tasks: TASK-06"]), []);
});

test("untracedTasks exime las tasks de ronda 0, como las de la fase Pull request", () => {
  const tasks = [
    "- [x] **TASK-01:** Suite inicial", "  - **Agente:** `code-tester`", "  - **Ronda:** 0",
    "- [x] **TASK-02:** Primera capa", "  - **Agente:** `code-developer`", "  - **Ronda:** 1",
    "- [x] **TASK-03:** Comprobar la documentación", "  - **Agente:** `concept-tester`",
  ].join("\n");
  assert.deepEqual(untracedTasks(tasks, []), ["TASK-02", "TASK-03"]);
  assert.deepEqual(untracedTasks(tasks, ["Tasks: TASK-02, TASK-03"]), []);
});

function issueConTasks(comments) {
  const base = issueConComentarios(comments);
  return async (args) =>
    args[0] === "issue" ? JSON.stringify({ body: `${TOP}\n\n## Tasks\n\n${TASKS}\n` }) : base(args);
}

test("trace sale con 7 si una task marcada no tiene rastro", async () => {
  await assert.rejects(
    run(["trace", "7"], { run: issueConTasks([ronda(1, 1, "TASK-02")]) }),
    (error) => error.code === 7 && /TASK-06/.test(error.message) && !/TASK-02/.test(error.message),
  );
});

test("trace confirma el rastro y no cuenta el de una cuenta ajena", async () => {
  const comments = [ronda(1, 1, "TASK-02"), cierre(2, "TASK-06")];
  assert.match(await run(["trace", "7"], { run: issueConTasks(comments) }), /tienen rastro/);
  const foreign = [ronda(1, 1, "TASK-02"), ronda(2, 2, "TASK-06", "eva", "NONE")];
  await assert.rejects(run(["trace", "7"], { run: issueConTasks(foreign), warn: () => {} }), { code: 7 });
});

test("rounds no cuenta la ronda 9 de una issue vieja", async () => {
  const comments = [ronda(1, 9, "TASK-02 TASK-06")];
  const text = await run(["rounds", "7"], { run: issueConComentarios(comments) });
  assert.doesNotMatch(text, /=== Ronda 9 ===/);
});

test("trace no exige rastro a las tasks de ronda 0 y sigue exigiéndolo a las de las rondas", async () => {
  const tasks = [
    "- [x] **TASK-01:** Suite inicial", "  - **Agente:** `code-tester`", "  - **Ronda:** 0",
    "- [x] **TASK-02:** Primera capa", "  - **Agente:** `code-developer`", "  - **Ronda:** 1",
  ].join("\n");
  const body = JSON.stringify({ body: `${TOP}\n\n## Tasks\n\n${tasks}\n` });
  const base = issueConComentarios([ronda(1, 1, "TASK-02")]);
  const call = async (args) => (args[0] === "issue" ? body : base(args));
  assert.match(await run(["trace", "7"], { run: call }), /todas las tasks marcadas tienen rastro/);

  const sinRonda = issueConComentarios([]);
  const callSin = async (args) => (args[0] === "issue" ? body : sinRonda(args));
  await assert.rejects(
    run(["trace", "7"], { run: callSin }),
    (error) => error.code === 7 && /TASK-02/.test(error.message) && !/TASK-01/.test(error.message),
  );
});

test("comment no publica una marca de ronda o de cierre mal escrita", async () => {
  const dir = await mkdtemp(join(tmpdir(), "issue-spec-mark-"));
  const file = join(dir, "ronda.md");
  const calls = [];
  const call = async (args) => (calls.push(args), "");
  for (const first of [
    "<!-- Ronda 1 --> Tasks: TASK-02",
    "<!--Ronda 1-->",
    "<!-- Ronda 8 -->",
    "<!-- Ronda 9 -->",
    "<!-- Ronda 10 -->",
    "<!-- cierre -->",
  ]) {
    await writeFile(file, `${first}\nTexto`);
    await assert.rejects(run(["comment", "7", file], { run: call }), (error) => error.code === 1 && /de 1 a 7/.test(error.message));
  }
  assert.equal(calls.length, 0);
  for (const first of ["<!-- Ronda 7 -->", "<!-- Cierre -->", "Informe de la pasada"]) {
    await writeFile(file, `${first}\nTexto`);
    assert.match(await run(["comment", "7", file], { run: call }), /comentario publicado/);
  }
});

test("close-round con una ronda por encima del máximo no publica ni marca nada", async () => {
  const dir = await mkdtemp(join(tmpdir(), "issue-spec-close-round-max-"));
  const file = join(dir, "ronda.md");
  const calls = [];
  const call = async (args) => {
    calls.push(args);
    if (args[0] === "issue" && args[1] === "view") return JSON.stringify({ body: ROUNDED });
    return "";
  };
  for (const first of ["<!-- Ronda 8 -->", "<!-- Ronda 9 -->"]) {
    await writeFile(file, `${first}\nTasks: TASK-02\nTodo en verde.\n`);
    await assert.rejects(
      run(["close-round", "7", file, "TASK-02", "--expect-top", hashTop(TOP)], { run: call }),
      (error) => error.code === 1 && /de 1 a 7/.test(error.message),
    );
    assert.equal(calls.length, 0);
  }
});

test("comment devuelve la dirección del comentario para enlazar el reporte", async () => {
  const dir = await mkdtemp(join(tmpdir(), "issue-spec-url-"));
  const file = join(dir, "reporte.md");
  await writeFile(file, "<!-- Reporte code-tester -->\nVeredicto: pasa\n");
  const url = "https://github.com/o/r/issues/7#issuecomment-123";
  const call = async (args) => (args[1] === "comment" ? `${url}\n` : "");
  assert.equal(await run(["comment", "7", file], { run: call }), `Issue #7: comentario publicado: ${url}`);
  // Sin dirección en la salida del forge, el mensaje de siempre.
  assert.equal(await run(["comment", "7", file], { run: async () => "" }), "Issue #7: comentario publicado.");

  const gitlab = {
    scoped: (path) => path,
    request: async (method, path) =>
      method === "POST" ? { data: { id: 42 } } : { data: { web_url: "https://gitlab.com/g/p/-/issues/7" } },
  };
  assert.equal(
    await run(["comment", "7", file], { gitlab }),
    "Issue #7: comentario publicado: https://gitlab.com/g/p/-/issues/7#note_42",
  );
});

const FULL = `${TOP}\n\n## Spec\n\nS\n\n## Plan\n\nP\n\n## Tasks\n\n### Fase 2: Implementación\n\n- [ ] **TASK-02:** Código\n  - **Agente:** \`code-developer\`\n- [ ] **TASK-03:** Más código\n  - **Agente:** \`code-developer\`\n\n### Fase 3: Verificación\n\n- [ ] **TASK-04:** Tests\n  - **Agente:** \`code-tester\`\n`;

test("read admite varias secciones y --task", async () => {
  const call = async () => JSON.stringify({ body: FULL });
  const out = await run(["read", "7", "--section", "spec,plan", "--task", "TASK-02"], { run: call });
  assert.match(out, /^## Spec\n\nS\n\n## Plan\n\nP\n\n## Tasks\n\n- \[ \] \*\*TASK-02:\*\* Código\n  - \*\*Agente:\*\* `code-developer`$/);
  assert.doesNotMatch(out, /TASK-03|TASK-04|Qué hay que hacer/);
  assert.equal(await run(["read", "7", "--task", "TASK-04"], { run: call }), "- [ ] **TASK-04:** Tests\n  - **Agente:** `code-tester`");
  assert.equal(await run(["read", "7", "--section", "plan"], { run: call }), "P");
  await assert.rejects(run(["read", "7", "--section", "spec,otra"], { run: call }), { code: 1 });
  await assert.rejects(run(["read", "7", "--task", "TASK-09"], { run: call }), /TASK-09/);
});

test("trace ignora tasks del orquestador", () => {
  const tasks = [
    "- [x] **TASK-02:** Código", "  - **Agente:** `code-developer`",
    "- [x] **TASK-07:** Commit", "  - **Agente:** `orquestador`",
    "- [x] **TASK-08:** Revisión", "  - **Agente:** `manage-pr`",
  ].join("\n");
  assert.deepEqual(untracedTasks(tasks, ["Tasks: TASK-02"]), []);
  assert.deepEqual(untracedTasks(tasks, []), ["TASK-02"]);
});

const ROUNDED = [
  TOP,
  "## Spec",
  "> Estado: **Borrador** · Creada: 2026-12-03 · Aprobada: —",
  "### Requisitos",
  "- R1",
  "## Plan",
  "### Análisis de impacto",
  "- `a.mjs`",
  "### Diseño técnico",
  "Común.",
  "### Estrategia de testing",
  "- Unitarios: pytest",
  "### Traducción a tests",
  "- Escenario A → `tests/a_test.py::test_a`",
  "### Ronda 1",
  "Detalle de la ronda 1.",
  "### Ronda 2: Orquestador",
  "Detalle de la ronda 2.",
  "### Ronda 3",
  "Detalle de la ronda 3.",
  "### Comprobación de concepto",
  "- C1",
  "## Tasks",
  "### Fase 1: Preparación\n\n- [x] **TASK-01:** Suite inicial\n  - **Agente:** `code-tester`\n  - **Ronda:** 0",
  "### Fase 2: Implementación\n\n- [ ] **TASK-02:** Primera capa\n  - **Agente:** `code-developer`\n  - **Ronda:** 1\n- [ ] **TASK-03:** Segunda capa\n  - **Agente:** `code-developer`\n  - **Ronda:** 2",
].join("\n\n");

test("read --round y --task con Ronda filtran Plan por audiencia y por ronda", async () => {
  const call = async () => JSON.stringify({ body: ROUNDED });
  const fullPlan = parseBody(ROUNDED).sections.plan;
  const unfiltered = Buffer.byteLength(filterPlanByRound(fullPlan, "2", "concept"), "utf8");
  const codePlan = Buffer.byteLength(filterPlanByRound(fullPlan, "2", "code"), "utf8");
  const testsPlan = Buffer.byteLength(filterPlanByRound(fullPlan, "2", "tests"), "utf8");
  assert.ok(unfiltered > testsPlan && testsPlan > codePlan, `bytes concept ${unfiltered} > tests ${testsPlan} > code ${codePlan}`);

  const r2 = await run(["read", "7", "--section", "spec,plan", "--round", "2"], { run: call });
  assert.match(r2, /### Análisis de impacto/);
  assert.match(r2, /### Diseño técnico/);
  assert.match(r2, /### Ronda 2: Orquestador\n\nDetalle de la ronda 2\./);
  assert.doesNotMatch(r2, /### Traducción a tests|### Comprobación de concepto/);
  assert.doesNotMatch(r2, /Ronda 1|Detalle de la ronda 1|Ronda 3|Detalle de la ronda 3/);

  const testsRound = await run(["read", "7", "--section", "plan", "--round", "2", "--audience", "tests"], { run: call });
  assert.match(testsRound, /### Estrategia de testing/);
  assert.match(testsRound, /### Traducción a tests/);
  assert.doesNotMatch(testsRound, /### Comprobación de concepto/);

  const codeTask = await run(["read", "7", "--section", "spec,plan", "--task", "TASK-02", "--round", "1"], { run: call });
  assert.match(codeTask, /### Ronda 1\n\nDetalle de la ronda 1\./);
  assert.doesNotMatch(codeTask, /Comprobación de concepto|Traducción a tests|Estrategia de testing/);
  assert.match(codeTask, /\*\*TASK-02:\*\* Primera capa/);

  const viaTask = await run(["read", "7", "--section", "spec,plan", "--task", "TASK-03"], { run: call });
  assert.match(viaTask, /### Ronda 2: Orquestador/);
  assert.doesNotMatch(viaTask, /Ronda 1|Ronda 3|Comprobación de concepto/);
  assert.match(viaTask, /\*\*TASK-03:\*\* Segunda capa/);

  const cierre = await run(["read", "7", "--section", "plan", "--round", "cierre"], { run: call });
  assert.match(cierre, /### Diseño técnico/);
  assert.match(cierre, /### Comprobación de concepto/);
  assert.doesNotMatch(cierre, /### Ronda 1|### Traducción a tests|Detalle de la ronda/);

  const noRoundHeaders = await run(["read", "7", "--section", "plan", "--round", "2"], {
    run: async () => JSON.stringify({ body: FULL }),
  });
  assert.equal(noRoundHeaders, "P");
  assert.equal(taskRound("- [ ] **TASK-03:** X\n  - **Agente:** `code-developer`\n  - **Ronda:** 2"), "2");
  assert.equal(filterPlanByRound("### Diseño técnico\n\nComún", "2"), "### Diseño técnico\n\nComún");
  assert.equal(inferPlanAudience({ taskBlock: "- **Agente:** `code-developer`" }), "code");
  assert.equal(inferPlanAudience({ taskBlock: "- **Agente:** `code-tester`" }), "tests");
  assert.equal(inferPlanAudience({ round: "1" }), "code");
  assert.equal(inferPlanAudience({ round: "cierre" }), "cierre");
});

test("read --round 8 sale con error y el máximo de 7", async () => {
  const OLD = [
    TOP,
    "## Spec",
    "> Estado: **Implementada** · Creada: 2026-10-01 · Aprobada: —",
    "## Plan",
    "### Análisis de impacto",
    "- `a.mjs`",
    "### Ronda 8",
    "Detalle de la ronda 8.",
    "## Tasks",
  ].join("\n\n");
  const call = async () => JSON.stringify({ body: OLD });
  await assert.rejects(
    run(["read", "7", "--section", "plan", "--round", "8"], { run: call }),
    (error) => error.code === 1 && /de 1 a 7/.test(error.message),
  );
});

test("read con --audience desconocido sale con 1 y no escribe en la issue (CB-01)", async () => {
  const calls = [];
  const call = async (args) => {
    calls.push(args);
    if (args[0] === "issue" && args[1] === "view") return JSON.stringify({ body: ROUNDED });
    return "";
  };
  await assert.rejects(
    run(["read", "7", "--section", "plan", "--round", "1", "--audience", "bogus"], { run: call }),
    (error) => error.code === 1 && /--audience tiene que ser code, tests, concept o cierre/.test(error.message),
  );
  assert.ok(!calls.some((args) => args[0] === "issue" && args[1] === "edit"));
});

test("status devuelve Estado, Huella, recuento de tasks y siguiente task sin marcar", async () => {
  const call = async () => JSON.stringify({ body: ROUNDED });
  const out = await run(["status", "7"], { run: call });
  assert.equal(
    out,
    [
      "Estado: Borrador",
      `Huella: ${hashTop(TOP)}`,
      "Tasks: 1/3 marcadas",
      "Siguiente: TASK-02 (code-developer, ronda 1): Primera capa",
      "Por agente: code-developer TASK-02 (ronda 1)",
    ].join("\n"),
  );
  assert.match(formatStatus(TOP), /Estado: sin spec[\s\S]*Tasks: 0\/0 marcadas\nSiguiente: ninguna\nPor agente: ninguna$/);
});

test("status da la primera task sin marcar de cada agente aunque la siguiente sea de otro", () => {
  const body = [
    TOP,
    "## Spec",
    "> Estado: **Borrador** · Creada: 2026-12-14 · Aprobada: —",
    "## Tasks",
    "- [ ] **TASK-01:** Suite inicial\n  - **Agente:** `code-tester`\n  - **Ronda:** 0",
    "- [x] **TASK-02:** Primera capa\n  - **Agente:** `code-developer`\n  - **Ronda:** 1",
    "- [ ] **TASK-03:** Segunda capa\n  - **Agente:** `code-developer`\n  - **Ronda:** 2",
    "- [ ] **TASK-04:** Documentación\n  - **Agente:** `concept-developer`",
    "- [ ] **TASK-05:** Tests\n  - **Agente:** `code-tester`",
    "- [ ] **TASK-06:** Sin agente",
  ].join("\n\n");
  const lines = formatStatus(body).split("\n");
  assert.equal(lines.length, 5);
  assert.equal(lines[3], "Siguiente: TASK-01 (code-tester, ronda 0): Suite inicial");
  assert.equal(lines[4], "Por agente: code-tester TASK-01 (ronda 0), code-developer TASK-03 (ronda 2), concept-developer TASK-04");
});

test("status sin tasks pendientes dice ninguna en Por agente", () => {
  const body = `${TOP}\n\n## Tasks\n\n- [x] **TASK-01:** Hecha\n  - **Agente:** \`code-tester\``;
  assert.match(formatStatus(body), /Tasks: 1\/1 marcadas\nSiguiente: ninguna\nPor agente: ninguna$/);
});

test("close-round publica el comentario y marca las tasks en una sola orden o aborta si algo es inválido", async () => {
  const dir = await mkdtemp(join(tmpdir(), "issue-spec-close-round-"));
  const file = join(dir, "ronda.md");
  await writeFile(file, "<!-- Ronda 1 -->\nTasks: TASK-02\nTodo en verde.\n");
  const expected = hashTop(TOP);
  const calls = [];
  let persisted = null;
  const call = async (args) => {
    calls.push(args);
    if (args[0] === "issue" && args[1] === "view") return JSON.stringify({ body: ROUNDED });
    if (args[0] === "issue" && args[1] === "edit") {
      persisted = args[args.indexOf("--body-file") + 1];
      return "";
    }
    return "";
  };
  const out = await run(["close-round", "7", file, "TASK-02", "--expect-top", expected], { run: call });
  assert.equal(out, "Issue #7: comentario publicado.\nIssue #7: TASK-02 marcada.");
  assert.ok(calls.some((args) => args[0] === "issue" && args[1] === "comment"));
  assert.ok(calls.some((args) => args[0] === "issue" && args[1] === "edit"));
  assert.ok(persisted);

  const badCalls = [];
  const badCall = async (args) => (badCalls.push(args), JSON.stringify({ body: ROUNDED }));
  await assert.rejects(
    run(["close-round", "7", file, "TASK-99", "--expect-top", expected], { run: badCall }),
    /TASK-99/,
  );
  assert.ok(!badCalls.some((args) => args[1] === "comment" || args[1] === "edit"));
});

test("gh que no responde acaba con un error de tiempo agotado", async () => {
  const dir = await mkdtemp(join(tmpdir(), "issue-spec-gh-"));
  const script = join(dir, "gh.sh");
  await writeFile(script, "sleep 5\n");
  await assert.rejects(gh({ script, timeout: 200 })(["issue", "view", "1"]), (error) => {
    assert.ok(error instanceof IssueSpecError);
    assert.match(error.message, /no respondió/);
    return true;
  });
});

test("una respuesta de gh demasiado grande no se confunde con el tiempo agotado", async () => {
  const dir = await mkdtemp(join(tmpdir(), "issue-spec-gh-"));
  const script = join(dir, "gh.sh");
  await writeFile(script, "head -c 9000000 /dev/zero\n");
  await assert.rejects(gh({ script })(["issue", "view", "1"]), (error) => {
    assert.equal(error.code, "ERR_CHILD_PROCESS_STDIO_MAXBUFFER");
    return true;
  });
});
