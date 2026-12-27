import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

// Imported after the support file, which teaches Node to load the app's source.
const { createDb } = await import("../apps/web/src/db/index.ts");
const { workspaces } = await import("../apps/web/src/db/schema.ts");
const { agentAccess } = await import("../apps/web/src/lib/request-board.ts");

type Relay = ReturnType<typeof startRelay>;
const DAY = 24 * 60 * 60 * 1000;

const me = async (relay: Relay) => (await (await relay.api("me")).json()) as any;
const settings = (relay: Relay, body: unknown) => relay.api("requests/settings", { method: "PATCH", body });

// Signs in the owner of the workspace that runs the board.
async function board() {
  const relay = startRelay();
  await relay.devSignIn();
  const wsId: string = (await me(relay)).workspace.id;
  relay.env.RELAY_REQUESTS_WORKSPACE = wsId;
  return { relay, wsId };
}

async function access(relay: Relay, wsId: string) {
  const db = createDb(relay.env.DB as D1Database);
  const all = await db.select().from(workspaces);
  return agentAccess(db, all.find((row) => row.id === wsId)!);
}

// Moves time by dating the board's first use and the workspace's creation back.
function age(relay: Relay, wsId: string, { opened, created }: { opened: number; created: number }) {
  relay.sqlite.prepare("UPDATE request_board SET opened_at = ?").run(Date.now() - opened * DAY);
  relay.sqlite.prepare("UPDATE workspaces SET created_at = ? WHERE id = ?").run(Date.now() - created * DAY, wsId);
}

const opened = (relay: Relay) => relay.sqlite.prepare("SELECT workspace_id, opened_at FROM request_board").all() as any[];

test("without the setting there is no board", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const seen = await me(relay);
  assert.equal(seen.requests, null);
  assert.deepEqual(Object.keys(seen.workspace).filter((key) => key.startsWith("requests")), []);
  assert.equal(await access(relay, seen.workspace.id), "none");
  assert.equal((await settings(relay, { agentsMaySend: false })).status, 404);
  // A setting of nothing but spaces is no board either.
  relay.env.RELAY_REQUESTS_WORKSPACE = "  ";
  assert.equal((await me(relay)).requests, null);
  assert.deepEqual(opened(relay), []);
});

test("only an owner of the board's workspace is a reviewer", async () => {
  const { relay, wsId } = await board();
  assert.equal((await me(relay)).requests.reviewer, true);
  await relay.devSignIn("kim@example.com", "Kim");
  assert.equal((await me(relay)).requests.reviewer, false);
  await relay.joinWorkspace(wsId);
  const member = await me(relay);
  assert.equal(member.workspace.id, wsId);
  assert.equal(member.requests.reviewer, false);
  assert.equal(member.requests.notice, false);
});

test("agents wait until an owner closes the notice", async () => {
  const { relay, wsId } = await board();
  assert.deepEqual((await me(relay)).requests, { reviewer: true, agentsMaySend: true, notice: true, waiting: 0 });
  assert.equal(await access(relay, wsId), "waiting");
  assert.equal((await settings(relay, { closeNotice: true })).status, 200);
  assert.equal(await access(relay, wsId), "on");
  assert.equal((await me(relay)).requests.notice, false);

  // Closing it again keeps the first time.
  relay.sqlite.prepare("UPDATE workspaces SET requests_notice_closed_at = 1").run();
  await settings(relay, { closeNotice: true });
  assert.equal((relay.sqlite.prepare("SELECT requests_notice_closed_at AS at FROM workspaces").get() as any).at, 1);
});

test("after 14 days agents need no one to close it", async () => {
  const { relay, wsId } = await board();
  // The app's first request after the setting is added records when the board was first used.
  await me(relay);
  const first = opened(relay);
  assert.equal(first.length, 1);
  assert.equal(first[0].workspace_id, wsId);

  age(relay, wsId, { opened: 13, created: 13 });
  assert.equal(await access(relay, wsId), "waiting");
  age(relay, wsId, { opened: 15, created: 15 });
  assert.equal(await access(relay, wsId), "on");
  age(relay, wsId, { opened: 15, created: 1 });
  assert.equal(await access(relay, wsId), "waiting");
  age(relay, wsId, { opened: 1, created: 365 });
  assert.equal(await access(relay, wsId), "waiting");

  // Later uses leave the first time alone.
  const before = opened(relay)[0].opened_at;
  await me(relay);
  assert.equal(opened(relay)[0].opened_at, before);
});

test("the switch turns agents off and on, for owners only", async () => {
  const { relay, wsId } = await board();
  assert.equal((await settings(relay, { agentsMaySend: false })).status, 200);
  assert.equal(await access(relay, wsId), "off");
  // Using the switch shows the owner has read the notice.
  assert.deepEqual((await me(relay)).requests, { reviewer: true, agentsMaySend: false, notice: false, waiting: 0 });
  assert.equal((await settings(relay, { agentsMaySend: true })).status, 200);
  assert.equal(await access(relay, wsId), "on");

  await relay.devSignIn("kim@example.com", "Kim");
  await relay.joinWorkspace(wsId);
  const refused = await settings(relay, { agentsMaySend: false });
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { error: "Only owners can change this" });
  assert.equal(await access(relay, wsId), "on");
});

test("settings that aren't an object, or a switch that isn't true or false, are refused", async () => {
  const { relay, wsId } = await board();
  const answered = async (body: unknown) => {
    const res = await settings(relay, body);
    return [res.status, ((await res.json()) as any).error];
  };
  // The helper sends no body for a plain null, so this one is written out as null.
  for (const body of [{ toJSON: () => null }, 5, "off", [], undefined]) {
    assert.deepEqual(await answered(body), [400, "Invalid settings: send an object"], JSON.stringify(body));
  }
  for (const agentsMaySend of ["false", 0, null]) {
    assert.deepEqual(await answered({ agentsMaySend, closeNotice: true }), [400, "Invalid agentsMaySend: send true or false"], JSON.stringify(agentsMaySend));
  }
  // Nothing was stored: the notice is still open.
  assert.equal(await access(relay, wsId), "waiting");
});
