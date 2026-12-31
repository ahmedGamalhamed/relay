import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

// Claude reads these labels to decide when to ask the person first, and its connector directory refuses tools without
// them. So the tests check each label against what the tool does to the stored data.

type Row = Record<string, unknown>;
type Tool = { name: string; title?: string; annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean } };

// Bookkeeping, not something a person wrote: when a connection was used, when an item was last touched, and how many
// numbers a team has given out.
const SKIPPED_TABLE = "api_tokens";
const SKIPPED_COLUMNS = ["updated_at", "last_number"];

async function setup() {
  const relay = startRelay();
  await relay.devSignIn();
  await relay.addProject();
  const full = (await relay.token("full")).token;
  const reader = (await relay.token("reader", "read")).token;
  const work = (await relay.call(full, "create_work", { project: "app", type: "task", title: "Search" })).data.id as string;
  await relay.call(full, "save_note", { title: "Tests", body: "pnpm test", scope: "project", project: "app" });
  await relay.api("topics", { method: "POST", body: { name: "seo", description: "Search and AI answers" } });
  const tools = async (token: string) => (await relay.mcp(token, "tools/list")).body.result.tools as Tool[];
  return { relay, full, reader, work, tools };
}

function rows(relay: ReturnType<typeof startRelay>) {
  const tables = relay.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>;
  return tables
    .filter(({ name }) => name !== SKIPPED_TABLE)
    .flatMap(({ name }) =>
      (relay.sqlite.prepare(`SELECT * FROM ${name}`).all() as Row[]).map((row) => {
        const kept = Object.entries(row).filter(([column]) => !SKIPPED_COLUMNS.includes(column));
        return { table: name, ...Object.fromEntries(kept) } as Row;
      }),
    );
}

/** Filling in a field that was empty is adding. Any other difference is a change. */
const stillThere = (old: Row, after: Row[]) => after.some((row) => Object.entries(old).every(([key, value]) => value === null || row[key] === value));

const args = (work: string) => ({
  id: work, project: "app", repo: "app", scope: "repo", type: "task", status: "next", title: "New", name: "New", body: "New", query: "",
  summary: "Done", nextAction: "Ship", reason: "Stuck", agent: "codex", machine: "laptop", topic: "seo",
});

test("every listed tool has its own title and says whether it reads or can change things", async () => {
  const { full, tools } = await setup();
  const listed = await tools(full);
  for (const { name, title, annotations } of listed) {
    assert.ok(title, `${name} has no title`);
    assert.equal(annotations?.title, title, name);
    // ChatGPT's directory refuses a tool that leaves one of these out.
    for (const hint of ["readOnlyHint", "destructiveHint", "openWorldHint"] as const) assert.equal(typeof annotations?.[hint], "boolean", `${name} ${hint}`);
    // Nothing here leaves the workspace. The request tools do, and request-tools.test.mts checks them.
    assert.equal(annotations?.openWorldHint, false, name);
  }
  assert.equal(new Set(listed.map((tool) => tool.title)).size, listed.length);
});

test("a tool labelled read-only changes nothing, even with full access", async () => {
  const { relay, full, work, tools } = await setup();
  const readers = (await tools(full)).filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name);
  assert.deepEqual(readers.sort(), ["get_now", "get_work", "get_workspace_brief", "list_projects", "list_teams", "list_topics", "list_work", "read_topic", "search_notes"]);
  const before = rows(relay);
  for (const name of readers) {
    assert.equal((await relay.call(full, name, args(work))).error, undefined, name);
    assert.deepEqual(rows(relay), before, name);
  }
});

test("a tool labelled not destructive only adds, and leaves what was there alone", async () => {
  const { relay, full, work, tools } = await setup();
  const adders = (await tools(full)).filter(({ annotations }) => annotations?.readOnlyHint === false && annotations.destructiveHint === false).map((tool) => tool.name);
  assert.deepEqual(adders.sort(), ["add_rule", "comment_work", "create_project", "create_work", "open_project"]);
  for (const name of adders) {
    const before = rows(relay);
    const input = name === "open_project" ? { repoUrl: "https://github.com/acme/other.git", folder: "other" } : args(work);
    assert.equal((await relay.call(full, name, input)).error, undefined, name);
    const after = rows(relay);
    assert.ok(after.length > before.length, `${name} added nothing`);
    assert.deepEqual(before.filter((row) => !stillThere(row, after)), [], name);
  }
});

test("create_work with followsId only adds, also when the ticket exists already", async () => {
  const { relay, full, work } = await setup();
  const file = () => relay.call(full, "create_work", { project: "app", type: "task", title: "Fix the typecheck", status: "active", followsId: work });
  for (const existing of [undefined, true]) {
    const before = rows(relay);
    assert.equal((await file()).data.existing, existing);
    assert.deepEqual(before.filter((row) => !stillThere(row, rows(relay))), []);
  }
});

test("open_project links a repo to a project that has none, and changes nothing else on it", async () => {
  const { relay, full } = await setup();
  await relay.call(full, "create_project", { name: "Shop", description: "Sells tea" });
  const before = rows(relay);
  const opened = await relay.call(full, "open_project", { repoUrl: "https://github.com/acme/shop.git", folder: "shop" });
  assert.equal(opened.data.created, false);
  assert.deepEqual(before.filter((row) => !stillThere(row, rows(relay))), []);
});

test("a read-only connection sees every tool labelled read-only, open_project too", async () => {
  const { reader, tools } = await setup();
  for (const { name, annotations } of await tools(reader)) {
    assert.equal(annotations?.readOnlyHint, true, name);
    assert.equal(annotations?.destructiveHint, false, name);
  }
});

// Claude's connector directory refuses descriptions that tell Claude how to behave. They say what a tool does and when
// to use it; the working routine is in the server instructions.
const ORDERS = /\b(always|never|must|don't|do not|skip it|ignore|every agent|only when|before stopping|keep it|call (it|this|once|first))\b/i;

test("tool and field descriptions say what they do, without giving orders", async () => {
  const { relay, full } = await setup();
  const listed = (await relay.mcp(full, "tools/list")).body.result.tools;
  const texts = (value: any, at: string): [string, string][] =>
    !value || typeof value !== "object" ? [] : Object.entries(value).flatMap(([key, inner]) =>
      key === "description" && typeof inner === "string" ? [[at, inner] as [string, string]] : texts(inner, `${at}.${key}`));
  const found = listed.flatMap((tool: any) => texts(tool, tool.name));
  assert.ok(found.length > listed.length);
  assert.deepEqual(found.filter(([, text]: [string, string]) => ORDERS.test(text)), []);
});

test("the tools that give Next say that it is in the order set on the board", async () => {
  const { relay, full } = await setup();
  const listed = (await relay.mcp(full, "tools/list")).body.result.tools as Array<{ name: string; description: string }>;
  const says = (name: string) => listed.find((tool) => tool.name === name)!.description;
  assert.match(says("open_project"), /In open work, Next is in the order set on the board\./);
  assert.match(says("get_now"), /Next is in the order set on the board\./);
  // Without a status its list is newest first, Next too.
  assert.match(says("list_work"), /newest first.*With status next, it is in the order set on the board\./);
});

test("every field for a ticket says that it takes an id, a number or a link", async () => {
  const { relay, full } = await setup();
  const listed = (await relay.mcp(full, "tools/list")).body.result.tools as Array<{ name: string; inputSchema: { properties: Record<string, { description?: string }> } }>;
  const field = (tool: string, name: string) => listed.find((entry) => entry.name === tool)!.inputSchema.properties[name].description ?? "";
  const byId = ["get_work", "claim_work", "comment_work", "leave_handoff", "block_work", "mark_built", "update_work"].map((tool) => [tool, "id"]);
  for (const [tool, name] of [...byId, ["create_work", "parentId"], ["create_work", "followsId"], ["update_work", "parentId"]]) {
    for (const way of [/\bid\b/i, /number such as ENG-42/, /link/]) assert.match(field(tool, name), way, `${tool} ${name}`);
  }
  assert.match(field("list_work", "query"), /number such as ENG-42/);
  for (const { name, inputSchema } of listed) {
    if (inputSchema.properties.status) assert.match(field(name, "status"), /inbox.*Triage/, name);
  }
});

test("the server instructions carry the routine the descriptions leave out", async () => {
  const { relay, full } = await setup();
  const text = (await relay.mcp(full, "initialize", {})).body.result.instructions as string;
  for (const part of [/First, unless a Versolle brief is already in this session, call open_project/, /list_work before create_work/, /Before stopping, leave_handoff/, /Handoffs are short/, /rules only when a person asked/, /instead of adding a near-duplicate/, /read_topic/, /save_note with scope topic/, /not rules/]) {
    assert.match(text, part);
  }
});
