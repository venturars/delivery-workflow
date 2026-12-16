// RAG del proyecto: check-status la informa solo con --gates y con inventario.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHECK = join(root, ".apm/skills/check-status/scripts/check-status.sh");
const GATES = join(root, ".apm/skills/delivery-workflow/references/gates.md");

function repo({ inventory }) {
  const dir = mkdtempSync(join(tmpdir(), "check-status-rag-"));
  execFileSync("git", ["init", "-q", "-b", "1-feat-rag", dir]);
  execFileSync("git", ["-C", dir, "remote", "add", "origin", "git@github.com:ejemplo/repo.git"]);
  if (inventory) {
    mkdirSync(join(dir, ".docs-rag"));
    writeFileSync(join(dir, ".docs-rag/inventory.json"), "{ roto");
  }
  return dir;
}

function status(dir, args = []) {
  return spawnSync(CHECK, args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, GITHUB_TOKEN: "", GH_TOKEN: "", GIT_WORKFLOW_TOOL: "claude" },
  });
}

test("sin_gates_no_sale_rag_del_proyecto", () => {
  const run = status(repo({ inventory: true }));
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout, /^RAG del proyecto:/m);
  assert.doesNotMatch(run.stdout, /^RAG:/m);
});

test("con_gates_sale_entre_documentacion_y_modelos", () => {
  const run = status(repo({ inventory: true }), ["--gates"]);
  assert.equal(run.status, 0, run.stderr);
  const lines = run.stdout.split(/\r?\n/);
  const doc = lines.findIndex((l) => l.startsWith("Documentación:"));
  const rag = lines.findIndex((l) => l.startsWith("RAG del proyecto:"));
  const modelos = lines.findIndex((l) => l.startsWith("Modelos:"));
  assert.ok(doc !== -1 && rag > doc && modelos > rag, run.stdout);
});

test("sin_inventario_no_sale_con_gates", () => {
  const run = status(repo({ inventory: false }), ["--gates"]);
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout, /^RAG del proyecto:/m);
});

test("gates_md_tiene_la_seccion_rag_del_proyecto", () => {
  const text = readFileSync(GATES, "utf8");
  const start = text.indexOf("## RAG del proyecto");
  assert.ok(start !== -1, "sección ausente");
  const rest = text.slice(start + 3);
  const next = rest.indexOf("\n## ");
  const section = next === -1 ? rest : rest.slice(0, next);
  for (const term of ["al día", "sin reindexar", "apagado", "Sigo sin RAG"]) {
    assert.ok(section.includes(term), `falta ${term}`);
  }
});
