// Única lista de manifiestos del paquete y sus parsers de dependencias.
// La usan setup-docs-rag, setup-compliance y setup-constitution.
// Sin dependencias externas.

export const normalizePy = (name) => name.toLowerCase().replace(/[_.]+/g, "-");

function manifestError(message) {
  const error = new Error(message);
  error.code = 3;
  return error;
}

export function parsePackageJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw manifestError("package.json no es un JSON válido.");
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

const FULL_MANIFESTS = [
  { file: "package.json", ecosystem: "npm", parse: parsePackageJson },
  { file: "requirements.txt", ecosystem: "python", parse: parseRequirements },
  { file: "pyproject.toml", ecosystem: "python", parse: parsePyproject },
  { file: "go.mod", ecosystem: "go", parse: parseGoMod },
  { file: "Cargo.toml", ecosystem: "rust", parse: parseCargo },
];

export const MANIFESTS = FULL_MANIFESTS.map(({ file, ecosystem }) => ({ file, ecosystem }));

export { FULL_MANIFESTS as MANIFESTS_WITH_PARSE };

// --- Rangos declarados en cada manifiesto ---

export function rangesFromManifest(file, text) {
  const ranges = new Map();
  for (const { file: name } of MANIFESTS) {
    if (name !== file) continue;
    if (name === "package.json") {
      const data = JSON.parse(text);
      for (const key of ["dependencies", "devDependencies"]) for (const [n, r] of Object.entries(data?.[key] ?? {})) ranges.set(n, String(r));
    } else if (name === "requirements.txt") {
      for (const raw of String(text).split(/\r?\n/)) {
        const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*([<>=!~].*?)?\s*(?:#.*)?$/.exec(raw);
        if (m && !raw.trim().startsWith("-")) ranges.set(normalizePy(m[1]), (m[2] ?? "").trim());
      }
    } else if (name === "pyproject.toml") {
      for (const m of String(text).matchAll(/["']([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*([<>=!~][^"';]*)?[^"']*["']/g)) {
        if (!ranges.has(normalizePy(m[1]))) ranges.set(normalizePy(m[1]), (m[2] ?? "").trim());
      }
      for (const m of String(text).matchAll(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")/gm)) {
        ranges.set(normalizePy(m[1]), m[2] ?? m[3]);
      }
    } else if (name === "go.mod") {
      for (const m of String(text).matchAll(/^\s*(?:require\s+)?(\S+)\s+(v\d\S*)/gm)) ranges.set(m[1], m[2].replace(/^v/, ""));
    } else if (name === "Cargo.toml") {
      for (const m of String(text).matchAll(/^([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")/gm)) ranges.set(m[1], m[2] ?? m[3]);
    }
  }
  return ranges;
}
