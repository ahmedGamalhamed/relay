import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

const { handleApi } = await import("../apps/web/src/lib/api.ts");
const { READ_ONLY_REFUSAL } = await import("../apps/web/src/lib/access.ts");

type Relay = ReturnType<typeof startRelay>;
const REPO = "https://github.com/acme/app.git";
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

async function setup() {
  const relay = startRelay();
  await relay.devSignIn();
  await relay.addProject();
  const { token } = await relay.token();
  return { relay, token };
}

// A request from the plugin: a token and no cookie.
async function send(token: string | null, body: unknown, headers: Record<string, string> = {}) {
  const res = await handleApi(
    new Request("https://relay.test/api/agent/report", {
      method: "POST",
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json", ...headers },
      body: typeof body === "string" || body instanceof ReadableStream ? body : JSON.stringify(body),
      ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
    } as RequestInit),
    "agent/report",
  );
  return { status: res.status, body: (await res.json()) as any };
}

// The script's times never repeat or go back within a session.
let last = 0;
const tick = () => (last = Math.max(Date.now(), last + 1));
const report = (over: Record<string, unknown> = {}) => ({ v: "1.0.0", agent: "claude-code", session: "s1", sentAt: tick(), ...over });
/** Marks commits as made in the folder just now, as the plugin does, unless they say otherwise. */
const made = (commits: any[] = [], branch: unknown = "main", at = tick()) => commits.map((commit) => ({ made: { at, branch, wrote: at }, ...commit }));
const state = ({ commits, ...over }: Record<string, any> = {}) => ({
  repo: REPO, branch: "main", commit: A, files: [], uncommitted: [], unpushed: 0, contentId: "content-1", ...over,
  commits: made(commits, over.branch),
});
const check = (over: Record<string, unknown> = {}) => ({
  toolUseId: "toolu_1", checkId: "k1", shown: "pnpm test", core: "pnpm test", subdir: "", kind: "test", full: true, whole: true,
  result: "passed", why: null, contentId: "content-1", listed: null, ranAt: Date.now(), ...over,
});

const all = (relay: Relay, sql: string, ...params: any[]) =>
  relay.sqlite.prepare(sql).all(...params).map((row) => ({ ...(row as Record<string, any>) }));
const runs = (relay: Relay) => all(relay, "SELECT * FROM agent_runs ORDER BY started_at, rowid");
const run = (relay: Relay) => runs(relay)[0];
const saved = (relay: Relay) => JSON.parse(run(relay).state);
const checks = (relay: Relay) => all(relay, "SELECT * FROM run_checks ORDER BY rowid");
const commitsLogged = (relay: Relay) => all(relay, "SELECT body FROM activity WHERE kind = 'commit' ORDER BY rowid").map((row) => row.body);
const set = (relay: Relay, values: Record<string, string | number>) =>
  relay.sqlite
    .prepare(`UPDATE agent_runs SET ${Object.keys(values).map((name) => `${name} = ?`).join(", ")}`)
    .run(...Object.values(values));

// Claims a task over MCP and reports it, as the script does.
async function claim(relay: Relay, token: string) {
  const made = await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" });
  const { data } = await relay.call(token, "claim_work", { id: made.data.id });
  await send(token, report({ claimed: { work: made.data.id, session: data.session } }));
  return made.data.id as string;
}

test("a first report creates a run under the project with that remote", async () => {
  const { relay, token } = await setup();
  const before = Date.now();
  const res = await send(token, report({ machine: "studio", folder: "f0ld3r", state: state({ uncommitted: ["a.ts"] }) }));
  assert.deepEqual([res.status, res.body], [200, { ok: true }]);
  const row = run(relay);
  assert.equal(row.project_id, all(relay, "SELECT id FROM projects")[0].id);
  assert.deepEqual(
    [row.agent, row.agent_session_id, row.agent_id, row.machine, row.folder_hash, row.script_version, row.work_item_id, row.stopped],
    ["claude-code", "s1", "", "studio", "f0ld3r", "1.0.0", null, null],
  );
  assert.ok(row.started_at >= before && row.last_seen_at >= before);
  assert.deepEqual(saved(relay).uncommitted, ["a.ts"]);
  assert.equal(saved(relay).contentId, "content-1");
});

test("an unknown repo stores the run with no project and creates no project", async () => {
  const { relay, token } = await setup();
  assert.equal((await send(token, report({ state: state({ repo: "https://github.com/acme/other" }) }))).status, 200);
  assert.equal(run(relay).project_id, null);
  assert.equal(all(relay, "SELECT id FROM projects").length, 1);
});

test("a folder with no remote uses the project the script remembered", async () => {
  const { relay, token } = await setup();
  await send(token, report({ project: "app", state: state({ repo: null }) }));
  assert.equal(run(relay).project_id, all(relay, "SELECT id FROM projects")[0].id);
});

test("a reported claim is answered with its project, for a folder with no remote", async () => {
  const { relay, token } = await setup();
  const made = await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" });
  const { data } = await relay.call(token, "claim_work", { id: made.data.id });
  const claimed = { work: made.data.id, session: data.session };
  assert.deepEqual((await send(token, report({ claimed }))).body, { ok: true, project: "app" });
  assert.deepEqual((await send(token, report({ claimed: { ...claimed, session: "ses_unknown" } }))).body, { ok: true });
});

test("the folder's path and a login in the remote are never stored", async () => {
  const { relay, token } = await setup();
  await send(token, report({ state: state({ root: "C:/Users/sam/app", repo: "https://sam:p@SECRET@github.com/acme/app.git" }) }));
  assert.doesNotMatch(run(relay).state, /Users|SECRET|sam/);
  assert.equal(saved(relay).repo, "https://github.com/acme/app");
});

test("the same check sent twice is stored once", async () => {
  const { relay, token } = await setup();
  const one = check({ full: false, why: "piped", result: "unknown" });
  await send(token, report({ checks: [one] }));
  assert.equal((await send(token, report({ checks: [one, check({ checkId: "k2" })] }))).status, 200);
  assert.deepEqual(
    checks(relay).map((row) => [row.check_id, row.full, row.whole, row.result, row.why, row.work_item_id]),
    [["k1", 0, 1, "unknown", "piped", null], ["k2", 1, 1, "passed", null, null]],
  );
});

test("a check carries the task the session had when it arrived", async () => {
  const { relay, token } = await setup();
  await send(token, report());
  const work = await claim(relay, token);
  await send(token, report({ checks: [check()] }));
  assert.equal(checks(relay)[0].work_item_id, work);
});

test("a report with agentId counts for the main run, unless that subagent has its own", async () => {
  const { relay, token } = await setup();
  await send(token, report({ agentId: "sub-1", checks: [check()] }));
  assert.deepEqual(runs(relay).map((row) => row.agent_id), [""]);
  assert.equal(checks(relay)[0].run_id, run(relay).id);

  relay.sqlite
    .prepare(`INSERT INTO agent_runs (id, workspace_id, agent, agent_session_id, agent_id, claims, script_version, started_at, last_seen_at) SELECT 'own', workspace_id, agent, agent_session_id, 'sub-2', '[{"at":0}]', script_version, started_at, last_seen_at FROM agent_runs`)
    .run();
  await send(token, report({ agentId: "sub-2", checks: [check({ toolUseId: "toolu_2" })], stopped: "ended" }));
  assert.equal(checks(relay)[1].run_id, "own");
  assert.deepEqual(runs(relay).map((row) => [row.agent_id, row.stopped]), [["", null], ["sub-2", "ended"]]);
});

test("a helper without its own run can't end or stop the main one", async () => {
  const { relay, token } = await setup();
  await send(token, report({ stopped: "limit" }));
  await send(token, report({ agentId: "helper", stopped: "ended" }));
  assert.equal(run(relay).stopped, "limit");
});

test("clocks that disagree are lined up", async () => {
  const { relay, token } = await setup();
  const ahead = Date.now() + 3_600_000;
  await send(token, report({ sentAt: ahead, checks: [check({ ranAt: ahead })] }));
  assert.ok(Math.abs(checks(relay)[0].ran_at - Date.now()) < 1000);
  assert.ok(Math.abs(run(relay).last_seen_at - Date.now()) < 1000);
  assert.equal(run(relay).state_at, ahead);
});

test("another workspace's token can neither read nor change the run", async () => {
  const { relay, token } = await setup();
  await send(token, report({ state: state(), checks: [check()] }));
  const project = run(relay).project_id;
  const mine = run(relay);

  await relay.devSignIn("other@example.com", "Other");
  const other = (await relay.token()).token;
  const res = await send(other, report({ project, state: state({ branch: "theirs" }), checks: [check({ result: "failed" })], stopped: "ended" }));
  assert.deepEqual(res.body, { ok: true });
  assert.deepEqual(run(relay), mine);
  const theirs = runs(relay)[1];
  assert.notEqual(theirs.workspace_id, mine.workspace_id);
  assert.equal(theirs.project_id, null);
  assert.deepEqual(checks(relay).map((row) => [row.run_id, row.result]), [[mine.id, "passed"], [theirs.id, "failed"]]);
});

test("no token gives 401, and a read-only one is refused and stores nothing", async () => {
  const { relay } = await setup();
  assert.equal((await send(null, report())).status, 401);
  assert.equal((await send("relay_nope", report())).status, 401);
  const readOnly = (await relay.token("Reader", "read")).token;
  const res = await send(readOnly, report({ state: state(), checks: [check()] }));
  assert.deepEqual([res.status, res.body], [403, { error: READ_ONLY_REFUSAL }]);
  assert.equal(runs(relay).length + checks(relay).length, 0);
});

test("over 64 KB gives 413, whatever the headers say", async () => {
  const { relay, token } = await setup();
  const big = JSON.stringify(report({ extra: "é".repeat(33_000) }));
  assert.ok(big.length < 65_536);
  assert.equal((await send(token, big)).status, 413);
  assert.equal((await send(token, big, { "content-length": "10" })).status, 413);
  assert.equal((await send(token, new Blob([big]).stream())).status, 413);
  assert.equal(runs(relay).length, 0);
});

test("a bad report gives 400 and stores nothing", async () => {
  const { relay, token } = await setup();
  const bad: unknown[] = [
    "not json", "null", "[]",
    report({ session: undefined }), report({ session: "  " }), report({ v: 1 }), report({ agent: undefined }),
    report({ sentAt: "now" }), report({ sentAt: undefined }),
    report({ agentId: 7 }), report({ machine: {} }), report({ folder: 1 }), report({ project: [] }),
    report({ state: "main" }), report({ state: state({ branch: 1 }) }), report({ state: state({ commit: "nothex" }) }),
    report({ state: state({ commits: [{ id: "x", subject: "y" }] }) }), report({ state: state({ files: [1] }) }),
    report({ state: state({ uncommitted: "a.ts" }) }), report({ state: state({ unpushed: "2" }) }),
    report({ state: state({ contentId: 5 }) }),
    ...["feat", { at: "now", branch: "feat", wrote: 1 }, { at: 1, wrote: 1 }, { at: 1, branch: "feat" }].map((made) => report({ state: state({ commits: [{ id: A, subject: "One", made }] }) })),
    report({ checks: {} }), report({ checks: [null] }),
    ...[
      { toolUseId: "" }, { checkId: 1 }, { shown: undefined }, { core: "" }, { subdir: null }, { kind: 2 }, { full: "yes" },
      { whole: 1 }, { result: "ok" }, { why: "tired" }, { contentId: 1 }, { listed: false }, { ranAt: "then" },
    ].map((over) => report({ checks: [check(), check(over)] })),
    report({ claimed: { work: "wrk_1" } }), report({ claimed: "wrk_1" }), report({ before: 3 }), report({ stopped: "tired" }), report({ stopped: "ended", open: "yes" }),
  ];
  for (const body of bad) assert.equal((await send(token, body)).status, 400, JSON.stringify(body));
  assert.equal(runs(relay).length + checks(relay).length, 0);
});

test("unknown extra fields are ignored, so newer scripts still work", async () => {
  const { relay, token } = await setup();
  const res = await send(token, report({ mood: "good", state: state({ stash: 2 }), checks: [check({ coverage: 90 })] }));
  assert.equal(res.status, 200);
  assert.equal(checks(relay).length, 1);
  assert.doesNotMatch(run(relay).state, /stash/);
});

test("a claim that doesn't exist is ignored", async () => {
  const { relay, token } = await setup();
  assert.equal((await send(token, report({ claimed: { work: "wrk_1", session: "ses_1" } }))).status, 200);
  assert.deepEqual([run(relay).work_item_id, run(relay).session_id], [null, null]);
});

test("commits and files are cut at 50, checks never, and long text is clamped", async () => {
  const { relay, token } = await setup();
  const many = <T,>(make: (i: number) => T) => Array.from({ length: 60 }, (_, i) => make(i));
  const res = await send(
    token,
    report({
      machine: "m".repeat(500),
      state: state({
        branch: "b".repeat(500),
        commits: many((i) => ({ id: i.toString(16).padStart(40, "0"), subject: i ? "s" : "s".repeat(500) })),
        files: many((i) => `${i}-${i ? "f" : "f".repeat(400)}`),
        uncommitted: many((i) => `u${i}`),
      }),
      checks: many((i) => check({ toolUseId: `t${i}` })),
    }),
  );
  assert.equal(res.status, 200);
  const kept = saved(relay);
  assert.deepEqual([kept.commits.length, kept.files.length, kept.uncommitted.length, checks(relay).length], [50, 50, 50, 60]);
  assert.deepEqual([kept.branch.length, kept.commits[0].subject.length, kept.files[0].length, run(relay).machine.length], [200, 200, 300, 100]);
});

test("a pass whose command was too long to keep whole can't count", async () => {
  const { relay, token } = await setup();
  const long = "x".repeat(2000);
  await send(
    token,
    report({
      checks: ["checkId", "shown", "core", "subdir", "listed"].flatMap((field, i) => [
        check({ toolUseId: `p${i}`, [field]: long }),
        check({ toolUseId: `f${i}`, [field]: long, result: "failed" }),
      ]),
    }),
  );
  assert.deepEqual(checks(relay).map((row) => row.result), Array(5).fill(["unknown", "failed"]).flat());
});

test("an older report never replaces a newer state or how it stopped, unless it ended, and its checks still count", async () => {
  const { relay, token } = await setup();
  const t = Date.now();
  await send(token, report({ sentAt: t, machine: "new", state: state({ branch: "newer" }), stopped: "error" }));
  const seen = run(relay).last_seen_at;
  await new Promise((done) => setTimeout(done, 5));
  await send(token, report({ sentAt: t - 1000, machine: "old", state: state({ branch: "older" }), checks: [check()] }));
  await send(token, report({ sentAt: t - 500, stopped: "limit" }));
  assert.deepEqual([saved(relay).branch, run(relay).stopped, run(relay).machine, run(relay).state_at], ["newer", "error", "new", t]);
  await send(token, report({ sentAt: t - 400, stopped: "ended" }));
  assert.deepEqual([run(relay).stopped, run(relay).state_at], ["ended", t]);
  assert.equal(checks(relay).length, 1);
  assert.ok(run(relay).last_seen_at > seen);
});

test("a late state is kept when nothing newer brought one", async () => {
  const { relay, token } = await setup();
  const t = Date.now();
  await send(token, report({ sentAt: t - 2000, state: state({ branch: "first" }) }));
  await send(token, report({ sentAt: t, stopped: "ended" }));
  await send(token, report({ sentAt: t - 1000, state: state({ branch: "last" }) }));
  assert.deepEqual([saved(relay).branch, run(relay).stopped], ["last", "ended"]);
});

test("a report without stopped clears limit and error, but not ended", async () => {
  const { relay, token } = await setup();
  for (const [stopped, after] of [["limit", null], ["error", null], ["ended", "ended"]]) {
    await send(token, report({ stopped }));
    assert.equal(run(relay).stopped, stopped);
    await send(token, report());
    assert.equal(run(relay).stopped, after);
  }
});

test("a partial state keeps the earlier facts and takes only its content id", async () => {
  const { relay, token } = await setup();
  await send(token, report({ state: state({ branch: "feat", files: ["a.ts"] }) }));
  await send(token, report({ state: state({ repo: null, branch: "", commit: null, unpushed: null, contentId: "content-2" }) }));
  assert.deepEqual(
    [saved(relay).branch, saved(relay).commit, saved(relay).files, saved(relay).repo, saved(relay).contentId],
    ["feat", A, ["a.ts"], "https://github.com/acme/app", "content-2"],
  );
  // With no content id either, the earlier one no longer says what is in the folder.
  await send(token, report({ state: state({ branch: "", commit: null, contentId: null }) }));
  assert.equal(saved(relay).contentId, null);
});

// A run that holds a task, ready for "before" reports.
const holding = (relay: Relay) => set(relay, { work_item_id: "wrk_1" });
const checkedAt = (relay: Relay) => run(relay).status_check_at as number | null;

test("before notes when the state was read, only when the run holds that task", async () => {
  const { relay, token } = await setup();
  await send(token, report());
  holding(relay);
  await send(token, report({ before: "wrk_other", state: state() }));
  assert.equal(checkedAt(relay), null);
  const sentAt = Date.now() + 3_600_000;
  await send(token, report({ before: "wrk_1", sentAt, state: state() }));
  assert.equal(checkedAt(relay), sentAt + run(relay).clock_offset);
  assert.ok(Math.abs(checkedAt(relay)! - Date.now()) < 1000);
  // A partial state says what is in the folder, so it counts too.
  await send(token, report({ before: "wrk_1", sentAt: sentAt + 10, state: state({ branch: "", commit: null }) }));
  assert.equal(checkedAt(relay), sentAt + 10 + run(relay).clock_offset);
});

test("before without a state leaves nothing for an earlier one to cover", async () => {
  const { relay, token } = await setup();
  await send(token, report());
  holding(relay);
  for (const without of [{}, { state: null }]) {
    await send(token, report({ before: "wrk_1", state: state() }));
    assert.ok(checkedAt(relay));
    await send(token, report({ before: "wrk_1", ...without }));
    assert.equal(checkedAt(relay), null);
  }
});

test("before without a state clears the check time even when a newer report overtook it", async () => {
  const { relay, token } = await setup();
  const t = Date.now() - 30_000;
  await send(token, report({ sentAt: t }));
  holding(relay);
  await send(token, report({ before: "wrk_1", sentAt: t + 10, state: state() }));
  await send(token, report({ sentAt: t + 20_001 }));
  await send(token, report({ before: "wrk_1", sentAt: t + 20_000, state: null }));
  assert.equal(checkedAt(relay), null);
});

test("a before report that arrives late says when its state was read", async () => {
  const { relay, token } = await setup();
  await send(token, report());
  holding(relay);
  const read = Date.now() - 300_000;
  // As after an earlier report that arrived at once.
  set(relay, { clock_offset: 0, state_at: read - 1000 });
  await send(token, report({ before: "wrk_1", sentAt: read, state: state() }));
  assert.ok(Math.abs(checkedAt(relay)! - read) < 1000);
});

test("an older before report leaves the check time alone", async () => {
  const { relay, token } = await setup();
  const t = Date.now();
  await send(token, report({ sentAt: t }));
  holding(relay);
  await send(token, report({ before: "wrk_1", sentAt: t + 10, state: state() }));
  const checked = checkedAt(relay);
  await send(token, report({ before: "wrk_1", sentAt: t + 5, state: state() }));
  await send(token, report({ before: "wrk_1", sentAt: t + 5 }));
  assert.equal(checkedAt(relay), checked);
});

test("the check time moves with the checks when the clock offset gets smaller", async () => {
  const { relay, token } = await setup();
  const slow = Date.now() - 30_000;
  await send(token, report({ sentAt: slow }));
  holding(relay);
  await send(token, report({ before: "wrk_1", sentAt: slow + 1, state: state(), checks: [check({ ranAt: slow })] }));
  await send(token, report({ sentAt: Date.now() }));
  assert.equal(checkedAt(relay)! - ran(relay).toolu_1, 1);
  assert.ok(Math.abs(checkedAt(relay)! - slow) < 1000);
});

test("a helper in another folder can't leave an earlier before standing", async () => {
  const { relay, token } = await setup();
  await send(token, report({ folder: "main" }));
  holding(relay);
  await send(token, report({ folder: "main", before: "wrk_1", state: state() }));
  await send(token, report({ agentId: "h", folder: "wt", before: "wrk_1", state: state() }));
  assert.equal(checkedAt(relay), null);
});

test("new commits go to the claimed task's checkpoint and activity once", async () => {
  const { relay, token } = await setup();
  // Made before the claim, so they aren't this task's.
  await send(token, report({ state: state({ commits: [{ id: A, subject: "Earlier" }] }) }));
  await claim(relay, token);
  const commits = [{ id: C, subject: "Third" }, { id: B, subject: "Second" }, { id: A, subject: "Earlier" }];
  const next = report({ machine: "studio", state: state({ branch: "feat", commit: C, commits, files: ["a.ts"] }) });
  await send(token, next);
  await send(token, next);
  assert.deepEqual(commitsLogged(relay), [`${B.slice(0, 7)} Second`, `${C.slice(0, 7)} Third`]);
  const [point] = all(relay, "SELECT * FROM checkpoints");
  assert.deepEqual(
    [point.git_commit, point.git_branch, point.subject, point.commits, point.files_touched, point.machine],
    [C, "feat", "Third", 2, '["a.ts"]', "studio"],
  );
});

test("a commit already stored by the git hook isn't added to the activity twice", async () => {
  const { relay, token } = await setup();
  await send(token, report());
  await claim(relay, token);
  const hook = (commit: string, subject: string) =>
    handleApi(
      new Request("https://relay.test/api/checkpoint", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ repo: REPO, branch: "main", commit, subject, files: [] }),
      }),
      "checkpoint",
    );
  await hook(A, "One");
  await send(token, report({ state: state({ commits: [{ id: B, subject: "Two" }, { id: A, subject: "One" }] }) }));
  // The hook is late with the earlier commit, then with the later one.
  await hook(A, "One");
  assert.deepEqual(await (await hook(B, "Two")).json(), { recorded: true, work: run(relay).work_item_id });
  assert.deepEqual(commitsLogged(relay), [`${A.slice(0, 7)} One`, `${B.slice(0, 7)} Two`]);
  assert.equal(all(relay, "SELECT commits FROM checkpoints")[0].commits, 2);
});

test("a commit that isn't marked as made in the folder is stored, but isn't the task's", async () => {
  const { relay, token } = await setup();
  await send(token, report());
  await claim(relay, token);
  const pulled = [{ id: B, subject: "Pulled", made: null }, { id: A, subject: "Older plugin", made: undefined }];
  assert.equal((await send(token, report({ state: state({ commits: pulled }) }))).status, 200);
  assert.deepEqual(saved(relay).commits, [{ id: B, subject: "Pulled" }, { id: A, subject: "Older plugin" }]);
  assert.deepEqual([commitsLogged(relay), all(relay, "SELECT * FROM checkpoints").length], [[], 0]);
});

test("commits are left alone once the handoff has ended the claim", async () => {
  const { relay, token } = await setup();
  await send(token, report());
  await claim(relay, token);
  relay.sqlite.prepare("UPDATE sessions SET status = 'ended'").run();
  await send(token, report({ state: state({ commits: [{ id: A, subject: "One" }] }) }));
  assert.deepEqual(commitsLogged(relay), []);
  assert.equal(all(relay, "SELECT * FROM checkpoints").length, 0);
});

test("a report takes few round trips, because hooks give up after a few seconds", async () => {
  const { relay, token } = await setup();
  const first = report({ state: state(), checks: [check()] });
  await send(token, first);
  const count = async (body: unknown) => {
    const from = relay.trips();
    assert.equal((await send(token, body)).status, 200);
    return relay.trips() - from;
  };
  // The token takes 4, then one read and one write.
  assert.equal(await count(report({ state: state(), checks: Array.from({ length: 50 }, (_, i) => check({ toolUseId: `t${i}` })) })), 6);
  await claim(relay, token);
  assert.equal(await count(report({ state: state() })), 6);
  // A new commit adds the claim, the activity and the checkpoint's read and write.
  assert.equal(await count(report({ state: state({ commits: [{ id: B, subject: "Two" }] }) })), 10);
});

const ran = (relay: Relay) =>
  Object.fromEntries(all(relay, "SELECT tool_use_id, ran_at FROM run_checks").map((row) => [row.tool_use_id, row.ran_at as number]));

test("a pass delivered late stays older than a failure that came after it", async () => {
  const { relay, token } = await setup();
  const failed = Date.now();
  await send(token, report({ sentAt: failed, checks: [check({ toolUseId: "fail", result: "failed", ranAt: failed })] }));
  // Run 10 seconds before the failure, and 30 seconds on the way.
  const passed = Date.now() - 30_000;
  await send(token, report({ sentAt: passed, checks: [check({ toolUseId: "pass", ranAt: passed })] }));
  assert.ok(ran(relay).pass < ran(relay).fail);
});

test("a slow first report followed by a quick one keeps the order", async () => {
  const { relay, token } = await setup();
  const first = Date.now() - 30_000;
  await send(token, report({ sentAt: first, checks: [check({ toolUseId: "first", ranAt: first })] }));
  const slow = run(relay).clock_offset;
  await send(token, report({ sentAt: Date.now(), checks: [check({ toolUseId: "second", ranAt: first + 20_000 })] }));
  assert.equal(ran(relay).second - ran(relay).first, 20_000);
  assert.ok(Math.abs(ran(relay).first - first) < 1000);
  assert.ok(slow >= 30_000 && run(relay).clock_offset < 1000);
  // A slow one again changes nothing that is stored.
  const stored = ran(relay);
  await send(token, report({ sentAt: first, checks: [check({ toolUseId: "first", ranAt: first })] }));
  assert.deepEqual(ran(relay), stored);
});

test("a subagent's own run keeps its own clock offset", async () => {
  const { relay, token } = await setup();
  await send(token, report({ sentAt: Date.now() - 30_000 }));
  relay.sqlite
    .prepare(`INSERT INTO agent_runs (id, workspace_id, agent, agent_session_id, agent_id, claims, script_version, started_at, last_seen_at) SELECT 'own', workspace_id, agent, agent_session_id, 'sub', '[{"at":0}]', script_version, started_at, last_seen_at FROM agent_runs`)
    .run();
  const sentAt = Date.now() - 60_000;
  await send(token, report({ agentId: "sub", sentAt, checks: [check({ toolUseId: "sub", ranAt: sentAt })] }));
  const before = ran(relay).sub;
  assert.ok(Math.abs(before - Date.now()) < 1000);
  await send(token, report({ sentAt: Date.now() }));
  assert.equal(ran(relay).sub, before);
});

test("a helper in another folder adds its checks but none of its facts", async () => {
  const { relay, token } = await setup();
  await send(token, report({ folder: "main", state: state() }));
  const work = await claim(relay, token);
  const theirs = state({ branch: "worktree", contentId: "content-2", commits: [{ id: B, subject: "Theirs" }] });
  await send(token, report({ agentId: "helper", folder: "worktree", state: theirs, before: work, checks: [check()] }));
  await send(token, report({ agentId: "helper", state: theirs, before: work }));
  assert.deepEqual([saved(relay).branch, saved(relay).contentId, run(relay).folder_hash], ["main", "content-1", "main"]);
  assert.deepEqual([run(relay).status_check_at, commitsLogged(relay), checks(relay).length], [null, [], 1]);
  // From the same folder its facts are the run's, and the main session may move.
  await send(token, report({ agentId: "helper", folder: "main", state: state({ branch: "same" }), before: work }));
  assert.equal(saved(relay).branch, "same");
  assert.ok(run(relay).status_check_at);
  await send(token, report({ folder: "moved", state: state({ branch: "elsewhere" }) }));
  assert.deepEqual([saved(relay).branch, run(relay).folder_hash], ["elsewhere", "moved"]);
});

test("a partial state and a late full one each give their newest part", async () => {
  const { relay, token } = await setup();
  const t = Date.now();
  const partial = (sentAt: number, contentId: string | null) =>
    report({ sentAt, state: state({ repo: null, branch: "", commit: null, unpushed: null, contentId }) });
  const facts = () => [saved(relay).branch, saved(relay).files, saved(relay).contentId];
  await send(token, partial(t, "content-Y"));
  await send(token, report({ sentAt: t - 1000, state: state({ branch: "feat", files: ["a.ts"] }) }));
  assert.deepEqual(facts(), ["feat", ["a.ts"], "content-Y"]);
  // Older than the facts and the content id, so it changes neither.
  await send(token, report({ sentAt: t - 2000, state: state({ branch: "older", contentId: "content-old" }) }));
  await send(token, partial(t - 500, "content-old"));
  assert.deepEqual(facts(), ["feat", ["a.ts"], "content-Y"]);
  await send(token, partial(t + 1, null));
  await send(token, report({ sentAt: t - 500, state: state({ branch: "later", files: [] }) }));
  assert.deepEqual(facts(), ["later", [], null]);
  await send(token, report({ sentAt: t + 2, state: state({ branch: "last", contentId: "content-Z" }) }));
  assert.deepEqual(facts(), ["last", [], "content-Z"]);
});

test("a check can't have run after its report was made", async () => {
  const { relay, token } = await setup();
  const sentAt = Date.now();
  await send(token, report({ sentAt, checks: [check({ ranAt: sentAt + 3_600_000 })] }));
  assert.equal(ran(relay).toolu_1, sentAt + run(relay).clock_offset);
});

test("a long login is removed before the address is cut, and an empty content id is none", async () => {
  const { relay, token } = await setup();
  const repo = `https://oauth2:${"S3CRET".repeat(60)}@github.com/acme/app.git`;
  await send(token, report({ state: state({ repo, contentId: "" }), checks: [check({ contentId: "" })] }));
  assert.equal(saved(relay).repo, "https://github.com/acme/app");
  assert.ok(run(relay).project_id);
  assert.deepEqual([saved(relay).contentId, checks(relay)[0].content_id], [null, null]);
});

test("a commit reaches the checkpoint when the first write of it fails", async () => {
  const { relay, token } = await setup();
  await send(token, report());
  await claim(relay, token);
  relay.sqlite.exec("CREATE TRIGGER boom BEFORE INSERT ON checkpoints BEGIN SELECT RAISE(ABORT, 'boom'); END");
  const commits = report({ state: state({ commits: [{ id: B, subject: "Two" }] }) });
  await assert.rejects(send(token, commits));
  assert.deepEqual(commitsLogged(relay), []);
  relay.sqlite.exec("DROP TRIGGER boom");
  await send(token, commits);
  assert.deepEqual(commitsLogged(relay), [`${B.slice(0, 7)} Two`]);
  assert.equal(all(relay, "SELECT commits FROM checkpoints")[0].commits, 1);
});

test("a helper's ignored stop doesn't hide the main run's own", async () => {
  const { relay, token } = await setup();
  const t = Date.now();
  await send(token, report({ sentAt: t - 1000 }));
  await send(token, report({ sentAt: t, agentId: "h", stopped: "ended" }));
  await send(token, report({ sentAt: t - 5, stopped: "limit" }));
  assert.equal(run(relay).stopped, "limit");
});

test("a helper in another folder doesn't choose the run's project", async () => {
  const { relay, token } = await setup();
  await send(token, report({ folder: "main", state: state({ repo: null }) }));
  await send(token, report({ agentId: "h", folder: "wt", project: "app", state: state() }));
  assert.equal(run(relay).project_id, null);
});
