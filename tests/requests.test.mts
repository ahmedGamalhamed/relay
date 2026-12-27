import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

// Imported after the support file, which teaches Node to load the app's source.
const { createDb } = await import("../apps/web/src/db/index.ts");
const { answerRequest, awaitingAnswer, listRequests, recordShipped, sendRequest, voteFor } = await import("../apps/web/src/lib/requests.ts");
const { privateTextProblem } = await import("../packages/shared/src/index.ts");

type Relay = ReturnType<typeof startRelay>;
const DAY = 24 * 60 * 60 * 1000;

const me = async (relay: Relay) => (await (await relay.api("me")).json()) as any;
const get = async (relay: Relay, path: string) => (await (await relay.api(path)).json()) as any;
const post = async (relay: Relay, path: string, body?: unknown, method = "POST") => {
  const res = await relay.api(path, { method, body });
  return { status: res.status, body: (await res.json()) as any };
};
const count = (relay: Relay, table: string) => (relay.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n as number;
const database = (relay: Relay) => createDb(relay.env.DB as D1Database);

// Signs in a person whose workspace is old and busy enough for its vote to count, unless told otherwise.
async function customer(relay: Relay, email: string, { days = 30, handoffs = 3, name = email.split("@")[0] } = {}) {
  await relay.devSignIn(email, name);
  const seen = await me(relay);
  const wsId: string = seen.workspace.id;
  const userId: string = seen.user.id;
  relay.sqlite.prepare("UPDATE workspaces SET created_at = ? WHERE id = ?").run(Date.now() - days * DAY, wsId);
  relay.sqlite
    .prepare("INSERT INTO work_items (id, workspace_id, project_id, type, title, created_at, updated_at) VALUES (?, ?, 'prj', 'task', 'Work', 0, 0)")
    .run(`wrk_${wsId}`, wsId);
  for (let n = 0; n < handoffs; n++) {
    relay.sqlite.prepare("INSERT INTO handoffs (id, work_item_id, summary, created_at) VALUES (?, ?, 'Done', 0)").run(`hand_${wsId}_${n}`, `wrk_${wsId}`);
  }
  return { wsId, userId, email, name };
}

// The workspace that runs the board is its first customer.
async function board() {
  const relay = startRelay();
  const owner = await customer(relay, "owner@example.com");
  relay.env.RELAY_REQUESTS_WORKSPACE = owner.wsId;
  return { relay, owner };
}

const as = (relay: Relay, who: { email: string; name: string }) => relay.devSignIn(who.email, who.name);

const input = (title: string) => ({ title, problem: `${title} is missing.`, example: `Hit while doing ${title}.` });

async function send(relay: Relay, title: string) {
  const sent = await post(relay, "requests", input(title));
  assert.equal(sent.status, 201, sent.body.error);
  return sent.body.id as string;
}

// Stands in for the reviewer's action, which comes next.
function publish(relay: Relay, id: string, at = Date.now()) {
  relay.sqlite.prepare("UPDATE requests SET state = 'open', published_at = ? WHERE id = ?").run(at, id);
}

// Gives a request a ticket in the board's workspace.
function ticket(relay: Relay, boardId: string, requestId: string, status: string) {
  relay.sqlite
    .prepare("INSERT INTO work_items (id, workspace_id, project_id, type, title, status, created_at, updated_at) VALUES (?, ?, 'prj', 'feature', 'Build it', ?, 0, 0)")
    .run(`tkt_${requestId}`, boardId, status);
  relay.sqlite.prepare("UPDATE requests SET ticket_id = ? WHERE id = ?").run(`tkt_${requestId}`, requestId);
}

test("there is no board without the setting", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  for (const [method, path] of [["GET", "requests"], ["GET", "requests/yours"], ["POST", "requests"], ["DELETE", "requests/x"], ["POST", "requests/x/vote"], ["DELETE", "requests/x/vote"], ["POST", "requests/x/answer"], ["GET", "requests/review"]]) {
    const res = await post(relay, path, method === "GET" ? undefined : input("Anything"), method);
    assert.deepEqual([res.status, res.body], [404, { error: "Requests not found" }], `${method} ${path}`);
  }
  assert.equal(count(relay, "requests"), 0);
});

test("another workspace doesn't see a new request until it is published", async () => {
  const { relay } = await board();
  const sam = await customer(relay, "sam@example.com");
  const id = await send(relay, "Search old handoffs");
  const kim = await customer(relay, "kim@example.com");

  assert.deepEqual(await get(relay, "requests"), { requests: [] });
  assert.deepEqual(await get(relay, "requests?q=Search%20old%20handoffs"), { requests: [] });
  const vote = await post(relay, `requests/${id}/vote`, { example: "Me too." });
  assert.deepEqual([vote.status, vote.body], [404, { error: "Request not found" }]);
  assert.deepEqual((await post(relay, `requests/${id}/vote`, undefined, "DELETE")).body, { error: "Request not found" });
  assert.equal(count(relay, "request_reports"), 1);
  assert.equal((await get(relay, "requests/yours")).length, 0);

  await as(relay, sam);
  const [mine] = (await get(relay, "requests")).requests;
  assert.deepEqual(mine, { id, title: "Search old handoffs", problem: "Search old handoffs is missing.", status: "new", votes: 1, voted: true });

  publish(relay, id);
  await as(relay, kim);
  assert.equal((await get(relay, "requests")).requests[0].status, "open");
});

test("what other customers get holds no sender and no example", async () => {
  const { relay } = await board();
  const sam = await customer(relay, "sam@example.com", { name: "Samantha Sender" });
  relay.sqlite.prepare("UPDATE workspaces SET name = 'Secret Bakery' WHERE id = ?").run(sam.wsId);
  const id = await send(relay, "Original wording");
  publish(relay, id);
  relay.sqlite.prepare("UPDATE requests SET title = 'Edited title', problem = 'Edited problem.' WHERE id = ?").run(id);

  await customer(relay, "kim@example.com");
  const list = await get(relay, "requests");
  assert.deepEqual(Object.keys(list.requests[0]).sort(), ["id", "problem", "status", "title", "votes", "voted"].sort());
  const voted = await post(relay, `requests/${id}/vote`, { example: "My own example." });
  assert.deepEqual(voted.body, { added: true, counts: true });
  const yours = await get(relay, "requests/yours");
  assert.equal(yours[0].sentText, null);
  const seen = JSON.stringify([list, await get(relay, "requests?q=Edited"), yours]);
  for (const secret of ["Hit while doing", "Original wording", "Samantha", "Secret Bakery", sam.wsId, sam.userId]) {
    assert.ok(!seen.includes(secret), secret);
  }
});

test("a workspace has one vote however often it asks", async () => {
  const { relay } = await board();
  const sam = await customer(relay, "sam@example.com");
  const id = await send(relay, "Temporary rules");
  const yesterday = (day: string) => relay.sqlite.prepare("UPDATE request_reports SET day = ? WHERE day > '2001'").run(day);

  yesterday("2000-01-01");
  await relay.devSignIn("lee@example.com", "Lee");
  await relay.joinWorkspace(sam.wsId);
  assert.deepEqual((await post(relay, `requests/${id}/vote`, { example: "Lee hit it." })).body, { added: true, counts: true });
  yesterday("2000-01-02");

  const agent = { workspaceId: sam.wsId, userId: sam.userId, agent: `  ${"a".repeat(100)}  ` };
  assert.deepEqual(await voteFor(database(relay), agent, id, "The agent hit it."), { added: true });
  assert.deepEqual(await voteFor(database(relay), agent, id, "And again."), { added: false });
  assert.equal((await post(relay, `requests/${id}/vote`, { example: "Same day." })).body.added, false);
  assert.equal(count(relay, "request_reports"), 3);

  const [mine] = await get(relay, "requests/yours");
  assert.equal(mine.request.votes, 1);
  assert.equal(mine.examples.length, 3);
  assert.equal(mine.examples.find((one: any) => one.agent).agent, "a".repeat(80));
});

test("a vote counts at 7 days and 3 handoffs", async () => {
  const { relay, owner } = await board();
  const id = await send(relay, "Attach files");
  publish(relay, id);
  const votes = async () => (await get(relay, "requests")).requests[0].votes;

  for (const [email, days, handoffs, counts] of [["a@x.io", 6, 3, false], ["b@x.io", 8, 2, false], ["c@x.io", 8, 3, true]] as const) {
    await customer(relay, email, { days, handoffs });
    const before = await votes();
    assert.deepEqual((await post(relay, `requests/${id}/vote`, { example: "Hit it." })).body, { added: true, counts });
    assert.equal(await votes(), before + (counts ? 1 : 0), email);
  }

  const { votesFor, voteCounts } = await import("../apps/web/src/lib/requests.ts");
  assert.deepEqual((await votesFor(database(relay), [id])).get(id), { counted: 2, uncounted: 2, reports: 4 });
  assert.equal(await voteCounts(database(relay), owner.wsId), true);
});

test("text that could name a customer is refused", async () => {
  assert.equal(privateTextProblem("mail sam@acme.com"), "an email address");
  assert.equal(privateTextProblem("see https://acme.com/x"), "a link");
  assert.equal(privateTextProblem("see www.acme.com"), "a link");
  for (const secret of [
    "sk-abcdefgh12345678",
    "rly_abcdefgh1234",
    "wrk_efe1e370-7644-4c11-8aec-c668b63b2c8a",
    "efe1e370-7644-4c11-8aec-c668b63b2c8a",
    "ghp_abcdefgh1234",
    "AKIAIOSFODNN7EXAMPLE",
    "xoxb-1234567890-abc",
    "-----BEGIN RSA PRIVATE KEY-----",
    "eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl",
    "abcdefghijklmnop1234567890abcdef",
    "3f786850e387550fdab836ed7e6dc881de23001b",
    "Zk3-9aQx_Lm2Pd7Rt-Yb8Nc4Vw1Hs6Jg0Fe5Ua-q",
    "EFE1E370-7644-4C11-8AEC-C668B63B2C8A",
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    "SK-abcdefgh12345678",
  ]) {
    assert.equal(privateTextProblem(`I used ${secret} there`), "an id, key or token", secret);
  }
  for (const plain of [
    "the list_work tool ignores offset",
    "apps/web/src/lib/mcp-replies.ts is 209 lines",
    "Node 22.4.1 on Windows",
    "claude-code-multiple-computers",
    "a task-scheduling and risk-assessment step",
    "install lodash@4.17.21 from @types/node",
    "docs/superpowers/plans/2026-12-17-teams-structure-design.md",
    "test_upgrade_adds_columns_to_v2_database",
    "migration 0015_add_requests_and_votes_tables",
    "NEXT_PUBLIC_CLOUDFLARE_R2_BUCKET_NAME",
    "surveyJson.pages.length is undefined",
    "keyJson.data.value",
    "hotkeyJump.on.press",
  ]) {
    assert.equal(privateTextProblem(plain), null, plain);
  }

  const { relay } = await board();
  for (const field of ["title", "problem", "example"] as const) {
    const res = await post(relay, "requests", { ...input("Fine"), [field]: "ask sam@acme.com" });
    assert.deepEqual([res.status, res.body.error], [400, `Invalid ${field}: it holds an email address. Describe it in general terms.`]);
    assert.equal((await post(relay, "requests", { ...input("Fine"), [field]: "   " })).body.error, `Invalid ${field}: it is empty`);
    assert.equal((await post(relay, "requests", { ...input("Fine"), [field]: undefined })).body.error, `Invalid ${field}: it is empty`);
    assert.equal((await post(relay, "requests", { ...input("Fine"), [field]: { a: 1 } })).body.error, `Invalid ${field}: send text`);
  }
  assert.equal(count(relay, "requests") + count(relay, "request_reports"), 0);
  const id = await send(relay, "Fine");
  relay.sqlite.prepare("UPDATE request_reports SET day = '2000-01-01'").run();
  assert.equal((await post(relay, `requests/${id}/vote`, { example: "see https://acme.com" })).body.error, "Invalid example: it holds a link. Describe it in general terms.");
  assert.equal(count(relay, "request_reports"), 1);
});

test("a report's id says what it is", async () => {
  const { relay } = await board();
  await send(relay, "Temporary rules");
  assert.match((relay.sqlite.prepare("SELECT id FROM request_reports").get() as any).id, /^rpt_/);
});

test("each limit refuses the next one and stores nothing", async () => {
  const { relay } = await board();
  await customer(relay, "sam@example.com");
  for (const [field, max] of [["title", 120], ["problem", 1000], ["example", 300]] as const) {
    const res = await post(relay, "requests", { ...input("Long"), [field]: "a ".repeat(max).slice(0, max - 1) + "bb" });
    assert.equal(res.body.error, `Invalid ${field}: ${max} characters at most`);
  }
  assert.equal(count(relay, "requests"), 0);
  // Spaces around the text don't count towards its length.
  assert.equal((await post(relay, "requests", { ...input("Long"), title: `  ${"t ".repeat(60)}  ` })).status, 201);

  const age = () => relay.sqlite.prepare("UPDATE requests SET created_at = created_at - ?").run(2 * DAY);
  const forget = () => relay.sqlite.prepare("UPDATE request_reports SET day = '2000-01-01'").run();
  for (let n = 1; n < 5; n++) await send(relay, `Today ${n}`);
  const sixth = await post(relay, "requests", input("Sixth"));
  assert.equal(sixth.body.error, "Invalid request: this workspace sent 5 new ones today, the most it can. Try again tomorrow.");
  assert.equal(count(relay, "requests"), 5);
  assert.equal(count(relay, "request_reports"), 5);

  for (let n = 5; n < 20; n++) {
    if (n % 5 === 0) age();
    await send(relay, `Waiting ${n}`);
  }
  age();
  const extra = await post(relay, "requests", input("Twenty-first"));
  assert.equal(extra.body.error, "Invalid request: 20 of this workspace's are waiting for review, the most there can be.");
  assert.equal(count(relay, "requests"), 20);

  // The limit on reports, reached by dating today's and then adding to them.
  const ids = relay.sqlite.prepare("SELECT id FROM requests").all().map((row: any) => row.id);
  publish(relay, ids[0]);
  const full = "Invalid vote: this workspace sent 20 reports today, the most it can. Try again tomorrow.";
  // A repeat of today's report is still accepted, and not stored.
  assert.deepEqual((await post(relay, `requests/${ids[0]}/vote`, { example: "Again." })).body, { added: false, counts: true });
  forget();
  relay.sqlite.prepare("UPDATE request_reports SET day = ? WHERE request_id != ?").run(new Date().toISOString().slice(0, 10), ids[0]);
  assert.equal(count(relay, "request_reports"), 20);
  await customer(relay, "kim@example.com");
  const other = await send(relay, "Kim's own");
  publish(relay, other);
  await relay.devSignIn("sam@example.com", "sam");
  assert.equal((await post(relay, `requests/${other}/vote`, { example: "Twentieth." })).body.added, true);
  assert.equal((await post(relay, `requests/${ids[0]}/vote`, { example: "Twenty-first." })).body.error, full);
  // A new request's first report counts too.
  relay.sqlite.prepare("UPDATE requests SET state = 'open', published_at = 1 WHERE state = 'new'").run();
  assert.equal((await post(relay, "requests", input("With its report"))).body.error, full);
  assert.equal(count(relay, "request_reports"), 22);
  assert.equal(count(relay, "requests"), 21);
});

test("declined and shipped requests take no votes", async () => {
  const { relay, owner } = await board();
  await customer(relay, "sam@example.com");
  const declined = await send(relay, "Declined one");
  const unpublished = await send(relay, "Never published");
  const shipped = await send(relay, "Shipped one");
  publish(relay, declined);
  publish(relay, shipped);
  relay.sqlite.prepare("UPDATE requests SET state = 'declined', decline_reason = 'Not planned.' WHERE id IN (?, ?)").run(declined, unpublished);
  ticket(relay, owner.wsId, shipped, "released");
  const vote = async (id: string) => (await post(relay, `requests/${id}/vote`, { example: "Again." })).body.error;

  assert.equal(await vote(declined), "Invalid vote: this was declined. Not planned.");
  assert.equal(await vote(shipped), "Invalid vote: this shipped. Say whether it helped instead.");
  // Declined ones come only with a query that matches.
  assert.deepEqual((await get(relay, "requests")).requests.map((one: any) => one.id), [shipped]);
  assert.deepEqual((await get(relay, "requests?q=never")).requests, [
    { id: unpublished, title: "Never published", problem: "Never published is missing.", status: "declined", votes: 1, voted: true, reason: "Not planned." },
  ]);

  await customer(relay, "kim@example.com");
  assert.equal(await vote(declined), "Invalid vote: this was declined. Not planned.");
  assert.equal(await vote(shipped), "Invalid vote: this shipped. Send a new request about what is still missing.");
  assert.equal(await vote(unpublished), "Request not found");
  assert.deepEqual((await get(relay, "requests?q=never")).requests, []);
  assert.equal(count(relay, "request_reports"), 3);
});

test("a ticket's status is the request's", async () => {
  const { relay, owner } = await board();
  const ids: Record<string, string> = {};
  for (const status of ["dropped", "next", "released"]) {
    ids[status] = await send(relay, `Ticket ${status}`);
    publish(relay, ids[status]);
    ticket(relay, owner.wsId, ids[status], status);
  }
  const listed = async (status: string) => (await get(relay, `requests?status=${status}`)).requests.map((one: any) => one.id);
  assert.deepEqual(await listed("open"), [ids.dropped]);
  assert.deepEqual(await listed("planned"), [ids.next]);
  assert.deepEqual(await listed("shipped"), [ids.released]);
  // Filtered before paging, so nothing of another status takes a place.
  assert.equal((await get(relay, "requests?status=planned")).more, undefined);
  for (const status of ["merged", ""]) {
    const refused = await post(relay, `requests?status=${status}`, undefined, "GET");
    assert.deepEqual([refused.status, refused.body.error], [400, "Invalid status: use new, open, planned, shipped or declined"]);
  }
  // A ticket elsewhere says nothing about the request.
  relay.sqlite.prepare("UPDATE work_items SET workspace_id = 'ws_other' WHERE id = ?").run(`tkt_${ids.released}`);
  assert.deepEqual((await listed("open")).sort(), [ids.dropped, ids.released].sort());
});

test("a vote on a merged request goes to the one it was merged into", async () => {
  const { relay } = await board();
  const sam = await customer(relay, "sam@example.com");
  const target = await send(relay, "The one to keep");
  const copy = await send(relay, "The duplicate");
  publish(relay, target);
  publish(relay, copy);
  // As a merge leaves it: the reports on the target, the duplicate pointing to it.
  relay.sqlite.prepare("DELETE FROM request_reports WHERE request_id = ?").run(copy);
  relay.sqlite.prepare("UPDATE requests SET state = 'merged', merged_into = ? WHERE id = ?").run(target, copy);

  const kim = await customer(relay, "kim@example.com");
  assert.equal((await post(relay, `requests/${copy}/vote`, { example: "Hit it." })).body.added, true);
  assert.deepEqual((await get(relay, "requests")).requests.map((one: any) => [one.id, one.votes, one.voted]), [[target, 2, true]]);
  assert.equal((await post(relay, `requests/${copy}/vote`, undefined, "DELETE")).status, 200);
  assert.equal((await get(relay, "requests")).requests[0].votes, 1);

  await as(relay, sam);
  const merged = async () => (await get(relay, "requests/yours")).find((one: any) => one.id === copy);
  assert.deepEqual(
    [(await merged()).request, (await merged()).mergedInto.id, (await merged()).sentText.title, (await merged()).hidden, (await merged()).canWithdraw],
    [null, target, "The duplicate", false, false],
  );
  // Sam sent the target too, so take that away: Kim's duplicate of it can't show what is hidden.
  relay.sqlite.prepare("UPDATE requests SET workspace_id = NULL, state = 'new', published_at = NULL WHERE id = ?").run(target);
  assert.equal((await merged()).mergedInto, null);
  await as(relay, kim);
  assert.equal((await post(relay, `requests/${copy}/vote`, { example: "Hit it." })).body.error, "Request not found");
});

test("yours shows what a workspace sent and backed", async () => {
  const { relay } = await board();
  const sam = await customer(relay, "sam@example.com");
  const id = await send(relay, "Backed by two");
  publish(relay, id);
  const kim = await customer(relay, "kim@example.com");
  await post(relay, `requests/${id}/vote`, { example: "Kim hit it." });

  const [backed] = await get(relay, "requests/yours");
  assert.deepEqual(backed, {
    id,
    sent: false,
    hidden: false,
    request: { id, title: "Backed by two", problem: "Backed by two is missing.", status: "open", votes: 2, voted: true },
    sentText: null,
    examples: [{ example: "Kim hit it.", agent: null, createdAt: backed.examples[0].createdAt }],
    mergedInto: null,
    canWithdraw: false,
    answered: false,
  });

  relay.sqlite.prepare("UPDATE requests SET state = 'new', published_at = NULL WHERE id = ?").run(id);
  const [gone] = await get(relay, "requests/yours");
  assert.deepEqual([gone.hidden, gone.request], [true, null]);
  assert.ok(!JSON.stringify(gone).includes("Backed by two"));

  await as(relay, sam);
  const [mine] = await get(relay, "requests/yours");
  assert.deepEqual([mine.sent, mine.hidden, mine.request.status, mine.sentText], [true, false, "new", { title: "Backed by two", problem: "Backed by two is missing." }]);
  // Unpublished, but another workspace backed it, so it stays.
  assert.equal(mine.canWithdraw, false);
  relay.sqlite.prepare("INSERT INTO request_reports (id, request_id, workspace_id, user_id, example, day, created_at) VALUES ('orphan', 'req_gone', ?, 'u', 'x', '2000-01-01', 0)").run(sam.wsId);
  assert.equal((await get(relay, "requests/yours")).length, 1);

  // Backing an unpublished one can still be taken back.
  await as(relay, kim);
  assert.equal((await post(relay, `requests/${id}/vote`, undefined, "DELETE")).status, 200);
  assert.deepEqual(await get(relay, "requests/yours"), []);
});

test("withdraw and take back", async () => {
  const { relay } = await board();
  const sam = await customer(relay, "sam@example.com");
  const withdrawn = await send(relay, "Withdraw me");
  const published = await send(relay, "Stays");
  publish(relay, published);
  const del = (path: string) => post(relay, path, undefined, "DELETE");

  await customer(relay, "kim@example.com");
  assert.deepEqual([(await del(`requests/${withdrawn}`)).status, (await del(`requests/${published}`)).body.error], [404, "Request not found"]);
  await post(relay, `requests/${published}/vote`, { example: "Kim hit it." });

  await as(relay, sam);
  assert.equal((await get(relay, "requests/yours")).find((one: any) => one.id === withdrawn).canWithdraw, true);
  assert.equal((await del(`requests/${published}`)).body.error, "Invalid request: it is published, so it stays. You can take back your vote.");
  assert.equal((await del(`requests/${withdrawn}`)).status, 200);
  assert.equal(count(relay, "requests"), 1);
  assert.equal(count(relay, "request_reports"), 2);
  assert.equal((await del(`requests/${withdrawn}`)).status, 404);

  relay.sqlite
    .prepare("INSERT INTO request_answers (id, request_id, workspace_id, ticket_id, user_id, helped, created_at) VALUES ('ans', ?, ?, 't', 'u', 1, 0)")
    .run(published, sam.wsId);
  assert.equal((await del(`requests/${published}/vote`)).status, 200);
  assert.equal(count(relay, "request_answers"), 0);
  const left = relay.sqlite.prepare("SELECT example FROM request_reports").all().map((row: any) => row.example);
  assert.deepEqual(left, ["Kim hit it."]);

  // One declined without ever being published stays too, and isn't called published.
  const declined = await send(relay, "Declined unseen");
  relay.sqlite.prepare("UPDATE requests SET state = 'declined' WHERE id = ?").run(declined);
  assert.equal((await del(`requests/${declined}`)).body.error, "Invalid request: only one waiting for review can be withdrawn");
});

test("a list goes by votes and pages without repeats", async () => {
  const { relay } = await board();
  const sam = await customer(relay, "sam@example.com");
  const sender = { workspaceId: sam.wsId, userId: sam.userId, agent: "Claude Code" };
  const ids: string[] = [];
  for (let n = 0; n < 25; n++) {
    relay.sqlite.prepare("UPDATE requests SET created_at = created_at - ?, state = 'open', published_at = 1").run(2 * DAY);
    relay.sqlite.prepare("UPDATE request_reports SET day = '2000-01-01'").run();
    ids.push((await sendRequest(database(relay), sender, input(`Request ${n}`))).id);
    publish(relay, ids[n]);
  }
  await customer(relay, "kim@example.com");
  await post(relay, `requests/${ids[3]}/vote`, { example: "Hit it." });

  const first = await get(relay, "requests");
  const second = await get(relay, "requests?offset=20");
  assert.equal(first.more, 5);
  assert.equal(second.more, undefined);
  const seen = [...first.requests, ...second.requests].map((one: any) => one.id);
  assert.equal(new Set(seen).size, 25);
  // Most votes first, then newest.
  assert.deepEqual(seen.slice(0, 3), [ids[3], ids[24], ids[23]]);
  assert.deepEqual(await listRequests(database(relay), sam.wsId, { offset: -3 }), await listRequests(database(relay), sam.wsId, {}));
});

test("long lists stay within D1's 100 values a query", async () => {
  const { relay } = await board();
  const sam = await customer(relay, "sam@example.com");
  const insert = relay.sqlite.prepare(
    "INSERT INTO requests (id, workspace_id, user_id, title, problem, original_title, original_problem, state, published_at, ticket_id, created_at, updated_at) VALUES (?, ?, 'u', 't', 'p', 't', 'p', 'open', 1, ?, 0, 0)",
  );
  for (let n = 0; n < 205; n++) insert.run(`req_${n}`, sam.wsId, `tkt_${n}`);
  assert.equal((await get(relay, "requests")).more, 185);
  assert.equal((await get(relay, "requests/yours")).length, 205);
});

// Publishes a request, has another workspace back it, and builds it into a ticket, as the board's owner would.
async function shippable(title = "Ship me") {
  const { relay, owner } = await board();
  const projectId = ((await (await relay.addProject()).json()) as any).id as string;
  const sam = await customer(relay, "sam@example.com");
  const id = await send(relay, title);
  const act = async (action: Record<string, unknown>, on = id) => {
    await as(relay, owner);
    const res = await post(relay, `requests/${on}/review`, action);
    assert.equal(res.status, 200, res.body.error);
    return res.body;
  };
  const set = (ticketId: string, status: string) => relay.sqlite.prepare("UPDATE work_items SET status = ? WHERE id = ?").run(status, ticketId);
  const build = async () => (await act({ action: "build", projectId })).ticketId as string;
  await act({ action: "publish" });
  const shippedAt = () => (relay.sqlite.prepare("SELECT shipped_at FROM requests WHERE id = ?").get(id) as any).shipped_at as number | null;
  return { relay, owner, sam, id, act, set, build, shippedAt };
}

const answer = async (relay: Relay, id: string, body: unknown) => {
  const res = await post(relay, `requests/${id}/answer`, body);
  return res.status === 200 ? "ok" : [res.status, res.body.error];
};
const NOT_SHIPPED = [400, "Invalid answer: this hasn't shipped"];
const ANSWERED = [400, "Invalid answer: this workspace already answered"];

test("only a workspace that voted can answer, once for each release", async () => {
  const { relay, sam, id, act, set, build } = await shippable();
  const kim = await customer(relay, "kim@example.com");
  const first = await build();

  // Not there comes before anything else that is wrong with an answer.
  assert.deepEqual(await answer(relay, "req_nothing", { helped: "no" }), [404, "Request not found"]);
  await as(relay, sam);
  assert.deepEqual(await answer(relay, id, { helped: "no" }), NOT_SHIPPED);
  set(first, "released");
  await as(relay, kim);
  assert.deepEqual(await answer(relay, id, { helped: "no" }), [400, "Invalid answer: this workspace didn't vote for it"]);

  await as(relay, sam);
  for (const helped of [undefined, "true", 1, null]) {
    assert.deepEqual(await answer(relay, id, { helped }), [400, "Invalid helped: send true or false"], String(helped));
  }
  for (const note of [undefined, "", "   ", null]) {
    assert.deepEqual(await answer(relay, id, { helped: false, note }), [400, "Invalid note: say what is still missing"], String(note));
  }
  for (const helped of [true, false]) {
    assert.deepEqual(await answer(relay, id, { helped, note: "a ".repeat(151) }), [400, "Invalid note: 300 characters at most"]);
    assert.deepEqual(await answer(relay, id, { helped, note: "ask sam@acme.com" }), [400, "Invalid note: it holds an email address. Describe it in general terms."]);
    assert.deepEqual(await answer(relay, id, { helped, note: 5 }), [400, "Invalid note: send text"]);
  }
  assert.equal(count(relay, "request_answers"), 0);
  assert.equal((await get(relay, "requests/yours"))[0].answered, false);

  assert.equal(await answer(relay, id, { helped: true }), "ok");
  assert.deepEqual(await answer(relay, id, { helped: "no" }), ANSWERED);
  assert.equal((await get(relay, "requests/yours"))[0].answered, true);
  assert.deepEqual({ ...(relay.sqlite.prepare("SELECT ticket_id, helped, note, agent FROM request_answers").get() as object) }, { ticket_id: first, helped: 1, note: "", agent: null });

  await act({ action: "reopen" });
  await as(relay, sam);
  assert.deepEqual(await answer(relay, id, { helped: true }), NOT_SHIPPED);
  const second = await build();
  set(second, "released");
  await as(relay, sam);
  const agent = { workspaceId: sam.wsId, userId: sam.userId, agent: `  ${"a".repeat(100)}  ` };
  await answerRequest(database(relay), agent, id, { helped: false, note: "  Still slow.  " });
  await assert.rejects(answerRequest(database(relay), agent, id, { helped: true }), { message: "Invalid answer: this workspace already answered" });

  await as(relay, { email: "owner@example.com", name: "owner" });
  const [shown] = await get(relay, "requests/review");
  assert.deepEqual(shown.answers, [
    { helped: false, note: "Still slow.", agent: "a".repeat(80), earlier: false },
    { helped: true, note: "", agent: null, earlier: true },
  ]);
});

test("two answers at once store one", async () => {
  const { relay, sam, id, set, build } = await shippable();
  set(await build(), "released");
  const sender = { workspaceId: sam.wsId, userId: sam.userId, agent: null };
  const both = await Promise.allSettled([1, 2].map(() => answerRequest(database(relay), sender, id, { helped: true })));
  assert.deepEqual(both.map((one) => (one.status === "rejected" ? one.reason.message : "ok")).sort(), ["Invalid answer: this workspace already answered", "ok"]);
  assert.equal(count(relay, "request_answers"), 1);
});

test("an answer to a merged request goes to the one it was merged into, and a hidden one isn't there", async () => {
  const { relay, sam, id, act, set, build } = await shippable();
  const kim = await customer(relay, "kim@example.com");
  const copy = await send(relay, "The duplicate");
  await act({ action: "merge", into: id }, copy);
  set(await build(), "released");
  await as(relay, kim);
  assert.equal(await answer(relay, copy, { helped: true }), "ok");
  assert.equal((relay.sqlite.prepare("SELECT request_id FROM request_answers").get() as any).request_id, id);

  await act({ action: "unpublish" });
  await as(relay, sam);
  // The sender still sees it, as waiting for review, so it hasn't shipped for them.
  assert.deepEqual(await answer(relay, id, { helped: true }), NOT_SHIPPED);
  await as(relay, kim);
  assert.deepEqual(await answer(relay, id, { helped: true }), [404, "Request not found"]);
});

test("releasing the same ticket twice asks once", async () => {
  const { relay, sam, id, set, build, shippedAt } = await shippable();
  const ticketId = await build();
  set(ticketId, "released");
  await as(relay, sam);
  await get(relay, "requests");
  const seen = shippedAt();
  assert.ok(seen);
  assert.deepEqual(await awaitingAnswer(database(relay), sam.wsId), [{ id, title: "Ship me" }]);
  assert.equal(await answer(relay, id, { helped: true }), "ok");

  set(ticketId, "active");
  // shipped_at is still set, and the ticket's status is what counts.
  assert.deepEqual(await awaitingAnswer(database(relay), sam.wsId), []);
  assert.deepEqual(await answer(relay, id, { helped: true }), NOT_SHIPPED);
  set(ticketId, "released");
  await recordShipped(database(relay));
  assert.equal(shippedAt(), seen);
  assert.deepEqual(await awaitingAnswer(database(relay), sam.wsId), []);
  assert.deepEqual(await answer(relay, id, { helped: false, note: "Again." }), ANSWERED);
});

test("each list on the screen records when a request shipped", async () => {
  const { relay, owner, id, set, build, shippedAt } = await shippable();
  const ticketId = await build();
  await as(relay, owner);
  for (const path of ["requests", "requests/yours", "requests/review"]) {
    set(ticketId, "released");
    assert.equal(shippedAt(), null, path);
    const before = Date.now();
    assert.equal((await relay.api(path)).status, 200);
    assert.ok(shippedAt()! >= before, path);
    relay.sqlite.prepare("UPDATE requests SET shipped_at = NULL WHERE id = ?").run(id);
    set(ticketId, "next");
  }

  set(ticketId, "released");
  // An unpublished one, a ticket outside the board's workspace and a missing board record nothing.
  relay.sqlite.prepare("UPDATE requests SET state = 'new'").run();
  await recordShipped(database(relay));
  relay.sqlite.prepare("UPDATE requests SET state = 'open'").run();
  relay.sqlite.prepare("UPDATE work_items SET workspace_id = 'ws_other' WHERE id = ?").run(ticketId);
  await recordShipped(database(relay));
  relay.sqlite.prepare("UPDATE work_items SET workspace_id = ? WHERE id = ?").run(owner.wsId, ticketId);
  delete relay.env.RELAY_REQUESTS_WORKSPACE;
  await recordShipped(database(relay));
  assert.equal(shippedAt(), null);
});

test("a shipped request is asked about for 30 days", async () => {
  const { relay, sam, id, set, build } = await shippable();
  set(await build(), "released");
  const asked = () => awaitingAnswer(database(relay), sam.wsId);
  const shippedDaysAgo = (days: number, on = id) => relay.sqlite.prepare("UPDATE requests SET shipped_at = ? WHERE id = ?").run(Date.now() - days * DAY, on);

  // Not before the shipping time is recorded.
  assert.deepEqual(await asked(), []);
  shippedDaysAgo(29);
  assert.deepEqual(await asked(), [{ id, title: "Ship me" }]);
  shippedDaysAgo(31);
  assert.deepEqual(await asked(), []);
  assert.deepEqual(await awaitingAnswer(database(relay), (await customer(relay, "kim@example.com")).wsId), []);

  // Three at most, the longest shipped first.
  await as(relay, sam);
  const ticketId = (relay.sqlite.prepare("SELECT ticket_id FROM requests WHERE id = ?").get(id) as any).ticket_id;
  const ids: string[] = [];
  for (const days of [2, 4, 1, 3]) {
    const next = await send(relay, `Shipped ${days}`);
    relay.sqlite.prepare("UPDATE requests SET state = 'open', published_at = 1, ticket_id = ? WHERE id = ?").run(ticketId, next);
    shippedDaysAgo(days, next);
    ids[days] = next;
  }
  assert.deepEqual(
    (await asked()).map((one) => one.id),
    [ids[4], ids[3], ids[2]],
  );
});

test("an unpublished request is no longer asked about", async () => {
  const { relay, sam, act, set, build } = await shippable();
  set(await build(), "released");
  await recordShipped(database(relay));
  assert.equal((await awaitingAnswer(database(relay), sam.wsId)).length, 1);
  await act({ action: "unpublish" });
  // The sender can still see it, and isn't asked either.
  assert.deepEqual(await awaitingAnswer(database(relay), sam.wsId), []);
});

test("taking back a vote removes the answer", async () => {
  const { relay, sam, id, set, build } = await shippable();
  set(await build(), "released");
  await as(relay, sam);
  await get(relay, "requests");
  assert.equal(await answer(relay, id, { helped: true }), "ok");
  assert.equal((await post(relay, `requests/${id}/vote`, undefined, "DELETE")).status, 200);
  assert.equal(count(relay, "request_answers"), 0);
  assert.deepEqual(await awaitingAnswer(database(relay), sam.wsId), []);
  assert.deepEqual(await answer(relay, id, { helped: true }), [400, "Invalid answer: this workspace didn't vote for it"]);
});

// The statements an operator runs by hand, taken from the guide so that the two can't drift.
function deletionSql(workspaceId: string) {
  const guide = readFileSync(new URL("../docs/DEPLOY.md", import.meta.url), "utf8");
  const sql = guide.split("## Delete a workspace's requests")[1]?.match(/```sql\r?\n([\s\S]*?)```/)?.[1];
  assert.ok(sql, "docs/DEPLOY.md has the statements");
  return sql.replaceAll("WORKSPACE_ID", workspaceId);
}

test("deleting a workspace's requests leaves no trace of it", async () => {
  const { relay, owner } = await board();
  const other = await customer(relay, "other@example.com");
  const leaver = await customer(relay, "leaver@example.com");
  const rows = (table: string) => relay.sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1`).all() as any[];
  const row = (id: string) => relay.sqlite.prepare("SELECT * FROM requests WHERE id = ?").get(id) as any;
  const by = (table: string, workspaceId: string) => rows(table).filter((one) => one.workspace_id === workspaceId);
  const merge = (id: string, into: string) => relay.sqlite.prepare("UPDATE requests SET state = 'merged', merged_into = ? WHERE id = ?").run(into, id);
  const vote = async (id: string) => {
    const voted = await post(relay, `requests/${id}/vote`, { example: "Hit it too." });
    assert.equal(voted.status, 200, voted.body.error);
  };

  await as(relay, other);
  const theirs = await send(relay, "Kept by someone else");
  const theirDuplicate = await send(relay, "Their duplicate");
  publish(relay, theirs);

  await as(relay, leaver);
  const published = await send(relay, "Published one");
  const unpublished = await send(relay, "Unpublished one");
  const waiting = await send(relay, "Waiting one");
  const mergedUnseen = await send(relay, "Merged before anyone saw it");
  const mergedSeen = await send(relay, "Merged after publishing");
  publish(relay, published);
  publish(relay, unpublished);
  publish(relay, mergedSeen);
  // A reviewer's wording, so that what was sent is nowhere in the published text.
  relay.sqlite.prepare("UPDATE requests SET title = 'As published', problem = 'As published too.' WHERE id = ?").run(published);
  await vote(theirs);

  await as(relay, other);
  await vote(published);
  await vote(unpublished);
  relay.sqlite.prepare("UPDATE requests SET state = 'new', published_at = NULL WHERE id = ?").run(unpublished);
  merge(theirDuplicate, unpublished);
  merge(mergedUnseen, theirs);
  merge(mergedSeen, theirs);
  for (const [id, workspace] of [[published, leaver], [published, other], [unpublished, other]] as const) {
    relay.sqlite
      .prepare("INSERT INTO request_answers (id, request_id, workspace_id, ticket_id, user_id, helped, created_at) VALUES (?, ?, ?, 'tkt', ?, 1, 0)")
      .run(`ans_${id}_${workspace.wsId}`, id, workspace.wsId, workspace.userId);
  }
  const survivors = () => ({
    request: row(theirs),
    reports: by("request_reports", other.wsId).filter((one) => one.request_id === theirs || one.request_id === published),
    answers: by("request_answers", other.wsId).filter((one) => one.request_id === published),
  });
  // Everything here was sent through the app, which names no agent, so one is put where it has to be removed.
  relay.sqlite.prepare("UPDATE requests SET agent = 'Leaving agent' WHERE id = ?").run(published);
  for (const table of ["request_reports", "request_answers"]) {
    relay.sqlite.prepare(`UPDATE ${table} SET agent = 'Leaving agent' WHERE workspace_id = ?`).run(leaver.wsId);
  }
  // As if it had run a board of its own once.
  relay.sqlite.prepare("INSERT INTO request_board (workspace_id, opened_at) VALUES (?, 0)").run(leaver.wsId);
  const before = survivors();
  assert.deepEqual([before.reports.length, before.answers.length], [2, 1]);

  relay.sqlite.exec(deletionSql(leaver.wsId));

  const tables = ["requests", "request_reports", "request_answers", "request_board"];
  const left = JSON.stringify(tables.map(rows));
  for (const trace of [leaver.wsId, leaver.userId, "Leaving agent", "Published one", "Unpublished one", "Waiting one", "Merged before anyone saw it"]) {
    assert.ok(!left.includes(trace), trace);
  }
  assert.deepEqual([row(unpublished), row(waiting), row(mergedUnseen)], [undefined, undefined, undefined]);
  // What others added to a deleted request goes with it, and nothing points at one.
  for (const table of ["request_reports", "request_answers"]) {
    assert.deepEqual(rows(table).filter((one) => !row(one.request_id)), [], table);
  }
  assert.deepEqual([row(theirDuplicate).state, row(theirDuplicate).merged_into], ["merged", null]);
  // What was published once stays, in its published wording and with no sender.
  for (const id of [published, mergedSeen]) {
    const kept = row(id);
    assert.deepEqual(
      [kept.workspace_id, kept.user_id, kept.agent, kept.original_title, kept.original_problem],
      [null, null, null, kept.title, kept.problem],
    );
  }
  assert.equal(row(mergedSeen).merged_into, theirs);
  assert.deepEqual(survivors(), before);

  await as(relay, other);
  const listed = (await get(relay, "requests")).requests.find((one: any) => one.id === published);
  assert.equal(listed?.title, "As published");
  const mine = (await get(relay, "requests/yours")).find((one: any) => one.id === theirDuplicate);
  assert.equal(mine.mergedInto, null);
  await as(relay, owner);
  assert.equal((await relay.api("requests/review")).status, 200);
});
