import assert from "node:assert/strict";
import test from "node:test";
import { startRelay } from "./support/relay.mts";

test("initialize sends the routine in the first 512 characters", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const { token } = await relay.token();
  const { body } = await relay.mcp(token, "initialize", {});
  const head = body.result.instructions.slice(0, 512);
  for (const name of ["open_project", "save_note", "claim_work", "create_work", "leave_handoff"]) {
    assert.ok(head.includes(name), `${name} missing from the first 512 characters`);
  }
});

test("instructions ask for leftover work to be filed", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const { token } = await relay.token();
  const { instructions } = (await relay.mcp(token, "initialize", {})).body.result;
  assert.ok(!instructions.includes("Never invent tasks"));
  assert.ok(instructions.includes("Questions and read-only requests get no task, and neither do ideas. Work you found and weren't asked to do, or are leaving undone: create_work with followsId set to the current item."));
  // Some clients cut here, so the routine before it must not move.
  assert.equal(instructions.slice(0, 512), "Versolle is this user's shared memory and progress tracker for coding agents. Every session: 1) First, unless a Versolle brief is already in this session, call open_project with this repo's git remote (git remote get-url origin), folder name, agent name and hostname. 2) Follow its rules, notes and handoff. 3) Save what later sessions need with save_note. 4) Before changing code, claim_work on the item that covers it, or create_work a task for the request and claim it. 5) Before stopping, leave_handoff.\n\nA n");
});

test("the first initialize records which agent connected", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const { id, token } = await relay.token();
  await relay.mcp(token, "initialize", { clientInfo: { name: "claude-code" } });
  const row = (await (await relay.api(`tokens/${id}`)).json()) as any;
  assert.equal(row.clientName, "claude-code");
  assert.notEqual(row.lastUsedAt, null);
});

test("a token from another workspace can't be read", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const { id } = await relay.token();
  await relay.devSignIn("other@relay.local", "Other");
  assert.equal((await relay.api(`tokens/${id}`)).status, 404);
});

test("a revoked token is refused on its next call", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const { id, token } = await relay.token();
  assert.equal((await relay.mcp(token, "initialize", {})).status, 200);
  const res = await relay.api(`tokens/${id}`, { method: "DELETE" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal((await relay.mcp(token, "tools/list", {})).status, 401);
  assert.equal((await relay.api(`tokens/${id}`, { method: "DELETE" })).status, 404);
});

test("a teammate can't revoke someone else's token", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const { id, token } = await relay.token();
  const me = (await (await relay.api("me")).json()) as any;
  await relay.devSignIn("mate@relay.local", "Mate");
  await relay.joinWorkspace(me.workspace.id);
  assert.equal((await relay.api(`tokens/${id}`, { method: "DELETE" })).status, 403);
  assert.equal((await relay.mcp(token, "tools/list", {})).status, 200);
});

test("me says when this person's agent has connected", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const connected = async () => ((await (await relay.api("me")).json()) as any).agentConnected;
  assert.equal(await connected(), false);
  const { token } = await relay.token();
  assert.equal(await connected(), false);
  await relay.mcp(token, "initialize", {});
  assert.equal(await connected(), true);
});

test("removing a member also ends their tokens", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const me = (await (await relay.api("me")).json()) as any;
  await relay.devSignIn("mate@relay.local", "Mate");
  await relay.joinWorkspace(me.workspace.id);
  const { token } = await relay.token("Mate agent");
  assert.equal((await relay.mcp(token, "tools/list", {})).status, 200);
  await relay.devSignIn();
  const member = relay.sqlite.prepare("SELECT m.id FROM members m JOIN users u ON u.id = m.user_id WHERE u.email = ? AND m.workspace_id = ?").get("mate@relay.local", me.workspace.id) as any;
  assert.equal((await relay.api(`members/${member.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await relay.mcp(token, "tools/list", {})).status, 401);
});

test("Claude Code installs the plugin, and always names the address", async () => {
  const { connectCommands } = await import("../apps/web/src/lib/commands.ts");
  assert.equal(
    connectCommands("https://versolle.com/mcp", "rly_abc").claudePlugin,
    "claude plugin marketplace add ahmedGamalhamed/relay\nclaude plugin install versolle@versolle --config url=https://versolle.com --config token=rly_abc",
  );
  assert.equal(
    connectCommands("http://localhost:4321/mcp", "rly_abc").claudePlugin,
    "claude plugin marketplace add ahmedGamalhamed/relay\nclaude plugin install versolle@versolle --config url=http://localhost:4321 --config token=rly_abc",
  );
});

test("the Claude Code prompt installs the plugin, and keeps the old server until that worked", async () => {
  const { connectCommands, connectPrompts } = await import("../apps/web/src/lib/commands.ts");
  const commands = connectCommands("https://versolle.com/mcp", "rly_abc");
  const { claude, codex } = connectPrompts("https://versolle.com/mcp", "rly_abc");
  const at = (text: string) => {
    const index = claude.indexOf(text);
    assert.ok(index >= 0, `missing: ${text}`);
    return index;
  };
  assert.ok(at("node --version") < at(commands.claudePlugin));
  assert.ok(at(commands.claudePlugin) < at("claude mcp remove --scope user relay"));
  assert.match(claude, /Only if both commands worked/);
  assert.equal(commands.removeOld, "claude mcp remove --scope user relay");
  // Hooks with args need this version; an older Claude Code prints an error on each.
  assert.ok(at("claude --version") < at(commands.claudePlugin));
  at("Claude Code 2.1.139 or later");
  at("updating Claude Code and pasting this prompt again");
  // When to fall back, and when not even then.
  at("e. Only if Node.js or Claude Code is missing or too old, or a command in b failed.");
  assert.ok(at("claude plugin list shows versolle@versolle") < at(commands.claude));
  at("If that command fails too, tell me that this computer isn't connected, and why.");
  assert.ok(!claude.includes("\nThen tell me the repo's name in Versolle. From the next session on"), "claims no more than what worked");
  at("Only if b or e worked, also tell me that from the next session on, every repo that is in Versolle starts with its brief, and that I can ask you to add any other repo.");
  // The plugin creates nothing by itself, and a verdict stays as it was when the task was marked built.
  assert.ok(!claude.includes("uses Versolle on its own"));
  at("finished work shows whether my checks passed on the code as it was when it was marked built");
  at("Only if b worked, also tell me how to get fixes and improvements without reinstalling");
  at("turn on auto-update");
  assert.match(claude, /no such server, that's fine/);
  assert.ok(claude.includes("mcp__relay__") && claude.includes("mcp__plugin_versolle_relay__"));
  assert.match(claude, /Don't edit them/);
  // Without Node, today's command, and what is missed with it.
  assert.ok(at("claude mcp remove --scope user relay") < at(commands.claude));
  assert.match(claude, /without automatic handoffs or proof/);
  assert.ok(!codex.includes("plugin"), "Codex stays as it is");
  // The words that open_project's reply starts its hint with.
  for (const prompt of [claude, codex]) assert.match(prompt, /If it says "New repo", call write_context/);
  assert.ok(codex.endsWith("Then tell me the repo's name in Versolle. From the next session on, every repo on this computer uses Versolle on its own."));
});
