import assert from "node:assert/strict";
import { test } from "node:test";
import { addCommit, claimRefusal, gitDetails, pickSession, recoveredHandoff } from "../apps/web/src/lib/checkpoint.ts";
import { repoKey } from "../apps/web/src/lib/github-url.ts";

const MIN = 60_000;
const commit = { branch: "feat/search", commit: "a41c9e2", subject: "Accept an assignee", files: ["api.ts"], machine: "studio-pc" };
const live = (over = {}) => ({ id: "ses_1", workItemId: "wrk_1", machine: null, branch: null, ...over });
const session = { actorType: "agent", actorName: "Claude Code", machine: "Studio PC", startedAt: 0 };
const previous = {
  summary: "Agreed the design",
  nextAction: "Extend the API",
  resumeInstructions: "",
  remaining: ["API", "Menu"],
  decisions: ["Reuse the filter"],
  blockers: ["Waiting on Sam"],
};

test("repoKey treats every remote form of one repo as the same", () => {
  for (const url of [
    "https://github.com/Acme/App",
    "https://www.github.com/acme/app.git",
    "git@github.com:acme/app.git",
    "ssh://git@github.com/acme/app.git",
    "https://user:secret@github.com/acme/app/",
  ]) {
    assert.equal(repoKey(url), "github.com/acme/app", url);
  }
});

test("repoKey rejects what is not a repo address", () => {
  for (const url of [null, "", "not a url", "https://github.com", "C:/code/app"]) assert.equal(repoKey(url), null, String(url));
});

test("a commit goes to the only open session", () => {
  assert.equal(pickSession([live()], commit)?.id, "ses_1");
});

test("a commit goes to the session already on that branch", () => {
  const open = [live({ id: "a", branch: "main" }), live({ id: "b", branch: "feat/search" })];
  assert.equal(pickSession(open, commit)?.id, "b");
});

test("a commit goes to the session on that computer", () => {
  const open = [live({ id: "a", machine: "laptop" }), live({ id: "b", machine: "Studio-PC" })];
  assert.equal(pickSession(open, commit)?.id, "b");
});

test("a commit is not guessed when two sessions fit", () => {
  assert.equal(pickSession([live({ id: "a" }), live({ id: "b" })], commit), null);
});

test("a named work item wins over guessing", () => {
  const open = [live({ id: "a" }), live({ id: "b", workItemId: "wrk_2" })];
  assert.equal(pickSession(open, { ...commit, workId: "wrk_2" })?.id, "b");
  assert.equal(pickSession(open, { ...commit, workId: "wrk_gone" }), null);
});

test("commits add up into one checkpoint", () => {
  const first = addCommit(null, commit);
  const second = addCommit(first, { ...commit, commit: "b52d0f3", subject: "Add the menu", files: ["api.ts", "menu.tsx"] });
  assert.deepEqual(second, {
    gitBranch: "feat/search",
    gitCommit: "b52d0f3",
    subject: "Add the menu",
    machine: "studio-pc",
    commits: 2,
    filesTouched: ["api.ts", "menu.tsx"],
  });
});

test("a checkpoint keeps at most 50 files", () => {
  const files = Array.from({ length: 80 }, (_, i) => `f${i}`);
  assert.equal(addCommit(null, { ...commit, files }).filesTouched.length, 50);
});

test("a recovered handoff says nobody wrote it and points at the last commit", () => {
  const handoff = recoveredHandoff(session, addCommit(null, commit), null);
  assert.equal(handoff.summary, "No handoff was left. Recovered from git: 1 commit, the last one “Accept an assignee”.");
  assert.equal(handoff.gitBranch, "feat/search");
  assert.equal(handoff.gitCommit, "a41c9e2");
  assert.deepEqual(handoff.filesTouched, ["api.ts"]);
  assert.match(handoff.nextAction, /feat\/search/);
  assert.match(handoff.resumeInstructions, /Studio PC/);
});

test("a recovered handoff keeps the plan from the handoff before it", () => {
  const handoff = recoveredHandoff(session, addCommit(null, commit), previous);
  assert.deepEqual(handoff.remaining, ["API", "Menu"]);
  assert.deepEqual(handoff.decisions, ["Reuse the filter"]);
  assert.deepEqual(handoff.blockers, ["Waiting on Sam"]);
  assert.match(handoff.resumeInstructions, /Agreed the design/);
  assert.match(handoff.resumeInstructions, /Extend the API/);
});

test("a recovered handoff admits when nothing was committed", () => {
  const handoff = recoveredHandoff(session, null, null);
  assert.equal(handoff.summary, "No handoff was left, and no commits were recorded.");
  assert.equal(handoff.gitBranch, null);
});

test("a fresh session is refused and needs the user's word to take over", () => {
  const message = claimRefusal(session, 115 * MIN, 120 * MIN);
  assert.match(message, /Claude Code on Studio PC/);
  assert.match(message, /5 min ago/);
  assert.match(message, /Ask the user/);
});

test("a quiet agent session can be taken over without asking", () => {
  const message = claimRefusal(session, null, 180 * MIN);
  assert.match(message, /3 h ago/);
  assert.match(message, /takeover/);
  assert.doesNotMatch(message, /Ask the user/);
});

test("a person's session always needs the user's word", () => {
  assert.match(claimRefusal({ ...session, actorType: "human" }, null, 5000 * MIN), /Ask the user/);
});

test("git details fill in what the agent left out, and never replace what it wrote", () => {
  const saved = addCommit(null, commit);
  assert.deepEqual(gitDetails({}, saved), { gitBranch: "feat/search", gitCommit: "a41c9e2", filesTouched: ["api.ts"] });
  assert.deepEqual(gitDetails({ gitBranch: "main", gitCommit: "fff", filesTouched: ["x"] }, saved), {
    gitBranch: "main",
    gitCommit: "fff",
    filesTouched: ["x"],
  });
  assert.deepEqual(gitDetails({}, null), { gitBranch: null, gitCommit: null, filesTouched: [] });
});

test("a session seen seconds ago reads as just now", () => {
  assert.match(claimRefusal(session, 120 * MIN, 120 * MIN), /Last sign of it: just now\./);
});
