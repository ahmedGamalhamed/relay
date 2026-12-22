import assert from "node:assert/strict";
import { test } from "node:test";
import { MCP_TOOLS } from "../packages/shared/src/index.ts";
import { startRelay } from "./support/relay.mts";

const READERS = ["open_project", "get_workspace_brief", "get_now", "list_projects", "list_work", "get_work", "search_notes"];
const UNLISTED = ["create_issue", "create_task", "capture_idea", "resume_work", "update_progress"];
const REFUSED = "This connection is read-only. Ask the person to connect with full access if you need to change something.";

/** Everything stored, except the connections themselves: those record when they were last used. */
function contents(relay: ReturnType<typeof startRelay>) {
  const tables = relay.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'api_tokens' ORDER BY name").all() as Array<{ name: string }>;
  return Object.fromEntries(tables.map(({ name }) => [name, relay.sqlite.prepare(`SELECT * FROM ${name}`).all().map((row) => ({ ...row }))]));
}

async function setup() {
  const relay = startRelay();
  await relay.devSignIn();
  await relay.addProject();
  const full = (await relay.token("full")).token;
  const reader = (await relay.token("reader", "read")).token;
  const work = (await relay.call(full, "create_work", { project: "app", type: "task", title: "Search" })).data.id as string;
  await relay.call(full, "save_note", { title: "Tests", body: "pnpm test", scope: "project", project: "app" });
  return { relay, full, reader, work };
}

test("a read-only connection is only shown the tools that read", async () => {
  const { relay, full, reader } = await setup();
  const names = async (token: string) => (await relay.mcp(token, "tools/list")).body.result.tools.map((tool: any) => tool.name);
  assert.deepEqual((await names(reader)).sort(), [...READERS].sort());
  assert.deepEqual((await names(full)).sort(), [...MCP_TOOLS].sort());
});

test("no tool changes anything through a read-only connection, listed or not", async () => {
  const { relay, reader, work } = await setup();
  const args = {
    id: work, project: "app", scope: "project", type: "task", status: "next", title: "New", name: "New", body: "New", query: "",
    summary: "Done", nextAction: "Ship", reason: "Stuck", agent: "codex", machine: "laptop",
  };
  const before = contents(relay);
  for (const name of [...MCP_TOOLS, ...UNLISTED, "not_a_tool"]) {
    const out = await relay.call(reader, name, args);
    assert.equal(out.error, READERS.includes(name) ? undefined : REFUSED, name);
    assert.deepEqual(contents(relay), before, name);
  }
});

test("a read-only connection is told to read, not to claim work or leave handoffs", async () => {
  const { relay, full, reader } = await setup();
  const instructions = async (token: string) => (await relay.mcp(token, "initialize", {})).body.result.instructions as string;
  const text = await instructions(reader);
  assert.match(text, /read-only/);
  assert.match(text, /open_project/);
  assert.doesNotMatch(text, /claim_work|save_note|create_work/);
  assert.match(await instructions(full), /claim_work/);
});

test("an access value nobody knows counts as read-only", async () => {
  const { relay, full, work } = await setup();
  relay.sqlite.exec("UPDATE api_tokens SET access = 'something-new' WHERE name = 'full'");
  assert.equal((await relay.call(full, "comment_work", { id: work, body: "x" })).error, REFUSED);
});

test("a token is created with full access unless read-only is asked for", async () => {
  const { relay } = await setup();
  const list = (await (await relay.api("tokens")).json()) as any[];
  assert.equal(list.find((row) => row.name === "full").access, null);
  assert.equal(list.find((row) => row.name === "reader").access, "read");
  const bad = await relay.api("tokens", { method: "POST", body: { name: "x", access: "reed" } });
  assert.equal(bad.status, 400);
});
