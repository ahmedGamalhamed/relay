// What a merge on GitHub does to a task that the plugin reports on, or whose project requires proof.
import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

const { handleApi } = await import("../apps/web/src/lib/api.ts");
const { readProof } = await import("../apps/web/src/lib/proof.ts");
const { mergeWords, reasonWords, verdictWords } = await import("../apps/web/src/app/logic.ts");

const REPO = "https://github.com/acme/app.git";
const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);

let last = 0;
const tick = () => (last = Math.max(Date.now(), last + 1));
let checks = 0;
const check = (over: Record<string, unknown> = {}) => ({
  toolUseId: `t${++checks}`, checkId: "pnpm test", shown: "pnpm test", core: "pnpm test", subdir: "", kind: "test",
  full: true, whole: true, result: "passed", why: null, contentId: "content-1", listed: null, ranAt: tick(), ...over,
});
/** The folder on the task's branch, with everything committed. */
const state = (over: Record<string, unknown> = {}) => ({
  repo: REPO, branch: "feature", commit: HEAD, commits: [{ id: HEAD, subject: "Add search", made: { at: tick(), branch: "feature" } }], files: ["a.ts"], uncommitted: [], unpushed: 0,
  contentId: "content-1", ...over,
});

async function setup() {
  last = 0;
  const relay = startRelay();
  await relay.signIn();
  await relay.addProject();
  const { token } = await relay.token();
  const send = async (over: Record<string, unknown> = {}) => {
    const body = { v: "1.0.0", agent: "claude-code", session: "s1", folder: "f1", machine: "studio", sentAt: tick(), ...over };
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const res = await handleApi(new Request("https://relay.test/api/agent/report", { method: "POST", headers, body: JSON.stringify(body) }), "agent/report");
    assert.equal(res.status, 200);
  };
  const patch = async (path: string, body: unknown) => {
    const res = await relay.api(path, { method: "PATCH", body });
    await relay.settled();
    return res.status;
  };
  /** A task claimed in a session with the plugin. */
  const claim = async (over: Record<string, unknown> = {}) => {
    const work = (await relay.call(token, "create_work", { project: "app", type: "task", title: "Search" })).data.id as string;
    const { data } = await relay.call(token, "claim_work", { id: work, agent: "Claude Code" });
    await send({ claimed: { work, session: data.session }, ...over });
    return work;
  };
  const handOff = (work: string, args: Record<string, unknown> = {}) =>
    relay.call(token, "leave_handoff", { id: work, summary: "Search works", nextAction: "None", remaining: [], gitBranch: "feature", gitCommit: HEAD, ...args });
  /** The same with its checks, its last state and a handoff that says nothing is left. */
  const finished = async (ran: () => unknown[] = () => [check()], at: Record<string, unknown> = {}) => {
    const work = await claim();
    await send({ checks: ran(), state: state(at) });
    await handOff(work);
    return work;
  };
  const merge = async (commits = [HEAD]) => {
    relay.github.pulls.push({ number: 34, branch: "feature", base: "main", mergedAt: new Date(Date.now() + 5000).toISOString(), commits });
    await look();
  };
  /** Someone opens the project, which looks for merges. */
  const look = async () => {
    relay.sqlite.exec("UPDATE projects SET merges_checked_at = NULL");
    assert.equal((await relay.api("projects/app")).status, 200);
    await relay.settled();
  };
  const row = (work: string) => relay.sqlite.prepare("SELECT * FROM work_items WHERE id = ?").get(work) as any;
  const verdict = (work: string) => {
    const { status, proof, built_by } = row(work);
    return [status, readProof(proof)?.verdict ?? null, built_by];
  };
  /** What the task's page says. */
  const page = async (work: string) => {
    const { item } = await (await relay.api(`work/${work}`)).json();
    const proof = readProof(item.proof);
    return { verdict: verdictWords(item), reason: proof && reasonWords(proof), moved: mergeWords(item) };
  };
  return { relay, token, send, patch, claim, handOff, finished, merge, look, row, verdict, page };
}
const YES = { mergeReleases: "yes" };

test("an active task that a merge moves is Verified when its checks passed on what was merged", async () => {
  for (const [settings, status] of [[{}, "built"], [YES, "released"], [{ ...YES, requireProof: true }, "released"]] as const) {
    const { patch, finished, merge, verdict, page } = await setup();
    if (Object.keys(settings).length) assert.equal(await patch("projects/app", settings), 200);
    const work = await finished();
    await merge();
    assert.deepEqual(verdict(work), [status, "verified", null]);
    assert.deepEqual(await page(work), { verdict: "Verified", reason: "Checks passed on the code that PR 34 merged.", moved: "Moved by the merge of PR 34" });
  }
});

test("a merge never makes a task Verified when the checks ran on anything else", async () => {
  const unsure = "Couldn't confirm that the checks ran on the code that was merged.";
  const cases: Record<string, [Parameters<Awaited<ReturnType<typeof setup>>["finished"]>, string[], string]> = {
    "the pull request got another commit": [[], [HEAD, OTHER], unsure],
    "a file wasn't committed": [[undefined, { uncommitted: ["b.ts"] }], [HEAD], unsure],
    "git didn't say what the folder holds": [[undefined, { contentId: null }], [HEAD], unsure],
    "the checks are from before the last edit": [[() => [check({ contentId: "content-0" })]], [HEAD], "Code changed after the last passing check."],
    "the last check failed": [[() => [check(), check({ result: "failed" })]], [HEAD], "pnpm test failed and hasn't passed since."],
    "nothing ran": [[() => []], [HEAD], "No test ran."],
  };
  for (const [name, [args, commits, reason]] of Object.entries(cases)) {
    for (const settings of [{}, { ...YES, requireProof: true }]) {
      const { patch, finished, merge, verdict, page } = await setup();
      await patch("projects/app", { mergeReleases: null, ...settings });
      const work = await finished(...args);
      await merge(commits);
      // Required proof holds agents back, not merges.
      assert.deepEqual(verdict(work), ["requireProof" in settings ? "released" : "built", "unverified", null], name);
      assert.equal((await page(work)).reason, reason, name);
    }
  }
});

test("a folder that git only half described after its last commit doesn't count as what was merged", async () => {
  const { send, claim, handOff, merge, verdict } = await setup();
  const work = await claim();
  await send({ state: state() });
  // A later report has the content's id alone, so the commit is from before it.
  await send({ checks: [check({ contentId: "content-2" })], state: state({ branch: "", commit: null, commits: [], files: [], contentId: "content-2" }) });
  await handOff(work);
  await merge();
  assert.deepEqual(verdict(work), ["built", "unverified", null]);
});

test("a task without the plugin that a merge moves says that nothing was recorded, also where proof is required", async () => {
  for (const settings of [YES, { ...YES, requireProof: true }]) {
    const { relay, token, patch, handOff, merge, verdict, page } = await setup();
    await patch("projects/app", settings);
    const work = (await relay.call(token, "create_work", { project: "app", type: "task", title: "Search", status: "active" })).data.id;
    await handOff(work);
    await merge();
    assert.deepEqual(verdict(work), ["released", "none", null]);
    assert.deepEqual(await page(work), { verdict: "No proof recorded", reason: "No proof recorded.", moved: "Moved by the merge of PR 34" });
  }
});

test("a merge that releases a built task keeps its verdict and who marked it", async () => {
  for (const requireProof of [false, true]) {
    for (const ran of [() => [check()], () => [check({ result: "failed" })]]) {
      const { patch, finished, merge, row, verdict, page } = await setup();
      await patch("projects/app", { ...YES, requireProof });
      const work = await finished(ran);
      await patch(`work/${work}`, { status: "built" });
      const [, was, by] = verdict(work);
      const { reason, checks: ranChecks } = JSON.parse(row(work).proof);
      assert.ok(by);
      assert.equal(was, ran().length && (ran()[0] as any).result === "passed" ? "verified" : "unverified");
      assert.equal((await page(work)).moved, null);
      // The merged code is another than the one it was judged on, and that changes nothing: the verdict is about then.
      await merge([HEAD, OTHER]);
      assert.deepEqual(verdict(work), ["released", was, by]);
      assert.deepEqual([JSON.parse(row(work).proof).reason, JSON.parse(row(work).proof).checks], [reason, ranChecks]);
      const says = await page(work);
      assert.equal(says.moved, "Moved by the merge of PR 34");
      if (was === "verified") assert.equal(says.reason, "Checks passed on the code as it was when this was marked built.");
    }
  }
});

test("a task built before verdicts existed is released by a merge without one", async () => {
  const { relay, patch, finished, merge, verdict, page } = await setup();
  await patch("projects/app", YES);
  const work = await finished();
  await patch(`work/${work}`, { status: "built" });
  relay.sqlite.exec("UPDATE work_items SET proof = NULL, built_by = NULL");
  await merge();
  assert.deepEqual(verdict(work), ["released", "none", null]);
  assert.equal((await page(work)).verdict, "No proof recorded");
});

test("work on main itself keeps its verdict, and the page says what moved it", async () => {
  const { relay, patch, finished, look, verdict, page } = await setup();
  await patch("projects/app", YES);
  const work = await finished();
  relay.sqlite.exec("UPDATE handoffs SET git_branch = 'main'");
  await patch(`work/${work}`, { status: "built" });
  relay.github.commits[HEAD] = { date: new Date(Date.now() + 5000).toISOString(), onMain: true };
  await look();
  assert.deepEqual(verdict(work).slice(0, 2), ["released", "verified"]);
  assert.equal((await page(work)).moved, "Moved by the merge to main");
});

test("a person who takes a merged task back clears the verdict, and the same merge leaves it there", async () => {
  const { patch, finished, merge, look, verdict, page } = await setup();
  const work = await finished();
  await merge();
  assert.deepEqual(verdict(work), ["built", "verified", null]);
  await patch(`work/${work}`, { status: "active" });
  assert.deepEqual(verdict(work), ["active", null, null]);
  await look();
  assert.deepEqual(verdict(work), ["active", null, null]);
  // Built again by a person, so the page no longer says that the merge did it.
  await patch(`work/${work}`, { status: "built" });
  assert.deepEqual(verdict(work).slice(0, 2), ["built", "verified"]);
  assert.ok(verdict(work)[2]);
  assert.equal((await page(work)).moved, null);
});

test("a merge isn't what released a task that a person released", async () => {
  const { patch, finished, merge, page } = await setup();
  const work = await finished();
  await merge();
  assert.equal((await page(work)).moved, "Moved by the merge of PR 34");
  await patch(`work/${work}`, { status: "released" });
  assert.equal((await page(work)).moved, null);
});

test("a session that ended without a handoff never said its work is done, so a merge leaves its task open", async () => {
  const { relay, send, claim, merge, look, row, verdict } = await setup();
  const work = await claim();
  await send({ checks: [check()], state: state() });
  await merge();
  assert.deepEqual([verdict(work)[0], row(work).merged_pr], ["active", 34]);
  await send({ stopped: "ended" });
  assert.equal((relay.sqlite.prepare("SELECT automatic FROM handoffs").get() as any).automatic, 1);
  await look();
  // It shows the merge, and stays for a person or the next session to finish.
  assert.deepEqual([verdict(work)[0], row(work).merged_pr], ["active", 34]);
});

// A teammate's commit that a pull brought to main. The plugin reports it without saying that it was made here.
const PULLED = "c".repeat(40);
const pulled = (over: Record<string, unknown> = {}) =>
  state({ branch: "main", commit: PULLED, commits: [{ id: PULLED, subject: "Someone else's work" }], contentId: "content-main", ...over });
const onMain = (relay: any, commit = PULLED) =>
  void (relay.github.commits[commit] = { date: new Date(Date.now() + 5000).toISOString(), onMain: true });
const gitOf = (relay: any) => ({ ...(relay.sqlite.prepare("SELECT git_branch, git_commit FROM handoffs ORDER BY created_at DESC LIMIT 1").get() as object) });

test("a pulled commit doesn't release a task whose pull request is still open", async () => {
  for (const releases of ["yes", null]) {
    const { relay, token, send, patch, claim, merge, look, row, page } = await setup();
    if (releases) await patch("projects/app", { mergeReleases: releases });
    const work = await claim();
    await send({ checks: [check()], state: state() });
    await send({ state: pulled() });
    await relay.call(token, "leave_handoff", { id: work, summary: "PR is open", nextAction: "Merge the PR", remaining: [], status: "built" });
    assert.deepEqual(gitOf(relay), { git_branch: "feature", git_commit: HEAD });
    onMain(relay);
    relay.github.pulls.push({ number: 34, branch: "feature", base: "main", mergedAt: null, commits: [HEAD] });
    await look();
    // Without a merge nobody is asked whether it released anything either.
    assert.deepEqual([row(work).status, row(work).merged_at, (await page(work)).moved], ["built", null, null]);
    // The teammate's commit isn't in the task's log. It stays in the facts.
    assert.deepEqual(relay.sqlite.prepare("SELECT body FROM activity WHERE kind = 'commit'").all().map((one: any) => one.body), ["aaaaaaa Add search"]);
    assert.match((relay.sqlite.prepare("SELECT facts FROM handoffs").get() as any).facts, /Someone else's work/);
    relay.github.pulls.length = 0;
    await merge();
    assert.deepEqual([row(work).status, row(work).merged_pr], [releases ? "released" : "built", 34]);
  }
});

test("a pulled commit doesn't release a task that has nothing committed", async () => {
  for (const branch of ["main", "feature"]) {
    const { relay, token, send, patch, claim, merge, look, row } = await setup();
    await patch("projects/app", { mergeReleases: "yes" });
    const work = await claim();
    await send({ state: pulled({ branch, uncommitted: ["a.ts"] }) });
    await relay.call(token, "leave_handoff", { id: work, summary: "Not committed", nextAction: "Commit", remaining: ["Commit it"], status: "built" });
    onMain(relay);
    await look();
    assert.deepEqual([row(work).status, row(work).merged_at], ["built", null]);
    // A pull request from the branch the folder happened to be on isn't this task's either.
    await merge([PULLED]);
    assert.deepEqual([row(work).status, row(work).merged_at], ["built", null], branch);
  }
});

test("after a merge, going back to main and pulling keeps the merge on the task", async () => {
  const { relay, send, claim, merge, look, row, verdict } = await setup();
  const work = await claim();
  await send({ checks: [check()], state: state() });
  await merge();
  await send({ state: pulled() });
  onMain(relay);
  await send({ stopped: "ended" });
  assert.deepEqual(gitOf(relay), { git_branch: "feature", git_commit: HEAD });
  await look();
  assert.deepEqual([verdict(work)[0], row(work).merged_pr], ["active", 34]);
});

test("a later session that only looked doesn't hide the branch a merge is found by", async () => {
  const { relay, token, send, claim, handOff, merge, row } = await setup();
  const work = await claim();
  await send({ state: state() });
  await handOff(work, { gitCommit: undefined, remaining: ["Merge it"] });
  const { data } = await relay.call(token, "claim_work", { id: work, agent: "Claude Code" });
  await send({ session: "s2", claimed: { work, session: data.session } });
  await send({ session: "s2", state: pulled() });
  await send({ session: "s2", stopped: "ended" });
  assert.equal(relay.sqlite.prepare("SELECT count(*) AS n FROM handoffs").get()!.n, 2);
  await merge();
  assert.deepEqual([row(work).status, row(work).merged_pr], ["active", 34]);
});

test("a corrected handoff keeps the task's own branch and commit, unless it names others", async () => {
  const { relay, token, send, claim, merge, row } = await setup();
  const work = await claim();
  await send({ checks: [check()], state: state() });
  const hand = (args: Record<string, unknown> = {}) =>
    relay.call(token, "leave_handoff", { id: work, summary: "PR is open", nextAction: "Merge the PR", remaining: [], status: "built", ...args });
  await hand();
  await send({ state: pulled() });
  await hand({ gitBranch: "renamed" });
  assert.deepEqual(gitOf(relay), { git_branch: "renamed", git_commit: null });
  await hand();
  assert.deepEqual(gitOf(relay), { git_branch: "feature", git_commit: HEAD });
  await merge();
  assert.equal(row(work).merged_pr, 34);
});

test("a commit made in the folder before the claim is an earlier task's, however late it is seen", async () => {
  const { relay, token, send, patch, claim, look, row } = await setup();
  await patch("projects/app", { mergeReleases: "yes" });
  const before = { id: OTHER, subject: "The task before", made: { at: tick(), branch: "earlier" } };
  const work = await claim();
  // Its pull request was merged with a merge commit, and a pull brings it back.
  await send({ state: pulled({ commits: [{ id: PULLED, subject: "Merge pull request 33" }, before] }) });
  await relay.call(token, "leave_handoff", { id: work, summary: "Not committed", nextAction: "Commit", status: "built" });
  assert.deepEqual(gitOf(relay), { git_branch: null, git_commit: null });
  relay.github.pulls.push({ number: 33, branch: "earlier", base: "main", mergedAt: new Date(Date.now() + 5000).toISOString(), commits: [OTHER] });
  onMain(relay, OTHER);
  await look();
  assert.deepEqual([row(work).status, row(work).merged_at], ["built", null]);
});

test("a commit first seen after the switch back to main keeps the branch it was made on", async () => {
  for (const ended of [false, true]) {
    const { relay, token, send, claim } = await setup();
    const work = await claim();
    const own = { id: HEAD, subject: "Add search", made: { at: tick(), branch: "feature" } };
    // Merged with a merge commit and pulled, all in one turn.
    const seen = pulled({ commits: [{ id: PULLED, subject: "Merge pull request 34" }, own] });
    const [turn, end] = [tick(), tick()];
    if (ended) await send({ sentAt: end, stopped: "ended" });
    await send({ sentAt: ended ? turn : tick(), state: seen });
    if (!ended) await relay.call(token, "leave_handoff", { id: work, summary: "Merged", nextAction: "None" });
    assert.deepEqual(gitOf(relay), { git_branch: "feature", git_commit: HEAD }, String(ended));
  }
});

test("an older commit that a pull brings back doesn't replace the newer work on another branch", async () => {
  const { relay, send, claim } = await setup();
  await claim();
  const first = { id: HEAD, subject: "Add search", made: { at: tick(), branch: "feature" } };
  await send({ state: state({ commits: [first] }) });
  await send({ state: state({ branch: "second", commit: OTHER, commits: [{ id: OTHER, subject: "Second", made: { at: tick(), branch: "second" } }] }) });
  await send({ state: pulled({ commits: [{ id: PULLED, subject: "Merge pull request 34" }, first] }) });
  await send({ stopped: "ended" });
  assert.deepEqual(gitOf(relay), { git_branch: "second", git_commit: OTHER });
});

test("an older commit that nobody had seen yet doesn't replace the newer work either", async () => {
  for (const ended of [false, true]) {
    const { relay, token, send, claim } = await setup();
    const work = await claim();
    // Committed and left again in one command, so no report has it.
    const first = { id: HEAD, subject: "Add search", made: { at: tick(), branch: "feature" } };
    await send({ state: state({ branch: "second", commit: OTHER, commits: [{ id: OTHER, subject: "Second", made: { at: tick(), branch: "second" } }] }) });
    await send({ state: state({ branch: "main", commits: [] }) });
    const seen = { state: pulled({ commits: [{ id: PULLED, subject: "Merge pull request 34" }, first] }) };
    await send(seen);
    if (ended) await send({ stopped: "ended" });
    else await relay.call(token, "leave_handoff", { id: work, summary: "One of two is merged", nextAction: "Merge the other" });
    assert.deepEqual(gitOf(relay), { git_branch: "second", git_commit: OTHER }, String(ended));
    assert.equal(relay.sqlite.prepare("SELECT count(*) AS n FROM activity WHERE kind = 'commit'").get()!.n, 2);
  }
});

test("work committed to main itself still counts once it is pushed", async () => {
  const { relay, token, send, patch, claim, look, row } = await setup();
  await patch("projects/app", { mergeReleases: "yes" });
  const work = await claim();
  await send({ checks: [check()], state: state({ branch: "main", commits: [{ id: HEAD, subject: "Add search", made: { at: tick(), branch: "main" } }] }) });
  await relay.call(token, "leave_handoff", { id: work, summary: "Pushed", nextAction: "None", status: "built" });
  onMain(relay, HEAD);
  await look();
  assert.deepEqual([row(work).status, row(work).merged_pr], ["released", null]);
});

test("a follow-up filed as built waits in Inbox where proof is required, and a person can accept it", async () => {
  const { relay, token, patch, claim, verdict } = await setup();
  await patch("projects/app", { requireProof: true });
  const origin = await claim();
  const { data, error } = await relay.call(token, "create_work", { project: "app", type: "task", title: "Fix the typecheck", followsId: origin, status: "built" });
  assert.equal(error, undefined);
  assert.deepEqual(verdict(data.id), ["inbox", null, null]);
  assert.equal(await patch(`work/${data.id}`, { status: "next" }), 200);
  assert.deepEqual(verdict(data.id), ["next", null, null]);
  assert.match((await relay.call(token, "update_work", { id: data.id, status: "built" })).error ?? "", /requires proof/);
});

test("an agent that marks a merged task built hears how to prove it, and that way works", async () => {
  const { relay, token, send, patch, finished, merge, verdict } = await setup();
  await patch("projects/app", YES);
  const work = await finished(() => []);
  await merge();
  const { data } = await relay.call(token, "mark_built", { id: work });
  assert.deepEqual([data.status, verdict(work)[0]], ["released", "released"]);
  // mark_built leaves a released task as it is, so the advice can't be to call it again.
  assert.match(data.proof, /Then set it to built with update_work and release it again\.$/);
  await send({ checks: [check()], state: state() });
  await send({ before: work, state: state() });
  assert.match((await relay.call(token, "update_work", { id: work, status: "built" })).data.proof, /^Verified/);
  assert.equal((await relay.call(token, "update_work", { id: work, status: "released" })).data.proof, "Verified when it was marked built.");
});
