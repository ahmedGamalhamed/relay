import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { startRelay } from "./support/relay.mts";
import { parseChecks } from "../packages/agent-plugin/src/checks.mjs";

const { handleApi } = await import("../apps/web/src/lib/api.ts");
const { getDb } = await import("../apps/web/src/db/index.ts");
const { setStatus } = await import("../apps/web/src/lib/work-status.ts");

type Relay = ReturnType<typeof startRelay>;
type Row = Record<string, any>;
const REPO = "https://github.com/acme/app.git";
const A = "a".repeat(40);
const REFUSED = /^Nothing was saved: this repo requires proof before an agent sets a task to (built|released)\./;
const NO_SESSION = "No claim on this task from a session with the Versolle plugin has reached Versolle.";
const LAST_CLAIM = "The last claim on this task didn't come from a session with the Versolle plugin, or its report hasn't reached Versolle.";
const claimFirst = (then: string) => `If this session started with a Versolle brief, claim the task with claim_work, run its checks${then}.`;
const ASK = " Otherwise ask a person to mark it built.";
const NOT_PROVEN = `No proof recorded. ${claimFirst(" and mark it built again")}`;
const MAIN = "in the repo's main folder, on its own and without a pipe";

// The script's times never repeat or go back within a session.
let last = 0;
const tick = () => (last = Math.max(Date.now(), last + 1));

async function setup() {
  last = 0;
  const relay = startRelay();
  await relay.devSignIn("sam@example.com", "Sam");
  await relay.addProject();
  const { token } = await relay.token();
  return { relay, token };
}

async function send(token: string, over: Record<string, unknown> = {}, route = "agent/report") {
  const res = await handleApi(
    new Request(`https://relay.test/api/${route}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ v: "1.0.0", agent: "claude-code", session: "s1", folder: "f1", machine: "studio", sentAt: tick(), ...over }),
    }),
    route,
  );
  assert.equal(res.status, 200);
}
const state = (contentId: string | null = "content-1") => ({
  repo: REPO, branch: "main", commit: A, commits: [], files: [], uncommitted: [], unpushed: 0, contentId,
});
let runs = 0;
const check = (over: Record<string, unknown> = {}) => ({
  toolUseId: `t${++runs}`, checkId: String(over.core ?? "pnpm test"), shown: over.core ?? "pnpm test", core: "pnpm test", subdir: "", kind: "test",
  full: true, whole: true, result: "passed", why: null, contentId: "content-1", listed: null, ranAt: tick(), ...over,
});
const types = (over: Record<string, unknown> = {}) => check({ core: "pnpm typecheck", kind: "types", ...over });

const all = (relay: Relay, sql: string, ...params: any[]) =>
  relay.sqlite.prepare(sql).all(...params).map((row) => ({ ...(row as Row) })) as Row[];
const stored = (relay: Relay, work: string) => {
  const row = all(relay, "SELECT * FROM work_items WHERE id = ?", work)[0];
  return { ...row, proof: row.proof && JSON.parse(row.proof) } as Row;
};
const verdict = (relay: Relay, work: string) => {
  const { status, proof, built_by } = stored(relay, work);
  return [status, proof?.verdict ?? null, built_by];
};
/** Everything a refused call must leave alone. */
const everything = (relay: Relay) =>
  ["work_items", "sessions", "handoffs", "comments", "activity", "notifications", "projects", "revisions", "agent_runs", "run_checks"].map((name) => all(relay, `SELECT * FROM ${name}`));

/** The same without the status check, which a refusal for lack of proof uses up. */
const butCheck = (relay: Relay) => everything(relay).map((rows) => rows.map(({ status_check_at: _, ...row }) => row));

async function claim(relay: Relay, token: string, over: Record<string, unknown> = {}, work?: string, args: Record<string, unknown> = {}) {
  work ??= (await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" })).data.id as string;
  const reply = await relay.call(token, "claim_work", { id: work, agent: "Claude Code", ...args });
  assert.equal(reply.error, undefined);
  await send(token, { claimed: { work, session: reply.data.session }, state: state(), ...over });
  return work;
}
const handOff = (relay: Relay, token: string, work: string, args: Record<string, unknown> = {}) =>
  relay.call(token, "leave_handoff", { id: work, summary: "Done", nextAction: "Ship", ...args });
/** Marks a task built as the plugin does it: a "before" report, then the call. */
async function markBuilt(relay: Relay, token: string, work: string, content: string | null = "content-1", over: Record<string, unknown> = {}) {
  await send(token, { before: work, state: state(content), ...over });
  return relay.call(token, "mark_built", { id: work });
}
/** A claimed task with a handoff, and these checks recorded. They are made after the claim, or they'd be the last task's. */
async function worked(relay: Relay, token: string, checks: () => unknown[] = () => []) {
  const work = await claim(relay, token);
  await send(token, { checks: checks(), state: state() });
  await handOff(relay, token, work);
  return work;
}
const patch = async (relay: Relay, path: string, body: unknown) => {
  const res = await relay.api(path, { method: "PATCH", body });
  return { status: res.status, body: (await res.json()) as any };
};
const requireProof = async (relay: Relay, requiredChecks?: string[]) =>
  assert.equal((await patch(relay, "repos/app", { requireProof: true, requiredChecks })).status, 200);

test("a task marked built after a full pass is Verified, and the reply says so", async () => {
  const { relay, token } = await setup();
  const work = await worked(relay, token, () => [check()]);
  const reply = await markBuilt(relay, token, work);
  assert.deepEqual(reply.data, { ok: true, status: "built", proof: "Verified. Checks passed on the current code." });
  assert.deepEqual(verdict(relay, work), ["built", "verified", null]);
});

test("without a fresh report it is Unverified", async () => {
  const { relay, token } = await setup();
  const work = await worked(relay, token, () => [check()]);
  const { data } = await relay.call(token, "mark_built", { id: work });
  assert.equal(data.status, "built");
  assert.equal(
    data.proof,
    "Built, but Unverified. The latest facts didn't arrive. To prove it, mark it built again. If this session hasn't claimed the task, claim it and run its checks first.",
  );
  assert.equal(stored(relay, work).proof.reason, "The latest facts didn't arrive.");
});

test("a report counts as fresh for 60 seconds", async (t) => {
  for (const [seconds, expected] of [[59, "verified"], [61, "unverified"]] as const) {
    t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
    const { relay, token } = await setup();
    const work = await worked(relay, token, () => [check()]);
    await send(token, { before: work, state: state() });
    t.mock.timers.tick(seconds * 1000);
    await relay.call(token, "mark_built", { id: work });
    assert.equal(verdict(relay, work)[1], expected);
    t.mock.timers.reset();
  }
});

test("a report from before the newest claim isn't fresh", async () => {
  // The session's report about its last task.
  const { relay, token } = await setup();
  const first = await worked(relay, token, () => [check()]);
  await markBuilt(relay, token, first);
  const second = await claim(relay, token);
  await send(token, { checks: [check()] });
  await handOff(relay, token, second, { status: "built" });
  assert.deepEqual(verdict(relay, second).slice(0, 2), ["built", "unverified"]);

  // Another agent, without the plugin, took the task over since.
  const work = await claim(relay, token);
  await send(token, { checks: [check()], before: work, state: state() });
  await relay.call(token, "claim_work", { id: work, agent: "Codex", takeover: true });
  const { data } = await handOff(relay, token, work, { status: "built" });
  assert.equal(data.proof, `Built, but Unverified. The latest facts didn't arrive. ${LAST_CLAIM} ${claimFirst(" and mark it built again")}`);
});

test("an Unverified reply has the reason and the exact command, and says the task is built", async () => {
  const cases: Array<[unknown[], string, string]> = [
    [[check()], "content-2", `Code changed after the last passing check. To prove it, run \`pnpm test\` ${MAIN}. Then mark it built again.`],
    [[check({ result: "unknown", why: "piped" })], "content-1", `The last pnpm test was piped, so its result is unknown. To prove it, run \`pnpm test\` ${MAIN}. Then mark it built again.`],
    [
      [check(), types({ result: "failed" })],
      "content-1",
      `pnpm typecheck failed and hasn't passed since. To prove it, fix that, then run \`pnpm typecheck\` ${MAIN}, or run the same command again. Then mark it built again.`,
    ],
    [
      [check(), check({ checkId: "web", subdir: "web", result: "failed" })],
      "content-1",
      "pnpm test in web failed and hasn't passed since. To prove it, fix that, then run `pnpm test` in the web folder (`cd web && pnpm test`), on its own and without a pipe, or run the same command again. Then mark it built again.",
    ],
    [
      [check({ checkId: "odd", subdir: "it's web", result: "failed" })],
      "content-1",
      "pnpm test in it's web failed and hasn't passed since. To prove it, fix that, then run `pnpm test` in the it's web folder (`cd 'it'\\''s web' && pnpm test`), on its own and without a pipe, or run the same command again. Then mark it built again.",
    ],
    [[], "content-1", "No test ran. To prove it, run all the project's tests on their own, without a pipe. Then mark it built again."],
  ];
  for (const [checks, content, says] of cases) {
    const { relay, token } = await setup();
    const work = await worked(relay, token, () => checks);
    const reply = await markBuilt(relay, token, work, content);
    assert.equal(reply.error, undefined);
    assert.deepEqual(reply.data, { ok: true, status: "built", proof: `Built, but Unverified. ${says}` });
  }
});

const ELSEWHERE = "pnpm test in x passed in another worktree or an ignored folder, so it says nothing about the code here.";
const START_THERE = "To prove it, start a session in that folder, if it is a worktree or repo of its own, claim the task there with claim_work and run its checks.";
const elsewhere = () => check({ checkId: "x", subdir: "x", why: "elsewhere", contentId: null });

test("after a pass in another worktree the reply doesn't ask for the same again", async () => {
  const { relay, token } = await setup();
  const work = await worked(relay, token, () => [elsewhere()]);
  const { data } = await markBuilt(relay, token, work);
  assert.equal(data.proof, `Built, but Unverified. ${ELSEWHERE} ${START_THERE} Then mark it built again. Otherwise it stays Unverified.`);
  assert.equal(stored(relay, work).proof.rerun, null);
  // A long name leaves the advice as it is.
  const long = await worked(relay, token, () => [{ ...elsewhere(), subdir: "x/".repeat(300) }]);
  assert.ok((await markBuilt(relay, token, long)).data.proof.endsWith(`${START_THERE} Then mark it built again. Otherwise it stays Unverified.`));

  // Also not where the project lists checks: here they would pass on code that nobody changed.
  await requireProof(relay, ["pnpm test"]);
  const refused = await worked(relay, token, () => [elsewhere()]);
  assert.equal(
    (await markBuilt(relay, token, refused)).error,
    `Nothing was saved: this repo requires proof before an agent sets a task to built. ${ELSEWHERE} ${START_THERE} Then try again. If you can't, ask a person to mark it built.`,
  );
});

test("a long command's failure still reads as one", async () => {
  const { relay, token } = await setup();
  const work = await worked(relay, token, () => [check({ shown: `pnpm test ${"a.ts ".repeat(150)}b.ts`, full: false, whole: false, result: "failed" })]);
  const { data } = await markBuilt(relay, token, work);
  assert.match(data.proof, /….* failed and hasn't passed since\. To prove it, fix that, then run `pnpm test` /);
  assert.ok(stored(relay, work).proof.reason.length <= 400);
});

test("an agent whose report arrived can prove the task, even if a person claimed it in the app", async () => {
  const { relay, token } = await setup();
  const work = await worked(relay, token);
  await relay.api(`work/${work}/claim`, { method: "POST", body: {} });
  last += 1000; // Surely after the claim.
  const { data } = await markBuilt(relay, token, work);
  assert.match(data.proof, /^Built, but Unverified\. No test ran\. To prove it, run all the project's tests/);
});

test("a check the project lists is asked for as listed, from the main folder", async () => {
  const { relay, token } = await setup();
  await patch(relay, "repos/app", { requiredChecks: ["cd web && pnpm test"] });
  const work = await worked(relay, token, () => [check()]);
  const { data } = await markBuilt(relay, token, work);
  assert.equal(data.proof, `Built, but Unverified. cd web && pnpm test hasn't passed on the current code. To prove it, run \`cd web && pnpm test\` ${MAIN}. Then mark it built again.`);
});

test("a task no run ever worked on has no proof recorded", async () => {
  const { relay, token } = await setup();
  const work = (await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" })).data.id;
  await handOff(relay, token, work);
  const { data } = await relay.call(token, "mark_built", { id: work });
  assert.deepEqual(data, { ok: true, status: "built", proof: NOT_PROVEN });
  assert.deepEqual(stored(relay, work).proof, { verdict: "none", reason: "No proof recorded.", rerun: null, checks: [] });
});

test("all four tools give the verdict, and nothing else in their replies changes", async () => {
  const { relay, token } = await setup();
  const made = await relay.call(token, "create_work", { project: "app", type: "task", title: "Old", status: "built" });
  assert.deepEqual(Object.keys(made.data), ["id", "number", "status", "team", "repo", "proof"]);
  assert.equal(made.data.proof, "No proof recorded.");
  assert.deepEqual(verdict(relay, made.data.id), ["built", "none", null]);

  const work = await claim(relay, token);
  await send(token, { checks: [check()], before: work, state: state() });
  assert.deepEqual((await relay.call(token, "update_work", { id: work, status: "built" })).data, { id: work, status: "built", proof: "Verified. Checks passed on the current code." });
  const other = await claim(relay, token);
  await send(token, { checks: [check()], before: other, state: state() });
  assert.deepEqual((await handOff(relay, token, other, { status: "released" })).data, { ok: true, status: "released", proof: "Verified. Checks passed on the current code." });

  // Any other status says nothing of proof.
  assert.deepEqual((await relay.call(token, "update_work", { id: work, title: "New" })).data, { id: work, status: "built" });
  assert.deepEqual((await relay.call(token, "update_work", { id: work, status: "next" })).data, { id: work, status: "next" });
  assert.deepEqual((await handOff(relay, token, work)).data, { ok: true, status: "next" });
  assert.deepEqual((await handOff(relay, token, work, { blockers: ["Key"] })).data, { ok: true, status: "blocked" });
  assert.deepEqual((await relay.call(token, "block_work", { id: work, reason: "Key" })).data, { ok: true, status: "blocked" });
});

// It isn't a task yet, so it can't be claimed, and trying again would be refused again.
const HOW_TO_CREATE =
  /\. A new task has no proof yet, so create it with another status\. Then, if this session started with a Versolle brief, claim it with claim_work, run its checks and mark it built( and release it)?\. Otherwise ask a person to mark it built\.( They also have to release it\.)?$/;
const TOOLS: Array<[string, (relay: Relay, token: string, work: string, status: string) => Promise<{ error?: string }>]> = [
  ["mark_built", (relay, token, work) => relay.call(token, "mark_built", { id: work })],
  ["leave_handoff", (relay, token, work, status) => handOff(relay, token, work, { status, blockers: ["x"] })],
  ["update_work", (relay, token, work, status) => relay.call(token, "update_work", { id: work, status, title: "Changed", body: "Changed", priority: "urgent" })],
  ["create_work", (relay, token, _, status) => relay.call(token, "create_work", { project: "app", type: "task", title: "New", status })],
  // No longer listed, but still answered.
  ["create_task", (relay, token, _, status) => relay.call(token, "create_task", { project: "app", title: "New", status })],
];

test("a project that requires proof refuses an agent without it, and the refusal changes nothing", async () => {
  for (const [name, use] of TOOLS) {
    for (const status of name === "mark_built" ? ["built"] : ["built", "released"]) {
      const { relay, token } = await setup();
      await requireProof(relay);
      // Held, with a handoff from before and a check that says nothing of the code as it is now.
      const work = await worked(relay, token, () => [check()]);
      await claim(relay, token, {}, work);
      await send(token, { before: work, state: state("content-2") });
      const before = butCheck(relay);
      const { error } = await use(relay, token, work, status);
      assert.match(error!, REFUSED, name);
      assert.match(error!, new RegExp(`sets a task to ${status}\\.`));
      if (name.startsWith("create")) assert.match(error!, HOW_TO_CREATE);
      else assert.ok(error!.includes(`Code changed after the last passing check. To prove it, run \`pnpm test\` ${MAIN}. Then try again.`), error);
      assert.deepEqual(butCheck(relay), before, `${name} ${status}`);
    }
  }
});

test("the refusal says how to go on when no session with the plugin has claimed the task", async () => {
  for (const [name, use] of TOOLS) {
    for (const status of name === "mark_built" ? ["built"] : ["built", "released"]) {
      const { relay, token } = await setup();
      await requireProof(relay);
      const work = (await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" })).data.id;
      await handOff(relay, token, work);
      await relay.call(token, "claim_work", { id: work });
      const before = everything(relay);
      const { error } = await use(relay, token, work, status);
      assert.match(error!, REFUSED, name);
      const release = status === "released" ? " They also have to release it." : "";
      if (name.startsWith("create")) assert.match(error!, HOW_TO_CREATE);
      else assert.ok(error!.includes(` ${NO_SESSION} ${claimFirst(" and try again")}${ASK}${release}`), error);
      assert.deepEqual(everything(relay), before, name);
    }
  }
});

test("a refused handoff can be sent again without the status", async () => {
  const { relay, token } = await setup();
  await requireProof(relay);
  const work = await claim(relay, token);
  const refused = await handOff(relay, token, work, { status: "built" });
  assert.match(refused.error!, /To save the handoff now, leave out the status\.$/);
  assert.deepEqual((await handOff(relay, token, work)).data, { ok: true, status: "active" });
});

test("from a failing test to Verified, by following the refusal", async () => {
  const { relay, token } = await setup();
  await requireProof(relay);
  const work = await worked(relay, token, () => [check({ checkId: "narrow", shown: "pnpm test", full: false, whole: false, result: "failed" })]);
  const refused = await markBuilt(relay, token, work);
  const [, command] = refused.error!.match(/run `([^`]+)`/)!;
  // The code is fixed, and the command run the way the plugin sees it.
  const [parsed] = parseChecks(command, { cwd: "/repo", root: "/repo" });
  const { kind, core, shown, subdir, full, whole, listed, certain, why, exact } = parsed;
  assert.ok(certain);
  await send(token, { checks: [check({ checkId: exact, kind, core, shown, subdir, full, whole, listed, why, contentId: "content-2" })], state: state("content-2") });
  const { data } = await markBuilt(relay, token, work, "content-2");
  assert.equal(data.proof, "Verified. Checks passed on the current code.");
  assert.deepEqual(verdict(relay, work).slice(0, 2), ["built", "verified"]);
  assert.deepEqual((await relay.call(token, "update_work", { id: work, status: "released" })).data, { id: work, status: "released", proof: "Verified when it was marked built." });
});

test("a session that forgot to claim gets to Verified by following the refusal", async () => {
  const { relay, token } = await setup();
  await requireProof(relay);
  // One task nobody had, and one that an agent without the plugin had after one with it.
  const fresh = (await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" })).data.id as string;
  await handOff(relay, token, fresh);
  const later = await worked(relay, token);
  await relay.call(token, "claim_work", { id: later, agent: "Codex" });
  await relay.call(token, "leave_handoff", { id: later, summary: "Changed it", nextAction: "" });

  for (const [work, session, lead] of [[fresh, "s2", NO_SESSION], [later, "s3", LAST_CLAIM]]) {
    await send(token, { session, checks: [check()], state: state() });
    const refused = await markBuilt(relay, token, work, "content-1", { session });
    assert.equal(refused.error, `Nothing was saved: this repo requires proof before an agent sets a task to built. ${lead} ${claimFirst(" and try again")}${ASK}`);
    await claim(relay, token, { session }, work);
    await send(token, { session, checks: [check()], state: state() });
    assert.equal((await markBuilt(relay, token, work, "content-1", { session })).data.proof, "Verified. Checks passed on the current code.");
    assert.deepEqual(verdict(relay, work), ["built", "verified", null]);
  }
});

test("checks from before the first claim count once the task is claimed", async () => {
  const { relay, token } = await setup();
  await requireProof(relay);
  const work = (await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" })).data.id as string;
  await handOff(relay, token, work);
  await send(token, { checks: [check()], state: state() });
  assert.ok((await markBuilt(relay, token, work)).error!.includes(NO_SESSION));
  await claim(relay, token, {}, work);
  assert.equal((await markBuilt(relay, token, work)).data.proof, "Verified. Checks passed on the current code.");
});

test("a person's mark stays through a release, by anyone, and never names an agent", async () => {
  const { relay, token } = await setup();
  for (const release of [
    (work: string) => relay.call(token, "update_work", { id: work, status: "released" }),
    (work: string) => patch(relay, `work/${work}`, { status: "released" }),
  ]) {
    const mine = await worked(relay, token);
    await patch(relay, `work/${mine}`, { status: "built" });
    await release(mine);
    assert.deepEqual(verdict(relay, mine), ["released", "unverified", "Sam"]);
    const theirs = await worked(relay, token);
    await markBuilt(relay, token, theirs);
    await release(theirs);
    assert.deepEqual(verdict(relay, theirs), ["released", "unverified", null]);
  }
});

test("a person can always mark a task built in the app, and the facts still decide the verdict", async () => {
  const { relay, token } = await setup();
  await requireProof(relay);
  const none = (await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" })).data.id;
  assert.equal((await patch(relay, `work/${none}`, { status: "built" })).status, 200);
  assert.deepEqual(verdict(relay, none), ["built", "none", "Sam"]);

  // Judged on the last known content, however old.
  const passed = await worked(relay, token, () => [check()]);
  relay.sqlite.exec("UPDATE agent_runs SET last_seen_at = last_seen_at - 86400000");
  await patch(relay, `work/${passed}`, { status: "built" });
  assert.deepEqual(verdict(relay, passed), ["built", "verified", "Sam"]);

  const edited = await worked(relay, token, () => [check()]);
  await send(token, { state: state("content-2") });
  await patch(relay, `work/${edited}`, { status: "released" });
  assert.deepEqual(verdict(relay, edited), ["released", "unverified", "Sam"]);
  assert.equal(stored(relay, edited).proof.reason, "Code changed after the last passing check.");

  // The other two ways in the app.
  const res = await relay.api(`work/${none}/handoff`, { method: "POST", body: { summary: "Done", status: "released" } });
  assert.equal(res.status, 201);
  assert.deepEqual(verdict(relay, none), ["released", "none", "Sam"]);
  const project = all(relay, "SELECT id FROM projects")[0].id;
  const made = (await (await relay.api("work", { method: "POST", body: { repoId: project, type: "task", title: "Old", status: "built" } })).json()) as Row;
  assert.deepEqual(verdict(relay, made.id), ["built", "none", "Sam"]);
});

test("a person's click isn't Verified when someone else had the task since, or its session moved on", async () => {
  const { relay, token } = await setup();
  const taken = await worked(relay, token, () => [check()]);
  await relay.call(token, "claim_work", { id: taken, agent: "Codex" });
  await relay.call(token, "leave_handoff", { id: taken, summary: "Changed it", nextAction: "" });
  await patch(relay, `work/${taken}`, { status: "built" });
  assert.equal(stored(relay, taken).proof.reason, "Couldn't confirm what the code looks like now.");

  // The first session has it again, but nothing says what the folder holds now.
  const back = await worked(relay, token, () => [check()]);
  await relay.call(token, "claim_work", { id: back, agent: "Codex" });
  await relay.call(token, "leave_handoff", { id: back, summary: "Changed it", nextAction: "" });
  await claim(relay, token, { state: undefined }, back);
  await patch(relay, `work/${back}`, { status: "built" });
  assert.equal(stored(relay, back).proof.reason, "Couldn't confirm what the code looks like now.");

  const left = await worked(relay, token, () => [check()]);
  await claim(relay, token);
  await send(token, { state: state() });
  await patch(relay, `work/${left}`, { status: "built" });
  assert.equal(stored(relay, left).proof.reason, "Couldn't confirm what the code looks like now.");

  // The newest claim decides, not whichever session last marked it built.
  const work = await worked(relay, token, () => [check()]);
  await markBuilt(relay, token, work);
  await claim(relay, token, { session: "s2", state: state("content-2") }, work);
  await patch(relay, `work/${work}`, { status: "built" });
  assert.equal(stored(relay, work).proof.reason, "Code changed after the last passing check.");
});

test("a person's click isn't Verified once a helper's check showed other code", async () => {
  const { relay, token } = await setup();
  const lint = (over: Record<string, unknown> = {}) => check({ core: "pnpm lint", kind: "lint", ...over });
  const click = async (work: string) => {
    await patch(relay, `work/${work}`, { status: "built" });
    const { verdict, reason } = stored(relay, work).proof;
    return [verdict, reason];
  };
  const passed = ["verified", "Checks passed on the current code."];
  const edited = ["unverified", "Code changed after the last passing check."];
  let sessions = 0;
  /** The main session's tests passed on content-1. Then these came in before its turn ended: a lint on that content, or a report. */
  const after = async (...reports: { on?: string; make?: () => Record<string, unknown>; [field: string]: unknown }[]) => {
    const session = `main-${++sessions}`;
    const work = await claim(relay, token, { session });
    await send(token, { session, checks: [check()], state: state() });
    // Checks are made here, as each has the time it ran at.
    for (const { on, make = () => ({ checks: [lint({ contentId: on })] }), ...over } of reports) await send(token, { session, ...make(), ...over });
    return click(work);
  };
  const helper = { agentId: "helper" };
  const elsewhere = { agentId: "other", folder: "f2" };
  assert.deepEqual(await after({ ...helper, on: "content-1" }), passed, "the same code");
  assert.deepEqual(await after({ ...helper, on: "content-2" }), edited, "a helper edited");
  assert.deepEqual(await after({ ...helper, make: () => ({ checks: [lint({ result: "unknown", why: "changed", contentId: null })] }) }), ["unverified", "Couldn't confirm what the code looks like now."], "code changed while it ran");
  // A second helper, in a worktree of its own, says nothing about the main folder.
  assert.deepEqual(await after({ ...helper, on: "content-2" }, { ...elsewhere, on: "content-1" }), edited, "another helper on the old code");
  assert.deepEqual(await after({ ...helper, on: "content-2" }, { ...elsewhere, make: () => ({ checks: [check({ contentId: "content-3" })] }) }), edited, "another helper's tests passed");
  assert.deepEqual(await after({ on: "content-2" }, { ...elsewhere, on: "content-1" }), edited, "the main session edited");
  // The main session's own check is about the main folder.
  assert.deepEqual(await after({ ...helper, on: "content-2" }, { on: "content-1" }), passed, "undone");
  assert.deepEqual(await after({ ...helper, on: "content-2" }, { make: () => ({ state: state() }) }), passed, "the turn ended on the tested code");

  // A helper that claimed the task itself.
  const own = { session: "s-own", agentId: "helper" };
  const work = await claim(relay, token, own);
  await send(token, { ...own, checks: [check()], state: state() });
  await send(token, { ...own, checks: [lint({ contentId: "content-2" })] });
  assert.deepEqual(await click(work), edited);
});

test("after a session ended in the middle of a turn, a person's click isn't Verified until the code is read again", async () => {
  const UNSURE = "Couldn't confirm what the code looks like now.";
  const cases: Array<[string, (token: string, turn: number) => Promise<void>, string, string]> = [
    ["nothing since", async () => {}, "unverified", UNSURE],
    ["a state read after the end", (token) => send(token, { state: state() }), "verified", "Checks passed on the current code."],
    ["only its content id", (token) => send(token, { state: { ...state(), branch: "", commit: null } }), "verified", "Checks passed on the current code."],
    ["that state shows an edit", (token) => send(token, { state: state("content-2") }), "unverified", "Code changed after the last passing check."],
    ["a state from before the end arrives late", (token, turn) => send(token, { sentAt: turn, state: state() }), "unverified", UNSURE],
    ["the session is resumed", (token) => send(token, { source: "resume", repo: REPO }, "agent/start"), "unverified", UNSURE],
    ["a finished end", (token) => send(token, { stopped: "ended" }), "unverified", UNSURE],
  ];
  for (const [name, then, verdict, reason] of cases) {
    const { relay, token } = await setup();
    const work = await claim(relay, token);
    await send(token, { checks: [check()], state: state() });
    const turn = tick();
    await send(token, { stopped: "ended", open: true });
    const [handoff] = all(relay, "SELECT facts FROM handoffs WHERE work_item_id = ?", work);
    assert.deepEqual(JSON.parse(handoff.facts).checks.map((row: Row) => row.ranOn), ["unknown"], `${name}: the handoff`);
    await then(token, turn);
    await patch(relay, `work/${work}`, { status: "built" });
    const { proof } = stored(relay, work);
    assert.deepEqual([proof.verdict, proof.reason], [verdict, reason], name);
  }
  // A helper's end, or one with its turn over, leaves nothing open.
  for (const over of [{ stopped: "ended" }, { stopped: "ended", open: true, agentId: "helper" }]) {
    const { relay, token } = await setup();
    const work = await claim(relay, token);
    await send(token, { checks: [check()], state: state() });
    await send(token, over);
    await patch(relay, `work/${work}`, { status: "built" });
    assert.equal(stored(relay, work).proof.verdict, "verified", JSON.stringify(over));
  }
});

test("that end counts for a task a helper holds too, also when the helper's reports arrive after it", async () => {
  const UNSURE = ["unverified", "Couldn't confirm what the code looks like now."];
  const helper = { agentId: "helper" };
  const click = async (relay: Relay, work: string) => {
    await patch(relay, `work/${work}`, { status: "built" });
    const { proof } = stored(relay, work);
    return [proof.verdict, proof.reason];
  };
  {
    const { relay, token } = await setup();
    const work = await claim(relay, token, helper);
    await send(token, { ...helper, checks: [check()], state: state() });
    // Another session's task keeps its verdict.
    const other = await claim(relay, token, { session: "s2" });
    await send(token, { session: "s2", checks: [check()], state: state() });
    await send(token, { stopped: "ended", open: true });
    const [handoff] = all(relay, "SELECT facts FROM handoffs WHERE work_item_id = ?", work);
    assert.deepEqual(JSON.parse(handoff.facts).checks.map((row: Row) => row.ranOn), ["unknown"]);
    assert.deepEqual(await click(relay, work), UNSURE);
    assert.equal((await click(relay, other))[0], "verified");
  }
  {
    // Read after the end, the helper's own state says again what the code is.
    const { relay, token } = await setup();
    const work = await claim(relay, token, helper);
    await send(token, { ...helper, checks: [check()], state: state() });
    await send(token, { stopped: "ended", open: true });
    await send(token, { ...helper, state: state() });
    assert.equal((await click(relay, work))[0], "verified");
  }
  {
    const { relay, token } = await setup();
    await send(token, { state: state() });
    const work = (await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" })).data.id as string;
    const { session } = (await relay.call(token, "claim_work", { id: work, agent: "Claude Code" })).data;
    const claimed = { ...helper, claimed: { work, session }, state: state(), sentAt: tick() };
    const tested = { ...helper, checks: [check()], sentAt: tick() };
    await send(token, { stopped: "ended", open: true });
    await send(token, claimed);
    await send(token, tested);
    assert.deepEqual((await click(relay, work))[0], "unverified");
  }
});

test("a handoff's facts and the task page say the same of a check once a newer one showed other code", async () => {
  const lint = (contentId: string) => check({ core: "pnpm lint", kind: "lint", contentId, listed: "pnpm lint" });
  const cases: Array<[string, Record<string, unknown>, string, Record<string, string>, string[]?]> = [
    ["the session's own", {}, "content-2", { "pnpm test": "older", "pnpm lint": "current" }],
    ["the same code", {}, "content-1", { "pnpm test": "current", "pnpm lint": "current" }],
    ["a helper's", { agentId: "helper" }, "content-2", { "pnpm test": "older", "pnpm lint": "current" }],
    ["the project lists only the lint", {}, "content-2", { "pnpm test": "current", "pnpm lint": "unknown" }, ["pnpm lint"]],
    ["a helper's on the same code", { agentId: "helper" }, "content-1", { "pnpm test": "current", "pnpm lint": "current" }],
  ];
  for (const [name, who, content, expected, required] of cases) {
    const { relay, token } = await setup();
    if (required) await patch(relay, "repos/app", { requiredChecks: required });
    const work = await claim(relay, token);
    await send(token, { checks: [check()], state: state() });
    await send(token, { ...who, checks: [lint(content)] });
    const ranOn = (checks: Row[]) => Object.fromEntries(checks.map((row) => [row.shown, row.ranOn]));
    const page = (await (await relay.api(`work/${work}`)).json()) as any;
    assert.deepEqual(ranOn(page.checks), expected, `${name}: the page`);
    await handOff(relay, token, work);
    const [handoff] = all(relay, "SELECT facts FROM handoffs WHERE work_item_id = ?", work);
    assert.deepEqual(ranOn(JSON.parse(handoff.facts).checks), expected, `${name}: the handoff`);
  }
});

test("a token can't use the app's routes, so it can't pass for a person", async () => {
  const { relay, token } = await setup();
  await requireProof(relay);
  const work = await claim(relay, token);
  const before = everything(relay);
  const project = all(relay, "SELECT id FROM projects")[0].id;
  const tries: Array<[string, string, unknown]> = [
    ["PATCH", `work/${work}`, { status: "built" }],
    ["POST", `work/${work}/handoff`, { summary: "Done", status: "built" }],
    ["POST", `work/${work}/claim`, { takeover: true }],
    ["POST", "work", { repoId: project, type: "task", title: "New", status: "built" }],
    ["PATCH", "repos/app", { requireProof: false }],
    ["PATCH", "repos/app", { requiredChecks: ["true"] }],
    ["POST", "repos", { name: "New", requireProof: false }],
  ];
  for (const [method, path, body] of tries) {
    const res = await handleApi(
      new Request(`https://relay.test/api/${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }),
      path,
    );
    assert.equal(res.status, 401, `${method} ${path}`);
  }
  assert.deepEqual(everything(relay), before);
});

test("released keeps the verdict, and any other status clears it", async () => {
  const clears: Array<[string, (relay: Relay, token: string, work: string) => Promise<unknown>]> = [
    ["active", (relay, token, work) => relay.call(token, "claim_work", { id: work })],
    ["active", (relay, _, work) => relay.api(`work/${work}/claim`, { method: "POST", body: {} })],
    ["blocked", (relay, token, work) => relay.call(token, "block_work", { id: work, reason: "Key" })],
    ["blocked", (relay, token, work) => handOff(relay, token, work, { blockers: ["Key"] })],
    ["blocked", (relay, _, work) => relay.api(`work/${work}/handoff`, { method: "POST", body: { summary: "Stuck", blockers: ["Key"] } })],
    ["next", (relay, token, work) => relay.call(token, "update_work", { id: work, status: "next" })],
    ["dropped", (relay, _, work) => patch(relay, `work/${work}`, { status: "dropped" })],
  ];
  for (const from of ["built", "released"]) {
    for (const [status, change] of clears) {
      const { relay, token } = await setup();
      const work = await worked(relay, token, () => [check()]);
      await markBuilt(relay, token, work);
      const { proof } = stored(relay, work);
      if (from === "released") await relay.call(token, "update_work", { id: work, status: "released" });
      assert.deepEqual([stored(relay, work).status, stored(relay, work).proof], [from, proof]);
      await change(relay, token, work);
      assert.deepEqual(verdict(relay, work), [status, null, null]);
    }
  }
});

test("later reports, edits and handoffs leave a verdict alone", async () => {
  const { relay, token } = await setup();
  const work = await worked(relay, token, () => [check()]);
  await markBuilt(relay, token, work);
  const { proof } = stored(relay, work);
  await send(token, { checks: [check({ result: "failed" })], state: state("content-2") });
  await handOff(relay, token, work);
  await relay.call(token, "update_work", { id: work, title: "New" });
  await patch(relay, `work/${work}`, { title: "Newer", status: "built" });
  // Verified stays Verified, also when it is marked built again.
  assert.equal((await markBuilt(relay, token, work, "content-2")).data.proof, "Verified when it was marked built.");
  assert.deepEqual(stored(relay, work).proof, proof);
  assert.deepEqual(verdict(relay, work), ["built", "verified", null]);
});

test("an unproven built task is judged again when an agent marks it built, not when a person repeats it", async () => {
  const { relay, token } = await setup();
  const work = await worked(relay, token);
  await patch(relay, `work/${work}`, { status: "built" });
  assert.deepEqual(verdict(relay, work), ["built", "unverified", "Sam"]);
  await send(token, { checks: [check()], state: state() });
  await patch(relay, `work/${work}`, { status: "built" });
  assert.deepEqual(verdict(relay, work), ["built", "unverified", "Sam"]);
  await markBuilt(relay, token, work);
  assert.deepEqual(verdict(relay, work), ["built", "verified", null]);
});

test("with proof required, an agent releases only a Verified task, and the refusal shows the way", async () => {
  const { relay, token } = await setup();
  await requireProof(relay);
  const work = await worked(relay, token);
  await patch(relay, `work/${work}`, { status: "built" });
  const before = everything(relay);
  const { error } = await relay.call(token, "update_work", { id: work, status: "released" });
  assert.equal(
    error,
    "Nothing was saved: this repo requires proof before an agent sets a task to released. No test ran. To prove it, claim it with claim_work if this session hasn't, run all the project's tests on their own, without a pipe. Then mark it built again and release it. If you can't, ask a person to release it.",
  );
  assert.deepEqual(everything(relay), before);
  await send(token, { checks: [check()], state: state() });
  assert.equal((await markBuilt(relay, token, work)).error, undefined);
  assert.equal((await relay.call(token, "update_work", { id: work, status: "released" })).data.status, "released");

  // A handoff without a status asks for nothing, so a task a person marked built doesn't stop it.
  const other = await worked(relay, token);
  await patch(relay, `work/${other}`, { status: "built" });
  assert.deepEqual((await handOff(relay, token, other)).data, { ok: true, status: "built" });
  assert.deepEqual(verdict(relay, other), ["built", "unverified", "Sam"]);
});

test("an unproven release keeps its verdict, and the reply says how to change it", async () => {
  const { relay, token } = await setup();
  const work = await worked(relay, token);
  await markBuilt(relay, token, work);
  const { data } = await relay.call(token, "update_work", { id: work, status: "released" });
  assert.equal(
    data.proof,
    "Released, but Unverified. No test ran. To prove it, claim it with claim_work if this session hasn't, run all the project's tests on their own, without a pipe. Then set it to built with update_work and release it again.",
  );
});

test("a session that has moved on is told to claim the task again", async () => {
  const { relay, token } = await setup();
  const work = await worked(relay, token, () => [check()]);
  await claim(relay, token);
  const { data } = await markBuilt(relay, token, work);
  assert.equal(data.proof, "Built, but Unverified. The latest facts didn't arrive. To prove it, claim it with claim_work, run its checks, then mark it built again.");
});

test("the run with the newest status check decides, with the checks of every run", async () => {
  const { relay, token } = await setup();
  const work = await claim(relay, token);
  await send(token, { checks: [types({ result: "failed" })] });
  await handOff(relay, token, work);
  await claim(relay, token, { session: "s2", machine: "laptop", folder: "f2" }, work);
  await send(token, { session: "s2", checks: [check()], state: state() });
  await handOff(relay, token, work);
  await send(token, { session: "s2", before: work, state: state() });
  await send(token, { state: state("content-9") }); // The first session is still open elsewhere.
  await relay.call(token, "mark_built", { id: work });
  assert.equal(stored(relay, work).proof.reason, "pnpm typecheck failed and hasn't passed since.");
  assert.deepEqual(stored(relay, work).proof.checks.map((row: Row) => [row.shown, row.result, row.ranOn]), [["pnpm test", "passed", "current"], ["pnpm typecheck", "failed", "current"]]);
});

/** Two sessions on two computers, one after the other. The first one's reports all arrive 90 seconds late. */
async function twoRuns(t: TestContext, first: "passed" | "failed", second: "passed" | "failed") {
  const zero = 1_800_000_000_000;
  t.mock.timers.enable({ apis: ["Date"], now: zero });
  const at = (seconds: number) => {
    t.mock.timers.setTime(zero + seconds * 1000);
    return zero + seconds * 1000;
  };
  const { relay, token } = await setup();
  const work = (await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" })).data.id as string;
  const mine = (await relay.call(token, "claim_work", { id: work })).data.session;
  at(20);
  await handOff(relay, token, work);
  const theirs = (await relay.call(token, "claim_work", { id: work })).data.session;
  await send(token, { session: "s2", sentAt: at(20), claimed: { work, session: theirs }, state: state() });
  await send(token, { session: "s2", sentAt: at(31), checks: [check({ result: second, ranAt: zero + 30_000 })], state: state() });
  at(90);
  await send(token, { sentAt: zero, claimed: { work, session: mine } });
  at(101);
  await send(token, { sentAt: zero + 11_000, checks: [check({ result: first, ranAt: zero + 10_000 })], state: state() });
  await handOff(relay, token, work);
  const mark = async (seconds: number) => {
    await send(token, { session: "s2", sentAt: at(seconds), before: work, state: state() });
    await relay.call(token, "mark_built", { id: work });
    return stored(relay, work).proof.verdict;
  };
  const late = await mark(102);
  // A quick report shows how far apart the clocks really are.
  await send(token, { sentAt: at(103), state: state() });
  const settled = await mark(104);
  t.mock.timers.reset();
  return { late, settled };
}

test("a late pass from another computer never clears a newer failure", async (t) => {
  assert.deepEqual(await twoRuns(t, "passed", "failed"), { late: "unverified", settled: "unverified" });
});

test("a pass clears another computer's failure once it surely ran later", async (t) => {
  assert.deepEqual(await twoRuns(t, "failed", "passed"), { late: "unverified", settled: "verified" });
});

test("a stored verdict stays small and keeps the failures", async () => {
  const { relay, token } = await setup();
  const many = Array.from({ length: 30 }, (_, i) => types({ checkId: `k${i}`, core: `x${i}`, shown: `x${i}`.padEnd(900, "y") }));
  const work = await worked(relay, token, () => [check({ result: "failed" }), ...many]);
  await markBuilt(relay, token, work);
  const { proof } = stored(relay, work);
  assert.equal(proof.checks.length, 10);
  assert.ok(proof.checks.some((row: Row) => row.result === "failed"));
  assert.ok(JSON.stringify(proof).length < 5000);
});

test("setStatus returns the status and the proof", async () => {
  const { relay, token } = await setup();
  const work = await worked(relay, token, () => [check()]);
  const db = await getDb(relay.env.DB as D1Database);
  const item = (await db.query.workItems.findMany()).find((row: Row) => row.id === work)!;
  const built = await setStatus(db, item, "built", { type: "human", name: "Sam" });
  assert.deepEqual([built.status, built.proof?.verdict], ["built", "verified"]);
  const next = await setStatus(db, { ...item, status: "built" }, "next", { type: "human", name: "Sam" });
  assert.deepEqual([next.status, next.proof], ["next", null]);
});

test("the project's checks are tidied, and replies give a list and a boolean", async () => {
  const { relay } = await setup();
  const list = ["  pnpm test ", "", "pnpm test", "cd web && pnpm test", "pnpm lint && pnpm test", "pnpm test 2>&1", "  "];
  assert.deepEqual(await patch(relay, "repos/app", { requiredChecks: list, requireProof: true }), { status: 200, body: { ok: true } });
  const kept = ["pnpm test", "cd web && pnpm test", "pnpm lint && pnpm test", "pnpm test 2>&1"];
  const read = async (path: string) => (await (await relay.api(path)).json()) as any;
  const projects = [(await read("repos/app")).repo, (await read("repos"))[0], (await read("me")).repos[0]];
  for (const project of projects) assert.deepEqual([project.requiredChecks, project.requireProof], [kept, true]);
  const made = (await (await relay.api("repos", { method: "POST", body: { name: "Other" } })).json()) as any;
  assert.deepEqual([made.requiredChecks, made.requireProof], [[], false]);
  // Fields left out keep their value.
  await patch(relay, "repos/app", { name: "App" });
  assert.deepEqual([(await read("repos"))[0].requiredChecks, (await read("repos"))[0].requireProof], [kept, true]);
  await patch(relay, "repos/app", { requiredChecks: [], requireProof: false });
  assert.deepEqual([(await read("repos"))[0].requiredChecks, (await read("repos"))[0].requireProof], [[], false]);
});

test("a check that could never count is refused with what to write instead", async () => {
  const { relay } = await setup();
  const before = everything(relay);
  const never = [
    "pnpm test | tail -5", "pnpm test || true", "pnpm test; echo done", "pnpm test `date`", "pnpm test $(date)", "(pnpm test)", "pnpm test &",
    "pnpm test 'open", 'pnpm test "open', "pnpm test && pnpm lint 'open", "pnpm test <<EOF", "pnpm test <<-EOF && pnpm lint", "#pnpm test", "# pnpm test",
    "pnpm test & pnpm lint", "pnpm test\npnpm lint", "timeout --preserve-status 60 pnpm test", "timeout -k 5 --preserve-status 60 pnpm test",
    "git stash && pnpm test && git stash pop",
  ];
  for (const command of never) {
    const { status, body } = await patch(relay, "repos/app", { name: "Changed", requiredChecks: ["pnpm lint", command] });
    assert.equal(status, 400, command);
    assert.match(body.error, /^Invalid check "/, command);
    assert.match(body.error, /(Write|List|Leave|Put|Close) /, command);
    // The plugin agrees: nothing it reports for this command could satisfy the list.
    const found = parseChecks(command, { cwd: "/repo", root: "/repo", listed: [command] });
    assert.ok(!found.some((row) => row.listed === command && row.certain), command);
  }
  const count = [
    "cd web && pnpm test", "pnpm lint && pnpm test", "pnpm test 2>&1", "timeout 60 pnpm test", "cd 'my app' && pnpm test", `pnpm test "it's"`,
    "pnpm test it\\'s", "pnpm test # it's quick", "pnpm test '#1'", "pytest -k '<<'",
    "git submodule update --init && pnpm test",
  ];
  for (const command of count) {
    const found = parseChecks(command, { cwd: "/repo", root: "/repo", listed: [command] });
    assert.ok(found.some((row) => row.listed === command && row.certain && row.subdir === ""), command);
    assert.equal((await patch(relay, "repos/app", { requiredChecks: [command] })).status, 200, command);
  }
  await patch(relay, "repos/app", { requiredChecks: [] });
  const bad = [
    { requiredChecks: "pnpm test" }, { requiredChecks: [1] }, { requiredChecks: null }, { requiredChecks: ["x".repeat(201)] },
    { requiredChecks: Array.from({ length: 21 }, (_, i) => `pnpm test:${i}`) }, { requireProof: "yes" }, { requireProof: 1 }, { requireProof: null },
  ];
  for (const body of bad) assert.equal((await patch(relay, "repos/app", { name: "Changed", ...body })).status, 400, JSON.stringify(body));
  assert.deepEqual(everything(relay), before);
});

test("the settings refuse a check for its git commands exactly when the plugin would never count it", async () => {
  const { relay } = await setup();
  const git = [
    "add -A", "am x", "apply x.diff", "bisect start", "blame a", "branch -a", "checkout main", "checkout -b x", "cherry-pick x", "clean -fdx", "commit -m x", "commit -m 'git stash'",
    "config a.b c", "describe", "diff --exit-code", "diff --output=x", "fetch", "gc", "grep x", "lfs pull", "log -1", "ls-files", "merge x", "mv a b", "notes list", "pull", "push", "read-tree x",
    "rebase main", "reflog", "remote -v", "reset --hard", "restore .", "rev-parse HEAD", "revert x", "rm a", "show", "sparse-checkout", "sparse-checkout list", "sparse-checkout set x",
    "stash", "stash -a", "stash -u", "stash list", "stash pop", "stash show -p", "status", "submodule", "submodule status", "submodule summary", "submodule update --init", "switch main",
    "tag x", "unheard-of", "update-index --refresh", "worktree add x", "worktree list", "--version", "--help stash", "",
    "-C . stash", "-C web status", "-c a.b=stash diff", "-c 'a.b=c d' stash", "--no-pager stash", "--no-pager log", "--git-dir .git stash", "--git-dir=.git status", "--new-option status", "--exec-path=x status",
    "'stash'", '"status"', "st'a'sh", "stat\\us", "status>x.log", "status 2>&1", "stash 2>/dev/null",
  ].map((rest) => `git ${rest}`.trim());
  const others = [
    "GIT_TRACE=1 git stash", "A='b c' git status", "/usr/bin/git stash", "/usr/bin/git status", "git.exe stash", "Git stash", "time git stash", "time -p git status", "timeout 60 git stash",
    "timeout -k 5 60 git status", "sudo git stash", "sudo -u git git status", "sudo -E git status", "env A=1 git stash", "nohup git log", "command git stash", "command git status", "exec git stash", "setsid git log",
    "echo git stash", "'my git' stash", "./git-stash.sh", "mv a b", "rm -rf dist", "sudo rm git", "cp .env.test .env", "pnpm install", "cd web", "command cd web", "A=1 cd web", "pushd web", "popd", "true",
  ];
  const commands = [...git, ...others];
  const table = [
    ...commands.flatMap((x) => [
      `${x} && pnpm test`, `pnpm test && ${x}`, `${x} && git pull && pnpm test`, `${x} && pnpm test && git stash pop`, `git stash && pnpm test && ${x}`, `git stash && ${x} && git lfs pull && pnpm test`,
    ]),
    "git stash && ./ci.sh && git stash pop", "cd web && git stash && pnpm test && git stash pop", "git stash&&pnpm test&&git stash pop",
    "git stash && pnpm test # && git stash pop", 'git stash && pnpm test "&& git stash pop"', "git stash && pnpm test a#b && git stash pop", "git pull && git pull && git pull && pnpm test && pnpm lint",
  ];
  const wrong: string[] = [];
  let refused = 0;
  for (const command of table) {
    const { status, body } = await patch(relay, "repos/app", { requiredChecks: [command] });
    if (status === 400) assert.match(body.error, /: between two git commands /, command);
    refused += Number(status === 400);
    const own = parseChecks(command, { cwd: "/repo", root: "/repo", listed: [command] }).filter((row) => row.listed === command && row.shown === command);
    assert.ok(own.length > 0 && own.every((row) => row.why === null), command);
    if (own.some((row) => row.certain) !== (status === 200)) wrong.push(`${status} ${command}`);
  }
  assert.deepEqual(wrong, []);
  assert.ok(refused > 100 && refused < table.length / 2, `${refused} of ${table.length}`);
});

test("an agent can't change either setting, and is told so", async () => {
  const { relay, token } = await setup();
  await requireProof(relay, ["pnpm test"]);
  const before = everything(relay);
  for (const settings of [{ requireProof: false }, { requiredChecks: [] }, { requireProof: null }]) {
    for (const [tool, args] of [["update_project", { project: "app", name: "Changed" }], ["create_project", { name: "New" }]] as const) {
      const { error } = await relay.call(token, tool, { ...args, ...settings });
      assert.equal(error, "Nothing was saved: only a person can set requiredChecks and requireProof, in the app.");
    }
  }
  assert.deepEqual(everything(relay), before);
  assert.deepEqual((await relay.call(token, "update_project", { project: "app", name: "App 2" })).data, { slug: "app", name: "App 2", repoUrl: "https://github.com/acme/app" });
});

test("any member can change the settings in the app", async () => {
  const { relay } = await setup();
  const workspace = all(relay, "SELECT workspace_id FROM projects")[0].workspace_id;
  await relay.devSignIn("kim@example.com", "Kim");
  await relay.joinWorkspace(workspace);
  assert.equal((await patch(relay, "repos/app", { requireProof: true })).status, 200);
  assert.equal(all(relay, "SELECT require_proof FROM projects WHERE slug = 'app'")[0].require_proof, 1);
});

test("the settings stay out of a project's history, and a restore leaves them alone", async () => {
  const { relay } = await setup();
  const history = () => all(relay, "SELECT * FROM revisions WHERE entity_type = 'project' ORDER BY rowid");
  await requireProof(relay, ["pnpm test"]);
  assert.equal(history().length, 1); // Only its creation.
  await patch(relay, "repos/app", { description: "New" });
  const edit = history()[1];
  await patch(relay, "repos/app", { requiredChecks: ["pnpm lint"] });
  assert.equal((await relay.api(`revisions/${edit.id}/restore`, { method: "POST" })).status, 200);
  const [project] = all(relay, "SELECT * FROM projects");
  assert.deepEqual([project.description, project.required_checks, project.require_proof], ["", '["pnpm lint"]', 1]);
  assert.equal(history().length, 3);
  for (const row of history()) assert.doesNotMatch(row.snapshot ?? "", /require/i);
});

test("the reason for refusing a check is true", async () => {
  const { relay } = await setup();
  const script = "Put it in a script, such as a package script, and list the command that runs the script.";
  const cases = [
    ["pnpm test 'open", "it has a quote that is never closed. Close it."],
    ["pnpm test 'a | b", "it has a quote that is never closed. Close it."],
    ["pnpm test <<EOF", `"<<" waits for more lines, and a check is a single line. ${script}`],
    ["# pnpm test", 'after "#" it is only a comment, so nothing runs. Leave out the "#".'],
    ...['pnpm test --grep="a & b"', "pytest -k 'a|b'", "pytest -k 'a;b'", "pytest -k '(a)'", "pnpm test a\\&b"].map((command) => [
      command, `Versolle doesn't accept "|", ";", "&", "\`" or parentheses, not even in quotes. ${script}`,
    ]),
    ["git stash && pnpm test && git stash pop", "between two git commands that may change files, a check may not run on the current code. Leave those git commands out."],
    ['pnpm test "a" & pnpm lint', 'a single "&", or one at the end, means nobody waits for the result. Leave it out, or write "&&" between two commands.'],
  ];
  for (const [command, why] of cases) {
    const { body } = await patch(relay, "repos/app", { requiredChecks: [command] });
    assert.equal(body.error, `Invalid check "${command}": ${why}`);
  }
});

test("a reply about a task that was built anyway never asks for a person", async () => {
  const { relay, token } = await setup();
  // An agent without the plugin had it last.
  const work = await worked(relay, token);
  await relay.call(token, "claim_work", { id: work, agent: "Codex" });
  assert.equal((await handOff(relay, token, work, { status: "built" })).data.proof, `Built, but Unverified. The latest facts didn't arrive. ${LAST_CLAIM} ${claimFirst(" and mark it built again")}`);
  const release = async () => (await relay.call(token, "update_work", { id: work, status: "released" }));
  // Already built, so only the release is left to ask for.
  await requireProof(relay);
  assert.equal(
    (await release()).error,
    `Nothing was saved: this repo requires proof before an agent sets a task to released. ${LAST_CLAIM} ${claimFirst(", mark it built again and release it")} Otherwise ask a person to release it.`,
  );
  await patch(relay, "repos/app", { requireProof: false });
  assert.equal((await release()).data.proof, `Released, but Unverified. The latest facts didn't arrive. ${LAST_CLAIM} ${claimFirst(", mark it built again and release it")}`);
});

test("a session that forgot to claim gets from No proof recorded to Verified", async () => {
  const { relay, token } = await setup();
  const work = (await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" })).data.id as string;
  await handOff(relay, token, work);
  await send(token, { checks: [check()], state: state() });
  assert.equal((await markBuilt(relay, token, work)).data.proof, NOT_PROVEN);
  assert.equal((await relay.call(token, "update_work", { id: work, status: "released" })).data.proof, `No proof recorded. ${claimFirst(", mark it built again and release it")}`);
  await claim(relay, token, {}, work);
  await send(token, { checks: [check()], state: state() });
  assert.equal((await markBuilt(relay, token, work)).data.proof, "Verified. Checks passed on the current code.");
});

test("an agent that repeats built without new facts leaves the verdict and the name alone", async () => {
  const { relay, token } = await setup();
  const work = await worked(relay, token, () => [check({ result: "failed" })]);
  await patch(relay, `work/${work}`, { status: "built" });
  const { proof } = stored(relay, work);
  assert.equal(proof.reason, "pnpm test failed and hasn't passed since.");
  const { data } = await relay.call(token, "mark_built", { id: work });
  assert.match(data.proof, /^Built, but Unverified\. The latest facts didn't arrive\. To prove it, /);
  assert.deepEqual(stored(relay, work).proof, proof);
  assert.deepEqual(verdict(relay, work), ["built", "unverified", "Sam"]);

  // The same where nothing was ever recorded.
  const none = (await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" })).data.id as string;
  await handOff(relay, token, none);
  await patch(relay, `work/${none}`, { status: "built" });
  assert.equal((await relay.call(token, "mark_built", { id: none })).data.proof, NOT_PROVEN);
  assert.deepEqual(verdict(relay, none), ["built", "none", "Sam"]);

  // Facts that do arrive replace it.
  await markBuilt(relay, token, work);
  assert.deepEqual(verdict(relay, work), ["built", "unverified", null]);
});

test("a status check proves one status change", async () => {
  for (const other of [false, true]) {
    const { relay, token } = await setup();
    await requireProof(relay);
    const work = (await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" })).data.id as string;
    if (other) {
      await relay.call(token, "claim_work", { id: work, agent: "Codex" });
      await relay.call(token, "leave_handoff", { id: work, summary: "Started", agent: "Codex" });
    }
    await claim(relay, token, {}, work);
    await send(token, { checks: [check()], state: state() });
    await handOff(relay, token, work);
    assert.match((await markBuilt(relay, token, work)).data.proof, /^Verified/);
    await relay.call(token, "update_work", { id: work, status: "active" });
    // The code may have changed since, and nothing says so.
    const before = everything(relay);
    const again = await relay.call(token, "mark_built", { id: work, ...(other && { agent: "Codex" }) });
    assert.match(again.error!, /The latest facts didn't arrive\./);
    assert.deepEqual(everything(relay), before);
    assert.match((await markBuilt(relay, token, work)).data.proof, /^Verified/);
  }
});

const checkedAt = (relay: Relay, work: string) => all(relay, "SELECT status_check_at FROM agent_runs WHERE work_item_id = ?", work)[0].status_check_at;

test("a refusal uses up its status check, so another session can't borrow it", async () => {
  const { relay, token } = await setup();
  await requireProof(relay);
  const work = await claim(relay, token, { session: "s2", machine: "laptop", folder: "f2" });
  await handOff(relay, token, work);
  await claim(relay, token, {}, work);
  await handOff(relay, token, work);
  assert.match((await markBuilt(relay, token, work)).error!, /No test ran\./);
  await send(token, { checks: [check()], state: state() });
  // The other session's own report was lost.
  const before = everything(relay);
  assert.match((await relay.call(token, "mark_built", { id: work })).error!, /The latest facts didn't arrive\./);
  assert.deepEqual(everything(relay), before);
  // The first one ran what the refusal asked for, and the plugin reports before each call.
  assert.match((await markBuilt(relay, token, work)).data.proof, /^Verified/);
});

test("a refused release uses up the status check sent for it too", async () => {
  const { relay, token } = await setup();
  await requireProof(relay);
  const work = await worked(relay, token);
  await patch(relay, `work/${work}`, { status: "built" });
  await send(token, { before: work, state: state() });
  assert.match((await relay.call(token, "update_work", { id: work, status: "released" })).error!, REFUSED);
  await send(token, { checks: [check()], state: state() });
  assert.match((await relay.call(token, "mark_built", { id: work })).error!, /The latest facts didn't arrive\./);
});

test("a status check that arrives while an older one is judged stays, also when the clocks move", async () => {
  for (const [newer, moved] of [[true, 0], [false, 5000]] as const) {
    const { relay, token } = await setup();
    await requireProof(relay);
    const work = await worked(relay, token);
    await send(token, { before: work, state: state() });
    // Between the refusal and its write. A quicker report moves the stored check, which is still the same one.
    const real = relay.env.DB as any;
    let landed = false;
    const wrap = (sql: string, statement: any): any => ({
      ...statement,
      sql,
      bind: (...values: any[]) => wrap(sql, statement.bind(...values)),
      run: async () => {
        if (/^update "agent_runs"/i.test(sql) && !landed) {
          landed = true;
          relay.env.DB = real;
          if (newer) await send(token, { before: work, state: state(), sentAt: (last += 50) });
          if (moved) relay.sqlite.exec(`UPDATE agent_runs SET status_check_at = status_check_at - ${moved}, clock_offset = clock_offset - ${moved}`);
        }
        return statement.run();
      },
    });
    relay.env.DB = { ...real, prepare: (sql: string) => wrap(sql, real.prepare(sql)) };
    assert.match((await relay.call(token, "mark_built", { id: work })).error!, /No test ran\./);
    relay.env.DB = real;
    assert.ok(landed);
    assert.equal(checkedAt(relay, work) !== null, newer);
  }
});

test("a call with a status that isn't one, or about another task, leaves the status check, and mark_built without a handoff uses it up", async () => {
  const { relay, token } = await setup();
  await requireProof(relay);
  const other = await worked(relay, token);
  const work = await claim(relay, token);
  await send(token, { checks: [check()], state: state() });
  await send(token, { before: work, state: state() });
  const before = everything(relay);
  assert.match((await relay.call(token, "update_work", { id: work, status: "finished" })).error!, /^Invalid status/);
  assert.match((await handOff(relay, token, work, { status: "finished" })).error!, /^Invalid status/);
  assert.match((await relay.call(token, "mark_built", { id: other })).error!, REFUSED);
  assert.deepEqual(everything(relay), before);
  await relay.call(token, "update_work", { id: other, status: "next" });
  assert.match((await relay.call(token, "mark_built", { id: work })).error!, /Leave a handoff before/);
  assert.equal(checkedAt(relay, work), null);
  await send(token, { before: work, state: state() });
  assert.match((await handOff(relay, token, work, { status: "built" })).data.proof, /^Verified/);
});

/** Runs `act` just before the next call writes anything about a task: after it has read and judged. */
function beforeWrite(relay: Relay, act: () => Promise<unknown>, times = 1) {
  const real = relay.env.DB as any;
  let left = times;
  let busy = false;
  const pause = async (statements: string[]) => {
    if (busy || !left || !statements.some((sql) => /^\s*(insert into|update) "(work_items|handoffs|sessions|activity|comments)"/i.test(sql))) return;
    left--;
    busy = true;
    await act();
    busy = false;
  };
  const wrap = (sql: string, statement: any): any => {
    const held = (run: () => Promise<unknown>) => async () => {
      await pause([sql]);
      return run();
    };
    return { ...statement, sql, bind: (...values: any[]) => wrap(sql, statement.bind(...values)), run: held(statement.run), all: held(statement.all), raw: held(statement.raw) };
  };
  relay.env.DB = {
    prepare: (sql: string) => wrap(sql, real.prepare(sql)),
    batch: async (statements: any[]) => {
      await pause(statements.map((statement) => statement.sql));
      return real.batch(statements);
    },
  };
  return () => {
    relay.env.DB = real;
    return times - left;
  };
}

type Act = (relay: Relay, token: string, work: string) => Promise<any>;
const ACTS: Record<string, Act> = {
  mark_built: (relay, token, work) => relay.call(token, "mark_built", { id: work }),
  "update_work built": (relay, token, work) => relay.call(token, "update_work", { id: work, status: "built", priority: "high" }),
  "update_work released": (relay, token, work) => relay.call(token, "update_work", { id: work, status: "released" }),
  "update_work active": (relay, token, work) => relay.call(token, "update_work", { id: work, status: "active" }),
  "update_work title": (relay, token, work) => relay.call(token, "update_work", { id: work, title: "New" }),
  "leave_handoff built": (relay, token, work) => handOff(relay, token, work, { status: "built", summary: "Built it" }),
  "leave_handoff released": (relay, token, work) => handOff(relay, token, work, { status: "released", summary: "Released it" }),
  "leave_handoff blocked": (relay, token, work) => handOff(relay, token, work, { blockers: ["Key"], summary: "Stuck" }),
  leave_handoff: (relay, token, work) => handOff(relay, token, work, { summary: "Halfway" }),
  block_work: (relay, token, work) => relay.call(token, "block_work", { id: work, reason: "Key" }),
  claim_work: (relay, token, work) => relay.call(token, "claim_work", { id: work, agent: "Codex", takeover: true }),
  "person built": (relay, _, work) => patch(relay, `work/${work}`, { status: "built" }),
  "person next": (relay, _, work) => patch(relay, `work/${work}`, { status: "next", body: "Later" }),
  "person hands off": async (relay, _, work) => ({ status: (await relay.api(`work/${work}/handoff`, { method: "POST", body: { summary: "By Sam", status: "released" } })).status }),
};

/** Everything two calls leave behind, without ids and times. */
const outcome = (relay: Relay, work: string) => ({
  task: [...verdict(relay, work), ...["title", "body", "priority"].map((name) => stored(relay, work)[name])],
  handoffs: all(relay, "SELECT summary, agent, automatic, session_id IS NOT NULL AS claimed FROM handoffs WHERE work_item_id = ? ORDER BY created_at", work),
  sessions: all(relay, "SELECT actor_name, status FROM sessions WHERE work_item_id = ? ORDER BY rowid", work),
  activity: all(relay, "SELECT actor_name, kind, body FROM activity WHERE work_item_id = ? ORDER BY rowid", work),
  comments: all(relay, "SELECT body FROM comments WHERE work_item_id = ?", work),
  checked: all(relay, "SELECT status_check_at IS NOT NULL AS checked FROM agent_runs"),
});
const answer = (reply: any) => [reply.error, reply.status ?? reply.data?.status, reply.data?.proof];

/** A claimed task with a pass and a fresh status check, which may be marked built already. */
async function ready(requires: boolean, built: boolean) {
  const { relay, token } = await setup();
  if (requires) await requireProof(relay);
  const work = await claim(relay, token);
  await send(token, { checks: [check()], state: state() });
  await handOff(relay, token, work);
  if (built) await markBuilt(relay, token, work);
  else await claim(relay, token, {}, work);
  await send(token, { before: work, state: state() });
  return { relay, token, work };
}

test("a call that lands between another's judging and its write counts as the first of the two", async () => {
  // Neither sets a status here: a claim's writes are in handoff.ts, and a handoff alone goes to whoever held the task.
  const { claim_work: _claim, leave_handoff: _handoff, ...changes } = ACTS;
  for (const [requires, built] of [[true, true], [true, false], [false, false]]) {
    for (const [name, act] of Object.entries(changes)) {
      for (const [otherName, other] of Object.entries(ACTS)) {
        const label = `${otherName}, then ${name}${built ? ", built" : ""}${requires ? ", proof required" : ""}`;
        const inOrder = await ready(requires, built);
        const expected = [answer(await other(inOrder.relay, inOrder.token, inOrder.work)), answer(await act(inOrder.relay, inOrder.token, inOrder.work))];
        const { relay, token, work } = await ready(requires, built);
        let first: unknown;
        const stop = beforeWrite(relay, async () => (first = answer(await other(relay, token, work))));
        const second = answer(await act(relay, token, work));
        assert.equal(stop(), 1, label);
        assert.deepEqual([first, second], expected, label);
        assert.deepEqual(outcome(relay, work), outcome(inOrder.relay, inOrder.work), label);
      }
    }
  }
});

test("a takeover beside a handoff can't leave the next agent with a Verified task", async () => {
  const { relay, token, work } = await ready(true, false);
  const stop = beforeWrite(relay, () => ACTS.claim_work(relay, token, work));
  const { error } = await handOff(relay, token, work, { status: "built" });
  stop();
  assert.match(error!, REFUSED);
  assert.deepEqual(verdict(relay, work), ["active", null, null]);
  assert.deepEqual(all(relay, "SELECT actor_name FROM sessions WHERE status = 'active'"), [{ actor_name: "Codex" }]);
});

test("a status check used up between the judging and the write doesn't count again", async () => {
  const { relay, token, work } = await ready(false, false);
  const stop = beforeWrite(relay, async () => {
    assert.match((await relay.call(token, "mark_built", { id: work })).data.proof, /^Verified/);
    await relay.call(token, "update_work", { id: work, status: "active" });
  });
  const { data } = await relay.call(token, "mark_built", { id: work });
  stop();
  assert.match(data.proof, /The latest facts didn't arrive\./);
  assert.deepEqual(verdict(relay, work), ["built", "unverified", null]);
});

test("a task that keeps changing is left alone, and the reply says nothing was saved", async () => {
  const message = "Nothing was saved: this task kept changing at the same moment. Look at it again, then try again.";
  for (const name of ["mark_built", "update_work active", "leave_handoff built", "leave_handoff blocked", "block_work", "person next", "person hands off"]) {
    const { relay, token, work } = await ready(false, false);
    const flip = () => relay.sqlite.exec("UPDATE work_items SET status = CASE status WHEN 'next' THEN 'inbox' ELSE 'next' END");
    let before: unknown;
    const stop = beforeWrite(relay, async () => {
      flip();
      before = outcome(relay, work);
    }, 100);
    const reply = name === "person hands off"
      ? await relay.api(`work/${work}/handoff`, { method: "POST", body: { summary: "By Sam", status: "released" } }).then(async (res) => ({ status: res.status, body: (await res.json()) as any }))
      : await ACTS[name](relay, token, work);
    const tries = stop();
    assert.ok(tries > 1 && tries < 10, `${name}: ${tries}`);
    if (name.startsWith("person")) assert.deepEqual(reply, { status: 409, body: { error: message } }, name);
    else assert.equal(reply.error, message, name);
    assert.deepEqual(outcome(relay, work), before, name);
  }
});

test("an edit without a status never brings an old one back", async () => {
  const { relay, token, work } = await ready(true, true);
  const stop = beforeWrite(relay, async () => {
    await relay.call(token, "update_work", { id: work, status: "next", body: "Changed", priority: "urgent" });
  });
  await patch(relay, `work/${work}`, { title: "Newer" });
  stop();
  const { status, proof, title, body, priority } = stored(relay, work);
  assert.deepEqual([status, proof, title, body, priority], ["next", null, "Newer", "Changed", "urgent"]);
});

test("a run that has moved on still counts for every task it claimed, also without a check", async () => {
  const { relay, token } = await setup();
  const first = await claim(relay, token);
  const second = await claim(relay, token);
  await send(token, { stopped: "ended" });
  // The same session goes on with its last task, and a subagent takes a third.
  await send(token, { source: "resume", repo: REPO }, "agent/start");
  const third = await claim(relay, token, { agentId: "helper" });
  for (const [work, agentId] of [[first, ""], [second, ""], [third, "helper"]]) {
    const claims = all(relay, "SELECT r.agent_id, s.id FROM sessions s JOIN agent_runs r ON r.id = s.run_id WHERE s.work_item_id = ?", work);
    assert.equal(claims.length, work === second ? 2 : 1);
    assert.deepEqual([...new Set(claims.map((row) => row.agent_id))], [agentId], work);
    // Unverified, where a task that no run ever had says that nothing was recorded.
    assert.equal((await patch(relay, `work/${work}`, { status: "built" })).status, 200);
    assert.equal(verdict(relay, work)[1], "unverified", work);
  }
});
