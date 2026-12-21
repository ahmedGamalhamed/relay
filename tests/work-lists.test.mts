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
