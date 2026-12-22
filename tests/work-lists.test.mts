import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

async function workspace() {
  const relay = startRelay();
  await relay.devSignIn();
  const project = (await (await relay.addProject()).json()) as { id: string };
  const add = async (title: string, status = "inbox") => {
    const res = await relay.api("work", { method: "POST", body: { projectId: project.id, type: "task", title, status } });
    return ((await res.json()) as { id: string }).id;
  };
  const get = async (path: string) => {
    const res = await relay.api(path);
    assert.equal(res.status, 200, path);
    return (await res.json()) as any;
  };
  return { relay, add, get };
}

test("a project with more than 100 items loads, with every item's handoff", async () => {
  const { relay, add, get } = await workspace();
  const ids: string[] = [];
  for (let n = 0; n < 101; n++) ids.push(await add(`Task ${n}`));
  for (const id of [ids[0], ids[100]]) {
    await relay.api(`work/${id}/claim`, { method: "POST", body: { machine: "laptop" } });
    await relay.api(`work/${id}/handoff`, { method: "POST", body: { summary: `Summary of ${id}`, nextAction: "Ship it" } });
  }
  const { items } = await get("projects/app");
  assert.equal(items.length, 101);
  for (const id of [ids[0], ids[100]]) {
    const item = items.find((entry: any) => entry.id === id);
    assert.equal(item.latestHandoff.summary, `Summary of ${id}`);
    assert.equal(item.lastSession.machine, "laptop");
  }
  assert.equal((await get("work")).length, 101);
});

test("home shows each item's handoff and what each open session is working on", async () => {
  const { relay, add, get } = await workspace();
  const done = await add("Invite by link");
  await relay.api(`work/${done}/claim`, { method: "POST", body: { machine: "laptop" } });
  await relay.api(`work/${done}/handoff`, { method: "POST", body: { summary: "Links work", nextAction: "Release it" } });
  await relay.api(`work/${done}`, { method: "PATCH", body: { status: "built" } });
  const open = await add("Retry webhooks");
  await relay.api(`work/${open}/claim`, { method: "POST", body: { machine: "desktop" } });

  const home = await get("home");
  assert.equal(home.needsYou[0].latestHandoff.summary, "Links work");
  assert.equal(home.active[0].lastSession.machine, "desktop");
  assert.equal(home.inFlight.length, 1);
  assert.deepEqual(home.inFlight[0].workItem, { title: "Retry webhooks", status: "active" });
});

test("Inbox says which ticket a follow-up came from", async () => {
  const { relay, add, get } = await workspace();
  const { token } = await relay.token();
  const origin = await add("Add sign-in", "active");
  const plain = await add("Write the docs");
  const made = await relay.call(token, "create_work", { project: "app", type: "task", title: "Fix the typecheck", followsId: origin });
  const followUp = made.data.id as string;
  const follows = { id: origin, title: "Add sign-in" };
  const check = async () => {
    for (const items of [await get("work?status=inbox"), (await get("home")).inbox]) {
      assert.deepEqual(items.find((item: any) => item.id === followUp).follows, follows);
      assert.equal(items.find((item: any) => item.id === plain).follows, null);
    }
    assert.deepEqual((await get(`work/${followUp}`)).item.follows, follows);
  };
  await check();
  assert.deepEqual((await get(`work/${origin}`)).followUps, [{ id: followUp, title: "Fix the typecheck", status: "inbox" }]);
  assert.equal((await get(`work/${origin}`)).item.follows, null);
  assert.deepEqual((await get(`work/${followUp}`)).followUps, []);

  await relay.api(`work/${origin}`, { method: "PATCH", body: { status: "dropped" } });
  await check();
});

test("a follow-up link never reaches into another workspace", async () => {
  const { relay, add, get } = await workspace();
  const ours = await add("Add sign-in", "active");
  const theirs = await add("Their secret plan");
  // The app can't make these links, so they go in through SQL.
  const move = relay.sqlite.prepare("UPDATE work_items SET workspace_id = 'ws_other', follows_id = ? WHERE id = ?");
  move.run(ours, theirs);
  assert.deepEqual((await get(`work/${ours}`)).followUps, []);
  const mine = await add("Fix the typecheck");
  relay.sqlite.prepare("UPDATE work_items SET follows_id = ? WHERE id = ?").run(theirs, mine);
  assert.equal((await get(`work/${mine}`)).item.follows, null);
  for (const items of [await get("work?status=inbox"), (await get("home")).inbox]) {
    assert.equal(items.find((item: any) => item.id === mine).follows, null);
  }
});
