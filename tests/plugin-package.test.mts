import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const plugin = join(root, "packages/agent-plugin");
const json = (path: string) => JSON.parse(readFileSync(join(plugin, path), "utf8"));

const EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "Stop", "StopFailure", "Interrupt", "PreCompact", "SubagentStop", "SessionEnd"];
const WAITING = ["SessionStart", "PreToolUse", "PostToolUse", "PostToolUseFailure"];

/** As Claude Code applies it: names split by | or , if it holds nothing else, and otherwise a regex that may match any part. */
const matches = (matcher: string, tool: string) =>
  /^[\w\- ,|]*$/.test(matcher) ? matcher.split(/[|,]/).map((name) => name.trim()).includes(tool) : new RegExp(matcher).test(tool);
const runsFor = (event: string, tool: string) => json("hooks/hooks.json").hooks[event].some((group: any) => matches(group.matcher, tool));

test("the plugin runs its script with node at every event, and waits for each", () => {
  const { hooks } = json("hooks/hooks.json");
  assert.deepEqual(Object.keys(hooks).sort(), [...EVENTS].sort());
  const MATCHED = ["PreToolUse", "PostToolUse", "PostToolUseFailure"];
  for (const event of EVENTS) {
    assert.ok(hooks[event].length, `${event} has no group`);
    for (const group of hooks[event]) {
      assert.equal("matcher" in group, MATCHED.includes(event), `${event} matcher`);
      assert.ok(group.hooks.length, `${event} has no hook`);
      for (const hook of group.hooks) {
        assert.deepEqual(hook, { type: "command", command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/src/versolle.mjs"], timeout: WAITING.includes(event) ? 15 : 3 }, event);
      }
    }
  }
  assert.ok(existsSync(join(plugin, "src/versolle.mjs")));
  // Claude Code runs no hook at all when one names a setting.
  assert.ok(!readFileSync(join(plugin, "hooks/hooks.json"), "utf8").includes("${user_config"));
});

test("the tool hooks run for shell commands and for Versolle's tools, whatever the server is called", () => {
  const before = ["mark_built", "leave_handoff", "update_work"];
  const after = ["claim_work", "resume_work", "open_project"];
  for (const server of ["relay", "plugin_versolle_relay", "other"]) {
    for (const name of [...before, ...after]) {
      assert.equal(runsFor("PreToolUse", `mcp__${server}__${name}`), before.includes(name), `before ${server} ${name}`);
      assert.equal(runsFor("PostToolUse", `mcp__${server}__${name}`), after.includes(name), `after ${server} ${name}`);
      assert.equal(runsFor("PostToolUseFailure", `mcp__${server}__${name}`), false, `failed ${server} ${name}`);
    }
  }
  for (const event of ["PreToolUse", "PostToolUse", "PostToolUseFailure"]) {
    for (const tool of ["Bash", "PowerShell"]) assert.ok(runsFor(event, tool), `${event} ${tool}`);
    for (const tool of ["BashOutput", "Read", "Edit", "mcp__x__claim_work_item", "mcp__x__mark_built_now", "mcp__x__get_work", "mcp__x__create_project"]) assert.ok(!runsFor(event, tool), `${event} ${tool}`);
  }
});

test("the plugin asks for an address and a token, and has no version of its own", () => {
  const manifest = json(".claude-plugin/plugin.json");
  assert.equal(manifest.name, "versolle");
  assert.equal(manifest.version, undefined);
  const { url, token } = manifest.userConfig;
  assert.deepEqual(Object.keys(manifest.userConfig), ["url", "token"]);
  // With a default, a lost setting would send the token of someone's own Versolle to versolle.com.
  assert.deepEqual([url.required, url.default], [true, undefined]);
  assert.match(url.description, /https:\/\/versolle\.com/);
  assert.match(url.description, /without \/mcp/);
  assert.equal(token.sensitive, true);
  assert.equal(token.default, undefined);
});

test("the plugin connects the MCP server relay with the same two settings", () => {
  assert.deepEqual(json(".mcp.json").mcpServers, {
    relay: { type: "http", url: "${user_config.url}/mcp", headers: { Authorization: "Bearer ${user_config.token}" } },
  });
});

// Claude's plugin directory takes the listing from this folder alone, and refuses one without a README.
test("the plugin has what Claude's directory asks for", () => {
  const manifest = json(".claude-plugin/plugin.json");
  assert.equal(manifest.license, "AGPL-3.0-only");
  for (const field of ["documentationUrl", "supportUrl", "privacyPolicyUrl", "termsOfServiceUrl"]) assert.match(manifest[field], /^https:\/\/versolle\.com\//, field);
  const icon = readFileSync(join(plugin, manifest.icon));
  assert.deepEqual([icon.readUInt32BE(16), icon.readUInt32BE(20)], [512, 512]);
  const readme = readFileSync(join(plugin, "README.md"), "utf8");
  // Its security scan refuses what the README doesn't tell.
  for (const part of [/## What it sends/, /## What it runs/, /background/, /privacy#the-claude-code-plugin/, /read-only/i]) assert.match(readme, part);
});

test("this repo offers the plugin to Claude Code", () => {
  const market = JSON.parse(readFileSync(join(root, ".claude-plugin/marketplace.json"), "utf8"));
  assert.equal(market.name, "versolle");
  assert.deepEqual(market.plugins.map(({ name, source }: any) => ({ name, source })), [{ name: "versolle", source: "./packages/agent-plugin" }]);
});

test("the script's tests can't reach another computer, over http or https", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "versolle-trace-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // Asks for each address the way the script does. Nothing may even look up an outside name.
  const code = `
    import dns from "node:dns";
    import { request as plain, get } from "node:http";
    import { request as secure } from "node:https";
    const result = [];
    dns.lookup = (name, options, done) => { result.push("lookup " + name); done(Object.assign(new Error("no"), { code: "ENOTFOUND" })); };
    const ask = (request, url) => new Promise((done) => {
      try { request(new URL(url), { agent: false }, () => done("answered")).on("error", (error) => done(error.code)).end(); } catch (error) { done(error.code); }
    });
    result.push(await ask(plain, "http://versolle.invalid/"), await ask(get, "http://versolle.invalid/"), await ask(plain, "http://192.0.2.1/"), await ask(secure, "https://versolle.invalid/"));
    result.push(await ask(plain, "http://127.0.0.1:9/"));
    console.log(JSON.stringify(result));`;
  const trace = join(folder, "trace");
  const { stdout, stderr } = spawnSync(process.execPath, ["--require", join(root, "tests/support/hook-trace.cjs"), "--input-type=module", "-e", code], {
    encoding: "utf8", timeout: 60_000, env: { ...process.env, TRACE: trace },
  });
  assert.deepEqual(JSON.parse(stdout || "null"), ["OUTSIDE", "OUTSIDE", "OUTSIDE", "OUTSIDE", "ECONNREFUSED"], stderr);
  const noted = readFileSync(trace, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((entry) => entry.what === "outside");
  assert.equal(noted.length, 4);
});
