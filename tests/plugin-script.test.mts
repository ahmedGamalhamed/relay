import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, before, describe, test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { outcomeOf } from "../packages/agent-plugin/src/outcome.mjs";
import { CLOSING_LASTS, isRunning, openStore, settings } from "../packages/agent-plugin/src/store.mjs";
import { VERSION } from "../packages/agent-plugin/src/sender.mjs";
import { startRelay } from "./support/relay.mts";
import { fieldsOf, SENT } from "./support/sent-fields.mts";

// The real script runs as Claude Code runs it, with recorded hook inputs. Each test has its own server, data folder and
// repo, so they can run side by side. Most of the time goes to starting processes.
const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, "../packages/agent-plugin/src/versolle.mjs");
const TRACE = join(here, "support/hook-trace.cjs").replaceAll("\\", "/");
const FIXTURES = join(here, "fixtures/claude-hooks");
const TOKEN = "rly_test_SECRET_TOKEN";
const TOGETHER = 4;
const SLOW = 12; // The script's own clock runs this much slower, except where a test is about time.

const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "relay-plugin-script-")));
const temp = join(folder, "temp");
mkdirSync(temp);
writeFileSync(join(folder, "gitconfig"), "[user]\nname = Test\nemail = test@example.com\n[init]\ndefaultBranch = main\n");
const env: Record<string, string | undefined> = { ...process.env, GIT_CONFIG_GLOBAL: join(folder, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", TMPDIR: temp, TEMP: temp, TMP: temp };
for (const name of Object.keys(env)) if (/^(CLAUDE_|VERSOLLE_|NODE_|GIT_(?!CONFIG_))/i.test(name)) delete env[name];

type Json = Record<string, any>;
type Reply = { status?: number; body?: unknown; hang?: boolean; wait?: number };
type Call = { path: string; auth?: string; raw: string; body: Json; at: number };
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const WORK = `wrk_${uuid(1)}`;
const CLAIM = `ses_${uuid(2)}`;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const fixture = (name: string): Json => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));

// Background processes write to it at the same time, so what comes after the last line break can be half a line.
const readTrace = (path: string) => readFileSync(path, "utf8").split("\n").slice(0, -1).map((line) => JSON.parse(line) as { pid: number; what: string; detail: any });
test("a trace line that is still being written isn't read until it is finished", () => {
  const path = join(folder, "half-trace");
  const line = JSON.stringify({ pid: 1, what: "read", detail: "a.ts" });
  writeFileSync(path, `${line}\n${line.slice(0, -4)}`);
  assert.equal(readTrace(path).length, 1);
  writeFileSync(path, `${line}\n${line}\n`);
  assert.equal(readTrace(path).length, 2);
});

let blank: string;
before(() => {
  blank = join(folder, "blank");
  mkdirSync(join(blank, "web"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: blank, env: env as NodeJS.ProcessEnv, stdio: "pipe" });
  writeFileSync(join(blank, "a.ts"), "one\n");
  writeFileSync(join(blank, "web/b.ts"), "two\n");
  writeFileSync(join(blank, "package.json"), '{"scripts":{"test":"x","typecheck":"x","build":"x"}}');
  writeFileSync(join(blank, "web/package.json"), '{"scripts":{"test":"x"}}');
  git("init", "-q");
  git("remote", "add", "origin", "https://sam:SECRETPASS@github.com/acme/app.git");
  git("add", "-A");
  git("commit", "-qm", "First");
});
after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const sent = new Set<string>(); // the fields of every request in this file
let count = 0;
/** A computer with the plugin, a repo, and a server to report to. */
async function world(t: TestContext, { name = "app", answer, started = true }: { name?: string; answer?: (call: Call) => Reply | undefined | Promise<Reply>; started?: boolean } = {}) {
  const base = join(folder, `w${++count}`);
  const repo = join(base, name);
  const data = join(base, "data");
  mkdirSync(data, { recursive: true });
  cpSync(blank, repo, { recursive: true });
  const calls: Call[] = [];
  const open = new Set<ServerResponse>();
  const self = { answer: answer ?? ((): Reply | undefined => undefined) };
  const server: Server = createServer(async (req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) raw += chunk;
    const call = { path: req.url!, auth: req.headers.authorization, raw, body: JSON.parse(raw), at: Date.now() };
    calls.push(call);
    for (const field of fieldsOf(call.body)) sent.add(field);
    const reply = (await self.answer(call)) ?? {};
    if (reply.hang) return void open.add(res);
    if (reply.wait) await sleep(reply.wait);
    res.writeHead(reply.status ?? 200, { "content-type": "application/json" });
    const usual = call.path === "/api/agent/start" ? { text: "THE BRIEF", project: "app", checks: [] } : { ok: true, ...(call.body.claimed && { project: "app" }) };
    res.end(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? usual));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const trace = join(base, "trace");
  writeFileSync(trace, "");
  const traced = () => readTrace(trace);

  // Most tests are about a session that started before and has a project. They don't have to start it.
  const known = new Set<string>();
  const hasStarted = (input: Json, extra: Json) => {
    const at = { CLAUDE_PLUGIN_DATA: data, CLAUDE_PLUGIN_OPTION_URL: url, CLAUDE_PLUGIN_OPTION_TOKEN: TOKEN, ...extra };
    const key = JSON.stringify([input.session_id, at.CLAUDE_PLUGIN_DATA, at.CLAUDE_PLUGIN_OPTION_URL, at.CLAUDE_PLUGIN_OPTION_TOKEN]);
    if (!known.has(key) && started && input.hook_event_name !== "SessionStart") openStore(at)?.session(input.session_id).setProject(true);
    known.add(key);
  };

  /** Runs the script on one hook input, and gives what a person could see of it. */
  const raw = (text: string, extra: Json = {}, args: string[] = []) =>
    new Promise<{ code: number | null; out: string; err: string; ms: number }>((done, fail) => {
      const child = spawn(process.execPath, [SCRIPT, ...args], {
        env: {
          ...env, NODE_OPTIONS: `--require "${TRACE}"`, TRACE: trace, SLOW: String(SLOW), CLAUDE_PLUGIN_DATA: data,
          CLAUDE_PLUGIN_OPTION_URL: url, CLAUDE_PLUGIN_OPTION_TOKEN: TOKEN, ENV_SECRET: "env-SECRET-value", ...extra,
        } as NodeJS.ProcessEnv,
        cwd: folder,
        windowsHide: true,
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (err += chunk));
      child.on("error", fail);
      child.stdin.on("error", () => {});
      child.stdin.end(text);
      // "close" waits for the output to end too, so a background sender that held on to it would show here.
      child.on("close", (code) => done({ code, out, err, ms: traced().find((entry) => entry.pid === child.pid && entry.what === "exit")?.detail.ms }));
    });
  const input = (fix: string, over: Json = {}) => ({ ...fixture(fix), session_id: "s1", cwd: repo, ...over });
  /** The same, checking that nobody notices it. */
  const hook = async (fix: string, over: Json = {}, extra: Json = {}) => {
    hasStarted(input(fix, over), extra);
    const run = await raw(JSON.stringify(input(fix, over)), extra);
    assert.deepEqual([run.code, run.err], [0, ""], `${fix}: must be silent`);
    return run;
  };
  /** Waits until every background process has ended. */
  const settled = async () => {
    for (let i = 0; i < 2400; i++) {
      if (!traced().some((entry) => entry.what === "spawn" && isRunning(entry.detail.pid))) return;
      await sleep(50);
    }
    assert.fail("a background process didn't end");
  };
  const quietly = async (fix: string, over: Json = {}, extra: Json = {}) => {
    const run = await hook(fix, over, extra);
    assert.equal(run.out, "", `${fix}: must print nothing`);
    await settled();
  };
  let uses = 0;
  /** A command from before to after. `during` is what happens while it runs. */
  const command = async (fix: string, { command: text, during, over = {}, extra = {}, id = `toolu_${++uses}_${count}` }: Json = {}) => {
    const done = input(fix, { ...over, tool_use_id: id });
    if (text) done.tool_input = { ...done.tool_input, command: text };
    const { tool_response, error, duration_ms, is_interrupt, ...start } = done;
    await quietly("bash-pass-before", { ...start, hook_event_name: "PreToolUse" }, extra);
    await during?.();
    await quietly(fix, done, extra);
    return id as string;
  };
  const claim = (over: Json = {}, ids = { work: WORK, session: CLAIM }, extra: Json = {}) =>
    quietly("mcp-claim", {
      tool_input: { id: ids.work },
      tool_response: [{ type: "text", text: JSON.stringify({ work: { id: ids.work, title: "TITLE-SECRET" }, session: ids.session, rules: [] }) }],
      ...over,
    }, extra);
  const markBuilt = (over: Json = {}, extra: Json = {}) =>
    quietly("mcp-claim-before", { tool_name: "mcp__plugin_versolle_relay__mark_built", tool_input: { id: WORK }, ...over }, extra);
  const reports = () => calls.filter((call) => call.path === "/api/agent/report").map((call) => call.body);
  const checks = () => reports().flatMap((report) => report.checks ?? []);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env: env as NodeJS.ProcessEnv, encoding: "utf8", stdio: "pipe" }).trim();
  const files = () => (readdirSync(data, { recursive: true }) as string[]).filter((file) => !/^\w+$/.test(basename(file)) || !readdirSafe(join(data, file)));
  const stored = () => files().map((file) => `${file}\n${readSafe(join(data, file))}`).join("\n");
  t.after(async () => {
    for (const res of open) res.destroy();
    await settled();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  let gates = 0;
  /** What a script waits for, until `letOn`. */
  const gate = (name: "SENDER_WAITS_FOR" | "GIT_WAITS_FOR") => {
    const path = join(base, `gate${++gates}`);
    const made = Date.now();
    return { held: { [name]: path } as Json, letOn: () => writeFileSync(path, ""), age: () => Date.now() - made };
  };
  const letGo = () => {
    for (const res of open) res.destroy();
    open.clear();
  };
  return {
    session: (id = "s1") => openStore({ CLAUDE_PLUGIN_DATA: data, CLAUDE_PLUGIN_OPTION_URL: url, CLAUDE_PLUGIN_OPTION_TOKEN: TOKEN })!.session(id),
    self, repo, data, url, calls, reports, checks, raw, input, hook, settled, quietly, command, claim, markBuilt, git, files, stored, traced, letGo, gate,
    log: () => readSafe(join(data, "log")),
    items: () => files().filter((file) => basename(file).startsWith("item-")).map((file) => basename(file)),
    write: (file: string, text: string) => writeFileSync(join(repo, file), text),
  };
}
type World = Awaited<ReturnType<typeof world>>;
/**
 * For a test in which a session's end has to be waiting when `letOn` is called. That wait has a limit on the real clock,
 * so the test starts over if the computer was too busy to stay within it.
 */
async function whileEndWaits(waits: "SENDER_WAITS_FOR" | "GIT_WAITS_FOR", make: () => Promise<World>, work: (w: World, gate: ReturnType<World["gate"]>) => Promise<void>) {
  for (let tries = 1; ; tries++) {
    const w = await make();
    const gate = w.gate(waits);
    let age = 0;
    try {
      return await work(w, { ...gate, letOn: () => { age = gate.age(); gate.letOn(); } });
    } catch (error) {
      gate.letOn();
      if (tries === 5 || (age || gate.age()) < CLOSING_LASTS / 2) throw error;
    }
  }
}
const readdirSafe = (path: string) => { try { return readdirSync(path); } catch { return null; } };
const readSafe = (path: string) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
const results = (w: World) => w.checks().map((check) => [check.shown, check.subdir, check.result, check.why]);
const contextOf = (out: string) => JSON.parse(out).hookSpecificOutput;
/** What open_project answers. The test with the real API checks that this is right. */
const opened = (slug: string) => [{ type: "text", text: JSON.stringify({ project: { slug, name: "My app", repoUrl: null }, created: false, rules: [], context: [], notes: [], work: [] }) }];
const REFUSED: Reply = { status: 400, body: { error: "Invalid report" } };
const NO_GIT = { GIT_TAKES: "60000" };
const DOWN: Reply = { status: 500, body: { error: "Down" } };

/** Nothing that must stay on the computer is in a request, in a stored file or in a process's arguments. */
function assertPrivate(w: World, ...secrets: string[]) {
  const never = ["SECRET", "12 passed", "3 errors", "ELIFECYCLE", ...secrets];
  const places = { requests: w.calls.map((call) => call.raw).join("\n"), files: w.stored(), args: JSON.stringify(w.traced().filter((entry) => entry.what === "spawn").map((entry) => entry.detail.args)) };
  for (const [place, text] of Object.entries(places)) {
    for (const secret of never) assert.ok(!text.includes(secret), `${secret} is in the ${place}`);
    for (const path of [w.repo, folder]) assert.ok(!text.replaceAll("\\\\", "\\").includes(path), `a path is in the ${place}`);
  }
}

test("a process that has ended isn't running, also where nobody collects it, as in a container", { skip: process.platform !== "linux" && "only Linux keeps them" }, async (t) => {
  // The shell starts a process and becomes a program that never looks at it.
  const parent = spawn("sh", ["-c", "sleep 0 & echo $!; exec sleep 20"], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => parent.kill());
  const pid = Number(await new Promise((done) => parent.stdout.once("data", done)));
  for (let i = 0; i < 100 && isRunning(pid); i++) await sleep(20);
  assert.doesNotThrow(() => process.kill(pid, 0), "it is still listed");
  assert.equal(isRunning(pid), false);
  assert.equal(isRunning(parent.pid!), true);
});

describe("the script", { concurrency: TOGETHER }, () => {
  test("a session start prints the brief and says which session it is", async (t) => {
    const w = await world(t, { name: "my äpp ✓" });
    const { out } = await w.hook("session-start-startup");
    assert.deepEqual(contextOf(out), { hookEventName: "SessionStart", additionalContext: "THE BRIEF" });
    await w.settled();
    assert.equal(w.calls[0].path, "/api/agent/start");
    assert.equal(w.calls[0].auth, `Bearer ${TOKEN}`);
    const { machine, folder: hash, sentAt, ...rest } = w.calls[0].body;
    assert.deepEqual(rest, { v: VERSION, agent: "claude-code", session: "s1", source: "startup", repo: "https://github.com/acme/app.git" });
    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.ok(Math.abs(sentAt - Date.now()) < 600_000 && machine);
    assertPrivate(w);
  });

  test("results: passed, failed, piped, background, timed out, and killed by a time limit", async (t) => {
    const w = await world(t);
    await w.command("bash-pass");
    await w.command("bash-fail");
    await w.command("bash-piped");
    await w.command("bash-background");
    await w.command("bash-timeout");
    await w.command("bash-timeout-killed");
    assert.deepEqual(results(w), [
      ["pnpm test", "", "passed", null],
      ["pnpm typecheck", "", "failed", null],
      ["pnpm typecheck", "", "unknown", "piped"],
      ["pnpm test", "", "unknown", "background"],
      ["pnpm test:slow", "", "unknown", "background"],
      ["pnpm test:slow", "", "unknown", null],
    ]);
    const [pass, fail, piped] = w.checks();
    assert.match(pass.contentId, /^[0-9a-f]{64}$/);
    assert.deepEqual([fail.contentId, piped.contentId], [pass.contentId, null]);
    assert.deepEqual([pass.kind, pass.core, pass.full, pass.whole, pass.listed], ["test", "pnpm test", true, true, null]);
    // The same on every computer, as nothing was left out of the command.
    assert.equal(pass.checkId, createHash("sha256").update('["","pnpm test"]').digest("hex"));
    assertPrivate(w);
  });

  test("the same results from PowerShell", async (t) => {
    const w = await world(t);
    await w.command("powershell-pass");
    await w.command("powershell-fail");
    await w.command("powershell-piped");
    await w.command("powershell-then-echo");
    await w.command("powershell-background");
    await w.command("powershell-timeout");
    await w.command("powershell-subfolder-fail", { over: { cwd: w.repo } });
    assert.deepEqual(results(w), [
      ["pnpm test", "", "passed", null],
      ["pnpm typecheck", "", "failed", null],
      ["pnpm typecheck", "", "unknown", "piped"],
      ["pnpm typecheck", "", "unknown", "hidden"],
      ["pnpm test", "", "unknown", "background"],
      ["pnpm test:slow", "", "unknown", "background"],
      ["pnpm test", "web", "failed", null],
    ]);
  });

  test("a failing chain reports every check in it as failed", async (t) => {
    const w = await world(t);
    await w.command("bash-fail", { command: "pnpm build && pnpm test" });
    assert.deepEqual(results(w), [["pnpm build", "", "failed", null], ["pnpm test", "", "failed", null]]);
    assert.equal(w.reports().length, 1);
  });

  test("a pass while a file changed is unknown, and a failure stays failed", async (t) => {
    const w = await world(t);
    let n = 0;
    const during = () => w.write("a.ts", `edit ${++n}\n`);
    await w.command("bash-pass", { during });
    await w.command("bash-fail", { during });
    assert.deepEqual(results(w), [["pnpm test", "", "unknown", "changed"], ["pnpm typecheck", "", "failed", null]]);
    assert.deepEqual(w.checks().map((check) => check.contentId), [null, null]);
  });

  test("files changed on both sides of a check: a pass is unknown, and a failure stays failed with its content id", async (t) => {
    const w = await world(t);
    const swap = "git stash && pnpm test && git stash pop";
    await w.command("bash-pass", { command: swap });
    await w.command("bash-fail", { command: swap });
    await w.command("bash-pass", { command: "git stash && pnpm test" });
    await w.command("bash-fail", { command: "git stash && pnpm test" });
    const sent = w.checks();
    assert.deepEqual(sent.map((check) => [check.result, check.why, Boolean(check.contentId)]), [["unknown", "hidden", false], ["failed", null, true], ["passed", null, true], ["failed", null, true]]);
    // If the content differs afterwards, nobody knows which code failed.
    await w.command("bash-fail", { command: swap, during: () => w.write("a.ts", "edit\n") });
    assert.deepEqual([w.checks().at(-1)!.result, w.checks().at(-1)!.contentId], ["failed", null]);
    const fields = ["checkId", "contentId", "core", "full", "kind", "listed", "ranAt", "result", "shown", "subdir", "toolUseId", "whole", "why"];
    for (const check of sent) assert.deepEqual(Object.keys(check).sort(), fields);
  });

  test("a result without its start has no content id", async (t) => {
    const w = await world(t);
    await w.quietly("bash-pass");
    assert.deepEqual(results(w), [["pnpm test", "", "passed", null]]);
    assert.equal(w.checks()[0].contentId, null);
  });

  test("a command that isn't a check sends nothing, and secrets stay here", async (t) => {
    const w = await world(t);
    await w.command("bash-exit-1-not-an-error");
    await w.command("bash-pass", { command: "curl -H 'x: SECRET1' https://example.com" });
    assert.equal(w.calls.length, 0);
    assert.deepEqual(w.files().filter((file) => /before-|item-/.test(file)), []);
    // Down, so that the reports stay in the files too.
    w.self.answer = () => DOWN;
    await w.command("bash-pass", { command: "API_KEY=SECRET2 pnpm test --token=SECRET3" });
    await w.command("bash-pass", { command: "echo SECRET4 && pnpm test --token=SECRET5" });
    assert.equal(w.checks()[0].shown, "pnpm test --token");
    const [first, second] = [w.checks()[0], w.checks().at(-1)!];
    assert.notEqual(first.checkId, second.checkId, "two commands that look the same must stay apart");
    // Trimmed, so nobody can find the rest by trying.
    assert.notEqual(first.checkId, createHash("sha256").update('["","API_KEY=SECRET2 pnpm test --token=SECRET3"]').digest("hex"));
    assertPrivate(w, "curl", "example.com", "API_KEY");
  });

  test("the folder is the one before the command, wherever the shell is after it", async (t) => {
    const w = await world(t);
    const web = join(w.repo, "web");
    // A "cd web" in an earlier call.
    await w.command("bash-pass", { over: { cwd: web } });
    await w.quietly("bash-pass-before", { tool_use_id: "t1", tool_input: { command: "cd web && pnpm test" } });
    await w.quietly("bash-pass", { tool_use_id: "t1", tool_input: { command: "cd web && pnpm test" }, cwd: web });
    assert.deepEqual(results(w), [["pnpm test", "web", "passed", null], ["pnpm test", "web", "passed", null]]);
    assert.ok(w.checks().every((check) => check.contentId));
  });

  /** Folders whose files this repo's content id doesn't cover: another repo's, a linked worktree's and ignored ones. */
  const addOthers = (w: World) => {
    for (const name of ["inner", "nested", "out", "held"]) {
      mkdirSync(join(w.repo, name, "src"), { recursive: true });
      w.write(`${name}/package.json`, '{"scripts":{"test":"x"}}');
    }
    for (const name of ["inner", "nested"]) execFileSync("git", ["init", "-q"], { cwd: join(w.repo, name), env: env as NodeJS.ProcessEnv });
    w.git("worktree", "add", "-q", ".claude/worktrees/x", "-b", "x");
    w.write("held/.gitkeep", "");
    w.write(".gitignore", "inner\nnested\nout/\nheld/*\n!.gitkeep\n");
    w.write("inner/check.sh", "x");
  };

  test("a check in a folder that the repo's content leaves out has no content id", async (t) => {
    const w = await world(t);
    addOthers(w);
    const x = ".claude/worktrees/x";
    for (const command of [
      `cd ${x} && pnpm test`, `pnpm -C ${x} test`, `npm --prefix ${x}/web test`, `cd ${w.repo.replaceAll("\\", "/")}/${x} && pnpm test`,
      "cd inner && pnpm test", "pnpm --dir=inner test", "make -C nested test", "cd nested/src && pnpm test",
      "cd out && pnpm test", "cd out/src && pnpm test", "cd held && pnpm test", "yarn --cwd held test",
    ]) {
      const from = w.checks().length;
      await w.command("bash-pass", { command });
      const [check] = w.checks().slice(from);
      assert.deepEqual([check.result, check.why, check.contentId], ["passed", "elsewhere", null], command);
    }
    // The session itself in an ignored folder.
    await w.command("bash-pass", { over: { cwd: join(w.repo, "out") } });
    assert.deepEqual([w.checks().at(-1)!.subdir, w.checks().at(-1)!.contentId], ["out", null]);
    // A failure there counts, and a folder of the repo itself is as before.
    await w.command("bash-fail", { command: `cd ${x} && pnpm typecheck` });
    assert.deepEqual([w.checks().at(-1)!.result, w.checks().at(-1)!.why, w.checks().at(-1)!.contentId], ["failed", null, null]);
    const both = { command: "cd out && pnpm test && cd ../web && pnpm test" };
    await w.command("bash-pass", both);
    const lastTwo = () => w.checks().slice(-2).map((check) => [check.subdir, check.result, check.why, Boolean(check.contentId)]);
    assert.deepEqual(lastTwo(), [["out", "passed", "elsewhere", false], ["web", "passed", null, true]]);
    // An edit here meanwhile says nothing about the check there.
    await w.command("bash-pass", { ...both, during: () => w.write("a.ts", "edited\n") });
    assert.deepEqual(lastTwo(), [["out", "passed", "elsewhere", false], ["web", "unknown", "changed", false]]);
    // A piped one there has no result, as anywhere.
    await w.command("bash-piped", { command: `cd ${x} && pnpm test | tail -5` });
    assert.deepEqual([w.checks().at(-1)!.result, w.checks().at(-1)!.why], ["unknown", "piped"]);
  });

  test("the project's own check that works in such a folder has no content id either", async (t) => {
    const ownChecks = ["cd inner && pnpm test", "pnpm -C inner test", "pnpm --filter ./out test", "./inner/check.sh", "cd web && pnpm test", "node web/b.ts", "pushd web && pnpm test && popd"];
    const w = await world(t, { answer: ({ path }) => (path.endsWith("start") ? { body: { text: "B", project: "app", checks: ownChecks } } : undefined) });
    addOthers(w);
    await w.hook("session-start-startup");
    await w.settled();
    for (const command of ownChecks) await w.command("bash-pass", { command });
    const own = w.checks().filter((check) => check.listed);
    assert.deepEqual(own.map((check) => [check.listed, check.why, Boolean(check.contentId)]), ownChecks.map((text) => [text, /web/.test(text) ? null : "elsewhere", /web/.test(text)]));
  });

  /** A command that another plugin changed after our first hook had seen it. */
  const rewritten = async (w: World, fix: string, first: string, ran: string, over: Json = {}) => {
    const tool_use_id = `rewritten_${w.calls.length}`;
    await w.quietly("bash-pass-before", { tool_use_id, tool_input: { command: first } });
    const from = w.checks().length;
    await w.quietly(fix, { tool_use_id, tool_input: { command: ran }, ...over });
    return w.checks().slice(from).map((check) => [check.shown, check.subdir, check.result, check.why, Boolean(check.contentId)]);
  };

  test("a command that was changed before it ran proves nothing, and its failure stays", async (t) => {
    const w = await world(t);
    for (const ran of ["pnpm test 2>&1 | tail -5", "pnpm test; true", "pnpm test one.test.ts", "cd web && pnpm test", "shorten pnpm test", "pnpm typecheck", "git stash && pnpm test && git stash pop"]) {
      assert.deepEqual(await rewritten(w, "bash-pass", "pnpm test", ran), [["pnpm test", "", "unknown", "hidden", false]], ran);
    }
    assert.deepEqual(await rewritten(w, "bash-fail", "pnpm test", "shorten pnpm test"), [["pnpm test", "", "failed", null, false]]);
    assert.deepEqual(await rewritten(w, "bash-fail", "pnpm test", "pnpm test 2>&1 | tail -5"), [["pnpm test", "", "failed", null, false]]);
    assert.deepEqual(await rewritten(w, "bash-fail", "pnpm test 2>&1 | tail -5", "pnpm test"), [["pnpm test", "", "failed", null, false]]);
    // What really ran failed too.
    assert.deepEqual(await rewritten(w, "bash-fail", "pnpm test", "pnpm typecheck"), [["pnpm typecheck", "", "failed", null, false], ["pnpm test", "", "failed", null, false]]);
    // Nothing that matters is different, also when the shell has moved meanwhile.
    assert.deepEqual(await rewritten(w, "bash-pass", "pnpm test", "pnpm test 2>&1"), [["pnpm test", "", "passed", null, true]]);
    assert.deepEqual(await rewritten(w, "bash-pass", "cd web && pnpm test", "cd web && pnpm test", { cwd: join(w.repo, "web") }), [["pnpm test", "web", "passed", null, true]]);
  });

  test("a project reached through a link", async (t) => {
    const w = await world(t);
    const link = `${w.repo}-link`;
    symlinkSync(w.repo, link, "junction");
    const run = `cd ${link.replaceAll("\\", "/")}/web && pnpm test`;
    await w.command("bash-fail", { command: run, over: { cwd: link } });
    await w.command("bash-pass", { command: run, over: { cwd: link } });
    assert.deepEqual(results(w), [["pnpm test", "web", "failed", null], ["pnpm test", "web", "passed", null]]);
    assert.ok(w.checks()[1].contentId);
  });

  test("a command that never started has no result", async (t) => {
    const w = await world(t);
    const failed = (error: string, text = "pnpm test", over: Json = {}) => w.command("bash-fail", { command: text, over: { error, ...over } });
    await w.command("powershell-parser-error", { over: { cwd: w.repo } });
    await failed('Exit code 1\n[ERR_PNPM_NO_SCRIPT] Missing script: lint\n\nCommand "lint" not found.', "pnpm run lint");
    await failed("Exit code 127\n/usr/bin/bash: line 1: pnpm: command not found");
    assert.deepEqual([w.calls.length, w.items()], [0, []]);
    await failed("Exit code 1\n$ pnpm run unit\n[ERR_PNPM_NO_SCRIPT] Missing script: unit");
    assert.deepEqual(results(w), [["pnpm test", "", "failed", null]]);
  });

  test("two scripts finishing at once lose neither check", async (t) => {
    const w = await world(t);
    const done = ["bash-pass", "bash-fail", "bash-piped", "bash-pass"].map((fix, n) => ({ fix, id: `t${n}` }));
    await Promise.all(done.map(({ fix, id }) => w.hook(fix, { tool_use_id: id })));
    await w.settled();
    assert.deepEqual([...new Set(w.checks().map((check) => check.toolUseId))].sort(), ["t0", "t1", "t2", "t3"]);
    assert.deepEqual(w.items(), []);
  });

  test("a commit sends the state, and two turns with nothing new send one report", async (t) => {
    const w = await world(t);
    await w.hook("session-start-startup");
    await w.settled();
    w.write("a.ts", "two\n");
    w.git("commit", "-qam", "Second");
    await w.quietly("bash-pass", { tool_input: { command: 'git add -A && git commit -m "SECRET"' } });
    const [{ sentAt, machine, folder: hash, ...report }] = w.reports();
    const { contentId, ...state } = report.state;
    assert.deepEqual(
      { ...report, state },
      {
        v: VERSION, agent: "claude-code", session: "s1",
        state: {
          repo: "https://github.com/acme/app.git", branch: "main", commit: w.git("rev-parse", "HEAD"),
          commits: [{ id: w.git("rev-parse", "HEAD"), subject: "Second", made: { at: Number(w.git("show", "-s", "--format=%ct")) * 1000, branch: "main", wrote: Number(w.git("show", "-s", "--format=%at")) * 1000 } }], files: ["a.ts"], uncommitted: [], unpushed: null,
        },
      },
    );
    assert.equal(hash, w.calls[0].body.folder);
    assert.match(contentId, /^[0-9a-f]{64}$/);
    await w.quietly("stop");
    await w.quietly("stop");
    assert.equal(w.reports().length, 1);
    w.write("new.ts", "");
    await w.quietly("stop");
    await w.quietly("pre-compact");
    assert.deepEqual(w.reports().slice(1).map((entry) => entry.state.uncommitted), [["new.ts"]]);
    assertPrivate(w);
  });

  test("after a check the turn's end sends the state again, once, even if nothing changed", async (t) => {
    const w = await world(t);
    const states = () => w.reports().filter((report) => report.state).map(({ sentAt, ...report }) => report);
    await w.quietly("stop");
    const [first] = states();
    for (const turn of [1, 2]) {
      await w.command("bash-pass");
      await w.quietly("pre-compact");
      await w.command("bash-fail");
      await w.quietly("stop");
      await w.quietly("stop");
      assert.deepEqual(states(), Array(turn + 1).fill(first));
    }
    assertPrivate(w);
  });

  test("a usage limit and another error are told apart, and the next turn clears them", async (t) => {
    const w = await world(t);
    await w.quietly("stop-failure-rate-limit");
    await w.quietly("stop-failure-overloaded");
    await w.quietly("stop");
    assert.deepEqual(w.reports().map((report) => report.stopped), ["limit", "error", undefined]);
    assertPrivate(w, "Request rejected", "API Error", "Overloaded");
  });

  test("a claim is linked by the ids in the tool's reply, and comes with the state", async (t) => {
    const w = await world(t);
    await w.claim();
    await w.claim({ tool_name: "mcp__relay__resume_work", tool_input: { id: `https://versolle.com/app/work/${WORK}` } }, { work: WORK, session: `ses_${uuid(3)}` });
    assert.deepEqual(w.reports().map((report) => report.claimed), [{ work: WORK, session: CLAIM }, { work: WORK, session: `ses_${uuid(3)}` }]);
    assert.ok(w.reports().every((report) => report.state.contentId && report.folder));
    // Refused, another service's ids, and a reply that isn't JSON.
    await w.quietly("mcp-is-error", { tool_name: "mcp__plugin_versolle_relay__claim_work", tool_input: { id: WORK } });
    await w.quietly("mcp-claim");
    await w.quietly("mcp-claim", { tool_response: "Working on it" });
    assert.equal(w.reports().length, 2);
    assertPrivate(w);
  });

  test("a claim's reply as JSON in a string is read too", async (t) => {
    const w = await world(t);
    await w.quietly("mcp-claim-structured", { tool_name: "mcp__versolle__claim_work", tool_response: JSON.stringify({ work: { id: WORK }, session: CLAIM }) });
    assert.deepEqual(w.reports()[0].claimed, { work: WORK, session: CLAIM });
  });

  test("before a task is marked built, unsent checks and a fresh state arrive before the script ends", async (t) => {
    const w = await world(t);
    w.self.answer = () => DOWN;
    await w.claim();
    await w.command("bash-fail");
    w.self.answer = () => undefined;
    const from = w.calls.length;
    for (const [tool, args] of [["mark_built", {}], ["update_work", { status: "released" }], ["leave_handoff", { status: "built" }]] as const) {
      await w.hook("mcp-claim-before", { tool_name: `mcp__relay__${tool}`, tool_input: { id: WORK, ...args } });
      const sent = w.reports().slice(from);
      assert.equal(sent.at(-1)!.before, WORK);
      assert.match(sent.at(-1)!.state.contentId, /^[0-9a-f]{64}$/);
    }
    const sent = w.reports().slice(from).map((report) => (report.claimed ? "claimed" : report.checks ? "checks" : report.before ? "before" : "state"));
    assert.deepEqual(sent, ["claimed", "checks", "before", "before", "before"]);
    // Nothing else is a status change.
    await w.quietly("mcp-claim-before", { tool_name: "mcp__relay__update_work", tool_input: { id: WORK, status: "active" } });
    await w.quietly("mcp-claim-before", { tool_name: "mcp__relay__get_work", tool_input: { id: WORK } });
    assert.equal(w.reports().slice(from).length, 5);
  });

  test("without the checks or the claim there, no status check is sent", async (t) => {
    const w = await world(t);
    w.self.answer = ({ body }) => (body.checks ? DOWN : undefined);
    await w.command("bash-fail");
    await w.markBuilt();
    assert.ok(!w.reports().some((report) => report.before));
    // For the server it isn't about a task that its session never claimed.
    assert.equal(await vouches(w, WORK, {}, { session_id: "s2" }), true);
    // Once it has, another session in the same folder can't vouch for it either.
    await w.claim();
    assert.equal(await vouches(w, WORK, {}, { session_id: "s2" }), false);

    const other = await world(t, { answer: ({ body }) => (body.claimed ? DOWN : undefined) });
    await other.claim();
    await other.markBuilt();
    assert.ok(other.reports().every((report) => report.claimed));
  });

  test("before a plain handoff the claim, the checks and a fresh state arrive too, and vouch for nothing", async (t) => {
    const w = await world(t);
    const handOff = (over: Json = {}) => w.hook("mcp-claim-before", { tool_name: "mcp__relay__leave_handoff", tool_input: { id: WORK, summary: "SECRET" }, ...over });
    w.self.answer = () => DOWN;
    await w.claim();
    await w.command("bash-pass");
    w.self.answer = () => undefined;
    await w.quietly("user-prompt");
    w.write("a.ts", "two\n");
    const from = w.calls.length;
    await handOff();
    const sent = w.reports().slice(from);
    assert.deepEqual(sent.map((report) => (report.claimed ? "claimed" : report.checks ? "checks" : "state")), ["claimed", "checks", "state"]);
    assert.deepEqual([sent[2].state.uncommitted, sent.some((report) => report.before)], [["a.ts"], false]);
    await w.settled();
    // The turn goes on after it.
    await w.quietly("session-end-exit");
    assert.equal(w.reports().at(-1)!.open, true);

    // A state must not get there without the check that came before it.
    w.self.answer = ({ body }) => (body.checks ? DOWN : undefined);
    await w.command("bash-fail", { over: { session_id: "s2" } });
    const states = () => w.reports().filter((report) => report.session === "s2" && report.state).length;
    await handOff({ session_id: "s2" });
    await w.settled();
    assert.equal(states(), 0);
    // It goes out later, as it is no status check.
    w.self.answer = () => undefined;
    await w.quietly("stop", { session_id: "s2" });
    assert.ok(states() > 0);
    assertPrivate(w);
  });

  test("a handoff in a repo without a project sends nothing", async (t) => {
    const w = await world(t, { started: false, answer: (call) => (call.path === "/api/agent/start" ? { body: { text: "", project: null, checks: [] } } : undefined) });
    await w.hook("session-start-startup");
    await w.settled();
    const from = w.calls.length;
    await w.quietly("mcp-claim-before", { tool_name: "mcp__other__leave_handoff", tool_input: { id: "7" } });
    assert.equal(w.calls.length, from);
  });

  test("a status check that got no answer is never sent again", async (t) => {
    const w = await world(t);
    w.self.answer = () => DOWN;
    await w.markBuilt();
    w.self.answer = () => undefined;
    await w.quietly("stop");
    assert.deepEqual(w.reports().map((report) => Boolean(report.before)), [true, false]);
  });

  test("a check refused for good is dropped, and then nothing vouches for that task", async (t) => {
    const w = await world(t);
    await w.claim();
    w.self.answer = ({ body }) => (body.checks ? { status: 400, body: { error: "Invalid report: checks" } } : undefined);
    await w.command("bash-fail");
    assert.deepEqual(w.items(), []);
    assert.match(w.log(), /refused/);
    w.self.answer = () => undefined;
    await w.markBuilt();
    assert.ok(!w.reports().some((report) => report.before));
    // Another task isn't held back.
    const next = { work: `wrk_${uuid(8)}`, session: `ses_${uuid(9)}` };
    await w.claim({}, next);
    await w.markBuilt({ tool_input: { id: next.work } });
    assert.equal(w.reports().at(-1)!.before, next.work);
  });

  const other = { work: `wrk_${uuid(8)}`, session: `ses_${uuid(9)}` };
  const third = { work: `wrk_${uuid(11)}`, session: `ses_${uuid(12)}` };
  /** Marks a task built, and says whether the status check was sent. */
  const vouches = async (w: World, work = WORK, extra: Json = {}, over: Json = {}) => {
    const from = w.reports().length;
    await w.markBuilt({ tool_input: { id: work }, ...over }, extra);
    return w.reports().slice(from).some((report) => report.before === work);
  };

  test("a failure without its note that isn't kept as one holds the task back", async (t) => {
    for (const [fix, text] of [["powershell-subfolder-fail", "cd web; pnpm test"], ["bash-subfolder-fail", "cd web && pnpm test"]]) {
      const w = await world(t);
      await w.claim();
      // The folder is the one after the command, so the check may have run anywhere.
      await w.quietly(fix, { cwd: join(w.repo, "web"), tool_input: { command: text } });
      const isKept = w.checks().some((check) => check.result === "failed");
      assert.equal(await vouches(w), isKept, text);
      // With its note the same failure is one, and says where.
      const known = await world(t);
      await known.claim();
      await known.command(fix, { command: text, over: { cwd: known.repo } });
      assert.deepEqual([results(known), await vouches(known)], [[["pnpm test", "web", "failed", null]], true], text);
    }
  });

  test("a pass that is lost holds nothing back", async (t) => {
    const w = await world(t);
    await w.claim();
    w.self.answer = ({ body }) => (body.checks ? REFUSED : undefined);
    await w.command("bash-pass");
    assert.deepEqual([w.items(), await vouches(w)], [[], true]);
    // An unknown result never blocks anything, so losing it changes nothing.
    await w.command("bash-piped");
    assert.deepEqual([w.items(), await vouches(w)], [[], true]);
    w.self.answer = ({ body }) => (body.checks ? DOWN : undefined);
    await w.command("bash-piped");
    assert.deepEqual([w.items().length, await vouches(w)], [1, true]);
    await w.command("bash-fail");
    assert.equal(await vouches(w), false);
  });

  test("a failure whose task nobody knows holds back only the tasks its session claimed", async (t) => {
    const w = await world(t);
    await w.claim();
    await w.claim({}, third);
    await w.quietly("session-end-exit");
    await w.hook("session-start-resume");
    await w.settled();
    w.self.answer = ({ body }) => (body.checks ? REFUSED : undefined);
    await w.command("bash-fail");
    const s2 = { session_id: "s2" };
    const all = async (extra: Json = {}) => [await vouches(w, WORK, extra, s2), await vouches(w, third.work, extra, s2), await vouches(w, other.work, extra, s2)];
    assert.deepEqual(await all(), [false, false, true]);
    // The same if it is still on its way.
    w.files().filter((file) => basename(file).startsWith("lost")).forEach((file) => rmSync(join(w.data, file)));
    w.self.answer = ({ body }) => (body.checks ? DOWN : undefined);
    await w.command("bash-fail");
    assert.deepEqual(await all(), [false, false, true]);
    assert.deepEqual(await all({ CLAUDE_PLUGIN_OPTION_TOKEN: "rly_other" }), [false, false, true]);
  });

  test("a status check goes out for a task that is named by its number, or by a link with it", async (t) => {
    const w = await world(t);
    await w.claim();
    for (const id of ["ENG-42", "eng-42"]) {
      assert.equal(await vouches(w, id), true, id);
      assert.equal(await vouches(w, id, {}, { tool_input: { id: `https://versolle.com/app/work/${id}?from=home` } }), true, id);
      assert.equal(await vouches(w, id, {}, { tool_input: { id: ` ${id} ` } }), true, id);
    }
    const from = w.reports().length;
    for (const id of ["ENG-0", "ENG42", "TOOLONGKEY-1", "ENG-1234567890", "https://versolle.com/app/projects/app-1"]) await w.markBuilt({ tool_input: { id } });
    assert.equal(w.reports().length, from);
  });

  test("a lost failure holds its task back under its number too", async (t) => {
    const w = await world(t);
    await w.claim();
    w.self.answer = ({ body }) => (body.checks ? REFUSED : undefined);
    await w.command("bash-fail");
    w.self.answer = () => undefined;
    assert.deepEqual([await vouches(w), await vouches(w, "ENG-42")], [false, false]);
    // Nobody here knows ENG-43's id, but only the task that the session holds can be proven.
    await w.claim({}, other);
    assert.equal(await vouches(w, "ENG-43"), true);
    // Of a session that went on, nobody here knows which one that is.
    await w.hook("session-start-resume");
    await w.settled();
    assert.deepEqual([await vouches(w, other.work), await vouches(w, "ENG-43")], [true, false]);
  });

  test("another session's unsent failure holds the task back under its number too", async (t) => {
    const w = await world(t);
    await w.claim({ session_id: "s2" });
    w.self.answer = ({ body }) => (body.checks ? DOWN : undefined);
    await w.command("bash-fail", { over: { session_id: "s2" } });
    await w.claim();
    assert.deepEqual([await vouches(w), await vouches(w, "ENG-42")], [false, false]);
    w.self.answer = () => undefined;
    assert.equal(await vouches(w, "ENG-42"), true);
  });

  test("which tasks a session claimed is known for 90 days", async (t) => {
    const w = await world(t);
    await w.claim();
    const kept = () => w.files().filter((file) => /claims/.test(file));
    assert.equal(kept().length, 1);
    assert.ok(!kept()[0].includes(WORK));
    for (const [days, left] of [[89, 1], [91, 0]]) {
      const at = new Date(Date.now() - days * 86_400_000);
      kept().forEach((file) => utimesSync(join(w.data, file), at, at));
      await w.hook("session-start-startup", { session_id: "new" });
      await w.settled();
      assert.equal(kept().length, left, `after ${days} days`);
    }
  });

  test("a claim or a loss that happens again is kept from then on", async (t) => {
    const w = await world(t);
    w.self.answer = ({ body }) => (body.checks ? REFUSED : undefined);
    const again = async () => {
      await w.claim();
      await w.command("bash-fail");
    };
    await again();
    const marks = () => w.files().filter((file) => /(claims|lost)[\\/]/.test(file)).map((file) => join(w.data, file));
    assert.equal(marks().length, 2);
    const old = new Date(Date.now() - 6 * 86_400_000);
    marks().forEach((file) => utimesSync(file, old, old));
    await again();
    for (const file of marks()) assert.ok(Date.now() - statSync(file).mtimeMs < 3_600_000, file);
  });

  test("a failure lost before any claim holds back the session's first task only", async (t) => {
    const w = await world(t);
    w.self.answer = ({ body }) => (body.checks ? REFUSED : undefined);
    await w.command("bash-fail");
    await w.claim();
    assert.equal(await vouches(w), false);
    await w.claim({}, other);
    assert.deepEqual([await vouches(w, other.work), await vouches(w)], [true, false]);
  });

  test("a claim the server didn't know takes no lost failure with it", async (t) => {
    const w = await world(t);
    w.self.answer = ({ body }) => (body.checks ? REFUSED : body.claimed ? { body: { ok: true } } : undefined);
    await w.command("bash-fail");
    await w.claim();
    w.self.answer = () => undefined;
    // For the server, this is the session's first claim, and the failure goes with it.
    await w.claim({}, other);
    assert.equal(await vouches(w, other.work), false);
  });

  test("a lost failure belongs to the task it ran for, not to the one claimed since", async (t) => {
    const w = await world(t);
    await w.claim();
    w.self.answer = () => DOWN;
    await w.command("bash-fail");
    await w.claim({}, other);
    w.self.answer = ({ body }) => (body.checks ? REFUSED : undefined);
    await w.quietly("stop");
    assert.deepEqual([await vouches(w), await vouches(w, other.work)], [false, true]);
  });

  test("in a resumed session a lost failure holds every task back, as nobody here knows its claims", async (t) => {
    const w = await world(t);
    await w.claim();
    await w.quietly("session-end-exit");
    await w.hook("session-start-resume");
    await w.settled();
    w.self.answer = ({ body }) => (body.checks ? REFUSED : undefined);
    await w.command("bash-fail");
    await w.claim({}, other);
    assert.deepEqual([await vouches(w), await vouches(w, other.work)], [false, false]);
  });

  test("after a change of token, what the old one couldn't send holds its task back", async (t) => {
    const next = { CLAUDE_PLUGIN_OPTION_TOKEN: "rly_other" };
    const w = await world(t);
    await w.claim();
    w.self.answer = ({ auth }) => (auth === `Bearer ${TOKEN}` ? DOWN : undefined);
    const fresh = { session_id: "s2" };
    await w.command("bash-pass");
    assert.equal(await vouches(w, WORK, next, fresh), true, "a pass hides nothing");
    await w.command("bash-fail");
    assert.equal(await vouches(w, WORK, next, fresh), false);
    assert.equal(await vouches(w, other.work, next, fresh), true, "it belongs to another task");
    // One that can't be read could be anything, but its name says whose it is.
    const clear = () => w.files().filter((file) => basename(file).startsWith("item-")).forEach((file) => rmSync(join(w.data, file)));
    const item = w.files().find((file) => basename(file).startsWith("item-check"))!;
    clear();
    writeFileSync(join(w.data, item), "{ br");
    assert.deepEqual([await vouches(w, WORK, next, fresh), await vouches(w, other.work, next, fresh)], [false, true]);
    clear();
    // An unsent claim, and a failure of a session without any.
    await w.claim({ session_id: "s3" }, other);
    assert.deepEqual([await vouches(w, WORK, next, fresh), await vouches(w, other.work, next, fresh)], [true, false]);
    clear();
    const s4 = { session_id: "s4" };
    await w.command("bash-fail", { over: s4 });
    assert.deepEqual([await vouches(w, WORK, next, fresh), await vouches(w, other.work, next, fresh)], [true, true]);
    // Of its own session it may be about any task, and of another once that has claimed the task, also under the new token.
    assert.equal(await vouches(w, WORK, next, s4), false);
    await w.claim(s4, other, next);
    assert.deepEqual([await vouches(w, WORK, next, fresh), await vouches(w, other.work, next, fresh)], [true, false]);
    clear();
    // A piped check hides nothing, whoever ran it.
    await w.command("bash-piped");
    assert.equal(await vouches(w, WORK, next), true);
    const isNew = (call: Call) => call.body.session === "s4" && call.body.claimed;
    assert.ok(w.calls.every((call) => call.auth === `Bearer ${TOKEN}` || isNew(call) || !(call.body.checks || call.body.claimed)), "nothing old goes to the new one");
  });

  test("a failure that was lost under the old token still counts", async (t) => {
    const w = await world(t);
    await w.claim();
    w.self.answer = ({ body }) => (body.checks ? REFUSED : undefined);
    await w.command("bash-fail");
    assert.equal(await vouches(w, WORK, { CLAUDE_PLUGIN_OPTION_TOKEN: "rly_other" }, { session_id: "s2" }), false);
  });

  test("an unsent check of this session holds its task back, also one from another folder", async (t) => {
    const w = await world(t);
    await w.claim();
    const second = `${w.repo}-second`;
    cpSync(blank, second, { recursive: true });
    w.self.answer = ({ body }) => (body.checks ? DOWN : undefined);
    await w.command("bash-fail", { over: { cwd: second } });
    assert.equal(await vouches(w), false);
    // Also if nobody knows which task it was for, and only of a session that claimed this one.
    const s4 = { session_id: "s4" };
    await w.claim(s4, other);
    await w.quietly("session-end-exit", s4);
    await w.hook("session-start-resume", s4);
    await w.settled();
    await w.command("bash-fail", { over: { ...s4, cwd: second } });
    assert.deepEqual([await vouches(w, other.work, {}, { session_id: "s7" }), await vouches(w, third.work, {}, { session_id: "s7" })], [false, true]);
    w.files().filter((file) => basename(file).startsWith("item-")).forEach((file) => rmSync(join(w.data, file)));
    // This session's own go first in any case, also those known to be for another task.
    await w.claim({ session_id: "s5" }, { work: other.work, session: `ses_${uuid(10)}` });
    await w.command("bash-fail", { over: { session_id: "s5", cwd: second } });
    assert.deepEqual([await vouches(w, WORK, {}, { session_id: "s5" }), await vouches(w, WORK, {}, { session_id: "s6" })], [false, true]);
    w.files().filter((file) => basename(file).startsWith("item-")).forEach((file) => rmSync(join(w.data, file)));
    // And so does another session's, if it was for this task.
    await w.claim({ session_id: "s2", cwd: second });
    await w.command("bash-fail", { over: { session_id: "s2", cwd: second } });
    assert.deepEqual([await vouches(w, WORK, {}, { session_id: "s3" }), await vouches(w, other.work, {}, { session_id: "s3" })], [false, true]);
  });

  test("a failure is kept before git runs, in case the hook is stopped then", async (t) => {
    const w = await world(t, { answer: () => DOWN });
    await w.command("bash-fail", { during: async () => {
      const id = "stopped";
      await w.quietly("bash-pass-before", { tool_use_id: id, tool_input: { command: "pnpm typecheck" } });
      await w.quietly("bash-fail", { tool_use_id: id }, { STOP_AT_GIT: "1" });
      assert.equal(w.items().length, 1);
    } });
  });

  test("a claim is sent once its facts are there, or soon after without them", async (t) => {
    const w = await world(t);
    await w.claim({}, undefined, { STOP_AT_GIT: "1" });
    const named = (at: number) => {
      const old = w.files().find((file) => basename(file).startsWith("item-claimed"))!;
      cpSync(join(w.data, old), join(w.data, "kept"));
      rmSync(join(w.data, old));
      cpSync(join(w.data, "kept"), join(w.data, old.replace(/item-claimed-\d+/, `item-claimed-${at}`)));
    };
    named(Date.now() + 60_000);
    await w.quietly("stop");
    assert.equal(w.calls.length, 0, "the hook may still be reading git");
    named(Date.now() - 10_000);
    await w.quietly("stop");
    assert.deepEqual(w.reports().map((report) => Boolean(report.claimed)), [true, false]);
  });

  test("pnpm -r with no package that has the script is no pass", async (t) => {
    const w = await world(t);
    const over = { tool_response: { stdout: "", stderr: "", interrupted: false } };
    await w.command("bash-pass", { command: "pnpm -r test", over });
    await w.command("bash-pass", { command: "pnpm -r test", over: { tool_response: { ...over.tool_response, stdout: "a test$ vitest\na test: Done" } } });
    assert.deepEqual(w.checks().map((check) => check.result), ["unknown", "passed"]);
  });

  test("one refused check doesn't take others with it", async (t) => {
    const w = await world(t, { answer: () => DOWN });
    const bad = await w.command("bash-fail");
    const good = await w.command("bash-pass");
    w.self.answer = ({ body }) => (body.checks?.some((check: Json) => check.toolUseId === bad) ? { status: 400, body: { error: "Invalid report" } } : undefined);
    const from = w.calls.length;
    await w.quietly("stop");
    assert.deepEqual(w.reports().slice(from).map((report) => report.checks?.map((check: Json) => check.toolUseId)), [[bad, good], [bad], [good], undefined]);
  });

  for (const [what, answer] of [["500", DOWN], ["401", { status: 401, body: { error: "Unauthorized" } }], ["a sign-in page", { body: "<h1>Welcome to our Wi-Fi</h1>" }]] as Array<[string, Reply]>) {
    test(`checks survive a server that answers ${what}`, async (t) => {
      const w = await world(t, { answer: () => answer });
      assert.equal((await w.hook("session-start-startup")).out, "");
      await w.settled();
      await w.command("bash-pass");
      const ranAt = Number(w.items().find((name) => name.startsWith("item-check"))!.split("-")[2]);
      w.self.answer = () => undefined;
      const from = w.calls.length;
      await w.quietly("stop");
      const sent = w.calls.slice(from);
      // The start goes first, or a resumed session would still count as ended. A repeated report keeps its time.
      assert.deepEqual(sent.map(({ path, body }) => [path.split("/").at(-1), Boolean(body.checks), Boolean(body.state)]), [["start", false, false], ["report", true, false], ["report", false, true]]);
      assert.equal(sent[1].body.sentAt, ranAt);
      assert.deepEqual(w.items(), []);
      assertPrivate(w);
    });
  }

  test("a server that isn't there: silent, and in time", async (t) => {
    const w = await world(t);
    const gone = { CLAUDE_PLUGIN_OPTION_URL: "http://127.0.0.1:9" };
    assert.equal((await w.hook("session-start-startup", {}, gone)).out, "");
    await w.settled();
    await w.quietly("stop", {}, { CLAUDE_PLUGIN_OPTION_URL: "not an address" });
    assert.match(w.log(), /ECONNREFUSED|no answer/);
    assertPrivate(w);
  });

  test("without the address nothing is sent anywhere, and the log says why", async (t) => {
    const w = await world(t);
    for (const url of ["", " "]) {
      const lost = { CLAUDE_PLUGIN_OPTION_URL: url };
      await w.quietly("session-start-startup", {}, lost);
      await w.command("bash-pass", { extra: lost });
      await w.claim({}, undefined, lost);
      await w.markBuilt({}, lost);
      await w.quietly("stop", {}, lost);
      await w.quietly("session-end-exit", {}, lost);
    }
    assert.deepEqual(w.traced().filter((entry) => ["spawn", "spawnSync", "outside"].includes(entry.what)), [], "no sender, no git and no request");
    assert.equal(w.log().match(/address/g)?.length, 2, "once for each start");
  });

  test("a check counts, and a task can be Verified, when git is slow", async (t) => {
    const w = await world(t);
    await w.command("bash-pass", { extra: { GIT_TAKES: "2000" } });
    const [check] = w.checks();
    assert.deepEqual([check.result, check.why], ["passed", null]);
    assert.match(String(check.contentId), /^[0-9a-f]{64}$/);
    await w.markBuilt({}, { GIT_TAKES: "1000" });
    const report = w.reports().find(({ before }) => before);
    assert.equal(report?.state?.contentId, check.contentId);
    assert.equal(report?.state?.repo, "https://github.com/acme/app.git");
  });

  test("the repo's address is found at the start when git is slow", async (t) => {
    const w = await world(t);
    await w.hook("session-start-startup", {}, { GIT_TAKES: "2000" });
    assert.equal(w.calls[0].body.repo, "https://github.com/acme/app.git");
  });

  for (const [when, first] of [
    ["at the start", (w: World) => w.hook("session-start-startup", {}, NO_GIT)],
    ["at the claim, after a start that was cut off", (w: World) => w.claim({}, undefined, NO_GIT)],
  ] as const) {
    test(`the first commit is the session's own when git didn't answer ${when}`, async (t) => {
      const w = await world(t);
      await first(w);
      await w.settled();
      w.write("a.ts", "mine\n");
      w.git("commit", "-qam", "Mine");
      await w.quietly("stop");
      const { state } = w.reports().filter((report) => report.state).at(-1)!;
      assert.deepEqual(state.commits.map(({ id, subject, made }: Json) => [id, subject, Boolean(made)]), [[w.git("rev-parse", "HEAD"), "Mine", true]]);
    });
  }

  test("a read-only token: the brief, then quiet for the session", async (t) => {
    const w = await world(t, { answer: ({ path }) => (path.endsWith("report") ? { status: 403, body: { error: "This connection is read-only. Ask the person." } } : undefined) });
    assert.match((await w.hook("session-start-startup")).out, /THE BRIEF/);
    await w.settled();
    await w.quietly("stop");
    assert.equal(w.reports().length, 1);
    await w.quietly("stop");
    await w.command("bash-pass");
    await w.claim();
    await w.markBuilt();
    await w.quietly("session-end-exit");
    assert.equal(w.reports().length, 1);
    assertPrivate(w);
  });

  /** A server without a project for the repo. */
  const NONE: Reply = { body: { text: "No project", project: null, checks: [] } };
  const isStart = ({ path }: Call) => path.endsWith("start");
  const kindOf = ({ body }: Call) => body.source ?? (body.claimed ? "claimed" : body.checks ? "checks" : body.before ? "before" : (body.stopped ?? "state"));
  const sessionFiles = (w: World) => w.files().filter((file) => file.includes("sessions")).map((file) => basename(file).replace(/^item-(\w+)-.*/, "$1")).sort();
  /** Makes a session look untouched for some days. */
  const rest = (w: World, days: number) => {
    const at = new Date(Date.now() - days * 86_400_000);
    for (const file of w.files().filter((file) => file.includes("sessions"))) utimesSync(join(w.data, file), at, at);
  };
  const openRepo = (w: World, slug = "app") => w.quietly("mcp-claim", { tool_name: "mcp__plugin_versolle_relay__open_project", tool_input: {}, tool_response: opened(slug) });

  /** A session that has run already, without running it: its repo has no project, or nobody knows if `has` is null. */
  const ranBefore = (w: World, id = "s1", has: boolean | null = false) => {
    const session = w.session(id);
    session.set("started", String(session.tick()));
    if (has !== null) session.setProject(has);
    return session;
  };
  const keep = (session: ReturnType<World["session"]>, result: string, { id = "s1", agentId = "", at = session.tick(), shown = `pnpm ${result}` } = {}) => {
    session.put("check", at, agentId, { session: id, agentId: agentId || undefined, checks: [{ shown, result, ranAt: at }] });
    return at;
  };
  const noProject = (t: TestContext) => world(t, { started: false, answer: (call) => (isStart(call) ? NONE : undefined) });
  /** How long ago a session's newest file was written, in days. */
  const idleDays = (w: World) => Math.min(...w.files().filter((file) => file.includes("sessions")).map((file) => (Date.now() - statSync(join(w.data, file)).mtimeMs) / 86_400_000));

  test("a repo without a project sends only its start, and only its checks stay on the computer", async (t) => {
    const w = await world(t, { started: false, answer: (call) => (isStart(call) ? NONE : undefined) });
    const before = w.git("rev-parse", "HEAD");
    await w.hook("session-start-startup");
    await w.quietly("user-prompt");
    await w.command("bash-fail");
    w.write("private-name.ts", "x\n");
    w.git("add", "-A");
    w.git("commit", "-qm", "Private subject");
    await w.command("bash-pass", { command: "git commit -m x && pnpm test" });
    await w.command("subagent-bash-pass");
    await w.quietly("subagent-stop");
    await w.markBuilt();
    await w.quietly("pre-compact");
    await w.quietly("stop");
    await w.quietly("stop-failure-rate-limit");
    assert.ok(!sessionFiles(w).includes("state"));
    await w.quietly("session-end-exit");
    assert.deepEqual(w.calls.map(kindOf), ["startup"]);
    assert.deepEqual(sessionFiles(w), ["check", "check", "check", "project"]);
    assertPrivate(w, "private-name", "Private subject", before, w.git("rev-parse", "HEAD"));
  });

  test("a project made in the middle of a session: its earlier checks go out with their own times, and the rest is as always", async (t) => {
    const w = await noProject(t);
    const session = ranBefore(w);
    const ranAt = [keep(session, "failed"), keep(session, "passed")];
    // Other services have tools of this name. The server doesn't know their projects, and never hears a name.
    await openRepo(w, "client-merger");
    assert.deepEqual(w.calls.map(kindOf), ["compact"]);
    assert.ok(!w.calls[0].raw.includes("merger"));
    w.self.answer = () => undefined;
    await openRepo(w);
    assert.deepEqual(w.checks().map((check) => check.ranAt), ranAt);
    await w.quietly("stop");
    await w.quietly("session-end-exit");
    assert.deepEqual(w.calls.map(kindOf), ["compact", "compact", "checks", "state", "ended"]);
  });

  test("open_project lets the checks go only if the project is in this workspace", async (t) => {
    const w = await noProject(t);
    keep(ranBefore(w), "failed");
    const open = () => w.quietly("mcp-claim", { tool_name: "mcp__other__open_project", tool_input: {}, tool_response: opened("app") });
    await open();
    assert.deepEqual(w.calls.map(kindOf), ["compact"]);
    w.self.answer = () => undefined;
    await open();
    assert.deepEqual(w.calls.map(kindOf), ["compact", "compact", "checks"]);
  });

  for (const started of [true, false]) {
    test(`a session ${started ? "" : "whose start was missed "}that began on an old branch reports what it commits on a new one`, async (t) => {
      const w = await world(t);
      w.git("checkout", "-qb", "old");
      w.git("commit", "-q", "--allow-empty", "-m", "Old", "--date=2026-01-01T00:00:00Z");
      if (started) await w.hook("session-start-startup");
      await w.quietly("stop");
      w.git("checkout", "-q", "-b", "new", "HEAD~1");
      w.git("commit", "-q", "--allow-empty", "-m", "New");
      await w.quietly("stop");
      const { commits } = w.calls.filter((call) => call.body.state).at(-1)!.body.state;
      assert.deepEqual(commits.map(({ subject, made }: Json) => [subject, made.branch]), [["New", "new"]]);
    });
  }

  test("create_project says nothing about the folder: a project is a goal, and open_project opens a repo", async (t) => {
    const w = await noProject(t);
    w.git("remote", "remove", "origin");
    ranBefore(w);
    w.self.answer = ({ path, body }) => (path.endsWith("start") ? { body: { text: "B", project: body.project ?? null, checks: [] } } : undefined);
    for (const repoUrl of [null, "https://github.com/acme/app"]) {
      const reply = [{ type: "text", text: JSON.stringify({ slug: "launch", name: "Launch", repoUrl }) }];
      await w.quietly("mcp-claim", { tool_name: "mcp__plugin_versolle_relay__create_project", tool_input: {}, tool_response: reply });
    }
    assert.deepEqual(w.calls, []);
    assert.ok(!w.stored().includes("launch"));
    await openRepo(w, "my-app");
    await w.hook("session-start-startup", { session_id: "s2" });
    await w.settled();
    assert.equal(w.calls.at(-1)!.body.project, "my-app");
  });

  test("a claim from a repo without a project takes no state along until the server knows its project", async (t) => {
    const w = await noProject(t);
    ranBefore(w).set("since", w.git("rev-parse", "HEAD"));
    w.write("client-file.ts", "x\n");
    w.git("add", "-A");
    w.git("commit", "-qm", "Client subject");
    // The task is another server's, or another workspace's.
    w.self.answer = (call) => (isStart(call) ? NONE : { body: { ok: true } });
    await w.claim();
    await w.quietly("stop");
    assert.deepEqual(w.calls.map(kindOf), ["claimed"]);
    assert.ok(!("state" in w.calls[0].body));
    assertPrivate(w, "client-file", "Client subject", w.git("rev-parse", "HEAD"));

    // One of ours, but the server fails for the state: it comes again, as it was at the claim.
    let fails = true;
    w.self.answer = (call) => (isStart(call) ? NONE : call.body.state && fails ? DOWN : undefined);
    await w.claim({ session_id: "s2" });
    fails = false;
    w.write("later.ts", "x\n");
    await w.quietly("stop", { session_id: "s2" });
    const sent = w.calls.slice(1);
    const first = sent[0].body;
    assert.ok(first.claimed && !first.state);
    const arrived = sent.find((call) => call.body.state && sent.indexOf(call) > 1)!.body;
    assert.equal(arrived.sentAt, first.sentAt);
    assert.ok(!arrived.state.uncommitted.includes("later.ts"));
    assert.ok(sent.at(-1)!.body.state.uncommitted.includes("later.ts"));
  });

  test("what a session did while its claim waited isn't lost", async (t) => {
    const w = await noProject(t);
    keep(ranBefore(w), "failed");
    w.self.answer = () => DOWN;
    await w.claim();
    w.write("a.ts", "edited\n");
    await w.quietly("stop");
    await w.quietly("session-end-exit");
    w.self.answer = () => undefined;
    const from = w.calls.length;
    await w.hook("session-start-startup", { session_id: "s2" });
    await w.settled();
    assert.deepEqual(w.calls.slice(from).filter(({ body }) => body.session === "s1").map(({ body }) => [Boolean(body.claimed), Boolean(body.state), Boolean(body.checks), body.stopped]), [
      [true, false, false, undefined], [false, true, false, undefined], [false, false, true, undefined], [false, true, false, undefined], [false, false, false, "ended"],
    ]);
  });

  test("a waiting claim that can't be read lets nothing else out", async (t) => {
    const w = await noProject(t);
    keep(ranBefore(w), "failed");
    w.self.answer = () => DOWN;
    await w.claim();
    const claim = w.files().find((file) => basename(file).startsWith("item-claimed"))!;
    writeFileSync(join(w.data, claim), "{ br");
    w.self.answer = (call) => (isStart(call) ? NONE : undefined);
    const from = w.calls.length;
    await w.quietly("stop");
    assert.deepEqual(w.calls.slice(from).map(kindOf), []);
    assert.deepEqual(w.items().map((name) => name.split("-")[1]), ["check"]);
  });

  test("reports with a failure go first, whoever ran them", async (t) => {
    const w = await world(t, { started: false });
    const session = ranBefore(w);
    const ranAt = [
      keep(session, "passed", { agentId: "a1" }), keep(session, "failed"), keep(session, "passed"), keep(session, "failed", { agentId: "a2" }), keep(session, "passed", { agentId: "a2" }),
    ];
    session.setProject(true);
    await w.quietly("stop");
    const sent = w.reports().filter((report) => report.checks);
    assert.deepEqual(sent.map((report) => [report.agentId, ...report.checks.map((check: Json) => ranAt.indexOf(check.ranAt))]), [[undefined, 1], ["a2", 3], ["a1", 0], [undefined, 2], ["a2", 4]]);
    // The server takes no check for newer than its report.
    for (const report of sent) assert.equal(report.sentAt, Math.max(...report.checks.map((check: Json) => check.ranAt)));
  });

  test("a turn that was open when the project came still counts as open", async (t) => {
    const w = await world(t, { started: false, answer: (call) => (isStart(call) ? NONE : undefined) });
    await w.hook("session-start-startup");
    await w.quietly("user-prompt");
    await w.quietly("pre-compact");
    w.self.answer = () => undefined;
    await openRepo(w);
    await w.quietly("session-end-exit");
    assert.deepEqual(w.reports().map((report) => [report.stopped, report.open]), [["ended", true]]);
  });

  test("nobody knows whether there is a project: everything waits, and then goes out or stays", async (t) => {
    for (const reply of [undefined, NONE]) {
      const w = await world(t, { started: false, answer: () => DOWN });
      await w.hook("session-start-startup");
      await w.command("bash-fail");
      await w.quietly("stop");
      assert.ok(w.calls.every(isStart), "nothing but starts was tried");
      assert.deepEqual(sessionFiles(w).filter((name) => /^(start|check|state)$/.test(name)), ["check", "start", "state"]);
      w.self.answer = (call) => (isStart(call) ? reply : undefined);
      const from = w.calls.length;
      await w.quietly("session-end-exit");
      assert.deepEqual(w.calls.slice(from).map(kindOf), reply ? ["startup"] : ["startup", "checks", "state", "ended"]);
      assert.deepEqual(sessionFiles(w), reply ? ["check", "project"] : ["project"]);
    }
  });

  test("a session that never asked asks once, and that claims nothing", async (t) => {
    for (const reply of [undefined, NONE]) {
      const w = await world(t, { started: false, answer: (call) => (isStart(call) ? reply : undefined) });
      keep(ranBefore(w, "s1", null), "failed");
      await w.quietly("stop");
      if (reply) await w.quietly("stop");
      assert.deepEqual(w.calls.map(kindOf), reply ? ["compact"] : ["compact", "checks", "state"]);
      assert.equal(w.calls[0].body.repo, "https://github.com/acme/app.git");
    }
    // Before a status change too, or a session whose token was replaced couldn't vouch for its task.
    const w = await world(t, { started: false });
    await w.markBuilt();
    assert.deepEqual(w.calls.map(kindOf), ["compact", "before"]);
  });

  test("another session finds out for one that is gone and never got an answer, and that is no activity", async (t) => {
    for (const reply of [undefined, NONE]) {
      const w = await world(t, { started: false, answer: (call) => (isStart(call) ? reply : undefined) });
      const gone = ranBefore(w, "gone", null);
      const body = { session: "gone", folder: "f", repo: "https://github.com/acme/app.git" };
      gone.put("start", Date.now() - 3_600_000, "", { ...body, source: "startup" });
      keep(gone, "failed", { id: "gone" });
      gone.put("ended", gone.tick(), "", { ...body, repo: undefined, stopped: "ended" });
      rest(w, 5);
      await w.hook("session-start-startup", { session_id: "new" });
      await w.quietly("session-end-exit", { session_id: "new" });
      const sent = w.calls.filter(({ body }) => body.session === "gone").map(kindOf);
      assert.deepEqual(sent, reply ? ["compact"] : ["compact", "checks", "ended"]);
      if (reply) assert.ok(idleDays(w) > 4.9, `${idleDays(w)} days`);
    }
  });

  test("kept checks stay 30 days after the session's last activity, and nothing else of it does", async (t) => {
    const w = await noProject(t);
    for (const id of ["ended", "crashed"]) {
      const session = ranBefore(w, id);
      session.set("since", "a".repeat(40));
      keep(session, "failed", { id });
    }
    await w.quietly("session-end-exit", { session_id: "ended" });
    const kept = ["check", "check", "project", "project"];
    for (const [days, left] of [[8, kept], [29, kept], [31, []]] as const) {
      rest(w, days);
      await w.hook("session-start-startup", { session_id: "new" });
      await w.quietly("session-end-exit", { session_id: "new" });
      assert.deepEqual(sessionFiles(w), left, `after ${days} days`);
      // The clean-up is no activity.
      if (left.length) assert.ok(idleDays(w) > days - 0.1);
    }
    // Also when it is that session itself that goes on.
    keep(ranBefore(w), "failed");
    rest(w, 31);
    await w.hook("session-start-resume");
    await w.settled();
    assert.deepEqual(w.items(), []);
  });

  test("every start cleans up, also outside a repo and with a read-only token", async (t) => {
    const w = await noProject(t);
    const plain = join(dirname(w.repo), "plain");
    mkdirSync(plain);
    const old = () => {
      keep(ranBefore(w, "old"), "failed", { id: "old" });
      rest(w, 31);
    };
    old();
    await w.hook("session-start-startup", { cwd: plain });
    await w.settled();
    assert.deepEqual([w.items(), w.calls.length], [[], 0]);
    old();
    w.self.answer = () => ({ status: 403, body: { error: "This connection is read-only. Ask the person." } });
    await w.hook("session-start-startup");
    await w.settled();
    assert.ok(!w.items().some((name) => name.startsWith("item-check")));
  });

  test("a check that was kept for weeks still goes out", async (t) => {
    const w = await noProject(t);
    keep(ranBefore(w), "failed", { at: Date.now() - 20 * 86_400_000 });
    await w.quietly("session-end-exit");
    // The server is down when the project comes, and the check still isn't too old.
    w.session().setProject(true);
    w.self.answer = () => DOWN;
    await w.quietly("stop");
    w.self.answer = () => undefined;
    await w.quietly("stop");
    assert.equal(w.checks().at(-1)!.result, "failed");
    assert.deepEqual(w.items(), []);
  });

  test("without a project a full disk is no reason to send a check", async (t) => {
    const w = await world(t, { started: false, answer: (call) => (isStart(call) ? NONE : undefined) });
    await w.hook("session-start-startup");
    await w.settled();
    await w.quietly("bash-fail", {}, { DISK_FULL: "1", NO_MARKS: "1" });
    assert.deepEqual(w.calls.map(kindOf), ["startup"]);
  });

  test("a full disk is no reason to send an end while nobody knows about a project", async (t) => {
    const w = await world(t, { started: false, answer: () => DOWN });
    ranBefore(w, "s1", null);
    w.self.answer = (call) => (isStart(call) ? NONE : undefined);
    await w.quietly("session-end-exit", {}, { DISK_FULL: "1" });
    assert.deepEqual(w.reports(), []);
  });

  test("a session keeps its project after an end and a resume", async (t) => {
    const w = await world(t, { started: false });
    ranBefore(w, "s1", true);
    await w.quietly("session-end-exit");
    w.self.answer = (call) => (isStart(call) ? NONE : undefined);
    await w.hook("session-start-resume");
    await w.settled();
    await w.command("bash-pass");
    assert.deepEqual(w.calls.map(kindOf), ["ended", "resume", "checks"]);
  });

  test("once a session has a project, it is as always in another repo too", async (t) => {
    const w = await world(t, { started: false });
    await w.hook("session-start-startup");
    const second = `${w.repo}-second`;
    cpSync(blank, second, { recursive: true });
    await w.command("bash-fail", { over: { cwd: second } });
    await w.quietly("stop", { cwd: second });
    // A later start that finds none takes nothing back.
    w.self.answer = (call) => (isStart(call) ? NONE : undefined);
    await w.hook("session-start-compact", { cwd: second });
    await w.command("bash-pass", { over: { cwd: second } });
    assert.deepEqual(w.calls.map(kindOf), ["startup", "checks", "state", "compact", "checks"]);
  });

  test("nothing to do: no token, no repo, broken input", async (t) => {
    const w = await world(t);
    const plain = join(dirname(w.repo), "plain");
    mkdirSync(plain);
    for (const run of [
      await w.hook("session-start-startup", {}, { CLAUDE_PLUGIN_OPTION_TOKEN: "" }),
      await w.hook("session-start-startup", { cwd: plain }),
      await w.hook("session-start-startup", { cwd: join(plain, "gone") }),
      await w.hook("user-prompt", { cwd: plain }),
      await w.hook("bash-pass", { cwd: plain }),
      await w.hook("stop", { cwd: plain }),
      await w.hook("stop-failure-rate-limit", { cwd: plain }),
      await w.hook("session-end-exit", { cwd: plain }),
      await w.raw("{ not json"),
      await w.raw(""),
      await w.raw("null"),
      await w.raw("[]"),
      await w.raw(JSON.stringify({ hook_event_name: "PostToolUse", session_id: "s1", cwd: w.repo })),
      await w.raw(JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", cwd: w.repo, tool_name: "Bash", tool_input: null })),
      await w.raw(JSON.stringify({ hook_event_name: "Unheard of", session_id: "s1", cwd: w.repo })),
      await w.raw("", { VERSOLLE_JOB: "{" }, ["send"]),
      await w.raw("", {}, ["send"]),
    ]) assert.deepEqual([run.code, run.out, run.err], [0, "", ""]);
    await w.settled();
    assert.equal(w.calls.length, 0);
  });

  test("a remote that is a path on this computer, or a command, is never sent", async (t) => {
    const w = await world(t);
    for (const [i, address] of ["C:\\Users\\sam\\PRIVATE.git", "/home/sam/PRIVATE.git", "ext::sh -c PRIVATE"].entries()) {
      w.git("remote", "set-url", "origin", address);
      const from = w.calls.length;
      await w.hook("session-start-startup", { session_id: `r${i}` });
      await w.settled();
      await w.quietly("stop", { session_id: `r${i}` });
      const [start, report] = w.calls.slice(from).map((call) => call.body);
      assert.deepEqual([start.source, start.repo, report.state.repo], ["startup", undefined, null], address);
    }
    assertPrivate(w, "PRIVATE");
  });

  test("a folder without a remote uses the project it was opened with", async (t) => {
    const w = await world(t);
    w.git("remote", "remove", "origin");
    await w.quietly("mcp-claim", { tool_name: "mcp__plugin_versolle_relay__open_project", tool_input: {}, tool_response: opened("my-app") });
    // Another service has a tool of that name too.
    for (const text of ['{"project":{"slug":"client-merger","id":7}}', '{"project":{"slug":"client-merger","name":"Merger"},"created":true}']) {
      await w.quietly("mcp-claim", { tool_name: "mcp__figma__open_project", tool_input: {}, tool_response: [{ type: "text", text }] });
    }
    await w.hook("session-start-startup");
    await w.settled();
    assert.equal(w.calls[0].body.project, "my-app");
    assert.equal(w.calls[0].body.repo, undefined);
    // Also without a repo at all.
    const plain = join(dirname(w.repo), "plain");
    mkdirSync(plain);
    w.self.answer = () => ({ body: { ok: true, project: "claimed-app" } });
    await w.claim({ cwd: plain });
    w.self.answer = () => undefined;
    await w.hook("session-start-startup", { cwd: plain });
    await w.settled();
    assert.equal(w.calls.at(-1)!.body.project, "claimed-app");
  });

  test("a claim's answer names the project too", async (t) => {
    const w = await world(t, { answer: ({ body }) => (body.claimed ? { body: { ok: true, project: "claimed-app" } } : undefined) });
    w.git("remote", "remove", "origin");
    await w.claim();
    await w.hook("session-start-startup");
    await w.settled();
    assert.equal(w.calls.at(-1)!.body.project, "claimed-app");
  });

  test("the project's own checks come with the start and don't change a check's id", async (t) => {
    const w = await world(t);
    await w.command("bash-pass", { command: "node check.js && pnpm test" });
    await w.command("bash-pass");
    w.self.answer = ({ path }) => (path.endsWith("start") ? { body: { text: "B", project: "app", checks: ["pnpm test", "node check.js"] } } : undefined);
    await w.hook("session-start-startup");
    await w.settled();
    await w.command("bash-pass");
    const [, plain, listed] = w.checks();
    assert.deepEqual([plain.listed, listed.listed], [null, "pnpm test"]);
    assert.equal(plain.checkId, listed.checkId);
  });

  test("someone else has the task: said once, at the next prompt", async (t) => {
    const notice = 'This session\'s task was "Search". Robin has it now.';
    const w = await world(t, { answer: () => DOWN });
    await w.hook("session-start-resume");
    await w.settled();
    // The start arrives late, so its answer can't be shown at the start.
    w.self.answer = ({ path }) => (path.endsWith("start") ? { body: { text: "B", project: "app", checks: [], notice } } : undefined);
    await w.quietly("stop");
    const before = w.calls.length;
    assert.deepEqual(contextOf((await w.hook("user-prompt")).out), { hookEventName: "UserPromptSubmit", additionalContext: notice });
    assert.equal((await w.hook("user-prompt")).out, "");
    assert.equal(w.calls.length, before, "a prompt asks nobody");
  });

  test("a subagent has its own run once it claims, and only then does its stop end one", async (t) => {
    const w = await world(t);
    const agent_id = "a002ac0ffee123456";
    await w.quietly("subagent-stop-compaction");
    await w.quietly("subagent-stop");
    assert.equal(w.calls.length, 0);
    await w.command("subagent-bash-pass");
    w.self.answer = () => DOWN;
    await w.claim({ agent_id });
    await w.command("subagent-bash-pass");
    w.self.answer = () => undefined;
    const from = w.calls.length;
    await w.quietly("subagent-stop");
    await w.quietly("subagent-stop");
    assert.ok(w.reports().every((report) => report.agentId === agent_id));
    const kinds = w.reports().slice(from).map((report) => (report.claimed ? "claimed" : report.checks ? "checks" : report.stopped));
    assert.deepEqual(kinds, ["claimed", "checks", "ended"]);
    assert.ok(w.reports().at(-1)!.state.contentId);
  });

  test("a session's end starts the sender before any git process or file read", async (t) => {
    const w = await world(t);
    await w.quietly("stop");
    const from = w.traced().length;
    const run = await w.hook("session-end-exit");
    await w.settled();
    const [first, ...rest] = w.traced().slice(from).filter((entry) => entry.what !== "exit");
    assert.equal(first.what, "spawn");
    assert.deepEqual([first.detail.detached, first.detail.hidden, first.detail.stdio], [true, true, "ignore"]);
    assert.ok(!rest.some((entry) => entry.pid === first.pid && entry.what === "spawnSync"), "no git at all in the hook");
    assert.equal(run.out, "");
    assert.deepEqual(w.reports().slice(1).map(({ stopped, open, state }) => [stopped, open, state]), [["ended", undefined, undefined]]);
    // Of a finished session only one word stays: that it had a project.
    assert.deepEqual(w.files().filter((file) => file.includes("sessions")).map((file) => basename(file)), ["project"]);
    assertPrivate(w);
  });

  test("an end says if the last turn was still open, or its report is missing", async (t) => {
    const w = await world(t);
    await w.quietly("stop");
    await w.quietly("user-prompt");
    await w.quietly("session-end-exit");
    await w.quietly("user-prompt", { session_id: "s2" });
    await w.quietly("stop", { session_id: "s2" });
    await w.quietly("session-end-exit", { session_id: "s2" });
    // Nothing changed in this turn, so there was nothing to report.
    await w.quietly("user-prompt", { session_id: "s3" });
    await w.quietly("stop", { session_id: "s3" });
    await w.quietly("user-prompt", { session_id: "s3" });
    await w.quietly("stop", { session_id: "s3" });
    await w.quietly("session-end-exit", { session_id: "s3" });
    // The state is refused, so it never arrived.
    w.self.answer = ({ body }) => (body.state ? { status: 400, body: { error: "Invalid report: state" } } : undefined);
    await w.quietly("user-prompt", { session_id: "s4" });
    await w.quietly("stop", { session_id: "s4" });
    await w.quietly("session-end-exit", { session_id: "s4" });
    assert.deepEqual(w.reports().filter((report) => report.stopped).map((report) => [report.session, report.open]), [["s1", true], ["s2", undefined], ["s3", undefined], ["s4", true]]);
  });

  test("an end is open too while a helper with a task of its own still works", async (t) => {
    const w = await world(t);
    const agent_id = fixture("subagent-stop").agent_id;
    const ends = () => w.reports().filter((report) => report.stopped).map((report) => [report.agentId ? "helper" : "main", report.open]);
    await w.claim({ agent_id });
    await w.quietly("stop");
    await w.quietly("session-end-exit");
    assert.deepEqual(ends(), [["main", true]]);
    await w.claim({ agent_id, session_id: "s2" });
    await w.quietly("subagent-stop", { session_id: "s2" });
    await w.quietly("stop", { session_id: "s2" });
    await w.quietly("session-end-exit", { session_id: "s2" });
    assert.deepEqual(ends().slice(1), [["helper", undefined], ["main", undefined]]);
  });

  test("an older state doesn't count as sent after a newer one whose answer was lost", async (t) => {
    const w = await world(t);
    await w.claim();
    const { held, letOn } = w.gate("GIT_WAITS_FOR");
    await w.quietly("user-prompt");
    await w.hook("stop", {}, held);
    await w.hook("user-prompt");
    w.write("a.ts", "built\n");
    // The server has it, but the script doesn't hear so.
    w.self.answer = ({ body }) => (body.before ? DOWN : undefined);
    await w.hook("mcp-claim-before", { tool_name: "mcp__plugin_versolle_relay__mark_built", tool_input: { id: WORK } });
    assert.ok(w.reports().at(-1)!.before);
    w.write("a.ts", "later\n");
    letOn();
    await w.settled();
    const from = w.reports().length;
    assert.ok(w.reports().at(-1)!.sentAt < w.reports().at(-2)!.sentAt);
    await w.quietly("stop");
    assert.equal(w.reports().slice(from).filter((report) => report.state).length, 1, "it goes again");
  });

  // What a report is, and whether it says that the last turn was open.
  const said = (w: World, from = 0) => w.reports().slice(from).map((report) => [report.agentId ? "helper" : "main", report.stopped ?? (report.state ? "state" : "other"), report.open]);
  test("an end right after the last turn waits for that turn's state, and then isn't open", async (t) => {
    // A sender that starts late, and one whose git is slow.
    for (const waits of ["SENDER_WAITS_FOR", "GIT_WAITS_FOR"] as const) await whileEndWaits(waits, () => world(t), async (w, { held, letOn }) => {
      await w.hook("session-start-startup");
      await w.quietly("user-prompt");
      await w.hook("stop", {}, held);
      await w.hook("session-end-exit");
      // Another sender of the session doesn't send the end either.
      await w.hook("bash-pass");
      for (let i = 0; i < 100 && !w.checks().length; i++) await sleep(50);
      assert.deepEqual(said(w), [["main", "other", undefined]], waits);
      letOn();
      await w.settled();
      assert.deepEqual(said(w, 1), [["main", "state", undefined], ["main", "ended", undefined]], waits);
      const [, state, ended] = w.reports();
      assert.ok(state.sentAt < ended.sentAt, waits);
      assert.deepEqual(w.files().filter((file) => file.includes("sessions")).map((file) => basename(file)), ["project"]);
    });
  });

  test("an end some time after the last turn waits for nothing", async (t) => {
    const w = await world(t);
    await w.quietly("user-prompt");
    await w.quietly("stop");
    assert.equal(w.session().isClosing(), false);
    await w.quietly("user-prompt");
    await w.quietly("stop");
    assert.equal(w.session().isClosing(), false, "also when nothing changed");
  });

  test("a turn's state is sent even if the hook is stopped before it has read anything", async (t) => {
    const w = await world(t);
    await w.quietly("user-prompt");
    for (const fix of ["stop", "stop-failure-rate-limit"]) await w.quietly(fix, {}, { STOP_AT_READ: "1" });
    assert.equal(w.reports().filter((report) => report.state).length, 2);
  });

  test("a start right after another session's end waits for that one's state, but not for long", (t) => whileEndWaits("SENDER_WAITS_FOR", () => world(t), async (w, { held, letOn }) => {
    await w.hook("session-start-startup");
    await w.quietly("user-prompt");
    await w.hook("stop", {}, held);
    await w.hook("session-end-clear");
    const next = w.hook("session-start-startup", { session_id: "s2" });
    await sleep(1_500);
    letOn();
    await next;
    await w.settled();
    const order = () => w.calls.map(({ body }) => [body.session, body.stopped ?? (body.state ? "state" : "start"), body.open]);
    assert.deepEqual(order().slice(1), [["s1", "state", undefined], ["s1", "ended", undefined], ["s2", "start", undefined]]);
    // Its sender is gone, so that state never comes. The new session must not find the task taken.
    const from = w.calls.length;
    await w.quietly("user-prompt", { session_id: "s2" });
    await w.hook("stop", { session_id: "s2" }, { STOP_AT_GIT: "1" });
    await w.settled();
    await w.hook("session-end-clear", { session_id: "s2" });
    await w.hook("session-start-startup", { session_id: "s3" }, { SLOW: "1" });
    await w.settled();
    assert.deepEqual(order().slice(from), [["s2", "ended", true], ["s3", "start", undefined]]);
  }));

  test("the server's newest state is the one that counts as sent", async (t) => {
    const w = await world(t);
    const { held, letOn } = w.gate("GIT_WAITS_FOR");
    await w.quietly("user-prompt");
    await w.hook("stop", {}, held);
    await w.hook("user-prompt");
    w.git("commit", "-q", "--allow-empty", "-m", "Work");
    await w.hook("bash-pass", { tool_input: { command: "git commit -m Work" } });
    for (let i = 0; i < 400 && !w.reports().some((report) => report.state); i++) await sleep(50);
    w.write("a.ts", "later\n");
    letOn();
    await w.settled();
    const states = () => w.reports().filter((report) => report.state);
    const [committed, late] = states();
    assert.ok(late.sentAt < committed.sentAt && late.state.contentId !== committed.state.contentId);
    // The server kept the commit's, so the same state goes again.
    await w.quietly("stop");
    assert.deepEqual(states().slice(2).map((report) => report.state.contentId), [late.state.contentId]);
  });

  test("the same when nothing changed in the last turn", (t) => whileEndWaits("GIT_WAITS_FOR", () => world(t), async (w, { held, letOn }) => {
    await w.quietly("user-prompt");
    await w.quietly("stop");
    await w.quietly("user-prompt");
    await w.hook("stop", {}, held);
    await w.hook("session-end-exit");
    letOn();
    await w.settled();
    assert.deepEqual(said(w), [["main", "state", undefined], ["main", "ended", undefined]]);
  }));

  test("an end in the middle of a turn waits for nothing, also with an older turn's state on its way", async (t) => {
    // Stopped while git works, so its note stays.
    for (const kind of ["no other", "slow", "stopped"]) {
      const w = await world(t);
      const { held, letOn } = w.gate("GIT_WAITS_FOR");
      await w.quietly("stop");
      w.write("a.ts", "two\n");
      await w.quietly("user-prompt");
      if (kind !== "no other") await w.hook("stop", {}, kind === "slow" ? held : { STOP_AT_GIT: "1" });
      await w.hook("user-prompt");
      assert.equal(w.session().isClosing(), false);
      await w.hook("session-end-exit");
      for (let i = 0; i < 400 && !w.reports().some((report) => report.stopped); i++) await sleep(25);
      letOn();
      await w.settled();
      const ended = w.calls.find((call) => call.body.stopped)!;
      assert.equal(ended.body.open, true);
      if (kind === "slow") assert.deepEqual(said(w, 1).map(([, what]) => what), ["ended", "state"]);
      else assert.ok(ended.at - ended.body.sentAt < CLOSING_LASTS, `${ended.at - ended.body.sentAt} ms`);
    }
  });

  test("an end waits only so long for a state that never comes, and then it is open", async (t) => {
    const w = await world(t);
    await w.quietly("user-prompt");
    await w.hook("stop", {}, { STOP_AT_GIT: "1" });
    await w.settled();
    const session = w.session();
    assert.ok(session.isClosing());
    // As if that was a while ago.
    const since = Date.now() - CLOSING_LASTS + 4_000;
    session.set("turn", since - 1);
    session.set("closing", since);
    await w.quietly("session-end-exit");
    assert.deepEqual(said(w), [["main", "ended", true]]);
    const waited = w.calls[0].at - since;
    assert.ok(waited >= CLOSING_LASTS && waited < CLOSING_LASTS + 15_000, `${waited} ms`);
  });

  test("a helper's end doesn't wait for the main session's state", async (t) => {
    const w = await world(t);
    const agent_id = fixture("subagent-stop").agent_id;
    await w.claim({ agent_id });
    await w.quietly("user-prompt");
    await w.hook("stop", {}, { STOP_AT_GIT: "1" });
    const from = w.reports().length;
    await w.quietly("subagent-stop");
    assert.ok(w.session().isClosing());
    assert.deepEqual(said(w, from), [["helper", "ended", undefined]]);
  });

  test("a compaction or a commit that changed nothing leaves the turn open", async (t) => {
    const w = await world(t);
    const cases: Array<[string, (over: Json) => Promise<unknown>]> = [
      ["s1", (over) => w.quietly("pre-compact", over)],
      ["s2", (over) => w.command("bash-fail", { command: "git commit -m wip", over: { ...over, error: "Exit code 1\nnothing to commit, working tree clean" } })],
    ];
    for (const [session_id, nothing] of cases) {
      await w.quietly("user-prompt", { session_id });
      await w.quietly("stop", { session_id });
      await w.quietly("user-prompt", { session_id });
      await nothing({ session_id });
      w.write("a.ts", `${session_id}\n`);
      await w.quietly("session-end-exit", { session_id });
      assert.deepEqual([w.reports().at(-1)!.stopped, w.reports().at(-1)!.open], ["ended", true], session_id);
    }
  });

  test("a start first sends the unconfirmed end of the same folder only", async (t) => {
    const w = await world(t, { answer: () => DOWN });
    const other = `${w.repo}-other`;
    cpSync(w.repo, other, { recursive: true });
    await w.claim({ session_id: "old" });
    await w.quietly("session-end-clear", { session_id: "old" });
    await w.hook("session-start-startup", { session_id: "elsewhere", cwd: other });
    await w.quietly("session-end-clear", { session_id: "elsewhere", cwd: other });
    w.self.answer = () => undefined;
    const from = w.calls.length;
    await w.hook("session-start-clear", { session_id: "new" });
    const sent = w.calls.slice(from).map(({ body }) => [body.session, body.claimed ? "claimed" : (body.stopped ?? body.source)]);
    assert.deepEqual(sent.slice(0, 3), [["old", "claimed"], ["old", "ended"], ["new", "clear"]]);
    await w.settled();
    // The rest follows in the background.
    assert.deepEqual(w.calls.slice(from).slice(3).map(({ body }) => [body.session, body.stopped ?? body.source]), [["elsewhere", "startup"], ["elsewhere", "ended"]]);
  });

  test("a start that failed long ago isn't sent for a session that is gone", async (t) => {
    const w = await world(t, { answer: () => DOWN });
    await w.hook("session-start-resume", { session_id: "gone" });
    await w.settled();
    const [name] = w.files().filter((file) => file.includes("item-start"));
    const old = name.replace(/item-start-\d+/, `item-start-${Date.now() - 3_600_000}`);
    cpSync(join(w.data, name), join(w.data, old));
    rmSync(join(w.data, name));
    w.self.answer = () => undefined;
    const from = w.calls.length;
    await w.hook("session-start-startup", { session_id: "new" });
    await w.settled();
    assert.deepEqual(w.calls.slice(from).map((call) => call.body.session), ["new"]);
    assert.deepEqual(w.items(), []);
  });

  test("times never go back, also when the computer's clock does", async (t) => {
    const w = await world(t);
    await w.command("bash-pass");
    const clock = w.files().find((file) => basename(file) === "clock")!;
    const ahead = Date.now() + 5_000_000;
    writeFileSync(join(w.data, clock), String(ahead));
    await w.command("bash-fail");
    await w.quietly("stop");
    const times = w.reports().slice(1).map((report) => report.sentAt);
    assert.deepEqual([times[0] > ahead, times[1] > times[0]], [true, true]);
    assert.ok(w.checks()[1].ranAt <= times[0]);
  });

  test("after the clock was set back, times keep the same distance from the real ones", async (t) => {
    const w = await world(t);
    const HALF_HOUR = 1_800_000;
    await w.command("bash-pass", { extra: { SHIFT: String(HALF_HOUR) } });
    await w.command("bash-fail");
    // Twenty minutes later.
    await w.quietly("stop", {}, { SHIFT: "1200000" });
    // How far each is ahead of now, give or take the time a busy computer needs.
    const ahead = w.calls.map((call) => Math.round((call.body.sentAt - call.at) / 300_000));
    assert.deepEqual(ahead, [6, 6, 10]);
    const times = w.reports().map((report) => report.sentAt);
    assert.ok(times[0] < times[1] && times[1] < times[2]);
  });

  test("many unsent checks go in reports of at most 64 KB", async (t) => {
    const w = await world(t, { answer: () => DOWN });
    await w.command("bash-pass", { command: Array.from({ length: 400 }, () => "pnpm test").join(" && ") });
    w.self.answer = () => undefined;
    const from = w.calls.length;
    await w.quietly("stop");
    const sent = w.calls.slice(from);
    assert.ok(sent.length > 2 && sent.every((call) => Buffer.byteLength(call.raw) <= 64 * 1024));
    assert.equal(sent.flatMap((call) => call.body.checks ?? []).length, 400);
  });

  test("a state too big for one report loses file names, not its content id", async (t) => {
    const w = await world(t);
    // As long as Windows allows, and three bytes a letter.
    const name = "日".repeat(Math.min(80, 240 - w.repo.length));
    for (let i = 0; i < 60; i++) {
      mkdirSync(join(w.repo, "d", `${i}`), { recursive: true });
      w.write(`d/${i}/${name}`, "");
    }
    await w.quietly("stop");
    assert.ok(Buffer.byteLength(w.calls[0].raw) <= 64 * 1024);
    assert.ok(w.reports()[0].state.contentId && w.reports()[0].state.uncommitted.length);
  });

  test("a new token never gets what the old one didn't", async (t) => {
    const w = await world(t, { answer: () => DOWN });
    await w.command("bash-fail");
    w.self.answer = () => undefined;
    const from = w.calls.length;
    await w.quietly("stop", {}, { CLAUDE_PLUGIN_OPTION_TOKEN: "rly_other" });
    await w.quietly("stop", {}, { CLAUDE_PLUGIN_OPTION_URL: `${w.url}/mcp/` });
    const sent = w.calls.slice(from).map((call) => [call.auth, Boolean(call.body.checks)]);
    assert.deepEqual(sent, [["Bearer rly_other", false], [`Bearer ${TOKEN}`, true], [`Bearer ${TOKEN}`, false]]);
  });

  test("a full disk: silent, and no check goes missing unnoticed", async (t) => {
    const w = await world(t);
    await w.claim();
    await w.quietly("stop", { session_id: "s9" });
    const full = { DISK_FULL: "1" };
    await w.quietly("bash-fail", {}, full);
    await w.quietly("session-end-exit", { session_id: "s9" }, full);
    await w.hook("session-start-startup", { session_id: "s8" }, full);
    await w.settled();
    assert.ok(!w.files().some((file) => file.endsWith(".tmp")));
    // There is room again, but the failure is lost.
    await w.markBuilt();
    assert.ok(!w.reports().some((report) => report.before));
    assert.ok(w.reports().some((report) => report.session === "s9" && report.stopped === "ended"));
  });

  test("a data folder that can't be used: only the brief", async (t) => {
    const w = await world(t);
    const file = join(dirname(w.data), "a-file");
    writeFileSync(file, "");
    for (const CLAUDE_PLUGIN_DATA of ["", join(file, "data")]) {
      const from = w.calls.length;
      assert.match((await w.hook("session-start-startup", {}, { CLAUDE_PLUGIN_DATA })).out, /THE BRIEF/);
      await w.quietly("user-prompt", {}, { CLAUDE_PLUGIN_DATA });
      await w.command("bash-pass", { extra: { CLAUDE_PLUGIN_DATA } });
      await w.markBuilt({}, { CLAUDE_PLUGIN_DATA });
      await w.quietly("stop", {}, { CLAUDE_PLUGIN_DATA });
      await w.quietly("session-end-exit", {}, { CLAUDE_PLUGIN_DATA });
      assert.equal(w.calls.length, from + 1);
    }
  });

  test("broken files in the data folder: silent, and nothing vouches for a lost check", async (t) => {
    const w = await world(t, { answer: () => DOWN });
    await w.claim();
    await w.command("bash-fail");
    w.self.answer = () => undefined;
    for (const file of w.files().filter((name) => !/^(key|log)$/.test(name))) writeFileSync(join(w.data, file), "{ br\0ken");
    await w.markBuilt();
    await w.quietly("stop");
    await w.quietly("user-prompt-background-task-done");
    assert.ok(!w.reports().some((report) => report.before));
    assert.deepEqual(w.items(), []);
    writeFileSync(join(w.data, "key"), "short");
    await w.command("bash-pass");
    assert.equal(w.checks().at(-1)!.result, "passed");
  });

  test("a result that the script can't work out leaves its mark", async (t) => {
    const w = await world(t);
    await w.claim();
    const failWith = (note: string) =>
      w.command("bash-fail", { during: () => writeFileSync(join(w.data, w.files().find((file) => basename(file).startsWith("before-"))!), note) });
    // Half a note is as good as none.
    await failWith('{"checks":[{}]}');
    assert.deepEqual(results(w), [["pnpm typecheck", "", "failed", null]]);
    assert.ok(!w.files().some((file) => basename(file).startsWith("before-")));
    await failWith('{"checks":[null],"command":"x","folder":"x"}');
    await w.markBuilt();
    assert.deepEqual([w.checks().length, w.reports().some((report) => report.before)], [1, false]);
    assert.match(w.log(), /Something went wrong: TypeError\./);
  });

  test("a lock left by a killed process doesn't block, and one in use does", async (t) => {
    const w = await world(t, { answer: () => DOWN });
    await w.command("bash-pass");
    const lock = join(w.data, dirname(w.files().find((file) => basename(file).startsWith("item-"))!), "lock");
    w.self.answer = () => undefined;
    const from = w.calls.length;
    writeFileSync(lock, String(process.pid));
    await w.quietly("stop");
    assert.equal(w.calls.length, from);
    for (const left of ["999999999", ""]) {
      writeFileSync(lock, left);
      utimesSync(lock, new Date(Date.now() - 10_000), new Date(Date.now() - 10_000));
      w.write("a.ts", `${left}\n`);
      await w.quietly("stop");
    }
    assert.equal(w.reports().slice(from).length, 3);
    assert.ok(!existsSync(lock));
  });

  test("a script that runs out of time gives its lock back", async (t) => {
    const w = await world(t);
    // Its process id can soon belong to another program, and then the lock would look in use.
    const code = `import { openStore } from ${JSON.stringify(pathToFileURL(join(here, "../packages/agent-plugin/src/store.mjs")).href)};
      const session = openStore(process.env).session("s1");
      if (await session.lock(0)) process.exit(0);
      process.exit(1);`;
    execFileSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...env, CLAUDE_PLUGIN_DATA: w.data, CLAUDE_PLUGIN_OPTION_URL: w.url, CLAUDE_PLUGIN_OPTION_TOKEN: TOKEN } as NodeJS.ProcessEnv });
    assert.deepEqual(w.files().filter((file) => basename(file) === "lock"), []);
  });

  test("old files are cleared, unsent ones after a week, and the log stays small", async (t) => {
    const w = await world(t, { answer: () => DOWN });
    await w.command("bash-fail", { over: { session_id: "old" } });
    await w.quietly("bash-pass-before", { session_id: "live", tool_use_id: "t1" });
    const at = (days: number) => new Date(Date.now() - days * 86_400_000);
    const age = (files: string[], days: number) => files.forEach((file) => utimesSync(join(w.data, file), at(days), at(days)));
    const sessions = () => w.files().filter((file) => file.includes("sessions"));
    const live = sessions().filter((file) => basename(file).startsWith("before-"));
    age(sessions(), 8);
    age(live, 2);
    const [check] = sessions().filter((file) => basename(file).startsWith("item-check"));
    cpSync(join(w.data, check), join(w.data, check.replace(/item-check-\d+/, `item-check-${Number(at(8))}`)));
    rmSync(join(w.data, check));
    await w.quietly("user-prompt", { session_id: "live" });
    writeFileSync(join(w.data, "log"), "x\n".repeat(60_000));
    w.self.answer = () => undefined;
    const from = w.calls.length;
    await w.hook("session-start-startup", { session_id: "new" });
    await w.settled();
    assert.deepEqual(w.calls.slice(from).map((call) => call.body.session), ["new"], "the old check is too old to be sent");
    assert.deepEqual(w.files().filter((file) => /before-|item-/.test(file)), []);
    // Of the old session only the mark that a check is missing is left, and that goes a week later.
    const ofOld = sessions().filter((file) => basename(file) === "lost");
    assert.equal(ofOld.length, 1);
    age(sessions().filter((file) => dirname(file) === dirname(ofOld[0])), 8);
    await w.hook("session-start-startup", { session_id: "new" });
    await w.settled();
    assert.equal(readdirSync(join(w.data, dirname(live[0]), "..")).length, 2, "only the live and the new session are left");
    const size = readFileSync(join(w.data, "log")).length;
    assert.ok(size > 1_000 && size < 100_000, `the log has ${size} bytes`);
  });

  test("a session's files are for the person only", { skip: process.platform === "win32" }, async (t) => {
    const w = await world(t, { answer: () => DOWN });
    await w.command("bash-pass");
    for (const file of w.files()) assert.equal(statSync(join(w.data, file)).mode & 0o077, 0, file);
  });
});

// These measure the script's own time, so they run with its real clock and not next to the others.
describe("time limits", { concurrency: false }, () => {
  // The script's clock starts once Node runs. What the computer needs to start Node comes on top, up to a second.
  const NODE_START = 1_000;
  const SOURCE = readFileSync(SCRIPT, "utf8");
  const HOOKS: Record<string, [{ hooks: [{ timeout: number }] }]> = JSON.parse(readFileSync(join(here, "../packages/agent-plugin/hooks/hooks.json"), "utf8")).hooks;
  /** The most time a hook may take by the script's clock. */
  const mostFor = (event: string) => HOOKS[event][0].hooks[0].timeout * 1000 - NODE_START;

  test("every hook's own limit leaves Node time to start", () => {
    const [, limits] = /const LIMITS = \{(.+)\};/.exec(SOURCE)!;
    const constant = (name: string) => Number(new RegExp(`const ${name} = ([\\d_]+);`).exec(SOURCE)![1].replaceAll("_", ""));
    const own = new Map([...limits.matchAll(/(\w+): ([\w]+)/g)].map(([, event, value]) => [event, /^\d/.test(value) ? Number(value.replaceAll("_", "")) : constant(value)]));
    assert.deepEqual([...own.keys()].sort(), ["PostToolUse", "PostToolUseFailure", "PreToolUse", "SessionEnd", "SessionStart"]);
    for (const event of Object.keys(HOOKS)) assert.ok((own.get(event) ?? constant("OTHERWISE")) <= mostFor(event), event);
    // A claim has less time than its hook: 3 s.
    assert.ok(constant("CLAIM_LIMIT") < 3_000);
  });

  test("a hanging server holds nobody up, and senders don't pile up", async (t) => {
    const w = await world(t, { answer: () => ({ hang: true }) });
    const real = { SLOW: "1" };
    const within = async (ms: number | null, fix: string, over: Json = {}) => {
      const most = ms ?? mostFor(fixture(fix).hook_event_name);
      const run = await w.hook(fix, over, real);
      assert.equal(run.out, "");
      assert.ok(run.ms < most, `${fix} took ${Math.round(run.ms)} ms`);
    };
    await within(null, "session-start-startup");
    await within(null, "bash-pass-before", { tool_use_id: "t1" });
    await within(null, "bash-pass", { tool_use_id: "t1" });
    await within(null, "bash-fail", { tool_use_id: "t2" });
    await within(3_000, "mcp-claim", { tool_response: [{ type: "text", text: JSON.stringify({ work: { id: WORK }, session: CLAIM }) }] });
    await within(null, "mcp-claim-before", { tool_name: "mcp__relay__mark_built", tool_input: { id: WORK } });
    await within(null, "mcp-claim-before", { tool_name: "mcp__relay__leave_handoff", tool_input: { id: WORK } });
    await within(1_500, "session-end-exit");
    for (let i = 0; i < 5; i++) await within(null, "stop");
    await w.settled();
    // One at a time for the session, each with one request, and the hooks' own.
    assert.ok(w.calls.length <= 12, `${w.calls.length} requests`);
    w.letGo();
    w.self.answer = () => undefined;
    const from = w.calls.length;
    await w.quietly("stop");
    const sent = w.calls.slice(from).map(({ body }) => (body.source ? "start" : body.claimed ? "claimed" : body.checks ? "checks" : (body.stopped ?? "state")));
    assert.deepEqual(sent, ["start", "claimed", "checks", "state", "ended"], `${w.files().join("\n")}\n${w.log()}`);
  });

  test("a server that takes 6 seconds still gives the brief", async (t) => {
    const w = await world(t, { answer: () => ({ wait: 6_000 }) });
    assert.match((await w.hook("session-start-startup", {}, { SLOW: "1" })).out, /THE BRIEF/);
  });

  test("many waiting sessions and a slow disk don't hold a status change up", async (t) => {
    const w = await world(t, { answer: () => DOWN });
    await w.command("bash-fail");
    const [item] = w.files().filter((file) => basename(file).startsWith("item-"));
    const sessions = dirname(dirname(item));
    for (let i = 0; i < 150; i++) {
      const copy = join(w.data, sessions, i.toString(16).padStart(32, "0"));
      mkdirSync(copy);
      cpSync(join(w.data, item), join(copy, basename(item)));
    }
    w.self.answer = () => undefined;
    const run = await w.hook("mcp-claim-before", { session_id: "s2", tool_name: "mcp__relay__mark_built", tool_input: { id: WORK } }, { SLOW: "1", READ_TAKES: "60" });
    assert.ok(run.ms < mostFor("PreToolUse"), `took ${Math.round(run.ms)} ms`);
    assert.ok(!w.reports().some((report) => report.before));
  });

  test("a very long command doesn't hold anything up", async (t) => {
    const w = await world(t);
    for (const text of ["git ".repeat(75_000), "git -c a=b ".repeat(27_000), "a ".repeat(150_000)]) {
      const run = await w.hook("bash-pass", { tool_input: { command: text } }, { SLOW: "1" });
      assert.ok(run.ms < 2_500, `took ${Math.round(run.ms)} ms`);
    }
    assert.equal(w.calls.length, 0);
    await w.quietly("bash-pass", { tool_input: { command: "git -C . add -A && git -c a=b commit -qm x" } });
    assert.equal(w.reports().filter((report) => report.state).length, 1);
  });
});

test("the address is the one that was set, and nothing else", () => {
  assert.equal(settings({ CLAUDE_PLUGIN_OPTION_TOKEN: "t" }).address, "");
  assert.equal(settings({ CLAUDE_PLUGIN_OPTION_URL: "https://my.example/mcp/" }).address, "https://my.example");
  assert.equal(VERSION, JSON.parse(readFileSync(join(here, "../packages/agent-plugin/package.json"), "utf8")).version);
});

test("what counts as never started, and what is a failure that only says so", () => {
  const root = join(folder, "outcome");
  mkdirSync(join(root, "empty"), { recursive: true });
  mkdirSync(join(root, "bare"));
  writeFileSync(join(root, "package.json"), '{"scripts":{"test":"x"}}');
  writeFileSync(join(root, "bare/package.json"), "{}");
  const BARE = { subdir: "bare" };
  const missing = 'npm error Missing script: "test"\nnpm error\nnpm error To see a list of scripts, run:\nnpm error   npm run';
  const outcome = (core: string, error: string, { tool = "Bash", subdir = "", shown = core } = {}) =>
    outcomeOf({ hook_event_name: "PostToolUseFailure", tool_name: tool, tool_input: {}, error }, [{ core, shown, subdir }], (sub: string) => join(root, sub))?.result ?? null;
  const powershell = (word: string, before = "") =>
    `Exit code 1\n${before}${word} : The term '${word}' is not recognized as the name of a cmdlet, function, \r\nscript file, or operable program.\r\nAt line:1 char:5\r\n+ ${word} test\r\n+ ~~~~\r\n    + CategoryInfo          : ObjectNotFound: (${word}:String) [], CommandNotFoundException\r\n    + FullyQualifiedErrorId : CommandNotFoundException`;
  const PS = { tool: "PowerShell" };
  const cmd = (word: string) => `'${word}' is not recognized as an internal or external command,\r\noperable program or batch file.`;
  const parser = fixture("powershell-parser-error").error as string;
  for (const [core, error, over] of [
    ["npm test", `Exit code 1\n${missing}`, BARE],
    ["npm test", `Exit code 1\n${missing.replaceAll("npm error", "npm ERR!")}`, BARE],
    ["npm test", `Exit code 1\nnpm WARN config something\n${missing}`, BARE],
    ["pnpm test", "Exit code 1\n ERR_PNPM_NO_SCRIPT  Missing script: test", BARE],
    ["pnpm lint", `Exit code 1\n${cmd("lint")}\nundefined\n[ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL] Command "lint" not found`],
    ["pnpm -r lint", 'Exit code 1\n[WARN] Something else\nScope: 2 of 3 workspace projects\n[ERR_PNPM_RECURSIVE_RUN_NO_SCRIPT] None of the selected packages has a "lint" script'],
    ["pnpm typecheck", "Exit code 1\nAlready up to date\n\nDone in 96ms using pnpm v11.8.0"],
    ["pnpm typecheck", "Exit code 1"],
    ["pnpm test", "Exit code 1\n[ERR_PNPM_NO_PKG_MANIFEST] No package.json found in C:\\x\\empty\n[ERROR] Command failed", { subdir: "empty" }],
    ["npm test", "Exit code 127\nnpm error code ENOENT\nnpm error syscall open\nnpm error path C:\\x\\empty\\package.json", { subdir: "empty" }],
    ["yarn test", 'Exit code 1\nyarn run v1.22.22\nerror Command "test" not found.\ninfo Visit https://yarnpkg.com', BARE],
    ["bun run test", 'Exit code 1\nerror: Script not found "test"', BARE],
    ["pytest", "Exit code 127\n/usr/bin/bash: line 1: pytest: command not found"],
    ["pytest", "Exit code 127\n/usr/bin/bash: line 1: pytest: command not found\nShell cwd was reset to C:\\Users\\sam\\code"],
    ["pytest", "Exit code 127\n(eval):1: command not found: pytest"],
    ["./gradlew test", "Exit code 127\n/bin/bash: line 1: ./gradlew: No such file or directory"],
    ["pnpm test", `Exit code 1\n${cmd("pnpm")}`],
    ["pytest", powershell("pytest"), PS],
    ["pnpm test", parser, PS],
    ["python3 -m pytest", "Exit code 1\n/usr/bin/python3: No module named pytest"],
    ["pnpm exec tsc", 'Exit code 1\n[ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL] Command "tsc" not found'],
  ] as Array<[string, string, Json?]>) assert.equal(outcome(core, error, over), null, `${core}: ${error}`);
  const { outputs } = JSON.parse(readFileSync(join(here, "fixtures/never-started.json"), "utf8"));
  for (const { command, shell, error } of outputs) assert.equal(outcome(command, error, { tool: shell }), null, `${shell}, ${command}: ${error}`);
  for (const [core, error, over] of [
    ["npm test", `Exit code 1\n\n> app@1.0.0 test\n> npm run unit\n\n${missing}`],
    ["npm test", 'Exit code 1\nnpm error Missing script: "unit"'],
    ["npm test", `Exit code 1\n${missing}`, { shown: "npm test --silent" }],
    ["pnpm test", "Exit code 1\n$ pnpm run test\n[ERR_PNPM_NO_SCRIPT] Missing script: test"],
    ["pnpm test", "Exit code 1\n$ vitest\n'vitest' is not recognized as an internal or external command,\noperable program or batch file."],
    // The script is there. With the announcements turned off, this comes from inside it.
    ["npm test", `Exit code 1\n${missing}`],
    ["pnpm test", "Exit code 1\n[ERR_PNPM_NO_SCRIPT] Missing script: test"],
    ["pnpm -r test", 'Exit code 1\n[ERR_PNPM_RECURSIVE_RUN_NO_SCRIPT] None of the selected packages has a "test" script'],
    ["yarn test", 'Exit code 1\nUsage Error: Couldn\'t find a script named "test".'],
    ["bun run test", 'Exit code 1\nerror: Script not found "test"'],
    // Which package that is, and what it holds, isn't known.
    ["pnpm lint", "Exit code 1", { shown: "pnpm lint --filter" }],
    ["npm run lint", 'Exit code 1\nnpm error Missing script: "lint"\n1 failed'],
    ["pnpm exec vitest run", 'Exit code 1\n[ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL] Command "tsc" not found'],
    ["pnpm exec tsc", "Exit code 1\n[ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL] Command failed with exit code 1: tsc"],
    ["pnpm exec tsc", 'Exit code 2\na.ts(1,1): error TS2304\n[ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL] Command "tsc" not found'],
    ["npm run lint", 'Exit code 1\nnpm warn something\n1 problem\nnpm error Missing script: "lint"'],
    ["python -m pytest", "Exit code 1\nE   /usr/bin/python: No module named pytest"],
    ["python -m pytest", "Exit code 1\n/usr/bin/python: No module named pytest\n1 failed"],
    ["python -m pytest", "Exit code 1\n/usr/bin/python: No module named requests"],
    ["pytest", "Exit code 1\n/usr/bin/python: No module named pytest"],
    // The script is there, so it ran and said nothing.
    ["pnpm test", "Exit code 1"],
    ["pnpm test", "Exit code 1\n[ERR_PNPM_NO_PKG_MANIFEST] No package.json found in C:\\x"],
    ["pytest", "Exit code 1\n/usr/bin/bash: line 1: pytest: command not found"],
    ["pytest", "Exit code 127\nE  bash: line 1: pytest: command not found\n1 failed"],
    ["pnpm test", powershell("vitest"), PS],
    ["pnpm test", powershell("pnpm", "$ vitest\n1 failed\n"), PS],
    ["pnpm test", powershell("pnpm")],
    ["pnpm test", `Exit code 1\n1 failed\n${parser.slice(12)}`, PS],
    ["pnpm test", `${parser}\n1 failed`, PS],
    ["pnpm test", parser],
    ["pnpm test", "Exit code 1\nParserError: 1 failed", PS],
    ["pnpm test", "Something new"],
    ["pnpm test", ""],
  ] as Array<[string, string, Json?]>) assert.equal(outcome(core, error, over), "failed", `${core}: ${error}`);
});

test("a success that nobody can be sure of is unknown", () => {
  const passed = (tool_response: unknown, over: Json = {}) =>
    outcomeOf({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {}, tool_response, ...over }, [], () => null);
  assert.equal(passed({ stdout: "" })!.result, "passed");
  assert.deepEqual(passed({ stdout: "", returnCodeInterpretation: "No matches found" }), { result: "unknown", why: "hidden" });
  for (const reply of [undefined, "text", { interrupted: true }]) assert.deepEqual(passed(reply), { result: "unknown", why: null });
  assert.deepEqual(outcomeOf({ hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: {}, error: "x", is_interrupt: true }, [], () => null), { result: "unknown", why: null });
});

describe("with the real API", { concurrency: false }, () => {
  /** The script's requests go to Versolle's own code. `slow` can hold one back. */
  async function real(t: TestContext) {
    const relay = startRelay();
    const { handleApi } = await import("../apps/web/src/lib/api.ts");
    await relay.devSignIn();
    await relay.addProject();
    const { token } = await relay.token();
    const w = await world(t, { started: false });
    const extra = { CLAUDE_PLUGIN_OPTION_TOKEN: token };
    const slow = { fn: (_: Json) => 0 };
    w.self.answer = async (call) => {
      await sleep(slow.fn(call.body));
      const route = call.path.replace("/api/", "");
      const res = await handleApi(new Request(`https://relay.test/api/${route}`, { method: "POST", headers: { authorization: call.auth!, "content-type": "application/json" }, body: call.raw }), route);
      return { status: res.status, body: await res.json() };
    };
    const run = (fix: string, over: Json = {}) => w.quietly(fix, over, extra);
    const start = async (fix: string, session_id: string) => {
      const { out } = await w.hook(fix, { session_id }, extra);
      await w.settled();
      return contextOf(out).additionalContext as string;
    };
    const tool = async (name: string, args: Json, session_id = "s1") => {
      const ids = { session_id, tool_name: `mcp__plugin_versolle_relay__${name}`, tool_input: args, tool_use_id: `toolu_${Math.random()}` };
      await run("mcp-claim-before", ids);
      const { data, error } = await relay.call(token, name, args);
      if (error) await run("mcp-is-error", { ...ids, error });
      else await run("mcp-claim", { ...ids, tool_response: [{ type: "text", text: JSON.stringify(data) }] });
      return data ?? { error };
    };
    const command = (fix: string, session_id = "s1") => w.command(fix, { over: { session_id }, extra });
    const task = async (title: string) => (await relay.call(token, "create_work", { project: "app", type: "task", title })).data.id as string;
    const status = (id: string) => (relay.sqlite.prepare("SELECT status FROM work_items WHERE id = ?").get(id) as Json).status;
    const holders = (id: string) => relay.sqlite.prepare("SELECT status FROM sessions WHERE work_item_id = ? ORDER BY started_at, rowid").all(id).map((row) => (row as Json).status);
    return { relay, token, w, extra, slow, run, start, tool, command, task, status, holders };
  }

  test("start, claim, a failing test, a fix, a passing test, built: Verified", async (t) => {
    const { w, relay, start, tool, command, run, task } = await real(t);
    assert.match(await start("session-start-startup", "s1"), /^Versolle brief for App\./);
    const id = await task("Search");
    await run("user-prompt");
    await tool("claim_work", { id });
    w.write("a.ts", "broken\n");
    await command("bash-fail");
    assert.match((await tool("leave_handoff", { id, summary: "Done", nextAction: "None" })).status, /active|next/);
    assert.match((await tool("mark_built", { id })).proof, /^Built, but Unverified\. pnpm typecheck failed/);
    w.write("a.ts", "fixed\n");
    await w.command("bash-pass", { command: "pnpm typecheck && pnpm test", extra: { CLAUDE_PLUGIN_OPTION_TOKEN: w.calls[0].auth!.slice(7) } });
    assert.equal((await tool("mark_built", { id })).proof, "Verified. Checks passed on the current code.");
    // An edit after the last pass, on another task.
    const next = await task("Next");
    await tool("claim_work", { id: next });
    await command("bash-pass");
    w.write("a.ts", "edited\n");
    await tool("leave_handoff", { id: next, summary: "Done", nextAction: "None" });
    assert.match((await tool("mark_built", { id: next })).proof, /Code changed after the last passing check/);
    await run("stop");
    await run("session-end-exit");
    assert.equal((relay.sqlite.prepare("SELECT stopped FROM agent_runs").get() as Json).stopped, "ended");
    assert.ok(w.calls.every((call) => !call.raw.includes("SECRET")));
  });

  test("a ticket without a repo that is claimed in one gets that repo, and is proven there", async (t) => {
    const { relay, w, start, tool, command, run } = await real(t);
    assert.equal((await relay.api("repos/app", { method: "PATCH", body: { requireProof: true } })).status, 200);
    await start("session-start-startup", "s1");
    const { id, repo } = await tool("create_work", { type: "task", title: "Search" });
    assert.equal(repo, undefined);
    await tool("claim_work", { id });
    const repos = () => relay.sqlite.prepare("SELECT p.slug FROM work_items w LEFT JOIN projects p ON p.id = w.project_id WHERE w.id = ?").get(id) as Json;
    assert.equal(repos().slug, "app");
    await run("user-prompt");
    w.write("a.ts", "done\n");
    await command("bash-pass");
    await tool("leave_handoff", { id, summary: "Done", nextAction: "None" });
    assert.equal((await tool("mark_built", { id })).proof, "Verified. Checks passed on the current code.");
  });

  test("a task finished by its number, or a link with it, is Verified", async (t) => {
    const { relay, start, tool, command, run, task } = await real(t);
    assert.equal((await relay.api("repos/app", { method: "PATCH", body: { requireProof: true } })).status, 200);
    await start("session-start-startup", "s1");
    await run("user-prompt");
    for (const [title, id] of [["Search", "LOC-1"], ["Filters", "https://relay.test/app/work/loc-2"]]) {
      await task(title);
      await tool("claim_work", { id });
      await command("bash-pass");
      await tool("leave_handoff", { id, summary: "Done", nextAction: "None" });
      assert.equal((await tool("mark_built", { id })).proof, "Verified. Checks passed on the current code.", id);
    }
  });

  test("a resumed session whose check is held back by number is told the id, and is Verified by it", async (t) => {
    const { relay, w, start, tool, command, task } = await real(t);
    assert.equal((await relay.api("repos/app", { method: "PATCH", body: { requireProof: true } })).status, 200);
    // Another task's failure is lost.
    await start("session-start-startup", "s2");
    await task("Filters");
    await tool("claim_work", { id: "LOC-1" }, "s2");
    const answer = w.self.answer;
    w.self.answer = (call) => (call.body.checks ? REFUSED : answer(call));
    await command("bash-fail", "s2");
    w.self.answer = answer;

    await start("session-start-startup", "s1");
    const id = await task("Search");
    await tool("claim_work", { id: "LOC-2" });
    await command("bash-pass");
    await tool("leave_handoff", { id: "LOC-2", summary: "Done", nextAction: "None" });
    await start("session-start-resume", "s1");
    const { error } = await tool("mark_built", { id: "LOC-2" });
    assert.match(error, /The latest facts didn't arrive\./);
    assert.ok(error.includes(`Name the task by its id, ${id}`), error);
    assert.equal((await tool("mark_built", { id })).proof, "Verified. Checks passed on the current code.");
  });

  /** Marks a task built after a handoff, and gives the verdict. */
  const verdictOf = async (r: Awaited<ReturnType<typeof real>>, id: string) => {
    await r.tool("leave_handoff", { id, summary: "Done", nextAction: "None" });
    return (await r.tool("mark_built", { id })).proof as string;
  };

  /** What a person gets who marks the task built. */
  const clicked = async ({ relay }: Awaited<ReturnType<typeof real>>, id: string) => {
    assert.equal((await relay.api(`work/${id}`, { method: "PATCH", body: { status: "built" } })).status, 200);
    return JSON.parse((relay.sqlite.prepare("SELECT proof FROM work_items WHERE id = ?").get(id) as Json).proof).reason as string;
  };
  const PASSED = "Checks passed on the current code.";
  const CHANGED = "Code changed after the last passing check.";

  test("a session that ends right after its last turn leaves its task as good as one that ends later", async (t) => {
    const r = await real(t);
    const { w, extra, start, tool, run, command, task } = r;
    await start("session-start-startup", "s1");
    const id = await task("Search");
    await run("user-prompt");
    await tool("claim_work", { id });
    w.write("a.ts", "done\n");
    await command("bash-pass");
    const { held, letOn } = w.gate("SENDER_WAITS_FOR");
    await w.hook("stop", {}, { ...extra, ...held });
    await w.hook("session-end-exit", {}, extra);
    letOn();
    await w.settled();
    assert.equal(await clicked(r, id), PASSED);
    assert.deepEqual(w.reports().slice(-2).map(({ state, stopped, open }) => [Boolean(state), stopped, open]), [[true, undefined, undefined], [false, "ended", undefined]]);
  });

  test("a helper's task isn't Verified if the session ended while the helper still worked", async (t) => {
    const r = await real(t);
    const { w, extra, start, run, task, relay, token } = r;
    await start("session-start-startup", "s1");
    const id = await task("Helper's");
    const agent_id = fixture("subagent-stop").agent_id;
    await run("user-prompt");
    const { data } = await relay.call(token, "claim_work", { id });
    await run("mcp-claim", { agent_id, tool_input: { id }, tool_use_id: "toolu_h", tool_response: [{ type: "text", text: JSON.stringify(data) }] });
    w.write("a.ts", "tested\n");
    await w.command("bash-pass", { over: { agent_id }, extra });
    w.git("commit", "-qam", "Helper's");
    await run("bash-pass", { agent_id, tool_use_id: "toolu_hc", tool_input: { command: "git commit -qam x" } });
    // It goes on in the background, while the main turn ends.
    w.write("a.ts", "not tested\n");
    await run("stop");
    await run("session-end-exit");
    assert.equal(await clicked(r, id), "Couldn't confirm what the code looks like now.");
  });

  test("a state that arrives after a newer one doesn't make an edit look tested", async (t) => {
    for (const waits of ["SENDER_WAITS_FOR", "GIT_WAITS_FOR"]) {
      const r = await real(t);
      const { w, extra, start, tool, run, command, task } = r;
      await start("session-start-startup", "s1");
      const id = await task("Search");
      await run("user-prompt");
      await tool("claim_work", { id });
      w.write("a.ts", "tested\n");
      await command("bash-pass");
      const { held, letOn } = w.gate(waits);
      const from = w.reports().length;
      await w.hook("stop", {}, { ...extra, ...held });
      // The next message was waiting already: a commit, and then an edit.
      await w.hook("user-prompt", {}, extra);
      w.git("commit", "-qam", "Work");
      await w.hook("bash-pass", { tool_use_id: "toolu_commit", tool_input: { command: "git commit -qam Work" } }, extra);
      for (let i = 0; i < 400 && !w.reports().slice(from).some((report) => report.state); i++) await sleep(50);
      w.write("a.ts", "not tested\n");
      letOn();
      await w.settled();
      await run("stop");
      await run("session-end-exit");
      assert.equal(await clicked(r, id), CHANGED, waits);
    }
  });

  /** A session in a repo that has no project, with a failed check. */
  const without = async (t: TestContext) => {
    const r = await real(t);
    r.w.git("remote", "set-url", "origin", "https://github.com/client/other.git");
    assert.match(await r.start("session-start-startup", "s1"), /^This repo isn't in Versolle/);
    await r.run("user-prompt");
    await r.w.command("bash-fail", { command: "pnpm lint", extra: r.extra });
    await r.run("stop");
    assert.deepEqual(r.w.calls.map((call) => call.path), ["/api/agent/start"]);
    return r;
  };
  /** Claims a task, passes the tests on an edit, and marks it built: the failure from before must count. */
  const assertCounts = async (r: Awaited<ReturnType<typeof real>>, what: string, andThen = false) => {
    const id = await r.task("Search");
    await r.tool("claim_work", { id });
    r.w.write("a.ts", "fixed\n");
    await r.w.command("bash-pass", { command: "pnpm test", extra: r.extra });
    assert.match(await verdictOf(r, id), /^Built, but Unverified\. pnpm lint failed and hasn't passed since/, what);
    const { facts } = r.relay.sqlite.prepare("SELECT facts FROM handoffs").get() as Json;
    assert.deepEqual(JSON.parse(facts).checks.map((check: Json) => `${check.shown}: ${check.result}`).sort(), ["pnpm lint: failed", "pnpm test: passed"], what);
    if (!andThen) return;
    // Once it passes, the task is as good as any.
    await r.w.command("bash-pass", { command: "pnpm lint", extra: r.extra });
    assert.match(await verdictOf(r, id), /^Verified/, what);
  };

  test("a failure from before there was a project counts for the task that is claimed then", async (t) => {
    await assertCounts(await without(t), "a claim alone", true);
    const r = await without(t);
    await r.tool("open_project", { repoUrl: "https://github.com/client/other", agent: "claude-code" });
    assert.equal(r.w.checks().length, 1, "open_project lets the check go");
    await assertCounts(r, "open_project");
  });

  test("it counts too in a session that ended, or crashed two weeks ago, and then went on", async (t) => {
    const ended = await without(t);
    await ended.run("session-end-exit");
    await ended.start("session-start-resume", "s1");
    await assertCounts(ended, "ended");

    const r = await without(t);
    const at = new Date(Date.now() - 14 * 86_400_000);
    const [check] = r.w.files().filter((file) => file.includes("item-check"));
    const body = JSON.parse(readFileSync(join(r.w.data, check), "utf8"));
    body.checks[0].ranAt = Number(at);
    rmSync(join(r.w.data, check));
    writeFileSync(join(r.w.data, check.replace(/item-check-\d+/, `item-check-${Number(at)}`)), JSON.stringify(body));
    for (const file of r.w.files().filter((file) => file.includes("sessions"))) utimesSync(join(r.w.data, file), at, at);
    await r.start("session-start-startup", "s2");
    await r.start("session-start-resume", "s1");
    await assertCounts(r, "crashed");
  });

  test("a task claimed in another workspace leaves nothing of the repo here", async (t) => {
    const r = await without(t);
    const commit = () => {
      r.w.git("add", "-A");
      r.w.git("commit", "-qm", "Client subject");
    };
    r.w.write("client-file.ts", "x\n");
    commit();
    await r.relay.devSignIn("other@example.com", "Other");
    await r.relay.addProject("other/app");
    const { token } = await r.relay.token();
    const { id } = (await r.relay.call(token, "create_work", { project: "app", type: "task", title: "Theirs" })).data as Json;
    const { data } = await r.relay.call(token, "claim_work", { id });
    await r.run("mcp-claim", { tool_input: { id }, tool_response: [{ type: "text", text: JSON.stringify(data) }] });
    await r.run("stop");
    assert.equal(r.w.reports().length, 1);
    const [run, ...more] = r.relay.sqlite.prepare("SELECT state, project_id, work_item_id, commits_seen FROM agent_runs").all() as Json[];
    assert.deepEqual([{ ...run }, more.length], [{ state: null, project_id: null, work_item_id: null, commits_seen: null }, 0]);
    assert.ok(r.w.calls.every((call) => !/Client subject|client-file/.test(call.raw)));
  });

  test("the first claim in a repo without a project gets the commits made after it, and only those", async (t) => {
    const r = await without(t);
    const commit = async (subject: string) => {
      r.w.write("a.ts", `${subject}\n`);
      r.w.git("add", "-A");
      r.w.git("commit", "-qm", subject);
      await r.w.command("bash-pass", { command: "git commit -qm x", extra: r.extra });
    };
    await commit("Before the claim");
    const id = await r.task("Search");
    await r.tool("claim_work", { id });
    // Git's log has whole seconds, and a commit in the claim's own second doesn't count as made after it.
    await new Promise((done) => setTimeout(done, 1_020 - (Date.now() % 1_000)));
    await commit("After the claim");
    await r.run("stop");
    const found = r.relay.sqlite.prepare("SELECT * FROM checkpoints").all().map((row) => JSON.stringify(row));
    assert.deepEqual([found.length, found[0]?.includes("After the claim")], [1, true]);
  });

  test("a pass never gets there without the failure that waited with it", async (t) => {
    const r = await real(t);
    const { w } = r;
    w.git("remote", "set-url", "origin", "https://github.com/client/other.git");
    await r.start("session-start-startup", "s1");
    await w.command("subagent-bash-pass", { extra: r.extra });
    await w.command("bash-fail", { command: "pnpm lint", extra: r.extra });
    const id = await r.task("Search");
    const answer = w.self.answer;
    w.self.answer = (call) => (call.body.checks?.some((check: Json) => check.result === "failed") ? DOWN : answer(call));
    await r.tool("claim_work", { id });
    assert.notEqual(await clicked(r, id), PASSED);
    w.self.answer = answer;
    await r.run("stop");
    const { proof } = r.relay.sqlite.prepare("SELECT proof FROM work_items WHERE id = ?").get(id) as Json;
    assert.equal(JSON.parse(proof).verdict, "unverified");
    // Judged again with everything there.
    assert.equal((await r.relay.api(`work/${id}`, { method: "PATCH", body: { status: "active" } })).status, 200);
    assert.match(await clicked(r, id), /^pnpm lint failed/);
  });

  test("a check on an edit that is then undone counts until the turn ends, and never against the agent's own mark", async (t) => {
    const r = await real(t);
    const { w, extra, start, tool, run, command, task } = r;
    await start("session-start-startup", "s1");
    const tried = async (title: string) => {
      const id = await task(title);
      await run("user-prompt");
      await tool("claim_work", { id });
      await command("bash-pass");
      await run("stop");
      await run("user-prompt");
      w.write("a.ts", "tried\n");
      await w.command("bash-pass", { command: "pnpm lint", extra });
      return id;
    };
    assert.equal(await clicked(r, await tried("Edited")), CHANGED);
    w.write("a.ts", "one\n");
    const undone = await tried("Undone");
    w.write("a.ts", "one\n");
    await run("stop");
    assert.equal(await clicked(r, undone), PASSED);
    const marked = await tried("Marked by the agent");
    w.write("a.ts", "one\n");
    assert.equal(await verdictOf(r, marked), `Verified. ${PASSED}`);
  });

  test("a check that ends while an older state is being sent is followed by a new state", async (t) => {
    for (const isOver of [false, true]) {
      const r = await real(t);
      const { w, extra, start, tool, run, command, task } = r;
      await start("session-start-startup", "s1");
      const id = await task("Search");
      await tool("claim_work", { id });
      w.write("a.ts", "done\n");
      await command("bash-pass");
      let letGo = () => {};
      const held = new Promise<void>((done) => (letGo = done));
      const answer = w.self.answer;
      w.self.answer = async (call) => {
        if (call.body.state) await held;
        return answer(call);
      };
      const states = () => w.reports().filter((report) => report.state).length;
      const before = states();
      await w.hook("stop", {}, extra);
      for (let i = 0; i < 1500 && states() === before; i++) await sleep(20);
      w.write("a.ts", "tried\n");
      const lint = { tool_use_id: "lint", tool_input: { command: "pnpm lint" } };
      await w.hook("bash-pass-before", lint, extra);
      await w.hook("bash-pass", lint, extra);
      w.write("a.ts", "done\n");
      // The turn ends before or after the older state has arrived.
      if (isOver) await w.hook("stop", {}, extra);
      letGo();
      await w.settled();
      if (!isOver) await run("stop");
      assert.equal(states(), before + 2);
      assert.equal(await clicked(r, id), PASSED, `the turn ended ${isOver ? "before" : "after"} it arrived`);
    }
  });

  test("a pass in a worktree or an ignored repo doesn't verify the folder around it", async (t) => {
    const r = await real(t);
    const { w, start, tool, extra, task } = r;
    await start("session-start-startup", "s1");
    w.git("worktree", "add", "-q", ".claude/worktrees/x", "-b", "x");
    w.write(".gitignore", "inner\n");
    mkdirSync(join(w.repo, "inner"));
    execFileSync("git", ["init", "-q"], { cwd: join(w.repo, "inner"), env: env as NodeJS.ProcessEnv });
    for (const inside of [".claude/worktrees/x", "inner"]) {
      const id = await task(inside);
      await tool("claim_work", { id });
      await w.command("bash-pass", { command: `cd ${inside} && pnpm test`, extra });
      w.write(`${inside}/a.ts`, "broken\n");
      const says = await verdictOf(r, id);
      assert.ok(says.startsWith(`Built, but Unverified. pnpm test in ${inside} passed in another worktree or an ignored folder, so it says nothing about the code here. To prove it, start a session in that folder`), says);
      assert.doesNotMatch(says, /run `/);
      // What it advises works.
      const there = { session_id: `in ${inside}`, cwd: join(w.repo, inside) };
      await w.hook("session-start-startup", there, extra);
      await w.settled();
      const asked = async (name: string) => {
        const ids = { ...there, tool_name: `mcp__plugin_versolle_relay__${name}`, tool_input: { id }, tool_use_id: `${name} ${inside}` };
        await w.quietly("mcp-claim-before", ids, extra);
        const { data } = await r.relay.call(r.token, name, { id });
        await w.quietly("mcp-claim", { ...ids, tool_response: [{ type: "text", text: JSON.stringify(data) }] }, extra);
        return data;
      };
      await asked("claim_work");
      await w.command("bash-pass", { over: there, extra });
      await r.relay.call(r.token, "leave_handoff", { id, summary: "Done", nextAction: "None" });
      assert.equal((await asked("mark_built")).proof, "Verified. Checks passed on the current code.", inside);
    }
  });

  test("tests that ran on stashed code don't verify the code that comes back", async (t) => {
    const r = await real(t);
    const { w, start, tool, task, extra } = r;
    await start("session-start-startup", "s1");
    w.write("a.ts", "broken\n");
    for (const command of ["git stash && pnpm test && git stash pop", "git checkout main && pnpm test && git checkout -", "cp a.ts b.bak && pnpm test && mv b.bak a.ts"]) {
      const id = await task(command);
      await tool("claim_work", { id });
      await w.command("bash-pass", { command, extra });
      assert.match(await verdictOf(r, id), /^Built, but Unverified\. The last pnpm test was part of a longer command, so its result is unknown\./, command);
    }
  });

  test("a failure after a command that may change files isn't forgotten", async (t) => {
    const r = await real(t);
    const { w, start, tool, task, extra } = r;
    await start("session-start-startup", "s1");
    const FAIL = "bash-fail";
    const PASS = "bash-pass";
    const cases: Array<[steps: Array<[fix: string, command: string]>, failed: string]> = [
      [[[FAIL, "git pull && pnpm typecheck"], [PASS, "pnpm test"]], "pnpm typecheck"],
      [[[FAIL, "git rebase main && pnpm typecheck"], [PASS, "pnpm test"]], "pnpm typecheck"],
      [[[FAIL, "rm -rf dist && pnpm build && cp -r dist out"], [PASS, "pnpm test"]], "pnpm build"],
      [[[PASS, "pnpm test"], [FAIL, "git checkout -b x && pnpm test"]], "pnpm test"],
      [[[FAIL, "git pull && pnpm test"], [PASS, "cd web && pnpm test"]], "pnpm test"],
      [[[FAIL, "git stash && pnpm typecheck && git stash pop"], [PASS, "pnpm test"]], "pnpm typecheck"],
    ];
    for (const [i, [steps, failed]] of cases.entries()) {
      const id = await task(`Case ${i}`);
      await tool("claim_work", { id });
      w.write("a.ts", `case ${i}\n`);
      for (const [fix, command] of steps) await w.command(fix, { command, extra });
      const says = await verdictOf(r, id);
      assert.ok(says.startsWith(`Built, but Unverified. ${failed} failed `), `${steps.map(([, command]) => command).join(", then ")}: ${says}`);
    }
  });

  test("a failure between two changes counts again once the edit that fixed it is undone", async (t) => {
    const r = await real(t);
    const { w, start, tool, task, extra } = r;
    await start("session-start-startup", "s1");
    for (const [i, command] of ["rm -rf dist && pnpm build && cp -r dist out", "git stash && pnpm build && git stash pop"].entries()) {
      const id = await task(command);
      await tool("claim_work", { id });
      w.write("a.ts", `broken ${i}\n`);
      await w.command("bash-fail", { command, extra });
      w.write("a.ts", `fixed ${i}\n`);
      await w.command("bash-pass", { command: "pnpm build", extra });
      w.write("a.ts", `broken ${i}\n`);
      await w.command("bash-pass", { command: "pnpm test", extra });
      const says = await verdictOf(r, id);
      assert.ok(says.startsWith("Built, but Unverified. pnpm build failed on the current code."), `${command}: ${says}`);
      // A pass between two changes doesn't clear it. The check on its own does.
      await w.command("bash-pass", { command, extra });
      assert.match(await verdictOf(r, id), /pnpm build failed on the current code/, command);
      await w.command("bash-pass", { command: "pnpm build", extra });
      assert.equal(await verdictOf(r, id), "Verified. Checks passed on the current code.", command);
    }
  });

  /** Each case gets a session of its own, which knows the checks listed then. A step is what happened to a command, or an edit. */
  const verdictAfter = async (r: Awaited<ReturnType<typeof real>>, name: string, listed: string[], steps: Array<[how: "fail" | "pass" | "edit", what: string]>, later = listed) => {
    const list = async (requiredChecks: string[]) => assert.equal((await r.relay.api("repos/app", { method: "PATCH", body: { requiredChecks } })).status, 200);
    await list(listed);
    await r.start("session-start-startup", name);
    const id = await r.task(name);
    await r.tool("claim_work", { id }, name);
    r.w.write("a.ts", `${name}\n`);
    for (const [how, what] of steps) {
      if (how === "edit") r.w.write("a.ts", what);
      else await r.w.command(`bash-${how}`, { command: what, over: { session_id: name }, extra: r.extra });
    }
    if (later !== listed) await list(later);
    await r.tool("leave_handoff", { id, summary: "Done", nextAction: "None" }, name);
    return (await r.tool("mark_built", { id }, name)).proof as string;
  };
  const VERIFIED = "Verified. Checks passed on the current code.";
  const ENV_CHAINS = ["cp .env.test .env && pnpm test && rm .env", "cp .env.test .env && cd web && pnpm test && cd .. && rm .env"];

  test("a listed chain that sets up and cleans up clears its own failure once it passes", async (t) => {
    const r = await real(t);
    for (const [i, chain] of ENV_CHAINS.entries()) {
      assert.equal(await verdictAfter(r, `same code ${i}`, [chain], [["fail", chain], ["pass", chain]]), VERIFIED, chain);
      assert.equal(await verdictAfter(r, `edited ${i}`, [chain], [["fail", chain], ["edit", `fixed ${i}\n`], ["pass", chain]]), VERIFIED, chain);
      const again = await verdictAfter(r, `fails again ${i}`, [chain], [["fail", chain], ["pass", chain], ["fail", chain]]);
      assert.ok(again.startsWith(`Built, but Unverified. ${chain} failed and hasn't passed since. To prove it, fix that, then run \`${chain}\` in the repo's main folder`), again);
      // Once the chain has left the list, the check inside it is asked for where it ran.
      const [failed, advice] = i ? ["pnpm test in web", "run `pnpm test` in the web folder (`cd web && pnpm test`)"] : ["pnpm test", "run `pnpm test` in the repo's main folder"];
      const gone = await verdictAfter(r, `left the list ${i}`, [chain], [["fail", chain], ["pass", chain]], []);
      assert.ok(gone.startsWith(`Built, but Unverified. ${failed} failed and hasn't passed since. To prove it, fix that, then ${advice}`), gone);
    }
  });

  test("when another plugin changed the command, a failure belongs to what really ran", async (t) => {
    const r = await real(t);
    const { w, relay, start, tool, task, extra } = r;
    const [chain] = ENV_CHAINS;
    assert.equal((await relay.api("repos/app", { method: "PATCH", body: { requiredChecks: [chain] } })).status, 200);
    await start("session-start-startup", "s1");
    const FAILED = /^Built, but Unverified\. pnpm test failed and hasn't passed since\./;
    // [what was noted, what ran, what is sent, what is said once the chain has passed]
    const cases: Array<[noted: string, ran: string, sent: Array<[shown: string, listed: string | null]>, says: RegExp]> = [
      [chain, "pnpm test", [["pnpm test", null], [chain, chain]], FAILED],
      // Here the plain check never ran.
      ["pnpm test", chain, [[chain, chain], ["pnpm test", chain]], /^Verified\./],
      // What was noted counts too if it isn't among what ran.
      ["pnpm typecheck", chain, [[chain, chain], ["pnpm test", chain], ["pnpm typecheck", null]], /^Built, but Unverified\. pnpm typecheck failed and hasn't passed since\./],
    ];
    for (const [i, [noted, ran, sent, says]] of cases.entries()) {
      const id = await task(`Rewritten ${i}`);
      await tool("claim_work", { id });
      w.write("a.ts", `rewritten ${i}\n`);
      const from = w.checks().length;
      await w.hook("bash-pass-before", { tool_input: { command: noted }, tool_use_id: `rewritten ${i}` }, extra);
      await w.quietly("bash-fail", { tool_input: { command: ran }, tool_use_id: `rewritten ${i}` }, extra);
      const failures = w.checks().slice(from);
      assert.deepEqual(failures.map((check) => [check.shown, check.listed]), sent, noted);
      assert.ok(failures.every((check) => check.result === "failed"), noted);
      await w.command("bash-pass", { command: chain, extra });
      assert.match(await verdictOf(r, id), says, noted);
    }
  });

  test("a listed chain that swaps files proves nothing about the check on its own", async (t) => {
    const r = await real(t);
    const mock = "cp api.mock.ts api.ts && pnpm test && cp api.real.ts api.ts";
    const FAILED = "Built, but Unverified. pnpm test failed and hasn't passed since. To prove it, fix that, then run `pnpm test` in the repo's main folder";
    const cases: Array<[name: string, listed: string[], steps: Array<["fail" | "pass", string]>, says: string, later?: string[]]> = [
      ["both listed, one failed", [mock, "pnpm test"], [["fail", "pnpm test"], ["pass", mock]], FAILED],
      ["both listed, one never ran", [mock, "pnpm test"], [["pass", mock]], "Built, but Unverified. pnpm test hasn't passed on the current code."],
      ["only the chain listed", [mock], [["fail", "pnpm test"], ["pass", mock]], FAILED],
      ["chain left the list after a failure", [mock], [["fail", "pnpm test"], ["pass", mock]], FAILED, []],
      ["chain left the list", [mock], [["pass", mock]], "Built, but Unverified. The last pnpm test was part of a longer command", []],
    ];
    for (const [name, listed, steps, expected, later] of cases) {
      const says = await verdictAfter(r, name, listed, steps, later);
      assert.ok(says.startsWith(expected), `${name}: ${says}`);
    }
  });

  test("a listed check with one git command before it can count", async (t) => {
    const r = await real(t);
    const { w, relay, start, tool, task, extra } = r;
    const command = "git submodule update --init && pnpm test";
    assert.equal((await relay.api("repos/app", { method: "PATCH", body: { requiredChecks: [command], requireProof: true } })).status, 200);
    await start("session-start-startup", "s1");
    const id = await task("Submodules");
    await tool("claim_work", { id });
    await w.command("bash-pass", { command, extra });
    assert.equal(await verdictOf(r, id), "Verified. Checks passed on the current code.");
  });

  test("an old token's piped check in another repo doesn't stand in the way of a new session", async (t) => {
    const r = await real(t);
    const { w, relay, start, tool, task, extra } = r;
    const second = `${w.repo}-second`;
    cpSync(blank, second, { recursive: true });
    await w.command("bash-piped", { over: { session_id: "old", cwd: second }, extra: { CLAUDE_PLUGIN_OPTION_TOKEN: "rly_revoked" } });
    await w.command("bash-fail", { over: { session_id: "old", cwd: second }, extra: { CLAUDE_PLUGIN_OPTION_TOKEN: "rly_revoked" } });
    assert.equal(w.items().filter((name) => name.startsWith("item-check")).length, 2);
    await start("session-start-startup", "s1");
    const id = await task("Search");
    await tool("claim_work", { id });
    await r.command("bash-pass");
    assert.equal(await verdictOf(r, id), "Verified. Checks passed on the current code.");
  });

  test("a failure that a replaced token couldn't send, and a rewritten command, don't end in Verified", async (t) => {
    const r = await real(t);
    const { w, relay, start, tool, task, command } = r;
    await start("session-start-startup", "s1");
    const first = await task("Rewritten");
    await tool("claim_work", { id: first });
    await w.quietly("bash-pass-before", { tool_use_id: "r" }, r.extra);
    await w.quietly("bash-pass", { tool_use_id: "r", tool_input: { command: "pnpm test 2>&1 | tail -5" } }, r.extra);
    assert.match(await verdictOf(r, first), /^Built, but Unverified/);
    const id = await task("Search");
    await tool("claim_work", { id });
    await command("bash-pass");
    const answer = w.self.answer;
    w.self.answer = () => ({ status: 401, body: { error: "Unauthorized" } });
    await command("bash-fail");
    w.self.answer = answer;
    r.extra.CLAUDE_PLUGIN_OPTION_TOKEN = (await relay.token("Second")).token;
    await start("session-start-resume", "s1");
    assert.match(await verdictOf(r, id), /^Built, but Unverified/);
  });

  test("a tool that isn't installed leaves no failure, and a clock set back does no harm", async (t) => {
    const r = await real(t);
    const { w, start, tool, task, command, extra } = r;
    r.extra.SHIFT = "1800000";
    await start("session-start-startup", "s1");
    const id = await task("Search");
    await tool("claim_work", { id });
    delete r.extra.SHIFT;
    await w.command("bash-fail", { command: "python -m pytest", over: { error: "Exit code 1\n/usr/bin/python: No module named pytest" }, extra });
    await command("bash-pass");
    assert.equal(await verdictOf(r, id), "Verified. Checks passed on the current code.");
  });

  test("a folder without a remote uses the project that open_project really names", async (t) => {
    const { w, start, tool } = await real(t);
    w.git("remote", "remove", "origin");
    await tool("open_project", { project: "app" });
    await start("session-start-startup", "s1");
    assert.equal(w.calls.at(-1)!.body.project, "app");
  });

  test("after /clear with a slow end, the new session finds the task free", async (t) => {
    const { w, extra, slow, start, tool, run, task, holders } = await real(t);
    await start("session-start-startup", "s1");
    const id = await task("Search");
    await tool("claim_work", { id });
    w.write("a.ts", "half done\n");
    await run("stop");
    slow.fn = (body) => (body.stopped === "ended" ? 1_500 : 0);
    // Not waiting for the sender in between, as Claude Code doesn't either.
    await w.hook("session-end-clear", { session_id: "s1" }, extra);
    const brief = await start("session-start-clear", "s2");
    assert.match(brief, /Written automatically/);
    assert.match(brief, new RegExp(`Search \\(LOC-1, ${id}\\): active, free`));
    assert.deepEqual(holders(id).includes("active"), false);
  });

  test("a resumed session gets its task back, or hears who has it", async (t) => {
    const { relay, token, start, tool, run, task, holders } = await real(t);
    await start("session-start-startup", "s1");
    const id = await task("Search");
    await tool("claim_work", { id });
    await run("stop");
    await run("session-end-exit");
    assert.ok(!holders(id).includes("active"));
    assert.match(await start("session-start-resume", "s1"), new RegExp(`This session holds its task again: Search \\(LOC-1, ${id}\\)`));
    assert.equal(holders(id).at(-1), "active");
    await run("session-end-exit");
    await relay.call(token, "claim_work", { id, agent: "Robin" });
    assert.match(await start("session-start-resume", "s1"), /has it now, so this session shouldn't go on with it/);
  });
});

test("the privacy page's list of what is sent is complete: every field in the requests above, and no other", { skip: process.execArgv.some((arg) => arg.startsWith("--test-name-pattern")) }, () => {
  assert.deepEqual([...sent].sort(), Object.keys(SENT).sort());
});
