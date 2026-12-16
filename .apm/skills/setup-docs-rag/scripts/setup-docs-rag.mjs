#!/usr/bin/env node
// RAG local de documentación: inventario con versiones, índice en Qdrant y MCP docs-rag.
// El script escribe JSON y nunca pregunta: la skill habla con la persona.
import { execFile as execFileCb, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, renameSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFile = promisify(execFileCb);
const here = dirname(fileURLToPath(import.meta.url));

export class SetupDocsRagError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

export const RAG_DIR = ".docs-rag";
export const INVENTORY_FILE = "inventory.json";
export const REQUEST_FILE = "request.json";
// Lo que deja cada reindexado: una línea por ejecución, el resumen de la última y el candado de turno.
export const REINDEX_LOG_FILE = "reindex.log";
export const REINDEX_STATE_FILE = "reindex.state";
const REINDEX_LOCK_FILE = "reindex.lock";
// El formato anterior (claves en español). El indexador lo migra; aquí solo se detecta.
export const LEGACY_INVENTORY_FILE = "inventario.json";
// Las funciones de registro y borrado de servidores devuelven el resultado en español.
const RESULT = { cambiado: "changed", igual: "unchanged", ausente: "missing" };
const resultInEnglish = (result) => RESULT[result] ?? result;
export const QDRANT_CONTAINER = "docs-rag-qdrant";
export const QDRANT_IMAGE = "qdrant/qdrant:v1.20.2";
export const QDRANT_URL = "http://localhost:6333";
export const EMBED_MODEL = "nomic-embed-text";
export const APP_SOURCE = join(here, "docs_rag");

// --- Manifiestos, perfiles y configs ---

export const PROFILES_PATH = join(here, "..", "assets", "library-profiles.json");

export function loadProfiles(path = PROFILES_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

// El MCP de documentación local de este proyecto. El remoto (`context7`) lo registra `apm install`
// en la config del proyecto: esta skill no lo toca, convive con docs-rag (ver el bloque de precedencia).
export const DOCS_RAG_SERVER = "docs-rag";

// projectConfigFile es la config del proyecto, donde `apm install` escribe los MCP del paquete y esta
// skill registra docs-rag. Ninguna config de usuario se lee ni se escribe.
export const TOOLS = {
  opencode: {
    name: "opencode",
    agentsDir: ".opencode/agents",
    projectConfigFile: "opencode.json",
    format: "opencode",
    ruleFile: "AGENTS.md",
  },
  cursor: {
    name: "Cursor",
    agentsDir: ".cursor/agents",
    projectConfigFile: ".cursor/mcp.json",
    format: "json",
    ruleFile: "AGENTS.md",
  },
  claude: {
    name: "Claude Code",
    agentsDir: ".claude/agents",
    projectConfigFile: ".mcp.json",
    format: "json",
    ruleFile: "CLAUDE.md",
  },
  codex: {
    name: "Codex",
    agentsDir: ".codex/agents",
    projectConfigFile: ".codex/config.toml",
    format: "toml",
    ruleFile: "AGENTS.md",
  },
};

// Un nombre de librería acaba en una regla de Markdown: nada de espacios, comillas ni acentos graves.
const LIB_SHAPE = /^[@A-Za-z0-9][A-Za-z0-9._\-/@]*$/;

export function parseLibs(value) {
  const libs = [];
  for (const raw of String(value ?? "").split(",")) {
    const lib = raw.trim();
    if (lib === "") continue;
    if (!LIB_SHAPE.test(lib)) throw new SetupDocsRagError(`Librería no válida: «${lib}». Sin espacios ni comillas.`, 2);
    if (!libs.includes(lib)) libs.push(lib);
  }
  return libs;
}

// --- Dependencias ---

export function parsePackageJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new SetupDocsRagError("package.json no es un JSON válido.", 3);
  }
  const names = new Set();
  for (const key of ["dependencies", "devDependencies"]) {
    if (data?.[key] && typeof data[key] === "object") for (const name of Object.keys(data[key])) names.add(name);
  }
  return [...names];
}

export function parseRequirements(text) {
  const names = new Set();
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#") || line.startsWith("-") || /^[a-z][a-z+.-]*:\/\//i.test(line)) continue;
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line);
    if (m) names.add(normalizePy(m[1]));
  }
  return [...names];
}

// Lectura sencilla de pyproject.toml: [project].dependencies y las tablas de Poetry. No es un parser TOML completo.
export function parsePyproject(text) {
  const names = new Set();
  const lines = String(text).replace(/\r/g, "").split("\n");
  let table = "";
  let inArray = false;
  for (const raw of lines) {
    const line = raw.trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header && !inArray) {
      table = header[1].trim();
      continue;
    }
    if (table === "project") {
      if (!inArray && /^dependencies\s*=\s*\[/.test(line)) inArray = true;
      if (inArray) {
        for (const m of line.matchAll(/["']([A-Za-z0-9][A-Za-z0-9._-]*)[^"']*["']/g)) names.add(normalizePy(m[1]));
        if (/\]/.test(line.replace(/["'][^"']*["']/g, ""))) inArray = false;
      }
    } else if (/^tool\.poetry\.(group\.[^.]+\.)?dependencies$/.test(table)) {
      const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/.exec(line);
      if (m && m[1].toLowerCase() !== "python") names.add(normalizePy(m[1]));
    }
  }
  return [...names];
}

export function parseGoMod(text) {
  const names = new Set();
  let inBlock = false;
  for (const raw of String(text).replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    if (/^require\s*\($/.test(line)) {
      inBlock = true;
      continue;
    }
    if (inBlock && line === ")") {
      inBlock = false;
      continue;
    }
    const single = /^require\s+(\S+)\s+v\S+/.exec(line);
    const inside = inBlock ? /^(\S+)\s+v\S+/.exec(line) : null;
    const m = single ?? inside;
    if (m && !/\/\/\s*indirect/.test(line)) names.add(m[1]);
  }
  return [...names];
}

export function parseCargo(text) {
  const names = new Set();
  let table = "";
  for (const raw of String(text).replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      table = header[1].trim();
      const inline = /^(?:dependencies|dev-dependencies)\.([A-Za-z0-9_-]+)$/.exec(table);
      if (inline) names.add(inline[1]);
      continue;
    }
    if (table === "dependencies" || table === "dev-dependencies") {
      const m = /^([A-Za-z0-9_-]+)(?:\.workspace)?\s*=/.exec(line);
      if (m) names.add(m[1]);
    }
  }
  return [...names];
}

export const MANIFESTS = [
  { file: "package.json", ecosystem: "npm", parse: parsePackageJson },
  { file: "requirements.txt", ecosystem: "python", parse: parseRequirements },
  { file: "pyproject.toml", ecosystem: "python", parse: parsePyproject },
  { file: "go.mod", ecosystem: "go", parse: parseGoMod },
  { file: "Cargo.toml", ecosystem: "rust", parse: parseCargo },
];

// Todo se sugiere salvo lo que está en la lista de descartes (con su motivo).
export function classify(profiles, name) {
  for (const { why, match } of profiles.skip) {
    if (match.some((p) => new RegExp(p).test(name))) return { status: "descartada", why };
  }
  return { status: "sugerida", why: "Dependencia directa del proyecto." };
}

// Un proyecto suele tener su package.json (o similar) en una subcarpeta: app/, desktop/, packages/x…
// Sin git se recorren las carpetas hasta MAX_DEPTH niveles.
export const MAX_DEPTH = 3;
const SKIP_DIRS = new Set(["node_modules", "vendor", "dist", "build", "out", "target", "venv", "coverage", "__pycache__", "apm_modules", "storybook-static"]);

const skipped = (name) => name.startsWith(".") || SKIP_DIRS.has(name);

// Carpetas del proyecto (relativas a la raíz), la raíz primero y por niveles. Sin ocultas ni de dependencias o build.
export function projectDirs(root, maxDepth = MAX_DEPTH) {
  const dirs = [""];
  let level = [""];
  for (let depth = 1; depth <= maxDepth; depth++) {
    const next = [];
    for (const rel of level) {
      let entries = [];
      try {
        entries = readdirSync(join(root, rel), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries.sort((x, y) => x.name.localeCompare(y.name))) {
        if (!e.isDirectory() || skipped(e.name)) continue;
        next.push(rel ? `${rel}/${e.name}` : e.name);
      }
    }
    dirs.push(...next);
    level = next;
  }
  return dirs;
}

// Rutas (relativas a la raíz) de los manifiestos que git conoce, a cualquier profundidad y sin lo que .gitignore ignora.
// Devuelve null si la raíz no es un repositorio git o git no está instalado.
function gitManifests(root) {
  let out;
  try {
    out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...MANIFESTS.map((m) => `:(glob)**/${m.file}`)], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
  return out.split("\0").filter(Boolean);
}

// Manifiestos del proyecto: [{rel, ecosystem, parse}], la raíz primero, luego por nivel, carpeta y orden de MANIFESTS.
export function findManifests(root) {
  const fromGit = gitManifests(root);
  const rels = fromGit ?? projectDirs(root).flatMap((dir) => MANIFESTS.map(({ file }) => (dir ? `${dir}/${file}` : file)));
  const found = [];
  for (const rel of new Set(rels)) {
    const parts = rel.split("/");
    const index = MANIFESTS.findIndex((m) => m.file === parts[parts.length - 1]);
    if (index === -1 || parts.slice(0, -1).some(skipped) || !existsSync(join(root, rel))) continue;
    found.push({ rel, dir: parts.slice(0, -1).join("/"), depth: parts.length - 1, index });
  }
  found.sort((a, b) => a.depth - b.depth || a.dir.localeCompare(b.dir) || a.index - b.index);
  return found.map(({ rel, index }) => ({ rel, ...MANIFESTS[index] }));
}

// --- Documentación del propio proyecto ---

// Todos los .md, .mdx y .rst que git conoce, a cualquier profundidad: el README de la raíz, los de las
// subcarpetas, docs/, CONTRIBUTING, GLOSSARY y las ADR, estén donde estén. Fuera: lo que dice
// projectDocExcluded y lo que pasa de 512 KB.
export const MAX_DOC_BYTES = 512 * 1024;
const DOC_EXTS = new Set([".md", ".mdx", ".rst"]);
const DOC_GLOBS = [":(glob)**/*.md", ":(glob)**/*.mdx", ":(glob)**/*.rst"];

// Exclusiones por nombre y por carpeta, en un solo sitio. Por nombre: AGENTS.md, CLAUDE.md, CHANGELOG,
// CHANGES y HISTORY con cualquier extensión, LICENSE y NOTICE, y .env*. Por carpeta: las ocultas,
// node_modules/, apm_modules/ y las de tests y datos de prueba, a cualquier nivel. Un fichero en una
// carpeta excluida no entra aunque su nombre sea válido, y uno con nombre excluido no entra aunque su
// carpeta sea válida.
const DOC_SKIP_DIRS = new Set(["node_modules", "apm_modules", "test", "tests", "fixtures", "__snapshots__"]);
const DOC_SKIP_NAMES = /^(?:AGENTS|CLAUDE)\.md$|^(?:CHANGELOG|CHANGES|HISTORY|LICENSE|NOTICE)(?:\..+)?$|^\.env/i;
const docDirExcluded = (name) => name.startsWith(".") || DOC_SKIP_DIRS.has(name);

// true si el camino queda fuera de la lista: por el nombre del fichero o por alguna carpeta del recorrido.
function projectDocExcluded(rel) {
  const parts = rel.split("/");
  if (DOC_SKIP_NAMES.test(parts.pop())) return true;
  return parts.some(docDirExcluded);
}

// Rutas (relativas a la raíz) de los ficheros de documentación que git conoce, a cualquier profundidad
// y sin lo que .gitignore ignora. Devuelve null si la raíz no es un repositorio git o git no está.
function gitProjectDocs(root) {
  let out;
  try {
    out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...DOC_GLOBS], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
  return out.split("\0").filter(Boolean);
}

// Sin git: el mismo recorrido por carpetas que findManifests (readdirSync, carpeta a carpeta), a
// cualquier profundidad y bajando solo por carpetas válidas, con las mismas exclusiones de nombre y
// de carpeta: da la misma lista que git.
function walkProjectDocs(root, dir = "", files = []) {
  let entries = [];
  try {
    entries = readdirSync(join(root, dir), { withFileTypes: true });
  } catch {
    return files;
  }
  for (const e of entries.sort((x, y) => x.name.localeCompare(y.name))) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!docDirExcluded(e.name)) walkProjectDocs(root, rel, files);
    } else if (e.isFile() && DOC_EXTS.has(extname(e.name)) && !projectDocExcluded(rel)) files.push(rel);
  }
  return files;
}

export function projectDocFiles(root) {
  const fromGit = gitProjectDocs(root);
  const rels = fromGit ?? walkProjectDocs(root);
  const files = [];
  for (const rel of new Set(rels)) {
    if (projectDocExcluded(rel)) continue;
    let size;
    try {
      size = statSync(join(root, rel)).size;
    } catch {
      continue;
    }
    if (size <= MAX_DOC_BYTES) files.push(rel);
  }
  return files.sort();
}

// Huella del contenido de los ficheros del proyecto: es la `version` del paquete «project», para que
// reindex_plan lo trate como cualquier paquete (mismo contenido → unchanged). Un fichero ilegible se
// salta: el indexador avisa de él.
// El indexador de Python lee los ficheros con CRLF ya convertido a LF y hashea ese texto: aquí se
// normaliza igual antes de hashear.
const lfText = (text) => text.replace(/\r\n/g, "\n");

export function projectVersion(root, files) {
  const hash = createHash("sha256");
  for (const rel of files) {
    const text = readText(join(root, rel));
    if (text !== null) hash.update(`${rel}\0${lfText(text)}`);
  }
  return hash.digest("hex").slice(0, 16);
}

// --- Herramientas presentes ---

export function toolsPresent(root, exists = existsSync) {
  return Object.entries(TOOLS)
    .filter(([, t]) => exists(join(root, t.agentsDir)))
    .map(([tool]) => tool);
}

// --- Escritura y lectura de configs ---

function readIfExists(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

// Clave que agrupa los servidores MCP en cada formato JSON.
export const serversKey = (format) => (format === "opencode" ? "mcp" : "mcpServers");

function parseJsonFile(text, file) {
  if (text === null || text.trim() === "") return {};
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new SetupDocsRagError(`${file} no es un JSON válido: no se toca. Arréglalo y repite.`, 3);
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new SetupDocsRagError(`${file} no es un objeto JSON: no se toca.`, 3);
  }
  return data;
}

// Devuelve {text, result}. Solo cambia la clave del servidor; los demás MCP y claves quedan como estaban.
export function setServerJson(text, entry, file, name, key = "mcpServers") {
  const data = parseJsonFile(text, file);
  if (data[key] !== undefined && (data[key] === null || typeof data[key] !== "object" || Array.isArray(data[key]))) {
    throw new SetupDocsRagError(`${file}: «${key}» no es un objeto: no se toca.`, 3);
  }
  const current = data[key]?.[name];
  if (current !== undefined && JSON.stringify(current) === JSON.stringify(entry)) return { text, result: "igual" };
  data[key] = { ...(data[key] ?? {}), [name]: entry };
  return { text: `${JSON.stringify(data, null, 2)}\n`, result: "cambiado" };
}

export function removeServerJson(text, file, name, key = "mcpServers") {
  if (text === null) return { text: null, result: "ausente" };
  const data = parseJsonFile(text, file);
  if (!data[key] || typeof data[key] !== "object" || !(name in data[key])) return { text, result: "igual" };
  delete data[key][name];
  if (Object.keys(data[key]).length === 0) delete data[key];
  if (Object.keys(data).length === 0) return { text: "", result: "cambiado" };
  return { text: `${JSON.stringify(data, null, 2)}\n`, result: "cambiado" };
}

// --- opencode.jsonc: solo se lee ---

// Quita los comentarios de un JSONC sin tocar lo que va dentro de las cadenas.
const stripJsonComments = (text) => text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, string) => string ?? "");

// ¿Declara `name` el opencode.jsonc que hay junto a este opencode.json?
function jsoncDeclares(jsonPath, name) {
  const text = readIfExists(`${jsonPath}c`);
  return text !== null && new RegExp(`"${name}"\\s*:\\s*\\{`).test(stripJsonComments(text));
}

// Avisos para la persona: la skill no escribe en un .jsonc, y opencode lee los dos ficheros.
export function jsoncNotes(jsonPath, file) {
  return jsoncDeclares(jsonPath, DOCS_RAG_SERVER)
    ? [`${file}c declara ${DOCS_RAG_SERVER} y no se modifica. opencode lee ese fichero además de ${file}: revísalo y quítalo a mano.`]
    : [];
}

// --- Config TOML (Codex) ---

// Marca cada línea que abre una tabla [x] fuera de cadenas multilínea.
function tableHeaders(lines) {
  let quote = null;
  return lines.map((line) => {
    if (quote) {
      if (line.includes(quote)) quote = null;
      return null;
    }
    const open = /("""|''')/.exec(line);
    if (open && line.split(open[1]).length % 2 === 0) quote = open[1];
    const m = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
    return !open && m ? m[1] : null;
  });
}

// En TOML el nombre va entre comillas si lleva guion: [mcp_servers."docs-rag"].
const tomlKey = (name) => (/^[A-Za-z0-9_]+$/.test(name) ? name : `"${name}"`);
const isOurs = (header, name) => {
  const base = `mcp_servers.${tomlKey(name)}`;
  return header === base || header.startsWith(`${base}.`);
};

function dropServerToml(lines, name) {
  const headers = tableHeaders(lines);
  const out = [];
  let skipping = false;
  lines.forEach((line, i) => {
    if (headers[i] !== null) skipping = isOurs(headers[i], name);
    if (!skipping) out.push(line);
  });
  while (out.length && out[out.length - 1].trim() === "") out.pop();
  return out;
}

const tomlString = (value) => JSON.stringify(String(value));

// Tabla TOML de un servidor stdio: command, args y, si hay, env.
export function tomlStdioBlock(name, { command, args = [], env = {} }) {
  const body = [`[mcp_servers.${tomlKey(name)}]`, `command = ${tomlString(command)}`, `args = [${args.map(tomlString).join(", ")}]`];
  const vars = Object.entries(env);
  if (vars.length) body.push(`env = { ${vars.map(([k, v]) => `${k} = ${tomlString(v)}`).join(", ")} }`);
  return body;
}

// Sustituye (o añade) la tabla del servidor `name` por las líneas `block`. Las demás tablas quedan igual.
export function setServerTomlBlock(text, name, block) {
  const eol = text?.includes("\r\n") ? "\r\n" : "\n";
  const lines = (text ?? "").replace(/\r\n/g, "\n").split("\n");
  const kept = dropServerToml(lines, name);
  const next = [...kept, ...(kept.length ? [""] : []), ...block].join("\n") + "\n";
  const out = next.replace(/\n/g, eol);
  return { text: out, result: out === text ? "igual" : "cambiado" };
}

export function removeServerToml(text, name) {
  if (text === null) return { text: null, result: "ausente" };
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const kept = dropServerToml(lines, name);
  const out = kept.length ? kept.join("\n").replace(/\n/g, eol) + eol : "";
  return { text: out, result: out === text ? "igual" : "cambiado" };
}

// --- Bloque de precedencia (delimitadores propios) ---

// Los delimitadores son propios y distintos de los del bloque de librerías «Context7»
// (delivery-workflow:context7), que es de otra skill: este script no lo toca.
export const PRECEDENCE_START = "<!-- delivery-workflow:docs-precedencia -->";
export const PRECEDENCE_END = "<!-- /delivery-workflow:docs-precedencia -->";

export function precedenceBlock() {
  return [
    PRECEDENCE_START,
    "## Precedencia de documentación",
    "",
    "Toda dependencia indexada en el RAG local se consulta en `docs-rag`, el MCP de este proyecto. `context7` respalda lo que el índice no cubra.",
    "",
    "Para una pregunta sobre la documentación del propio proyecto, primero `query_docs` con el paquete `project:<nombre del repositorio>` y después se lee del fichero `source` el rango de `lines` que devuelve.",
    "",
    "Quien consulte `context7` con `docs-rag` activo dice en su respuesta qué paquete consultó y por qué: no está indexado, la versión indexada es distinta a la del proyecto o no tiene documentación descargable. Si el motivo es que el índice está desactualizado, recomienda lanzar `/setup-docs-rag`, cuyo `apply` solo indexa lo que cambió.",
    PRECEDENCE_END,
  ].join("\n");
}

function findBlock(text) {
  const start = text.indexOf(PRECEDENCE_START);
  if (start === -1) return null;
  const endAt = text.indexOf(PRECEDENCE_END, start);
  if (endAt === -1) return null;
  return { start, end: endAt + PRECEDENCE_END.length };
}

// Sustituye el bloque ya presente (un segundo apply lo reemplaza) o lo añade al final del fichero.
export function setPrecedence(text) {
  const block = precedenceBlock();
  if (text === null || text.trim() === "") return { text: `${block}\n`, result: "cambiado" };
  const found = findBlock(text);
  if (found) {
    const next = text.slice(0, found.start) + block + text.slice(found.end);
    return { text: next, result: next === text ? "igual" : "cambiado" };
  }
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const sep = text.endsWith("\n") ? eol : eol + eol;
  return { text: `${text}${sep}${block.replace(/\n/g, eol)}${eol}`, result: "cambiado" };
}

// Retira el bloque de precedencia; el resto del fichero queda como estaba.
export function removePrecedence(text) {
  if (text === null) return { text: null, result: "ausente" };
  const found = findBlock(text);
  if (!found) return { text, result: "igual" };
  const before = text.slice(0, found.start).replace(/\s+$/, "");
  const after = text.slice(found.end).replace(/^\s+/, "");
  const joined = before && after ? `${before}\n\n${after}` : before || after;
  return { text: joined ? `${joined.replace(/\n*$/, "")}\n` : "", result: "cambiado" };
}

// --- Estado de docs-rag en la config del proyecto ---

// ¿Declara este texto de config el servidor `name`? Un JSON que no se entiende cuenta como no registrado.
export function serverRegistered(text, format, name) {
  if (text === null) return false;
  if (format === "toml") return tableHeaders(text.replace(/\r\n/g, "\n").split("\n")).some((h) => h !== null && isOurs(h, name));
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return false;
  }
  return data?.[serversKey(format)]?.[name] !== undefined;
}

// ¿Está docs-rag registrado en la config del proyecto de la herramienta?
export function docsRagRegistered(root, tool) {
  const t = TOOLS[tool];
  return serverRegistered(readIfExists(join(root, t.projectConfigFile)), t.format, DOCS_RAG_SERVER);
}

// Quita el servidor `name` del archivo de config `path` y borra el archivo si se queda vacío. Devuelve {file, result}.
export function removeServerFromFile(path, tool, file, name) {
  const { format } = TOOLS[tool];
  const { text, result } = format === "toml" ? removeServerToml(readIfExists(path), name) : removeServerJson(readIfExists(path), file, name, serversKey(format));
  if (result === "cambiado") {
    if (text === "") rmSync(path, { force: true });
    else writeAtomic(path, text);
  }
  return { file, result };
}

// --- Versiones ---

// Primera versión numérica de un rango («^19.0.0» → 19.0.0, «>=3.12» → 3.12). exact si el rango fija una sola versión.
export function versionFromRange(range) {
  const text = String(range ?? "").trim();
  const m = /(\d+(?:\.\d+){0,3})/.exec(text);
  if (!m) return null;
  const exact = /^(?:==|=)?\s*v?\d+(?:\.\d+){2,3}$/.test(text);
  return { version: m[1], exact };
}

const normalizePy = (name) => name.toLowerCase().replace(/[_.]+/g, "-");

// package-lock.json v1, v2 y v3: solo las dependencias de primer nivel.
export function parsePackageLock(text) {
  const data = JSON.parse(text);
  const out = new Map();
  if (data.packages) {
    for (const [key, info] of Object.entries(data.packages)) {
      const m = /^node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(key);
      if (m && info?.version) out.set(m[1], info.version);
    }
  } else if (data.dependencies) {
    for (const [name, info] of Object.entries(data.dependencies)) if (info?.version) out.set(name, info.version);
  }
  return out;
}

// pnpm-lock.yaml: importers['.'] (v6 y v9) o las secciones de primer nivel (v5). Lectura por líneas, sin YAML completo.
export function parsePnpmLock(text) {
  const out = new Map();
  const lines = String(text).replace(/\r/g, "").split("\n");
  let section = null;
  let inImporterRoot = false;
  let pending = null;
  for (const line of lines) {
    if (/^\S/.test(line)) {
      section = line.replace(/:.*$/, "");
      inImporterRoot = false;
      continue;
    }
    if (section === "importers") {
      const imp = /^ {2}(['"]?)([^\s'":][^'":]*)\1:\s*$/.exec(line);
      if (imp) {
        inImporterRoot = imp[2] === ".";
        continue;
      }
      if (!inImporterRoot) continue;
      const dep = /^ {6}(['"]?)(@?[^'":]+)\1:\s*$/.exec(line);
      if (dep) {
        pending = dep[2];
        continue;
      }
      const ver = /^ {8}version:\s*['"]?([^\s('"]+)/.exec(line);
      if (ver && pending) {
        out.set(pending, ver[1]);
        pending = null;
      }
    } else if (section === "dependencies" || section === "devDependencies") {
      const v5 = /^ {2}(['"]?)(@?[^'":]+)\1:\s*['"]?(\d[^\s('"]*)/.exec(line);
      if (v5) out.set(v5[2], v5[3]);
    }
  }
  return out;
}

// yarn.lock v1 («version "x"») y berry («version: x»). Devuelve nombre → versión (la primera entrada del nombre).
export function parseYarnLock(text) {
  const out = new Map();
  const lines = String(text).replace(/\r/g, "").split("\n");
  let names = [];
  for (const line of lines) {
    if (/^\S/.test(line) && line.trim().endsWith(":") && !line.startsWith("#") && !line.startsWith("__metadata")) {
      names = line
        .slice(0, -1)
        .split(",")
        .map((s) => s.trim().replace(/^"|"$/g, ""))
        .map((spec) => {
          const at = spec.lastIndexOf("@");
          return at > 0 ? spec.slice(0, at) : spec;
        });
      continue;
    }
    const v = /^\s+version:?\s+"?([^"\s]+)"?/.exec(line);
    if (v && names.length) {
      for (const n of names) if (!out.has(n)) out.set(n, v[1]);
      names = [];
    }
  }
  return out;
}

// uv.lock, poetry.lock y Cargo.lock: bloques [[package]] con name y version.
export function parseTomlPackages(text, normalize = (n) => n) {
  const out = new Map();
  let name = null;
  for (const raw of String(text).replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    if (line === "[[package]]") {
      name = null;
      continue;
    }
    const n = /^name\s*=\s*"([^"]+)"/.exec(line);
    if (n) {
      name = normalize(n[1]);
      continue;
    }
    const v = /^version\s*=\s*"([^"]+)"/.exec(line);
    if (v && name && !out.has(name)) {
      out.set(name, v[1]);
      name = null;
    }
  }
  return out;
}

// --- Rangos declarados en cada manifiesto ---

export function rangesFromManifest(file, text) {
  const ranges = new Map();
  if (file === "package.json") {
    const data = JSON.parse(text);
    for (const key of ["dependencies", "devDependencies"]) for (const [n, r] of Object.entries(data?.[key] ?? {})) ranges.set(n, String(r));
  } else if (file === "requirements.txt") {
    for (const raw of String(text).split(/\r?\n/)) {
      const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*([<>=!~].*?)?\s*(?:#.*)?$/.exec(raw);
      if (m && !raw.trim().startsWith("-")) ranges.set(normalizePy(m[1]), (m[2] ?? "").trim());
    }
  } else if (file === "pyproject.toml") {
    for (const m of String(text).matchAll(/["']([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*([<>=!~][^"';]*)?[^"']*["']/g)) {
      if (!ranges.has(normalizePy(m[1]))) ranges.set(normalizePy(m[1]), (m[2] ?? "").trim());
    }
    for (const m of String(text).matchAll(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")/gm)) {
      ranges.set(normalizePy(m[1]), m[2] ?? m[3]);
    }
  } else if (file === "go.mod") {
    for (const m of String(text).matchAll(/^\s*(?:require\s+)?(\S+)\s+(v\d\S*)/gm)) ranges.set(m[1], m[2].replace(/^v/, ""));
  } else if (file === "Cargo.toml") {
    for (const m of String(text).matchAll(/^([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")/gm)) ranges.set(m[1], m[2] ?? m[3]);
  }
  return ranges;
}

const LOCKFILES = {
  npm: [
    { file: "package-lock.json", parse: parsePackageLock },
    { file: "pnpm-lock.yaml", parse: parsePnpmLock },
    { file: "yarn.lock", parse: parseYarnLock },
  ],
  python: [
    { file: "uv.lock", parse: (t) => parseTomlPackages(t, normalizePy) },
    { file: "poetry.lock", parse: (t) => parseTomlPackages(t, normalizePy) },
  ],
  rust: [{ file: "Cargo.lock", parse: (t) => parseTomlPackages(t) }],
  go: [],
};

const readText = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

// Lockfile del ecosistema en la carpeta del manifiesto o en una superior (monorepos), hasta la raíz.
function findLock(root, dir, ecosystem, warnings) {
  const parts = dir ? dir.split("/") : [];
  for (let i = parts.length; i >= 0; i--) {
    const rel = parts.slice(0, i).join("/");
    for (const { file, parse } of LOCKFILES[ecosystem] ?? []) {
      const relFile = rel ? `${rel}/${file}` : file;
      const text = readText(join(root, relFile));
      if (text === null) continue;
      try {
        return { file: relFile, versions: parse(text) };
      } catch {
        warnings.push(`${relFile} no se ha podido leer: se usan los rangos del manifiesto.`);
        return null;
      }
    }
  }
  return null;
}

// --- Runtimes fijados ---

const ALIAS = /^(lts|latest|stable|nightly|beta|node|system)/i;

export function detectRuntimes(root) {
  const out = [];
  const warnings = [];
  const add = (runtime, value, file, fromRange) => {
    const raw = String(value ?? "").trim();
    if (!raw) return;
    if (ALIAS.test(raw.replace(/^v/, ""))) {
      warnings.push(`${file} fija ${runtime} con el alias «${raw}»: no se indexa. Pon una versión (por ejemplo 20 o 1.80).`);
      return;
    }
    const v = versionFromRange(raw);
    if (!v) {
      warnings.push(`${file}: no se entiende la versión de ${runtime} «${raw}».`);
      return;
    }
    const rangeWarning = fromRange ? `${runtime} sale de un rango (${raw}) en ${file}: se usa la mínima, ${v.version}.` : null;
    if (rangeWarning) warnings.push(rangeWarning);
    out.push({ package: runtime, ecosystem: "runtime", version: v.version, origin: fromRange ? "range" : "pinned", source: file, runtime: true });
  };

  const pyVersion = readText(join(root, ".python-version"));
  const pyproject = readText(join(root, "pyproject.toml"));
  if (pyVersion?.trim()) add("python", pyVersion.trim().split(/\s+/)[0], ".python-version", false);
  else if (pyproject) {
    const m = /^requires-python\s*=\s*"([^"]+)"/m.exec(pyproject);
    if (m) add("python", m[1], "pyproject.toml (requires-python)", true);
  }

  const nvm = readText(join(root, ".nvmrc")) ?? readText(join(root, ".node-version"));
  const nvmFile = readText(join(root, ".nvmrc")) !== null ? ".nvmrc" : ".node-version";
  const pkg = readText(join(root, "package.json"));
  if (nvm?.trim()) add("node", nvm.trim().split(/\s+/)[0], nvmFile, false);
  else if (pkg) {
    try {
      const engines = JSON.parse(pkg)?.engines?.node;
      if (engines) add("node", engines, "package.json (engines.node)", !versionFromRange(engines)?.exact);
    } catch {
      /* package.json roto: lo avisa el inventario de dependencias */
    }
  }

  const gomod = readText(join(root, "go.mod"));
  if (gomod) {
    const tc = /^toolchain\s+go(\S+)/m.exec(gomod);
    const go = /^go\s+(\S+)/m.exec(gomod);
    if (tc) add("go", tc[1], "go.mod (toolchain)", false);
    else if (go) add("go", go[1], "go.mod (go)", false);
  }

  const toolchain = readText(join(root, "rust-toolchain.toml")) ?? readText(join(root, "rust-toolchain"));
  const cargo = readText(join(root, "Cargo.toml"));
  if (toolchain?.trim()) {
    const m = /channel\s*=\s*"([^"]+)"/.exec(toolchain);
    add("rust", m ? m[1] : toolchain.trim(), existsSync(join(root, "rust-toolchain.toml")) ? "rust-toolchain.toml" : "rust-toolchain", false);
  } else if (cargo) {
    const m = /^rust-version\s*=\s*"([^"]+)"/m.exec(cargo);
    if (m) add("rust", m[1], "Cargo.toml (rust-version)", true);
  }
  return { runtimes: out, warnings };
}

// --- Inventario ---

// Dependencias directas con versión, descartes, runtimes y los ficheros de documentación del propio
// proyecto, sobre la búsqueda de manifiestos de esta skill.
export function buildInventory({ root, profiles = loadProfiles(), withProject = true }) {
  const warnings = [];
  const manifests = [];
  const byKey = new Map();
  const discarded = [];
  for (const { rel, ecosystem, parse } of findManifests(root)) {
    const text = readText(join(root, rel));
    const file = rel.split("/").pop();
    const dir = rel.split("/").slice(0, -1).join("/");
    let names;
    let ranges;
    try {
      names = parse(text);
      ranges = rangesFromManifest(file, text);
    } catch (e) {
      manifests.push({ file: rel, ecosystem, count: 0, error: e.message });
      continue;
    }
    const lock = findLock(root, dir, ecosystem, warnings);
    manifests.push({ file: rel, ecosystem, count: names.length, lockfile: lock?.file ?? null });
    for (const name of names) {
      const key = `${ecosystem}:${name}`;
      const known = byKey.get(key);
      if (known) {
        known.sources.push(rel);
        continue;
      }
      const c = classify(profiles, name);
      if (c.status === "descartada") {
        discarded.push({ package: name, ecosystem, reason: c.why });
        byKey.set(key, { skip: true, sources: [rel] });
        continue;
      }
      const locked = lock?.versions.get(name);
      const range = ranges.get(name);
      let entry;
      if (locked) entry = { version: locked.replace(/^v/, ""), origin: "lockfile", source: lock.file };
      else {
        const v = versionFromRange(range);
        if (v?.exact) entry = { version: v.version, origin: "pinned", source: rel };
        else if (v) {
          entry = { version: v.version, origin: "range", source: rel };
          warnings.push(`${name} (${ecosystem}) no está en ningún lockfile: se usa la mínima del rango «${range}», ${v.version}.`);
        } else {
          entry = { version: null, origin: "unknown", source: rel };
          warnings.push(`${name} (${ecosystem}) no tiene versión en el lockfile ni en ${rel}: no se indexa.`);
        }
      }
      byKey.set(key, { package: name, ecosystem, ...entry, runtime: false, sources: [rel] });
    }
  }
  const { runtimes, warnings: runtimeWarnings } = detectRuntimes(root);
  const dependencies = [...byKey.values()].filter((d) => !d.skip);
  // El paquete del proyecto se llama como la carpeta del repositorio. Sin ficheros válidos, la clave no aparece.
  const docFiles = withProject ? projectDocFiles(root) : [];
  const project = docFiles.length ? { package: basename(root), ecosystem: "project", files: docFiles } : null;
  return { manifests, dependencies, runtimes, ...(project ? { project } : {}), discarded, warnings: [...warnings, ...runtimeWarnings] };
}

// --- Requisitos y estado ---

async function tryRun(cmd, args, opts = {}) {
  try {
    const { stdout } = await execFile(cmd, args, { timeout: opts.timeout ?? 20000, windowsHide: true, ...opts });
    return { ok: true, out: stdout.trim() };
  } catch (e) {
    return { ok: false, out: String(e.stderr ?? e.message ?? "").trim(), missing: e.code === "ENOENT" };
  }
}

export async function checkRequirements(run = tryRun) {
  const docker = await run("docker", ["info", "--format", "{{.ServerVersion}}"]);
  const ollama = await run("ollama", ["list"]);
  const uv = await run("uv", ["--version"]);
  const container = docker.ok ? await run("docker", ["ps", "-a", "--filter", `name=^${QDRANT_CONTAINER}$`, "--format", "{{.Status}}"]) : { ok: false, out: "" };
  return {
    docker: { ok: docker.ok, detail: docker.ok ? `Docker ${docker.out}` : docker.missing ? "Docker no está instalado." : "Docker no responde: arranca Docker Desktop o el servicio." },
    ollama: { ok: ollama.ok, detail: ollama.ok ? "Ollama responde." : ollama.missing ? "Ollama no está instalado (ollama.com)." : "Ollama no responde: arráncalo." },
    uv: { ok: uv.ok, detail: uv.ok ? uv.out : "uv no está instalado (docs.astral.sh/uv)." },
    model: { ok: ollama.ok && ollama.out.split("\n").some((l) => l.startsWith(`${EMBED_MODEL}:`)), detail: EMBED_MODEL },
    qdrant: { ok: /^Up/.test(container.out ?? ""), detail: container.out ? `${QDRANT_CONTAINER}: ${container.out}` : `${QDRANT_CONTAINER} no existe todavía.` },
  };
}

// Sonda de servicios, sin arrancar nada: Qdrant responde en readyz y Ollama lista. Acepta dobles,
// como checkRequirements: `run` para la llamada a Ollama y `fetchImpl` para la HTTP.
export async function probeServices(run = tryRun, fetchImpl = fetch) {
  let qdrantOk = false;
  try {
    const res = await fetchImpl(`${QDRANT_URL}/readyz`, { signal: AbortSignal.timeout(5000) });
    qdrantOk = res.ok;
  } catch {
    /* sin respuesta */
  }
  const ollama = await run("ollama", ["list"]);
  return {
    qdrant: { ok: qdrantOk, detail: qdrantOk ? `Qdrant responde en ${QDRANT_URL}.` : `Qdrant no responde en ${QDRANT_URL}.` },
    ollama: { ok: ollama.ok, detail: ollama.ok ? "Ollama responde." : ollama.missing ? "Ollama no está instalado." : "Ollama no responde." },
  };
}

// Resumen del paquete del proyecto: los ficheros que se indexarían y, con índice, los indexados y los
// que cambiaron desde entonces, comparando los hashes por fichero del inventario con el disco. Sin
// ficheros válidos ni resto en el inventario, la clave no aparece.
export function projectSummary(root, docFiles, inv) {
  const entry = inv ? Object.values(inv.packages ?? {}).find((p) => p?.ecosystem === "project" && p.status === "indexed") : null;
  if (!docFiles.length && !entry) return null;
  const indexed = entry ? Object.entries(entry.files ?? {}) : [];
  let changed = 0;
  for (const [rel, digest] of indexed) {
    const text = readText(join(root, rel));
    if (text === null || createHash("sha256").update(lfText(text)).digest("hex") !== digest) changed++;
  }
  const known = entry?.files ?? {};
  return { files: docFiles.length, indexed: indexed.length, changed, new: docFiles.filter((rel) => !(rel in known)).length };
}

// Último reindexado automático, si lo hubo: lo escribe `reindex` en .docs-rag/reindex.state y detect
// lo enseña en index.project (cuándo, qué lo disparó y, si se saltó, por qué).
function readReindexState(root) {
  const text = readText(join(root, RAG_DIR, REINDEX_STATE_FILE));
  if (text === null) return null;
  try {
    const state = JSON.parse(text);
    if (!state || typeof state !== "object") return null;
    return { when: state.when, trigger: state.trigger, outcome: state.outcome, ...(state.files ? { files: state.files } : {}), ...(state.reason ? { reason: state.reason } : {}) };
  } catch {
    return null;
  }
}

export function indexState(root) {
  const docFiles = projectDocFiles(root);
  const withProject = (state, inv = null) => {
    const project = projectSummary(root, docFiles, inv);
    if (!project) return state;
    const reindex = readReindexState(root);
    return { ...state, project: reindex ? { ...project, reindex } : project };
  };
  const text = readText(join(root, RAG_DIR, INVENTORY_FILE));
  if (text === null) {
    if (readText(join(root, RAG_DIR, LEGACY_INVENTORY_FILE)) !== null) return withProject({ exists: false, legacy: true });
    return withProject({ exists: false });
  }
  try {
    const inv = JSON.parse(text);
    const packages = Object.values(inv.packages ?? {});
    return withProject(
      {
        exists: true,
        collection: inv.collection,
        updated: inv.updated,
        indexed: packages.filter((p) => p.status === "indexed").length,
        no_docs: packages.filter((p) => p.status === "no_docs").map((p) => ({ package: p.package, reason: p.reason })),
        chunks: packages.reduce((n, p) => n + (p.chunks ?? 0), 0),
      },
      inv,
    );
  } catch {
    return { exists: true, error: `${RAG_DIR}/${INVENTORY_FILE} no es un JSON válido.` };
  }
}

// --- Registro del MCP docs-rag en la config del proyecto ---

// El código y el entorno del MCP viven en el proyecto, dentro de .docs-rag/ (fuera de git por su .gitignore).
export function appDirs(root) {
  return { app: join(root, RAG_DIR, "app"), venv: join(root, RAG_DIR, "venv") };
}

// Rutas relativas a la raíz del proyecto: la entrada no lleva rutas de este ordenador.
// Claude Code y Codex arrancan el servidor en la raíz del proyecto. Cursor no lo garantiza: usa ${workspaceFolder}.
// uv resuelve un UV_PROJECT_ENVIRONMENT relativo desde la carpeta de --project (.docs-rag/app), no desde el directorio
// de trabajo: por eso el entorno es ../venv.
// opencode arranca el servidor en la carpeta desde la que se lanza, que puede ser una subcarpeta: el comando
// va antes a la raíz del repositorio.
const OPENCODE_COMMAND = `cd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)" && exec uv run --quiet --project ${RAG_DIR}/app python -m docs_rag.server`;

export function serverEntry(tool) {
  if (tool === "opencode") {
    return { type: "local", enabled: true, command: ["bash", "-c", OPENCODE_COMMAND], environment: { UV_PROJECT_ENVIRONMENT: "../venv" } };
  }
  const cursor = tool === "cursor";
  const args = ["run", "--quiet", "--project", `${cursor ? "${workspaceFolder}/" : ""}${RAG_DIR}/app`, "python", "-m", "docs_rag.server"];
  if (cursor) args.push("--root", "${workspaceFolder}");
  const env = { UV_PROJECT_ENVIRONMENT: cursor ? `\${workspaceFolder}/${RAG_DIR}/venv` : "../venv" };
  if (tool === "claude") return { type: "stdio", command: "uv", args, env };
  return { command: "uv", args, env };
}

const projectFile = (tool) => TOOLS[tool].projectConfigFile;

function removeDocsRag(path, tool, file) {
  const { result } = removeServerFromFile(path, tool, file, DOCS_RAG_SERVER);
  return { file, result: resultInEnglish(result) };
}

// Registra docs-rag en la config del proyecto. No toca los demás servidores.
export function registerServer({ root, tool }) {
  const t = TOOLS[tool];
  const file = projectFile(tool);
  const path = join(root, file);
  const before = readText(path);
  const entry = serverEntry(tool);
  const set = t.format === "toml" ? setServerTomlBlock(before, DOCS_RAG_SERVER, tomlStdioBlock(DOCS_RAG_SERVER, entry)) : setServerJson(before, entry, file, DOCS_RAG_SERVER, serversKey(t.format));
  if (set.result === "cambiado") writeAtomic(path, set.text);
  return { file, result: resultInEnglish(set.result) };
}

export function unregisterServer({ root, tool }) {
  return removeDocsRag(join(root, projectFile(tool)), tool, projectFile(tool));
}

function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

// --- Carpeta del proyecto ---

export function ensureRagDir(root) {
  const dir = join(root, RAG_DIR);
  mkdirSync(dir, { recursive: true });
  const ignore = join(dir, ".gitignore");
  if (readText(ignore) !== "*\n") writeFileSync(ignore, "*\n");
  return dir;
}

// Petición para el indexador: lo que hay que tener indexado. libs limita las dependencias a las confirmadas.
// El paquete del proyecto lleva su `version` (huella del contenido) para que reindex_plan lo trate como
// cualquier paquete; --no-project lo omite y lo que hubiera indexado de él queda en delete.
export function buildRequest(inventory, { libs = [], withRuntimes = true, withProject = true, root = null } = {}) {
  const wanted = libs.length ? new Set(libs) : null;
  const deps = inventory.dependencies.filter((d) => d.version && (!wanted || wanted.has(d.package)));
  const runtimes = withRuntimes ? inventory.runtimes : [];
  const packages = [...runtimes, ...deps].map(({ package: name, ecosystem, version, origin, source, runtime }) => ({ package: name, ecosystem, version, origin, source, runtime }));
  if (withProject && inventory.project && root) packages.push({ ...inventory.project, version: projectVersion(root, inventory.project.files), runtime: false });
  return { packages };
}

// --- Órdenes ---

export const USAGE = [
  "Uso: setup-docs-rag.mjs <detect|apply|reset|reindex> [opciones]",
  "  detect        Inventario (dependencias con versión, runtimes, documentos del proyecto, descartes), requisitos, índice y registro de docs-rag en la config del proyecto (JSON).",
  "  apply         Arranca Qdrant, descarga el modelo, instala el MCP en .docs-rag/, indexa lo que haya cambiado, registra docs-rag en la config del proyecto y escribe el bloque de precedencia.",
  "  reset         Quita el MCP docs-rag de la config del proyecto y retira el bloque de precedencia. Con --drop-index borra también la colección y .docs-rag/.",
  "  reindex       Reindexa solo los documentos del proyecto que cambiaron (la misma lista que detect): sin arrancar servicios y sin escribir nada fuera de .docs-rag/. Si no hay nada que hacer, sale con 0.",
  "Opciones: --libs a,b,c  --no-runtimes  --no-project  --trigger MOTIVO (reindex)  --target opencode|cursor|claude|codex  --drop-index  --root RUTA",
].join("\n");

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { command, root: null, target: null, libs: [], trigger: "manual", withRuntimes: true, withProject: true, dropIndex: false };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--root") opts.root = rest[++i];
    else if (a === "--target") opts.target = rest[++i];
    else if (a === "--libs") opts.libs = [...new Set([...opts.libs, ...parseLibs(rest[++i])])];
    else if (a === "--trigger") opts.trigger = rest[++i];
    else if (a === "--no-runtimes") opts.withRuntimes = false;
    else if (a === "--no-project") opts.withProject = false;
    else if (a === "--drop-index") opts.dropIndex = true;
    else throw new SetupDocsRagError(`Argumento desconocido: ${a}\n${USAGE}`, 2);
  }
  return opts;
}

async function resolveRoot(opts) {
  if (opts.root) return resolve(opts.root);
  const r = await tryRun("git", ["rev-parse", "--show-toplevel"]);
  return r.ok && r.out ? resolve(r.out) : process.cwd();
}

function selectTools(opts, root) {
  const present = toolsPresent(root);
  if (!opts.target) return present;
  if (!TOOLS[opts.target]) throw new SetupDocsRagError(`Herramienta desconocida: «${opts.target}».`, 2);
  if (!present.includes(opts.target)) throw new SetupDocsRagError(`No hay carpeta de agentes de ${opts.target} en este proyecto. ¿Has ejecutado apm install?`, 3);
  return [opts.target];
}

export async function detect({ root, tools, withProject = true, run = tryRun }) {
  return {
    inventory: buildInventory({ root, withProject }),
    requirements: await checkRequirements(run),
    index: indexState(root),
    tools: tools.map((tool) => ({ tool, name: TOOLS[tool].name, configFile: projectFile(tool), registered: docsRagRegistered(root, tool) })),
  };
}

async function waitForQdrant(timeoutMs = 60000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const res = await fetch(`${QDRANT_URL}/readyz`);
      if (res.ok) return true;
    } catch {
      /* todavía arrancando */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

// Si ya responde un Qdrant en el puerto, se reutiliza: cada proyecto usa su propia colección (docs_v2_<hash>).
async function ensureQdrant() {
  if (await waitForQdrant(1500)) return "existing";
  const ps = await tryRun("docker", ["ps", "-a", "--filter", `name=^${QDRANT_CONTAINER}$`, "--format", "{{.Status}}"]);
  if (!ps.out) {
    const r = await tryRun("docker", ["run", "-d", "--name", QDRANT_CONTAINER, "-p", "6333:6333", "-v", `${QDRANT_CONTAINER}:/qdrant/storage`, "--restart", "unless-stopped", QDRANT_IMAGE], { timeout: 600000 });
    if (!r.ok) {
      await tryRun("docker", ["rm", "-f", QDRANT_CONTAINER]);
      throw new SetupDocsRagError(`No se pudo arrancar Qdrant: ${r.out}`, 4);
    }
  } else if (!/^Up/.test(ps.out)) {
    const r = await tryRun("docker", ["start", QDRANT_CONTAINER]);
    if (!r.ok) throw new SetupDocsRagError(`No se pudo arrancar ${QDRANT_CONTAINER}: ${r.out}`, 4);
  }
  if (!(await waitForQdrant())) throw new SetupDocsRagError(`Qdrant no responde en ${QDRANT_URL}.`, 4);
  return QDRANT_CONTAINER;
}

async function ensureModel() {
  const list = await tryRun("ollama", ["list"]);
  if (list.ok && list.out.split("\n").some((l) => l.startsWith(`${EMBED_MODEL}:`))) return "unchanged";
  const r = await tryRun("ollama", ["pull", EMBED_MODEL], { timeout: 1800000 });
  if (!r.ok) throw new SetupDocsRagError(`No se pudo descargar ${EMBED_MODEL}: ${r.out}`, 4);
  return "downloaded";
}

// Copia el paquete Python a .docs-rag/app del proyecto y prepara su entorno en .docs-rag/venv.
async function installApp(root) {
  const { app, venv } = appDirs(root);
  rmSync(app, { recursive: true, force: true });
  mkdirSync(dirname(app), { recursive: true });
  cpSync(APP_SOURCE, app, { recursive: true, filter: (src) => !/(__pycache__|\.pytest_cache|\.venv)/.test(src) });
  const r = await tryRun("uv", ["sync", "--quiet", "--project", app], { timeout: 1800000, env: { ...process.env, UV_PROJECT_ENVIRONMENT: venv } });
  if (!r.ok) throw new SetupDocsRagError(`uv no pudo preparar el entorno de docs-rag: ${r.out}`, 4);
  return { app, venv };
}

// Lanza el indexador. El progreso va a stderr (se ve en la terminal) y el resumen JSON a stdout.
function runIndexer(root, extra = []) {
  const { app, venv } = appDirs(root);
  return new Promise((resolvePromise, reject) => {
    const child = spawn("uv", ["run", "--quiet", "--project", app, "python", "-m", "docs_rag.indexer", "--root", root, ...extra], {
      env: { ...process.env, UV_PROJECT_ENVIRONMENT: venv, PYTHONIOENCODING: "utf-8" },
      stdio: ["ignore", "pipe", "inherit"],
      windowsHide: true,
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", (e) => reject(new SetupDocsRagError(`No se pudo lanzar el indexador: ${e.message}`, 4)));
    child.on("close", (code) => {
      if (code !== 0) return reject(new SetupDocsRagError(`El indexador terminó con el código ${code}.`, 4));
      try {
        resolvePromise(JSON.parse(out));
      } catch {
        reject(new SetupDocsRagError(`El indexador no devolvió JSON: ${out.slice(0, 500)}`, 4));
      }
    });
  });
}

// Registra docs-rag en la config del proyecto y escribe el bloque de precedencia en la regla de cada
// herramienta (opencode, Cursor y Codex comparten AGENTS.md). No toca ninguna config de usuario ni el
// bloque de librerías «Context7», que es de otra skill. Notas para la persona.
export function registerTools({ root, tools }) {
  const configs = tools.map((tool) => registerServer({ root, tool }));
  const rules = new Map();
  for (const file of new Set(tools.map((tool) => TOOLS[tool].ruleFile))) {
    const { text, result } = setPrecedence(readIfExists(join(root, file)));
    if (result === "cambiado") writeAtomic(join(root, file), text);
    rules.set(file, { file, result: resultInEnglish(result) });
  }
  return tools.map((tool, index) => {
    const t = TOOLS[tool];
    const config = configs[index];
    const notes = [];
    if (t.format === "opencode") notes.push(...jsoncNotes(join(root, projectFile(tool)), projectFile(tool)));
    notes.push(`${config.file} usa rutas relativas al proyecto. Si lo subes a git, quien no haya lanzado /setup-docs-rag verá un MCP docs-rag que no arranca.`);
    notes.push(`Recarga ${t.name} para que cargue el MCP docs-rag.`);
    return { tool, name: t.name, config, rule: rules.get(t.ruleFile), notes };
  });
}

export async function apply({ root, tools, libs, withRuntimes, withProject = true }) {
  const req = await checkRequirements();
  const faltan = ["docker", "ollama", "uv"].filter((k) => !req[k].ok);
  if (faltan.length) throw new SetupDocsRagError(`Faltan requisitos: ${faltan.map((k) => req[k].detail).join(" ")} No se ha tocado nada.`, 3);
  const inventory = buildInventory({ root, withProject });
  const request = buildRequest(inventory, { libs, withRuntimes, withProject, root });
  ensureRagDir(root);
  writeFileSync(join(root, RAG_DIR, REQUEST_FILE), `${JSON.stringify(request, null, 2)}\n`);
  const qdrant = await ensureQdrant();
  const model = await ensureModel();
  await installApp(root);
  const index = await runIndexer(root);
  return { qdrant, model, index, warnings: inventory.warnings, tools: registerTools({ root, tools }) };
}

export async function reset({ root, tools, dropIndex }) {
  const configs = tools.map((tool) => unregisterServer({ root, tool }));
  // Sin docs-rag, la documentación vuelve a context7, ya registrado por `apm install`: sin ritual de vuelta.
  const rules = new Map();
  for (const file of new Set(tools.map((tool) => TOOLS[tool].ruleFile))) {
    const path = join(root, file);
    const { text, result } = removePrecedence(readIfExists(path));
    if (result === "cambiado") {
      if (text === "") rmSync(path, { force: true });
      else writeAtomic(path, text);
    }
    rules.set(file, { file, result: resultInEnglish(result) });
  }
  const results = tools.map((tool, index) => ({ tool, name: TOOLS[tool].name, config: configs[index], rule: rules.get(TOOLS[tool].ruleFile) }));
  let index = null;
  if (dropIndex) {
    const { app } = appDirs(root);
    if (existsSync(app) && existsSync(join(root, RAG_DIR, INVENTORY_FILE))) {
      try {
        index = await runIndexer(root, ["--drop"]);
      } catch (e) {
        index = { error: e.message };
      }
    }
    rmSync(join(root, RAG_DIR), { recursive: true, force: true });
    index = { ...(index ?? {}), folder: `${RAG_DIR}/ deleted` };
  }
  return { tools: results, index };
}

// --- Reindexado automático ---

// El candado lleva el PID del proceso que lo escribió: si ese proceso ya no existe, el candado es
// huérfano y no bloquea, se quita y se sigue.
function lockAlive(path) {
  const pid = Number(String(readText(path) ?? "").trim());
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

// Una línea por ejecución en .docs-rag/reindex.log (cuándo, qué lo disparó y cuántos ficheros
// reindexó o por qué se saltó) y el resumen de la última en .docs-rag/reindex.state, que detect
// enseña en index.project.
function recordReindex(ragDir, { trigger, outcome, files = null, reason = null }) {
  const when = new Date().toISOString();
  const detail = outcome === "reindexed"
    ? `reindexados ${files.added + files.changed} (añadidos ${files.added}, cambiados ${files.changed}, borrados ${files.deleted})`
    : `${outcome === "skipped" ? "saltado" : "fallido"}: ${reason}`;
  appendFileSync(join(ragDir, REINDEX_LOG_FILE), `${when} ${trigger} ${detail}\n`);
  const state = { when, trigger, outcome, ...(outcome === "reindexed" ? { files } : { reason }) };
  writeFileSync(join(ragDir, REINDEX_STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

// Reindexa solo el paquete del proyecto. La lista vigilada es la misma que detect y apply
// (projectDocFiles), la decisión sale de projectSummary (los ficheros que ya no están cuentan como
// cambiados) y la versión nueva, de projectVersion: sin cambios no conecta con Qdrant ni con Ollama.
// Las dependencias y runtimes se toman de .docs-rag/request.json tal como están y solo se reescribe la
// entrada del proyecto: no se borra ni se toca lo demás. El indexador va con --project-only, así que
// tampoco reintenta las dependencias que fallaron (las no_docs por red): desde un hook, cero descargas.
// No arranca servicios (probeServices solo comprueba), no reinstala .docs-rag/app y no escribe nada
// fuera de .docs-rag/: ni configs, ni AGENTS.md, ni el bloque de precedencia. Todo lo que se salta se
// anota en el log y sale con 0, también cualquier excepción tras abrir .docs-rag/.
export async function reindex({ root, trigger = "manual", run = tryRun, fetchImpl = fetch }) {
  const ragDir = ensureRagDir(root);
  try {
    return await reindexRun({ root, trigger, run, fetchImpl, ragDir });
  } catch (e) {
    return recordReindex(ragDir, { trigger, outcome: "failed", reason: e.message });
  }
}

async function reindexRun({ root, trigger, run, fetchImpl, ragDir }) {
  const skip = (reason) => recordReindex(ragDir, { trigger, outcome: "skipped", reason });
  const docFiles = projectDocFiles(root);
  const invText = readText(join(ragDir, INVENTORY_FILE));
  if (invText === null) return skip(`${RAG_DIR}/${INVENTORY_FILE} no existe: no hay nada indexado`);
  let inv;
  try {
    inv = JSON.parse(invText);
  } catch {
    return skip(`${RAG_DIR}/${INVENTORY_FILE} no es un JSON válido`);
  }
  const entry = Object.values(inv.packages ?? {}).find((p) => p && p.ecosystem === "project" && p.status === "indexed");
  if (!entry) return skip("sin paquete project indexado");
  const reqText = readText(join(ragDir, REQUEST_FILE));
  if (reqText === null) return skip(`${RAG_DIR}/${REQUEST_FILE} no existe`);
  let request;
  try {
    request = JSON.parse(reqText);
  } catch {
    return skip(`${RAG_DIR}/${REQUEST_FILE} no es un JSON válido`);
  }
  if (!request || typeof request !== "object" || !Array.isArray(request.packages)) return skip(`${RAG_DIR}/${REQUEST_FILE} no tiene la lista de paquetes`);
  const summary = projectSummary(root, docFiles, inv);
  const added = docFiles.filter((rel) => !(rel in (entry.files ?? {}))).length;
  if (!summary.changed && !added) return skip("sin cambios");
  // Candado: un solo reindexado a la vez; el huérfano se quita y se sigue.
  const lockPath = join(ragDir, REINDEX_LOCK_FILE);
  const writeLock = () => writeFileSync(lockPath, `${process.pid}\n`, { flag: "wx" });
  try {
    writeLock();
  } catch {
    if (lockAlive(lockPath)) return skip("otro reindexado en marcha");
    rmSync(lockPath, { force: true });
    try {
      writeLock();
    } catch {
      return skip("otro reindexado en marcha");
    }
  }
  try {
    const services = await probeServices(run, fetchImpl);
    const apagados = [!services.qdrant.ok && services.qdrant.detail, !services.ollama.ok && services.ollama.detail].filter(Boolean);
    if (apagados.length) return skip(`servicios apagados: ${apagados.join(" ")}`);
    const onDisk = new Set(docFiles);
    let changed = 0;
    let deleted = 0;
    for (const [rel, digest] of Object.entries(entry.files ?? {})) {
      if (!onDisk.has(rel)) {
        deleted++;
        continue;
      }
      const text = readText(join(root, rel));
      if (text === null || createHash("sha256").update(lfText(text)).digest("hex") !== digest) changed++;
    }
    // Solo la entrada del proyecto: las dependencias y runtimes quedan tal como estaban, y el
    // indexador no reintentará en no_docs las descargas que fallaron.
    const newEntry = { package: entry.package, ecosystem: "project", files: docFiles, version: projectVersion(root, docFiles), runtime: false };
    const packages = request.packages.map((p) => (p && p.ecosystem === "project" ? newEntry : p));
    if (!packages.includes(newEntry)) packages.push(newEntry);
    writeAtomic(join(ragDir, REQUEST_FILE), `${JSON.stringify({ ...request, packages }, null, 2)}\n`);
    const index = await runIndexer(root, ["--project-only"]);
    return { ...recordReindex(ragDir, { trigger, outcome: "reindexed", files: { added, changed, deleted } }), index };
  } finally {
    rmSync(lockPath, { force: true });
  }
}

export async function run(argv) {
  const opts = parseArgs(argv);
  if (!["detect", "apply", "reset", "reindex"].includes(opts.command)) throw new SetupDocsRagError(USAGE, 2);
  const root = await resolveRoot(opts);
  // reindex no toca configs ni reglas: no necesita carpetas de agentes.
  if (opts.command === "reindex") return JSON.stringify(await reindex({ root, trigger: opts.trigger }), null, 2);
  const tools = selectTools(opts, root);
  if (tools.length === 0) throw new SetupDocsRagError("No hay carpetas de agentes en este proyecto (.opencode/agents, .cursor/agents, .claude/agents, .codex/agents). Ejecuta apm install antes.", 3);
  if (opts.command === "detect") return JSON.stringify(await detect({ root, tools, withProject: opts.withProject }), null, 2);
  if (opts.command === "reset") return JSON.stringify(await reset({ root, tools, dropIndex: opts.dropIndex }), null, 2);
  return JSON.stringify(await apply({ root, tools, libs: opts.libs, withRuntimes: opts.withRuntimes, withProject: opts.withProject }), null, 2);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  run(process.argv.slice(2))
    .then((out) => console.log(out))
    .catch((e) => {
      console.error(e.message);
      process.exit(e instanceof SetupDocsRagError ? e.code : 1);
    });
}
