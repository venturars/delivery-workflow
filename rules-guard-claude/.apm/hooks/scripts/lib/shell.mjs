// Lectura de órdenes de Bash: no es un parser de shell completo, cubre lo que las reglas necesitan.
// Separa por &&, ||, ;, |, &, paréntesis y saltos de línea, respeta comillas y heredocs, y entra en `bash -c "…"`.

const WRAPPERS = new Set(["env", "command", "exec", "nohup", "time", "sudo", "builtin"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash"]);

export const basename = (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();

/** Parte una orden en segmentos `{ argv, redirect }`. `redirect` es true si lleva `>` o `<` sin comillas. */
export function splitSegments(command) {
  const segments = [];
  let tokens = [];
  let word = null; // null: no hay palabra abierta; "" cuenta como palabra vacía entre comillas
  let redirect = false;
  let quote = null;
  let pendingHeredocs = [];
  let quoted = false; // la palabra abierta lleva comillas o escapes

  const endWord = () => {
    // `{` y `}` solos y en posición de orden abren y cierran un grupo: no son una orden (CB-12).
    const groupBrace = word !== null && !quoted && !tokens.length && (word === "{" || word === "}");
    if (word !== null && !groupBrace) tokens.push(word);
    word = null;
    quoted = false;
  };
  const endSegment = () => {
    endWord();
    if (tokens.length) segments.push({ argv: tokens, redirect });
    tokens = [];
    redirect = false;
  };

  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === "\\" && i + 1 < command.length && '"\\$`'.includes(command[i + 1])) word += command[++i];
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      quoted = true;
      word ??= "";
    } else if (c === "\\") {
      quoted = true;
      if (command[i + 1] === "\n") i++;
      else if (i + 1 < command.length) word = (word ?? "") + command[++i];
    } else if (c === "\n") {
      endSegment();
      // Cuerpo de heredoc: se salta hasta la línea del delimitador.
      for (const delimiter of pendingHeredocs) {
        let j = i + 1;
        let matched = false;
        while (j <= command.length) {
          let end = command.indexOf("\n", j);
          if (end === -1) end = command.length;
          const line = command.slice(j, end);
          j = end + 1;
          if (line.trim() === delimiter) {
            matched = true;
            break;
          }
          if (end === command.length) break;
        }
        i = matched ? j - 2 : command.length;
      }
      pendingHeredocs = [];
    } else if (c === ";" || c === "|" || c === "&" || c === "(" || c === ")") {
      if (c === "&" && (command[i - 1] === ">" || command[i - 1] === "<")) continue; // 2>&1
      if (command[i + 1] === c && (c === "&" || c === "|")) i++;
      endSegment();
    } else if (c === "<" || c === ">") {
      endWord();
      redirect = true;
      if (c === "<" && command[i + 1] === "<" && command[i + 2] !== "<") {
        const m = /^<<-?\s*(?:"([^"]*)"|'([^']*)'|([^\s;|&<>()]+))/.exec(command.slice(i));
        if (m) pendingHeredocs.push(m[1] ?? m[2] ?? m[3]);
        i += 1;
      }
    } else if (c === " " || c === "\t" || c === "\r") {
      endWord();
    } else if (c === "#" && word === null) {
      while (i + 1 < command.length && command[i + 1] !== "\n") i++;
    } else {
      word = (word ?? "") + c;
    }
  }
  endSegment();
  return segments;
}

/** Quita variables de entorno y envoltorios (`env`, `sudo`, `time`…) del principio de una orden. */
export function stripPrefix(argv) {
  let rest = argv;
  for (;;) {
    if (!rest.length) return rest;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0])) rest = rest.slice(1);
    else if (WRAPPERS.has(rest[0])) {
      rest = rest.slice(1);
      while (rest.length && (rest[0].startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0]))) rest = rest.slice(1);
    } else return rest;
  }
}

/** Órdenes de un comando de Bash, ya sin prefijos, con el contenido de `bash -c "…"` aplanado. */
export function parseCommands(command, depth = 0) {
  const out = [];
  for (const segment of splitSegments(String(command ?? ""))) {
    const argv = stripPrefix(segment.argv);
    if (!argv.length) continue;
    out.push({ argv, redirect: segment.redirect });
    if (depth < 3 && SHELLS.has(basename(argv[0]))) {
      const flag = argv.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
      if (flag !== -1 && argv[flag + 1] !== undefined) out.push(...parseCommands(argv[flag + 1], depth + 1));
    }
  }
  return out;
}

const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--super-prefix", "--config-env"]);

/** Si la orden es de git, devuelve `{ sub, args, dirs, configs }` sin las opciones globales; si no, null. `configs` lleva los valores de `-c` y `--config-env`. */
export function gitCall(argv) {
  if (!argv.length || basename(argv[0]) !== "git") return null;
  let i = 1;
  const dirs = [];
  const configs = [];
  while (i < argv.length && argv[i].startsWith("-")) {
    const opt = argv[i];
    if (opt === "-C") {
      if (argv[i + 1] !== undefined) dirs.push(argv[i + 1]);
      i += 2;
    } else if (opt === "-c" || opt === "--config-env") {
      if (argv[i + 1] !== undefined) configs.push(argv[i + 1]);
      i += 2;
    } else if (opt.startsWith("--config-env=")) {
      configs.push(opt.slice("--config-env=".length));
      i += 1;
    } else if (GIT_VALUE_OPTIONS.has(opt)) i += 2;
    else i += 1;
  }
  if (i >= argv.length) return null;
  return { sub: argv[i], args: argv.slice(i + 1), dirs, configs };
}

/** Letras de una opción corta agrupada (`-am` → a, m), hasta la primera que lleva valor. */
export function shortFlags(arg, valueFlags = "mFCcSuU") {
  if (!/^-[A-Za-z]/.test(arg) || arg.startsWith("--")) return [];
  const flags = [];
  for (const ch of arg.slice(1)) {
    flags.push(ch);
    if (valueFlags.includes(ch)) break;
  }
  return flags;
}
