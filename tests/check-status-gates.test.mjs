// Compuertas de Validación: check-status las informa solo con --gates (ronda 2, TASK-04).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHECK = join(root, ".apm/skills/check-status/scripts/check-status.sh");
const WORKFLOW = join(root, ".apm/skills/delivery-workflow/SKILL.md");
const GATES = join(root, ".apm/skills/delivery-workflow/references/gates.md");

// Repositorio git temporal sin constitución ni AGENTS.md: no toca la red ni el .env del checkout.
function emptyRepo() {
  const dir = mkdtempSync(join(tmpdir(), "check-status-gates-"));
  execFileSync("git", ["init", "-q", "-b", "1-feat-gates", dir]);
  execFileSync("git", ["-C", dir, "remote", "add", "origin", "git@github.com:ejemplo/repo.git"]);
  return dir;
}

function status(dir, args = []) {
  return spawnSync(CHECK, args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, GITHUB_TOKEN: "", GH_TOKEN: "", GIT_WORKFLOW_TOOL: "claude" },
  });
}

const gateLines = (stdout) => stdout.split(/\r?\n/).filter((line) => /^(Constitución|Documentación):/.test(line));

test("sin_argumentos_no_escribe_las_compuertas", () => {
  const run = status(emptyRepo());
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(gateLines(run.stdout), []);
  assert.doesNotMatch(run.stdout, /^Constitución:/m);
  assert.doesNotMatch(run.stdout, /^Documentación:/m);
});

test("con_gates_escribe_las_compuertas_en_su_sitio", () => {
  const run = status(emptyRepo(), ["--gates"]);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(run.stdout.includes("Constitución: ausente (falta docs/CONSTITUTION.md; falta AGENTS.md)."), run.stdout);
  assert.ok(run.stdout.includes("Documentación: al día."), run.stdout);
  const lines = run.stdout.split(/\r?\n/);
  const reglas = lines.findIndex((line) => line.startsWith("Reglas:"));
  const constitucion = lines.findIndex((line) => line.startsWith("Constitución:"));
  const documentacion = lines.findIndex((line) => line.startsWith("Documentación:"));
  const modelos = lines.findIndex((line) => line.startsWith("Modelos:"));
  assert.ok(reglas !== -1 && constitucion === reglas + 1, "Constitución: tras Reglas:");
  assert.equal(documentacion, constitucion + 1, "Documentación: justo después de Constitución:");
  assert.ok(modelos > documentacion, "Modelos: después de las compuertas");
});

test("argumento_desconocido_sale_con_codigo_2", () => {
  const run = status(emptyRepo(), ["--otra-cosa"]);
  assert.equal(run.status, 2);
  assert.equal(run.stdout, "");
  assert.match(run.stderr, /Argumento no válido: --otra-cosa/);
});

test("gates_repetido_se_acepta", () => {
  const dir = emptyRepo();
  const once = status(dir, ["--gates"]);
  const twice = status(dir, ["--gates", "--gates"]);
  assert.equal(twice.status, 0, twice.stderr);
  assert.deepEqual(gateLines(twice.stdout), gateLines(once.stdout));
  assert.equal(gateLines(twice.stdout).length, 2);
});

test("validacion_pasa_gates_al_empezar_la_tarea", () => {
  const skill = readFileSync(WORKFLOW, "utf8");
  const validacion = skill.slice(skill.indexOf("2. **Validación:**"), skill.indexOf("3. **Procesamiento:**"));
  assert.ok(validacion.length > 0, "existe la sección Validación");
  const bullet = validacion.split(/\r?\n/).find((line) => /^\s*- /.test(line) && line.includes("`check-status --gates`"));
  assert.ok(bullet, "Validación tiene la viñeta de check-status --gates");
  assert.match(bullet, /al empezar la tarea/);
  assert.match(bullet, /antes de crear la issue, la rama o la pull request/);
  assert.match(bullet, /antes de la primera ronda de código/);
  assert.match(bullet, /`Constitución:`/);
  assert.match(bullet, /`Documentación:`/);
  assert.match(bullet, /parada es dura/);
  assert.match(bullet, /references\/gates\.md/);
  assert.ok(validacion.indexOf("--gates") < validacion.indexOf("Antes de crear la issue"));
});

test("delivery_workflow_pesa_menos_de_21500", () => {
  assert.ok(statSync(WORKFLOW).size < 21500, "delivery-workflow/SKILL.md pesa menos de 21.500 bytes");
  assert.ok(statSync(GATES).size > 0, "references/gates.md existe");
});
