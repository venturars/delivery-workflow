// Formato fijo del encargo (TASK-03 / Escenario 5): patrón en orquestador y agentes del ciclo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_DIR = join(root, ".apm/skills/delivery-workflow");
const SKILL = join(SKILL_DIR, "SKILL.md");
const referencesDir = join(SKILL_DIR, "references");
// La skill entera: SKILL.md y los ficheros de references/.
const readSkill = () =>
  [join(SKILL_DIR, "SKILL.md"), ...(existsSync(referencesDir) ? readdirSync(referencesDir).sort().map((f) => join(referencesDir, f)) : [])]
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
const AGENTS = join(root, ".apm/agents");

const CYCLE_AGENTS = [
  "code-developer.agent.md",
  "code-tester.agent.md",
  "concept-developer.agent.md",
  "concept-tester.agent.md",
  "legal-advisor.agent.md",
];

const ISSUE_SPEC_CYCLE_AGENTS = [
  "code-developer.agent.md",
  "code-tester.agent.md",
  "concept-developer.agent.md",
  "concept-tester.agent.md",
];

const NODE_ISSUE_SPEC = /node "\.agents\/skills\/issue-spec\/scripts\/issue-spec\.mjs"/;

const PARSE_PATTERNS = [
  String.raw`^Issue:\s+([1-9][0-9]*)\s*$`,
  String.raw`^Huella:\s+([0-9a-f]+)\s*$`,
  String.raw`^Ronda:\s+(0|[1-9]|cierre)\s*$`,
  String.raw`^Task:\s+((?:TASK-[0-9]{2}(?:\s+TASK-[0-9]{2})*)|-)\s*$`,
];

const BLOCK_KEYS = ["Issue:", "Huella:", "Ronda:", "Task:"];

test("formato_fijo_issue_huella_ronda_task", () => {
  const skill = readSkill();

  assert.match(skill, /#### Formato del encargo/);
  for (const key of BLOCK_KEYS) {
    assert.ok(skill.includes(key), `SKILL debe incluir la clave ${key}`);
  }
  for (const pattern of PARSE_PATTERNS) {
    assert.ok(skill.includes(pattern), `SKILL debe incluir el patrón de parseo ${pattern}`);
  }
  assert.ok(skill.includes("<!-- Ronda N -->"), "SKILL debe correlacionar con <!-- Ronda N -->");
  assert.ok(skill.includes("<!-- Cierre -->"), "SKILL debe correlacionar con <!-- Cierre -->");
  assert.match(
    skill,
    /No usa el nombre de la rama para correlacionar/,
    "SKILL no debe correlacionar por nombre de rama",
  );

  const agents = readdirSync(AGENTS).filter((f) => f.endsWith(".agent.md"));
  for (const file of CYCLE_AGENTS) {
    assert.ok(agents.includes(file), `falta agente del ciclo ${file}`);
    const text = readFileSync(join(AGENTS, file), "utf8");
    for (const key of BLOCK_KEYS) {
      assert.ok(text.includes(`\`${key}\``) || text.includes(key), `${file}: debe citar ${key}`);
    }
    assert.match(text, /Formato del encargo/, `${file}: debe remite a Formato del encargo`);
  }
});

test("cierre_de_bloque_documentacion_sesion_nueva_y_checklist", () => {
  const skill = readSkill();
  const agent = readFileSync(join(AGENTS, "concept-developer.agent.md"), "utf8");

  assert.ok(
    skill.includes("El encargo de documentación final del cierre (paso 3.1) es la excepción: se abre siempre en sesión nueva"),
    "SKILL: el encargo de cierre se abre en sesión nueva",
  );
  assert.ok(
    skill.includes("`concept-developer` **en sesión nueva**, una sola vez, con el encargo de cierre"),
    "SKILL: concept-developer en sesión nueva para el cierre",
  );
  assert.ok(
    skill.includes("Cruza las entradas de la tabla `## Documentos` de `AGENTS.md`"),
    "SKILL: checklist de cruce de la tabla de documentos",
  );
  assert.ok(
    skill.includes("incluyendo `docs/security.md` y `docs/system-card.md` si figuran"),
    "SKILL: no olvidar security.md y system-card.md",
  );
  assert.ok(
    skill.includes("reporta qué ficheros comprobó, cambió o dejó igual y por qué"),
    "SKILL: el reporte lista comprobados, cambiados y sin cambios con motivo",
  );
  assert.ok(skill.includes("**Cierre del bloque:** No gasta ronda."), "SKILL: la literal del cierre sigue intacta");

  assert.ok(
    agent.includes("este encargo llega siempre en sesión nueva, aunque el orquestador pueda continuarte"),
    "concept-developer: el encargo de cierre llega en sesión nueva",
  );
  assert.ok(
    agent.includes("Cruza las entradas de la tabla `## Documentos` de `AGENTS.md`"),
    "concept-developer: checklist de cruce de la tabla de documentos",
  );
  assert.ok(
    agent.includes("incluye `docs/security.md` y `docs/system-card.md` si figuran"),
    "concept-developer: no dejar sin revisar security.md y system-card.md",
  );
  assert.ok(
    agent.includes("qué ficheros comprobó, cambió o dejó igual y por qué") ||
      agent.includes("los ficheros de documentación comprobados, los que has cambiado y los que has dejado igual con su motivo"),
    "concept-developer: el reporte lista comprobados, cambiados y sin cambios con motivo",
  );
});

// Protege el cierre frente a lecturas masivas y comprobaciones repetidas.
test("cierre_lee_solo_fragmentos", () => {
  const skill = readFileSync(SKILL, "utf8");
  const conceptDev = readFileSync(join(AGENTS, "concept-developer.agent.md"), "utf8");
  const conceptTest = readFileSync(join(AGENTS, "concept-tester.agent.md"), "utf8");
  const close = skill.split("3. **Cierre del bloque:**")[1].split("4. **Consultas legales:**")[0];

  for (const [name, text] of [["orquestador", close], ["concept-developer", conceptDev], ["concept-tester", conceptTest]]) {
    assert.match(text, /`grep -n`/, `${name}: localiza líneas sin volcar documentos`);
    assert.match(text, /`read`[^\n]*`offset`[^\n]*`limit`/, `${name}: lee rangos acotados`);
    assert.match(text, /No vuelques?[^\n]*`cat`[^\n]*`find`[^\n]*`git show`|prohíbe volcar[^\n]*`cat`[^\n]*`find`[^\n]*`git show`/i, `${name}: prohíbe volcados completos`);
  }
  assert.doesNotMatch(close, /(?:^|[.!?]\s+)(?:Usa|Ejecuta|Lanza|Lee con)\s+`?(?:cat|find|git show)\b/im);
  assert.doesNotMatch(close, /for\s+\w+\s+in\s+[^\n]*\bcat\s+-n\b/i);
  assert.match(close, /No pide tocar `docs\/ARCHITECTURE\.md` ni `docs\/CONSTITUTION\.md` salvo una decisión estable/);
});

test("cierre_limita_llamadas", () => {
  const skill = readFileSync(SKILL, "utf8");
  const flows = readFileSync(join(referencesDir, "flows.md"), "utf8");
  const close = skill.split("3. **Cierre del bloque:**")[1].split("4. **Consultas legales:**")[0];

  assert.match(close, /`concept-developer` \*\*en sesión nueva\*\*, una sola vez/);
  assert.match(close, /`concept-developer` \*\*una sola vez más en este cierre\*\*/);
  assert.match(close, /el encargo de corrección reúne las dos listas/);
  assert.match(close, /No lances otra llamada por riesgo, por redacción/);
  assert.match(flows, /única llamada de corrección de observaciones/);
});

test("orquestador_no_repite_suite", () => {
  const skill = readFileSync(SKILL, "utf8");
  const flows = readFileSync(join(referencesDir, "flows.md"), "utf8");

  assert.match(skill, /El orquestador informa de las comprobaciones del `code-tester`; no vuelve a ejecutar la suite, tests ni linters después del commit final/);
  assert.doesNotMatch(`${skill}\n${flows}`, /\b(?:node --test|pnpm (?:run )?test|npm (?:run )?test|pytest|ruff (?:check|format)|lint-imports)\b/i);
});

test("reduccion_de_tokens_prioridades_1_a_5_1", () => {
  const skill = readFileSync(SKILL, "utf8");
  const flows = readFileSync(join(root, ".apm/skills/delivery-workflow/references/flows.md"), "utf8");
  const conceptDev = readFileSync(join(AGENTS, "concept-developer.agent.md"), "utf8");
  const conceptTest = readFileSync(join(AGENTS, "concept-tester.agent.md"), "utf8");
  const codeDev = readFileSync(join(AGENTS, "code-developer.agent.md"), "utf8");
  const codeTest = readFileSync(join(AGENTS, "code-tester.agent.md"), "utf8");

  // Prioridad 1: lectura filtrada por ronda en code-developer y code-tester
  assert.match(skill, /`code-developer`: `read N --section spec,plan --task <su task> --round <su ronda>`/);
  assert.match(skill, /`code-tester`: `read N --section spec,plan --round <su ronda> --audience tests`/);
  assert.match(skill, /TASK-01, solo `read N --task TASK-01`/);
  assert.match(codeDev, /\.agents\/skills\/issue-spec\/scripts\/issue-spec\.mjs" read N --section spec,plan --task TASK-NN --round R/);
  assert.match(codeTest, /\.agents\/skills\/issue-spec\/scripts\/issue-spec\.mjs" read N --task TASK-01/);
  assert.match(codeTest, /\.agents\/skills\/issue-spec\/scripts\/issue-spec\.mjs" read N --section spec,plan --round R --audience tests/);

  // Prioridad 2: agrupación de tasks en rondas cohesivas por capa (objetivo 2-5 rondas)
  assert.match(conceptDev, /2 a 5 rondas de código por issue/);
  assert.match(conceptDev, /### Ronda N/);

  // Prioridad 3: prohibición de lectura pesada en el orquestador y uso de status / close-round
  assert.match(skill, /No leas `docs\/ARCHITECTURE\.md`, ficheros de código fuente del proyecto ni las secciones `## Spec` y `## Plan` completas desde el orquestador/);
  assert.match(skill, /issue-spec status N/);
  assert.match(skill, /issue-spec close-round N/);

  // Prioridad 4: adelgazamiento de delivery-workflow/SKILL.md con references/flows.md
  assert.match(skill, /references\/flows\.md/);
  assert.match(flows, /## Simple mode/);
  assert.match(flows, /## Cambios pedidos/);
  assert.match(flows, /## Ciclo lite/);

  // Prioridad 5.1: herramientas dedicadas (read con offset y limit, grep, glob) y edición por lotes
  assert.match(conceptDev, /`read` con `offset` y `limit`, `grep` y `glob`/);
  assert.match(conceptDev, /agrupa las ediciones por documento/);
  assert.match(conceptTest, /`read` con `offset` y `limit`, `grep` y `glob`/);
});

test("invocacion_issue_spec_con_ruta_node_en_los_cuatro_agentes_del_ciclo", () => {
  for (const file of ISSUE_SPEC_CYCLE_AGENTS) {
    const text = readFileSync(join(AGENTS, file), "utf8");
    assert.match(text, NODE_ISSUE_SPEC, `${file}: debe invocar issue-spec con node y la ruta bajo .agents/skills`);
  }
});

test("opencode_continuar_subagent_exige_agent_y_sessionID", () => {
  const skill = readFileSync(SKILL, "utf8");
  const section = skill.split("**Qué subagente, nuevo o el mismo.**")[1]?.split("**Qué lee cada uno.**")[0] ?? "";
  assert.ok(section, "SKILL debe incluir Qué subagente, nuevo o el mismo");

  const start = section.search(/OpenCode/);
  assert.ok(start !== -1, "SKILL debe describir continuar en OpenCode");
  const opencode = section.slice(start);
  assert.match(opencode, /`subagent`/, "la instrucción de OpenCode debe nombrar la herramienta subagent");
  assert.match(opencode, /`prompt`/, "la instrucción de OpenCode cubre un prompt nuevo");
  assert.match(opencode, /`agent`/, "la instrucción de continuar en OpenCode con prompt nuevo debe nombrar agent");
  assert.match(opencode, /`sessionID`/, "la instrucción de continuar en OpenCode con prompt nuevo debe nombrar sessionID");
  assert.doesNotMatch(opencode, /subagent_type/, "la instrucción de OpenCode no usa subagent_type de Cursor");
  assert.doesNotMatch(opencode, /\bresume\b/, "la instrucción de OpenCode no usa resume de Cursor");

  for (const name of ["code-developer", "code-tester", "pr-reviewer", "pr-second-reviewer", "pr-judge"]) {
    assert.ok(section.includes(`\`${name}\``), `${name} se lanza siempre nuevo`);
  }
  assert.match(section, /siempre nuevos/, "code-developer, code-tester y revisores de PR se lanzan siempre nuevos");
});
