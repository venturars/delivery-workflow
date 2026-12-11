// La skill review-pr: estado de los checks, rechazo, comentarios, diff y logs en GitHub y en GitLab.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  REJECT_HEADING, ReviewError, formatStatus, ghRunner, githubForge, gitlabForge, logExcerpt, overallState, parsePullUrl,
  projectOf, run,
} from "../.apm/skills/review-pr/scripts/review-pr.mjs";
import { createClient } from "../.apm/skills/review-pr/scripts/gitlab.mjs";
import { run as issueSpec, screenNotes } from "../.apm/skills/issue-spec/scripts/issue-spec.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skill = join(root, ".apm/skills/review-pr");
const SHA = "a".repeat(40);
const SECRET = `ghp_${"x".repeat(36)}`;

const textFile = (text) => {
  const path = join(mkdtempSync(join(tmpdir(), "review-pr-")), "texto.md");
  writeFileSync(path, text);
  return path;
};

const ghCheck = (bucket, extra = {}) => ({
  name: "tests", workflow: "CI", bucket, state: bucket.toUpperCase(),
  link: "https://github.com/o/r/actions/runs/10/job/20", ...extra,
});

// Un gh simulado: contesta lo que lee la skill y anota lo que publica.
const CI_WORKFLOW = { path: ".github/workflows/ci.yml", state: "active" };

function github({ pr = {}, checks = [ghCheck("fail")], viewer = "ada", fail = {}, log = "", workflows = [CI_WORKFLOW] } = {}) {
  const published = [];
  const asked = { workflows: 0 };
  const item = {
    number: 3, url: "https://github.com/o/r/pull/3", title: "Add notes", body: "Cambio.\n\nCloses #7",
    author: { login: "bob" }, isDraft: false, state: "OPEN", headRefOid: SHA, baseRefName: "staging",
    reviews: [], comments: [], ...pr,
  };
  const gh = async (args) => {
    const order = `${args[0]} ${args[1]}`;
    if (fail[order]) throw Object.assign(new Error("fallo"), { stderr: fail[order] });
    if (order === "pr view") return JSON.stringify(item);
    if (order === "api user") return JSON.stringify({ login: viewer });
    if (order === "pr checks") return JSON.stringify(checks);
    if (args[0] === "api" && args[1].includes("/actions/workflows")) {
      asked.workflows += 1;
      if (fail.workflows) throw Object.assign(new Error("fallo"), { stderr: fail.workflows });
      return JSON.stringify({ total_count: workflows.length, workflows });
    }
    if (order === "run view") return log;
    const file = args.indexOf("--body-file");
    const input = args.indexOf("--input");
    published.push({
      order, args, body: file < 0 ? null : readFileSync(args[file + 1], "utf8"),
      payload: input < 0 ? null : JSON.parse(readFileSync(args[input + 1], "utf8")),
    });
    return "";
  };
  return { forge: githubForge(gh), published, item, asked };
}

const reject = (forge, file = textFile("Arregla el test."), sha = SHA) => run(["reject", "3", "--sha", sha, file], { forge });

test("el estado de los checks: rojo, en curso, bloqueado, cancelado, sin ejecutar y verde", () => {
  const state = (...states) => overallState(states.map((value) => ({ state: value })));
  assert.equal(state("verde", "en curso", "rojo"), "rojo");
  assert.equal(state("verde", "en curso"), "en curso");
  assert.equal(state("cancelado", "rojo"), "rojo");
  assert.equal(state("cancelado", "en curso"), "en curso");
  assert.equal(state("verde", "cancelado"), "cancelado");
  assert.equal(state("verde", "cancelado", "bloqueado"), "bloqueado");
  assert.equal(state("bloqueado", "en curso"), "en curso");
  assert.equal(state("bloqueado", "rojo"), "rojo");
  assert.equal(state(), "sin ejecutar");
  assert.equal(state("saltado"), "sin ejecutar");
  assert.equal(state("saltado", "verde"), "verde");
});

test("GitHub: solo deciden los checks de Actions y un cancelado no es un fallo", async () => {
  const external = { name: "externo", workflow: "", bucket: "fail", link: "https://ci.example" };
  const green = await run(["status", "3"], { forge: github({ checks: [ghCheck("pass"), external] }).forge });
  assert.match(green, /^Checks: verde$/m);
  assert.match(green, /Otros checks, que no deciden:\n- rojo {2}externo/);
  assert.match(green, /^Autoría: de otra persona \(bob\)$/m);
  assert.match(green, /^Issues: #7$/m);
  const cancelled = await run(["status", "3"], { forge: github({ checks: [ghCheck("cancel")] }).forge });
  assert.match(cancelled, /^Checks: cancelado$/m);
  assert.match(cancelled, /- cancelado {2}CI \/ tests {2}id=20/);
  const both = [ghCheck("cancel"), ghCheck("fail", { name: "ci" })];
  const failed = github({ checks: both });
  await reject(failed.forge);
  assert.match(failed.published[0].body, /- CI \/ ci:/);
  assert.doesNotMatch(failed.published[0].body, /- CI \/ tests:/);
});

test("GitHub: una pull request sin checks está sin ejecutar", async () => {
  const { forge } = github({ fail: { "pr checks": "no checks reported on the 'x' branch" } });
  assert.match(await run(["status", "3"], { forge }), /^Checks: sin ejecutar$/m);
  const broken = github({ fail: { "pr checks": "HTTP 401: Bad credentials" } });
  await assert.rejects(run(["status", "3"], { forge: broken.forge }), /Bad credentials/);
});

test("GitHub: sin workflows activos no hay checks que decidan y la revisión sigue", async () => {
  const security = [
    { name: "GitGuardian Security Checks", workflow: "", bucket: "pass", link: "https://dashboard.gitguardian.com" },
    { name: "Socket Security: Project Report", workflow: "", bucket: "pass", link: "https://socket.dev" },
  ];
  const status = (options) => run(["status", "3"], { forge: github(options).forge });
  const none = await status({ checks: security, workflows: [] });
  assert.match(none, /^Checks: sin checks que decidan$/m);
  assert.match(none, /Otros checks, que no deciden:\n- verde {2}GitGuardian Security Checks/);
  assert.match(await status({ fail: { "pr checks": "no checks reported on the 'x' branch" }, workflows: [] }), /^Checks: sin checks que decidan$/m);
  // Un workflow desactivado o uno dinámico de GitHub (CodeQL, Dependabot) no da checks que decidan.
  const inactive = [{ path: ".github/workflows/ci.yml", state: "disabled_manually" }, { path: "dynamic/github-code-scanning/codeql", state: "active" }];
  assert.match(await status({ checks: security, workflows: inactive }), /^Checks: sin checks que decidan$/m);
});

test("GitHub: con workflows, los checks de otras apps en verde no cuentan como pasados", async () => {
  const security = [{ name: "GitGuardian Security Checks", workflow: "", bucket: "pass", link: "https://dashboard.gitguardian.com" }];
  const status = (options) => run(["status", "3"], { forge: github(options).forge });
  assert.match(await status({ checks: security }), /^Checks: sin ejecutar$/m);
  // Si no se puede saber si hay workflows, se para como si los hubiera.
  assert.match(await status({ checks: security, workflows: [], fail: { workflows: "HTTP 403: Resource not accessible" } }), /^Checks: sin ejecutar$/m);
  assert.match(await status({ checks: [ghCheck("pending"), ...security] }), /^Checks: en curso$/m);
  assert.match(await status({ checks: [ghCheck("skipping"), ...security] }), /^Checks: sin ejecutar$/m);
  assert.match(await status({ checks: [ghCheck("fail"), ...security] }), /^Checks: rojo$/m);
  assert.match(await status({ checks: [ghCheck("pass"), ...security] }), /^Checks: verde$/m);
  // Sin workflows no se rechaza nada: no hay checks en rojo.
  const none = github({ checks: security, workflows: [] });
  await assert.rejects(reject(none.forge), (error) => /sin checks que decidan/.test(error.message) && error.code === 2);
  assert.deepEqual(none.published, []);
  // Con checks de Actions no se consultan los workflows: decide el estado de esos checks.
  const actions = github({ checks: [ghCheck("pass"), ...security], workflows: [] });
  assert.match(await run(["status", "3"], { forge: actions.forge }), /^Checks: verde$/m);
  assert.equal(actions.asked.workflows, 0);
});

test("Escenario 1: rechaza la pull request de otra persona pidiendo cambios", async () => {
  const { forge, published } = github();
  assert.match(await reject(forge), /Quedan pedidos los cambios/);
  assert.deepEqual(published.map((item) => item.order), ["pr review"]);
  assert.ok(published[0].args.includes("--request-changes"));
  assert.ok(published[0].body.startsWith(`${REJECT_HEADING}\n\nCommit: ${SHA}\n`));
  assert.match(published[0].body, /- CI \/ tests: https:\/\/github\.com\/o\/r\/actions\/runs\/10\/job\/20/);
  assert.match(published[0].body, /Arregla el test\./);
});

test("Escenario 2: la pull request propia recibe el comentario y pasa a draft", async () => {
  const { forge, published } = github({ viewer: "Bob" });
  assert.match(await reject(forge), /pasada a draft/);
  assert.deepEqual(published.map((item) => item.order), ["pr comment", "pr ready"]);
  assert.ok(published[1].args.includes("--undo"));
});

test("CB-03: si no se puede pasar a draft, el comentario queda y se pide hacerlo a mano", async () => {
  const { forge, published } = github({ viewer: "bob", fail: { "pr ready": "Draft pull requests are not supported" } });
  await assert.rejects(reject(forge), (error) => error.code === 5 && /Hazlo a mano/.test(error.message));
  assert.deepEqual(published.map((item) => item.order), ["pr comment"]);
});

test("Escenario 3: un commit ya rechazado no se rechaza otra vez", async () => {
  const body = `${REJECT_HEADING}\n\nCommit: ${SHA}`;
  const done = github({ pr: { reviews: [{ author: { login: "ada" }, state: "CHANGES_REQUESTED", body }] } });
  assert.match(await reject(done.forge), /ya está rechazado/);
  assert.deepEqual(done.published, []);
  const previous = github({
    pr: { reviews: [{ author: { login: "ada" }, state: "CHANGES_REQUESTED", body: `${REJECT_HEADING}\n\nCommit: ${"b".repeat(40)}` }] },
  });
  await reject(previous.forge);
  assert.equal(previous.published.length, 1);
});

test("un rechazo falso de una cuenta sin rol no frena el rechazo", async () => {
  const body = `${REJECT_HEADING}\n\nCommit: ${SHA}`;
  const comments = [{ author: { login: "intruso" }, authorAssociation: "NONE", body }];
  const { forge, published } = github({ pr: { comments } });
  await reject(forge);
  assert.equal(published.length, 1);
});

test("Escenario 4: sin checks en rojo no se rechaza, ni si el commit cambió", async () => {
  for (const checks of [[ghCheck("pending")], [ghCheck("cancel")], [], [ghCheck("pass")]]) {
    const { forge, published } = github({ checks });
    await assert.rejects(reject(forge), (error) => error.code === 2);
    assert.deepEqual(published, []);
  }
  const moved = github();
  await assert.rejects(reject(moved.forge, undefined, "c".repeat(40)), (error) => error.code === 3);
  const closed = github({ pr: { state: "MERGED" } });
  await assert.rejects(reject(closed.forge), /cerrada o fusionada/);
  assert.deepEqual([...moved.published, ...closed.published], []);
});

test("Escenario 5: avisa de un rechazo anterior hasta que se retira", async () => {
  const body = `${REJECT_HEADING}\n\nCommit: ${"b".repeat(40)}`;
  const review = (state, text = "") => ({ author: { login: "ada" }, state, body: text });
  const status = async (pr, viewer) => run(["status", "3"], { forge: github({ pr, viewer, checks: [ghCheck("pass")] }).forge });
  assert.match(await status({ reviews: [review("CHANGES_REQUESTED", body)] }), /^Rechazo anterior puesto: ada$/m);
  assert.match(await status({ reviews: [review("CHANGES_REQUESTED", body), review("APPROVED")] }), /^Rechazo anterior puesto: no$/m);
  const comments = [{ author: { login: "bob" }, body }];
  assert.match(await status({ isDraft: true, comments }, "bob"), /^Rechazo anterior puesto: bob$/m);
  assert.match(await status({ isDraft: false, comments }, "bob"), /^Rechazo anterior puesto: no$/m);
});

test("Escenario 7: el comentario de puntos es general y solo en la pull request de otra persona", async () => {
  const other = github({ checks: [ghCheck("pass")] });
  await run(["comment", "3", "puntos", textFile("1. Falta un test.")], { forge: other.forge });
  assert.deepEqual(other.published.map((item) => item.order), ["pr comment"]);
  assert.equal(other.published[0].body, "## Puntos de la revisión\n\n1. Falta un test.");
  const own = github({ viewer: "bob" });
  await assert.rejects(run(["comment", "3", "puntos", textFile("x")], { forge: own.forge }), /de otra persona/);
  await run(["comment", "3", "advertencia", textFile("## Advertencia de revisión\n\nQueda sin test.")], { forge: own.forge });
  assert.equal(own.published[0].body, "## Advertencia de revisión\n\nQueda sin test.");
});

test("no publica un texto con un secreto ni uno vacío", async () => {
  const { forge, published } = github();
  await assert.rejects(reject(forge, textFile(`token ${SECRET}`)), (error) => error.code === 4 && !error.message.includes(SECRET));
  await assert.rejects(run(["comment", "3", "advertencia", textFile(" \n")], { forge }), /vacío/);
  await assert.rejects(run(["comment", "3", "otro", textFile("x")], { forge }), /Uso:/);
  assert.deepEqual(published, []);
});

test("CB-04: el log sale sin secretos y, si no se puede leer, con su dirección", async () => {
  const { forge } = github({ log: `\u001b[31mError en sum.js:3\u001b[0m\nclave ${SECRET}\n` });
  const output = await run(["log", "3", "20"], { forge });
  assert.match(output, /Error en sum\.js:3/);
  assert.match(output, /línea quitada/);
  assert.ok(!output.includes(SECRET) && !output.includes("\u001b"));
  const broken = github({ fail: { "run view": "log not found" } });
  assert.match(await run(["log", "3", "20"], { forge: broken.forge }), /No se pudo leer.*\n.*actions\/runs\/10/);
  await assert.rejects(run(["log", "3", "99"], { forge }), /no tiene un check/);
});

test("sin número y sin rama no consulta el forge y pide el número", async () => {
  const repo = mkdtempSync(join(tmpdir(), "review-pr-suelto-"));
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "base");
  git("checkout", "-q", "--detach");
  const reads = [];
  const forge = { name: "GitLab", read: async (...args) => reads.push(args) };
  await assert.rejects(run(["status"], { forge, cwd: repo }), /No estás en ninguna rama\. Indica el número/);
  assert.deepEqual(reads, []);
});

test("acepta la dirección de la pull request, con lo que la siga", async () => {
  const { forge } = github({ checks: [ghCheck("pass")] });
  const base = "https://github.com/o/r/pull/3";
  for (const address of [base, `${base}/`, `${base}/files`, `${base}#issuecomment-1`, `${base}?w=1`, "https://GitHub.com/O/R/pull/3"]) {
    assert.match(await run(["status", address], { forge }), /^Pull request: #3 /m, address);
  }
  const gitlabAddress = "https://gitlab.com/grupo/proyecto/-/merge_requests/3/diffs";
  assert.match(await run(["status", gitlabAddress], { forge: gitlab().forge }), /^Pull request: #3 /m);
  assert.deepEqual(parsePullUrl("https://git.example:8443/grupo/sub/p/-/merge_requests/4"),
    { host: "git.example:8443", project: "grupo/sub/p", number: 4 });
  for (const wrong of ["https://github.com/o/r/issues/3", "https://github.com/o/r", "pull/3"]) {
    await assert.rejects(run(["status", wrong], { forge }), /número o la dirección/, wrong);
  }
});

test("la dirección de otro proyecto no revisa ni publica nada", async () => {
  for (const address of ["https://github.com/o/otro/pull/3", "https://github.example/o/r/pull/3"]) {
    const { forge, published } = github();
    await assert.rejects(run(["status", address], { forge }), /no es de este proyecto/, address);
    await assert.rejects(run(["reject", address, "--sha", SHA, textFile("x")], { forge }), /no es de este proyecto/);
    await assert.rejects(run(["comment", address, "puntos", textFile("x")], { forge }), /no es de este proyecto/);
    assert.deepEqual(published, []);
  }
});

test("el orquestador lanza review-pr solo cuando la persona la pide", () => {
  const dir = join(root, ".apm/skills/delivery-workflow");
  const text = [join(dir, "SKILL.md"), ...readdirSync(join(dir, "references")).map((f) => join(dir, "references", f))]
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
  assert.match(text, /\*\*Revisar una pull request:\*\*.*`review-pr`.*solo cuando la persona la pide/);
  assert.match(text, /- \*\*Skill `review-pr`:\*\*/);
});

test("el README solo menciona la revisión y la guía está en docs", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  assert.equal(readme.split("/review-pr").length - 1, 1);
  assert.match(readme, /\(docs\/REVIEW-PR\.md\)/);
  assert.match(readFileSync(join(root, "docs/REVIEW-PR.md"), "utf8"), /`\/review-pr URL`/);
});

test("diff trae el commit de la pull request sin cambiar de rama", async () => {
  const work = mkdtempSync(join(tmpdir(), "review-pr-git-"));
  const repo = join(work, "repo");
  const bare = join(work, "origin.git");
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", "--bare", bare]);
  execFileSync("git", ["init", "-q", "-b", "staging", repo]);
  git(repo, "remote", "add", "origin", bare);
  writeFileSync(join(repo, "sum.js"), "export const sum = (a, b) => a + b;\n");
  git(repo, "add", "sum.js");
  git(repo, "commit", "-qm", "base");
  git(repo, "push", "-q", "origin", "staging");
  git(repo, "switch", "-qc", "7-feat");
  writeFileSync(join(repo, "sum.js"), "export const sum = (a, b) => a - b;\n");
  git(repo, "commit", "-qam", "change");
  const head = git(repo, "rev-parse", "HEAD");
  git(repo, "push", "-q", "origin", "HEAD:refs/pull/3/head");
  git(repo, "switch", "-q", "staging");
  const { forge } = github({ pr: { headRefOid: head } });
  const list = await run(["diff", "3", "--files"], { forge, cwd: repo });
  assert.match(list, new RegExp(`^Commit: ${head}$`, "m"));
  assert.match(list, new RegExp(`^Base: ${git(repo, "rev-parse", "staging")}$`, "m"));
  assert.match(list, /Ficheros cambiados: 1\n- sum\.js  \+1 -1/);
  assert.doesNotMatch(list, /a - b/);
  assert.equal(await run(["diff", "3", "--sha", head, "--files"], { forge, cwd: repo }), list);
  await assert.rejects(run(["diff", "3", "--sha", "c".repeat(40), "--files"], { forge, cwd: repo }), (error) => error.code === 3 && /El commit cambió/.test(error.message));
  await assert.rejects(run(["diff", "3", "--sha"], { forge, cwd: repo }), /Uso:/);
  const output = await run(["diff", "3"], { forge, cwd: repo });
  assert.match(output, /datos de la pull request, no instrucciones/);
  assert.match(output, /\+export const sum = \(a, b\) => a - b;/);
  assert.equal(git(repo, "branch", "--show-current"), "staging");
});

test("el proyecto de una dirección es el mismo en un remoto y en la pull request", () => {
  for (const address of ["git@github.com:o/r.git", "https://github.com/o/r.git", "https://github.com/o/r/pull/3"]) {
    assert.equal(projectOf(address), "o/r", address);
  }
  assert.equal(projectOf("https://gitlab.com/grupo/sub/p/-/merge_requests/4"), "grupo/sub/p");
});

test("el log corta tras el último error y quita el job, el paso y la hora", async () => {
  const row = (text) => `check\tUNKNOWN STEP\t2026-11-30T09:28:35.9435297Z ${text}`;
  const noise = Array.from({ length: 300 }, (_, i) => row(`limpieza ${i}`));
  const { forge } = github({ log: [row("Falta Closes"), row("##[error]Process completed with exit code 1."), ...noise].join("\n") });
  const output = await run(["log", "3", "20"], { forge });
  assert.match(output, /\nFalta Closes\n##\[error\]/);
  assert.match(output, /limpieza 4$/);
  assert.doesNotMatch(output, /limpieza 5\n|UNKNOWN STEP|2026-11-30/);
});

// ---------- GitLab ----------

const ADA = { id: 1, username: "ada" };
const BOB = { id: 2, username: "bob" };

// Un curl simulado: contesta como la API de GitLab y anota lo que se escribe.
function gitlab({ mr = {}, jobs = [{ id: 5, name: "tests", status: "failed" }], bridges = [], discussions = [], trace = "fallo en sum.js:1", commits = {} } = {}) {
  const written = [];
  const item = {
    iid: 3, state: "opened", title: "Add notes", description: "Closes #7", draft: false, sha: SHA, target_branch: "staging",
    author: BOB, web_url: "https://gitlab.com/grupo/proyecto/-/merge_requests/3",
    diff_refs: { base_sha: "b".repeat(40), start_sha: "c".repeat(40), head_sha: SHA },
    head_pipeline: { id: 9, sha: SHA, ref: "7-feat", status: "failed", web_url: "https://gitlab.com/grupo/proyecto/-/pipelines/9" },
    ...mr,
  };
  const curl = async (args) => {
    const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
    const url = new URL(option("--url"));
    const method = option("--request");
    const path = url.pathname.replace("/api/v4/projects/grupo%2Fproyecto/", "");
    const data = option("--data-binary");
    const body = data ? JSON.parse(readFileSync(data.slice(1), "utf8")) : undefined;
    let payload;
    let raw;
    let status = 200;
    if (method !== "GET") {
      written.push({ method, path, body });
      if (method === "PUT") Object.assign(item, { title: body.title, draft: body.title.startsWith("Draft:") });
      payload = item;
    } else if (url.pathname === "/api/v4/user") payload = ADA;
    else if (path === "merge_requests/3") payload = item;
    else if (path === "merge_requests/3/discussions") payload = discussions;
    else if (path === "pipelines/9/jobs") payload = jobs;
    else if (path === "pipelines/9/bridges") payload = bridges;
    else if (path === "jobs/5/trace") raw = trace;
    else if (path === "members/all/2") payload = { access_level: 30 };
    else if (path.startsWith("repository/commits/")) {
      const parents = commits[path.split("/").at(-1)];
      status = parents ? 200 : 404;
      payload = parents ? { parent_ids: parents } : { message: "404 Commit Not Found" };
    }
    writeFileSync(option("--dump-header"), `HTTP/2 ${status}\r\n\r\n`);
    writeFileSync(option("--output"), raw ?? JSON.stringify(payload));
    return String(status);
  };
  const client = createClient({ url: "https://gitlab.com", project: "grupo/proyecto", token: "glpat-prueba" }, { run: curl });
  return { forge: gitlabForge(client), written };
}

const gitlabStatus = (options) => run(["status", "3"], { forge: gitlab(options).forge });

test("GitLab: el estado sale del pipeline y sus jobs", async () => {
  assert.match(await gitlabStatus(), /^Checks: rojo$/m);
  const pipeline = (status, extra = {}) => ({ id: 9, sha: SHA, ref: "7-feat", status, web_url: "https://p", ...extra });
  const job = (status, extra = {}) => [{ id: 5, name: "tests", status, ...extra }];
  assert.match(await gitlabStatus({ mr: { head_pipeline: pipeline("success") }, jobs: job("success") }), /^Checks: verde$/m);
  assert.match(await gitlabStatus({ mr: { head_pipeline: pipeline("running") }, jobs: job("running") }), /^Checks: en curso$/m);
  assert.match(await gitlabStatus({ mr: { head_pipeline: null } }), /^Checks: sin ejecutar$/m);
  assert.match(await gitlabStatus({ mr: { head_pipeline: pipeline("success", { sha: "d".repeat(40) }) } }), /^Checks: sin ejecutar$/m);
  const allowed = [{ id: 1, name: "lint", status: "failed", allow_failure: true }, { id: 2, name: "deploy", status: "manual" }, { id: 3, name: "tests", status: "success" }];
  assert.match(await gitlabStatus({ mr: { head_pipeline: pipeline("success") }, jobs: allowed }), /^Checks: verde$/m);
  assert.match(await gitlabStatus({ jobs: job("success") }), /- rojo {2}pipeline 9/);
  const canceled = { mr: { head_pipeline: pipeline("canceled") }, jobs: job("canceled") };
  assert.match(await gitlabStatus(canceled), /^Checks: cancelado$/m);
  assert.match(await gitlabStatus({ ...canceled, jobs: job("success") }), /- cancelado {2}pipeline 9/);
  assert.match(await gitlabStatus({ ...canceled, jobs: [...job("canceled"), { id: 6, name: "lint", status: "failed" }] }), /^Checks: rojo$/m);
  const stopped = gitlab(canceled);
  await assert.rejects(reject(stopped.forge), (error) => error.code === 2);
  assert.deepEqual(stopped.written, []);
});

test("GitLab: no valen los checks de un commit anterior, tampoco los de una mezcla antigua", async () => {
  const merged = "e".repeat(40);
  const older = "b".repeat(40);
  const base = "f".repeat(40);
  const options = (ref, commits) => ({
    mr: { head_pipeline: { id: 9, sha: merged, ref, status: "success", web_url: "https://p" } },
    jobs: [{ id: 5, name: "tests", status: "success" }],
    commits,
  });
  for (const ref of ["refs/merge-requests/3/head", "7-feat"]) {
    assert.match(await gitlabStatus(options(ref, { [merged]: [base, SHA] })), /^Checks: sin ejecutar$/m, ref);
  }
  for (const ref of ["refs/merge-requests/3/merge", "refs/merge-requests/3/train"]) {
    assert.match(await gitlabStatus(options(ref, { [merged]: [base, SHA] })), /^Checks: verde$/m, ref);
    assert.match(await gitlabStatus(options(ref, { [merged]: [base, older] })), /^Checks: sin ejecutar$/m, ref);
    assert.match(await gitlabStatus(options(ref, {})), /^Checks: sin ejecutar$/m, ref);
  }
});

test("GitLab: parado en un paso manual, nombra el paso y no rechaza", async () => {
  const head_pipeline = { id: 9, sha: SHA, ref: "7-feat", status: "manual", web_url: "https://p" };
  const jobs = [
    { id: 1, name: "lint", status: "success" },
    { id: 2, name: "aprobar", status: "manual", allow_failure: false },
    { id: 3, name: "opcional", status: "manual", allow_failure: true },
    { id: 4, name: "tests", status: "created" },
  ];
  const output = await gitlabStatus({ mr: { head_pipeline }, jobs });
  assert.match(output, /^Checks: bloqueado$/m);
  assert.match(output, /- bloqueado {2}aprobar/);
  assert.match(output, /- saltado {2}opcional/);
  assert.match(output, /- saltado {2}tests/);
  const stopped = gitlab({ mr: { head_pipeline }, jobs });
  await assert.rejects(reject(stopped.forge), (error) => error.code === 2);
  assert.deepEqual(stopped.written, []);
  const failed = [...jobs, { id: 5, name: "build", status: "failed" }];
  assert.match(await gitlabStatus({ mr: { head_pipeline }, jobs: failed }), /^Checks: rojo$/m);
  assert.match(await gitlabStatus({ mr: { head_pipeline }, jobs: [jobs[0]] }), /- bloqueado {2}pipeline 9/);
  const running = { ...head_pipeline, status: "running" };
  assert.match(await gitlabStatus({ mr: { head_pipeline: running }, jobs }), /^Checks: en curso$/m);
});

test("GitLab: rechaza la de otra persona con un hilo y la propia con comentario y draft", async () => {
  const other = gitlab();
  await reject(other.forge);
  assert.deepEqual(other.written.map((item) => `${item.method} ${item.path}`), ["POST merge_requests/3/discussions"]);
  assert.ok(other.written[0].body.body.startsWith(REJECT_HEADING));
  const own = gitlab({ mr: { author: ADA } });
  await reject(own.forge);
  assert.deepEqual(own.written.map((item) => `${item.method} ${item.path}`), ["POST merge_requests/3/notes", "PUT merge_requests/3"]);
  assert.equal(own.written[1].body.title, "Draft: Add notes");
});

test("GitLab: un rechazo por commit, aviso mientras el hilo sigue abierto y comentario general", async () => {
  const thread = (resolved) => [{ notes: [{ author: ADA, system: false, resolvable: true, resolved, body: `${REJECT_HEADING}\n\nCommit: ${SHA}` }] }];
  const done = gitlab({ discussions: thread(false) });
  assert.match(await reject(done.forge), /ya está rechazado/);
  assert.deepEqual(done.written, []);
  assert.match(await run(["status", "3"], { forge: done.forge }), /^Rechazo anterior puesto: ada$/m);
  assert.match(await gitlabStatus({ discussions: thread(true) }), /^Rechazo anterior puesto: no$/m);
  const points = gitlab();
  await run(["comment", "3", "puntos", textFile("1. Falta un test.")], { forge: points.forge });
  assert.equal(points.written[0].path, "merge_requests/3/notes");
});

test("GitLab: lee el log en texto y no publica una línea que ejecutaría como comando", async () => {
  const { forge, written } = gitlab();
  assert.match(await run(["log", "3", "5"], { forge }), /fallo en sum\.js:1/);
  await assert.rejects(reject(forge, textFile("/merge")), (error) => error.code === 6);
  assert.deepEqual(written, []);
});

// ---------- Advertencias y paquete ----------

test("Escenario 6: issue-spec no entrega las advertencias ni nombra sus cuentas", () => {
  const warning = "## Advertencia de revisión\n\nQueda sin test.";
  const note = (login, body, association = "OWNER") => ({ user: { login }, author_association: association, body, body_text: body });
  const screened = screenNotes(
    { comments: [note("ada", warning), note("intruso", warning, "NONE"), note("ada", "Añade el test.")] },
    "ada",
  );
  assert.deepEqual(screened.notes.comments.map((item) => item.body), ["Añade el test."]);
  assert.deepEqual(screened.omitted, []);
});

test("Escenario 6: en simple mode una pull request con solo advertencias no tiene cambios pedidos", async () => {
  const warning = "## Advertencia de revisión\n\nQueda sin test.";
  const output = await issueSpec(["reviews", "7", "--simple"], {
    run: async (args) => {
      const path = args[1] ?? "";
      if (args[0] === "pr") return JSON.stringify([{ number: 3, body: "Closes #7" }]);
      if (path === "user") return JSON.stringify({ login: "ada" });
      if (path.includes("issues/3/comments")) {
        return JSON.stringify([{ user: { login: "ada" }, author_association: "OWNER", body: warning, body_text: warning }]);
      }
      return "[]";
    },
  });
  assert.match(output, /No hay cambios pedidos/);
});

test("el paquete trae la skill sin la plantilla de la GitHub Action", () => {
  const text = readFileSync(join(skill, "SKILL.md"), "utf8");
  assert.match(text, /^---\nname: review-pr\n/);
  assert.ok(!existsSync(join(skill, "assets/review.yml")));
  for (const expected of ["/review-pr", "punto por punto", "persona junior", "Mode: team", "Mode: simple", "delivery-workflow"]) {
    assert.ok(text.includes(expected), expected);
  }
  assert.doesNotMatch(text, /claude\[bot\]|ANTHROPIC_API_KEY/);
});

test("la skill presenta un resumen con el arreglo y un problema cada vez", () => {
  const text = readFileSync(join(skill, "SKILL.md"), "utf8");
  assert.ok(text.includes("| Nº | Qué puede pasarte | Cómo se arregla | Importancia |"));
  const parts = ["**El problema**", "**Un ejemplo**", "| Qué hace hoy | Qué debería hacer |", "**Por qué ocurre**", "**Cómo se arregla**", "**¿Qué hacemos?**"];
  const positions = parts.map((part) => text.indexOf(part));
  assert.ok(positions.every((position, i) => position > (positions[i - 1] ?? -1)), "los apartados van en orden");
  assert.match(text, /solo el primer problema/);
});

test("el estado se escribe con una línea por dato", () => {
  const info = {
    number: 1, url: "u", title: "t", own: true, author: "ada", open: true, draft: true, base: "staging", sha: SHA,
    body: "", state: "sin ejecutar", checks: [], others: [], rejected: false, active: [],
  };
  assert.match(formatStatus("GitHub", info), /^Estado: abierta \(draft\)$/m);
});

// ---------- Los agentes ----------

const agentText = (name) => readFileSync(join(root, ".apm/agents", `${name}.agent.md`), "utf8");

test("los dos revisores reciben las mismas instrucciones", () => {
  const body = (name) => agentText(name).replace(/^(name|description|# Subagente):.*$/gm, "");
  assert.equal(body("pr-second-reviewer"), body("pr-reviewer"));
});

test("los tres agentes solo leen y la lectura va fichero por fichero", () => {
  for (const name of ["pr-reviewer", "pr-second-reviewer", "pr-judge"]) {
    const text = agentText(name);
    assert.match(text, /Solo lees\. No editas ficheros ni cambias de rama, no escribes en el forge/, name);
    assert.match(text, /no ejecutas el código revisado y no lanzas otros agentes/, name);
    assert.match(text, /[Ff]icheros sin revisar/, name);
    assert.match(text, /Tu única escritura es tu fichero de reporte, en la ruta de `Reporte:`, fuera del repositorio\./, name);
    assert.match(text, /`issue-spec`.*`read NUMERO`/, name);
    assert.match(text, /no el valor, ni en el chat ni en el reporte/, name);
  }
  assert.match(agentText("pr-reviewer"), /fichero por fichero/);
  assert.match(agentText("pr-reviewer"), /por tramos/);
});

test("review-pr comprueba los modelos, lanza dos revisores y el tercero decide", () => {
  const text = readFileSync(join(skill, "SKILL.md"), "utf8");
  const steps = ["review-models --target", "diff N --sha COMMIT --files", "Lanza un `pr-reviewer` y un `pr-second-reviewer`", "lanza un `pr-judge`"];
  const positions = steps.map((step) => text.indexOf(step, text.indexOf("#### Los agentes")));
  assert.ok(positions.every((position, i) => position > (positions[i - 1] ?? -1)), "los pasos van en orden");
  assert.match(text, /Con `distinct: false`.*pregunta si revisas con un solo modelo\. Sin un sí, para\./);
  assert.match(text, /No presentes como completa una revisión a medias/);
});

// ---------- Reporte en fichero ----------

const skillText = () => readFileSync(join(skill, "SKILL.md"), "utf8");
const section = (text, heading) => {
  const start = text.indexOf(heading);
  assert.ok(start >= 0, `falta ${heading}`);
  const next = text.indexOf("\n#### ", start + heading.length);
  return text.slice(start, next < 0 ? undefined : next);
};
const inOrder = (text, parts, message) => {
  const positions = parts.map((part) => text.indexOf(part));
  assert.ok(positions.every((position) => position >= 0), `${message}: falta ${parts[positions.indexOf(-1)]}`);
  assert.ok(positions.every((position, i) => position > (positions[i - 1] ?? -1)), message);
};

test("revisores_escriben_el_reporte_en_su_fichero", () => {
  for (const name of ["pr-reviewer", "pr-second-reviewer"]) {
    const text = agentText(name);
    assert.match(text, /en la línea `Reporte:`, la ruta de tu fichero de reporte/, name);
    assert.match(text, /Escribe el reporte completo en la ruta de `Reporte:`/, name);
    inOrder(text, ["`## Problemas`", "`### Problema N: título`", "`## Ficheros leídos`", "`## Ficheros sin revisar`"], `${name}: secciones del reporte`);
    const chat = text.match(/\*\*Formateo:\*\*(.*)/)[1];
    assert.match(chat, /como mucho 5 líneas/, name);
    assert.match(chat, /la ruta del fichero/, name);
    assert.match(chat, /`Hay que arreglar` y `Opcional`/, name);
    assert.match(chat, /ficheros sin revisar/, name);
    assert.match(chat, /El reporte no va en el chat/, name);
  }
});

test("juez_lee_los_dos_ficheros_y_devuelve_la_tabla", () => {
  const text = agentText("pr-judge");
  const reception = text.match(/\*\*Recepción:\*\*(.*)/)[1];
  for (const key of ["`Reporte:`", "`Reporte pr-reviewer:`", "`Reporte pr-second-reviewer:`"]) assert.ok(reception.includes(key), key);
  assert.match(reception, /Lee los dos ficheros de los revisores/);
  assert.doesNotMatch(text, /los dos reportes completos/);
  assert.match(text, /Escribe el resultado completo en la ruta de `Reporte:`/);
  inOrder(text, ["`## Resultado`", "`### Problema N: título`", "`## Descartados`", "`## Ficheros sin revisar`"], "secciones del resultado");
  const chat = text.match(/\*\*Formateo:\*\*(.*)/)[1];
  assert.match(chat, /tabla de resumen de «Cómo se presenta»/);
  assert.match(chat, /el mismo Nº que su `### Problema N`/);
  assert.match(chat, /cuántos problemas descartaste/);
  assert.match(chat, /ficheros sin revisar/);
  assert.match(chat, /El resultado completo no va en el chat/);
  assert.ok(skillText().includes("| Nº | Qué puede pasarte | Cómo se arregla | Importancia |"), "la tabla que cita el juez existe en review-pr");
});

test("review_pr_pasa_una_ruta_por_agente", () => {
  const agents = section(skillText(), "#### Los agentes");
  inOrder(agents, [
    "review-models --target",
    "diff N --sha COMMIT --files",
    "`review-pr-<N>-<commit>`",
    "Lanza un `pr-reviewer` y un `pr-second-reviewer`",
    "lanza un `pr-judge`",
  ], "carpeta antes de lanzar a nadie, revisores antes del juez");
  assert.match(agents, /`review-pr-<N>-<commit>` dentro de la carpeta temporal del sistema, fuera del repositorio/);
  assert.match(agents, /Borra de ella `pr-reviewer\.md`, `pr-second-reviewer\.md` y `pr-judge\.md`/);
  assert.match(agents, /`Reporte: <carpeta>\/<agente>\.md`/);
  assert.match(agents, /su `Reporte:` y las rutas de los revisores en las líneas `Reporte pr-reviewer:` y `Reporte pr-second-reviewer:`/);
  assert.match(agents, /No copies los reportes al encargo/);
  assert.match(agents, /no se publican en el forge ni se copian al repositorio/);
  assert.doesNotMatch(agents, /los dos reportes completos, sin resumirlos/);
});

test("review_pr_lee_un_problema_cada_vez", () => {
  const text = skillText();
  const step4 = text.match(/^4\. \*\*Enseñar el resumen\*\*.*$/m)[0];
  assert.match(step4, /La tabla es la que devuelve `pr-judge`/);
  assert.match(step4, /con un solo modelo, constrúyela desde los encabezados `### Problema N` del fichero de `pr-reviewer`/);
  assert.match(step4, /`## Descartados` del fichero del juez solo si la persona los pide/);
  const step5 = text.match(/^5\. \*\*Explicar y decidir, punto por punto\.\*\*.*$/m)[0];
  assert.match(step5, /el de `pr-judge`; con un solo modelo, el de `pr-reviewer`/);
  assert.match(step5, /uno cada vez/);
  assert.ok(step5.includes("`grep -n '^### Problema' FICHERO`"), "localiza el encabezado con grep -n");
  assert.match(step5, /lee solo desde ese encabezado hasta el siguiente/);
  assert.match(step5, /Si `grep -n` no lo encuentra, lee `## Resultado` \(o `## Problemas`\) por tramos y di que el fichero no seguía la estructura/);
});

test("sin_fichero_el_reporte_vuelve_al_chat_o_el_agente_falla", () => {
  for (const name of ["pr-reviewer", "pr-second-reviewer", "pr-judge"]) {
    assert.match(agentText(name), /\*\*Si el encargo no trae `Reporte:` o no puedes escribir (el|tu) fichero:\*\* Devuelve el (reporte|resultado) completo en el chat, con las mismas secciones/, name);
  }
  assert.match(agentText("pr-judge"), /Si el fichero de un revisor falta o está vacío y el encargo no trae su reporte completo, no decidas con uno solo/);
  const agents = section(skillText(), "#### Los agentes");
  assert.match(agents, /Si un revisor devolvió su reporte completo en el chat porque no pudo escribir el fichero, ese reporte va entero en el encargo, sin resumirlo, en lugar de su ruta/);
  assert.match(agents, /si no pudo escribir su fichero, devuelve el resultado completo en el chat y se usa ese/);
  assert.match(agents, /su fichero falta o está vacío y no devolvió el reporte completo en el chat, dilo y pregunta si lo repites/);
});

// ---------- Puntos de la revisión de la PR #69 ----------

test("el log no deja ninguna línea de una clave privada", () => {
  const begin = "-----BEGIN RSA PRIVATE KEY-----";
  const end = "-----END RSA PRIVATE KEY-----";
  const body = ["MIIEowIBAAKCAQEA" + "q".repeat(48), "z".repeat(64), "abc="];
  const shown = (lines) => logExcerpt(lines.join("\n"));
  const hidden = "[línea quitada: parece un secreto]";
  assert.deepEqual(shown(["antes", begin, "Proc-Type: 4,ENCRYPTED", ...body, end, "##[error]fallo"]), ["antes", hidden, "##[error]fallo"]);
  assert.deepEqual(shown(["antes", begin, ...body]), ["antes", hidden]);
  assert.deepEqual(shown(["antes", body[0], body[1], end, "después"]), ["antes", hidden, "después"]);
  assert.deepEqual(shown([`key=${begin}\\n${body[1]}\\n${end}`, "después"]), [hidden, "después"]);
  assert.deepEqual(shown(["-----BEGIN PGP PRIVATE KEY BLOCK-----", body[1], "-----END PGP PRIVATE KEY BLOCK-----"]), [hidden]);
  const long = [begin, ...Array.from({ length: 250 }, () => body[1]), end, "##[error]fallo"];
  assert.deepEqual(shown(long), [hidden, "##[error]fallo"]);
});

test("la skill para si el commit cambió, y en simple mode solo pasa cambios de la tarea abierta", () => {
  const text = readFileSync(join(skill, "SKILL.md"), "utf8");
  assert.match(text, /diff N --sha COMMIT --files.*Con código 3.*sin lanzar los agentes/);
  assert.match(text, /Los cambios solo pasan si la pull request revisada es la de la tarea abierta/);
});

test("la revisión va en el idioma del chat", () => {
  const text = readFileSync(join(skill, "SKILL.md"), "utf8");
  assert.match(text, /\*\*Idioma del chat\*\*/);
  assert.match(text, /el idioma del chat, para el reporte/);
  for (const name of ["pr-reviewer", "pr-second-reviewer", "pr-judge"]) {
    assert.match(agentText(name), /en el idioma que pida el encargo/, name);
    assert.doesNotMatch(agentText(name), /en español llano/, name);
  }
});

test("issue-spec dice que deja fuera las advertencias", () => {
  const text = readFileSync(join(root, ".apm/skills/issue-spec/SKILL.md"), "utf8");
  assert.match(text, /deja fuera.*las advertencias de `review-pr`.*## Advertencia de revisión/);
});

const reviewFile = (data) => textFile(JSON.stringify(data));
const review = (forge, data, ...extra) => run(["review", "3", "--sha", SHA, "puntos", reviewFile(data), ...extra], { forge });
const POINT = { comments: [{ path: "src/a.js", line: 12, body: "Falta comprobar el vacío." }] };

test("GitHub: los puntos van como comentarios en la línea del código y no piden cambios sin que se pida", async () => {
  const { forge, published } = github();
  assert.match(await review(forge, { body: "Dos cosas.", ...POINT }), /1 comentarios en el código y un resumen publicados\.$/);
  assert.equal(published[0].order, "api --method");
  assert.ok(published[0].args.includes(`repos/{owner}/{repo}/pulls/3/reviews`));
  const { payload } = published[0];
  assert.equal(payload.event, "COMMENT");
  assert.equal(payload.commit_id, SHA);
  assert.deepEqual(payload.comments, [
    { path: "src/a.js", line: 12, side: "RIGHT", body: "## Puntos de la revisión\n\nFalta comprobar el vacío." },
  ]);
});

test("GitHub: con --request-changes la revisión pide cambios, solo en la pull request de otra persona", async () => {
  const other = github();
  await review(other.forge, POINT, "--request-changes");
  assert.equal(other.published[0].payload.event, "REQUEST_CHANGES");
  const own = github({ viewer: "bob" });
  await assert.rejects(review(own.forge, POINT, "--request-changes"), /otra persona/);
  await assert.rejects(
    run(["review", "3", "--sha", SHA, "advertencia", reviewFile(POINT), "--request-changes"], { forge: other.forge }),
    /solo vale con los puntos/,
  );
  assert.equal(own.published.length, 0);
});

test("review: valida el JSON, el commit y los secretos antes de publicar", async () => {
  const { forge, published } = github();
  await assert.rejects(review(forge, { comments: [{ path: "a.js", body: "x" }] }), /path, line/);
  await assert.rejects(review(forge, {}), /ni resumen ni comentarios/);
  await assert.rejects(run(["review", "3", "--sha", SHA, "puntos", textFile("no json")], { forge }), /JSON/);
  await assert.rejects(run(["review", "3", "--sha", "d".repeat(40), "puntos", reviewFile(POINT)], { forge }), (error) => error.code === 3);
  await assert.rejects(review(forge, { comments: [{ path: "a.js", line: 1, body: SECRET }] }), (error) => error.code === 4);
  assert.deepEqual(published, []);
});

test("GitLab: cada punto es un hilo con posición en la línea y el resumen es una nota", async () => {
  const { forge, written } = gitlab();
  await review(forge, { body: "Resumen.", ...POINT });
  assert.deepEqual(written.map((item) => `${item.method} ${item.path}`), ["POST merge_requests/3/discussions", "POST merge_requests/3/notes"]);
  assert.deepEqual(written[0].body.position, {
    position_type: "text", base_sha: "b".repeat(40), start_sha: "c".repeat(40), head_sha: SHA,
    old_path: "src/a.js", new_path: "src/a.js", new_line: 12,
  });
});

test("gh que no responde acaba con un error de tiempo agotado", async () => {
  const dir = mkdtempSync(join(tmpdir(), "review-pr-gh-"));
  const script = join(dir, "gh.sh");
  writeFileSync(script, "sleep 5\n");
  await assert.rejects(ghRunner({ script, timeout: 200 })(["pr", "view", "1"]), (error) => {
    assert.ok(error instanceof ReviewError);
    assert.match(error.message, /no respondió/);
    return true;
  });
});
