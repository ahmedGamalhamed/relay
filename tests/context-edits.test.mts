import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

const BODY = "# Stack\nAstro on Workers\n\n# Tests\nnpm test\n";

async function setup() {
  const relay = startRelay();
  await relay.devSignIn();
  await relay.addProject();
  const { token } = await relay.token();
  const made = await relay.call(token, "write_context", { title: "Guide", body: BODY, scope: "project", project: "app" });
  const id = made.data.id as string;
  const write = (args: Record<string, unknown>) => relay.call(token, "write_context", { id, ...args });
  const page = () => relay.sqlite.prepare("SELECT title, body FROM context_pages WHERE id = ?").get(id) as { title: string; body: string };
  return { relay, token, id, write, page };
}

test("an edit changes its own text and leaves the rest of the page", async () => {
  const { relay, id, write, page } = await setup();
  const out = await write({ edits: [{ oldText: "npm test", newText: "pnpm test" }], agent: "codex" });
  assert.deepEqual(out.data, { id, title: "Guide", scope: "project" });
  assert.equal(page().body, "# Stack\nAstro on Workers\n\n# Tests\npnpm test\n");
  const history = (await (await relay.api(`revisions?entityType=context&entityId=${id}`)).json()) as any;
  assert.equal(history[0].changedBy, "codex");
  assert.equal(history[0].snapshot.body, BODY);
});

test("edits run in order, and new text is used exactly as written", async () => {
  const { write, page } = await setup();
  await write({ edits: [{ oldText: "npm test", newText: "echo $& $1" }, { oldText: "echo $&", newText: "print $&" }] });
  assert.equal(page().body, "# Stack\nAstro on Workers\n\n# Tests\nprint $& $1\n");
});

test("if one edit can't be placed, none are saved", async () => {
  const { write, page } = await setup();
  const good = { oldText: "Astro", newText: "Next" };
  const missing = await write({ edits: [good, { oldText: "yarn test", newText: "x" }] });
  assert.match(missing.error!, /^Edit 2: that text isn't in the page\./);
  const twice = await write({ edits: [good, { oldText: "# ", newText: "## " }] });
  assert.match(twice.error!, /^Edit 2: that text is in the page more than once\./);
  assert.equal(page().body, BODY);
});

test("edits that can't mean anything are refused", async () => {
  const { relay, token, write, page } = await setup();
  const edits = [{ oldText: "Astro", newText: "Next" }];
  assert.equal((await write({ edits, body: "All new" })).error, "Pass body or edits, not both");
  assert.equal((await write({ edits: [] })).error, "edits needs at least one { oldText, newText }");
  assert.equal((await write({ edits: [{ oldText: "", newText: "x" }] })).error, "Edit 1: oldText and newText are required");
  const fresh = await relay.call(token, "write_context", { title: "New", scope: "project", project: "app", edits });
  assert.equal(fresh.error, "edits needs the id of an existing page");
  assert.equal(page().body, BODY);
});

test("renaming a page keeps its text", async () => {
  const { write, page } = await setup();
  await write({ title: "Handbook" });
  assert.deepEqual({ ...page() }, { title: "Handbook", body: BODY });
});

test("an edit keeps what another agent saved after the page was read", async () => {
  const { relay, id, write, page } = await setup();
  // Lands the other agent's change between this edit's read and its save.
  const db = relay.env.DB as { prepare: (sql: string) => unknown };
  const prepare = db.prepare;
  let landed = false;
  db.prepare = (sql) => {
    if (!landed && /^update "context_pages"/i.test(sql)) {
      landed = true;
      relay.sqlite.prepare("UPDATE context_pages SET body = replace(body, 'Astro on', 'Astro 7 on') WHERE id = ?").run(id);
    }
    return prepare(sql);
  };
  const out = await write({ edits: [{ oldText: "npm test", newText: "pnpm test" }] });
  assert.equal(out.error, undefined);
  assert.ok(landed);
  assert.equal(page().body, "# Stack\nAstro 7 on Workers\n\n# Tests\npnpm test\n");
  const history = (await (await relay.api(`revisions?entityType=context&entityId=${id}`)).json()) as any;
  assert.deepEqual(history.map((r: any) => r.action), ["update", "create"]);
  assert.equal(history[0].snapshot.body, "# Stack\nAstro 7 on Workers\n\n# Tests\nnpm test\n");
});
