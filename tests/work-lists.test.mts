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

test("an unchanged page answers 304 with no body", async () => {
  const { relay, add } = await workspace();
  const id = await add("Retry webhooks");
  for (const path of ["home", "projects/app", `work/${id}`]) {
    await relay.api(`work/${id}`, { method: "PATCH", body: { priority: "low" } });
    const ask = (tag: string) => relay.api(path, { headers: { "if-none-match": tag } });
    const first = await relay.api(path);
    assert.equal(first.status, 200, path);
    assert.equal(first.headers.get("cache-control"), "private, no-cache");
    const etag = first.headers.get("etag")!;
    assert.match(etag, /^"[0-9a-f]{64}"$/);

    // Compression on the way makes a tag weak, and a cache can hold more than one.
    for (const tag of [etag, `W/${etag}`, `"other", W/${etag}`, "*"]) {
      const same = await ask(tag);
      assert.equal(same.status, 304, `${path} ${tag}`);
      assert.equal(await same.text(), "");
      assert.equal(same.headers.get("etag"), etag);
      assert.equal(same.headers.get("cache-control"), "private, no-cache");
    }
    assert.equal((await ask('"other"')).status, 200);

    await relay.api(`work/${id}`, { method: "PATCH", body: { priority: "high" } });
    const changed = await ask(etag);
    assert.equal(changed.status, 200, path);
    assert.notEqual(changed.headers.get("etag"), etag);
    assert.match(await changed.text(), /"priority":"high"/);
  }
});

test("merges are looked for behind an unchanged page, and looking doesn't change it", async () => {
  const relay = startRelay();
  await relay.signIn();
  await relay.addProject();
  const { token } = await relay.token();
  const { data } = await relay.call(token, "create_work", { project: "app", type: "task", title: "Ticket", status: "active" });
  await relay.call(token, "leave_handoff", { id: data.id, summary: "Stopped", remaining: ["Docs"], gitBranch: "feature" });
  for (const path of ["home", "projects/app"]) {
    const etag = (await relay.api(path)).headers.get("etag")!;
    await relay.settled();
    relay.sqlite.exec("UPDATE projects SET merges_checked_at = NULL");
    relay.github.requests.length = 0;
    assert.equal((await relay.api(path, { headers: { "if-none-match": etag } })).status, 304, path);
    await relay.settled();
    assert.ok(relay.github.requests.length, path);
    assert.equal((await relay.api(path, { headers: { "if-none-match": etag } })).status, 304, path);
  }
});

test("a ticket comes with its project, without the merge check's own time", async () => {
  const { relay, add, get } = await workspace();
  const id = await add("Retry webhooks");
  await relay.api("projects/app", { method: "PATCH", body: { mergeReleases: "no" } });
  const { project } = await get(`work/${id}`);
  assert.equal(project.slug, "app");
  assert.equal(project.mergeReleases, "no");
  assert.equal("mergesCheckedAt" in project, false);
});

test("home lists the workspace's projects, and a new one changes its tag", async () => {
  const { relay, get } = await workspace();
  const etag = (await relay.api("home")).headers.get("etag")!;
  await relay.api("projects", { method: "POST", body: { name: "Site" } });
  assert.equal((await relay.api("home", { headers: { "if-none-match": etag } })).status, 200);
  relay.sqlite.exec("INSERT INTO projects (id, workspace_id, name, slug, created_at) VALUES ('theirs', 'ws_other', 'Theirs', 'theirs', 1)");
  const { projects } = await get("home");
  assert.deepEqual(projects.map((project: any) => project.name), ["App", "Site"]);
  assert.deepEqual(projects, (await get("me")).projects);
  assert.equal("mergesCheckedAt" in projects[0], false);
});
