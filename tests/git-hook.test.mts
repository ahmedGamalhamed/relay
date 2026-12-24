import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const hook = fileURLToPath(new URL("../packages/git-hook/src/relay-hook.mjs", import.meta.url));
type Call = { path?: string; auth?: string; body: Record<string, unknown> };
let calls: Call[] = [];
let url = "";
let repo = "";

const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  calls.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
  res.setHeader("content-type", "application/json");
  res.end('{"recorded":true,"work":"wrk_1"}');
});

// Keep the developer's own git and Versolle settings out of the test.
const env = { ...process.env, GIT_CONFIG_GLOBAL: join(tmpdir(), "relay-no-config"), GIT_CONFIG_NOSYSTEM: "1" };
for (const key of ["RELAY_TOKEN", "RELAY_URL", "RELAY_MCP_URL", "RELAY_WORK"]) delete env[key as keyof typeof env];
// The shell that runs the tests may protect programs from a git.exe in the repo. Here only the test itself is.
for (const key of Object.keys(env)) if (/^NoDefaultCurrentDirectory/i.test(key)) delete env[key as keyof typeof env];
process.env.NoDefaultCurrentDirectoryInExePath = "1";
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8", stdio: "pipe" }).trim();
const relay = (...args: string[]) => execFileSync(process.execPath, [hook, ...args], { cwd: repo, env, encoding: "utf8", stdio: "pipe" });
const commit = (file: string, message: string) => {
  writeFileSync(join(repo, file), message);
  git("add", file);
  git("commit", "-m", message);
};
const hookLog = () => {
  const file = join(repo, ".git", "relay-hook.log");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};
// The hook runs in the background and writes its log last. Deleting the repo before that fails the test.
async function hookFinished() {
  for (let i = 0; i < 100 && !hookLog(); i++) await new Promise((done) => setTimeout(done, 100));
}

before(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => server.close());
beforeEach((t) => {
  calls = [];
  const dir = mkdtempSync(join(tmpdir(), "relay-hook-"));
  repo = dir;
  (t as { after?: (fn: () => void) => void }).after?.(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  git("init", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("remote", "add", "origin", "https://someone:secret@github.com/Acme/App.git");
  git("config", "relay.url", url);
  git("config", "relay.token", "rly_test");
});

test("a commit sends its branch, hash, message and files", async () => {
  relay("install");
  commit("api.ts", "Accept an assignee");
  await hookFinished();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/api/checkpoint");
  assert.equal(calls[0].auth, "Bearer rly_test");
  assert.deepEqual(calls[0].body, {
    repo: "https://github.com/Acme/App.git",
    branch: "main",
    commit: git("rev-parse", "HEAD"),
    subject: "Accept an assignee",
    files: ["api.ts"],
    machine: hostname(),
  });
});

test("a password with an @ in it isn't sent", async () => {
  relay("install");
  git("remote", "set-url", "origin", "https://someone:se@cret@github.com/Acme/App.git");
  commit("a.ts", "One");
  await hookFinished();
  assert.equal(calls[0].body.repo, "https://github.com/Acme/App.git");
});

test("a git.exe in the repo isn't run", { skip: process.platform !== "win32" }, async () => {
  copyFileSync(join(process.env.SystemRoot!, "System32", "whoami.exe"), join(repo, "git.exe"));
  relay("install");
  commit("a.ts", "One");
  await hookFinished();
  assert.equal(calls[0]?.body.subject, "One");
});

test("a git.exe in the repo isn't run by a version of Node that ignores the guard either", { skip: process.platform !== "win32" }, async () => {
  const older = join(repo, ".git", "older-node.cjs");
  writeFileSync(older, `const child = require("node:child_process");
const { execFileSync } = child;
child.execFileSync = (...args) => {
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  return execFileSync(...args);
};
require("node:module").syncBuiltinESMExports();
`);
  copyFileSync(join(process.env.SystemRoot!, "System32", "whoami.exe"), join(repo, "git.exe"));
  env.NODE_OPTIONS = `--require "${older.replaceAll("\\", "/")}"`;
  try {
    relay("install");
    commit("a.ts", "One");
    await hookFinished();
  } finally {
    delete env.NODE_OPTIONS;
  }
  assert.equal(calls[0]?.body.subject, "One");
});

test("the hook works from a linked worktree and a subfolder, with spaces and other letters in the path", async () => {
  relay("install");
  commit("a.ts", "One");
  await hookFinished();
  const main = repo;
  const tree = join(main, "arbre été & co");
  git("worktree", "add", "-q", "-b", "side", tree);
  try {
    repo = join(tree, "sub folder");
    mkdirSync(repo);
    relay("install");
    calls = [];
    commit("b.ts", "Two");
    for (let i = 0; i < 100 && !calls.length; i++) await new Promise((done) => setTimeout(done, 100));
    const log = join(main, ".git/worktrees", readdirSync(join(main, ".git/worktrees"))[0], "relay-hook.log");
    for (let i = 0; i < 100 && !existsSync(log); i++) await new Promise((done) => setTimeout(done, 100));
    assert.deepEqual([calls[0].body.subject, calls[0].body.branch, calls[0].body.files], ["Two", "side", ["sub folder/b.ts"]]);
    assert.match(readFileSync(log, "utf8"), /Saved/);
    assert.deepEqual(readdirSync(repo), ["b.ts"]);
  } finally {
    repo = main;
  }
});

test("a work item named in git config is sent along", async () => {
  relay("install");
  git("config", "relay.work", "wrk_9");
  commit("a.ts", "One");
  await hookFinished();
  assert.equal(calls[0].body.work, "wrk_9");
});

test("a commit still succeeds when Versolle can't be reached, and the log says why", async () => {
  relay("install");
  git("config", "relay.url", "http://127.0.0.1:1");
  commit("a.ts", "One");
  assert.equal(git("log", "-1", "--format=%s"), "One");
  await hookFinished();
  assert.match(hookLog(), /Could not reach/);
});

test("installing keeps the hook that was already there, and installs once", () => {
  const file = join(repo, ".git", "hooks", "post-commit");
  writeFileSync(file, "#!/bin/sh\necho mine\nexit 0\n", { mode: 0o755 });
  relay("install");
  relay("install");
  const text = readFileSync(file, "utf8");
  assert.equal(text.split("relay:start").length, 2);
  assert.ok(text.indexOf("relay:end") < text.indexOf("echo mine"));
});

test("uninstalling puts the old hook back as it was", () => {
  const file = join(repo, ".git", "hooks", "post-commit");
  writeFileSync(file, "#!/bin/sh\necho mine\n", { mode: 0o755 });
  relay("install");
  relay("uninstall");
  assert.equal(readFileSync(file, "utf8"), "#!/bin/sh\necho mine\n");
});

test("installing leaves a shared hooks folder alone and says what to add", () => {
  git("config", "core.hooksPath", ".husky");
  assert.throws(
    () => relay("install"),
    (error: { stderr: string }) => /core\.hooksPath/.test(error.stderr) && /relay-hook\.mjs/.test(error.stderr),
  );
  assert.equal(existsSync(join(repo, ".husky")), false);
});

test("a rebase does not send every replayed commit", async () => {
  commit("base.ts", "Base");
  git("checkout", "-b", "work");
  commit("w1.ts", "Work one");
  commit("w2.ts", "Work two");
  git("checkout", "main");
  commit("m.ts", "Main moves");
  git("checkout", "work");
  relay("install");
  git("rebase", "main");
  commit("after.ts", "After");
  await hookFinished();
  await new Promise((done) => setTimeout(done, 1500));
  assert.deepEqual(calls.map((call) => call.body.subject), ["After"]);
});
