// Hook de reglas para Claude Code: por cada regla, entradas que pasan y entradas que se rechazan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE = join(root, "rules-guard-claude");
const SCRIPT = join(PACKAGE, ".apm/hooks/scripts/rules-guard.mjs");

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Repositorio con origin/HEAD → main y origin/staging con el `.delivery-workflow.yml` indicado. */
function makeRepo(mode, branch = "work") {
  const dir = mkdtempSync(join(tmpdir(), "rules-guard-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  if (mode) writeFileSync(join(dir, ".delivery-workflow.yml"), `mode: ${mode}\n`);
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git(dir, "update-ref", "refs/remotes/origin/staging", "HEAD");
  git(dir, "checkout", "-q", "-B", branch);
  return dir;
}

function run(input, cwd) {
  const result = spawnSync("node", [SCRIPT], { input: JSON.stringify({ cwd, ...input }), encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const out = result.stdout.trim();
  if (!out) return { denied: false, reason: null, stderr: result.stderr };
  const decision = JSON.parse(out).hookSpecificOutput;
  assert.equal(decision.hookEventName, "PreToolUse");
  assert.equal(decision.permissionDecision, "deny");
  return { denied: true, reason: decision.permissionDecisionReason, stderr: result.stderr };
}

const bash = (command, extra = {}) => ({ tool_name: "Bash", tool_input: { command }, ...extra });
const sub = (type) => ({ agent_type: type, agent_id: "a1" });

const team = makeRepo("team");
const simple = makeRepo("simple");
const noMode = makeRepo(null);
test.after(() => {
  for (const dir of [team, simple, noMode]) rmSync(dir, { recursive: true, force: true });
});

function expect(cwd, passes, fails, rule) {
  for (const input of passes) assert.equal(run(input, cwd).denied, false, `debería pasar: ${JSON.stringify(input)}`);
  for (const input of fails) {
    const r = run(input, cwd);
    assert.equal(r.denied, true, `debería rechazarse: ${JSON.stringify(input)}`);
    assert.match(r.reason, new RegExp(`^${rule} ·`), `motivo de ${rule}: ${r.reason}`);
  }
}

test("r1_force_push", () => {
  expect(
    team,
    [bash("git push origin work"), bash("git push -u origin work"), bash("git push -u -v origin work"), bash("git push origin work -- +x"), bash("git -C . push origin work"), bash("git log --oneline -n 5"), bash('git commit -m "no use git push -f"'), bash("ls")],
    [
      bash("git push -f"),
      bash("git push --force origin work"),
      bash("git push --force-with-lease origin work"),
      bash("git push --force-with-lease=work origin work"),
      bash("git push --force-if-includes origin work"),
      bash("git push origin +work"),
      bash("git push origin +HEAD:work"),
      bash("git push -fu origin work"),
      bash("git push -uf origin work"),
      bash("git push -u -f origin work"),
      bash("git push -uf"),
      bash("git -C dir push -f"),
      bash("git -c push.default=simple -C dir push -f origin work"),
      bash("git status && git push --force origin work"),
      bash("git status; git push -f"),
      bash("git fetch | git push -f"),
      bash("git fetch\ngit push -f"),
      bash('bash -c "git push -f"'),
      bash("GIT_TERMINAL_PROMPT=0 git push -f"),
    ],
    "R1",
  );
  assert.match(run(bash("git push -f"), team).reason, /launch-push/);
});

test("r2_sin_saltarse_los_hooks", () => {
  expect(
    team,
    [bash('git commit -m "x"'), bash("git log -n 3"), bash("git commit -m 'use --no-verify'"), bash("git push origin work")],
    [
      bash('git commit --no-verify -m "x"'),
      bash("git push --no-verify"),
      bash("git rebase --no-verify main"),
      bash('git commit -n -m "x"'),
      bash('git commit -nm "x"'),
      bash('git -C dir commit -n -m "x"'),
      bash('git add a && git commit --no-verify -m "x"'),
    ],
    "R2",
  );
  assert.match(run(bash("git commit -n"), team).reason, /no se saltan/);
});

test("r3_solo_ficheros_nombrados", () => {
  expect(
    team,
    [bash("git add a.txt b.txt"), bash("git add src/app.mjs"), bash("git add -u a.txt"), bash("git add -p a.txt"), bash("git commit -ma"), bash("git commit -m a -- -a"), bash("git commit -m x -- a.txt"), bash('git commit -m "x"'), bash("git commit --amend --no-edit"), bash("git status --short")],
    [
      bash("git add -A"),
      bash("git add --all"),
      bash("git add ."),
      bash("git add ./"),
      bash("git add :/"),
      bash("git add -- ."),
      bash("git add -f -A"),
      bash("git add -uA"),
      bash("git add -u -A"),
      bash("git add -nA"),
      bash("git add :/."),
      bash("git add ':(top)'"),
      bash("git add *"),
      bash("git commit -a"),
      bash("git commit -qam x"),
      bash("git -C dir add ."),
      bash('git commit -a -m "x"'),
      bash('git commit -am "x"'),
      bash('git commit --all -m "x"'),
      bash('git add a.txt && git commit -am "x"'),
    ],
    "R3",
  );
  assert.match(run(bash("git add -A"), team).reason, /commit-changes/);
});

test("r4_el_merge_lo_hace_la_persona", () => {
  const merges = [bash("gh pr merge 12"), bash("gh pr merge 12 --squash"), bash("glab mr merge 3"), bash('bash ".apm/skills/x/scripts/gh.sh" pr merge 12'), bash("./gh.sh pr merge 12"), bash("gh pr view 12 && gh pr merge 12")];
  const okAlways = [bash("gh pr view 12"), bash("gh pr create --draft"), bash("glab mr view 3"), bash("git push origin work"), bash("git push -u origin work"), bash("git push"), bash("git fetch origin main")];
  for (const cwd of [team, simple]) expect(cwd, okAlways, [...merges, bash("git push origin main"), bash("git push origin HEAD:main"), bash("git push origin work:main"), bash("git push origin refs/heads/main"), bash("git -C . push origin main")], "R4");

  // staging: se bloquea en team y pasa en simple.
  const toStaging = [bash("git push origin staging"), bash("git push origin HEAD:staging"), bash("git push origin work:staging")];
  expect(team, [], toStaging, "R4");
  expect(simple, toStaging, [], "R4");
  // Sin .delivery-workflow.yml el modo es team.
  expect(noMode, [], toStaging, "R4");

  // --all y --mirror: todas las ramas, también la por defecto y, en team, staging.
  const everything = [bash("git push --all"), bash("git push --all origin"), bash("git push --mirror"), bash("git push --mirror origin"), bash("git push origin --all")];
  for (const cwd of [team, noMode]) expect(cwd, [], everything, "R4");
  expect(simple, [], everything, "R4");
  expect(simple, [bash("git push origin refs/heads/work")], [bash("git push origin refs/heads/main")], "R4");
  expect(team, [], [bash("git push origin refs/heads/staging"), bash("git push origin HEAD:refs/heads/staging")], "R4");

  // Las opciones con valor no cuentan como refspec.
  const withValue = [bash("git push -o staging origin work"), bash("git push origin -o staging work"), bash("git push --push-option=main origin work"), bash("git push --push-option main origin work"), bash("git push --repo origin work")];
  for (const cwd of [team, simple]) expect(cwd, withValue, [bash("git push -o ci.skip origin main")], "R4");

  // Sin refspec, cuenta la rama actual.
  const onStaging = makeRepo("team", "staging");
  const onMain = makeRepo("simple", "main");
  try {
    expect(onStaging, [], [bash("git push"), bash("git push origin")], "R4");
    expect(onMain, [], [bash("git push"), bash("git push origin")], "R4");
  } finally {
    rmSync(onStaging, { recursive: true, force: true });
    rmSync(onMain, { recursive: true, force: true });
  }
  const simpleStaging = makeRepo("simple", "staging");
  try {
    expect(simpleStaging, [bash("git push"), bash("git push origin staging")], [], "R4");
  } finally {
    rmSync(simpleStaging, { recursive: true, force: true });
  }
  assert.match(run(bash("gh pr merge 1"), team).reason, /launch-push/);
});

test("r5_el_env_no_se_lee_ni_se_sube", () => {
  const read = (file_path) => ({ tool_name: "Read", tool_input: { file_path } });
  const edit = (file_path) => ({ tool_name: "Edit", tool_input: { file_path, old_string: "a", new_string: "b" } });
  const write = (file_path) => ({ tool_name: "Write", tool_input: { file_path, content: "x" } });
  expect(
    team,
    [
      read("/p/.env.example"),
      read("/p/.env.sample"),
      read("/p/.env.template"),
      read("/p/config/.env.local.example"),
      read("/p/README.md"),
      edit("/p/.env.example"),
      write("/p/.environment"),
      bash("cat .env.example"),
      bash("grep KEY .env.sample"),
      bash("git add .env.example"),
      bash("ls -la"),
      bash("ls environment"),
    ],
    [
      read("/p/.env"),
      read(".env"),
      read("/p/sub/dir/.env"),
      edit("/p/.env"),
      write("/p/apps/web/.env"),
      bash("cat .env"),
      bash("head -n 3 .env"),
      bash("tail -f ./.env"),
      bash("less sub/.env"),
      bash("grep TOKEN .env"),
      bash("grep -rn KEY /p/.env"),
      bash("source .env"),
      bash(". ./.env"),
      bash("git add .env"),
      bash("git add -f .env"),
      bash("git add a.txt .env"),
      bash("git -C dir add .env"),
      bash("ls && cat .env"),
      bash("cat .env | head"),
    ],
    "R5",
  );
  assert.match(run(read("/p/.env"), team).reason, /nunca el valor/);
});

test("r6_el_orquestador_no_espera_con_ordenes_vacias", () => {
  expect(
    team,
    [
      bash("sleep 30", sub("code-tester")),
      bash("true", sub("code-developer")),
      bash("echo hola", sub("concept-developer")),
      bash("echo esperando"),
      bash("echo 'waiting for the agent'"),
      bash("sleep 5 && echo ok"),
      bash("sleep 5 && gh pr view 1"),
      bash("echo hi > out.txt"),
      bash("echo hi | tee out.txt"),
      bash("git status"),
      bash("ls"),
      bash("sleep 5; node script.mjs"),
      bash('echo "sleep" && git fetch'),
    ],
    [bash("sleep 30"), bash("sleep 1.5"), bash("true"), bash(":"), bash("true; sleep 2"), bash("sleep 5 && sleep 5"), bash("/bin/sleep 3")],
    "R6",
  );
  assert.match(run(bash("sleep 3"), team).reason, /aviso del subagente/);
});

const BLOCK = "Issue: 384\nHuella: 1a2b3c\nRonda: 1\nTask: TASK-01";
const agent = (subagent_type, prompt, tool_name = "Agent") => ({ tool_name, tool_input: { subagent_type, prompt, description: "d" } });

test("r7_el_encargo_lleva_el_bloque_fijo", () => {
  const withReport = `${BLOCK}\nReporte: /tmp/delivery-384-r1-2.1/code-developer.md\nHaz la task.`;
  expect(
    team,
    [
      agent("code-developer", withReport),
      agent("code-tester", withReport),
      agent("concept-developer", `Issue: 384\nHuella: abc\nRonda: 0\nTask: TASK-02 TASK-03\nReporte: /tmp/x.md`),
      agent("concept-tester", `Issue: 384\nHuella: abc\nRonda: cierre\nTask: -\nReporte: /tmp/x.md`),
      agent("code-developer", "Issue: 384\nHuella: ab\nRonda: 7\nTask: TASK-01\nReporte: /tmp/x.md"),
      agent("legal-advisor", `${BLOCK}\nConsulta legal.`),
      agent("legal-advisor", "Issue: 1\nHuella: ff\nRonda: cierre\nTask: -\nSin reporte"),
      agent("code-developer", `\n${withReport}`),
      agent("code-tester", `${BLOCK}\nReporte: /tmp/x.md\nHaz la task.`),
      agent("legal-advisor", `${BLOCK}\nReporte:\nConsulta.`),
      agent("code-developer", withReport, "Task"),
      agent("delivery-workflow:code-developer", withReport),
      agent("Explore", "busca algo"),
      agent("general-purpose", "sin bloque"),
      agent("pr-reviewer", "sin bloque"),
    ],
    [
      agent("code-developer", "Implementa la task."),
      agent("code-developer", `${BLOCK}\nHaz la task.`),
      agent("code-tester", `${BLOCK}\nHaz la task.`),
      agent("concept-developer", `${BLOCK}\nHaz la task.`),
      agent("concept-tester", `${BLOCK}\nHaz la task.`),
      agent("code-developer", "Huella: ab\nRonda: 1\nTask: TASK-01\nReporte: /tmp/x.md"),
      agent("code-developer", "Issue: 384\nRonda: 1\nTask: TASK-01\nReporte: /tmp/x.md"),
      agent("code-developer", "Issue: 384\nHuella: ab\nTask: TASK-01\nReporte: /tmp/x.md"),
      agent("code-developer", "Issue: 384\nHuella: ab\nRonda: 1\nReporte: /tmp/x.md"),
      agent("code-developer", "Issue: 384\nHuella: ZZ\nRonda: 1\nTask: TASK-01\nReporte: /tmp/x.md"),
      agent("code-developer", "Issue: 384\nHuella: ab\nRonda: 8\nTask: TASK-01\nReporte: /tmp/x.md"),
      agent("code-developer", "Issue: 384\nHuella: ab\nRonda: 10\nTask: TASK-01\nReporte: /tmp/x.md"),
      agent("code-developer", "Issue: 384\nHuella: ab\nRonda: 1\nTask: TASK-1\nReporte: /tmp/x.md"),
      agent("code-developer", `Antes de nada, lee esto.\n${withReport}`),
      agent("legal-advisor", "Resuelve esta consulta legal."),
      agent("legal-advisor", "Issue: 384\nHuella: ab\nRonda: 1\nReporte: /tmp/x.md"),
      agent("code-tester", "sin bloque", "Task"),
      agent("code-developer", `${BLOCK}\nReporte:\nHaz la task.`),
      agent("code-tester", `${BLOCK}\nReporte:   \nHaz la task.`),
      agent("concept-developer", `${BLOCK}\nReporte:\n/tmp/x.md`),
    ],
    "R7",
  );
  const missing = run(agent("code-developer", "Issue: 384\nRonda: 1\nTask: TASK-01\nReporte: /tmp/x.md"), team).reason;
  assert.match(missing, /`Huella:`/);
  assert.match(missing, /Formato del encargo/);
  assert.match(run(agent("code-tester", `${BLOCK}\nHaz.`), team).reason, /`Reporte: <ruta>`/);
});

test("r8_code_developer_no_toca_la_documentacion", () => {
  const edit = (file_path, extra) => ({ tool_name: "Edit", tool_input: { file_path, old_string: "a", new_string: "b" }, ...extra });
  const write = (file_path, extra) => ({ tool_name: "Write", tool_input: { file_path, content: "x" }, ...extra });
  const at = (file) => join(team, file);
  const dev = sub("code-developer");
  expect(
    team,
    [
      // El mismo cambio en el chat principal pasa.
      edit(at("README.md")),
      write(at("docs/ARCHITECTURE.md")),
      edit(at("AGENTS.md")),
      edit(at("CLAUDE.md")),
      // code-developer en código, tests y ficheros que solo se llaman parecido.
      edit(at("src/app.mjs"), dev),
      write(at("tests/app.test.mjs"), dev),
      edit(at("src/docs/helper.mjs"), dev),
      edit(at("pkg/README.md"), dev),
      edit(at("pkg/docs/x.md"), dev),
      write(at("sub/AGENTS.md"), dev),
      edit(at("README.md.bak"), dev),
      edit(at("docs.md"), dev),
      edit("/otro/proyecto/README.md", dev),
      // Otros agentes sí pueden.
      edit(at("README.md"), sub("concept-developer")),
      write(at("docs/spec.md"), sub("concept-developer")),
      edit(at("README.md"), sub("code-tester")),
      // Leer no es editar.
      { tool_name: "Read", tool_input: { file_path: at("README.md") }, ...dev },
    ],
    [
      edit(at("README.md"), dev),
      edit(at("AGENTS.md"), dev),
      edit(at("CLAUDE.md"), dev),
      write(at("docs/ARCHITECTURE.md"), dev),
      write(at("docs/sub/dir/nuevo.md"), dev),
      edit("README.md", dev),
      edit("./docs/security.md", dev),
      edit(at("docs/../README.md"), dev),
      edit(at("README.md"), sub("delivery-workflow:code-developer")),
      { tool_name: "MultiEdit", tool_input: { file_path: at("docs/x.md"), edits: [] }, ...dev },
    ],
    "R8",
  );
  assert.match(run(edit(at("README.md"), dev), team).reason, /concept-developer/);
});

test("el_hook_deja_pasar_si_falla_por_un_error_propio", () => {
  for (const input of ["no es json", "", "{"]) {
    const r = spawnSync("node", [SCRIPT], { input, encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
    if (input) assert.match(r.stderr, /rules-guard/);
  }
  // Una llamada sin tool_input ni cwd tampoco rompe nada.
  const r = spawnSync("node", [SCRIPT], { input: JSON.stringify({ tool_name: "Bash" }), encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  // Una regla que lanza se ignora, se avisa por stderr y las demás siguen.
  const dir = mkdtempSync(join(tmpdir(), "rules-guard-broken-"));
  try {
    const copy = join(dir, "scripts");
    mkdirSync(join(copy, "rules"), { recursive: true });
    mkdirSync(join(copy, "lib"), { recursive: true });
    for (const f of ["rules-guard.mjs", "lib/shell.mjs"]) writeFileSync(join(copy, f), readFileSync(join(PACKAGE, ".apm/hooks/scripts", f)));
    writeFileSync(join(copy, "rules/boom.mjs"), 'export const id = "X"; export const check = () => { throw new Error("boom"); };\n');
    writeFileSync(join(copy, "rules/deny.mjs"), 'export const id = "Y"; export const check = () => "R9 · prueba";\n');
    const driver = join(dir, "driver.mjs");
    writeFileSync(
      driver,
      `import { evaluate } from "${join(copy, "rules-guard.mjs").replaceAll("\\", "/")}";\nconst errors = [];\nconst reason = await evaluate({ tool_name: "Bash", tool_input: { command: "ls" } }, ["boom.mjs", "deny.mjs"], (m) => errors.push(m));\nconsole.log(JSON.stringify({ reason, errors: errors.length }));\n`,
    );
    const out = JSON.parse(execFileSync("node", [driver], { encoding: "utf8" }));
    assert.deepEqual(out, { reason: "R9 · prueba", errors: 1 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("el_paquete_registra_el_hook_pre_tool_use_de_claude", async () => {
  const manifest = readFileSync(join(root, "apm.yml"), "utf8");
  assert.match(manifest, /^ {4}- \.\/rules-guard-claude$/m);
  assert.match(readFileSync(join(PACKAGE, "apm.yml"), "utf8"), /^targets: \[claude\]$/m);

  const hooks = JSON.parse(readFileSync(join(PACKAGE, ".apm/hooks/rules-guard.json"), "utf8")).hooks;
  assert.deepEqual(Object.keys(hooks), ["PreToolUse"]);
  const [entry] = hooks.PreToolUse;
  for (const tool of ["Bash", "Read", "Grep", "Edit", "Write", "Agent", "Task"]) assert.ok(entry.matcher.split("|").includes(tool), `el matcher cubre ${tool}`);
  assert.equal(entry.hooks[0].command, "node ./scripts/rules-guard.mjs");

  // Una sola copia del script, una regla por fichero y todas en la lista.
  const text = readFileSync(SCRIPT, "utf8");
  const listed = [...text.matchAll(/^ {2}"(r[1-8]-[a-z-]+\.mjs)",$/gm)].map((m) => m[1]);
  assert.equal(listed.length, 8);
  for (const file of listed) assert.ok(existsSync(join(PACKAGE, ".apm/hooks/scripts/rules", file)), file);
  // La fuente es única; las demás copias las genera sync-rules-guard.mjs (COPIES) y las comprueba su test.
  const { SOURCE, COPIES } = await import("../.github/scripts/sync-rules-guard.mjs");
  const tracked = execFileSync("git", ["ls-files", "--", "*/rules-guard.mjs"], { cwd: root, encoding: "utf8" }).trim().split("\n").sort();
  assert.deepEqual(tracked, [SOURCE, ...COPIES].map((dir) => `${dir}/rules-guard.mjs`).sort());
});

test("los_comandos_se_leen_enteros", () => {
  expect(
    team,
    [
      bash("cat <<EOF\ngit push -f\nEOF"),
      bash("cat <<'EOF' > nota.txt\ngit add -A\ngit commit -am x\nEOF"),
      bash("cat <<-EOF\n\tgit push --force\n\tEOF"),
      bash('echo "git push -f" > nota.txt'),
      bash('git commit -m "git push -f"'),
      bash("(cd x; git status)"),
      bash('bash -c "git status"'),
    ],
    [],
    "R1",
  );
  expect(team, [], [bash("ls && git push -f"), bash("FOO=1 git push --force"), bash('bash -c "git push -f"'), bash('sh -c "ls && git push -f"'), bash("env FOO=1 git push -f"), bash("sudo git push -f"), bash("time git push -f"), bash("git push origin work &\ngit push -f")], "R1");
  expect(team, [], [bash('bash -c "git add -A"'), bash('zsh -c "git add -A"'), bash("(cd x; git commit -am y)"), bash("ls | (git add .)")], "R3");
  // El cuerpo de un heredoc no cuenta, pero lo que viene después sí.
  expect(team, [], [bash("cat <<EOF\nhola\nEOF\ngit push -f")], "R1");
  // Anidado: bash -c dentro de bash -c.
  expect(team, [], [bash(`bash -c 'bash -c "git push -f"'`)], "R1");
  // Grupos entre llaves (RF-12): `{` y `}` abren y cierran solo como palabra sola en posición de orden.
  expect(team, [], [bash("true && { git add -A; }"), bash("{ git add .; }"), bash("ls && {\n git add -A\n}"), bash("{ ls; } && git add -A")], "R3");
  expect(team, [], [bash("true && { git push -f; }"), bash("{ ls; git push --force; }")], "R1");
  // CB-12: `${VAR}`, `stash@{0}` y `{a,b}` no parten la orden.
  expect(team, [bash("ls ${HOME}"), bash("git stash show stash@{0}"), bash("ls {a,b}"), bash("git add {a,b}.txt"), bash("git push origin work")], [bash("git push -f origin ${HOME}")], "R1");
  expect(team, [], [bash("git add -A stash@{0}")], "R3");
});

test("las_llamadas_del_ciclo_pasan", () => {
  const BASE = ".apm/skills";
  const calls = [
    bash(`bash ${BASE}/launch-push/scripts/launch-push.sh`),
    bash(`bash "${BASE}/commit-changes/scripts/commit-changes.sh" feat "x" a.txt b.mjs`),
    bash(`bash ${BASE}/commit-changes/scripts/commit-changes.sh fix "y" src/a.mjs`),
    bash(`node ${BASE}/issue-spec/scripts/issue-spec.mjs read 1`),
    bash(`node "${BASE}/issue-spec/scripts/issue-spec.mjs" comment 384 /tmp/reporte.md`),
    bash("node --test tests/*.mjs"),
    bash("git status --short && git diff --stat"),
    bash("git log --oneline -n 5"),
    bash("gh pr view 1 --json state"),
    bash("git push origin 384-feat-algo", sub("code-developer")),
    { tool_name: "Read", tool_input: { file_path: join(team, "src/a.mjs") } },
    { tool_name: "Edit", tool_input: { file_path: join(team, "src/a.mjs"), old_string: "a", new_string: "b" }, ...sub("code-developer") },
    agent("code-developer", `${BLOCK}\nReporte: /tmp/delivery-384-r1/code-developer.md\nHaz la task.`),
  ];
  for (const cwd of [team, simple, noMode]) {
    for (const input of calls) {
      const r = run(input, cwd);
      assert.equal(r.denied, false, `debería pasar: ${JSON.stringify(input)}`);
      assert.equal(r.reason, null);
    }
  }
  // El hook no escribe nada en stdout con esas llamadas.
  for (const input of calls) {
    const r = spawnSync("node", [SCRIPT], { input: JSON.stringify({ cwd: team, ...input }), encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  }
});

test("el_modo_sin_fichero_valido_es_team", () => {
  // CB-02: sin origin/staging, sin fichero o con un fichero que no cumple la regla de una sola línea, el modo es team.
  const toStaging = [bash("git push origin staging")];
  const invalid = ["mode: simple\nmode: team\n", "mode: other\n", "modo: simple\n", "mode: simple\nextra: 1\n", "mode:\n"];
  for (const content of invalid) {
    const dir = makeRepo(null);
    try {
      writeFileSync(join(dir, ".delivery-workflow.yml"), content);
      git(dir, "add", ".delivery-workflow.yml");
      git(dir, "commit", "-q", "-m", "mode");
      git(dir, "update-ref", "refs/remotes/origin/staging", "HEAD");
      expect(dir, [], toStaging, "R4");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // Sin origin/staging.
  const noStaging = makeRepo("simple");
  try {
    git(noStaging, "update-ref", "-d", "refs/remotes/origin/staging");
    expect(noStaging, [], toStaging, "R4");
  } finally {
    rmSync(noStaging, { recursive: true, force: true });
  }
  // Un fichero válido con comillas y comentario cuenta como simple.
  const quoted = makeRepo(null);
  try {
    writeFileSync(join(quoted, ".delivery-workflow.yml"), '# modo\nmode: "simple"  # solo\n');
    git(quoted, "add", ".delivery-workflow.yml");
    git(quoted, "commit", "-q", "-m", "mode");
    git(quoted, "update-ref", "refs/remotes/origin/staging", "HEAD");
    expect(quoted, toStaging, [], "R4");
  } finally {
    rmSync(quoted, { recursive: true, force: true });
  }
});

test("r4_origin_head_y_rama_por_defecto", () => {
  // Sin origin/HEAD, la rama por defecto sale de origin/main u origin/master.
  const master = makeRepo("simple");
  try {
    git(master, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    git(master, "update-ref", "-d", "refs/remotes/origin/main");
    git(master, "update-ref", "refs/remotes/origin/master", "HEAD");
    expect(master, [bash("git push origin work")], [bash("git push origin master")], "R4");
  } finally {
    rmSync(master, { recursive: true, force: true });
  }
  const trunk = makeRepo("simple");
  try {
    git(trunk, "update-ref", "refs/remotes/origin/trunk", "HEAD");
    git(trunk, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    expect(trunk, [bash("git push origin work"), bash("git push origin main")], [bash("git push origin trunk"), bash("git push origin HEAD:trunk")], "R4");
  } finally {
    rmSync(trunk, { recursive: true, force: true });
  }
});

test("r8_la_ruta_se_compara_por_su_ruta_real", () => {
  // CB-04: un enlace simbólico al repositorio se resuelve, también si el fichero aún no existe.
  const link = join(mkdtempSync(join(tmpdir(), "rules-guard-link-")), "repo-link");
  symlinkSync(team, link);
  const dev = sub("code-developer");
  try {
    const edit = (file_path, extra) => ({ tool_name: "Edit", tool_input: { file_path, old_string: "a", new_string: "b" }, ...extra });
    expect(team, [edit(join(link, "src/nuevo.mjs"), dev)], [edit(join(link, "README.md"), dev), edit(join(link, "docs/nuevo-que-no-existe.md"), dev), { tool_name: "Write", tool_input: { file_path: join(link, "docs/a/b/c.md"), content: "x" }, ...dev }], "R8");
    // El cwd también puede llegar por el enlace.
    expect(link, [], [edit(join(team, "README.md"), dev), edit("README.md", dev)], "R8");
  } finally {
    rmSync(dirname(link), { recursive: true, force: true });
  }
  // CB-05: fuera del repositorio no cuenta.
  const outside = mkdtempSync(join(tmpdir(), "rules-guard-outside-"));
  try {
    const edit = { tool_name: "Edit", tool_input: { file_path: join(outside, "README.md"), old_string: "a", new_string: "b" }, ...dev };
    expect(team, [edit, { ...edit, tool_input: { ...edit.tool_input, file_path: join(outside, "docs/x.md") } }], [], "R8");
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test("r6_y_r8_con_agent_type_en_el_chat_principal", () => {
  // CB-09: con agent_type, R6 no mira y R8 trata la sesión como ese agente.
  expect(team, [bash("sleep 30", sub("code-developer"))], [bash("sleep 30")], "R6");
  expect(team, [{ tool_name: "Edit", tool_input: { file_path: join(team, "README.md"), old_string: "a", new_string: "b" } }], [{ tool_name: "Edit", tool_input: { file_path: join(team, "README.md"), old_string: "a", new_string: "b" }, agent_type: "code-developer" }], "R8");
});

test("el_orden_de_las_reglas_decide_el_motivo", () => {
  // RF-02: con varias reglas rotas, gana la primera en el orden R1-R8.
  assert.match(run(bash("git push -f --no-verify origin main"), team).reason, /^R1 ·/);
  assert.match(run(bash("git commit -am x --no-verify"), team).reason, /^R2 ·/);
  assert.match(run(bash("git add -A .env"), team).reason, /^R3 ·/);
  assert.match(run(bash("git push origin main && cat .env"), team).reason, /^R4 ·/);
});

test("las_opciones_tras_dos_guiones_no_se_leen_como_opcion", () => {
  // CB-08.
  expect(team, [bash("git push origin work -- -f"), bash("git commit -m x -- -a"), bash("git push -- origin work")], [bash("git push -f -- origin work")], "R1");
});

test("el_script_no_usa_la_red_ni_deja_estado", () => {
  // RNF-02 y RNF-04: el script solo lee refs locales y no guarda estado.
  const dir = join(PACKAGE, ".apm/hooks/scripts");
  const files = [join(dir, "rules-guard.mjs"), join(dir, "lib/shell.mjs"), join(dir, "lib/git-context.mjs"), ...readdirSync(join(dir, "rules")).map((f) => join(dir, "rules", f))];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /["'`]fetch["'`]|node:https?|node:net|\bfetch\(|writeFileSync|appendFileSync/, file);
  }
  assert.match(readFileSync(join(dir, "lib/git-context.mjs"), "utf8"), /timeout:\s*5000|timeout:\s*5_000/);
});

const hasApm = spawnSync("apm", ["--version"], { encoding: "utf8" }).status === 0;

test("apm_install_deja_el_hook_en_claude", { skip: hasApm ? false : "apm no está instalado" }, () => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "rules-guard-apm-")));
  try {
    const target = join(work, "proj");
    mkdirSync(target);
    mkdirSync(join(work, "home"));
    cpSync(PACKAGE, join(work, "rules-guard-claude"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: target });
    writeFileSync(join(target, "apm.yml"), 'name: proj\nversion: "0.0.0"\ndescription: prueba\ntargets: [claude]\ndependencies:\n  apm:\n    - ../rules-guard-claude\n');
    const env = { ...process.env, HOME: join(work, "home") };
    execFileSync("apm", ["install", "--target", "claude"], { cwd: target, stdio: "pipe", env });

    const settings = JSON.parse(readFileSync(join(target, ".claude/settings.json"), "utf8"));
    const [entry] = settings.hooks.PreToolUse;
    for (const tool of ["Bash", "Read", "Grep", "Edit", "MultiEdit", "Write", "Agent", "Task"]) assert.ok(entry.matcher.split("|").includes(tool), `el matcher cubre ${tool}`);
    const installed = join(target, ".claude/hooks/rules-guard-claude/scripts");
    assert.ok(existsSync(join(installed, "rules-guard.mjs")));
    assert.ok(existsSync(join(installed, "lib/shell.mjs")));
    assert.ok(existsSync(join(installed, "rules/r1-force-push.mjs")));
    assert.match(JSON.stringify(settings.hooks.PreToolUse), /\.claude\/hooks\/rules-guard-claude\/scripts\/rules-guard\.mjs/);

    const result = spawnSync("node", [join(installed, "rules-guard.mjs")], { input: JSON.stringify({ cwd: target, tool_name: "Bash", tool_input: { command: "git push -f" } }), encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const decision = JSON.parse(result.stdout).hookSpecificOutput;
    assert.equal(decision.permissionDecision, "deny");
    assert.match(decision.permissionDecisionReason, /^R1 ·/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("el_hook_corre_si_se_lanza_por_una_ruta_con_enlace_simbolico", () => {
  // Claude Code lanza `${CLAUDE_PROJECT_DIR}/.claude/hooks/…`: si el proyecto cuelga de un enlace (/var → /private/var),
  // el script debe seguir rechazando. Si no corre, el hook deja pasar todo sin avisar.
  const real = realpathSync(mkdtempSync(join(tmpdir(), "rules-guard-ln-")));
  const link = join(real, "via-enlace");
  try {
    symlinkSync(join(PACKAGE, ".apm/hooks/scripts"), link);
    const r = spawnSync("node", [join(link, "rules-guard.mjs")], { input: JSON.stringify({ cwd: real, tool_name: "Bash", tool_input: { command: "git push -f" } }), encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(JSON.parse(r.stdout || "{}").hookSpecificOutput?.permissionDecisionReason ?? "", /^R1 ·/);
  } finally {
    rmSync(real, { recursive: true, force: true });
  }
});

test("r2_core_hookspath_en_c_apaga_los_hooks", () => {
  expect(
    team,
    [
      bash('git -c user.name=x commit -m "x"'),
      bash('git -c core.editor=vim commit -m "x"'),
      bash("git -c push.default=simple push origin work"),
      bash("git config --get core.hooksPath"),
      bash("git log --oneline"),
    ],
    [
      bash('git -c core.hooksPath=/dev/null commit -m "x"'),
      bash("git -c core.hooksPath=/dev/null push origin work"),
      bash("git -c core.hookspath=/dev/null status"),
      bash("git -c core.hooksPath= commit --allow-empty -m x"),
      bash("git -c user.name=x -c core.hooksPath=/tmp/h commit -m x"),
      bash("git -C dir -c core.hooksPath=/dev/null commit -m x"),
      bash("git status && git -c core.hooksPath=/dev/null commit -m x"),
      bash('bash -c "git -c core.hooksPath=/dev/null commit -m x"'),
    ],
    "R2",
  );
  assert.match(run(bash("git -c core.hooksPath=/dev/null commit -m x"), team).reason, /arregla lo que fallan/);
});

test("r4_gh_api_y_glab_api_hacia_el_merge", () => {
  const passes = [
    bash("gh api repos/o/r/pulls/5"),
    bash("gh api repos/o/r/pulls/5/comments"),
    bash("gh api repos/o/r/pulls/5/merge-base"),
    bash("gh api repos/o/r/issues/5/comments"),
    bash("gh api user"),
    bash("glab api projects/1/merge_requests/3"),
    bash("glab api projects/1/merge_requests/3/notes"),
    bash('bash ".apm/skills/x/scripts/gh.sh" api user --jq .login'),
  ];
  const fails = [
    bash("gh api repos/o/r/pulls/5/merge -X PUT"),
    bash("gh api -X PUT repos/o/r/pulls/5/merge -f merge_method=squash"),
    bash("gh api /repos/o/r/pulls/5/merge --method PUT"),
    bash("gh api repos/o/r/pulls/5/merge/"),
    bash("gh.sh api repos/o/r/pulls/12/merge -X PUT"),
    bash('bash ".apm/skills/x/scripts/gh.sh" api repos/o/r/pulls/12/merge -X PUT'),
    bash("glab api projects/1/merge_requests/3/merge -X PUT"),
    bash('glab api "projects/group%2Frepo/merge_requests/3/merge?squash=true" -X PUT'),
    bash("gh pr view 5 && gh api repos/o/r/pulls/5/merge -X PUT"),
  ];
  for (const cwd of [team, simple]) expect(cwd, passes, fails, "R4");
  assert.match(run(bash("gh api repos/o/r/pulls/5/merge -X PUT"), team).reason, /launch-push/);
});

test("r5_grep_y_mas_lectores_del_env", () => {
  const grep = (path, extra = {}) => ({ tool_name: "Grep", tool_input: { pattern: "KEY", path }, ...extra });
  expect(
    team,
    [
      grep("/p/.env.example"),
      grep("/p/src"),
      { tool_name: "Grep", tool_input: { pattern: "KEY" } },
      bash("sed -n 1p .env.example"),
      bash("awk '{print $1}' README.md"),
      bash("cut -d= -f1 .env.sample"),
      bash("sort a.txt"),
      bash("diff a.txt b.txt"),
      bash("cp .env.example .env.local"),
      bash("mv a.txt b.txt"),
      bash("scp a.txt host:/tmp"),
      bash("base64 a.txt"),
    ],
    [
      grep("/p/.env"),
      grep(".env"),
      grep("/p/sub/dir/.env", sub("code-developer")),
      bash("sed -n 1p .env"),
      bash("awk '{print $1}' .env"),
      bash("cut -d= -f2 .env"),
      bash("sort .env"),
      bash("nl .env"),
      bash("tac .env"),
      bash("xxd .env"),
      bash("od -c .env"),
      bash("strings .env"),
      bash("base64 .env"),
      bash("diff .env .env.example"),
      bash("cp .env /tmp/x"),
      bash("mv sub/.env /tmp/x"),
      bash("scp .env host:/tmp"),
      bash("ls && sed 's/a/b/' ./.env"),
    ],
    "R5",
  );
  assert.match(run(grep("/p/.env"), team).reason, /nunca el valor/);
});

test("r6_solo_sleep_y_true_o_dos_puntos_solos", () => {
  expect(
    team,
    [
      bash("echo hola"),
      bash("echo esperando al subagente"),
      bash("echo hi && echo ho"),
      bash("sleep 30 && echo listo"),
      bash("true && git status"),
      bash("true --version"),
      bash(": nota"),
      bash("sleep 30", sub("code-tester")),
    ],
    [bash("sleep 30"), bash("sleep 1.5"), bash("true"), bash(":"), bash("sleep 5; sleep 5"), bash("true && sleep 3"), bash("/bin/sleep 2")],
    "R6",
  );
  assert.match(run(bash("sleep 3"), team).reason, /aviso del subagente/);
  assert.doesNotMatch(run(bash("sleep 3"), team).reason, /echo/);
});
