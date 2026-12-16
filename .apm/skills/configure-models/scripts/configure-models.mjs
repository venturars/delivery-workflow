#!/usr/bin/env node
import { execFile as execFileCb, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { detectActiveTool } from "./detect-active-tool.mjs";

const execFile = promisify(execFileCb);

const here = dirname(fileURLToPath(import.meta.url));
export const PROFILES_PATH = join(here, "..", "assets", "agent-profiles.json");

export class ConfigureModelsError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

export function loadProfiles(path = PROFILES_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

// Un modelo escrito a mano acaba en el frontmatter: nada de espacios, comillas ni saltos de línea.
const MODEL_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._\-[\]=,]*$/;
// opencode nombra sus modelos «proveedor/modelo», y el modelo puede llevar más «/», «:» o «@».
const OPENCODE_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._\-/:@]*[A-Za-z0-9._\-]$/;

export function isModelShape(model, tool) {
  return typeof model === "string" && (tool === "opencode" ? OPENCODE_SHAPE : MODEL_SHAPE).test(model);
}

// "inherit", vacío o null significan lo mismo: el agente no lleva línea `model`.
export function normalizeChoice(value, tool) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (text === "" || text.toLowerCase() === "inherit") return null;
  if (!isModelShape(text, tool)) {
    const hint = tool === "opencode" ? " En opencode va como proveedor/modelo." : "";
    throw new ConfigureModelsError(`Modelo no válido: «${text}». Sin espacios ni comillas.${hint}`, 2);
  }
  return text;
}

// El nombre sin lo que marca una versión del mismo modelo: los parámetros entre corchetes y los sufijos de
// esfuerzo, velocidad o fecha. Dos nombres con la misma base no son dos modelos distintos.
export function baseModel(id) {
  return id?.replace(/\[.*\]$/, "").replace(/(-(low|medium|high|xhigh|max|fast|thinking|\d{8}))+$/, "") ?? null;
}

// Familia del modelo en Cursor (composer, grok, claude, gpt): distintas para la doble revisión.
export function modelFamily(id) {
  if (!id) return null;
  const base = baseModel(id);
  if (/^composer/i.test(base)) return "composer";
  if (/^(cursor-)?grok/i.test(base)) return "grok";
  if (/^claude|^opus$|^sonnet$|^haiku$/i.test(base)) return "claude";
  if (/^gpt/i.test(base)) return "gpt";
  return base;
}

// Clave para excluir candidatos y comprobar la pareja de revisores: familia en Cursor, base en el resto.
export function distinctnessKey(profiles, tool, id) {
  if (profiles.tools?.[tool]?.distinctBy === "family") return modelFamily(id);
  return baseModel(id);
}

// Los tokens del nombre: sin corchetes ni fecha, en minúsculas, partidos por separadores. Se comparan enteros.
export function tokensOf(id) {
  return String(id)
    .replace(/\[.*\]$/, "")
    .replace(/-\d{8}$/, "")
    .toLowerCase()
    .split(/[-_.:/@]/)
    .filter(Boolean);
}

// «light», «capable» o null (no encaja en ningún nivel). Velocidad o esfuerzo bajo ganan a la versión; los usos que
// no son chat no entran en ningún nivel de capacidad.
export function classifyModel(profiles, tool, id) {
  const { classify } = profiles;
  const tokens = tokensOf(id);
  if (tokens.some((t) => classify.notChat.tokens.includes(t))) return null;
  if (tokens.some((t) => classify.light.tokens.includes(t)) || classify.lowEffortSuffix.tokens.includes(tokens.at(-1))) return "light";
  const name = String(id).replace(/\[.*\]$/, "").toLowerCase();
  const aliases = profiles.tools?.[tool]?.aliases ?? [];
  if (tokens.some((t) => /\d/.test(t)) || aliases.includes(name)) return "capable";
  return null;
}

// Los modelos excluidos por la persona: ids exactos, y «proveedor/*» en opencode.
export function isExcluded(profiles, id) {
  return (profiles.excluded?.models ?? []).some((entry) => (entry.endsWith("/*") ? id.startsWith(entry.slice(0, -1)) : id === entry));
}

// Dentro de un modelo, el esfuerzo o la velocidad más baja va primero; sin sufijo, en medio; high, xhigh y max al final.
const VARIANT_RANK = new Map([["fast", 0], ["low", 0], ["medium", 1], ["high", 3], ["xhigh", 4], ["max", 5]]);
export function variantRank(id) {
  return VARIANT_RANK.get(tokensOf(id).at(-1)) ?? 2;
}

// Los números de la versión, sin los sufijos de esfuerzo, fecha o corchetes.
export function versionOf(id) {
  return (baseModel(id) ?? "").match(/\d+/g)?.map(Number) ?? [];
}

// Orden de preferencia: versión más alta primero; con la misma versión, la variante más baja.
function compareCandidates(a, b) {
  const va = versionOf(a);
  const vb = versionOf(b);
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const d = (vb[i] ?? -1) - (va[i] ?? -1);
    if (d !== 0) return d;
  }
  return variantRank(a) - variantRank(b);
}

// El mejor modelo del nivel, o null. El nivel ligero toma modelos ligeros; los demás, de capacidad.
// Con otherProviderThan, prefiere otro proveedor y, si no hay, otra base distinta; sin ninguna, null.
// Con otherBaseThan, prefiere otra base y, si no hay, el mejor de todos.
export function resolveModel(profiles, tool, tier, models, { exclude = [], otherBaseThan = null, otherProviderThan = null } = {}) {
  const wanted = tier === "light" ? "light" : "capable";
  const excludedKeys = new Set(exclude.filter(Boolean).map((id) => distinctnessKey(profiles, tool, id)));
  const ids = models
    .map((m) => (typeof m === "string" ? m : m.id))
    .filter((id) => !isExcluded(profiles, id) && !excludedKeys.has(distinctnessKey(profiles, tool, id)) && classifyModel(profiles, tool, id) === wanted)
    .sort(compareCandidates);
  const keyOf = (id) => distinctnessKey(profiles, tool, id);
  if (otherProviderThan) {
    const who = providerFor(profiles, tool, otherProviderThan);
    const another = ids.find((id) => providerFor(profiles, tool, id) !== who);
    if (another) return another;
    return ids.find((id) => keyOf(id) !== keyOf(otherProviderThan)) ?? null;
  }
  if (otherBaseThan) return ids.find((id) => baseModel(id) !== baseModel(otherBaseThan)) ?? ids[0] ?? null;
  return ids[0] ?? null;
}

// La clave del archivo del agente donde la herramienta acepta el esfuerzo, o null si no lo acepta.
export const effortKey = (profiles, tool) => profiles.tools[tool]?.effort?.key ?? null;

// El esfuerzo de un nivel y su motivo, o null si la herramienta no lo acepta o el nivel no tiene.
export function effortOf(profiles, tool, tier) {
  const entry = profiles.efforts?.levels?.[tier];
  return effortKey(profiles, tool) && entry ? { level: entry.level, why: entry.why } : null;
}

// El estándar prefiere otra base que el pesado; la segunda opinión, otro proveedor que el primer revisor.
export function proposeAll(profiles, tool, models) {
  const chosen = {};
  const heavy = resolveModel(profiles, tool, "heavy", models);
  return Object.entries(profiles.agents).map(([agent, { tier, why, differsFrom }]) => {
    chosen[agent] = resolveModel(profiles, tool, tier, models, {
      otherBaseThan: tier === "standard" ? heavy : null,
      otherProviderThan: differsFrom ? chosen[differsFrom] ?? null : null,
    });
    const effort = chosen[agent] ? effortOf(profiles, tool, tier) : null;
    return { agent, tier, why, model: chosen[agent], effort: effort?.level ?? null, effortWhy: effort?.why ?? null };
  });
}

// La pareja de agentes que revisan: vale como revisión doble si los dos llevan un modelo y es distinto.
export function reviewPair(profiles, choices, tool) {
  const familyDistinct = profiles.tools?.[tool]?.distinctBy === "family";
  const key = (model) => distinctnessKey(profiles, tool, model);
  return Object.entries(profiles.agents)
    .filter(([, profile]) => profile.differsFrom)
    .map(([agent, { differsFrom }]) => {
      const agents = [differsFrom, agent];
      const models = agents.map((name) => choices[name] ?? null);
      const reason = models.includes(null)
        ? `${agents.filter((_, i) => models[i] === null).join(" y ")} sin modelo`
        : key(models[0]) !== key(models[1])
          ? null
          : models[0] === models[1]
            ? `${agents.join(" y ")} usan el mismo modelo, ${models[0]}`
            : familyDistinct
              ? `${agents.join(" y ")} usan modelos de la misma familia (${key(models[0])}), ${models.join(" y ")}`
              : `${agents.join(" y ")} usan versiones del mismo modelo, ${models.join(" y ")}`;
      return { agents, models, distinct: reason === null, reason };
    })[0] ?? null;
}

// `cursor-agent models` imprime «id - Nombre (current, default)». Si no hay cabecera, no se fía.
export function parseCursorModels(text) {
  const lines = String(text).replace(/\r/g, "").split("\n");
  if (!lines.some((l) => /^Available models\s*$/.test(l.trim()))) return [];
  const models = [];
  for (const line of lines) {
    const m = /^([A-Za-z0-9][A-Za-z0-9._\-[\]=,]*) - (.+)$/.exec(line.trim());
    if (m) models.push({ id: m[1], name: m[2].replace(/[\u200b-\u200f\ufeff]/g, "").trim() });
  }
  return models;
}

// --- Detección ---

export const COMMAND_TIMEOUT_MS = 10000;

// Lanza un comando externo con límite de tiempo. Nunca rechaza: devuelve el estado.
// Se ejecuta en una carpeta nueva y vacía: un cursor-agent antiguo trata «models» como un prompt.
export function runCommand(command, args, { timeout = COMMAND_TIMEOUT_MS, cwd, env = process.env } = {}) {
  return new Promise((done) => {
    let scratch = null;
    if (!cwd) {
      try {
        scratch = mkdtempSync(join(tmpdir(), "dw-run-"));
        cwd = scratch;
      } catch {
        cwd = tmpdir();
      }
    }
    let out = "";
    let finished = false;
    let child;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (scratch) rmSync(scratch, { recursive: true, force: true });
      done(result);
    };
    try {
      child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return done({ status: "missing", stdout: "" });
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ status: "timeout", stdout: out });
    }, timeout);
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (out.length > 1_000_000) child.kill("SIGKILL");
    });
    child.on("error", (e) => finish({ status: e.code === "ENOENT" ? "missing" : "error", stdout: out }));
    child.on("close", (code) => finish({ status: code === 0 ? "ok" : "error", stdout: out }));
  });
}

// Primero cursor-agent: «agent» es un nombre genérico que puede ser otro programa.
const CURSOR_ATTEMPTS = [
  ["cursor-agent", ["--list-models"]],
  ["cursor-agent", ["models"]],
];

const REASONS = {
  missing: "no está instalado el comando de Cursor (cursor-agent); si conoces los modelos disponibles, pásalos con --models",
  timeout: "el comando de Cursor no respondió a tiempo; puede que falte iniciar sesión",
  error: "el comando de Cursor falló; puede que falte iniciar sesión",
  empty: "el comando de Cursor no devolvió una lista de modelos que se entienda",
};

// Devuelve {status: "ok"|"unknown", models, reason}. «unknown» significa que no se sabe, no que no haya.
export async function detectCursor({ run = runCommand } = {}) {
  let reason = REASONS.missing;
  let informative = false; // el primer fallo que no sea «no existe» es el que se cuenta
  const skipped = new Set();
  for (const [command, args] of CURSOR_ATTEMPTS) {
    if (skipped.has(command)) continue;
    const result = await run(command, args);
    if (result.status === "missing" || result.status === "timeout") skipped.add(command);
    let failure = result.status;
    if (result.status === "ok") {
      const models = parseCursorModels(result.stdout);
      if (models.length) return { status: "ok", models, reason: null };
      failure = "empty";
    }
    if (failure !== "missing" && !informative) {
      reason = REASONS[failure] ?? REASONS.error;
      informative = true;
    }
  }
  return { status: "unknown", models: [], reason };
}

// Claude Code no tiene comando que liste modelos: se usan sus alias, limitados por `availableModels` si los ajustes lo piden.
const CLAUDE_REASONS = {
  missing: "no está instalado el comando claude",
  timeout: "claude auth status no respondió a tiempo",
  error: "claude auth status falló",
  loggedOut: "no has iniciado sesión en Claude Code (claude auth login)",
  unreadable: "no se entendió la salida de claude auth status",
};

export function parseClaudeAuth(text) {
  try {
    const data = JSON.parse(text);
    if (typeof data?.loggedIn !== "boolean") return null;
    return { loggedIn: data.loggedIn, plan: data.subscriptionType ?? data.planTier ?? null };
  } catch {
    return null;
  }
}

// Los modelos permitidos por los ajustes (proyecto, local y usuario): si hay varios, vale lo que todos permiten.
export function readAvailableModels({ root, home = homedir() }) {
  const lists = [];
  for (const file of [join(root, ".claude", "settings.json"), join(root, ".claude", "settings.local.json"), join(home, ".claude", "settings.json")]) {
    try {
      const value = JSON.parse(readFileSync(file, "utf8")).availableModels;
      if (Array.isArray(value) && value.length) lists.push(value.filter((v) => typeof v === "string"));
    } catch {
      /* sin archivo o ilegible: no limita */
    }
  }
  if (lists.length === 0) return null;
  // Sin lista gestionada (que no se lee), Claude Code junta las listas de usuario, proyecto y local.
  return [...new Set(lists.flat())];
}

export async function detectClaude({ run = runCommand, root, home, profile }) {
  const result = await run("claude", ["auth", "status"]);
  if (result.status !== "ok") return { status: "unknown", models: [], reason: CLAUDE_REASONS[result.status] ?? CLAUDE_REASONS.error };
  const auth = parseClaudeAuth(result.stdout);
  if (!auth) return { status: "unknown", models: [], reason: CLAUDE_REASONS.unreadable };
  if (!auth.loggedIn) return { status: "unknown", models: [], reason: CLAUDE_REASONS.loggedOut };
  const limit = readAvailableModels({ root, home });
  const ids = limit ?? profile.aliases;
  const note = `Plan detectado: ${auth.plan ?? "desconocido"}. Los alias no se filtran por plan: si el tuyo no incluye uno (por ejemplo opus) y el agente falla al llamarlo, cámbialo con --set agente=sonnet.`;
  return { status: "ok", models: ids.map((id) => ({ id, name: id })), reason: null, plan: auth.plan, note };
}

// Codex: `codex debug models` imprime el catálogo; si falla, se lee la caché que guarda el propio Codex.
// El formato está tomado de la documentación, sin probarlo con un Codex real: se acepta una lista o un objeto con `models`.
export function parseCodexModels(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const items = Array.isArray(data) ? data : data?.models ?? data?.data ?? [];
  if (!Array.isArray(items)) return [];
  const models = [];
  for (const item of items) {
    const id = typeof item === "string" ? item : item?.slug ?? item?.id ?? item?.model;
    if (typeof id !== "string" || !isModelShape(id)) continue;
    if (["hide", "hidden", "none"].includes(item?.visibility)) continue;
    models.push({ id, name: item?.display_name ?? id });
  }
  return models;
}

const CODEX_REASONS = {
  missing: "no está instalado el comando codex",
  timeout: "codex debug models no respondió a tiempo; puede que falte iniciar sesión",
  error: "codex debug models falló; puede que falte iniciar sesión",
  empty: "no se encontró una lista de modelos que se entienda",
};

export async function detectCodex({ run = runCommand, home = homedir(), env = process.env } = {}) {
  const result = await run("codex", ["debug", "models"]);
  if (result.status === "ok") {
    const models = parseCodexModels(result.stdout);
    if (models.length) return { status: "ok", models, reason: null };
  }
  const reason = result.status === "ok" ? CODEX_REASONS.empty : CODEX_REASONS[result.status] ?? CODEX_REASONS.error;
  try {
    const cache = join(env.CODEX_HOME ?? join(home, ".codex"), "models_cache.json");
    const models = parseCodexModels(readFileSync(cache, "utf8"));
    if (models.length) return { status: "ok", models, reason: null };
  } catch {
    /* sin caché */
  }
  return { status: "unknown", models: [], reason };
}

// `opencode models` escribe una línea «proveedor/modelo» por modelo.
export function parseOpencodeModels(text) {
  const ids = String(text)
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => isModelShape(line, "opencode"));
  return [...new Set(ids)].map((id) => ({ id, name: id }));
}

const OPENCODE_REASONS = {
  missing: "no está instalado el comando opencode ni se ha encontrado el de la app de escritorio; si conoces los modelos disponibles, pásalos con --models",
  timeout: "opencode models no respondió a tiempo",
  error: "opencode models falló",
  empty: "opencode models no devolvió ningún modelo",
};

// La primera llamada puede descargar el catálogo de modelos.
const OPENCODE_TIMEOUT_MS = 30000;

// La app de escritorio de macOS trae su propio comando y no lo añade al PATH.
export function opencodeCommands({ platform = process.platform, home = homedir() } = {}) {
  const bundled = "Applications/OpenCode.app/Contents/Resources/opencode-cli";
  return ["opencode", ...(platform === "darwin" ? [`/${bundled}`, join(home, bundled)] : [])];
}

// Se lanza en la raíz del proyecto: su opencode.json puede declarar proveedores.
export async function detectOpencode({ run = runCommand, root, home, platform } = {}) {
  let result;
  // Solo se prueba el siguiente cuando el anterior no existe: un fallo del que sí existe es el que se cuenta.
  for (const command of opencodeCommands({ platform, home })) {
    result = await run(command, ["models"], { cwd: root, timeout: OPENCODE_TIMEOUT_MS });
    if (result.status !== "missing") break;
  }
  if (result.status === "ok") {
    const models = parseOpencodeModels(result.stdout);
    if (models.length) return { status: "ok", models, reason: null };
  }
  const failure = result.status === "ok" ? "empty" : result.status;
  return { status: "unknown", models: [], reason: OPENCODE_REASONS[failure] ?? OPENCODE_REASONS.error };
}

export const providerOf = (model) => model.slice(0, model.indexOf("/"));

// Quien recibe el texto. En opencode es el prefijo del modelo; en las demás herramientas, la empresa de la
// herramienta (`vendor` del perfil). La base legal de la transferencia se declara por proveedor, no por modelo.
export function providerFor(profiles, tool, model) {
  const t = profiles.tools[tool];
  if (t.providers) return typeof model === "string" && model.includes("/") ? providerOf(model) : null;
  return t.vendor ?? null;
}

// Con varios proveedores no se propone nada hasta que la persona elige uno. La lista completa se conserva:
// un modelo guardado o escrito a mano puede ser de cualquiera de ellos.
export function chooseProvider(detection, { provider = null, saved = null } = {}) {
  if (detection.status !== "ok") return detection;
  const providers = [...new Set(detection.models.map((m) => providerOf(m.id)).filter(Boolean))].sort();
  if (provider && !providers.includes(provider)) {
    throw new ConfigureModelsError(`Proveedor desconocido: «${provider}». Disponibles: ${providers.join(", ")}.`, 2);
  }
  const chosen = provider ?? (providers.includes(saved) ? saved : null) ?? (providers.length === 1 ? providers[0] : null);
  const proposalModels = chosen ? detection.models.filter((m) => providerOf(m.id) === chosen) : [];
  const ask = chosen ? null : `Hay modelos de varios proveedores (${providers.join(", ")}): elige uno con --provider para que haya propuesta.`;
  return { ...detection, providers, provider: chosen, proposalModels, ...(ask ? { ask } : {}) };
}

export const DETECTORS = {
  opencode: (args) => detectOpencode(args),
  cursor: (args) => detectCursor(args),
  claude: (args) => detectClaude(args),
  codex: (args) => detectCodex(args),
};

// Solo las herramientas cuya carpeta de agentes existe en el proyecto.
export function toolsPresent(profiles, root, exists = existsSync) {
  return Object.entries(profiles.tools)
    .filter(([, t]) => exists(join(root, t.agentsDir)))
    .map(([tool]) => tool);
}

// Lista de modelos dada con --models (p. ej. la que conoce la sesión del agente): sustituye al detector de la herramienta.
export function manualDetection(models, toolName) {
  return {
    status: "ok",
    models,
    reason: null,
    note: `Lista de modelos facilitada con --models: no se leyó de ${toolName}.`,
  };
}

export async function detect({ profiles = loadProfiles(), root, tools, run, home, models, provider, savedProvider } = {}) {
  const present = tools ?? toolsPresent(profiles, root);
  const result = [];
  for (const tool of present) {
    let detection = models?.length
      ? manualDetection(models, profiles.tools[tool].name)
      : await DETECTORS[tool]({ run, root, home, profile: profiles.tools[tool] });
    // Una lista vacía no es «no hay modelos»: es que no se pudo saber. Así no se guardan nulos por error.
    if (detection.status === "ok" && detection.models.length === 0) {
      detection = { ...detection, status: "unknown", reason: "la herramienta devolvió una lista de modelos vacía" };
    }
    if (profiles.tools[tool].providers) detection = chooseProvider(detection, { provider, saved: savedProvider });
    result.push({
      tool,
      name: profiles.tools[tool].name,
      ...detection,
      proposal: proposeAll(profiles, tool, detection.proposalModels ?? detection.models),
    });
  }
  return result;
}

// --- Escribir la línea `model` ---

function frontmatterBounds(lines) {
  if (lines[0] !== "---") throw new ConfigureModelsError("El agente no tiene frontmatter.", 3);
  const end = lines.indexOf("---", 1);
  if (end === -1) throw new ConfigureModelsError("El frontmatter del agente no se cierra.", 3);
  return end;
}

const MODEL_LINE = /^model:(?:\s|$)/;
const EFFORT_LINE = /^effort:(?:\s|$)/;

export function getModelMd(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const end = frontmatterBounds(lines);
  const line = lines.slice(1, end).find((l) => MODEL_LINE.test(l));
  if (line === undefined) return null;
  return line.replace(/^model:\s*/, "").replace(/^(["'])(.*)\1$/, "$2").trim() || null;
}

export function getEffortMd(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const end = frontmatterBounds(lines);
  const line = lines.slice(1, end).find((l) => EFFORT_LINE.test(l));
  if (line === undefined) return null;
  return line.replace(/^effort:\s*/, "").replace(/^(["'])(.*)\1$/, "$2").trim() || null;
}

// Pone, cambia o quita (model = null) la línea `model` del frontmatter. Aplicarlo dos veces no cambia nada.
// `effort` hace lo mismo con la línea `effort`, justo tras `model`; sin él (undefined) no se toca.
export function setModelMd(text, model, effort = undefined) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const end = frontmatterBounds(lines);
  const body = lines.slice(1, end).filter((l) => !MODEL_LINE.test(l) && !(effort !== undefined && EFFORT_LINE.test(l)));
  const afterName = body.findIndex((l) => /^name:/.test(l)) + 1;
  const added = [...(model !== null ? [`model: ${model}`] : []), ...(effort ? [`effort: ${effort}`] : [])];
  body.splice(afterName, 0, ...added);
  return [lines[0], ...body, ...lines.slice(end)].join(eol);
}

// En TOML la línea `model = "x"` es una clave de primer nivel: antes de la primera tabla, fuera de las
// cadenas multilínea y fuera de los arrays o tablas en línea que siguen en varias líneas.
// Recorre el texto carácter a carácter (cadenas, comentarios y corchetes) y marca las líneas de primer nivel.
function topLevelLines(lines) {
  const top = new Set();
  let multi = null; // triple comilla doble o simple abierta
  let depth = 0; // [ y { abiertos fuera de cadenas
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const atStart = multi === null && depth === 0;
    if (atStart && /^\s*\[/.test(line)) break;
    if (atStart) top.add(i);
    let j = 0;
    while (j < line.length) {
      if (multi !== null) {
        const end = line.indexOf(multi, j);
        if (end === -1) break;
        let slashes = 0; // en las dobles, una barra escapa la comilla
        while (multi[0] === '"' && line[end - 1 - slashes] === "\\") slashes++;
        if (slashes % 2 === 1) {
          j = end + 1;
          continue;
        }
        multi = null;
        j = end + 3;
        continue;
      }
      const c = line[j];
      if (c === "#") break;
      if (line.startsWith('"'.repeat(3), j) || line.startsWith("'".repeat(3), j)) {
        multi = line.slice(j, j + 3);
        j += 3;
      } else if (c === '"' || c === "'") {
        j++;
        while (j < line.length && line[j] !== c) j += c === '"' && line[j] === "\\" ? 2 : 1;
        j++;
      } else {
        if (c === "[" || c === "{") depth++;
        else if ((c === "]" || c === "}") && depth > 0) depth--;
        j++;
      }
    }
  }
  return top;
}

const TOML_MODEL = /^model\s*=/;
const TOML_EFFORT = /^model_reasoning_effort\s*=/;

export function getModelToml(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const top = topLevelLines(lines);
  const i = lines.findIndex((l, n) => top.has(n) && TOML_MODEL.test(l));
  if (i === -1) return null;
  return lines[i].replace(/^model\s*=\s*/, "").replace(/^(["'])(.*)\1\s*$/, "$2").trim() || null;
}

export function getEffortToml(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const top = topLevelLines(lines);
  const i = lines.findIndex((l, n) => top.has(n) && TOML_EFFORT.test(l));
  if (i === -1) return null;
  return lines[i].replace(/^model_reasoning_effort\s*=\s*/, "").replace(/^(["'])(.*)\1\s*$/, "$2").trim() || null;
}

// `effort` hace lo mismo con `model_reasoning_effort`, justo tras `model`; sin él (undefined) no se toca.
export function setModelToml(text, model, effort = undefined) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const top = topLevelLines(lines);
  const kept = lines.filter((l, n) => !(top.has(n) && (TOML_MODEL.test(l) || (effort !== undefined && TOML_EFFORT.test(l)))));
  const added = [...(model !== null ? [`model = "${model}"`] : []), ...(effort ? [`model_reasoning_effort = "${effort}"`] : [])];
  if (added.length) {
    const keptTop = topLevelLines(kept);
    const nameAt = kept.findIndex((l, n) => keptTop.has(n) && /^name\s*=/.test(l));
    kept.splice(nameAt + 1, 0, ...added);
  }
  // Red de seguridad: un TOML con dos `model` no lo carga Codex. Mejor un error que escribirlo.
  const finalTop = topLevelLines(kept);
  const count = (re) => kept.filter((l, n) => finalTop.has(n) && re.test(l)).length;
  if (count(TOML_MODEL) !== (model === null ? 0 : 1) || (effort !== undefined && count(TOML_EFFORT) !== (effort ? 1 : 0))) {
    throw new ConfigureModelsError("No se pudo escribir el modelo en el TOML sin dejarlo inválido; no se ha cambiado el archivo.", 3);
  }
  return kept.join(eol);
}

// Quita el bloque `skills:` del frontmatter. opencode no precarga esas skills y envía el campo al proveedor
// del modelo en las peticiones `openai-compatible`; el texto de cada agente ya nombra las skills que usa.
export function stripSkills(text) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const end = frontmatterBounds(lines);
  let inside = false;
  const front = lines.slice(1, end).filter((line) => {
    if (/^skills:(?:\s|$)/.test(line)) {
      inside = true;
      return false;
    }
    if (inside && /^(?:\s|-(?:\s|$))/.test(line)) return false;
    inside = false;
    return true;
  });
  if (front.length === end - 1) return text;
  return [lines[0], ...front, ...lines.slice(end)].join(eol);
}

// Pone (tools = lista) o quita (tools = null) la línea `disallowedTools` del frontmatter, justo antes del cierre.
// Aplicarlo dos veces no cambia nada.
export function setDisallowedToolsMd(text, tools) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const end = frontmatterBounds(lines);
  const body = lines.slice(1, end).filter((l) => !/^disallowedTools:(?:\s|$)/.test(l));
  if (tools?.length) body.push(`disallowedTools: ${tools.join(", ")}`);
  return [lines[0], ...body, ...lines.slice(end)].join(eol);
}

// Herramientas candidatas a bloquear en ese agente, o null si la herramienta no restringe ninguna.
export function disallowedToolsFor(profiles, tool, agent) {
  const config = profiles.tools[tool].disallowedTools;
  return config?.agents.includes(agent) ? config.tools : null;
}

// Candidatas que el texto nombra como herramienta: la palabra entera, con sus mayúsculas, y sin «:» detrás,
// para que una etiqueta como `Task: TASK-01` no cuente.
export function namedTools(text, candidates) {
  return candidates.filter((name) => new RegExp(`(?<![\\w.$/-])${name}(?![\\w:-])`).test(text));
}

// Skills que el frontmatter precarga en la lista `skills:`.
export function preloadedSkills(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const end = frontmatterBounds(lines);
  const start = lines.findIndex((l, i) => i < end && /^skills:\s*$/.test(l));
  if (start === -1) return [];
  const skills = [];
  for (let i = start + 1; i < end && /^\s*-\s+/.test(lines[i]); i++) skills.push(lines[i].replace(/^\s*-\s+/, "").trim());
  return skills;
}

// Las candidatas que el agente no usa: se quitan las que nombra su cuerpo o el SKILL.md de una skill que precarga.
// Así, si un agente empieza a usar una herramienta de la lista, el siguiente `apply` deja de bloquearla.
export function toolsToBlock({ profiles, root, tool, text, candidates }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const body = lines.slice(frontmatterBounds(lines) + 1).join("\n");
  const skillsDir = profiles.tools[tool].skillsDir;
  const skills = skillsDir
    ? preloadedSkills(text)
        .map((skill) => join(root, skillsDir, skill, "SKILL.md"))
        .filter((file) => existsSync(file))
        .map((file) => readFileSync(file, "utf8"))
    : [];
  const used = new Set(namedTools([body, ...skills].join("\n"), candidates));
  return candidates.filter((name) => !used.has(name));
}

// Agentes del ciclo cuya línea `disallowedTools` falta o no es la que escribiría `apply`, por ejemplo tras
// `apm install` o `apm update`, que regeneran el archivo sin ella.
export function agentsWithStaleDisallowedTools({ profiles, root, tool }) {
  return (profiles.tools[tool].disallowedTools?.agents ?? []).filter((agent) => {
    try {
      const text = readFileSync(agentPath(profiles, root, tool, agent), "utf8");
      const candidates = disallowedToolsFor(profiles, tool, agent);
      return setDisallowedToolsMd(text, toolsToBlock({ profiles, root, tool, text, candidates })) !== text;
    } catch {
      return false;
    }
  });
}

// Agentes del paquete que aún llevan `skills:` en una herramienta que hay que limpiar.
export function agentsWithSkills({ profiles, root, tool }) {
  if (!profiles.tools[tool].stripSkills) return [];
  return Object.keys(profiles.agents).filter((agent) => {
    try {
      const text = readFileSync(agentPath(profiles, root, tool, agent), "utf8");
      return stripSkills(text) !== text;
    } catch {
      return false;
    }
  });
}

export const getModel = (text, extension) => (extension === "toml" ? getModelToml(text) : getModelMd(text));
export const getEffort = (text, extension) => (extension === "toml" ? getEffortToml(text) : getEffortMd(text));
export const setModel = (text, model, extension, effort = undefined) =>
  extension === "toml" ? setModelToml(text, model, effort) : setModelMd(text, model, effort);

// --- Elecciones guardadas (personales: dentro de .git, git no las ve) ---

export const STATE_FILE = "delivery-workflow-models.json";

async function git(root, args) {
  try {
    const { stdout } = await execFile("git", args, { cwd: root });
    return stdout.trim();
  } catch {
    return null;
  }
}

export async function gitDir(root) {
  const dir = await git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!dir) throw new ConfigureModelsError("Esto no es un repositorio git: no hay dónde guardar las elecciones.", 4);
  return dir;
}

export function readState(dir) {
  try {
    const state = JSON.parse(readFileSync(join(dir, STATE_FILE), "utf8"));
    if (!(state && typeof state === "object" && state.tools)) return { version: 1, tools: {} };
    state.transfers ??= {};
    return state;
  } catch {
    return { version: 1, tools: {} };
  }
}

export function writeState(dir, state) {
  const path = join(dir, STATE_FILE);
  if (Object.keys(state.transfers ?? {}).length === 0) delete state.transfers;
  if (Object.keys(state.tools).length === 0 && !state.transfers) {
    rmSync(path, { force: true });
    return;
  }
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

// --- Qué se aplica ---

// Guardado válido: sigue en la lista actual. Si no se pudo detectar, se confía: pudo escribirse a mano.
export function planChoices({ profiles, tool, detection, saved: stored, manual = [], overrides: allOverrides = {}, provider = null, transfers = {}, savedSkills = {} }) {
  // `--set` también vale para el orquestador (`delivery-workflow=modelo|inherit`); el resto son agentes.
  const isSkill = (name) => name in (profiles.skills ?? {});
  const overrides = Object.fromEntries(Object.entries(allOverrides).filter(([name]) => !isSkill(name)));
  const skillOverrides = Object.fromEntries(Object.entries(allOverrides).filter(([name]) => isSkill(name)));
  // Al elegir otro proveedor, lo guardado de los demás deja de valer; lo escrito a mano se mantiene.
  const saved = stored && provider
    ? Object.fromEntries(Object.entries(stored).filter(([agent, model]) => model === null || manual.includes(agent) || providerOf(model) === provider))
    : stored;
  const ids = new Set(detection.models.map((m) => m.id));
  const known = detection.status === "ok";
  const notes = [];
  // Sin base declarada, o declarada «ninguna», un proveedor no recibe texto: ni se propone ni se aplica
  // ninguno de sus modelos. Se declara con --basis y --source.
  const basisOf = (model) => transfers[providerFor(profiles, tool, model)] ?? null;
  const blocked = (model) => {
    const record = basisOf(model);
    return !record || record.basis === "ninguna";
  };
  const pool = (detection.proposalModels ?? detection.models).filter((m) => !blocked(m.id) && !isExcluded(profiles, m.id));
  const proposal = Object.fromEntries(proposeAll(profiles, tool, pool).map((p) => [p.agent, p.model]));
  const choices = {};
  const source = {};
  // Los agentes cuyo modelo guardado espera la base de su proveedor: se conserva guardado para cuando se declare.
  const held = [];
  for (const agent of Object.keys(profiles.agents)) {
    if (saved && agent in saved) {
      const keep = saved[agent];
      if (keep !== null && isExcluded(profiles, keep)) {
        choices[agent] = proposal[agent];
        source[agent] = "reemplazado";
        notes.push(`«${keep}» (${agent}) está en los modelos excluidos: se usa ${proposal[agent] ?? "el del chat"}.`);
      } else if (keep !== null && blocked(keep)) {
        choices[agent] = proposal[agent];
        source[agent] = "reemplazado";
        if (basisOf(keep)) {
          notes.push(`«${keep}» (${agent}) está guardado, pero su proveedor no tiene base de transferencia declarada: se usa ${proposal[agent] ?? "el del chat"}.`);
        } else {
          held.push(agent);
          notes.push(`«${keep}» (${agent}) se conserva guardado hasta declarar la base de transferencia de su proveedor: mientras, se usa ${proposal[agent] ?? "el del chat"}.`);
        }
      } else if (keep !== null && known && !ids.has(keep) && manual.includes(agent)) {
        choices[agent] = keep;
        source[agent] = "guardado";
        notes.push(`«${keep}» (${agent}) está escrito a mano y no sale en la lista de ${profiles.tools[tool].name}: se mantiene. Si no lo reconoce, se usará el modelo del chat.`);
      } else if (keep !== null && known && !ids.has(keep)) {
        choices[agent] = proposal[agent];
        source[agent] = "reemplazado";
        notes.push(`«${keep}» (${agent}) ya no está en la lista de modelos: se usa ${proposal[agent] ?? "el del chat"}.`);
      } else {
        choices[agent] = keep;
        source[agent] = "guardado";
      }
    } else {
      choices[agent] = proposal[agent];
      source[agent] = "propuesta";
    }
  }
  for (const [agent, raw] of Object.entries(overrides)) {
    if (!(agent in profiles.agents)) throw new ConfigureModelsError(`Agente desconocido: «${agent}».`, 2);
    const model = normalizeChoice(raw, tool);
    if (model !== null && isExcluded(profiles, model)) {
      throw new ConfigureModelsError(`«${model}» (${agent}) está en los modelos excluidos (clave «excluded» del perfil): no se puede elegir. Quítalo de esa lista para usarlo.`, 2);
    }
    if (model !== null && blocked(model)) {
      const who = providerFor(profiles, tool, model);
      throw new ConfigureModelsError(
        basisOf(model)
          ? `«${model}» (${agent}): su proveedor «${who}» está declarado sin base de transferencia. Elige un modelo de otro proveedor.`
          : `«${model}» (${agent}): falta la base de transferencia de su proveedor «${who}» (RGPD cap. V). Decláralo en la misma llamada con --basis y --source${profiles.tools[tool].providers ? " y --provider" : ""}.`,
        2,
      );
    }
    choices[agent] = model;
    source[agent] = "manual";
    if (model !== null && known && !ids.has(model)) {
      notes.push(`«${model}» (${agent}) no está en la lista de ${profiles.tools[tool].name}: si no lo reconoce, usará el modelo del chat sin avisar o fallará al llamar al agente.`);
    }
  }
  // La propuesta de quien tiene que diferir se calcula contra lo elegido, que puede no ser lo propuesto.
  for (const [agent, { tier, differsFrom }] of Object.entries(profiles.agents)) {
    if (!differsFrom || !["propuesta", "reemplazado"].includes(source[agent]) || distinctnessKey(profiles, tool, choices[agent]) !== distinctnessKey(profiles, tool, choices[differsFrom])) continue;
    choices[agent] = resolveModel(profiles, tool, tier, pool, { otherProviderThan: choices[differsFrom] });
  }
  // Sin otro proveedor, la segunda opinión usa otro modelo del mismo: se dice, porque la revisión doble no cambia de proveedor.
  for (const [agent, { differsFrom }] of Object.entries(profiles.agents)) {
    if (!differsFrom || !choices[agent] || !choices[differsFrom] || choices[agent] === choices[differsFrom]) continue;
    const who = providerFor(profiles, tool, choices[agent]);
    if (who && who === providerFor(profiles, tool, choices[differsFrom])) {
      notes.push(`«${choices[agent]}» (${agent}) es un modelo distinto del mismo proveedor («${who}») que ${differsFrom}: no hay otro proveedor que encaje, así que la revisión doble usa dos modelos de «${who}».`);
    }
  }
  // Los proveedores que se quedan sin modelo: el de la propuesta y los de lo guardado.
  const wanted = new Set();
  const proposed = profiles.tools[tool].providers ? detection.provider ?? null : profiles.tools[tool].vendor ?? null;
  if (proposed && (detection.models.length > 0 || Object.keys(overrides).length > 0 || stored)) wanted.add(proposed);
  for (const model of Object.values(stored ?? {})) if (model) wanted.add(providerFor(profiles, tool, model));
  const awaiting = [];
  for (const who of [...wanted].filter(Boolean).sort()) {
    const record = transfers[who];
    if (!record || record.basis === "ninguna") awaiting.push(who);
    if (!record) notes.push(`Falta la base de transferencia de «${who}» (RGPD cap. V): no se aplica ningún modelo suyo hasta declararla con --basis y --source.`);
    else if (record.basis === "ninguna") notes.push(`«${who}» está declarado sin base de transferencia: no se aplica ningún modelo suyo.`);
  }
  const pair = reviewPair(profiles, choices, tool);
  if (pair && !pair.distinct) {
    notes.push(`La revisión de pull requests usa dos modelos distintos y ahora no puede: ${pair.reason}.`);
  }
  if (detection.ask) notes.push(detection.ask);
  if (detection.note) notes.push(detection.note);
  // Un modelo sin encaje no se propone, y un nivel sin candidatos deja a sus agentes con el del chat: se dice.
  if (known && !detection.ask) {
    for (const m of detection.proposalModels ?? detection.models) {
      if (!isExcluded(profiles, m.id) && classifyModel(profiles, tool, m.id) === null) notes.push(`«${m.id}» no encaja en ningún nivel: no se propone.`);
    }
    const tiers = [...new Set([...Object.values(profiles.agents), ...Object.values(profiles.skills ?? {})].map((p) => p.tier))];
    for (const tier of tiers) {
      if (resolveModel(profiles, tool, tier, pool) !== null) continue;
      // Un nivel vacío por falta de base de transferencia se dice como en `detect` de los agentes; la nota de sin encaje queda para el resto.
      const wanted = tier === "light" ? "light" : "capable";
      const withoutBasis = (detection.proposalModels ?? detection.models).filter((m) => !isExcluded(profiles, m.id) && classifyModel(profiles, tool, m.id) === wanted && blocked(m.id));
      if (withoutBasis.length > 0) {
        const whos = [...new Set(withoutBasis.map((m) => providerFor(profiles, tool, m.id)))].filter(Boolean).sort();
        notes.push(`Falta la base de transferencia de ${whos.map((w) => `«${w}»`).join(" y ")} para el nivel «${tier}»: los agentes de ese nivel heredan el del chat hasta declararla.`);
      } else {
        notes.push(`Ningún modelo encaja en el nivel «${tier}»: los agentes de ese nivel heredan el del chat.`);
      }
    }
  }
  if (!known) {
    notes.unshift(`No se pudo leer la lista de modelos: ${detection.reason}. Se usan los modelos guardados o, si no hay, los agentes heredan el del chat.`);
  }
  if (Object.values(choices).every((m) => m === null)) {
    notes.push("Ningún agente lleva modelo: todos usan el del chat.");
  } else if (!effortKey(profiles, tool) && profiles.tools[tool].noEffort) {
    notes.push(`Sin esfuerzo en ${profiles.tools[tool].name}: ${profiles.tools[tool].noEffort}`);
  }
  // El esfuerzo va con el modelo: un agente que hereda el del chat no lleva el suyo.
  const efforts = Object.fromEntries(
    Object.entries(profiles.agents).map(([agent, { tier }]) => [agent, choices[agent] === null ? null : effortOf(profiles, tool, tier)?.level ?? null]),
  );
  for (const [skill, raw] of Object.entries(skillOverrides)) {
    const model = normalizeChoice(raw, tool);
    if (model !== null && isExcluded(profiles, model)) {
      throw new ConfigureModelsError(`«${model}» (${skill}) está en los modelos excluidos (clave «excluded» del perfil): no se puede elegir.`, 2);
    }
    if (model !== null && blocked(model)) {
      throw new ConfigureModelsError(`«${model}» (${skill}): falta la base de transferencia de su proveedor «${providerFor(profiles, tool, model)}» (RGPD cap. V).`, 2);
    }
  }
  const skills = planSkills({ profiles, tool, choices, pool, saved: savedSkills, overrides: skillOverrides });
  for (const [skill, { source: how, chosen }] of Object.entries(skills)) {
    if (how === "reemplazado") notes.push(`«${savedSkills[skill]}» (${skill}) está en los modelos excluidos: se usa ${chosen ?? "el del chat"}.`);
  }
  // Sin ningún modelo ya lo dice la nota «Ningún agente lleva modelo».
  if (Object.values(skills).some((s) => s.held) && Object.values(choices).some((m) => m !== null)) {
    notes.push(
      Object.values(skills).some((s) => s.where === "chat")
        ? "Algún agente no lleva modelo: si eliges en el chat el modelo propuesto para el orquestador, ese agente también lo usará."
        : "El orquestador sigue con el modelo del chat: algún agente no lleva modelo y heredaría el del orquestador.",
    );
  }
  return { choices, source, notes, awaiting, held, efforts, skills };
}

// El modelo propuesto para el orquestador (la skill delivery-workflow). La persona lo ve en la tabla y decide con
// `--set delivery-workflow=modelo|inherit`; lo que elige se guarda. Claude Code lo escribe en la skill
// (`where: "skill"`); las demás herramientas lo dejan como recomendación para el chat (`where: "chat"`).
// En la skill, si algún agente hereda, no se escribe: ese agente heredaría el modelo rápido del orquestador.
export function planSkills({ profiles, tool, choices, pool, saved = {}, overrides = {} }) {
  const where = profiles.tools[tool]?.skillsDir ? "skill" : "chat";
  const everyAgent = Object.values(choices).every((m) => m !== null);
  return Object.fromEntries(
    Object.entries(profiles.skills ?? {}).map(([skill, { tier, effort }]) => {
      // Lo guardado para el orquestador se comprueba como los agentes: si está excluido, se sustituye por la propuesta.
      const proposed = resolveModel(profiles, tool, tier, pool);
      const [chosen, source] =
        skill in overrides
          ? [normalizeChoice(overrides[skill], tool), "manual"]
          : skill in saved && saved[skill] !== null && isExcluded(profiles, saved[skill])
            ? [proposed, "reemplazado"]
            : skill in saved
              ? [saved[skill], "guardado"]
              : [proposed, "propuesta"];
      const model = everyAgent || where === "chat" ? chosen : null;
      const level = model && effortKey(profiles, tool) ? effort ?? effortOf(profiles, tool, tier)?.level ?? null : null;
      return [skill, { model, effort: level, chosen, source, where, held: !everyAgent && chosen !== null }];
    }),
  );
}

export function skillPath(profiles, root, tool, skill) {
  return join(root, profiles.tools[tool].skillsDir, skill, "SKILL.md");
}

// Escribe o quita el modelo de cada skill que orquesta. Una skill que falta se salta.
export function applyToSkills({ profiles, root, tool, skills }) {
  return Object.entries(skills).map(([skill, { model, effort, where = "skill" }]) => {
    if (where === "chat") return { skill, model, effort, file: null, result: "en el chat" };
    const file = skillPath(profiles, root, tool, skill);
    if (!existsSync(file)) return { skill, model, effort, file, result: "ausente" };
    const before = readFileSync(file, "utf8");
    const after = setModelMd(before, model, effort);
    if (after === before) return { skill, model, effort, file, result: "igual" };
    writeFileSync(file, after);
    return { skill, model, effort, file, result: "cambiado" };
  });
}

export function agentPath(profiles, root, tool, agent) {
  const t = profiles.tools[tool];
  return join(root, t.agentsDir, `${agent}.${t.extension}`);
}

// Escribe las elecciones en los archivos. Un agente que falta se salta y se dice.
// `efforts` va por agente; sin él, o sin valor, la línea de esfuerzo se quita. Si la herramienta no lo acepta, no se toca.
// Con `restrict`, los agentes que la herramienta restringe llevan `disallowedTools`; sin él, la línea se quita.
export function applyToFiles({ profiles, root, tool, choices, efforts = {}, strip = false, restrict = false }) {
  const accepts = effortKey(profiles, tool) !== null;
  return Object.entries(choices).map(([agent, model]) => {
    const effort = accepts ? efforts[agent] ?? null : null;
    const file = agentPath(profiles, root, tool, agent);
    if (!existsSync(file)) return { agent, model, effort, file, result: "ausente" };
    const before = readFileSync(file, "utf8");
    const withModel = setModel(before, model, profiles.tools[tool].extension, accepts ? effort : undefined);
    const stripped = strip && profiles.tools[tool].stripSkills ? stripSkills(withModel) : withModel;
    const blocked = disallowedToolsFor(profiles, tool, agent);
    const after = blocked ? setDisallowedToolsMd(stripped, restrict ? toolsToBlock({ profiles, root, tool, text: stripped, candidates: blocked }) : null) : stripped;
    if (after === before) return { agent, model, effort, file, result: "igual" };
    writeFileSync(file, after);
    return { agent, model, effort, file, result: "cambiado" };
  });
}

// --- Órdenes ---

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { command, yes: false, basis: null, source: null, target: null, root: null, provider: null, set: {}, models: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--yes" || a === "-y") opts.yes = true;
    else if (a === "--basis") {
      opts.basis = rest[++i];
      if (!opts.basis) throw new ConfigureModelsError("--basis espera una base de transferencia.", 2);
    } else if (a === "--source") {
      opts.source = rest[++i];
      if (!opts.source) throw new ConfigureModelsError("--source espera la URL de la fuente.", 2);
    }
    else if (a === "--models") {
      for (const raw of String(rest[++i] ?? "").split(",")) {
        const id = raw.trim();
        if (id === "") continue;
        // La forma exacta depende de la herramienta, que se conoce después: `run` la vuelve a comprobar.
        if (!isModelShape(id) && !isModelShape(id, "opencode")) throw new ConfigureModelsError(`Modelo no válido en --models: «${id}». Sin espacios ni comillas.`, 2);
        if (!opts.models.some((m) => m.id === id)) opts.models.push({ id, name: id });
      }
      if (opts.models.length === 0) throw new ConfigureModelsError("--models espera una lista de ids separados por comas.", 2);
    }
    else if (a === "--target") opts.target = rest[++i];
    else if (a === "--provider") {
      opts.provider = rest[++i];
      if (!opts.provider) throw new ConfigureModelsError("--provider espera el nombre de un proveedor.", 2);
    }
    else if (a === "--root") opts.root = rest[++i];
    else if (a === "--set") {
      const [agent, ...model] = String(rest[++i] ?? "").split("=");
      if (!agent) throw new ConfigureModelsError("--set espera agente=modelo.", 2);
      opts.set[agent] = model.join("=");
    } else throw new ConfigureModelsError(`Argumento desconocido: ${a}\n${USAGE}`, 2);
  }
  return opts;
}

export const USAGE = [
  "Uso: configure-models.mjs <detect|apply|reset|status|review-models> [opciones]",
  "  detect                 Muestra los modelos detectados y la propuesta por agente (JSON).",
  "  apply                  Escribe el modelo en cada agente. Sin --set usa lo guardado o la propuesta.",
  "  reset                  Quita la línea model de los agentes y borra lo guardado.",
  "  review-models          Dice los modelos de los agentes de la revisión y si son distintos. Pide --target.",
  "  status                 Una línea para check-status.",
  "Opciones: --yes|-y  --target opencode|cursor|claude|codex  --provider nombre (solo opencode)  --set agente=modelo (inherit = sin modelo; también delivery-workflow=modelo para el orquestador)  --basis BASE --source URL (declara la base de transferencia del proveedor, solo en apply)  --models id1,id2,... (lista de modelos si la herramienta no la da)  --root RUTA",
].join("\n");

async function resolveRoot(opts) {
  if (opts.root) return resolve(opts.root);
  return (await git(process.cwd(), ["rev-parse", "--show-toplevel"])) ?? process.cwd();
}

function selectTools(opts, profiles, root) {
  const present = toolsPresent(profiles, root);
  if (!opts.target) return present;
  if (!profiles.tools[opts.target]) throw new ConfigureModelsError(`Herramienta desconocida: «${opts.target}».`, 2);
  if (!present.includes(opts.target)) {
    throw new ConfigureModelsError(`No hay carpeta de agentes de ${opts.target} en este proyecto. ¿Has ejecutado apm install?`, 3);
  }
  return [opts.target];
}

export async function run(argv, { run: runner, profiles = loadProfiles() } = {}) {
  const opts = parseArgs(argv);
  const root = await resolveRoot(opts);
  if (opts.command === "status") return statusLine({ profiles, root, tool: opts.target || undefined });
  if (!["detect", "apply", "reset", "review-models"].includes(opts.command)) throw new ConfigureModelsError(USAGE, 2);
  if (opts.command === "review-models") {
    if (!opts.target) throw new ConfigureModelsError("review-models pide --target opencode|cursor|claude|codex: la herramienta en la que se revisa.", 2);
    return JSON.stringify(reviewModels({ profiles, root, tool: selectTools(opts, profiles, root)[0] }), null, 2);
  }
  const tools = selectTools(opts, profiles, root);
  if (tools.length === 0) {
    throw new ConfigureModelsError("No hay carpetas de agentes en este proyecto (.opencode/agents, .cursor/agents, .claude/agents, .codex/agents). Ejecuta apm install antes.", 3);
  }
  if (opts.command === "apply" && Object.keys(opts.set).length > 0 && tools.length > 1) {
    throw new ConfigureModelsError("--set vale para una sola herramienta: cada una nombra sus modelos a su manera. Añade --target opencode|cursor|claude|codex.", 2);
  }
  if (opts.models.length > 0 && opts.command !== "reset" && tools.length > 1) {
    throw new ConfigureModelsError("--models vale para una sola herramienta: cada una nombra sus modelos a su manera. Añade --target opencode|cursor|claude|codex.", 2);
  }
  const bad = opts.command !== "reset" && opts.models.find((m) => !isModelShape(m.id, tools[0]));
  if (bad) {
    const hint = tools[0] === "opencode" ? " En opencode va como proveedor/modelo." : "";
    throw new ConfigureModelsError(`Modelo no válido en --models: «${bad.id}».${hint}`, 2);
  }
  if (opts.basis || opts.source) {
    const bases = Object.keys(profiles.transfers?.bases ?? {});
    if (opts.command !== "apply") throw new ConfigureModelsError("--basis y --source valen solo en apply.", 2);
    if (!opts.basis) throw new ConfigureModelsError("--source va con --basis.", 2);
    if (!bases.includes(opts.basis)) throw new ConfigureModelsError(`Base desconocida: «${opts.basis}». Disponibles: ${bases.join(", ")}.`, 2);
    if (opts.basis !== "ninguna" && !opts.source) throw new ConfigureModelsError("--basis pide --source: la URL del documento del proveedor que dice dónde procesa los datos.", 2);
    if (opts.source && !/^https?:\/\/\S+$/.test(opts.source)) throw new ConfigureModelsError(`--source espera una URL http(s): «${opts.source}».`, 2);
    if (tools.length > 1) throw new ConfigureModelsError("--basis vale para una sola herramienta: cada una tiene su proveedor. Añade --target opencode|cursor|claude|codex.", 2);
  }
  if (opts.provider && !tools.some((t) => profiles.tools[t].providers)) {
    throw new ConfigureModelsError("--provider solo vale para opencode.", 2);
  }
  if (opts.command === "detect") {
    return JSON.stringify(await detectWithSaved({ profiles, root, tools, runner, models: opts.models, provider: opts.provider }), null, 2);
  }
  const dir = await gitDir(root);
  const state = readState(dir);
  const results = [];
  for (const tool of tools) {
    results.push(opts.command === "reset" ? await resetOne({ profiles, root, tool, state }) : await applyOne({ profiles, root, tool, state, opts, runner }));
  }
  writeState(dir, state);
  return JSON.stringify(results, null, 2);
}

// La propuesta parte de lo guardado (si sigue valiendo) y, si no hay nada guardado, del nivel de cada agente.
export async function detectWithSaved({ profiles, root, tools, runner, models, provider }) {
  let state = { tools: {} };
  try {
    state = readState(await gitDir(root));
  } catch {
    /* sin repositorio git no hay elecciones guardadas */
  }
  const detections = [];
  for (const tool of tools) {
    detections.push(...(await detect({ profiles, root, tools: [tool], run: runner, models, provider, savedProvider: state.tools[tool]?.provider })));
  }
  return detections.map(({ proposalModels, ask, ...d }) => {
    const saved = state.tools[d.tool]?.agents ?? null;
    const manual = state.tools[d.tool]?.manual ?? [];
    const records = state.transfers?.[d.tool] ?? {};
    const { choices, source, notes, efforts, skills } = planChoices({ profiles, tool: d.tool, detection: { ...d, proposalModels, ask }, saved, manual, provider: provider && profiles.tools[d.tool].providers ? provider : null, transfers: records, savedSkills: state.tools[d.tool]?.skills ?? {} });
    const who = profiles.tools[d.tool].providers ? (d.provider ?? null) : (profiles.tools[d.tool].vendor ?? null);
    return {
      ...d,
      // La base de transferencia del proveedor (null si no está declarada) y las que hay declaradas.
      transfer: { provider: who, record: who ? records[who] ?? null : null, declared: records, bases: profiles.transfers?.bases ?? {} },
      saved: saved !== null && Object.keys(saved).length > 0,
      notes,
      // Dónde acepta la herramienta el esfuerzo (key) o por qué no (reason).
      effort: effortKey(profiles, d.tool) ? { supported: true, key: effortKey(profiles, d.tool) } : { supported: false, reason: profiles.tools[d.tool].noEffort ?? null },
      proposal: d.proposal.map((p) => ({
        ...p,
        model: choices[p.agent],
        source: source[p.agent],
        effort: efforts[p.agent],
        effortWhy: efforts[p.agent] ? profiles.efforts.levels[p.tier].why : null,
      })),
      ...(Object.keys(skills).length ? { skills: Object.entries(skills).map(([skill, { model, effort, source, where }]) => ({ skill, model, effort, source, where, why: profiles.skills[skill].why })) } : {}),
    };
  });
}

async function applyOne({ profiles, root, tool, state, opts, runner }) {
  const provider = profiles.tools[tool].providers ? opts.provider : null;
  const [detection] = await detect({ profiles, root, tools: [tool], run: runner, models: opts.models, provider, savedProvider: state.tools[tool]?.provider });
  const saved = state.tools[tool]?.agents ?? null;
  const wasManual = state.tools[tool]?.manual ?? [];
  const records = { ...(state.transfers?.[tool] ?? {}) };
  if (opts.basis) {
    const who = profiles.tools[tool].providers ? (opts.provider ?? detection.provider ?? state.tools[tool]?.provider ?? null) : (profiles.tools[tool].vendor ?? null);
    if (!who) throw new ConfigureModelsError("--basis pide saber de qué proveedor: añade --provider nombre.", 2);
    records[who] = { basis: opts.basis, ...(opts.source ? { source: opts.source } : {}), date: new Date().toISOString().slice(0, 10) };
  }
  const { choices, source, notes, awaiting, held, efforts, skills } = planChoices({ profiles, tool, detection, saved, manual: wasManual, overrides: opts.set, provider, transfers: records, savedSkills: state.tools[tool]?.skills ?? {} });
  // La elección de la persona sobre el orquestador se guarda; la propuesta, no.
  const chosenSkills = Object.fromEntries(Object.entries(skills).filter(([, s]) => s.source !== "propuesta").map(([skill, s]) => [skill, s.chosen]));
  const stripped = agentsWithSkills({ profiles, root, tool });
  const files = applyToFiles({ profiles, root, tool, choices, efforts, strip: true, restrict: true });
  const skillFiles = applyToSkills({ profiles, root, tool, skills });
  if (stripped.length) notes.push(`Se ha quitado «skills:» de ${stripped.length} agentes de ${profiles.tools[tool].name}: cada uno carga sus skills al usarlas.`);
  // Sin modelo propuesto no se guarda nada: «no había qué proponer» no es «elegí heredar» (eso es --set x=inherit).
  // Lo guardado que espera la base de su proveedor sí se guarda, tal como estaba.
  const keep = Object.keys(choices).filter((a) => held.includes(a) || choices[a] !== null || !["propuesta", "reemplazado"].includes(source[a]));
  const kept = (a) => (held.includes(a) ? saved[a] : choices[a]);
  // En opencode aplicar hace algo aunque no haya modelos (quita «skills:»): se anota, sin elecciones, para que
  // check-status no diga «sin configurar» y el proveedor elegido no se pierda.
  const applied = profiles.tools[tool].stripSkills && files.some((f) => f.result !== "ausente");
  // Un proveedor que espera su base deja la herramienta anotada, para que check-status diga qué falta.
  if (keep.length === 0 && !applied && awaiting.length === 0) delete state.tools[tool];
  else {
    state.tools[tool] = {
      agents: Object.fromEntries(keep.map((a) => [a, kept(a)])),
      manual: keep.filter((a) => kept(a) !== null && (source[a] === "manual" || ((source[a] === "guardado" || held.includes(a)) && wasManual.includes(a)))),
      // Si esta vez no se pudo detectar, se conserva el proveedor elegido antes.
      ...(detection.provider ?? state.tools[tool]?.provider ? { provider: detection.provider ?? state.tools[tool].provider } : {}),
      ...(Object.keys(chosenSkills).length ? { skills: chosenSkills } : {}),
    };
  }
  for (const f of files) if (f.result === "ausente") notes.push(`Falta el archivo de ${f.agent}: ejecuta apm install.`);
  if (Object.keys(records).length) {
    state.transfers ??= {};
    state.transfers[tool] = records;
  } else if (state.transfers) delete state.transfers[tool];
  return {
    tool,
    name: profiles.tools[tool].name,
    detection: { status: detection.status, reason: detection.reason },
    transfer: { declared: records },
    agents: files.map((f) => ({
      agent: f.agent,
      model: f.model,
      effort: f.effort,
      tier: profiles.agents[f.agent].tier,
      why: profiles.agents[f.agent].why,
      source: source[f.agent],
      result: f.result,
    })),
    ...(skillFiles.length ? { skills: skillFiles.map(({ skill, model, effort, result }) => ({ skill, model, effort, why: profiles.skills[skill].why, source: skills[skill].source, where: skills[skill].where, result })) } : {}),
    notes,
  };
}

async function resetOne({ profiles, root, tool, state }) {
  const choices = Object.fromEntries(Object.keys(profiles.agents).map((a) => [a, null]));
  const files = applyToFiles({ profiles, root, tool, choices });
  const skillFiles = profiles.tools[tool].skillsDir
    ? applyToSkills({ profiles, root, tool, skills: Object.fromEntries(Object.keys(profiles.skills ?? {}).map((s) => [s, { model: null, effort: null }])) })
    : [];
  delete state.tools[tool];
  return {
    tool,
    name: profiles.tools[tool].name,
    agents: files.map((f) => ({ agent: f.agent, result: f.result })),
    ...(skillFiles.length ? { skills: skillFiles.map(({ skill, result }) => ({ skill, result })) } : {}),
    notes: ["Los agentes vuelven a heredar el modelo del chat."],
  };
}

// Los modelos que llevan ahora los agentes de la revisión en una herramienta, leídos de sus archivos.
export function reviewModels({ profiles, root, tool }) {
  const names = Object.keys(profiles.agents).filter((agent) => agent.startsWith("pr-"));
  const missing = [];
  const models = {};
  for (const agent of names) {
    const file = agentPath(profiles, root, tool, agent);
    if (!existsSync(file)) missing.push(agent);
    else models[agent] = getModel(readFileSync(file, "utf8"), profiles.tools[tool].extension);
  }
  if (missing.length) return { tool, models, distinct: false, missing, reason: `faltan ${missing.join(", ")}: ejecuta apm install` };
  const { distinct, reason } = reviewPair(profiles, models, tool);
  return { tool, models, distinct, missing, reason };
}

// Una línea para check-status: sin configurar, configurado o desincronizado.
// Los proveedores de los modelos que llevan hoy los agentes y no tienen base declarada, o la tienen «ninguna».
export function providersWithoutBasis({ profiles, root, tools, transfers, state = { tools: {} } }) {
  const found = new Set();
  for (const tool of tools) {
    const chosen = profiles.tools[tool].providers ? state.tools[tool]?.provider ?? null : profiles.tools[tool].vendor ?? null;
    if (chosen && (!transfers[tool]?.[chosen] || transfers[tool][chosen].basis === "ninguna")) found.add(chosen);
    for (const agent of Object.keys(profiles.agents)) {
      try {
        const model = getModel(readFileSync(agentPath(profiles, root, tool, agent), "utf8"), profiles.tools[tool].extension);
        const who = model ? providerFor(profiles, tool, model) : null;
        const record = who ? transfers[tool]?.[who] : null;
        if (who && (!record || record.basis === "ninguna")) found.add(who);
      } catch {
        /* archivo ausente o ilegible: no cuenta */
      }
    }
  }
  return [...found].sort();
}

export function statusLine({ profiles, root, tool: activeOnly, env = process.env, skillDir = env.GIT_WORKFLOW_SKILL_DIR } = {}) {
  let tools;
  if (activeOnly) {
    if (!profiles.tools[activeOnly]) return `no se pudo detectar la herramienta activa (herramienta desconocida: «${activeOnly}»)`;
    tools = [activeOnly];
  } else {
    const detected = detectActiveTool({ root, env, skillDir });
    if (detected.error) return `no se pudo detectar la herramienta activa (${detected.error})`;
    tools = [detected.tool];
  }
  if (!existsSync(join(root, profiles.tools[tools[0]].agentsDir))) {
    const who = profiles.tools[tools[0]].name;
    return `sin configurar (no hay carpeta de agentes de ${who}; ejecuta apm install --target ${tools[0]})`;
  }
  let dir;
  try {
    dir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "sin configurar (no es un repositorio git)";
  }
  const state = readState(dir);
  const pending = tools.filter((tool) => agentsWithSkills({ profiles, root, tool }).length > 0);
  const unrestricted = tools.filter((tool) => agentsWithStaleDisallowedTools({ profiles, root, tool }).length > 0);
  const notes = [
    ...(pending.length ? [`los agentes de ${pending.map((t) => profiles.tools[t].name).join(", ")} aún llevan «skills:»`] : []),
    ...(unrestricted.length ? [`los agentes del ciclo de ${unrestricted.map((t) => profiles.tools[t].name).join(", ")} no llevan al día «disallowedTools:»`] : []),
  ];
  const pendingNote = notes.length ? notes.join("; ") : null;
  const parts = [];
  let allOk = true;
  let any = false;
  let withModel = 0;
  for (const tool of tools) {
    const saved = state.tools[tool]?.agents;
    if (!saved) {
      parts.push(`${tool} sin configurar`);
      continue;
    }
    any = true;
    const names = Object.keys(profiles.agents);
    // Un modelo guardado cuyo proveedor espera su base no se escribe en el agente: sin modelo, el agente está al día.
    const expected = (agent) => {
      const model = saved[agent] ?? null;
      const who = model ? providerFor(profiles, tool, model) : null;
      return who && !state.transfers?.[tool]?.[who] ? null : model;
    };
    let match = 0;
    for (const agent of names) {
      const file = agentPath(profiles, root, tool, agent);
      try {
        if ((getModel(readFileSync(file, "utf8"), profiles.tools[tool].extension) ?? null) === expected(agent)) match++;
      } catch {
        /* archivo ausente o ilegible: no coincide */
      }
    }
    if (match !== names.length) allOk = false;
    withModel += names.filter((a) => (saved[a] ?? null) !== null).length;
    parts.push(`${tool} ${match}/${names.length}`);
  }
  if (!any) return pendingNote ? `sin configurar (ejecuta /configure-models: ${pendingNote})` : "sin configurar (ejecuta /configure-models)";
  const list = parts.join(", ");
  const missing = providersWithoutBasis({ profiles, root, tools, transfers: state.transfers ?? {}, state });
  const outsideNote = missing.length ? `; sin base de transferencia (RGPD cap. V): ${missing.join(", ")}` : "";
  if (pendingNote) return `desincronizado (${list}; ${pendingNote}${outsideNote}): ejecuta /configure-models para volver a aplicarlo`;
  if (allOk && !withModel) return `configurado, pero ningún agente lleva modelo (${list}${outsideNote}): heredan el del chat${outsideNote ? " hasta declarar la base con /configure-models" : ""}`;
  return allOk && parts.every((p) => /\d+\/\d+$/.test(p))
    ? `configurado (${list}${outsideNote})${outsideNote ? ": ejecuta /configure-models para declararla" : ""}`
    : `desincronizado (${list}${outsideNote}): ejecuta /configure-models para volver a aplicarlo`;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  run(process.argv.slice(2))
    .then((out) => console.log(out))
    .catch((e) => {
      console.error(e.message);
      process.exitCode = typeof e.code === "number" ? e.code : 1;
    });
}
