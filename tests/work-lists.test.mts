import assert from "node:assert/strict";
import { test } from "node:test";
import { backlogOf, clock, closedIn, latestOf, moved, reasonWords, verdictWords, workPath } from "../apps/web/src/app/logic.ts";
import { checkWords, readProof } from "../apps/web/src/lib/proof.ts";
import { startRelay } from "./support/relay.mts";

const { handleApi } = await import("../apps/web/src/lib/api.ts");

async function workspace() {
  const relay = startRelay();
  await relay.devSignIn();
  const project = (await (await relay.addProject()).json()) as { id: string };
  const add = async (title: string, status = "inbox") => {
    const res = await relay.api("work", { method: "POST", body: { repoId: project.id, type: "task", title, status } });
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
  const { items } = await get("repos/app");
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
  assert.deepEqual(home.inFlight[0].workItem, { number: "LOC-2", title: "Retry webhooks", status: "active" });
});

const DAY = 24 * 60 * 60 * 1000;
const REPO = "https://github.com/acme/app.git";

/** A workspace with a token, and the plugin's reports to it. Each has its own time, as on a computer. */
async function reporting() {
  const base = await workspace();
  const { token } = await base.relay.token();
  let last = 0;
  const tick = () => (last = Math.max(Date.now(), last + 1));
  let runs = 0;
  const check = (over: Record<string, unknown> = {}) => ({
    toolUseId: `t${++runs}`, checkId: String(over.core ?? "pnpm test"), shown: over.core ?? "pnpm test", core: "pnpm test", subdir: "", kind: "test",
    full: true, whole: true, result: "passed", why: null, contentId: "content-1", listed: null, ranAt: tick(), ...over,
  });
  /** Marks commits as made in the folder just now, as the plugin does, unless they say otherwise. */
  const made = (commits: any[] = [], branch: unknown = "main", at = tick()) => commits.map((commit) => ({ made: { at, branch, wrote: at }, ...commit }));
  const state = ({ commits, ...over }: Record<string, any> = {}) => ({
    repo: REPO, branch: "main", commit: "a".repeat(40), files: [], uncommitted: [], unpushed: 0, contentId: "content-1", ...over,
    commits: made(commits, over.branch),
  });
  const send = async (over: Record<string, unknown> = {}, as = token) => {
    const res = await handleApi(
      new Request("https://relay.test/api/agent/report", {
        method: "POST",
        headers: { authorization: `Bearer ${as}`, "content-type": "application/json" },
        body: JSON.stringify({ v: "1.0.0", agent: "claude-code", session: "s1", folder: "f1", machine: "studio", sentAt: tick(), ...over }),
      }),
      "agent/report",
    );
    assert.equal(res.status, 200);
  };
  /** A task that the session has claimed. */
  const claim = async (title: string, session = "s1", contentId = "content-1") => {
    const work = await base.add(title);
    const { data } = await base.relay.call(token, "claim_work", { id: work, agent: "Claude Code" });
    await send({ session, claimed: { work, session: data.session }, state: state({ contentId }) });
    return work;
  };
  /** Marks a task built as an agent does, on this content. */
  const build = async (work: string, contentId = "content-1") => {
    await base.relay.call(token, "leave_handoff", { id: work, summary: "All tests pass", nextAction: "Release it" });
    await send({ before: work, state: state({ contentId }) });
    assert.equal((await base.relay.call(token, "mark_built", { id: work })).error, undefined);
  };
  return { ...base, token, check, state, send, claim, build };
}

test("a task's page has its verdict with the checks behind it, and who marked it built", async () => {
  const { relay, get, add, check, send, claim, build } = await reporting();
  const work = await claim("Add PDF export");
  await send({ checks: [check()] });
  await build(work);
  const { item } = await get(`work/${work}`);
  assert.equal(item.builtBy, null);
  const proof = readProof(item.proof)!;
  assert.equal(proof.verdict, "verified");
  assert.deepEqual(proof.checks.map(({ shown, result, ranOn }) => [shown, result, ranOn]), [["pnpm test", "passed", "current"]]);

  const byHand = await add("Fix a typo");
  await relay.api(`work/${byHand}`, { method: "PATCH", body: { status: "built" } });
  const marked = (await get(`work/${byHand}`)).item;
  assert.deepEqual([readProof(marked.proof)!.verdict, marked.builtBy], ["none", "Local developer"]);
});

test("lists have the verdict and who marked it, without the checks and the recorded facts", async () => {
  const { get, check, send, claim, build, relay } = await reporting();
  const good = await claim("Good");
  await send({ checks: [check()] });
  await build(good);
  const old = await claim("Old");
  await send({ checks: [check()] });
  await build(old, "content-2");
  relay.sqlite.prepare("UPDATE work_items SET built_by = 'Sam' WHERE id = ?").run(old);
  const lists = { project: (await get("repos/app")).items, home: (await get("home")).needsYou, work: await get("work"), search: await get("search?q=o") };
  for (const [name, items] of Object.entries(lists) as [string, any[]][]) {
    const row = (id: string) => items.find((item) => item.id === id);
    assert.deepEqual([row(good).proof, row(good).builtBy], ['{"verdict":"verified"}', null], name);
    assert.deepEqual([row(old).proof, row(old).builtBy], ['{"verdict":"unverified"}', "Sam"], name);
    assert.equal(row(good).latestHandoff.summary, "All tests pass", name);
    assert.ok(!("facts" in row(good).latestHandoff), name);
  }
  // The task's own page has the facts.
  assert.equal((await get(`work/${good}`)).latestHandoff.facts.branch, "main");
  assert.deepEqual(said(readProof((await get(`work/${old}`)).item.proof)!.checks), ["passed on older code"]);
});

test("a verdict that can't be read breaks no list and no page, and never counts as Verified", async () => {
  const { relay, add, get } = await workspace();
  const work = await add("Old export", "built");
  const broken = ["{", "[]", "null", "7", '"verified"', '{"verdict":"sure"}', '{"checks":[]}', null];
  for (const proof of broken) {
    relay.sqlite.prepare("UPDATE work_items SET proof = ? WHERE id = ?").run(proof, work);
    assert.equal((await get("repos/app")).items[0].proof, null, String(proof));
    assert.equal(readProof((await get(`work/${work}`)).item.proof), null, String(proof));
  }
  const partly = readProof('{"verdict":"unverified","checks":[null,{"shown":"pnpm test"},{"shown":"pnpm lint","result":"passed","ranAt":5},{"shown":"pnpm test","result":"passed","full":true,"ranOn":"current","ranAt":1e20},{"shown":"pnpm build","result":"passed","full":true,"ranOn":"here","ranAt":5}]}');
  assert.deepEqual(partly, {
    verdict: "unverified", reason: "", rerun: null,
    // What isn't known about a pass never makes it look like proof.
    checks: [
      { shown: "pnpm lint", subdir: "", result: "passed", full: false, ranOn: "unknown", ranAt: 5 },
      { shown: "pnpm test", subdir: "", result: "passed", full: true, ranOn: "current", ranAt: 0 }, // no such date
      { shown: "pnpm build", subdir: "", result: "passed", full: true, ranOn: "unknown", ranAt: 5 },
    ],
  });
});

test("an open task's page lists its checks without a verdict", async () => {
  const { relay, get, add, check, state, send, claim, build } = await reporting();
  assert.deepEqual((await get(`work/${await add("Not started")}`)).checks, []);
  const work = await claim("Search");
  await send({ checks: [check(), check({ core: "pnpm lint", result: "failed" })], state: state() });
  const shown = async () => {
    const { item, checks } = await get(`work/${work}`);
    assert.equal(item.proof, null);
    return checks.map((row: any) => [row.shown, row.result, row.ranOn]);
  };
  assert.deepEqual(await shown(), [["pnpm lint", "failed", "current"], ["pnpm test", "passed", "current"]]);
  await send({ state: state({ contentId: "content-2" }) });
  assert.deepEqual(await shown(), [["pnpm lint", "failed", "older"], ["pnpm test", "passed", "older"]]);

  // The session moves on, so only the handoff written for it still knows that these ran on older code. A later one doesn't.
  await claim("Something else", "s1", "content-2");
  await relay.api(`work/${work}/handoff`, { method: "POST", body: { summary: "Looked at it" } });
  await send({ state: state({ contentId: "content-1" }) });
  assert.deepEqual(await shown(), [["pnpm lint", "failed", "older"], ["pnpm test", "passed", "older"]]);

  // Built, the verdict has them.
  const built = await claim("Built");
  await send({ checks: [check()] });
  await build(built);
  assert.deepEqual((await get(`work/${built}`)).checks, []);
});

const NOT_KNOWN = "passed, but it isn't known on which code";
const said = (checks: any[]) => checks.map((entry) => checkWords(entry));

test("no screen shows a pass that can't count as a plain pass", async () => {
  const { relay, token, get, check, state, send, claim, build } = await reporting();
  const cases = [
    { over: { contentId: null }, words: NOT_KNOWN, reason: "Couldn't confirm which code was tested." },
    { over: { contentId: null, why: "elsewhere" }, words: "passed in another folder", reason: "pnpm test passed in another worktree or an ignored folder, so it says nothing about the code here." },
  ];
  for (const { over, words, reason } of cases) {
    const work = await claim(words);
    await send({ checks: [check(over)], state: state() });
    assert.deepEqual(said((await get(`work/${work}`)).checks), [words], "checks so far");
    await build(work);
    const { item, latestHandoff } = await get(`work/${work}`);
    const proof = readProof(item.proof)!;
    assert.deepEqual([proof.verdict, proof.reason, ...said(proof.checks)], ["unverified", reason, words]);
    assert.deepEqual(said(latestHandoff.facts.checks), [words], "handoff");
    await send({ session: words, machine: words, checks: [check(over)], state: state() });
    assert.deepEqual(said((await get("repos/app")).untracked.find((row: any) => row.machine === words).checks), [words], "without a task");
  }

  // The check passed, then a file was edited, and what the folder holds now couldn't be read.
  const edited = state({ contentId: null, uncommitted: ["edited.ts"] });
  const work = await claim("Edited since");
  await send({ checks: [check()], state: state() });
  assert.deepEqual(said((await get(`work/${work}`)).checks), ["passed"]);
  await send({ state: edited });
  assert.deepEqual(said((await get(`work/${work}`)).checks), [NOT_KNOWN]);
  await relay.call(token, "leave_handoff", { id: work, summary: "Edited" });
  assert.deepEqual(said((await get(`work/${work}`)).latestHandoff.facts.checks), [NOT_KNOWN]);
  await send({ session: "edited", machine: "edited", checks: [check()], state: state() });
  await send({ session: "edited", machine: "edited", state: edited });
  assert.deepEqual(said((await get("repos/app")).untracked.find((row: any) => row.machine === "edited").checks), [NOT_KNOWN]);

  // Git never answered.
  const silent = await claim("Silent", "silent");
  relay.sqlite.prepare("UPDATE agent_runs SET state = NULL").run();
  await send({ session: "silent", checks: [check()] });
  assert.deepEqual(said((await get(`work/${silent}`)).checks), [NOT_KNOWN]);
  assert.deepEqual(said((await get("repos/app")).untracked.find((row: any) => row.machine === "edited").checks), [NOT_KNOWN]);
});

test("the checks so far never claim more than the verdict that a person's click gives right after", async () => {
  const { relay, token, get, check, state, send, claim } = await reporting();
  const passed = (session: string, over = {}) => send({ session, checks: [check(over)], state: state() });
  const handOff = (work: string) => relay.call(token, "leave_handoff", { id: work, summary: "Search works" });
  const again = async (work: string, agent: string) => {
    const { data, error } = await relay.call(token, "claim_work", { id: work, agent });
    assert.equal(error, undefined);
    return data.session as string;
  };
  const edited = state({ contentId: "content-2", uncommitted: ["z.ts"] });
  const lint = (over = {}) => check({ core: "pnpm lint", kind: "lint", ...over });
  const cases: Record<string, { words: string; reason: string; make: (session: string) => Promise<string> }> = {
    "nothing changed": {
      words: "passed", reason: "Checks passed on the current code.",
      make: async (session) => {
        const work = await claim("Search", session);
        await passed(session);
        return work;
      },
    },
    "handed off": {
      words: "passed", reason: "Checks passed on the current code.",
      make: async (session) => {
        const work = await claim("Search", session);
        await passed(session);
        await handOff(work);
        return work;
      },
    },
    "edited since": {
      words: "passed on older code", reason: "Code changed after the last passing check.",
      make: async (session) => {
        const work = await claim("Search", session);
        await passed(session);
        await send({ session, state: edited });
        return work;
      },
    },
    "edited, then tested, and perhaps edited again, before the turn ends": {
      words: NOT_KNOWN, reason: "Code changed after the last passing check.",
      make: async (session) => {
        const work = await claim("Search", session);
        await send({ session, checks: [check({ contentId: "content-2" })] });
        return work;
      },
    },
    "tested, edited, then linted, before the turn ends": {
      words: "passed,passed on older code", reason: "Code changed after the last passing check.",
      make: async (session) => {
        const work = await claim("Search", session);
        await passed(session);
        await send({ session, checks: [lint({ contentId: "content-2" })] });
        return work;
      },
    },
    "tested, then the code changed while a check ran": {
      words: `result unknown,${NOT_KNOWN}`, reason: "Couldn't confirm what the code looks like now.",
      make: async (session) => {
        const work = await claim("Search", session);
        await passed(session);
        await send({ session, checks: [lint({ result: "unknown", why: "changed", contentId: null })] });
        return work;
      },
    },
    "tested, then a check in another folder, and one on nobody knows what": {
      words: `${NOT_KNOWN},passed in another folder,passed`, reason: "Checks passed on the current code.",
      make: async (session) => {
        const work = await claim("Search", session);
        await passed(session);
        await send({ session, checks: [lint({ why: "elsewhere", contentId: null })] });
        await send({ session, checks: [lint({ core: "pnpm typecheck", contentId: null })] });
        return work;
      },
    },
    "tested, edited, linted and undone, once the turn is over": {
      words: "passed on older code,passed", reason: "Checks passed on the current code.",
      make: async (session) => {
        const work = await claim("Search", session);
        await passed(session);
        await send({ session, checks: [lint({ contentId: "content-2" })] });
        await send({ session, state: state() });
        return work;
      },
    },
    "tested, then a helper linted in a worktree of its own, before the turn ends": {
      words: "passed,passed on older code", reason: "Code changed after the last passing check.",
      make: async (session) => {
        const work = await claim("Search", session);
        await passed(session);
        await send({ session, agentId: "helper", folder: "f2", checks: [lint({ contentId: "content-9" })] });
        return work;
      },
    },
    "never tested here, but a helper's tests passed in a worktree of its own": {
      words: NOT_KNOWN, reason: "Code changed after the last passing check.",
      make: async (session) => {
        const work = await claim("Search", session);
        await send({ session, agentId: "helper", folder: "f2", checks: [check({ contentId: "content-9" })] });
        return work;
      },
    },
    "the session went on to another task after a handoff": {
      words: NOT_KNOWN, reason: "Couldn't confirm what the code looks like now.",
      make: async (session) => {
        const work = await claim("Search", session);
        await passed(session);
        await handOff(work);
        await claim("Next", session);
        await send({ session, state: edited });
        return work;
      },
    },
    "the session went on to another task without a handoff": {
      words: NOT_KNOWN, reason: "Couldn't confirm what the code looks like now.",
      make: async (session) => {
        const work = await claim("Search", session);
        await passed(session);
        await claim("Next", session);
        await send({ session, state: edited });
        return work;
      },
    },
    "an agent without the plugin has the task": {
      words: NOT_KNOWN, reason: "Couldn't confirm what the code looks like now.",
      make: async (session) => {
        const work = await claim("Search", session);
        await passed(session);
        await handOff(work);
        await again(work, "Codex");
        return work;
      },
    },
    "another computer took over, and the first session reports again": {
      words: "passed on older code", reason: "Code changed after the last passing check.",
      make: async (session) => {
        const work = await claim("Search", session);
        await passed(session);
        await handOff(work);
        await new Promise((done) => setTimeout(done, 20));
        const theirs = await again(work, "Claude Code");
        await send({ session: `${session}-2`, folder: "f2", machine: "laptop", claimed: { work, session: theirs }, state: state({ contentId: "content-9" }) });
        await new Promise((done) => setTimeout(done, 20));
        await send({ session, state: state() });
        return work;
      },
    },
  };
  const wrong: string[] = [];
  for (const [name, { words, reason, make }] of Object.entries(cases)) {
    const work = await make(name);
    const { checks } = await get(`work/${work}`);
    await relay.api(`work/${work}`, { method: "PATCH", body: { status: "built" } });
    const proof = readProof((await get(`work/${work}`)).item.proof)!;
    assert.equal(proof.reason, reason, name);
    if (said(checks).join() !== words) wrong.push(`${name}: ${said(checks)}`);
    checks.forEach((entry: any, i: number) => {
      assert.equal(proof.checks[i].shown, entry.shown);
      if (entry.ranOn === "current" && proof.checks[i].ranOn !== "current") wrong.push(`${name}: current here, ${proof.checks[i].ranOn} in the verdict`);
    });
  }
  assert.deepEqual(wrong, []);
});

test("a verdict whose latest facts didn't arrive shows no plain pass", async () => {
  const { relay, token, get, check, state, send, claim } = await reporting();
  const work = await claim("Late");
  await send({ checks: [check()], state: state() });
  await relay.call(token, "leave_handoff", { id: work, summary: "Done" });
  assert.equal((await relay.call(token, "mark_built", { id: work })).error, undefined);
  const proof = readProof((await get(`work/${work}`)).item.proof)!;
  assert.deepEqual([proof.reason, ...said(proof.checks)], ["The latest facts didn't arrive.", NOT_KNOWN]);
});

test("a moved card keeps its verdict only where the server does", async () => {
  const { relay, get, check, state, send, claim, build } = await reporting();
  const work = await claim("Search");
  await send({ checks: [check()] });
  await build(work);
  const card = async () => (await get("repos/app")).items.find((item: any) => item.id === work);
  const move = async (status: string) => {
    const shown = verdictWords(moved(await card(), status));
    await relay.api(`work/${work}`, { method: "PATCH", body: { status } });
    return [shown, verdictWords(await card())];
  };
  assert.deepEqual(await move("released"), ["Verified", "Verified"]);
  // The code has changed since, and going back to built judges the task again.
  await send({ state: state({ contentId: "content-2" }) });
  assert.deepEqual(await move("built"), [null, "Unverified"]);
  assert.deepEqual(await move("next"), [null, null]);
  assert.deepEqual(await move("released"), [null, "Unverified"]);
});

test("a project has its settings and its sessions without a task, newest first", async () => {
  const { relay, token, get, add, check, state, send, claim } = await reporting();
  assert.deepEqual((await get("repos/app")).untracked, []);
  await relay.api("repos/app", { method: "PATCH", body: { requiredChecks: ["pnpm test"], requireProof: true } });
  const commit = { id: "b".repeat(40), subject: "Try a cache" };
  await send({ session: "older", state: state({ branch: "try-cache", commit: commit.id, commits: [commit], files: ["a.ts"], uncommitted: ["b.ts", "c.ts"], unpushed: 1 }), checks: [check({ result: "failed" })], stopped: "ended" });
  await send({ session: "newer", machine: "laptop", state: state({ uncommitted: ["d.ts"] }) });
  await claim("Search", "with-task");
  await send({ session: "with-task", checks: [check()] });
  // A session whose subagent has a task isn't without one.
  await send({ session: "main", state: state({ uncommitted: ["d.ts"] }) });
  const helped = await add("Helped");
  const { data } = await relay.call(token, "claim_work", { id: helped, agent: "Claude Code" });
  await send({ session: "main", agentId: "sub", claimed: { work: helped, session: data.session }, state: state() });
  relay.sqlite.prepare("UPDATE agent_runs SET last_seen_at = last_seen_at - 60000 WHERE agent_session_id = 'older'").run();

  const { repo, untracked } = await get("repos/app");
  assert.deepEqual([repo.requiredChecks, repo.requireProof], [["pnpm test"], true]);
  assert.deepEqual(untracked.map((row: any) => row.machine), ["laptop", "studio"]);
  const { id, lastSeenAt, checks, ...row } = untracked[1];
  assert.deepEqual(row, { agent: "claude-code", machine: "studio", stopped: "ended", branch: "try-cache", commits: 1, uncommitted: 2, unpushed: 1, shared: true });
  assert.deepEqual(checks.map((entry: any) => [entry.shown, entry.result]), [["pnpm test", "failed"]]);
});

test("a session without a task is listed once it has a commit, an uncommitted file or a check", async () => {
  const { get, check, state, send } = await reporting();
  const commit = { id: "b".repeat(40), subject: "Try a cache" };
  await send({ session: "check", machine: "check", state: state(), checks: [check({ result: "unknown" })] });
  await send({ session: "file", machine: "file", state: state({ uncommitted: ["a.ts"] }) });
  await send({ session: "commit", machine: "commit", state: state({ commits: [commit], files: ["a.ts"] }) });
  // Newer than those, and more than the list holds.
  for (let n = 0; n < 21; n++) await send({ session: `asked-${n}`, machine: "asked", state: state() });
  const seen = async () => (await get("repos/app")).untracked.map((row: any) => row.machine).sort();
  assert.deepEqual(await seen(), ["check", "commit", "file"]);
  await send({ session: "asked-0", machine: "asked", state: state({ uncommitted: ["a.ts"] }) });
  assert.deepEqual(await seen(), ["asked", "check", "commit", "file"]);
  // Its only change is undone, so nothing is left to follow.
  await send({ session: "asked-0", machine: "asked", state: state() });
  assert.deepEqual(await seen(), ["check", "commit", "file"]);
});

test("sessions without a task: only the last 30 days, at most 20, and one that never reported git", async () => {
  const { relay, get, check, send } = await reporting();
  for (let n = 0; n < 22; n++) await send({ session: `s${n}`, machine: `computer-${n}`, checks: [check()] });
  relay.sqlite.prepare("UPDATE agent_runs SET project_id = (SELECT id FROM projects), last_seen_at = ? - CAST(substr(agent_session_id, 2) AS INTEGER) * 1000").run(Date.now());
  const seen = async () => (await get("repos/app")).untracked.map((row: any) => row.machine);
  assert.deepEqual(await seen(), Array.from({ length: 20 }, (_, n) => `computer-${n}`));
  const [row] = (await get("repos/app")).untracked;
  assert.deepEqual([row.branch, row.commits, row.uncommitted, row.checks.length], [null, 0, 0, 1]);
  relay.sqlite.prepare("UPDATE agent_runs SET last_seen_at = ? WHERE agent_session_id = 's0'").run(Date.now() - 30 * DAY - 1000);
  relay.sqlite.prepare("UPDATE agent_runs SET last_seen_at = ? WHERE agent_session_id = 's1'").run(Date.now() - 30 * DAY + 60_000);
  assert.ok(!(await seen()).includes("computer-0"));
  relay.sqlite.prepare("DELETE FROM agent_runs WHERE agent_session_id NOT IN ('s0', 's1')").run();
  assert.deepEqual(await seen(), ["computer-1"]);
});

test("sessions without a task stay in their project and workspace", async () => {
  const { relay, get, state, send } = await reporting();
  await relay.api("repos", { method: "POST", body: { name: "Site", repoUrl: "https://github.com/acme/site" } });
  await send({ session: "app", machine: "sams-studio", state: state({ uncommitted: ["a.ts"] }) });
  assert.equal((await get("repos/app")).untracked.length, 1);
  assert.deepEqual((await get("repos/site")).untracked, []);

  // Someone else, with a project of the same name and repo.
  await relay.devSignIn("other@example.com", "Other");
  await relay.addProject();
  assert.deepEqual((await get("repos/app")).untracked, []);
  // Not even a run that names this project counts when it is of another workspace.
  const { repo } = await get("repos/app");
  relay.sqlite.prepare("UPDATE agent_runs SET project_id = ?").run(repo.id);
  assert.deepEqual((await get("repos/app")).untracked, []);
});

test("a project's page asks D1 no more often when it has more tasks and sessions", async () => {
  const { relay, get, add, state, send } = await reporting();
  const trips = async () => {
    const before = relay.trips();
    await get("repos/app");
    return relay.trips() - before;
  };
  await add("One", "built");
  await send({ session: "one", state: state({ uncommitted: ["a.ts"] }) });
  const few = await trips();
  for (let n = 0; n < 10; n++) {
    await add(`Task ${n}`, "built");
    await send({ session: `more-${n}`, state: state({ uncommitted: ["a.ts"] }) });
  }
  assert.equal(await trips(), few);
  assert.equal((await get("repos/app")).untracked.length, 11);
});

test("a time has its day unless that is today", () => {
  const at = new Date(2026, 11, 22, 14, 2).getTime();
  assert.equal(clock(at, at + 60_000, "en-GB"), "14:02");
  assert.equal(clock(at, at + DAY, "en-GB"), "22 Dec, 14:02");
  assert.equal(clock(at, new Date(2027, 11, 22, 15).getTime(), "en-GB"), "22 Dec 2026, 14:02");
});

test("only a built or released task has a label, and one without a readable verdict says No proof recorded", () => {
  const verified = '{"verdict":"verified"}';
  assert.equal(verdictWords({ status: "built", proof: verified }), "Verified");
  assert.equal(verdictWords({ status: "released", proof: '{"verdict":"unverified"}' }), "Unverified");
  for (const proof of [null, "{", '{"verdict":"none"}']) assert.equal(verdictWords({ status: "built", proof }), "No proof recorded");
  for (const status of ["inbox", "next", "active", "blocked", "dropped"]) assert.equal(verdictWords({ status, proof: verified }), null, status);
  // While a move is being saved.
  assert.equal(verdictWords({ status: "built", proof: undefined }), null);
});

test("a verified task's reason stays true after the code moves on, and an unverified one's is the server's", async () => {
  const { get, check, send, claim, build } = await reporting();
  const reason = async (work: string) => reasonWords(readProof((await get(`work/${work}`)).item.proof)!);
  const good = await claim("Good");
  await send({ checks: [check()] });
  await build(good);
  assert.equal(await reason(good), "Checks passed on the code as it was when this was marked built.");
  const old = await claim("Old");
  await send({ checks: [check()] });
  await build(old, "content-2");
  assert.equal(await reason(old), "Code changed after the last passing check.");
});

test("Inbox says which ticket a follow-up came from", async () => {
  const { relay, add, get } = await workspace();
  const { token } = await relay.token();
  const origin = await add("Add sign-in", "active");
  const plain = await add("Write the docs");
  const made = await relay.call(token, "create_work", { project: "app", type: "task", title: "Fix the typecheck", followsId: origin });
  const followUp = made.data.id as string;
  const follows = { id: origin, number: "LOC-1", title: "Add sign-in" };
  const check = async () => {
    for (const items of [await get("work?status=inbox"), (await get("home")).inbox]) {
      assert.deepEqual(items.find((item: any) => item.id === followUp).follows, follows);
      assert.equal(items.find((item: any) => item.id === plain).follows, null);
    }
    assert.deepEqual((await get(`work/${followUp}`)).item.follows, follows);
  };
  await check();
  assert.deepEqual((await get(`work/${origin}`)).followUps, [{ id: followUp, number: "LOC-3", title: "Fix the typecheck", status: "inbox" }]);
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
  for (const path of ["home", "repos/app", `work/${id}`]) {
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
  for (const path of ["home", "repos/app"]) {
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
  await relay.api("repos/app", { method: "PATCH", body: { mergeReleases: "no" } });
  const { repo } = await get(`work/${id}`);
  assert.equal(repo.slug, "app");
  assert.equal(repo.mergeReleases, "no");
  assert.equal("mergesCheckedAt" in repo, false);
});

test("home lists the workspace's projects, and a new one changes its tag", async () => {
  const { relay, get } = await workspace();
  const etag = (await relay.api("home")).headers.get("etag")!;
  await relay.api("repos", { method: "POST", body: { name: "Site" } });
  assert.equal((await relay.api("home", { headers: { "if-none-match": etag } })).status, 200);
  relay.sqlite.exec("INSERT INTO projects (id, workspace_id, name, slug, created_at) VALUES ('theirs', 'ws_other', 'Theirs', 'theirs', 1)");
  const { repos } = await get("home");
  assert.deepEqual(repos.map((repo: any) => repo.name), ["App", "Site"]);
  assert.deepEqual(repos, (await get("me")).repos);
  assert.equal("mergesCheckedAt" in repos[0], false);
});

test("home, get_now and open_project count Backlog and list none of it", async () => {
  const { relay, add, get } = await workspace();
  const { token } = await relay.token();
  const tool = async (name: string, args = {}) => (await relay.call(token, name, args)).data;
  const next = await add("Search", "next");
  assert.equal((await get("home")).backlog, 0);
  assert.equal("backlog" in (await tool("get_now")), false);
  assert.equal("backlog" in (await tool("open_project", { project: "app" })), false);

  for (const title of ["Dark mode", "Import from Trello"]) await add(title, "backlog");
  const site = (await (await relay.api("repos", { method: "POST", body: { name: "Site" } })).json()) as { id: string };
  await relay.api("work", { method: "POST", body: { repoId: site.id, type: "idea", title: "New logo" } });
  const app = (await get("repos/app")).repo.id;

  const home = await get("home");
  assert.equal(home.backlog, 3);
  assert.deepEqual(home.backlogByRepo, { [app]: 2, [site.id]: 1 });
  const now = await tool("get_now");
  assert.equal(now.backlog, 3);
  const opened = await tool("open_project", { project: "app" });
  assert.equal(opened.backlog, 2);
  assert.deepEqual(opened.work.map((item: any) => item.id), [next]);
  assert.doesNotMatch(JSON.stringify([home, now, opened]), /Dark mode|Trello|New logo/);
});

test("a project page has its open tickets, the 50 latest released ones, and says how many there are", async () => {
  const { relay, add, get } = await workspace();
  const open = [];
  for (const status of ["next", "inbox", "backlog", "built", "active", "blocked"]) open.push(await add(status, status));
  const released: string[] = [];
  for (let n = 0; n < 60; n++) released.push(await add(`Released ${n}`, "released"));
  released.forEach((id, n) => relay.sqlite.prepare("UPDATE work_items SET updated_at = ? WHERE id = ?").run(n, id));
  const dropped = await add("Dropped", "dropped");
  const { items, closed } = await get("repos/app");
  const ids = (status: string) => items.filter((item: any) => item.status === status).map((item: any) => item.id);
  assert.equal(items.filter((item: any) => item.status === "released").length, 50);
  assert.equal(closed.released, 60);
  assert.deepEqual(ids("released"), released.slice(10).reverse());
  assert.deepEqual([ids("dropped"), closed.dropped], [[dropped], 1]);
  // The open ones in the order they were added.
  assert.deepEqual(items.slice(0, 6).map((item: any) => item.id), open);
  assert.equal(items.length, 57);
});

test("home, get_now, open_project and list_work without a status ask only for open tickets", async () => {
  const { relay, add, get } = await workspace();
  const { token } = await relay.token();
  for (const status of ["active", "backlog", "built", "released", "dropped"]) await add(status, status);
  const from = relay.sql().length;
  for (const path of ["home", "repos/app", "work", "work?type=task", "search?q=", "search?q=active"]) await get(path);
  for (const [name, args] of [["get_now", {}], ["open_project", { project: "app" }], ["list_work", {}], ["list_work", { project: "app", type: "task", query: "active" }]] as const) {
    assert.equal((await relay.call(token, name, args)).error, undefined);
  }
  // The search for merges that Home and a project's page start.
  await relay.settled();
  const ticketQueries = relay.sql().slice(from).filter((query) => /from "work_items"/.test(query) && !/"work_items"\."id" (in|=)/.test(query));
  assert.ok(ticketQueries.length >= 10);
  for (const query of ticketQueries) {
    assert.match(query, /"status" (in|not in|=)/);
    // D1 counts the rows it goes through, so the status has to be looked up too, not only compared.
    const plan = relay.sqlite.prepare(`EXPLAIN QUERY PLAN ${query}`).all().map((row) => row.detail).join("\n");
    assert.match(plan, /INDEX \w+ \([^)]*status=\?/, `${query}\n${plan}`);
  }
});

test("a query for one project's tickets looks them up by project, not among the whole workspace's", async () => {
  const { relay, add, get } = await workspace();
  const { token } = await relay.token();
  const site = (await (await relay.api("repos", { method: "POST", body: { name: "Site" } })).json()) as { id: string };
  const app = (await get("me")).repos.find((repo: any) => repo.slug === "app").id;
  const active = await add("Search", "active");
  for (const status of ["backlog", "built", "released", "dropped"]) {
    await add(status, status);
    await relay.api("work", { method: "POST", body: { repoId: site.id, type: "task", title: status, status } });
  }
  const plansOf = async (ask: () => Promise<unknown>) => {
    const from = relay.sql().length;
    await ask();
    // The search for merges that a project's page starts.
    await relay.settled();
    return relay
      .sql()
      .slice(from)
      .filter((query) => /"work_items"\."project_id" (=|in) \(?\?/.test(query))
      .map((query) => ({ query, plan: relay.sqlite.prepare(`EXPLAIN QUERY PLAN ${query}`).all().map((row) => String(row.detail)) }));
  };
  const call = (name: string, args: object) => async () => assert.equal((await relay.call(token, name, args)).error, undefined);
  // Each with the least number of queries that have a project to look up.
  const asks: Array<[string, number, () => Promise<unknown>]> = [
    // Open, released, dropped, how many are closed, and the merge check's tickets and handoffs.
    ["a project's page", 6, () => get("repos/app")],
    ["a filtered list", 1, () => get(`work?repoId=${app}&status=released`)],
    ["open_project", 2, call("open_project", { project: "app" })],
    ["list_work", 1, call("list_work", { project: "app" })],
    ["a follow-up", 1, call("create_work", { project: "app", type: "task", title: "Later", followsId: active })],
    // Open work, the latest handoff, and how many wait.
    ["the brief", 3, async () => {
      const body = { v: "1.0.0", agent: "claude-code", session: "s1", folder: "f1", machine: "studio", sentAt: Date.now(), source: "startup", repo: "https://github.com/acme/app.git" };
      const res = await relay.api("agent/start", { method: "POST", headers: { authorization: `Bearer ${token}` }, body });
      assert.equal(((await res.json()) as any).project, "app");
    }],
  ];
  for (const [name, least, ask] of asks) {
    const plans = await plansOf(ask);
    assert.ok(plans.length >= least, `${name}: ${plans.length}`);
    for (const { query, plan } of plans) {
      const lookups = plan.filter((step) => /work_items/.test(step));
      assert.ok(lookups.some((step) => /\(project_id=\?/.test(step)), `${name}\n${query}\n${plan.join("\n")}`);
      assert.deepEqual(lookups.filter((step) => /\(workspace_id=\?|^SCAN/.test(step)), [], `${name}\n${query}`);
    }
  }
});

test("a query for one team's tickets looks them up by team, and never reads finished ones", async () => {
  const { relay, add } = await workspace();
  const { token } = await relay.token();
  await relay.api("teams", { method: "POST", body: { name: "Design" } });
  for (const status of ["next", "released", "dropped"]) {
    await add(status, status);
    await relay.api("work", { method: "POST", body: { team: "DES", type: "task", title: status, status } });
  }
  for (const [name, args] of [["list_work", { team: "DES" }], ["open_project", { project: "app" }]] as const) {
    const from = relay.sql().length;
    assert.equal((await relay.call(token, name, args)).error, undefined);
    const queries = relay.sql().slice(from).filter((query) => /"work_items"\."team_id" = \?/.test(query));
    assert.equal(queries.length, 1, name);
    const plan = relay.sqlite.prepare(`EXPLAIN QUERY PLAN ${queries[0]}`).all().map((row) => String(row.detail));
    const lookups = plan.filter((step) => /work_items/.test(step));
    assert.ok(lookups.length && lookups.every((step) => /idx_work_team \(team_id=\? AND status=\?\)/.test(step)), `${name}\n${plan.join("\n")}`);
  }
});

test("a new ticket and a new member never go through every workspace's teams", async () => {
  const { relay, add } = await workspace();
  const { token } = await relay.token();
  await relay.devSignIn("other@example.com", "Local other");
  const theirs = ((await (await relay.api("me")).json()) as any).workspace.id;
  relay.sqlite.prepare("INSERT INTO invites (id, workspace_id, email, token, created_at) VALUES ('inv_1', ?, 'dev@relay.local', 'abc', 1)").run(theirs);
  await relay.devSignIn();
  const asks: Array<[string, () => Promise<unknown>]> = [
    ["create_work", async () => assert.equal((await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" })).error, undefined)],
    ["the app's create", async () => assert.ok(await add("Dark mode"))],
    ["accepting an invitation", async () => assert.equal((await relay.api("invites/abc/accept", { method: "POST" })).status, 200)],
  ];
  for (const [name, ask] of asks) {
    const from = relay.sql().length;
    await ask();
    const queries = relay.sql().slice(from).filter((query) => /\b(teams|team_keys|team_members|board_columns|former_numbers)\b/.test(query));
    assert.ok(queries.some((query) => /\bteam_keys\b/.test(query)), name);
    for (const query of queries) {
      const plan = relay.sqlite.prepare(`EXPLAIN QUERY PLAN ${query}`).all().map((row) => String(row.detail));
      assert.deepEqual(plan.filter((step) => /^SCAN/.test(step)), [], `${name}\n${query}\n${plan.join("\n")}`);
    }
  }
});

test("another workspace's project id lists nothing", async () => {
  const { relay, add, get } = await workspace();
  await add("Search", "next");
  const path = `work?repoId=${(await get("me")).repos[0].id}`;
  assert.equal((await get(path)).length, 1);
  await relay.devSignIn("other@example.com", "Local other");
  assert.deepEqual(await get(path), []);
});

test("lists and text search leave finished tickets out, unless their status is asked for", async () => {
  const { relay, add, get } = await workspace();
  const { token } = await relay.token();
  const later = await add("Export later", "backlog");
  const done = await add("Export done", "released");
  const ids = (items: any[]) => items.map((item) => item.id);
  assert.deepEqual(ids(await get("work")), [later]);
  assert.deepEqual(ids(await get("work?q=export")), [later]);
  assert.deepEqual(ids(await get("work?status=released")), [done]);
  assert.deepEqual(ids(await get("search?q=export")), [later]);
  assert.deepEqual(ids(await get("search?q=")), [later]);
  // Every word counts, in any order.
  assert.deepEqual(ids(await get("search?q=later%20export")), [later]);
  const list = async (args = {}) => ids((await relay.call(token, "list_work", args)).data.work);
  assert.deepEqual([await list(), await list({ status: "released" }), await list({ type: "issue" })], [[later], [done], []]);
});

test("people read inbox as Triage in a ticket's activity, and find it by that word", async () => {
  const { relay, add, get } = await workspace();
  const id = await add("Search", "next");
  await relay.api(`work/${id}`, { method: "PATCH", body: { status: "inbox" } });
  assert.equal((await get(`work/${id}`)).activity[0].body, "Moved to triage");
  assert.deepEqual((await get("search?q=triage")).map((item: any) => item.id), [id]);
});

test("a number typed in search finds its ticket first", async () => {
  const { relay, add, get } = await workspace();
  const first = await add("Search", "released");
  const names = await add("Finish what LOC-1 began", "next");
  const found = async (query: string) => (await get(`search?q=${encodeURIComponent(query)}`)).map((item: any) => item.id);
  for (const query of ["LOC-1", "loc-1", " LOC-1 "]) assert.deepEqual(await found(query), [first, names], query);
  assert.deepEqual(await found("LOC-2"), [names]);
  assert.deepEqual(await found("LOC-9"), []);

  await relay.devSignIn("other@example.com", "Local other");
  assert.deepEqual(await found("LOC-1"), []);
});

test("an open session has its ticket's number, also when that ticket is finished", async () => {
  const { relay, add, get } = await workspace();
  const { token } = await relay.token();
  const id = await add("Search", "released");
  await relay.api(`work/${id}/claim`, { method: "POST", body: { machine: "laptop" } });
  await relay.api(`work/${id}`, { method: "PATCH", body: { status: "released" } });
  const [session] = (await get("home")).inFlight;
  assert.deepEqual([session.workItemId, session.workItem], [id, { number: "LOC-1", title: "Search", status: "released" }]);
  const expected = [{ workItemId: id, number: "LOC-1", actorName: "Local developer", machine: "laptop" }];
  assert.deepEqual((await relay.call(token, "get_now")).data.inFlight, expected);
  assert.deepEqual((await relay.call(token, "open_project", { project: "app" })).data.inFlight, expected);
});

test("a ticket without a number is linked by its id", () => {
  assert.equal(workPath({ id: "wrk_1", number: "ENG-42" }), "/app/work/ENG-42");
  assert.equal(workPath({ id: "wrk_1", number: null }), "/app/work/wrk_1");
});

test("the screens can show a reply from before Backlog and the counts, which an old Worker sends during a deploy", async () => {
  const { add, get } = await workspace();
  for (const status of ["backlog", "backlog", "released"]) await add(status, status);
  const home = await get("home");
  const page = await get("repos/app");
  assert.deepEqual(backlogOf(home)?.map(({ repo, many }) => [repo.name, many]), [["App", 2]]);
  assert.deepEqual([closedIn(page, "released"), closedIn(page, "dropped"), closedIn(page, "next")], [1, 0, 0]);
  const { backlog, backlogByRepo, ...oldHome } = home;
  const { closed, ...oldPage } = page;
  assert.equal(backlogOf(oldHome), null);
  assert.equal(closedIn(oldPage, "released"), 0);
  assert.equal(workPath({ id: "wrk_1" }), "/app/work/wrk_1");
});

test("a list says when it has only the latest finished tickets", () => {
  assert.equal(latestOf({ shown: 50, loaded: 50, all: 60 }), "the latest 50 of 60");
  // With a filter on, older ones can match too.
  assert.equal(latestOf({ shown: 3, loaded: 50, all: 60 }), "from the latest 50 of 60");
  assert.equal(latestOf({ shown: 50, loaded: 50, all: 50 }), null);
  // A card that was just moved here isn't counted yet.
  assert.equal(latestOf({ shown: 8, loaded: 8, all: 7 }), null);
});
