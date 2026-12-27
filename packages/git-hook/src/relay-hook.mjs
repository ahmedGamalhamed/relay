#!/usr/bin/env node
// Tells Versolle about each commit, so a session's progress is saved without the agent writing it down.
// Install it in a repo:  node relay-hook.mjs install
// It sends the repo address, branch, commit hash, message and file names. It never sends file contents.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Without this, Windows would run a git.exe that lies in the repo itself.
if (process.platform === "win32") process.env.NoDefaultCurrentDirectoryInExePath = "1";

const START = "# relay:start";
const END = "# relay:end";
const COMMAND = `if command -v node >/dev/null 2>&1 && [ ! -d "$(git rev-parse --git-path rebase-merge)" ] && [ ! -d "$(git rev-parse --git-path rebase-apply)" ]; then
  node "$(git rev-parse --git-common-dir)/hooks/relay-hook.mjs" commit "$(git rev-parse HEAD)" </dev/null >/dev/null 2>&1 &
fi`;
const BLOCK = `${START}\n${COMMAND}\n${END}\n`;

// Not every Node goes by that, and Windows looks in the folder a program starts in. So git starts in an empty one and goes
// to the repo by itself.
const here = process.cwd();
const empty = mkdtempSync(join(tmpdir(), "relay-hook-"));
process.on("exit", () => {
  try {
    rmSync(empty, { recursive: true, force: true });
  } catch {}
});

function git(...args) {
  return execFileSync("git", ["-C", here, ...args], { cwd: empty, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function tryGit(...args) {
  try {
    return git(...args);
  } catch {
    return "";
  }
}

function withoutPassword(address) {
  return address.replace(/^([a-z+]+:\/\/)[^/]*@/i, "$1");
}

function paths() {
  const hooks = join(resolve(here, git("rev-parse", "--git-common-dir")), "hooks");
  return { hooks, hook: join(hooks, "post-commit"), script: join(hooks, "relay-hook.mjs") };
}

function install() {
  const { hooks, hook, script } = paths();
  const shared = tryGit("config", "core.hooksPath");
  const current = existsSync(hook) ? readFileSync(hook, "utf8") : "";
  if (!shared && current && !/^#!.*\b(sh|bash|dash|zsh)\b/.test(current)) {
    throw new Error(`${hook} is not a shell script, so it was left alone.`);
  }
  mkdirSync(hooks, { recursive: true });
  if (resolve(fileURLToPath(import.meta.url)) !== script) copyFileSync(fileURLToPath(import.meta.url), script);
  if (shared) {
    throw new Error(`This repo sets core.hooksPath to ${shared}, so nothing there was changed. Add this to its post-commit hook:\n\n${COMMAND}`);
  }
  if (!current.includes(START)) {
    // First, so an "exit" in the existing hook can't skip it.
    const [shebang, ...rest] = (current || "#!/bin/sh\n").split("\n");
    writeFileSync(hook, `${shebang}\n${BLOCK}${rest.join("\n")}`);
    chmodSync(hook, 0o755);
  }
  console.log("Versolle will hear about each commit in this repo.");
  if (!setting("RELAY_TOKEN", "relay.token")) console.log("Still to set: git config --global relay.token <token from Versolle settings>");
  if (!address()) console.log("Still to set: git config --global relay.url https://<your-relay-host>");
}

function uninstall() {
  const { hook, script } = paths();
  if (existsSync(hook)) {
    const text = readFileSync(hook, "utf8");
    const from = text.indexOf(START);
    const to = text.indexOf(`${END}\n`);
    if (from !== -1 && to !== -1) {
      const rest = text.slice(0, from) + text.slice(to + END.length + 1);
      if (rest.trim() === "#!/bin/sh") rmSync(hook);
      else writeFileSync(hook, rest);
    }
  }
  rmSync(script, { force: true });
  console.log("Removed the Versolle hook from this repo.");
}

function setting(variable, key) {
  return process.env[variable] || tryGit("config", key);
}

function address() {
  return (setting("RELAY_URL", "relay.url") || process.env.RELAY_MCP_URL || "").replace(/\/+$/, "").replace(/\/mcp$/, "");
}

async function send(commit) {
  const log = (line) => writeFileSync(join(resolve(here, git("rev-parse", "--git-dir")), "relay-hook.log"), `${new Date().toISOString()} ${line}\n`);
  const token = setting("RELAY_TOKEN", "relay.token");
  const url = address();
  if (!token || !url) return log("Not sent: set relay.token and relay.url with git config.");
  const branch = tryGit("symbolic-ref", "--short", "HEAD");
  const work = setting("RELAY_WORK", "relay.work");
  const files = git("diff-tree", "--root", "--no-commit-id", "--name-only", "-r", "-z", commit).split("\0").filter(Boolean);
  try {
    const response = await fetch(`${url}/api/checkpoint`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        repo: withoutPassword(tryGit("remote", "get-url", "origin")),
        branch,
        commit,
        subject: git("log", "-1", "--format=%s", commit),
        files: files.slice(0, 50),
        machine: hostname(),
        ...(work ? { work } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const reply = await response.json().catch(() => ({}));
    if (reply.recorded) log(`Saved ${commit.slice(0, 7)} to ${reply.work}.`);
    else log(`Not saved: ${reply.reason || reply.error || `Versolle answered ${response.status}`}.`);
  } catch (error) {
    log(`Could not reach ${url}: ${error.cause?.code || error.message}`);
  }
}

const [action, value] = process.argv.slice(2);
try {
  if (action === "install") install();
  else if (action === "uninstall") uninstall();
  else if (action === "commit" && value) await send(value);
  else console.log("Usage: relay-hook install | uninstall");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
