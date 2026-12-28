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

const SITE = "https://github.com/acme/site";

/** App (acme/app) and Site (acme/site), and what it takes to claim a ticket without a repo and to report that. */
async function withoutRepo() {
  const { relay, token } = await setup();
  assert.equal((await relay.api("repos", { method: "POST", body: { name: "Site", repoUrl: SITE } })).status, 201);
  const ticket = async (over: Record<string, unknown> = {}) => {
    const res = await relay.api("work", { method: "POST", body: { type: "task", title: "Search", status: "next", ...over } });
    assert.equal(res.status, 201);
    return ((await res.json()) as any).id as string;
  };
  /** Over MCP, before the plugin says anything. */
  const take = async (id: string, args: Record<string, unknown> = {}) => {
    const { data, error } = await relay.call(token, "claim_work", { id, agent: "Claude Code", ...args });
    assert.equal(error, undefined);
    return { work: id, session: data.session as string };
  };
  const tell = async (over: Record<string, unknown> = {}) => {
    const { status, body } = await send(token, report({ folder: "f1", ...over }));
    assert.equal(status, 200);
    return body;
  };
  const start = async (over: Record<string, unknown> = {}) => {
    const body = JSON.stringify(report({ folder: "f1", source: "startup", repo: REPO, ...over }));
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const res = await handleApi(new Request("https://relay.test/api/agent/start", { method: "POST", headers, body }), "agent/start");
    assert.equal(res.status, 200);
    return (await res.json()) as any;
  };
  /** A person gives the ticket a repo, or none. */
  const move = async (id: string, slug: string | null) => {
    const repoId = slug && all(relay, "SELECT id FROM projects WHERE slug = ?", slug)[0].id;
    assert.equal((await relay.api(`work/${id}`, { method: "PATCH", body: { repoId } })).status, 200);
  };
  const handOff = (id: string) => relay.call(token, "leave_handoff", { id, summary: "Half", nextAction: "Rest" });
  /** The ticket's repo, and those of its claims, oldest first. */
  const repos = (id: string) => [
    all(relay, "SELECT p.slug FROM work_items w LEFT JOIN projects p ON p.id = w.project_id WHERE w.id = ?", id)[0].slug,
    ...all(relay, "SELECT p.slug FROM sessions s LEFT JOIN projects p ON p.id = s.project_id WHERE s.work_item_id = ? ORDER BY s.started_at, s.rowid", id).map((row) => row.slug),
  ];
  const log = (id: string) => all(relay, "SELECT actor_name, body FROM activity WHERE work_item_id = ? AND kind = 'repo' ORDER BY rowid", id).map((row) => `${row.actor_name}: ${row.body}`);
  return { relay, token, ticket, take, tell, start, move, handOff, repos, log };
}

test("a claim through the plugin gives a ticket without a repo the session's repo", async () => {
  type World = Awaited<ReturnType<typeof withoutRepo>>;
  const ways: Record<string, (world: World, claimed: unknown) => Promise<any>> = {
    "a started session, without a state": async ({ start, tell }, claimed) => {
      await start();
      return tell({ claimed });
    },
    "the first that is heard of the session": ({ tell }, claimed) => tell({ claimed, state: state() }),
    "git answered too late for its facts": async ({ start, tell }, claimed) => {
      await start();
      return tell({ claimed, state: state({ repo: null, branch: "", commit: null }) });
    },
    "a subagent": async ({ start, tell }, claimed) => {
      await start();
      return tell({ claimed, agentId: "h", state: state() });
    },
    "a subagent, without a state": async ({ start, tell }, claimed) => {
      await start();
      return tell({ claimed, agentId: "h" });
    },
    "a subagent in a worktree": async ({ start, tell }, claimed) => {
      await start();
      return tell({ claimed, agentId: "h", folder: "wt", state: state() });
    },
  };
  for (const [what, report] of Object.entries(ways)) {
    const world = await withoutRepo();
    const id = await world.ticket();
    const claimed = await world.take(id);
    assert.deepEqual(world.repos(id), [null, null]);
    // The plugin takes a claim whose answer names a repo for one of ours.
    assert.deepEqual(await report(world, claimed), { ok: true, project: "app" }, what);
    assert.deepEqual(world.repos(id), ["app", "app"], what);
    assert.deepEqual(world.log(id), ["Claude Code: Repo set to App"], what);
    // Sent again, as when the answer was lost.
    assert.deepEqual(await report(world, claimed), { ok: true, project: "app" }, what);
    assert.deepEqual([world.repos(id), world.log(id).length], [["app", "app"], 1], what);
  }
});

test("the work of earlier claims on the ticket counts for the repo it gets", async () => {
  const { ticket, take, tell, start, handOff, repos } = await withoutRepo();
  const id = await ticket();
  await take(id);
  await handOff(id);
  await start();
  await tell({ claimed: await take(id), state: state() });
  assert.deepEqual(repos(id), ["app", "app", "app"]);
});

test("a claim without its folder's repo gives the ticket none, whatever the session's other folders are", async () => {
  type World = Awaited<ReturnType<typeof withoutRepo>>;
  const CONTENT_ONLY = { state: state({ repo: null, branch: "", commit: null }) };
  /** Each claim in turn, in a session that has worked on App in f1. */
  const inTurn = async (what: string, places: Array<Record<string, unknown>>, before: (world: World) => Promise<unknown> = async () => {}) => {
    const world = await withoutRepo();
    await world.start();
    await world.tell({ state: state() });
    await before(world);
    const ids: string[] = [];
    for (const place of places) {
      const id = await world.ticket();
      ids.push(id);
      const again = report({ folder: "f1", claimed: await world.take(id), ...place });
      for (let i = 0; i < 2; i++) assert.deepEqual(await world.tell(again), { ok: true }, what);
    }
    // Only now, as a later report mustn't fill it either.
    for (const id of ids) assert.deepEqual([world.repos(id), world.log(id)], [[null, null], []], what);
  };
  await inTurn("sent twice", [{ folder: "f2" }]);
  await inTurn("a second slow claim", [{ folder: "f2" }, { folder: "f2" }]);
  await inTurn("the content id alone", [{ folder: "f2", ...CONTENT_ONLY }, { folder: "f2", ...CONTENT_ONLY }]);
  await inTurn("no folder", [{ folder: undefined }, { folder: undefined, ...CONTENT_ONLY }]);
  await inTurn("a subagent", [{ folder: "f2", agentId: "h" }, { folder: undefined, agentId: "i" }]);
  await inTurn("checks from there", [{ folder: "f2" }], ({ tell }) => tell({ folder: "f2", checks: [check()] }));
  await inTurn("resumed in a repo that nobody knows", [{ folder: "f2" }], async ({ tell, start }) => {
    await tell({ stopped: "ended" });
    await start({ source: "resume", folder: "f2", repo: "https://github.com/acme/other" });
  });
});

test("a slow claim gives the repo that its own folder is known for", async () => {
  const { ticket, take, tell, start, repos } = await withoutRepo();
  const slow = async (place: Record<string, unknown>) => {
    const id = await ticket();
    await tell({ claimed: await take(id), ...place });
    return repos(id)[0];
  };
  await start();
  await tell({ stopped: "ended" });
  await start({ source: "resume", folder: "f2", repo: SITE });
  assert.deepEqual([await slow({ folder: "f2" }), await slow({ folder: "f1" }), await slow({ folder: "f1", agentId: "h" })], ["site", "app", "app"]);

  // Its remote changed. An older report that comes late doesn't bring the old one back.
  const late = report({ folder: "f4", state: state() });
  await tell({ folder: "f4", state: state({ repo: SITE }) });
  await tell(late);
  assert.equal(await slow({ folder: "f4" }), "site");

  // Nor when it was still so after that report was made, though nothing had changed.
  await tell({ folder: "f6", state: state({ repo: SITE }) });
  const between = report({ folder: "f6", state: state() });
  await tell({ folder: "f6", state: state({ repo: SITE }) });
  await tell(between);
  assert.equal(await slow({ folder: "f6" }), "site");

  // It is in a repo that nobody here knows since, or has no remote any more.
  for (const repo of ["https://github.com/acme/other", null]) {
    await tell({ folder: "f7", state: state() });
    await tell({ folder: "f7", state: state({ repo }) });
    assert.equal(await slow({ folder: "f7" }), null);
  }
});

test("the repo that a folder without a remote used last never fills a ticket's", async () => {
  type World = Awaited<ReturnType<typeof withoutRepo>>;
  const LOCAL = { folder: "f3", state: state({ repo: null }) };
  const opened = (world: World, project: string, source = "startup") => world.start({ folder: "f3", source, repo: undefined, project });
  const before: Record<string, (world: World) => Promise<unknown>> = {
    "a slow claim of App's ticket": async ({ relay, ticket, take, tell }) => {
      const id = await ticket({ repoId: all(relay, "SELECT id FROM projects WHERE slug = 'app'")[0].id });
      assert.deepEqual(await tell({ folder: "f3", claimed: await take(id) }), { ok: true, project: "app" });
    },
    "App in a new session's start": async (world) => assert.equal((await opened(world, "app")).project, "app"),
    "known as App, and then opened as Site": async (world) => {
      await opened(world, "app");
      assert.equal((await opened(world, "site", "compact")).project, "site");
    },
    "no remote first, and then opened as Site": async (world) => {
      await world.tell(LOCAL);
      await opened(world, "site", "compact");
    },
  };
  for (const v of ["0.1.0", "0.2.0", "0.3.0"]) {
    for (const [what, happens] of Object.entries(before)) {
      const world = await withoutRepo();
      await happens(world);
      const slug = /Site/.test(what) ? "site" : "app";
      for (const place of [{ ...LOCAL, project: slug }, { folder: "f3" }, { folder: "f3", project: slug }, { ...LOCAL, project: slug, agentId: "h" }]) {
        const id = await world.ticket();
        assert.deepEqual(await world.tell({ v, claimed: await world.take(id), ...place }), { ok: true }, what);
        assert.deepEqual([world.repos(id), world.log(id)], [[null, null], []], what);
      }
      // It still says which repo the run is of.
      assert.equal(all(world.relay, "SELECT p.slug FROM agent_runs r JOIN projects p ON p.id = r.project_id WHERE r.agent_id = ''")[0].slug, what.startsWith("known") ? "app" : slug, what);
      // The agent names the repo itself.
      const id = await world.ticket();
      const claimed = await world.take(id, { repo: "site" });
      assert.deepEqual(await world.tell({ v, claimed, ...LOCAL, project: slug }), { ok: true, project: "site" });
      assert.deepEqual(world.repos(id), ["site", "site"]);
    }
  }
});

test("a session keeps the repos of the 20 folders it was in last, no address of an unknown one, and every end", async () => {
  const { relay, ticket, take, tell, start, repos } = await withoutRepo();
  await start({ folder: "d0" });
  await tell({ folder: "d0", agentId: "h", stopped: "ended" });
  for (let i = 1; i <= 20; i++) await tell({ folder: `d${i}`, state: state({ repo: i % 2 ? SITE : "https://github.com/acme/PRIVATE" }) });
  await tell({ folder: "d1", state: state({ repo: SITE }) });
  await start({ folder: "d21", repo: "https://github.com/acme/PRIVATE" });
  await tell({ folder: "d21", stopped: "ended" });
  const { ends } = run(relay);
  assert.deepEqual(Object.keys(JSON.parse(ends)).sort(), ["", "h", "in:d1", ...Array.from({ length: 19 }, (_, i) => `in:d${i + 3}`)].sort());
  assert.doesNotMatch(ends, /PRIVATE|github/);
  for (const [folder, repo] of [["d0", null], ["d1", "site"], ["d4", null], ["d21", null]] as const) {
    const id = await ticket();
    await tell({ claimed: await take(id), folder });
    assert.equal(repos(id)[0], repo, folder);
  }
});

test("a repo with only the same name as the claim's never fills a ticket's, until it has the address", async () => {
  type World = Awaited<ReturnType<typeof withoutRepo>>;
  const repo = "https://github.com/stranger/docs";
  const ways: Record<string, (world: World, claimed: unknown) => Promise<unknown>> = {
    "a full state": ({ tell }, claimed) => tell({ claimed, state: state({ repo }) }),
    "a slow claim": async ({ tell }, claimed) => {
      await tell({ state: state({ repo }) });
      return tell({ claimed });
    },
    "a start alone": async ({ start, tell }, claimed) => {
      assert.equal((await start({ repo })).project, "docs");
      return tell({ claimed });
    },
  };
  for (const [way, tellClaim] of Object.entries(ways)) {
    const world = await withoutRepo();
    const { relay, token, ticket, take, tell, handOff, repos, log } = world;
    assert.equal((await relay.api("repos", { method: "POST", body: { name: "Docs" } })).status, 201);
    assert.equal((await relay.api("repos/docs", { method: "PATCH", body: { requireProof: true } })).status, 200);
    const id = await ticket();
    assert.deepEqual(await tellClaim(world, await take(id)), { ok: true }, way);
    assert.deepEqual([repos(id), log(id)], [[null, null], []], way);
    // The run is still of the one with that name, as its brief is.
    await tell({ checks: [check({ ranAt: tick() })], state: state({ repo }) });
    assert.equal(all(relay, "SELECT p.slug FROM agent_runs r JOIN projects p ON p.id = r.project_id")[0].slug, "docs", way);
    // The checks of that folder would be proof if the ticket were in Docs.
    await handOff(id);
    await tell({ before: id, state: state({ repo }) });
    assert.match((await relay.call(token, "mark_built", { id })).error!, /requires proof, and this ticket has no repo/, way);
    assert.deepEqual(all(relay, "SELECT status, proof, project_id FROM work_items WHERE id = ?", id), [{ status: "active", proof: null, project_id: null }], way);

    // open_project gives it the address, and from then on it is the folder's own.
    assert.equal((await relay.call(token, "open_project", { repoUrl: repo })).data.project.slug, "docs");
    const next = await ticket();
    assert.deepEqual(await tellClaim(world, await take(next)), { ok: true, project: "docs" }, way);
    assert.deepEqual(repos(next), ["docs", "docs"], way);
  }
});

test("a run from before folders were remembered gives a slow claim nothing, and the worker from then can use what is stored now", async () => {
  const { relay, ticket, take, tell, start, repos } = await withoutRepo();
  await start();
  await tell({ state: state() });
  const { ends, state: stored } = run(relay);
  // That worker compares the whole state to see whether a claim brought anything, so nothing may be added to it.
  assert.deepEqual(Object.keys(JSON.parse(stored)).sort(), [...Object.keys(state()), "at", "idAt"].sort());
  // This is how it adds an end.
  const [{ next }] = all(relay, `SELECT json_group_object(key, at) AS next FROM (SELECT key, max(value) AS at FROM (
    SELECT key, value FROM json_each(?) UNION ALL SELECT '', 5) GROUP BY key)`, ends);
  assert.deepEqual(JSON.parse(next), { ...JSON.parse(ends), "": 5 });

  set(relay, { ends: next });
  const known = await ticket();
  await tell({ claimed: await take(known) });
  assert.equal(repos(known)[0], "app");

  relay.sqlite.exec("UPDATE agent_runs SET ends = NULL");
  const id = await ticket();
  await tell({ claimed: await take(id) });
  assert.deepEqual(repos(id), [null, null]);
});

test("a claim gives the repo it was made in, which can be another than the session began in", async () => {
  const { relay, ticket, take, tell, start, repos } = await withoutRepo();
  await start();
  const moved = await ticket();
  await tell({ claimed: await take(moved), folder: "f2", state: state({ repo: SITE }) });
  assert.deepEqual(repos(moved), ["site", "site"]);

  // Git was too slow for this one, in the folder that the last state was about.
  const slow = await ticket();
  await tell({ claimed: await take(slow), folder: "f2" });
  assert.deepEqual(repos(slow), ["site", "site"]);

  // Nobody here knows these places.
  const unknown: Array<Record<string, unknown>> = [
    { folder: "f9" },
    { folder: "f3", state: state({ repo: null }) },
    { folder: "f3", state: state({ repo: "https://github.com/acme/other" }) },
    { folder: "f3" },
  ];
  for (const place of unknown) {
    const id = await ticket();
    assert.deepEqual(await tell({ claimed: await take(id), ...place }), { ok: true });
    assert.deepEqual(repos(id), [null, null], JSON.stringify(place));
  }
  assert.equal(all(relay, "SELECT id FROM projects").length, 2);
});

test("a claim never gives a ticket another workspace's repo", async () => {
  const { relay, ticket, take, tell, repos } = await withoutRepo();
  const id = await ticket();
  const claimed = await take(id);
  await relay.devSignIn("other@example.com", "Other");
  await relay.api("repos", { method: "POST", body: { name: "Theirs", repoUrl: "https://github.com/acme/theirs" } });
  const theirs = all(relay, "SELECT id FROM projects WHERE slug = 'theirs'")[0].id;
  await tell({ claimed, project: theirs, state: state({ repo: "https://github.com/acme/theirs" }) });
  assert.deepEqual(repos(id), [null, null]);
  // Nor does a report of theirs touch this one's.
  const { token } = await relay.token();
  await send(token, report({ claimed, state: state({ repo: "https://github.com/acme/theirs" }) }));
  assert.deepEqual(repos(id), [null, null]);
});

test("it never replaces a repo the ticket has", async () => {
  const { relay, ticket, take, tell, start, move, repos, log } = await withoutRepo();
  await start();
  const sites = all(relay, "SELECT id FROM projects WHERE slug = 'site'")[0].id;
  const theirs = await ticket({ repoId: sites });
  assert.deepEqual(await tell({ claimed: await take(theirs), state: state() }), { ok: true, project: "site" });
  assert.deepEqual([repos(theirs), log(theirs)], [["site", "site"], []]);

  // A person was first.
  const set = await ticket();
  const claimed = await take(set);
  await move(set, "site");
  assert.deepEqual(await tell({ claimed, state: state() }), { ok: true, project: "site" });
  assert.deepEqual(repos(set), ["site", "site"]);

  // A person changes or removes what it got, and the same report comes again.
  for (const slug of ["site", null]) {
    const id = await ticket();
    const claimed = await take(id);
    const again = report({ folder: "f1", claimed, state: state() });
    await tell(again);
    await move(id, slug);
    await tell(again);
    assert.deepEqual(repos(id), [slug, "app"]);
    assert.equal(log(id).length, 2);
  }
});

test("a person's change of repo right before the write stays", async () => {
  const { relay, ticket, take, tell, start, repos, log } = await withoutRepo();
  await start();
  const id = await ticket();
  const claimed = await take(id);
  const d1 = relay.env.DB as { prepare: (sql: string) => unknown };
  const { prepare } = d1;
  d1.prepare = (sql) => {
    if (/^insert into "activity"/i.test(sql)) {
      d1.prepare = prepare;
      relay.sqlite.exec("UPDATE work_items SET project_id = (SELECT id FROM projects WHERE slug = 'site')");
      relay.sqlite.exec("UPDATE sessions SET project_id = (SELECT id FROM projects WHERE slug = 'site')");
    }
    return prepare(sql);
  };
  assert.deepEqual(await tell({ claimed, state: state() }), { ok: true, project: "site" });
  assert.equal(d1.prepare, prepare, "the change came in between");
  assert.deepEqual([repos(id), log(id)], [["site", "site"], []]);
});

test("a late report of a claim that is over gives the ticket nothing", async () => {
  const { ticket, take, tell, start, handOff, repos, log } = await withoutRepo();
  await start();
  const over = await ticket();
  const first = await take(over);
  await handOff(over);
  assert.deepEqual(await tell({ claimed: first, state: state() }), { ok: true });
  assert.deepEqual([repos(over), log(over)], [[null, null], []]);

  // Someone else has it now, in a repo nobody has named.
  const taken = await ticket();
  const mine = await take(taken);
  await take(taken, { agent: "Codex", takeover: true });
  await tell({ claimed: mine, state: state() });
  assert.deepEqual([repos(taken), log(taken)], [[null, null, null], []]);
});

test("a claim that is still open gets its repo also when its report comes after the next claim's, or after the session's end", async () => {
  const { ticket, take, tell, start, repos } = await withoutRepo();
  await start();
  const [one, two] = [await ticket(), await ticket()];
  const first = report({ folder: "f1", claimed: await take(one), state: state() });
  await tell({ claimed: await take(two), state: state() });
  await tell(first);
  assert.deepEqual([repos(one), repos(two)], [["app", "app"], ["app", "app"]]);

  const last = await ticket();
  const late = report({ folder: "f1", claimed: await take(last), state: state() });
  await tell({ stopped: "ended" });
  await tell(late);
  assert.deepEqual(repos(last), ["app", "app"]);
});

test("a ticket that was built already loses its verdict only if the repo it gets has checks of its own", async () => {
  const { NO_PROOF } = await import("../apps/web/src/lib/proof.ts");
  const given = JSON.stringify({ ...NO_PROOF, verdict: "unverified", reason: "No checks ran." });
  for (const [requiredChecks, proof] of [[["pnpm test"], JSON.stringify(NO_PROOF)], [[], given]] as const) {
    const { relay, ticket, take, tell, start, repos } = await withoutRepo();
    assert.equal((await relay.api("repos/app", { method: "PATCH", body: { requiredChecks } })).status, 200);
    await start();
    const id = await ticket();
    const claimed = await take(id);
    // By hand, before the claim was reported.
    assert.equal((await relay.api(`work/${id}`, { method: "PATCH", body: { status: "built" } })).status, 200);
    all(relay, "UPDATE work_items SET proof = ? WHERE id = ?", given, id);
    await tell({ claimed, state: state() });
    assert.equal(repos(id)[0], "app");
    assert.deepEqual(all(relay, "SELECT proof, status FROM work_items WHERE id = ?", id), [{ proof, status: "built" }]);
  }
});

test("resuming a session gives its ticket no repo", async () => {
  const { relay, token, ticket, take, tell, start, move, repos, log } = await withoutRepo();
  const again = async (over: Record<string, unknown> = {}) => {
    await tell({ stopped: "ended" });
    await start({ source: "resume", ...over });
  };
  // A person took it out of its repo.
  await start();
  const removed = await ticket();
  await tell({ claimed: await take(removed), state: state() });
  await move(removed, null);
  await again();
  await again();
  assert.deepEqual([repos(removed), log(removed).length], [[null, "app", null, null], 2]);

  // It began in App, and goes on in a repo that nobody here knows.
  await start({ session: "s2" });
  const id = await ticket();
  await tell({ session: "s2", claimed: await take(id), folder: "f2" });
  const other = { session: "s2", folder: "f2" };
  const OTHER = "https://github.com/acme/other";
  await tell({ ...other, stopped: "ended" });
  await start({ ...other, source: "resume", repo: OTHER });
  await tell({ ...other, checks: [check({ ranAt: tick() })], state: state({ repo: OTHER }) });
  assert.deepEqual([repos(id), log(id)], [[null, null, null], []]);
  // So nothing says that App's checks passed for it.
  await relay.call(token, "leave_handoff", { id, summary: "Done", nextAction: "None" });
  await tell({ ...other, before: id, state: state({ repo: OTHER }) });
  await relay.call(token, "mark_built", { id });
  assert.equal(repos(id)[0], null);
});

test("a plugin from before this version still starts, reports, claims and proves", async () => {
  for (const v of ["0.1.0", "0.2.0"]) {
    const { relay, token, start, tell, take, ticket, repos } = await withoutRepo();
    assert.equal((await relay.api("repos/app", { method: "PATCH", body: { requireProof: true } })).status, 200);
    const app = all(relay, "SELECT id FROM projects WHERE slug = 'app'")[0].id;
    const answer = await start({ v });
    assert.deepEqual(Object.keys(answer).sort(), ["checks", "project", "text"]);
    assert.equal(answer.project, "app");
    for (const [toolUseId, id] of [["t1", await ticket({ repoId: app })], ["t2", await ticket()]]) {
      assert.deepEqual(await tell({ v, claimed: await take(id), state: state() }), { ok: true, project: "app" });
      assert.deepEqual(repos(id), ["app", "app"]);
      assert.deepEqual(await tell({ v, checks: [check({ toolUseId, ranAt: tick() })], state: state() }), { ok: true });
      await relay.call(token, "leave_handoff", { id, summary: "Done", nextAction: "None" });
      await tell({ v, before: id, state: state() });
      assert.equal((await relay.call(token, "mark_built", { id })).data.proof, "Verified. Checks passed on the current code.", v);
    }
  }
});
