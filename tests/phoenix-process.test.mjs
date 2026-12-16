// start-phoenix y stop-phoenix: arranque, idempotencia, PID guardado y parada, con `run`, `spawnImpl`, `fetchImpl`,
// `killImpl`, `sleep`, `now` y `env` inyectados. Sin uv ni Phoenix reales; solo un proceso propio de la prueba.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DATA_DIR,
  LOG_FILE,
  PHOENIX_DIR,
  PHOENIX_HOST_DEFAULT,
  PID_FILE,
  UV_INSTALL,
  isAlive,
} from "../.apm/skills/setup-phoenix/scripts/phoenix-process.mjs";
import { SetupPhoenixError, reset } from "../.apm/skills/setup-phoenix/scripts/setup-phoenix.mjs";
import { StartPhoenixError, execute as executeStart, parseArgs as parseStartArgs, start } from "../.apm/skills/start-phoenix/scripts/start-phoenix.mjs";
import { StopPhoenixError, execute as executeStop, parseArgs as parseStopArgs, stop } from "../.apm/skills/stop-phoenix/scripts/stop-phoenix.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const WIN = process.platform === "win32";
const group = (pid) => (WIN ? pid : -pid);

// El interruptor también se lee de process.env: los tests parten sin él.
delete process.env.PHOENIX_COLLECTOR_ENDPOINT;

function project({ phoenixDir = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "phoenix-process-"));
  if (phoenixDir) mkdirSync(join(dir, PHOENIX_DIR, "data"), { recursive: true });
  return dir;
}

const storePid = (dir, text) => writeFileSync(join(dir, PID_FILE), typeof text === "number" ? `${text}\n` : text);
const pidOf = (dir) => readFileSync(join(dir, PID_FILE), "utf8");

const UV_OK = async () => ({ ok: true, out: "uv 0.5.0" });
const UV_MISSING = async () => ({ ok: false, out: "", missing: true });
const down = async () => {
  throw new TypeError("fetch failed");
};
const up = async () => ({ ok: true, status: 200 });
const noSleep = async () => {};

const dead = () => {
  throw Object.assign(new Error("no existe"), { code: "ESRCH" });
};
const alive = () => true;

// Reloj falso: `sleep` lo avanza, así la espera de `start` no depende del tiempo real.
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => void (t += ms) };
}

// /healthz responde solo cuando ya se lanzó el proceso: antes del lanzamiento no hay nada en el puerto.
const readyAfter = (spawnImpl) => async () => ({ ok: spawnImpl.calls.length > 0, status: 200 });

function fakeSpawn(pid = 4321, extra = {}) {
  const calls = [];
  const impl = (command, args, opts) => {
    calls.push({ command, args, opts });
    return { pid, unrefCalled: false, on() {}, unref() { this.unrefCalled = true; }, ...extra };
  };
  impl.calls = calls;
  return impl;
}

// --- Escenario 30: start sin uv o sin .phoenix ---

test("start sin uv o sin .phoenix", async () => {
  // Sin uv: informa, da la orden del instalador oficial y no lanza ni escribe nada.
  const dir = project();
  const before = readdirSync(join(dir, PHOENIX_DIR)).sort();
  const spawnImpl = fakeSpawn();
  const runCalls = [];
  const r = await start({
    root: dir,
    run: async (cmd, args) => (runCalls.push([cmd, args]), UV_MISSING()),
    spawnImpl,
    fetchImpl: up,
    killImpl: alive,
    sleep: noSleep,
  });
  assert.equal(r.result, "uv-missing");
  assert.equal(r.code, 3);
  assert.equal(r.install, UV_INSTALL);
  assert.equal(UV_INSTALL, "curl -LsSf https://astral.sh/uv/install.sh | sh");
  assert.equal(r.pid, null);
  assert.deepEqual(runCalls, [["uv", ["--version"]]], "solo ejecuta uv --version: no instala nada");
  assert.equal(spawnImpl.calls.length, 0);
  assert.deepEqual(readdirSync(join(dir, PHOENIX_DIR)).sort(), before, "no escribe nada");

  // Un `uv` que existe pero no responde también cuenta como ausente.
  const broken = await start({ root: dir, run: async () => ({ ok: false, out: "boom", missing: false }), spawnImpl, fetchImpl: up, killImpl: alive, sleep: noSleep });
  assert.equal(broken.result, "uv-missing");
  assert.equal(broken.code, 3);
  assert.equal(spawnImpl.calls.length, 0);

  // Sin .phoenix/: código 2 y pide /setup-phoenix apply, sin ni siquiera mirar uv.
  const sin = project({ phoenixDir: false });
  let uvChecked = false;
  await assert.rejects(
    () => start({ root: sin, run: async () => ((uvChecked = true), UV_OK()), spawnImpl, fetchImpl: up, killImpl: alive, sleep: noSleep }),
    (e) => e instanceof StartPhoenixError && e.code === 2 && /\/setup-phoenix apply/.test(e.message),
  );
  assert.equal(uvChecked, false);
  assert.equal(spawnImpl.calls.length, 0);
  assert.deepEqual(readdirSync(sin), [], "no crea .phoenix/");
});

// --- Escenario 31: start lanza uvx con el entorno fijo ---

test("start lanza uvx con el entorno fijo", async () => {
  const dir = project();
  const spawnImpl = fakeSpawn(4321);
  const urls = [];
  let n = 0;
  const fetchImpl = async (url) => {
    urls.push(url);
    return { ok: ++n >= 3, status: 200 }; // 1.ª: sin PID guardado; 2.ª: tras lanzar, aún no; 3.ª: responde
  };
  const hostile = {
    PATH: "/usr/bin",
    PHOENIX_HOST: "0.0.0.0",
    PHOENIX_PORT: "9999",
    PHOENIX_ENABLE_AUTH: "true",
    PHOENIX_TELEMETRY_ENABLED: "true",
    PHOENIX_ALLOW_EXTERNAL_RESOURCES: "true",
    PHOENIX_WORKING_DIR: "/otra/ruta",
  };
  const { code, ...r } = await start({ root: dir, run: UV_OK, spawnImpl, fetchImpl, killImpl: alive, sleep: noSleep, env: hostile });
  assert.equal(code, 0);
  assert.deepEqual(r, { url: PHOENIX_HOST_DEFAULT, log: LOG_FILE, result: "started", pid: 4321 });

  assert.equal(spawnImpl.calls.length, 1);
  const [{ command, args, opts }] = spawnImpl.calls;
  assert.equal(command, "uvx");
  assert.deepEqual(args, ["arize-phoenix==23.0.0", "serve"]);
  assert.equal(opts.cwd, dir, "la raíz del proyecto como directorio");
  assert.equal(opts.detached, true, "grupo de procesos propio");
  // El entorno fijo sustituye lo heredado y conserva el resto.
  assert.equal(opts.env.PHOENIX_ENABLE_AUTH, "false");
  assert.equal(opts.env.PHOENIX_TELEMETRY_ENABLED, "false");
  assert.equal(opts.env.PHOENIX_ALLOW_EXTERNAL_RESOURCES, "false");
  assert.equal(opts.env.PHOENIX_HOST, "127.0.0.1");
  assert.equal(opts.env.PHOENIX_PORT, "6006");
  assert.equal(opts.env.PHOENIX_WORKING_DIR, join(dir, DATA_DIR), "ruta absoluta de .phoenix/data");
  assert.ok(opts.env.PHOENIX_WORKING_DIR.startsWith("/") || /^[A-Za-z]:/.test(opts.env.PHOENIX_WORKING_DIR));
  assert.equal(opts.env.PATH, "/usr/bin");
  // Entrada vacía, y salida y errores al mismo registro.
  assert.equal(opts.stdio[0], "ignore");
  assert.ok(Number.isInteger(opts.stdio[1]) && opts.stdio[1] === opts.stdio[2], "stdout y stderr al registro");
  assert.ok(existsSync(join(dir, LOG_FILE)), "crea .phoenix/phoenix.log");

  // El PID queda en .phoenix/phoenix.pid y el proceso se separa de la orden.
  assert.equal(pidOf(dir), "4321\n");
  assert.ok(urls.length >= 3 && urls.every((u) => u === `${PHOENIX_HOST_DEFAULT}/healthz`), "espera a GET /healthz en 127.0.0.1:6006");
});

test("start usa process.env por defecto y no hereda las claves de Phoenix", async () => {
  const dir = project();
  const spawnImpl = fakeSpawn(77);
  const saved = process.env.PHOENIX_ENABLE_AUTH;
  process.env.PHOENIX_ENABLE_AUTH = "true";
  try {
    await start({ root: dir, run: UV_OK, spawnImpl, fetchImpl: readyAfter(spawnImpl), killImpl: alive, sleep: noSleep });
  } finally {
    if (saved === undefined) delete process.env.PHOENIX_ENABLE_AUTH;
    else process.env.PHOENIX_ENABLE_AUTH = saved;
  }
  assert.equal(spawnImpl.calls[0].opts.env.PHOENIX_ENABLE_AUTH, "false");
});

// --- Escenario 32: start es idempotente ---

test("start es idempotente", async () => {
  // Con el PID guardado vivo: running y sin lanzar otro.
  const dir = project();
  storePid(dir, 5555);
  const spawnImpl = fakeSpawn(9999);
  const running = await start({ root: dir, run: UV_OK, spawnImpl, fetchImpl: down, killImpl: alive, sleep: noSleep });
  assert.deepEqual([running.result, running.code, running.pid], ["running", 0, 5555]);
  assert.equal(spawnImpl.calls.length, 0);
  assert.equal(pidOf(dir), "5555\n");

  // Con un PID guardado que ya no vive: lo borra y lanza de nuevo.
  const stale = project();
  storePid(stale, 5555);
  const relaunch = await start({ root: stale, run: UV_OK, spawnImpl, fetchImpl: async () => ({ ok: spawnImpl.calls.length > 0 }), killImpl: dead, sleep: noSleep });
  assert.equal(relaunch.result, "started");
  assert.equal(relaunch.pid, 9999);
  assert.equal(spawnImpl.calls.length, 1);
  assert.equal(pidOf(stale), "9999\n");

  // Un PID con contenido no válido tampoco impide lanzar.
  const invalid = project();
  storePid(invalid, "basura\n");
  const afterInvalid = await start({ root: invalid, run: UV_OK, spawnImpl, fetchImpl: async () => ({ ok: spawnImpl.calls.length > 1 }), killImpl: alive, sleep: noSleep });
  assert.equal(afterInvalid.result, "started");
  assert.equal(pidOf(invalid), "9999\n");

  // Sin PID guardado y con /healthz respondiendo: port-in-use, código 4 y nada lanzado.
  const busy = project();
  const before = spawnImpl.calls.length;
  const port = await start({ root: busy, run: UV_OK, spawnImpl, fetchImpl: up, killImpl: alive, sleep: noSleep });
  assert.deepEqual([port.result, port.code, port.pid], ["port-in-use", 4, null]);
  assert.equal(spawnImpl.calls.length, before);
  assert.ok(!existsSync(join(busy, PID_FILE)), "no guarda un PID que no lanzó");
  assert.ok(!existsSync(join(busy, LOG_FILE)));
});

// --- Escenario 33: start sin respuesta ---

test("start sin respuesta", async () => {
  // El proceso sigue vivo y /healthz no responde: starting, código 0 y el PID se conserva.
  const dir = project();
  const { now, sleep } = clock();
  const sleeps = [];
  const slow = await start({
    root: dir,
    timeoutSec: 5,
    run: UV_OK,
    spawnImpl: fakeSpawn(8080),
    fetchImpl: down,
    killImpl: alive,
    now,
    sleep: async (ms) => (sleeps.push(ms), sleep(ms)),
  });
  assert.deepEqual([slow.result, slow.code, slow.pid], ["starting", 0, 8080]);
  assert.equal(pidOf(dir), "8080\n");
  assert.ok(sleeps.length >= 4 && sleeps.length <= 6, `espera ~5 s en pasos de 1 s (${sleeps.length})`);

  // El proceso termina antes de responder: exited, código 4, PID borrado y el registro nombrado.
  const gone = project();
  const c = clock();
  let checks = 0;
  const died = await start({
    root: gone,
    timeoutSec: 90,
    run: UV_OK,
    spawnImpl: fakeSpawn(8081),
    fetchImpl: down,
    killImpl: (target, signal) => (++checks > 2 ? dead() : alive(target, signal)),
    now: c.now,
    sleep: c.sleep,
  });
  assert.deepEqual([died.result, died.code, died.pid], ["exited", 4, null]);
  assert.match(died.detail, /\.phoenix\/phoenix\.log/);
  assert.equal(died.log, LOG_FILE);
  assert.ok(!existsSync(join(gone, PID_FILE)), "borra el PID");

  // El lanzamiento falla (sin PID en el hijo): exited sin guardar nada.
  const noPid = project();
  const failed = await start({ root: noPid, run: UV_OK, spawnImpl: fakeSpawn(null), fetchImpl: down, killImpl: alive, sleep: noSleep });
  assert.deepEqual([failed.result, failed.code], ["exited", 4]);
  assert.ok(!existsSync(join(noPid, PID_FILE)));

  // El hijo emite «error» (por ejemplo, uvx no existe) antes de responder.
  const spawnError = project();
  const errored = await start({
    root: spawnError,
    run: UV_OK,
    spawnImpl: fakeSpawn(8082, { on(event, cb) { if (event === "error") cb(new Error("ENOENT")); } }),
    fetchImpl: down,
    killImpl: alive,
    sleep: noSleep,
  });
  assert.deepEqual([errored.result, errored.code], ["exited", 4]);
  assert.ok(!existsSync(join(spawnError, PID_FILE)));
});

// --- Escenario 34: stop para por el PID guardado ---

test("stop para por el PID guardado", async () => {
  const dir = project();
  writeFileSync(join(dir, DATA_DIR, "phoenix.db"), "datos");
  const spawnImpl = fakeSpawn(6001);
  const started = await start({ root: dir, run: UV_OK, spawnImpl, fetchImpl: readyAfter(spawnImpl), killImpl: alive, sleep: noSleep });
  assert.equal(started.pid, 6001);

  // El grupo muere al recibir SIGTERM.
  const signals = [];
  let term = false;
  const killImpl = (target, signal) => {
    signals.push([target, signal]);
    if (signal === "SIGTERM") term = true;
    if (signal === 0 && term) dead();
    return true;
  };
  const stopped = await stop({ root: dir, killImpl, sleep: noSleep });
  assert.deepEqual([stopped.result, stopped.code, stopped.pid, stopped.signal], ["stopped", 0, 6001, "SIGTERM"]);
  assert.deepEqual(signals.filter(([, s]) => s !== 0), [[group(6001), "SIGTERM"]], "una señal real, al grupo -pid, solo SIGTERM");
  assert.ok(signals.every(([target]) => target === group(6001)), "ninguna señal a otro destino");
  assert.ok(!existsSync(join(dir, PID_FILE)), "borra el PID");
  assert.equal(readFileSync(join(dir, DATA_DIR, "phoenix.db"), "utf8"), "datos", "no borra datos");
  assert.ok(existsSync(join(dir, PHOENIX_DIR, "data")));

  // Un segundo stop: not-running, código 0 y ninguna señal.
  const second = [];
  const again = await stop({ root: dir, killImpl: (...a) => second.push(a), sleep: noSleep });
  assert.deepEqual([again.result, again.code, again.pid], ["not-running", 0, null]);
  assert.deepEqual(second, []);
});

test("stop envía SIGKILL si el proceso sigue vivo tras la espera", async () => {
  const dir = project();
  storePid(dir, 6002);
  const signals = [];
  const sleeps = [];
  const stubborn = (target, signal) => {
    signals.push([target, signal]);
    return true;
  };
  const r = await stop({ root: dir, killImpl: stubborn, sleep: async (ms) => void sleeps.push(ms), graceMs: 1000 });
  assert.deepEqual([r.result, r.code, r.signal], ["stopped", 0, "SIGKILL"]);
  const real = signals.filter(([, s]) => s !== 0);
  assert.deepEqual(real, [[group(6002), "SIGTERM"], [group(6002), "SIGKILL"]]);
  assert.deepEqual(sleeps, [250, 250, 250, 250], "sondeo cada 250 ms hasta graceMs");
  assert.ok(!existsSync(join(dir, PID_FILE)));
});

test("stop con un PID que ya no vive: stale, borra el fichero y no señala", async () => {
  const dir = project();
  storePid(dir, 6003);
  const signals = [];
  const r = await stop({ root: dir, killImpl: (t, s) => (signals.push([t, s]), dead()), sleep: noSleep });
  assert.deepEqual([r.result, r.code, r.pid], ["stale", 0, 6003]);
  assert.deepEqual(signals, [[group(6003), 0]], "solo la comprobación con la señal 0");
  assert.ok(!existsSync(join(dir, PID_FILE)));
});

test("stop con un PID no válido sale con código 4 sin señales ni borrar el fichero", async () => {
  for (const text of ["no-es-un-pid\n", "0\n", "-5\n", "12 34\n", "1e3\n", "\n", "99999999999999999999\n"]) {
    const dir = project();
    storePid(dir, text);
    const signals = [];
    const r = await stop({ root: dir, killImpl: (...a) => signals.push(a), sleep: noSleep });
    assert.deepEqual([r.result, r.code, r.pid], ["invalid-pid", 4, null], JSON.stringify(text));
    assert.deepEqual(signals, [], JSON.stringify(text));
    assert.equal(pidOf(dir), text, "conserva el fichero para que la persona lo vea");
  }
});

test("stop no usa pkill, killall, ps ni busca por nombre", () => {
  const files = [
    join(repo, ".apm/skills/stop-phoenix/scripts/stop-phoenix.mjs"),
    join(repo, ".apm/skills/start-phoenix/scripts/start-phoenix.mjs"),
    join(repo, ".apm/skills/setup-phoenix/scripts/phoenix-process.mjs"),
  ];
  for (const file of files) {
    const code = readFileSync(file, "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.doesNotMatch(code, /\b(pkill|killall|pgrep|lsof)\b/, file);
    assert.doesNotMatch(code, /["'`]ps["'`]/, file);
    assert.doesNotMatch(code, /taskkill|wmic/, file);
  }
});

// --- Observación: un PID obsoleto o ya muerto ---

test("stop con un PID muerto no señala; con un PID reutilizado por otro grupo lo señala (observación)", async () => {
  // Hoy el único control es la señal 0 al grupo -pid: no se comprueba que el proceso sea el de start-phoenix.
  const dead1 = project();
  storePid(dead1, 7001);
  const muerto = [];
  const a = await stop({ root: dead1, killImpl: (t, s) => (muerto.push([t, s]), dead()), sleep: noSleep });
  assert.equal(a.result, "stale");
  assert.ok(muerto.every(([, s]) => s === 0), "con el grupo ya inexistente solo se envía la señal 0");

  // PID obsoleto (reinicio, PID reutilizado) cuyo grupo hoy pertenece a un proceso ajeno: stop lo para.
  const reused = project();
  storePid(reused, 7002);
  const ajeno = [];
  let terminated = false;
  const b = await stop({
    root: reused,
    killImpl: (target, signal) => {
      ajeno.push([target, signal]);
      if (signal === "SIGTERM") terminated = true;
      if (signal === 0 && terminated) dead();
      return true;
    },
    sleep: noSleep,
  });
  assert.equal(b.result, "stopped", "no verifica que el PID sea el de start-phoenix");
  assert.deepEqual(ajeno.filter(([, s]) => s !== 0), [[group(7002), "SIGTERM"]]);

  // Con un proceso ajeno de otro usuario (EPERM en la señal 0) cuenta como vivo y SIGTERM falla: stop lanza el error y deja el fichero.
  const foreign = project();
  storePid(foreign, 7003);
  const eperm = () => {
    throw Object.assign(new Error("sin permiso"), { code: "EPERM" });
  };
  await assert.rejects(() => stop({ root: foreign, killImpl: eperm, sleep: noSleep }), (e) => e.code === "EPERM");
  assert.equal(pidOf(foreign), "7003\n", "el PID queda guardado");
});

test("stop con un proceso real propio: la señal 0 al grupo distingue al líder del grupo", { skip: WIN ? "sin grupos de procesos en Windows" : false }, async () => {
  const dir = project();
  // Proceso propio de la prueba, en su grupo (como lo lanza start-phoenix) y otro que comparte el grupo del runner.
  const leader = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "ignore" });
  const follower = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  try {
    assert.ok(Number.isInteger(leader.pid) && Number.isInteger(follower.pid));
    assert.equal(isAlive(leader.pid), true, "el líder de su grupo está vivo");
    assert.equal(isAlive(follower.pid), false, "un proceso que no lidera su grupo no responde a -pid: se trata como muerto");

    storePid(dir, leader.pid);
    const exited = new Promise((ok) => leader.once("exit", (code, signal) => ok({ code, signal })));
    const r = await stop({ root: dir, graceMs: 5000 });
    assert.deepEqual([r.result, r.code, r.pid], ["stopped", 0, leader.pid]);
    assert.equal(r.signal, "SIGTERM");
    assert.equal((await exited).signal, "SIGTERM");
    assert.ok(!existsSync(join(dir, PID_FILE)));
    assert.equal(follower.exitCode, null, "no tocó a otros procesos");
  } finally {
    leader.kill("SIGKILL");
    follower.kill("SIGKILL");
  }
});

// --- Interacción con reset y CLI ---

test("reset --drop-data se niega con el proceso vivo y funciona tras stop", async () => {
  const dir = project();
  const spawnImpl = fakeSpawn(6100);
  await start({ root: dir, run: UV_OK, spawnImpl, fetchImpl: readyAfter(spawnImpl), killImpl: alive, sleep: noSleep });
  writeFileSync(join(dir, DATA_DIR, "phoenix.db"), "datos");

  await assert.rejects(
    () => reset({ root: dir, dropData: true, killImpl: alive }),
    (e) => e instanceof SetupPhoenixError && e.code === 3 && /\/stop-phoenix/.test(e.message),
  );
  assert.equal(readFileSync(join(dir, DATA_DIR, "phoenix.db"), "utf8"), "datos");
  assert.equal(pidOf(dir), "6100\n");

  const soft = await reset({ root: dir, killImpl: alive });
  assert.ok(soft.warnings.some((w) => w.includes("/stop-phoenix") && w.includes("6100")));
  assert.ok(existsSync(join(dir, PHOENIX_DIR, "data")));

  let term = false;
  await stop({
    root: dir,
    killImpl: (target, signal) => {
      if (signal === "SIGTERM") term = true;
      if (signal === 0 && term) dead();
      return true;
    },
    sleep: noSleep,
  });
  const hard = await reset({ root: dir, dropData: true, killImpl: dead });
  assert.equal(hard.data.dropped, true);
  assert.ok(!existsSync(join(dir, PHOENIX_DIR)));
});

test("la CLI de start y stop imprime JSON y sale con el código del resultado", async () => {
  const dir = project();
  const a = await executeStart(["--root", dir, "--timeout", "3"], { run: UV_MISSING, spawnImpl: fakeSpawn(), fetchImpl: up, killImpl: alive, sleep: noSleep });
  assert.equal(a.code, 3);
  const parsed = JSON.parse(a.output);
  assert.equal(parsed.result, "uv-missing");
  assert.equal(parsed.install, UV_INSTALL);
  assert.ok(!("code" in parsed), "el código no sale en el JSON");

  const spawn6200 = fakeSpawn(6200);
  const b = await executeStart(["--root", dir], { run: UV_OK, spawnImpl: spawn6200, fetchImpl: readyAfter(spawn6200), killImpl: alive, sleep: noSleep });
  assert.equal(b.code, 0);
  assert.deepEqual(Object.keys(JSON.parse(b.output)).sort(), ["log", "pid", "result", "url"]);

  const c = await executeStop(["--root", dir], { killImpl: dead, sleep: noSleep });
  assert.equal(c.code, 0);
  assert.equal(JSON.parse(c.output).result, "stale");
  const d = await executeStop(["--root", dir], { killImpl: dead, sleep: noSleep });
  assert.equal(JSON.parse(d.output).result, "not-running");

  const sinPhoenix = project({ phoenixDir: false });
  await assert.rejects(() => executeStart(["--root", sinPhoenix], { run: UV_OK }), (e) => e instanceof StartPhoenixError && e.code === 2);
});

test("parseArgs de start y stop valida las opciones con código 2", () => {
  assert.deepEqual(parseStartArgs([]), { root: null, timeoutSec: 90 });
  assert.deepEqual(parseStartArgs(["--root", "/x", "--timeout", "5"]), { root: "/x", timeoutSec: 5 });
  for (const argv of [["--timeout"], ["--timeout", "abc"], ["--timeout", "-1"], ["--timeout", "1.5"], ["--root"], ["--root", "--timeout"], ["--nope"]]) {
    assert.throws(() => parseStartArgs(argv), (e) => e instanceof StartPhoenixError && e.code === 2, argv.join(" "));
  }
  assert.deepEqual(parseStopArgs([]), { root: null });
  assert.deepEqual(parseStopArgs(["--root", "/x"]), { root: "/x" });
  for (const argv of [["--root"], ["--root", ""], ["--timeout", "5"], ["--skip"]]) {
    assert.throws(() => parseStopArgs(argv), (e) => e instanceof StopPhoenixError && e.code === 2, argv.join(" "));
  }
});

test("los SKILL.md de start y stop dicen lo que RF-38 pide", () => {
  const startMd = readFileSync(join(repo, ".apm/skills/start-phoenix/SKILL.md"), "utf8");
  const stopMd = readFileSync(join(repo, ".apm/skills/stop-phoenix/SKILL.md"), "utf8");
  assert.match(startMd, /^name: start-phoenix$/m);
  assert.match(stopMd, /^name: stop-phoenix$/m);
  assert.match(startMd, /fuera del sandbox/);
  assert.match(startMd, /pypi\.org/);
  assert.match(startMd, /--timeout SEGUNDOS/);
  assert.match(startMd, /127\.0\.0\.1/);
  assert.match(stopMd, /SIGTERM/);
  assert.match(stopMd, /SIGKILL/);
  assert.match(stopMd, /\.phoenix\/phoenix\.pid/);
});
