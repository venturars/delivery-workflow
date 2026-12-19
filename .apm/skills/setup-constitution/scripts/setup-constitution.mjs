#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, lstatSync, openSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const ASSETS_DIR = join(here, "..", "assets");

export class SetupConstitutionError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

export const CONTEXT7_START = "<!-- delivery-workflow:context7 -->";
export const CONTEXT7_END = "<!-- /delivery-workflow:context7 -->";

// Un nombre de librería acaba en una regla de Markdown: nada de espacios, comillas ni acentos graves.
const LIB_SHAPE = /^[@A-Za-z0-9][A-Za-z0-9._\-/@]*$/;

export function parseLibs(value) {
  const libs = [];
  for (const raw of String(value ?? "").split(",")) {
    const lib = raw.trim();
    if (lib === "") continue;
    if (!LIB_SHAPE.test(lib)) throw new SetupConstitutionError(`Librería no válida: «${lib}». Sin espacios ni comillas.`, 2);
    if (!libs.includes(lib)) libs.push(lib);
  }
  return libs;
}

// El mismo bloque que escribía setup-context7. El de precedencia de docs-rag usa otros delimitadores.
export function context7Block(libs) {
  return [
    CONTEXT7_START,
    "## Context7",
    "",
    "Antes de escribir código o configuración con estas librerías, consulta su documentación actual con Context7 (use context7) y respeta la versión que usa el proyecto:",
    "",
    ...libs.map((l) => `- ${l}`),
    "",
    "Context7 envía el nombre de la librería y la pregunta a un servicio de terceros: no incluyas secretos, datos personales ni código privado en una consulta.",
    CONTEXT7_END,
  ].join("\n");
}

// --- Ficheros del proyecto (copiados de setup-compliance: la skill es autocontenida) ---

// Sin git se recorren las carpetas hasta MAX_DEPTH niveles, sin ocultas ni de dependencias o build.
export const MAX_DEPTH = 3;
const SKIP_DIRS = new Set(["node_modules", "vendor", "dist", "build", "out", "target", "venv", "coverage", "__pycache__", "apm_modules", "storybook-static"]);
const skipped = (name) => name.startsWith(".") || SKIP_DIRS.has(name);

function walkFiles(root) {
  const files = [];
  let level = [""];
  for (let depth = 0; depth <= MAX_DEPTH; depth++) {
    const next = [];
    for (const rel of level) {
      let entries = [];
      try {
        entries = readdirSync(join(root, rel), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries.sort((x, y) => x.name.localeCompare(y.name))) {
        const path = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (!skipped(e.name) && depth < MAX_DEPTH) next.push(path);
        } else if (e.isFile()) files.push(path);
      }
    }
    level = next;
  }
  return files;
}

export function listProjectFiles(root) {
  let out = null;
  try {
    out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    /* sin git */
  }
  const rels = out === null ? walkFiles(root) : out.split("\0").filter(Boolean);
  return [...new Set(rels)].filter((rel) => !rel.split("/").slice(0, -1).some(skipped) && existsSync(join(root, rel))).sort();
}

// --- Manifiestos y sus comandos ---

const lockfileManager = (root, dir, table, fallback) => {
  for (const [lock, manager] of table) if (existsSync(join(root, dir, lock))) return manager;
  return fallback;
};

export function parsePackageScripts(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new SetupConstitutionError("package.json no es un JSON válido.", 3);
  }
  return data?.scripts && typeof data.scripts === "object" ? Object.keys(data.scripts) : [];
}

// Lectura sencilla de [project.scripts]. No es un parser TOML completo.
export const parsePyprojectScripts = (text) => {
  const names = [];
  let table = "";
  for (const raw of String(text).replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      table = header[1].trim();
      continue;
    }
    if (table !== "project.scripts") continue;
    const m = /^["']?([A-Za-z0-9][A-Za-z0-9._-]*)["']?\s*=/.exec(line);
    if (m) names.push(m[1]);
  }
  return names;
};

export function parseMakeTargets(text) {
  const names = new Set();
  for (const raw of String(text).replace(/\r/g, "").split("\n")) {
    const m = /^([^\s#:=%.][^\s:=%]*(?:\s+[^\s:=%]+)*)\s*:(?![=:])/.exec(raw);
    if (!m) continue;
    for (const name of m[1].split(/\s+/)) if (!name.startsWith(".") && !name.includes("%")) names.add(name);
  }
  return [...names];
}

// La lista de manifiestos compartidos vive en setup-docs-rag/scripts/manifests.mjs. Se importa en
// dinámico porque la skill puede copiarse sola, sin setup-docs-rag al lado, para probar write.
let sharedManifests = [];
try {
  ({ MANIFESTS: sharedManifests } = await import("../../setup-docs-rag/scripts/manifests.mjs"));
} catch {
  /* copia aislada de la skill: write no necesita los manifiestos */
}

const sharedByFile = new Map(sharedManifests.map((manifest) => [manifest.file, manifest]));

const READERS = {
  "package.json": (text, { root, dir }) => {
    const manager = lockfileManager(root, dir, [["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["bun.lock", "bun"], ["bun.lockb", "bun"]], "npm");
    return { manager, commands: parsePackageScripts(text).map((name) => ({ name, run: `${manager} run ${name}` })) };
  },
  "pyproject.toml": (text, { root, dir }) => {
    const manager = lockfileManager(root, dir, [["uv.lock", "uv"], ["poetry.lock", "poetry"]], null);
    return { manager, commands: parsePyprojectScripts(text).map((name) => ({ name, run: manager ? `${manager} run ${name}` : name })) };
  },
  "requirements.txt": () => ({ manager: "pip", commands: [] }),
  "go.mod": () => ({ manager: "go", commands: [] }),
  "Cargo.toml": () => ({ manager: "cargo", commands: [] }),
};

// Mismo orden que tenía la lista local: package.json, pyproject.toml, Makefile, requirements.txt, go.mod, Cargo.toml.
const sharedEntry = (file) => {
  const manifest = sharedByFile.get(file);
  return manifest ? { ...manifest, read: READERS[file] } : null;
};

const MANIFESTS = [
  sharedEntry("package.json"),
  sharedEntry("pyproject.toml"),
  {
    file: "Makefile",
    ecosystem: "make",
    read: (text) => ({ manager: "make", commands: parseMakeTargets(text).map((name) => ({ name, run: `make ${name}` })) }),
  },
  sharedEntry("requirements.txt"),
  sharedEntry("go.mod"),
  sharedEntry("Cargo.toml"),
].filter(Boolean);

export function findManifests(root, files = listProjectFiles(root)) {
  const found = [];
  for (const rel of files) {
    const index = MANIFESTS.findIndex((m) => m.file === basename(rel));
    if (index === -1) continue;
    const parts = rel.split("/");
    found.push({ rel, dir: parts.slice(0, -1).join("/"), depth: parts.length - 1, index });
  }
  found.sort((a, b) => a.depth - b.depth || a.dir.localeCompare(b.dir) || a.index - b.index);
  return found.map(({ rel, dir, index }) => ({ rel, dir, ...MANIFESTS[index] }));
}

export function readManifests(root, files = listProjectFiles(root)) {
  return findManifests(root, files).map(({ rel, dir, ecosystem, read }) => {
    try {
      const { manager, commands } = read(readFileSync(join(root, rel), "utf8"), { root, dir });
      return { file: rel, ecosystem, manager, commands };
    } catch (e) {
      return { file: rel, ecosystem, error: e instanceof SetupConstitutionError ? e.message : `No se pudo leer ${rel}.` };
    }
  });
}

// --- Estado de los ficheros ---

export function readIfExists(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

export function stripContext7(text) {
  const start = text.indexOf(CONTEXT7_START);
  const end = start === -1 ? -1 : text.indexOf(CONTEXT7_END, start);
  if (end === -1) return { rest: text, block: null };
  const stop = end + CONTEXT7_END.length;
  return { rest: text.slice(0, start) + text.slice(stop), block: text.slice(start, stop) };
}

export const hasAgentsImport = (text) => text.replace(/\r/g, "").split("\n").some((l) => l.trim() === "@AGENTS.md");

export const TOOLS = [
  ["opencode", ".opencode/agents"],
  ["claude", ".claude/agents"],
  ["cursor", ".cursor/agents"],
  ["codex", ".codex/agents"],
];

export const DOC_CANDIDATES = ["README.md", "docs/ARCHITECTURE.md", "docs/STYLE.md", "docs/COMMANDS.md"];

export function detectReport({ root }) {
  const constitution = readIfExists(join(root, "docs", "CONSTITUTION.md"));
  const agents = readIfExists(join(root, "AGENTS.md"));
  const claude = readIfExists(join(root, "CLAUDE.md"));
  const agentsParts = agents === null ? null : stripContext7(agents);
  const files = listProjectFiles(root);
  return {
    files: {
      constitution: { file: "docs/CONSTITUTION.md", state: constitution === null ? "ausente" : "existe", personalData: constitution !== null && personalDataRange(constitution) !== null },
      agents: {
        file: "AGENTS.md",
        state: agents === null || agentsParts.rest.trim() === "" ? "ausente" : "existe",
        context7: agentsParts !== null && agentsParts.block !== null,
      },
      claude: { file: "CLAUDE.md", state: claude === null ? "ausente" : "existe", importsAgents: claude !== null && hasAgentsImport(claude) },
    },
    manifests: readManifests(root, files),
    docs: DOC_CANDIDATES.filter((d) => existsSync(join(root, d))),
    tools: TOOLS.filter(([, dir]) => existsSync(join(root, dir))).map(([name]) => name),
  };
}

// --- write ---

export const DOCS = {
  constitution: { file: "docs/CONSTITUTION.md", template: "CONSTITUTION.template.md" },
  agents: { file: "AGENTS.md", template: "AGENTS.template.md" },
  claude: { file: "CLAUDE.md", template: null },
};
export const PERSONAL_DATA_TEMPLATE = join(here, "..", "..", "data-protection-guideline", "assets", "datos-personales.md");
const PERSONAL_DATA_HEADING = "Datos personales";
const FIELD_LINE = /^\s*[-*]\s+\*\*([^*:]+):\*\*(.*)$/;

const withNewline = (text) => (text.endsWith("\n") ? text : `${text}\n`);

// La carpeta de destino, o la existente más cercana, tiene que quedar dentro de la raíz una vez resueltos los enlaces simbólicos.
function assertInsideRoot(root, path) {
  let existing = dirname(path);
  while (true) {
    try {
      lstatSync(existing);
      break;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    const parent = dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  let real;
  try {
    real = realpathSync(existing);
  } catch {
    throw new SetupConstitutionError(`No se puede resolver la carpeta de destino ${existing} (¿enlace simbólico roto?).`, 2);
  }
  const out = relative(realpathSync(root), real);
  if (out === ".." || out.startsWith(`..${sep}`) || isAbsolute(out)) {
    throw new SetupConstitutionError(`La carpeta de destino ${real} queda fuera del proyecto ${root}.`, 2);
  }
}

function writeAtomic(root, path, text) {
  assertInsideRoot(root, path);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, "wx");
  } catch (e) {
    if (e.code === "EEXIST") {
      throw new SetupConstitutionError(`Ya existe ${tmp}; no se escribe nada. Bórralo y vuelve a lanzar.`, 2);
    }
    throw e;
  }
  try {
    try {
      writeFileSync(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

const headings = (text) =>
  maskCode(text.replace(/<!--[\s\S]*?-->/g, "").replace(/\r/g, ""))
    .split("\n")
    .filter((l) => /^##\s/.test(l))
    .map((l) => l.replace(/^##\s+/, "").trim());

function personalDataLabels() {
  const text = readIfExists(PERSONAL_DATA_TEMPLATE);
  if (text === null) {
    throw new SetupConstitutionError(`No se encuentra la plantilla de data-protection-guideline en ${PERSONAL_DATA_TEMPLATE}. Ejecuta apm install.`, 3);
  }
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .map((l) => FIELD_LINE.exec(l))
    .filter(Boolean)
    .map((m) => m[1].trim());
}

// Rango [start, end) de `## Datos personales` en el texto, o null.
function personalDataRange(text) {
  const masked = maskCode(text);
  const re = /^##[ \t]+(.+?)[ \t]*$/gm;
  let m;
  while ((m = re.exec(masked))) {
    if (m[1].toLowerCase() === PERSONAL_DATA_HEADING.toLowerCase()) {
      const next = /^##[ \t]/gm;
      next.lastIndex = m.index + m[0].length;
      const n = next.exec(masked);
      return [m.index, n ? n.index : text.length];
    }
  }
  return null;
}

const blank = (s) => s.replace(/[^\n]/g, " ");

// Sustituye por espacios, sin cambiar la longitud, los bloques de código y el código en línea.
function maskCode(text) {
  let out = "";
  let fence = null;
  for (const line of text.split("\n")) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      out += blank(line);
      if (m && m[1][0] === fence.char && m[1].length >= fence.len && /^\s*$/.test(line.slice(m[0].length))) fence = null;
    } else if (m) {
      fence = { char: m[1][0], len: m[1].length };
      out += blank(line);
    } else out += line;
    out += "\n";
  }
  out = out.slice(0, -1);
  // El código en línea acaba en su párrafo: no cruza una línea en blanco ni un encabezado.
  return out.replace(/(`+)((?:(?!\n[ \t]*\n|\n {0,3}#{1,6}(?:[ \t]|\n|$))[\s\S])*?[^`])\1(?!`)/g, (all) => blank(all));
}

// Destinos de los enlaces [texto](destino "título") con su posición. El destino acaba en el `)` que equilibra los paréntesis.
function linkTargets(text) {
  const found = [];
  const open = /\[[^\]]*\]\(/g;
  let m;
  while ((m = open.exec(text))) {
    let i = open.lastIndex;
    while (/\s/.test(text[i] ?? "")) i++;
    const start = i;
    let target;
    if (text[i] === "<") {
      const end = text.indexOf(">", i);
      if (end === -1) continue;
      target = text.slice(i + 1, end);
      i = end + 1;
    } else {
      let depth = 0;
      while (i < text.length && !/\s/.test(text[i])) {
        if (text[i] === "(") depth++;
        else if (text[i] === ")") {
          if (depth === 0) break;
          depth--;
        }
        i++;
      }
      target = text.slice(start, i);
    }
    while (/\s/.test(text[i] ?? "")) i++;
    if (text[i] === '"') {
      const end = text.indexOf('"', i + 1);
      if (end === -1) continue;
      i = end + 1;
      while (/\s/.test(text[i] ?? "")) i++;
    }
    if (text[i] !== ")" || target === "") continue;
    found.push({ target, index: m.index });
  }
  return found;
}

function linkProblems(text, root, file, { agentsIntro = false } = {}) {
  const problems = [];
  const dir = dirname(join(root, file));
  const clean = maskCode(text);
  const firstSection = clean.search(/^##[ \t]/m);
  const resolveLink = (target) => {
    if (/^([a-z][a-z0-9+.-]*:|#)/i.test(target)) return null;
    const raw = target.replace(/#.*$/, "");
    if (raw === "") return null;
    let path = raw;
    try {
      path = decodeURIComponent(raw);
    } catch {
      /* un % que no se decodifica: se comprueba tal como está escrito */
    }
    return resolve(dir, path);
  };
  const links = linkTargets(clean);
  for (const { target } of links) {
    const abs = resolveLink(target);
    if (abs === null) continue;
    const inside = relative(root, abs);
    if (inside.startsWith("..") || !existsSync(abs)) problems.push(`El enlace ${target} no apunta a un fichero ni a una carpeta que exista dentro del proyecto.`);
  }
  if (agentsIntro) {
    const intro = links.filter((l) => firstSection === -1 || l.index < firstSection).map((l) => resolveLink(l.target));
    if (!intro.some((abs) => abs === join(root, "docs", "CONSTITUTION.md"))) problems.push("Falta el enlace a docs/CONSTITUTION.md antes de la primera sección.");
  }
  return problems;
}

const firstTitle = (text) => maskCode(text.replace(/\r/g, "")).split("\n").find((l) => /^#\s/.test(l))?.trim() ?? null;

// Texto de cada sección `##` hasta la siguiente, sin comentarios.
function sectionTexts(text) {
  const visible = text.replace(/<!--[\s\S]*?-->/g, (c) => blank(c));
  const masked = maskCode(visible);
  const out = new Map();
  const re = /^##[ \t]+(.+?)[ \t]*$/gm;
  const marks = [...masked.matchAll(re)];
  marks.forEach((m, k) => {
    const from = m.index + m[0].length;
    const to = k + 1 < marks.length ? marks[k + 1].index : visible.length;
    if (!out.has(m[1])) out.set(m[1], visible.slice(from, to));
  });
  return out;
}

export function validateContent({ root, doc, body }) {
  const { file, template } = DOCS[doc];
  const problems = [];
  const templateText = readFileSync(join(ASSETS_DIR, template), "utf8");
  const required = headings(templateText);
  const present = headings(body);
  for (const h of required) if (!present.includes(h)) problems.push(`Falta la sección ## ${h}.`);
  const texts = sectionTexts(body);
  for (const h of required) if (texts.has(h) && texts.get(h).trim() === "") problems.push(`La sección ## ${h} está vacía.`);
  if (doc === "agents") {
    const title = firstTitle(templateText);
    if (title !== null && firstTitle(body) === title) problems.push(`Queda el título de la plantilla: ${title}`);
  }

  const range = doc === "constitution" ? personalDataRange(body) : null;
  if (range) {
    const section = body.slice(range[0], range[1]).replace(/<!--[\s\S]*?-->/g, "");
    const labels = new Set(section.split("\n").map((l) => FIELD_LINE.exec(l)).filter(Boolean).map((m) => m[1].trim()));
    for (const label of personalDataLabels()) if (!labels.has(label)) problems.push(`Falta el campo «${label}» en ## ${PERSONAL_DATA_HEADING}.`);
  }

  for (const c of body.matchAll(/<!--[\s\S]*?-->/g)) {
    const summary = c[0].replace(/\s+/g, " ").slice(0, 60);
    if (!range || c.index < range[0] || c.index >= range[1]) {
      problems.push(`Queda un comentario HTML: ${summary}`);
      continue;
    }
    const comments = /<!--[\s\S]*?-->/g;
    const before = body.slice(body.lastIndexOf("\n", c.index - 1) + 1, c.index).replace(comments, "");
    const end = c.index + c[0].length;
    const stop = body.indexOf("\n", end);
    const after = body.slice(end, stop === -1 ? undefined : stop).replace(comments, "");
    const field = FIELD_LINE.exec(before);
    if (!field || field[2].trim() !== "" || after.trim() !== "") problems.push(`Queda un comentario HTML que no es todo el valor de un campo: ${summary}`);
  }

  problems.push(...linkProblems(body, root, file, { agentsIntro: doc === "agents" }));
  return problems;
}

function writeClaude(root, libs = []) {
  const { file } = DOCS.claude;
  if (!existsSync(join(root, ".claude", "agents"))) return "omitido";
  const agents = readIfExists(join(root, "AGENTS.md"));
  if (agents === null || stripContext7(agents).rest.trim() === "") {
    throw new SetupConstitutionError("AGENTS.md falta o solo tiene el bloque de Context7: créalo antes que CLAUDE.md.", 2);
  }
  const path = join(root, file);
  const current = readIfExists(path);
  if (current === null) {
    const tail = libs.length ? `\n${context7Block(libs)}\n` : "";
    writeAtomic(root, path, `@AGENTS.md\n${tail}`);
    return "creado";
  }
  if (hasAgentsImport(current)) return "conservado";
  if (realpathSync(path) === realpathSync(join(root, "AGENTS.md"))) return "conservado";
  writeAtomic(root, path, `@AGENTS.md\n\n${current}`);
  return "actualizado";
}

export function writeDoc({ root, doc, body, libs = [] }) {
  if (!Object.hasOwn(DOCS, doc)) throw new SetupConstitutionError(`--doc tiene que ser uno de: ${Object.keys(DOCS).join(", ")}.`, 2);
  const { file } = DOCS[doc];
  if (doc === "claude") return { doc, file, result: writeClaude(root, libs) };
  const path = join(root, file);
  const current = readIfExists(path);
  const parts = current === null ? null : stripContext7(current);
  if (current !== null && (doc === "constitution" || parts.rest.trim() !== "")) return { doc, file, result: "conservado" };
  const problems = validateContent({ root, doc, body });
  if (problems.length) throw new SetupConstitutionError(`${file} rechazado:\n${problems.map((p) => `- ${p}`).join("\n")}`, 2);
  // Un bloque que ya estaba se reengancha tal cual. --libs solo crea el bloque si el fichero no lo tenía.
  const block = parts?.block ?? (doc === "agents" && libs.length ? context7Block(libs) : null);
  const text = block ? `${body.trimEnd()}\n\n${block}\n` : withNewline(body);
  writeAtomic(root, path, text);
  return { doc, file, result: "creado" };
}

// --- Órdenes ---

export const USAGE = [
  "Uso: setup-constitution.mjs <detect|write> [opciones]",
  "  detect                                          Estado de los ficheros, manifiestos, documentos y herramientas (JSON). No escribe nada.",
  "  write --doc constitution|agents --from FICHERO  Crea el documento si falta.",
  "  write --doc claude                              Crea CLAUDE.md con @AGENTS.md, o añade la línea, si Claude Code está instalado.",
  "Opciones: --root RUTA   --libs a,b,c (con write de agents o claude, crea el bloque Context7 si el fichero no lo tenía)",
].join("\n");

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { command, root: null, doc: null, from: null, libs: null };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--root" || a === "--doc" || a === "--from" || a === "--libs") {
      const value = rest[++i];
      if (value === undefined || value === "" || value.startsWith("--")) throw new SetupConstitutionError(`${a} necesita un valor.`, 2);
      opts[a.slice(2)] = value;
    } else throw new SetupConstitutionError(`Argumento desconocido: ${a}\n${USAGE}`, 2);
  }
  return opts;
}

function resolveRoot(opts) {
  if (opts.root) return resolve(opts.root);
  try {
    const out = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: process.cwd(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.trim() || process.cwd();
  } catch {
    return process.cwd();
  }
}

export function run(argv) {
  const opts = parseArgs(argv);
  if (!["detect", "write"].includes(opts.command)) throw new SetupConstitutionError(USAGE, 2);
  const root = resolveRoot(opts);
  if (opts.command === "detect") return JSON.stringify(detectReport({ root }), null, 2);
  if (!opts.doc || !Object.hasOwn(DOCS, opts.doc)) {
    throw new SetupConstitutionError(`Falta --doc con uno de: ${Object.keys(DOCS).join(", ")}.`, 2);
  }
  const libs = opts.libs === null ? [] : parseLibs(opts.libs);
  let body = "";
  if (opts.doc !== "claude") {
    if (!opts.from) throw new SetupConstitutionError("Falta --from con el fichero que trae el contenido.", 2);
    const text = readIfExists(resolve(opts.from));
    if (text === null) throw new SetupConstitutionError(`No existe el fichero ${opts.from}.`, 2);
    body = text.replace(/\r/g, "");
  }
  return JSON.stringify(writeDoc({ root, doc: opts.doc, body, libs }), null, 2);
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  try {
    console.log(run(process.argv.slice(2)));
  } catch (e) {
    console.error(e.message);
    process.exit(e instanceof SetupConstitutionError ? e.code : 1);
  }
}
