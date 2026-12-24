// Loaded into the plugin's script by its tests. It writes down what the script does and which processes it starts, so
// that a test can wait for them. With SLOW set, the script's clock runs that much slower, so that its time limits
// aren't reached on a busy computer.
const fs = require("node:fs");
const childProcess = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");

const { TRACE, SLOW = "1" } = process.env;
const trace = fs.openSync(TRACE, "a");
const { writeSync } = fs;
const note = (what, detail) => writeSync(trace, `${JSON.stringify({ pid: process.pid, what, detail })}\n`);

const slow = Number(SLOW);
const now = performance.now.bind(performance);
const later = globalThis.setTimeout;
// How long git took on the script's clock, with GIT_TAKES set to the milliseconds for each call. Nobody waits for it.
let passed = 0;
const gitTakes = Number(process.env.GIT_TAKES ?? 0);
let gitWaits = Number(process.env.GIT_WAITS ?? 0);
if (slow > 1) {
  performance.now = () => now() / slow + passed;
  globalThis.setTimeout = (work, ms, ...args) => later(work, ms > 1000 ? ms * slow : ms, ...args);
}

// A computer whose clock is wrong by this much.
const realNow = Date.now.bind(Date);
if (process.env.SHIFT) Date.now = () => realNow() + Number(process.env.SHIFT);

const { spawn, spawnSync } = childProcess;
childProcess.spawn = (command, args, options) => {
  const child = spawn(command, args, options);
  note("spawn", { args, pid: child.pid, detached: options.detached, hidden: options.windowsHide, stdio: options.stdio });
  return child;
};
childProcess.spawnSync = (command, args, options) => {
  note("spawnSync", { command });
  // Claude Code stops a hook halfway, while git works.
  if (process.env.STOP_AT_GIT) process.exit(0);
  // A git that really keeps the script waiting, once.
  if (gitWaits) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, gitWaits);
  gitWaits = 0;
  passed += Math.min(gitTakes, options.timeout ?? gitTakes);
  if (gitTakes > options.timeout) return { error: Object.assign(new Error("spawnSync git ETIMEDOUT"), { code: "ETIMEDOUT" }), status: null };
  return spawnSync(command, args, { ...options, timeout: options.timeout && options.timeout * slow });
};
for (const name of ["readFileSync", "readdirSync", "statSync", "lstatSync", "existsSync"]) {
  const real = fs[name];
  fs[name] = (path, ...rest) => {
    // Node's own loader reads the script's files.
    if (typeof path === "string" && !/agent-plugin[\\/](src|package\.json)/.test(path)) note("read", path);
    // A busy disk.
    if (process.env.READ_TAKES && /item-/.test(path)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.READ_TAKES));
    return real(path, ...rest);
  };
}
const { native } = fs.realpathSync;
fs.realpathSync.native = (path) => {
  note("read", path);
  return native(path);
};
// The tests' servers are on this computer. Nothing may reach another one, whatever the script does.
const LOCAL = ["127.0.0.1", "localhost"];
const hostOf = (to) => (typeof to === "string" || to instanceof URL ? new URL(to).hostname : (to?.hostname ?? to?.host));
for (const web of [require("node:http"), require("node:https")]) {
  for (const name of ["request", "get"]) {
    const real = web[name];
    web[name] = (to, options, ...rest) => {
      // The options can name another host than the address does.
      const hosts = [hostOf(to), typeof options === "object" ? hostOf(options) : undefined].filter((host) => host !== undefined);
      if (hosts.length && hosts.every((host) => LOCAL.includes(host))) return real(to, options, ...rest);
      note("outside", hosts.join(" "));
      throw Object.assign(new Error("not in a test"), { code: "OUTSIDE" });
    };
  }
}
// A full disk: files can be made, but nothing fits in them.
if (process.env.DISK_FULL) {
  const refuse = (path, data, options) => {
    fs.closeSync(fs.openSync(path, options?.flag ?? "w"));
    throw Object.assign(new Error("no space"), { code: "ENOSPC" });
  };
  fs.writeFileSync = refuse;
  fs.appendFileSync = refuse;
}
// And one where not even an empty file can be made.
if (process.env.NO_MARKS) {
  const { openSync } = fs;
  fs.openSync = (path, flags, ...rest) => {
    if (flags === "a") throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    return openSync(path, flags, ...rest);
  };
}
syncBuiltinESMExports();
process.on("exit", (code) => note("exit", { code, ms: now() }));
