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

test("Claude Code installs the plugin, and names an address only when the site's own is another", async () => {
  const { connectCommands } = await import("../apps/web/src/lib/commands.ts");
  const { DEFAULT_URL } = await import("../packages/agent-plugin/src/store.mjs");
  assert.equal(
    connectCommands(`${DEFAULT_URL}/mcp`, "rly_abc").claudePlugin,
    "claude plugin marketplace add ahmedGamalhamed/relay\nclaude plugin install versolle@versolle --config token=rly_abc",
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
  assert.match(claude, /no such server, that's fine/);
  assert.ok(claude.includes("mcp__relay__") && claude.includes("mcp__plugin_versolle_relay__"));
  assert.match(claude, /Don't edit (them|my permission)/);
  // Without Node, today's command, and what is missed with it.
  assert.ok(at("claude mcp remove --scope user relay") < at(commands.claude));
  assert.match(claude, /without automatic handoffs or proof/);
  assert.ok(!codex.includes("plugin"), "Codex stays as it is");
});
