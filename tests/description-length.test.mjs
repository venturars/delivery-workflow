// Las descripciones son el texto que cada sesión y subagente recibe al arrancar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { measure } from "../.github/scripts/measure-descriptions.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { skills, agents } = measure(root);

test("ninguna descripción de skill o agente pasa de 300 caracteres", () => {
  for (const row of [...skills, ...agents]) {
    assert.ok(row.chars <= 300, `${row.name}: ${row.chars} caracteres`);
  }
});

test("toda descripción dice cuándo se usa o quién la lanza", () => {
  const momento = /úsala|úsalo|la usa|la usan|lo usa|lo llama|la llama|la ejecuta|lo lanza|la lanza|se activa|cuando/i;
  for (const row of [...skills, ...agents]) {
    assert.match(row.description, momento, row.name);
  }
});

test("el inventario cubre las 42 skills y los 9 agentes del paquete", () => {
  assert.equal(skills.length, 42);
  assert.equal(agents.length, 9);
});

test("el inventario coincide con las carpetas de .apm/skills y .apm/agents e incluye setup-phoenix, setup-rules-guard y setup-sonarqube", () => {
  const dirs = readdirSync(join(root, ".apm/skills"), { withFileTypes: true }).filter((e) => e.isDirectory());
  assert.equal(skills.length, dirs.length);
  assert.ok(skills.some((row) => row.name === "setup-phoenix"), "setup-phoenix está en el inventario");
  assert.ok(skills.some((row) => row.name === "setup-rules-guard"), "setup-rules-guard está en el inventario");
  assert.ok(skills.some((row) => row.name === "setup-sonarqube"), "setup-sonarqube está en el inventario");
  assert.equal(agents.length, readdirSync(join(root, ".apm/agents")).filter((f) => f.endsWith(".agent.md")).length);
});
