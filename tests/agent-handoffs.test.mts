import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

const { handleApi } = await import("../apps/web/src/lib/api.ts");
const { getDb } = await import("../apps/web/src/db/index.ts");
const { factsForWork } = await import("../apps/web/src/lib/facts.ts");
const { decideProof } = await import("../apps/web/src/lib/proof.ts");
const { endRun, resumeRun } = await import("../apps/web/src/lib/runs.ts");

type Relay = ReturnType<typeof startRelay>;
const REPO = "https://github.com/acme/app.git";
const [A, B, C, D] = ["a", "b", "c", "d"].map((letter) => letter.repeat(40));
const HOUR = 3_600_000;

// The script's times never repeat or go back within a session.
let last = 0;
const tick = () => (last = Math.max(Date.now(), last + 1));

async function setup() {
  const relay = startRelay();
  await relay.devSignIn();
  await relay.addProject();
  const { token } = await relay.token();
  return { relay, token, db: await getDb(relay.env.DB as D1Database) };
}

async function post(token: string, route: string, over: Record<string, unknown>) {
  const res = await handleApi(
    new Request(`https://relay.test/api/agent/${route}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ v: "1.0.0", agent: "claude-code", session: "s1", folder: "f1", machine: "studio", sentAt: tick(), ...over }),
    }),
    `agent/${route}`,
  );
  assert.equal(res.status, 200);
}
const send = (token: string, over: Record<string, unknown> = {}) => post(token, "report", over);
const start = (token: string, over: Record<string, unknown> = {}) => post(token, "start", { source: "resume", repo: REPO, ...over });

/** Marks commits as made in the folder just now, as the plugin does, unless they say otherwise. */
const made = (commits: any[] = [], branch: unknown = "main", at = tick()) => commits.map((commit) => ({ made: { at, branch, wrote: at }, ...commit }));
const state = ({ commits, ...over }: Record<string, any> = {}) => ({
  repo: REPO, branch: "main", commit: A, files: [], uncommitted: [], unpushed: 0, contentId: "content-1", ...over,
  commits: made(commits, over.branch),
});
const check = (toolUseId: string, ranAt: number, over: Record<string, unknown> = {}) => ({
  toolUseId, checkId: toolUseId, shown: "pnpm test", core: "pnpm test", subdir: "", kind: "test", full: true, whole: true,
  result: "passed", why: null, contentId: "content-1", listed: null, ranAt, ...over,
});

const all = (relay: Relay, sql: string, ...params: any[]) =>
  relay.sqlite.prepare(sql).all(...params).map((row) => ({ ...(row as Record<string, any>) }));
const run = (relay: Relay, agentId = "", session = "s1") =>
  all(relay, "SELECT * FROM agent_runs WHERE agent_id = ? AND agent_session_id = ?", agentId, session)[0];
const runRow = async (db: any, relay: Relay, agentId = "", session = "s1") => {
  const { id } = run(relay, agentId, session);
  return (await db.query.agentRuns.findMany()).find((row: any) => row.id === id);
};
/** Undoes the session's stop, as a new session start does. */
const restart = (relay: Relay, session = "s1") =>
  relay.sqlite.prepare("UPDATE agent_runs SET stopped = NULL, resumed_at = ? WHERE agent_session_id = ? AND agent_id = ''").run(tick(), session);
/** Starts the session again: the stop is undone, and the task claimed again. */
async function resume(db: any, relay: Relay, session = "s1") {
  restart(relay, session);
  return resumeRun(db, await runRow(db, relay, "", session));
}
const handoffs = (relay: Relay, work: string) =>
  all(relay, "SELECT * FROM handoffs WHERE work_item_id = ? ORDER BY created_at", work).map((row) => ({ ...row, facts: row.facts && JSON.parse(row.facts) })) as any[];
const factCommits = (relay: Relay, work: string) => handoffs(relay, work)[0].facts.commits.map((commit: any) => commit.subject);
const active = (relay: Relay, work: string) =>
  all(relay, "SELECT id FROM sessions WHERE work_item_id = ? AND status = 'active'", work).map((row) => row.id);
const owners = (relay: Relay) =>
  Object.fromEntries(all(relay, "SELECT tool_use_id, work_item_id FROM run_checks").map((row) => [row.tool_use_id, row.work_item_id]));
const commitsLogged = (relay: Relay, work: string) =>
  all(relay, "SELECT body FROM activity WHERE kind = 'commit' AND work_item_id = ? ORDER BY rowid", work).map((row) => row.body.slice(8));

async function task(relay: Relay, token: string, title = "Search") {
  return (await relay.call(token, "create_work", { project: "app", type: "task", title })).data.id as string;
}
/** Claims a task over MCP. The script reads the claim's id from the reply. */
async function take(relay: Relay, token: string, work: string, args: Record<string, unknown> = {}) {
  const reply = await relay.call(token, "claim_work", { id: work, agent: "Claude Code", machine: "studio", ...args });
  assert.equal(reply.error, undefined);
  return { work, session: reply.data.session as string };
}
/** Claims a new task and reports it, as the script does. */
async function claim(relay: Relay, token: string, title = "Search", over: Record<string, unknown> = {}) {
  const claimed = await take(relay, token, await task(relay, token, title));
  await send(token, { claimed, ...over });
  return claimed;
}
const ago = (relay: Relay, ms: number) => {
  const then = Date.now() - ms;
  relay.sqlite.prepare("UPDATE agent_runs SET last_seen_at = ?, started_at = ?").run(then, then);
  relay.sqlite.prepare("UPDATE sessions SET started_at = ?").run(then);
};

test("claiming over MCP and reporting it links the run to the task", async () => {
  const { relay, token } = await setup();
  const { work, session } = await claim(relay, token);
  assert.match(session, /^ses_/);
  const row = run(relay);
  assert.deepEqual([row.work_item_id, row.session_id], [work, session]);
  assert.equal(row.project_id, all(relay, "SELECT id FROM projects")[0].id);
});

test("a claim from another workspace or another task is ignored", async () => {
  const { relay, token } = await setup();
  const mine = await take(relay, token, await task(relay, token));
  const other = await task(relay, token, "Other");
  await send(token, { claimed: { work: other, session: mine.session } });
  await send(token, { claimed: { work: mine.work, session: "ses_made_up" } });
  await send(token, { agentId: "sub", claimed: { work: other, session: mine.session } });
  await relay.devSignIn("other@example.com", "Other");
  const theirs = (await relay.token()).token;
  await send(theirs, { claimed: mine, stopped: "ended" });
  const rows = all(relay, "SELECT agent_id, work_item_id, session_id, claims FROM agent_runs");
  assert.deepEqual(rows, Array(2).fill({ agent_id: "", work_item_id: null, session_id: null, claims: null }));
  assert.deepEqual(active(relay, mine.work), [mine.session]);
});

test("a claim that a quick handoff has already ended still links the run", async () => {
  const { relay, token } = await setup();
  const claimed = await take(relay, token, await task(relay, token));
  await relay.call(token, "leave_handoff", { id: claimed.work, summary: "Quick" });
  await send(token, { claimed, checks: [check("t1", tick())] });
  assert.equal(run(relay).work_item_id, claimed.work);
  assert.equal(owners(relay).t1, claimed.work);
  assert.equal(handoffs(relay, claimed.work).length, 1);
});

test("a run without a folder takes it from the claim, even one that arrives late", async () => {
  for (const late of [false, true]) {
    const { relay, token } = await setup();
    const early = tick();
    await send(token, { folder: undefined, machine: undefined });
    await claim(relay, token, "Search", late ? { sentAt: early } : {});
    assert.deepEqual([run(relay).folder_hash, run(relay).machine], ["f1", "studio"]);
  }
});

test("checks from before the first claim move to it, and a second claim leaves the first one's alone", async () => {
  const { relay, token } = await setup();
  await send(token, { state: state(), checks: [check("before", tick())] });
  const first = await claim(relay, token);
  await send(token, { checks: [check("during", tick())] });
  const second = await claim(relay, token, "Second");
  await send(token, { checks: [check("after", tick())] });
  assert.deepEqual(owners(relay), { before: first.work, during: first.work, after: second.work });
});

test("a check belongs to the task held when it ran, whatever order reports arrive in", async () => {
  const { relay, token } = await setup();
  const [one, two] = [await take(relay, token, await task(relay, token)), await take(relay, token, await task(relay, token, "Two"))];
  const [t0, t1, t2, t3, t4, t5] = Array.from({ length: 6 }, tick);
  await send(token, { sentAt: t5, checks: [check("none", t0), check("one", t2), check("two", t4)] });
  assert.deepEqual(Object.values(owners(relay)), [null, null, null]);
  await send(token, { sentAt: t3, claimed: two });
  assert.deepEqual(owners(relay), { none: two.work, one: two.work, two: two.work });
  // The first claim is late, and then sent again.
  const expected = { none: one.work, one: one.work, two: two.work };
  await send(token, { sentAt: t1, claimed: one });
  assert.deepEqual(owners(relay), expected);
  await send(token, { claimed: one });
  await send(token, { sentAt: t3, claimed: two });
  assert.deepEqual(owners(relay), expected);
  assert.deepEqual([run(relay).work_item_id, JSON.parse(run(relay).claims).length], [two.work, 2]);
  // Delivered after the second claim, but it ran before it.
  await send(token, { checks: [check("late", t2), check("exact", t3)] });
  assert.deepEqual(owners(relay), { ...expected, late: one.work, exact: two.work });
});

test("the check's own clock decides, also when an earlier report was slow", async () => {
  const { relay, token } = await setup();
  const claimed = [await take(relay, token, await task(relay, token)), await take(relay, token, await task(relay, token, "Two"))];
  const start = Date.now() - 60_000;
  await send(token, { sentAt: start, claimed: claimed[0], checks: [check("one", start + 0)] });
  await send(token, { sentAt: start + 20_000, claimed: claimed[1], checks: [check("still one", start + 19_999)] });
  await send(token, { sentAt: Date.now(), checks: [check("two", start + 20_001)] });
  assert.deepEqual(owners(relay), { one: claimed[0].work, "still one": claimed[0].work, two: claimed[1].work });
});

test("claiming a second task leaves an automatic handoff on the first and frees it", async () => {
  const { relay, token } = await setup();
  const first = await claim(relay, token, "First", { state: state({ branch: "feat", uncommitted: ["a.ts"] }) });
  const second = await claim(relay, token, "Second");
  const [handoff, ...more] = handoffs(relay, first.work);
  assert.equal(more.length, 0);
  // Nothing was committed, so the branch is only in the facts.
  assert.deepEqual([handoff.automatic, handoff.next_action, handoff.session_id, handoff.git_branch, handoff.facts.branch], [1, "", first.session, null, "feat"]);
  assert.equal(handoff.summary, "Recorded automatically. The agent moved on to another task without a handoff.");
  assert.deepEqual(handoff.facts.uncommitted, ["a.ts"]);
  assert.deepEqual([active(relay, first.work), active(relay, second.work)], [[], [second.session]]);
  await take(relay, token, first.work);
});

test("a first claim that arrives after the second is freed too", async () => {
  const { relay, token } = await setup();
  const one = await take(relay, token, await task(relay, token));
  const two = await take(relay, token, await task(relay, token, "Two"));
  const early = tick();
  await send(token, { claimed: two });
  assert.deepEqual(active(relay, one.work), [one.session]);
  await send(token, { sentAt: early, claimed: one });
  assert.deepEqual([active(relay, one.work), active(relay, two.work)], [[], [two.session]]);
  assert.equal(handoffs(relay, one.work)[0].automatic, 1);
});

test("leave_handoff keeps the agent's words and adds the facts, and a later check is still the task's", async () => {
  const { relay, token } = await setup();
  const ranAt = tick();
  const { work } = await claim(relay, token, "Search", { state: state(), checks: [check("t1", ranAt)] });
  const sentAt = tick();
  await send(token, {
    sentAt,
    state: state({ branch: "feat", commit: B, commits: [{ id: B, subject: "Two", made: { at: sentAt, branch: "feat", wrote: sentAt } }], files: ["a.ts", "b.ts"], uncommitted: ["b.ts"], unpushed: 1 }),
  });
  await relay.call(token, "leave_handoff", { id: work, summary: "Search works", nextAction: "Add the menu" });
  const [handoff] = handoffs(relay, work);
  assert.deepEqual([handoff.summary, handoff.next_action, handoff.automatic], ["Search works", "Add the menu", 0]);
  const { clock_offset: offset } = run(relay);
  assert.deepEqual(handoff.facts, {
    at: sentAt + offset, branch: "feat", commit: B, commits: [{ id: B, subject: "Two", made: { at: sentAt + offset, branch: "feat" } }], files: ["a.ts", "b.ts"], uncommitted: ["b.ts"], unpushed: 1,
    checks: [{ shown: "pnpm test", subdir: "", result: "passed", full: true, ranOn: "current", ranAt: ranAt + offset }],
    shared: false, stopped: null,
  });
  await send(token, { checks: [check("t2", tick())] });
  assert.equal(owners(relay).t2, work);
});

test("the facts of a corrected handoff aren't lost", async () => {
  const { relay, token } = await setup();
  const first = await claim(relay, token, "First", { state: state({ branch: "feat" }) });
  await relay.call(token, "leave_handoff", { id: first.work, summary: "One" });
  await relay.call(token, "leave_handoff", { id: first.work, summary: "Two" });
  await claim(relay, token, "Second");
  await relay.call(token, "leave_handoff", { id: first.work, summary: "Three" });
  assert.deepEqual(handoffs(relay, first.work).map((row) => [row.summary, row.facts?.branch]), [["One", "feat"], ["Two", "feat"], ["Three", "feat"]]);
});

test("without a run, or with one that has no state, everything works as before and facts are null", async () => {
  const { relay, token, db } = await setup();
  const plain = await take(relay, token, await task(relay, token));
  await relay.call(token, "leave_handoff", { id: plain.work, summary: "Done" });
  assert.deepEqual([handoffs(relay, plain.work)[0].facts, await factsForWork(db, plain.work)], [null, null]);
  const { work } = await claim(relay, token);
  // Git gave only a content id, which isn't a fact to hand over.
  await send(token, { state: state({ branch: "", commit: null }) });
  await relay.call(token, "leave_handoff", { id: work, summary: "Done" });
  assert.deepEqual([handoffs(relay, work)[0].facts, handoffs(relay, work)[0].automatic], [null, 0]);
  // Nothing about the takeover text changes for an agent without the plugin.
  const third = await take(relay, token, await task(relay, token));
  await take(relay, token, third.work, { takeover: true });
  const [recovered] = handoffs(relay, third.work);
  assert.deepEqual([recovered.summary, recovered.automatic, recovered.facts], ["No handoff was left, and no commits were recorded.", 0, null]);
});

test("a session that ends without a handoff gets an automatic one, and the task is free", async () => {
  const { relay, token } = await setup();
  const { work } = await claim(relay, token);
  await relay.call(token, "leave_handoff", {
    id: work, summary: "Agreed the design", nextAction: "Extend the API", remaining: ["API", "Menu"], decisions: ["Reuse the filter"],
  });
  const again = await take(relay, token, work);
  await send(token, { claimed: again, state: state({ uncommitted: ["a.ts"], unpushed: 2 }) });
  await send(token, { stopped: "ended" });
  const [, handoff, ...more] = handoffs(relay, work);
  assert.equal(more.length, 0);
  assert.equal(handoff.summary, "Recorded automatically. The session ended without a handoff.");
  assert.deepEqual([handoff.automatic, handoff.next_action, handoff.agent, handoff.machine], [1, "", "Claude Code", "studio"]);
  assert.deepEqual([handoff.remaining, handoff.decisions], ['["API","Menu"]', '["Reuse the filter"]']);
  assert.match(handoff.resume_instructions, /No next step was recorded\./);
  assert.match(handoff.resume_instructions, /Agreed the design/);
  assert.match(handoff.resume_instructions, /out of date/);
  assert.deepEqual([handoff.facts.uncommitted, handoff.facts.unpushed, handoff.facts.stopped], [["a.ts"], 2, "ended"]);
  assert.equal(run(relay).work_item_id, work);

  // Sent again it changes nothing, and the next session needs no takeover.
  await send(token, { stopped: "ended" });
  assert.equal(handoffs(relay, work).length, 2);
  const next = await relay.call(token, "claim_work", { id: work });
  assert.equal(next.data.resume.summary, handoff.summary);
});

test("two automatic handoffs in a row keep the words of the last one somebody wrote", async () => {
  const { relay, token } = await setup();
  const { work } = await claim(relay, token);
  await relay.call(token, "leave_handoff", { id: work, summary: "Agreed the design", nextAction: "Extend the API", remaining: ["API"] });
  for (const session of ["s2", "s3"]) {
    await send(token, { session, claimed: await take(relay, token, work), state: state() });
    await send(token, { session, stopped: "ended" });
  }
  const handoff = handoffs(relay, work).at(-1);
  assert.match(handoff.resume_instructions, /Agreed the design.*Extend the API/);
  assert.equal(handoff.remaining, '["API"]');
});

test("an end writes nothing when the agent left a handoff", async () => {
  const { relay, token } = await setup();
  const { work } = await claim(relay, token, "Search", { state: state() });
  await relay.call(token, "leave_handoff", { id: work, summary: "Mine" });
  await send(token, { stopped: "ended" });
  assert.deepEqual(handoffs(relay, work).map((row) => row.summary), ["Mine"]);
});

test("a run that never sent its git state still frees its task", async () => {
  const { relay, token } = await setup();
  const { work } = await claim(relay, token);
  await send(token, { stopped: "ended" });
  assert.deepEqual(handoffs(relay, work).map((row) => [row.automatic, row.facts]), [[1, null]]);
  assert.deepEqual(active(relay, work), []);
});

test("an end leaves the claim of someone who took over alone", async () => {
  const { relay, token } = await setup();
  const { work } = await claim(relay, token, "Search", { state: state() });
  const theirs = await take(relay, token, work, { takeover: true, agent: "Codex" });
  await send(token, { stopped: "ended" });
  assert.deepEqual(active(relay, work), [theirs.session]);
  assert.deepEqual(handoffs(relay, work).map((row) => row.summary), ["Recorded automatically. The session was taken over before it left a handoff."]);
});

type Round = { first: () => Promise<unknown>; other: () => Promise<unknown>; check: () => unknown };

/** Runs `other` in full just before the first, second and every later trip that `first` makes to the database. */
async function everyOrder(relay: Relay, round: () => Promise<Round>) {
  const db = relay.env.DB as any;
  let interrupted = true;
  for (let at = 0; interrupted; at++) {
    interrupted = false;
    const { first, other, check } = await round();
    let trips = 0;
    const cut = (work: () => Promise<unknown>) => async () => {
      if (trips++ === at) {
        interrupted = true;
        relay.env.DB = db;
        await other();
      }
      return work();
    };
    const wrap = (statement: any): any => ({
      ...statement,
      bind: (...values: any[]) => wrap(statement.bind(...values)),
      run: cut(statement.run),
      all: cut(statement.all),
      raw: cut(statement.raw),
    });
    relay.env.DB = { prepare: (sql: string) => wrap(db.prepare(sql)), batch: (statements: any[]) => cut(() => db.batch(statements))() };
    await first();
    relay.env.DB = db;
    if (!interrupted) await other();
    await check();
  }
}

test("two ends at the same moment write one handoff", async () => {
  const { relay, token } = await setup();
  await everyOrder(relay, async () => {
    const { work } = await claim(relay, token, "Search", { state: state() });
    const end = () => send(token, { stopped: "ended" });
    return {
      first: end,
      other: end,
      check: () => {
        assert.equal(handoffs(relay, work).length, 1);
        assert.equal(all(relay, "SELECT id FROM activity WHERE kind = 'handoff' AND work_item_id = ?", work).length, 1);
      },
    };
  });
});

test("an end that crosses with leave_handoff never hides the agent's words", async () => {
  const { relay, token } = await setup();
  const orders = new Set<string>();
  for (const endFirst of [true, false]) {
    await everyOrder(relay, async () => {
      const { work } = await claim(relay, token, "Search", { state: state() });
      const end = () => send(token, { stopped: "ended" });
      const leave = () => relay.call(token, "leave_handoff", { id: work, summary: "Mine" });
      return {
        first: endFirst ? end : leave,
        other: endFirst ? leave : end,
        check: () => {
          const rows = handoffs(relay, work);
          orders.add(rows.map((row) => row.automatic).join());
          assert.equal(rows.at(-1).summary, "Mine");
          assert.equal(rows.at(-1).facts.branch, "main");
          assert.deepEqual(active(relay, work), []);
        },
      };
    });
  }
  // Both came up: the end came too late, or it wrote one before the agent did.
  assert.deepEqual([...orders].sort(), ["0", "1,0"]);
});

test("an end that crosses with a takeover leaves one handoff and the new claim", async () => {
  const { relay, token } = await setup();
  for (const endFirst of [true, false]) {
    await everyOrder(relay, async () => {
      const { work, session } = await claim(relay, token, "Search", { state: state() });
      const end = () => send(token, { stopped: "ended" });
      const over = () => take(relay, token, work, { takeover: true });
      return {
        first: endFirst ? end : over,
        other: endFirst ? over : end,
        check: () => {
          assert.equal(active(relay, work).length, 1);
          assert.notEqual(active(relay, work)[0], session);
          assert.equal(handoffs(relay, work).length, 1);
        },
      };
    });
  }
});

test("ended sticks whatever order reports arrive in", async () => {
  const { relay, token } = await setup();
  const { work } = await claim(relay, token);
  const end = tick();
  await send(token, { state: state(), stopped: "limit" });
  await send(token, { sentAt: end, stopped: "ended" });
  assert.equal(run(relay).stopped, "ended");
  assert.deepEqual(active(relay, work), []);
  for (const over of [{ state: state() }, { stopped: "limit" }, { stopped: "error" }, {}]) {
    await send(token, over);
    assert.equal(run(relay).stopped, "ended");
  }
});

// What a last turn reports: a commit, and a check that failed.
const lastTurn = (sentAt: number, over: Record<string, unknown> = {}) => ({
  sentAt,
  state: state({ branch: "feat", commit: C, commits: [{ id: C, subject: "Last" }, { id: B, subject: "One" }], files: ["a.ts", "z.ts"], uncommitted: ["z.ts"] }),
  checks: [check(`last-${sentAt}`, sentAt - 1, { result: "failed" })],
  ...over,
});
const activityOf = (relay: Relay, work: string) => all(relay, "SELECT * FROM activity WHERE work_item_id = ? ORDER BY rowid", work);

test("the last turn's report updates the automatic handoff when the end got there first", async () => {
  for (const agentId of [undefined, "sub"]) {
    const { relay, token } = await setup();
    const { work, session } = await claim(relay, token, "Search", { agentId });
    await send(token, { agentId, state: state({ commits: [{ id: B, subject: "One" }], files: ["a.ts"] }) });
    const [old, turn, end] = [tick(), tick(), tick()];
    await send(token, { agentId, sentAt: end, stopped: "ended" });
    const [before] = handoffs(relay, work);
    const logged = activityOf(relay, work);
    assert.deepEqual([before.git_commit, before.files_touched, before.facts.checks], [B, '["a.ts"]', []]);

    await send(token, { agentId, ...lastTurn(turn) });
    const [after, ...more] = handoffs(relay, work);
    assert.equal(more.length, 0);
    assert.deepEqual([after.git_branch, after.git_commit, after.files_touched], ["feat", C, '["a.ts","z.ts"]']);
    assert.deepEqual(after.facts.commits.map((commit: any) => commit.subject), ["Last", "One"]);
    assert.deepEqual([after.facts.uncommitted, after.facts.checks[0].result, after.facts.stopped], [["z.ts"], "failed", "ended"]);
    const { facts: _, git_branch: _b, git_commit: _c, files_touched: _f, ...rest } = after;
    for (const [field, value] of Object.entries(rest)) assert.deepEqual(value, before[field], field);
    assert.deepEqual([activityOf(relay, work), active(relay, work), run(relay, agentId).session_id], [logged, [], session]);

    // The same report again, and an older one, change nothing, even when they show that the clock was read wrong.
    relay.sqlite.prepare("UPDATE agent_runs SET clock_offset = clock_offset + 5000").run();
    await send(token, { agentId, ...lastTurn(turn) });
    await send(token, { agentId, sentAt: old, state: state({ branch: "older", uncommitted: ["old.ts"] }) });
    assert.deepEqual(handoffs(relay, work), [after]);
    // A check that is new counts, even in an older report.
    await send(token, { agentId, sentAt: old, checks: [check("lint", old, { shown: "pnpm lint" })] });
    assert.deepEqual(handoffs(relay, work)[0].facts.checks.map((row: any) => row.shown).sort(), ["pnpm lint", "pnpm test"]);
    assert.equal(handoffs(relay, work)[0].facts.branch, "feat");
  }
});

test("an automatic handoff written before any facts gets them from the last turn's report", async () => {
  const { relay, token } = await setup();
  const { work } = await claim(relay, token);
  const turn = tick();
  await send(token, { stopped: "ended" });
  assert.equal(handoffs(relay, work)[0].facts, null);
  await send(token, lastTurn(turn));
  assert.deepEqual([handoffs(relay, work)[0].facts.branch, handoffs(relay, work)[0].git_commit], ["feat", C]);
});

test("a late report never changes a handoff the agent wrote", async () => {
  const { relay, token } = await setup();
  const { work } = await claim(relay, token, "Search", { state: state() });
  await relay.call(token, "leave_handoff", { id: work, summary: "Mine" });
  const turn = tick();
  await send(token, { stopped: "ended" });
  const before = handoffs(relay, work);
  await send(token, lastTurn(turn));
  assert.deepEqual(handoffs(relay, work), before);
});

test("a resumed session leaves the handoff from before as it was", async () => {
  const { relay, token, db } = await setup();
  const { work } = await claim(relay, token, "Search", { state: state() });
  await send(token, { stopped: "ended" });
  const [before] = handoffs(relay, work);
  await resume(db, relay);
  await send(token, lastTurn(tick()));
  assert.deepEqual(handoffs(relay, work), [before]);
  const turn = tick();
  await send(token, { stopped: "ended" });
  await send(token, { sentAt: turn, state: state({ branch: "later" }) });
  const [first, second] = handoffs(relay, work);
  assert.deepEqual([first, second.facts.branch], [before, "later"]);
});

test("a claim made after an end that no session start undid stays open", async () => {
  const { relay, token } = await setup();
  await claim(relay, token, "First");
  await send(token, { stopped: "ended" });
  const { work, session } = await claim(relay, token, "Second");
  await send(token, lastTurn(tick()));
  assert.deepEqual([active(relay, work), handoffs(relay, work)], [[session], []]);
});

test("an end that crosses with the last turn's report still gives a handoff with its facts", async () => {
  const { relay, token } = await setup();
  for (const endFirst of [true, false]) {
    await everyOrder(relay, async () => {
      const session = `s-${tick()}`;
      const claimed = await take(relay, token, await task(relay, token));
      await send(token, { session, claimed, state: state() });
      const [turn, endAt] = [tick(), tick()];
      const report = () => send(token, { session, ...lastTurn(turn) });
      const end = () => send(token, { session, sentAt: endAt, stopped: "ended" });
      return {
        first: endFirst ? end : report,
        other: endFirst ? report : end,
        check: () => {
          const [handoff, ...more] = handoffs(relay, claimed.work);
          assert.equal(more.length, 0);
          assert.deepEqual([handoff.git_commit, handoff.facts.branch, handoff.facts.checks[0]?.result], [C, "feat", "failed"]);
          assert.deepEqual(active(relay, claimed.work), []);
          assert.equal(activityOf(relay, claimed.work).filter((row) => row.kind === "handoff").length, 1);
        },
      };
    });
  }
});

test("two late reports that cross leave the newest facts of both", async () => {
  const { relay, token } = await setup();
  for (const [newerFirst, checked] of [[true, true], [false, true], [true, false], [false, false]]) {
    await everyOrder(relay, async () => {
      const session = `s-${tick()}`;
      const claimed = await take(relay, token, await task(relay, token));
      await send(token, { session, claimed });
      const [turn, later, endAt] = [tick(), tick(), tick()];
      await send(token, { session, sentAt: endAt, stopped: "ended" });
      const one = () => send(token, { session, ...lastTurn(turn) });
      const two = () => send(token, { session, sentAt: later, state: state({ branch: "newest" }), checks: checked ? [check("two", later)] : [] });
      return {
        first: newerFirst ? two : one,
        other: newerFirst ? one : two,
        check: () => {
          const [{ facts }] = handoffs(relay, claimed.work);
          assert.deepEqual([facts.branch, facts.checks.length], ["newest", checked ? 2 : 1]);
        },
      };
    });
  }
});

test("a claim that arrives after its session ended is freed, whichever is written first", async () => {
  const { relay, token } = await setup();
  for (const endFirst of [true, false]) {
    await everyOrder(relay, async () => {
      const session = `s-${tick()}`;
      const claimed = await take(relay, token, await task(relay, token));
      const [at, endAt] = [tick(), tick()];
      const link = () => send(token, { session, sentAt: at, claimed });
      const end = () => send(token, { session, sentAt: endAt, stopped: "ended" });
      return {
        first: endFirst ? end : link,
        other: endFirst ? link : end,
        check: () => {
          assert.deepEqual(active(relay, claimed.work), []);
          assert.equal(handoffs(relay, claimed.work).length, 1);
        },
      };
    });
  }
});

test("two claims reported at the same moment are both kept, and the older one is freed", async () => {
  const { relay, token } = await setup();
  await everyOrder(relay, async () => {
    const session = `s-${tick()}`;
    const [one, two] = [await take(relay, token, await task(relay, token)), await take(relay, token, await task(relay, token))];
    const [at, later] = [tick(), tick()];
    return {
      first: () => send(token, { session, sentAt: at, claimed: one }),
      other: () => send(token, { session, sentAt: later, claimed: two }),
      check: () => {
        const row = run(relay, "", session);
        assert.deepEqual(JSON.parse(row.claims).map((entry: any) => entry.work), [one.work, two.work]);
        assert.deepEqual([row.work_item_id, active(relay, one.work), active(relay, two.work)], [two.work, [], [two.session]]);
      },
    };
  });
});

test("an end from before the session was resumed doesn't end the new claim", async () => {
  const { relay, token, db } = await setup();
  const { work } = await claim(relay, token);
  const end = tick();
  await send(token, { sentAt: end, stopped: "ended" });
  assert.deepEqual(await resume(db, relay), {});
  const [mine] = active(relay, work);
  await send(token, { sentAt: end, stopped: "ended" });
  assert.deepEqual([active(relay, work), run(relay).stopped], [[mine], null]);
  await send(token, { stopped: "ended" });
  assert.deepEqual([active(relay, work), run(relay).stopped, handoffs(relay, work).length], [[], "ended", 2]);
});

test("commits from before the claim never land on the task, even when a state left them out", async () => {
  const { relay, token } = await setup();
  const early = { id: B, subject: "Early" };
  await send(token, { state: state({ branch: "feat", commit: B, commits: [early] }) });
  await send(token, { state: state({ branch: "main", commits: [] }) });
  // Made while the claim was on its way, so its own state has it.
  const between = { id: C, subject: "Between" };
  const { work } = await claim(relay, token, "Search", { state: state({ commit: C, commits: [between] }) });
  const mine = { id: D, subject: "Mine" };
  await send(token, { state: state({ branch: "feat", commit: D, commits: [mine, between, early] }) });
  assert.deepEqual(commitsLogged(relay, work), ["Mine"]);
  await relay.call(token, "leave_handoff", { id: work, summary: "Done" });
  assert.deepEqual(factCommits(relay, work), ["Mine"]);
});

test("a commit that comes with a repeated claim still reaches the task", async () => {
  const { relay, token } = await setup();
  const claimed = await claim(relay, token);
  await send(token, { claimed, state: state({ commits: [{ id: B, subject: "One" }] }) });
  assert.deepEqual(commitsLogged(relay, claimed.work), ["One"]);
});

test("a second task doesn't take the first one's commits, and the first doesn't take the second's", async () => {
  const { relay, token } = await setup();
  const [one, two] = [{ id: B, subject: "One" }, { id: C, subject: "Two" }];
  const first = await claim(relay, token, "First");
  await send(token, { state: state({ commits: [one] }) });
  const second = await take(relay, token, await task(relay, token, "Second"));
  const claimedAt = tick();
  await send(token, { state: state({ commits: [two, one] }) });
  // The claim is late: the commit since then moves to its task's log, and stays out of the first one's facts.
  await send(token, { sentAt: claimedAt, claimed: second });
  assert.deepEqual(factCommits(relay, first.work), ["One"]);
  assert.deepEqual(commitsLogged(relay, second.work), ["Two"]);
  await send(token, { stopped: "ended" });
  assert.deepEqual(factCommits(relay, second.work), ["Two"]);
});

test("with no commits of its own, a task isn't handed files that only earlier commits touched", async () => {
  const { relay, token } = await setup();
  const early = state({ commits: [{ id: B, subject: "Early" }], files: ["new.ts", "old.ts"], uncommitted: ["new.ts"] });
  await send(token, { state: early });
  const { work } = await claim(relay, token);
  await send(token, { state: early, stopped: "ended" });
  assert.deepEqual([handoffs(relay, work)[0].facts.commits, handoffs(relay, work)[0].facts.files], [[], ["new.ts"]]);
});

test("a usage limit keeps the claim, and lets another session take over at once", async () => {
  const { relay, token } = await setup();
  const { work, session } = await claim(relay, token, "Search", { state: state() });
  await send(token, { stopped: "limit" });
  assert.deepEqual([active(relay, work), handoffs(relay, work).length], [[session], 0]);
  const { error } = await relay.call(token, "claim_work", { id: work });
  assert.match(error!, /It stopped at a usage limit\. Claim again with takeover: true/);
  assert.doesNotMatch(error!, /Ask the user/);
  // It carried on by itself, so the limit no longer counts.
  await send(token);
  assert.match((await relay.call(token, "claim_work", { id: work })).error!, /Ask the user/);
  await send(token, { stopped: "error" });
  assert.match((await relay.call(token, "claim_work", { id: work })).error!, /ended with an error\. Ask the user/);
  await send(token, { stopped: "limit" });
  await take(relay, token, work, { takeover: true });
  assert.equal(handoffs(relay, work)[0].facts.stopped, "limit");
});

test("a crash keeps the two-hour rule, counted from the run's last report", async () => {
  const { relay, token } = await setup();
  const { work } = await claim(relay, token, "Search", { state: state({ branch: "feat" }), checks: [check("t1", tick())] });
  ago(relay, 3 * HOUR);
  await send(token);
  const { error: fresh } = await relay.call(token, "claim_work", { id: work });
  assert.match(fresh!, /just now\. Ask the user/);
  ago(relay, 3 * HOUR);
  assert.match((await relay.call(token, "claim_work", { id: work })).error!, /3 h ago\. It looks stalled/);
  const reply = await relay.call(token, "claim_work", { id: work, takeover: true });
  const [handoff] = handoffs(relay, work);
  assert.deepEqual([handoff.automatic, handoff.next_action, handoff.facts.branch, handoff.facts.checks.length], [1, "", "feat", 1]);
  assert.deepEqual(reply.data.resume.facts.checks, ["pnpm test: passed"]);
});

test("resuming a session claims its task again if it is free", async () => {
  const { relay, token, db } = await setup();
  const { work, session } = await claim(relay, token, "Search", { state: state({ commits: [{ id: B, subject: "One" }] }) });
  await send(token, { stopped: "ended" });
  assert.deepEqual(await resume(db, relay), {});
  const [mine] = active(relay, work);
  assert.ok(mine && mine !== session);
  assert.deepEqual([run(relay).work_item_id, run(relay).session_id], [work, mine]);
  const [row] = all(relay, "SELECT actor_type, actor_name, machine FROM sessions WHERE id = ?", mine);
  assert.deepEqual(row, { actor_type: "agent", actor_name: "Claude Code", machine: "studio" });
  // Its reports count for the new claim, and resuming again changes nothing.
  await new Promise((done) => setTimeout(done, 5));
  await send(token, { state: state({ commits: [{ id: C, subject: "Two" }, { id: B, subject: "One" }] }) });
  assert.deepEqual(commitsLogged(relay, work), ["Two"]);
  assert.deepEqual(await resume(db, relay), {});
  assert.deepEqual(active(relay, work), [mine]);
});

test("resuming says who has the task now", async () => {
  const { relay, token, db } = await setup();
  const { work } = await claim(relay, token, "Add PDF export");
  await send(token, { stopped: "ended" });
  const theirs = await take(relay, token, work, { agent: "Codex", machine: "laptop" });
  assert.deepEqual(await resume(db, relay), {
    held: `This session's task was "Add PDF export" (${work}). Codex on laptop has it now, so this session shouldn't go on with it unless the person says so.`,
  });
  assert.deepEqual(active(relay, work), [theirs.session]);
});

test("resuming doesn't claim a closed task, and leaves a blocked one blocked", async () => {
  for (const status of ["built", "released", "dropped", "blocked"]) {
    const { relay, token, db } = await setup();
    const { work } = await claim(relay, token);
    await send(token, { stopped: "ended" });
    relay.sqlite.prepare("UPDATE work_items SET status = ?").run(status);
    assert.deepEqual(await resume(db, relay), {});
    assert.equal(active(relay, work).length, status === "blocked" ? 1 : 0, status);
    assert.equal(all(relay, "SELECT status FROM work_items")[0].status, status);
  }
  const { relay, token, db } = await setup();
  await send(token);
  assert.deepEqual(await resume(db, relay), {});
});

test("two sessions that race for a free task: one gets it, and the other hears who has it", async () => {
  const { relay, token, db } = await setup();
  const { work } = await claim(relay, token);
  await send(token, { stopped: "ended" });
  await send(token, { session: "s2", claimed: await take(relay, token, work) });
  await send(token, { session: "s2", stopped: "ended" });
  for (const session of ["s1", "s2"]) restart(relay, session);
  const rows = [await runRow(db, relay), await runRow(db, relay, "", "s2")];
  const answers = await Promise.all(rows.map((row) => resumeRun(db, row)));
  assert.equal(active(relay, work).length, 1);
  assert.deepEqual(answers.filter((answer) => answer.held).map((answer) => answer.held), [`This session's task was "Search" (${work}). Claude Code on studio has it now, so this session shouldn't go on with it unless the person says so.`]);
  await send(token, { session: answers[0].held ? "s2" : "s1", stopped: "ended" });

  // The same session started twice isn't told about itself.
  restart(relay);
  const mine = await runRow(db, relay);
  assert.deepEqual(await Promise.all([resumeRun(db, mine), resumeRun(db, mine)]), [{}, {}]);
  assert.equal(active(relay, work).length, 1);
});

test("two agents that claim at the same moment can't both get the task", async () => {
  const { relay, token } = await setup();
  await everyOrder(relay, async () => {
    const work = await task(relay, token);
    const replies: Array<{ error?: string }> = [];
    const claimAs = async (agent: string) => replies.push(await relay.call(token, "claim_work", { id: work, agent }));
    return {
      first: () => claimAs("Codex"),
      other: () => claimAs("Claude Code"),
      check: () => {
        assert.equal(active(relay, work).length, 1);
        assert.match(replies.map((reply) => reply.error ?? "").sort().join(), /^,.*is working on this/);
      },
    };
  });
});

test("two live runs in one folder on one computer are marked as shared", async () => {
  const { relay, token, db } = await setup();
  const { work } = await claim(relay, token, "Search", { state: state() });
  const shared = async () => (await factsForWork(db, work))!.shared;
  assert.equal(await shared(), false);
  await send(token, { session: "s2", folder: "f2" });
  await send(token, { session: "s3", machine: "laptop" });
  assert.equal(await shared(), false);
  await send(token, { session: "s4" });
  assert.equal(await shared(), true);
  relay.sqlite.prepare("UPDATE agent_runs SET last_seen_at = ? WHERE agent_session_id = 's4'").run(Date.now() - 11 * 60_000);
  assert.equal(await shared(), false);
  await send(token, { session: "s4", stopped: "ended" });
  await send(token);
  await new Promise((done) => setTimeout(done, 5));
  await send(token);
  assert.equal(await shared(), false);
});

test("a subagent that claims gets its own run, and ending it leaves the main claim alone", async () => {
  const { relay, token } = await setup();
  const early = { id: B, subject: "Early" };
  await send(token, { state: state({ commits: [early] }) });
  const main = await claim(relay, token, "Main");
  const sub = await claim(relay, token, "Sub", { agentId: "sub" });
  assert.deepEqual([run(relay).work_item_id, run(relay, "sub").work_item_id], [main.work, sub.work]);
  await send(token, { agentId: "sub", state: state({ commits: [early] }), checks: [check("t1", tick())] });
  assert.equal(owners(relay).t1, sub.work);
  assert.deepEqual(commitsLogged(relay, sub.work), []);
  await send(token, { agentId: "sub", stopped: "ended" });
  assert.deepEqual([active(relay, sub.work), active(relay, main.work)], [[], [main.session]]);
  assert.deepEqual([run(relay).stopped, run(relay, "sub").stopped], [null, "ended"]);
  assert.equal(handoffs(relay, sub.work)[0].automatic, 1);
});

test("a main session that ends takes its subagents' claims with it, also one reported late", async () => {
  const { relay, token } = await setup();
  const main = await claim(relay, token, "Main");
  const sub = await claim(relay, token, "Sub", { agentId: "sub" });
  const late = await take(relay, token, await task(relay, token, "Late"));
  const lateAt = tick();
  await send(token, { session: "s2" });
  const other = await claim(relay, token, "Other", { session: "s2" });
  await send(token, { stopped: "ended" });
  for (const { work } of [main, sub]) {
    assert.deepEqual(active(relay, work), []);
    assert.equal(handoffs(relay, work).length, 1);
  }
  assert.equal(run(relay, "sub").stopped, "ended");
  await send(token, { agentId: "sub-2", sentAt: lateAt, claimed: late });
  assert.deepEqual([active(relay, late.work), active(relay, other.work)], [[], [other.session]]);
});

test("endRun ends the run's claim by itself", async () => {
  const { relay, token, db } = await setup();
  const { work } = await claim(relay, token);
  await endRun(db, await runRow(db, relay));
  assert.deepEqual([active(relay, work), run(relay).stopped, handoffs(relay, work).length], [[], "ended", 1]);
});

test("an end that crosses a resume counts by its time, whichever is written first", async () => {
  const { relay, token } = await setup();
  for (const [endsLast, endFirst] of [[true, false], [true, true], [false, false], [false, true]]) {
    await everyOrder(relay, async () => {
      const session = `s-${tick()}`;
      const { work } = await claim(relay, token, "Search", { session, state: state() });
      await send(token, { session, stopped: "ended" });
      const [early, sentAt, late] = [tick(), tick(), tick()];
      const starts = () => start(token, { session, sentAt });
      const ends = () => send(token, { session, sentAt: endsLast ? late : early, stopped: "ended" });
      return {
        first: endFirst ? ends : starts,
        other: endFirst ? starts : ends,
        check: () => {
          const { stopped, session_id: own } = run(relay, "", session);
          assert.deepEqual([stopped, active(relay, work)], endsLast ? ["ended", []] : [null, [own]]);
        },
      };
    });
  }
});

test("a report that crosses a resume leaves the session running with its task", async () => {
  const { relay, token } = await setup();
  const commits = [{ id: B, subject: "One" }];
  for (const brought of [true, false]) {
    for (const reportFirst of [true, false]) {
      await everyOrder(relay, async () => {
        const session = `s-${tick()}`;
        const { work } = await claim(relay, token, "Search", { session, state: state() });
        await relay.call(token, "leave_handoff", { id: work, summary: "Search works" });
        await send(token, { session, stopped: "ended" });
        const [sentAt, later] = [tick(), tick()];
        const starts = () => start(token, { session, sentAt });
        const reports = () => send(token, { session, sentAt: later, state: state(brought ? { commit: B, commits } : {}) });
        return {
          first: reportFirst ? reports : starts,
          other: reportFirst ? starts : reports,
          check: async () => {
            const { stopped, session_id: own } = run(relay, "", session);
            assert.deepEqual([stopped, active(relay, work)], [null, [own]]);
            await send(token, { session, stopped: "ended" });
            // What it brought is never lost, even when nobody can tell what the folder was like at the start.
            if (brought) assert.deepEqual(handoffs(relay, work).map((row) => row.facts?.commits.length), [0, 1]);
          },
        };
      });
    }
  }
});

test("a resume never claims for a session that has claimed since", async () => {
  const { relay, token, db } = await setup();
  const { work } = await claim(relay, token, "Search", { state: state() });
  await send(token, { stopped: "ended" });
  restart(relay);
  const row = await runRow(db, relay);
  const next = await claim(relay, token, "Next");
  await resumeRun(db, row);
  assert.deepEqual([active(relay, work), active(relay, next.work), run(relay).work_item_id], [[], [next.session], next.work]);
});

const words = { summary: "Search works", nextAction: "Add the menu", resumeInstructions: "Run pnpm seed first", filesTouched: ["a.ts"] };

test("looking at a finished conversation again leaves the agent's handoff the latest", async () => {
  const { relay, token, db } = await setup();
  const { work } = await claim(relay, token, "Search", { state: state() });
  await relay.call(token, "leave_handoff", { id: work, ...words });
  await send(token, { stopped: "ended" });
  for (const over of [{}, { state: state() }, { state: state() }]) {
    assert.deepEqual(await resume(db, relay), {});
    assert.equal(active(relay, work).length, 1);
    assert.match((await relay.call(token, "claim_work", { id: work })).error!, /is working on this/);
    await send(token, over);
    await send(token, { stopped: "ended" });
    assert.deepEqual([handoffs(relay, work).map((row) => row.summary), active(relay, work)], [["Search works"], []]);
  }
  // The next claim is a normal one.
  const next = await relay.call(token, "claim_work", { id: work });
  assert.equal(next.data.resume.resumeInstructions, "Run pnpm seed first");
  assert.equal(activityOf(relay, work).at(-1)!.kind, "resume");
});

test("a crash after such a look keeps the agent's words in the handoff", async () => {
  const { relay, token, db } = await setup();
  const { work } = await claim(relay, token, "Search", { state: state() });
  await relay.call(token, "leave_handoff", { id: work, ...words });
  await send(token, { stopped: "ended" });
  await resume(db, relay);
  await send(token, { stopped: "ended" });
  await resume(db, relay);
  assert.match((await relay.call(token, "claim_work", { id: work })).error!, /takeover: true/);
  const { data } = await relay.call(token, "claim_work", { id: work, takeover: true });
  assert.match(data.resume.resumeInstructions, /Search works.*Add the menu.*Run pnpm seed first/);
  assert.deepEqual([handoffs(relay, work).length, handoffs(relay, work)[1].automatic, data.resume.filesTouched], [2, 1, ["a.ts"]]);
});

test("a resumed claim that brought something, or may have, gets a handoff that keeps the agent's words", async () => {
  const commits = [{ id: B, subject: "One" }];
  const cases: Array<[string, Array<Record<string, unknown>>, Record<string, unknown>?]> = [
    ["an edit", [{ state: state({ uncommitted: ["b.ts"] }) }]],
    ["other content", [{ state: state({ contentId: "content-2" }) }]],
    ["a check", [{ checks: [check("t1", 0)] }]],
    ["a commit left on another branch", [{ state: state({ branch: "feat", commit: B, commits, files: ["b.ts"] }) }, { state: state() }]],
    ["no known content", [{ state: state({ contentId: null }) }], { contentId: null }],
  ];
  for (const [name, reports, start] of cases) {
    const { relay, token, db } = await setup();
    const { work } = await claim(relay, token, "Search", { state: state(start) });
    await relay.call(token, "leave_handoff", { id: work, ...words });
    await send(token, { stopped: "ended" });
    await resume(db, relay);
    for (const report of reports) await send(token, report.checks ? { checks: [check("t1", tick())] } : report);
    await send(token, { stopped: "ended" });
    const [, handoff, ...more] = handoffs(relay, work);
    assert.deepEqual([more.length, handoff?.automatic], [0, 1], name);
    assert.match(handoff.resume_instructions, /Search works.*Run pnpm seed first/, name);
    assert.ok(JSON.parse(handoff.files_touched).includes("a.ts"), name);
  }
});

test("a resumed claim counts as one that may have left something when nobody can tell", async () => {
  const partial = state({ branch: "", commit: null });
  const cases: Array<[string, Record<string, unknown> | null, Record<string, unknown>?]> = [
    ["only the content id is known", { state: partial }],
    ["a helper reported from another folder", { agentId: "helper", folder: "elsewhere", state: state({ commit: B }) }],
    ["the last turn was still open", null, { open: true }],
  ];
  for (const [name, report, end] of cases) {
    for (const late of report ? [false, true] : [false]) {
      const { relay, token, db } = await setup();
      const { work } = await claim(relay, token, "Search", { state: state() });
      await relay.call(token, "leave_handoff", { id: work, ...words });
      await send(token, { stopped: "ended" });
      await resume(db, relay);
      const turn = tick();
      if (!late) await send(token, { ...report, sentAt: turn });
      await send(token, { stopped: "ended", ...end });
      if (late) await send(token, { ...report, sentAt: turn });
      const [, handoff, ...more] = handoffs(relay, work);
      assert.deepEqual([more.length, handoff?.automatic, active(relay, work)], [0, 1, []], `${name}, ${late ? "late" : "in order"}`);
      assert.match(handoff.resume_instructions, /Search works.*Run pnpm seed first/, name);
    }
  }
});

test("what couldn't be told before a resume, or was told after all, still leaves the agent's handoff the latest", async () => {
  const helper = { agentId: "helper", folder: "elsewhere" };
  const partial = { state: state({ branch: "", commit: null }) };
  for (const [name, before, after] of [["before", [partial, helper], []], ["then in full", [], [partial, { state: state() }]]] as const) {
    const { relay, token, db } = await setup();
    const { work } = await claim(relay, token, "Search", { state: state() });
    await relay.call(token, "leave_handoff", { id: work, ...words });
    for (const report of before) await send(token, report);
    await send(token, { stopped: "ended", open: true });
    await resume(db, relay);
    for (const report of after) await send(token, report);
    // A helper in the session's own folder is seen by the session's own reports.
    await send(token, { agentId: "helper" });
    await send(token, { stopped: "ended" });
    assert.deepEqual([handoffs(relay, work).map((row) => row.summary), active(relay, work)], [["Search works"], []], name);
  }
});

test("news after a look that brought nothing still gives a handoff, but never over a newer claim's", async () => {
  for (const taken of [false, true]) {
    const { relay, token, db } = await setup();
    const { work } = await claim(relay, token, "Search", { state: state() });
    await relay.call(token, "leave_handoff", { id: work, ...words });
    await send(token, { stopped: "ended" });
    await resume(db, relay);
    const turn = tick();
    await send(token, { stopped: "ended" });
    if (taken) {
      await take(relay, token, work);
      await relay.call(token, "leave_handoff", { id: work, summary: "Newer" });
    }
    await send(token, lastTurn(turn));
    const latest = handoffs(relay, work).at(-1);
    assert.deepEqual([handoffs(relay, work).length, latest.summary === "Newer", latest.automatic], [2, taken, taken ? 0 : 1]);
  }
});

test("in one folder, a subagent's commit stays off the main session's task, and the other way round", async () => {
  const [ours, theirs] = [{ id: B, subject: "Main's" }, { id: C, subject: "Sub's" }];
  for (const mainFirst of [true, false]) {
    const { relay, token } = await setup();
    const main = await claim(relay, token, "Main", { state: state() });
    const sub = await claim(relay, token, "Sub", { agentId: "sub", state: state() });
    const makers = [{ commit: ours, agentId: undefined }, { commit: theirs, agentId: "sub" }];
    const seen: Array<{ id: string; subject: string }> = [];
    for (const { commit, agentId } of mainFirst ? makers : [...makers].reverse()) {
      seen.unshift(commit);
      for (const who of [agentId, agentId ? undefined : "sub"]) await send(token, { agentId: who, state: state({ commit: commit.id, commits: [...seen] }) });
    }
    assert.deepEqual([commitsLogged(relay, main.work), commitsLogged(relay, sub.work)], [["Main's"], ["Sub's"]]);
    await send(token, { stopped: "ended" });
    const [[a], [b]] = [handoffs(relay, main.work), handoffs(relay, sub.work)];
    assert.deepEqual([factCommits(relay, main.work), a.git_commit], [["Main's"], B]);
    assert.deepEqual([factCommits(relay, sub.work), b.git_commit], [["Sub's"], C]);
  }
});

test("the facts say whose commit it was, also when its own report comes last", async () => {
  const { relay, token } = await setup();
  const main = await claim(relay, token, "Main", { state: state() });
  const sub = await claim(relay, token, "Sub", { agentId: "sub", state: state() });
  const made = tick();
  const after = state({ commit: C, commits: [{ id: C, subject: "Sub's" }] });
  await send(token, { state: after });
  await send(token, { agentId: "sub", sentAt: made, state: after });
  assert.deepEqual(commitsLogged(relay, sub.work), ["Sub's"]);
  await send(token, { stopped: "ended" });
  assert.deepEqual([handoffs(relay, main.work)[0].facts.commits, handoffs(relay, sub.work)[0].facts.commits.length], [[], 1]);
});

test("a subagent's checks since its claim are its task's, whatever order reports arrive in", async () => {
  const { relay, token } = await setup();
  const main = await claim(relay, token, "Main", { state: state() });
  const before = tick();
  const sub = await take(relay, token, await task(relay, token, "Sub"));
  const [at, ranAt, later] = [tick(), tick(), tick()];
  const failed = { agentId: "sub", sentAt: later, checks: [check("types", ranAt, { kind: "types", shown: "pnpm typecheck", core: "pnpm typecheck", result: "failed" })] };
  await send(token, failed);
  await send(token, { agentId: "sub", sentAt: at, claimed: sub, state: state() });
  await send(token, failed);
  // From before its claim, and late: the main session's, as if it had come in time.
  const early = { agentId: "sub", sentAt: before, checks: [check("early", before)] };
  await send(token, early);
  await send(token, early);
  await send(token, { agentId: "sub", checks: [check("full", tick())] });
  const rows = all(relay, `SELECT c.tool_use_id AS id, c.work_item_id AS work, c.agent_id AS agent, r.agent_id AS run, c.ran_at - r.clock_offset AS at
    FROM run_checks c JOIN agent_runs r ON r.id = c.run_id ORDER BY at`);
  assert.deepEqual(rows.map(({ at: _, ...row }) => row), [
    { id: "early", work: main.work, agent: "sub", run: "" },
    { id: "types", work: sub.work, agent: "sub", run: "sub" },
    { id: "full", work: sub.work, agent: "sub", run: "sub" },
  ]);
  assert.deepEqual([rows[0].at, rows[1].at], [before, ranAt]);
  const checks = all(relay, "SELECT * FROM run_checks WHERE work_item_id = ?", sub.work).map((row) => ({
    checkId: row.check_id, shown: row.shown, core: row.core, subdir: row.subdir, kind: row.kind, full: Boolean(row.full), whole: Boolean(row.whole),
    result: row.result, why: row.why, contentId: row.content_id, listed: row.listed, ranAt: row.ran_at,
  }));
  const proof = decideProof({ checks, contentId: "content-1", required: [], fresh: true });
  assert.deepEqual([proof.verdict, proof.reason], ["unverified", "pnpm typecheck failed and hasn't passed since."]);
});

test("a subagent's claim, its check and its end settle the same way in every order", async () => {
  const { relay, token } = await setup();
  for (const [first, other] of [["claimed", "check"], ["check", "claimed"], ["claimed", "ended"], ["ended", "claimed"]]) {
    await everyOrder(relay, async () => {
      const session = `s-${tick()}`;
      await send(token, { session });
      const sub = await take(relay, token, await task(relay, token));
      const [at, ranAt, endAt] = [tick(), tick(), tick()];
      const reports: Record<string, () => Promise<void>> = {
        claimed: () => send(token, { session, agentId: "sub", sentAt: at, claimed: sub, state: state() }),
        check: () => send(token, { session, agentId: "sub", sentAt: endAt, checks: [check(`t-${session}`, ranAt)] }),
        ended: () => send(token, { session, agentId: "sub", sentAt: endAt, stopped: "ended" }),
      };
      return {
        first: reports[first],
        other: reports[other],
        check: () => {
          const ends = first === "ended" || other === "ended";
          assert.equal(active(relay, sub.work).length, ends ? 0 : 1);
          assert.deepEqual([run(relay, "sub", session).stopped, run(relay, "", session).stopped], [ends ? "ended" : null, null]);
          if (!ends) assert.deepEqual(all(relay, "SELECT work_item_id FROM run_checks WHERE tool_use_id = ?", `t-${session}`), [{ work_item_id: sub.work }]);
        },
      };
    });
  }
});

test("a subagent that ended before it claimed keeps the claim, and without a claim it ends nothing", async () => {
  const { relay, token } = await setup();
  const main = await claim(relay, token, "Main");
  await send(token, { agentId: "sub", stopped: "ended" });
  const sub = await claim(relay, token, "Sub", { agentId: "sub" });
  assert.deepEqual([active(relay, main.work), active(relay, sub.work)], [[main.session], [sub.session]]);
  await send(token, { agentId: "sub", stopped: "ended" });
  assert.deepEqual([active(relay, main.work), active(relay, sub.work), run(relay).stopped], [[main.session], [], null]);
});

test("an end from before the resume leaves the session and the claim it still held alone", async () => {
  const { relay, token, db } = await setup();
  const main = await claim(relay, token, "Main", { state: state() });
  const sub = await claim(relay, token, "Sub", { agentId: "sub" });
  const end = tick();
  assert.deepEqual(await resume(db, relay), {});
  assert.deepEqual(active(relay, main.work), [main.session]);
  await send(token, { sentAt: end, stopped: "ended" });
  assert.deepEqual([run(relay).stopped, active(relay, main.work), handoffs(relay, main.work)], [null, [main.session], []]);
  // Its subagents didn't come back with it.
  assert.deepEqual([run(relay, "sub").stopped, active(relay, sub.work)], ["ended", []]);
  await send(token, { stopped: "ended" });
  assert.deepEqual([run(relay).stopped, active(relay, main.work)], ["ended", []]);
});

test("a late check for an earlier task reaches the handoff that task got, with the git state of its time", async () => {
  const { relay, token } = await setup();
  const first = await claim(relay, token, "First", { state: state({ uncommitted: ["a.ts"] }), checks: [check("one", tick())] });
  const [ranAt, turn, ranLast] = [tick(), tick(), tick()];
  await claim(relay, token, "Second");
  const [before] = handoffs(relay, first.work);
  await send(token, {
    sentAt: turn, checks: [check("lint", ranAt, { shown: "pnpm lint", result: "failed" })],
    state: state({ branch: "feat", commit: B, commits: [{ id: B, subject: "One" }], files: ["a.ts"], uncommitted: ["left.ts"] }),
  });
  const [after, ...more] = handoffs(relay, first.work);
  assert.equal(more.length, 0);
  assert.deepEqual([after.git_branch, after.git_commit, after.files_touched], ["feat", B, '["a.ts"]']);
  assert.deepEqual([after.facts.branch, after.facts.uncommitted, after.facts.commits.length, after.facts.stopped], ["feat", ["left.ts"], 1, null]);
  const shown = (row: any) => row.facts.checks.map((entry: any) => [entry.shown, entry.result, entry.ranOn]).sort();
  assert.deepEqual(shown(after), [["pnpm lint", "failed", "current"], ["pnpm test", "passed", "current"]]);
  assert.deepEqual([after.summary, after.created_at], [before.summary, before.created_at]);
  // The second task's state says nothing about the first one.
  await send(token, { state: state({ branch: "second", uncommitted: ["second.ts"], contentId: "content-2" }), stopped: "limit" });
  // A faster report corrects the clock, which moves the stored checks a little.
  relay.sqlite.exec("UPDATE agent_runs SET clock_offset = clock_offset - 3; UPDATE run_checks SET ran_at = ran_at - 3");
  await send(token, { sentAt: ranLast, checks: [check("types", ranLast, { shown: "pnpm typecheck" })] });
  const [last] = handoffs(relay, first.work);
  assert.deepEqual([last.facts.branch, last.facts.uncommitted, last.facts.checks.length], ["feat", ["left.ts"], 3]);
  assert.deepEqual(shown(last).filter(([name]: any) => name !== "pnpm typecheck"), shown(after));
  // The code is only known as it was for the second task, so nothing says on which code this one ran.
  assert.deepEqual(shown(last).filter(([name]: any) => name === "pnpm typecheck"), [["pnpm typecheck", "passed", "unknown"]]);
});

test("a late check doesn't wipe what the handoff knew, when git answers only partly for the next task", async () => {
  const { relay, token } = await setup();
  const partly = () => send(token, { state: state({ branch: "", commit: null, contentId: "content-2" }) });
  const shown = (work: string) => handoffs(relay, work)[0].facts.checks.map((row: any) => [row.shown, row.ranOn]).sort();
  const lint = (id: string, at: number) => check(id, at, { shown: "pnpm lint", contentId: "content-0" });
  // Two that look the same once trimmed, on different code and a moment apart.
  const twins = (at: number) => [check(`a${at}`, at - 1, { shown: "pnpm e2e", contentId: "content-0" }), check(`b${at}`, at, { shown: "pnpm e2e" })];
  const first = await claim(relay, token, "First", { state: state(), checks: [...twins(tick()), check("one", tick()), lint("two", tick())] });
  const late = tick();
  await claim(relay, token, "Second");
  const known = [["pnpm lint", "older"], ["pnpm test", "current"]];
  assert.deepEqual(shown(first.work), [["pnpm e2e", "current"], ["pnpm e2e", "older"], ...known]);
  await partly();
  // The clock is corrected as well, which moves the stored times a little.
  relay.sqlite.exec("UPDATE agent_runs SET clock_offset = clock_offset - 3; UPDATE run_checks SET ran_at = ran_at - 3");
  await send(token, { sentAt: late, checks: [check("types", late, { shown: "pnpm typecheck" })] });
  // The two that look the same can't be told apart by their times any more.
  assert.deepEqual(shown(first.work), [["pnpm e2e", "unknown"], ["pnpm e2e", "unknown"], ...known, ["pnpm typecheck", "unknown"]]);

  // With newer facts than the handoff had, what was current then may not be any more.
  const third = await claim(relay, token, "Third");
  await send(token, { state: state(), checks: [...twins(tick()), check("three", tick()), lint("four", tick())] });
  const turn = tick();
  await claim(relay, token, "Fourth");
  await partly();
  await send(token, { sentAt: turn, state: state({ uncommitted: ["a.ts"], contentId: "content-3" }), checks: [check("five", turn, { shown: "pnpm typecheck" })] });
  assert.deepEqual(handoffs(relay, third.work)[0].facts.uncommitted, ["a.ts"]);
  assert.deepEqual(shown(third.work), [["pnpm e2e", "older"], ["pnpm e2e", "unknown"], ["pnpm lint", "older"], ["pnpm test", "unknown"], ["pnpm typecheck", "unknown"]]);
});

test("two late reports for an earlier task that cross are both kept", async () => {
  const { relay, token } = await setup();
  for (const swap of [true, false]) {
    await everyOrder(relay, async () => {
      const session = `s-${tick()}`;
      const one = await take(relay, token, await task(relay, token));
      await send(token, { session, claimed: one, state: state() });
      const [ranAt, turn, ranLast] = [tick(), tick(), tick()];
      await send(token, { session, claimed: await take(relay, token, await task(relay, token)) });
      const withState = () => send(token, { session, sentAt: turn, checks: [check("lint", ranAt)], state: state({ branch: "feat" }) });
      const without = () => send(token, { session, sentAt: ranLast, checks: [check("types", ranLast)] });
      return {
        first: swap ? without : withState,
        other: swap ? withState : without,
        check: () => {
          const [{ facts }] = handoffs(relay, one.work);
          assert.deepEqual([facts.branch, facts.checks.length], ["feat", 2]);
        },
      };
    });
  }
});

test("a resume that crosses a late claim points the run at one task and that task's claim", async () => {
  const { relay, token, db } = await setup();
  const first = await claim(relay, token, "First", { state: state() });
  const second = await take(relay, token, await task(relay, token, "Second"));
  const at = tick();
  await send(token, { stopped: "ended" });
  restart(relay);
  const row = await runRow(db, relay);
  await send(token, { sentAt: at, claimed: second });
  await resumeRun(db, row);
  const { work_item_id: work, session_id: session } = run(relay);
  assert.deepEqual([work, active(relay, work)], [first.work, [session]]);
});

test("leave_handoff that crosses a takeover keeps the new claim", async () => {
  const { relay, token } = await setup();
  const kept = new Set<boolean>();
  await everyOrder(relay, async () => {
    const work = await task(relay, token);
    const { session } = await take(relay, token, work);
    let theirs = "";
    return {
      first: () => relay.call(token, "leave_handoff", { id: work, summary: "Mine" }),
      other: async () => void (theirs = (await take(relay, token, work, { takeover: true, agent: "Codex" })).session),
      check: () => {
        // A takeover before the handoff has read anything is simply the claim it then ends.
        const mine = handoffs(relay, work).find((row) => row.summary === "Mine").session_id === session;
        kept.add(mine);
        assert.deepEqual(active(relay, work), mine ? [theirs] : []);
      },
    };
  });
  assert.ok(kept.has(true));
});

test("at a usage limit a subagent's task can be taken over at once too", async () => {
  const { relay, token } = await setup();
  await claim(relay, token, "Main");
  const { work } = await claim(relay, token, "Sub", { agentId: "sub", state: state() });
  await send(token, { stopped: "limit" });
  assert.match((await relay.call(token, "claim_work", { id: work })).error!, /It stopped at a usage limit\. Claim again with takeover: true/);
  await send(token);
  assert.match((await relay.call(token, "claim_work", { id: work })).error!, /Ask the user/);
  await send(token, { stopped: "limit" });
  await take(relay, token, work, { takeover: true });
  assert.equal(handoffs(relay, work)[0].facts.stopped, "limit");
});

test("facts hold only what the privacy section allows", async () => {
  const { relay, token } = await setup();
  const { work } = await claim(relay, token, "Search", { state: state(), checks: [check("t1", tick())] });
  await send(token, { stopped: "ended" });
  const { facts } = handoffs(relay, work)[0];
  assert.deepEqual(Object.keys(facts).sort(), ["at", "branch", "checks", "commit", "commits", "files", "shared", "stopped", "uncommitted", "unpushed"]);
  assert.deepEqual(Object.keys(facts.checks[0]).sort(), ["full", "ranAt", "ranOn", "result", "shown", "subdir"]);
});

test("a claim and an end take few round trips", async () => {
  const { relay, token } = await setup();
  await send(token, { state: state() });
  const claimed = [await take(relay, token, await task(relay, token)), await take(relay, token, await task(relay, token))];
  const count = async (over: Record<string, unknown>) => {
    const from = relay.trips();
    await send(token, over);
    return relay.trips() - from;
  };
  assert.equal(await count({ claimed: claimed[0] }), 6);
  // Each claim that needs a handoff adds a read and a write.
  assert.equal(await count({ claimed: claimed[1] }), 8);
  assert.equal(await count({ stopped: "ended" }), 8);
  assert.equal(await count({ stopped: "ended" }), 6);
  // Only news for an ended run costs more.
  assert.equal(await count({}), 6);
  assert.equal(await count({ state: state() }), 8);
});
