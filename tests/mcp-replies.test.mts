import assert from "node:assert/strict";
import { test } from "node:test";
import { listReply, replyText, startReply, workReply } from "../apps/web/src/lib/mcp-replies.ts";

const item = (over = {}) => ({
  id: "wrk_1",
  workspaceId: "wsp_1",
  projectId: "prj_1",
  type: "task",
  title: "Filter search",
  body: "A long description",
  status: "active",
  priority: "high",
  createdBy: "usr_1",
  createdAt: 1,
  updatedAt: 1,
  ...over,
});
const projects = [{ id: "prj_1", slug: "relay" }];
const handoff = {
  id: "hnd_1",
  workItemId: "wrk_1",
  summary: "Search accepts an assignee",
  nextAction: "Add the menu",
  resumeInstructions: "",
  done: ["API"],
  remaining: ["Menu"],
  filesTouched: [],
  decisions: ["Reuse the board filter"],
  blockers: [],
  gitBranch: "feat/search",
  gitCommit: null,
  machine: "Laptop",
  agent: "Codex",
  createdAt: 1,
};
const brief = {
  workspace: { id: "wsp_1", name: "Workspace" },
  context: [{ id: "ctx_1", title: "Stack", body: "Astro", scope: "project" as const }],
  rules: [
    { id: "rule_1", title: "Use pnpm", body: "Always", enforcement: null, scope: "workspace" as const },
    { id: "rule_2", title: "Hand off", body: "Before stopping", enforcement: "Call leave_handoff", scope: "workspace" as const },
  ],
};

test("a work list leaves out descriptions and bookkeeping fields", () => {
  assert.deepEqual(listReply([item()], projects), {
    work: [{ id: "wrk_1", title: "Filter search", type: "task", status: "active", priority: "high", project: "relay" }],
  });
});

test("a work list hides released and dropped work by default", () => {
  const rows = [item({ id: "a" }), item({ id: "b", status: "released" }), item({ id: "c", status: "dropped" })];
  assert.deepEqual(listReply(rows, projects).work.map((row) => row.id), ["a"]);
});

test("a work list shows released work when that status is asked for", () => {
  const rows = [item({ id: "a" }), item({ id: "b", status: "released" })];
  assert.deepEqual(listReply(rows, projects, { status: "released" }).work.map((row) => row.id), ["b"]);
});

test("a long work list keeps the most recently updated items and counts the rest", () => {
  const rows = Array.from({ length: 35 }, (_, i) => item({ id: `w${i}`, updatedAt: i }));
  const reply = listReply(rows, projects);
  assert.equal(reply.work.length, 30);
  assert.equal(reply.work[0].id, "w34");
  assert.equal(reply.more, 5);
});

test("starting work returns the task, handoff, rules and context once each", () => {
  assert.deepEqual(startReply(item(), handoff, brief, "ses_1"), {
    work: { id: "wrk_1", title: "Filter search", type: "task", body: "A long description" },
    session: "ses_1",
    resume: {
      summary: "Search accepts an assignee",
      nextAction: "Add the menu",
      remaining: ["Menu"],
      decisions: ["Reuse the board filter"],
      gitBranch: "feat/search",
      machine: "Laptop",
      agent: "Codex",
    },
    rules: [
      { title: "Use pnpm", body: "Always" },
      { title: "Hand off", body: "Before stopping", enforcement: "Call leave_handoff" },
    ],
    context: [{ title: "Stack", body: "Astro" }],
  });
});

test("starting work that has no handoff leaves resume out", () => {
  assert.equal("resume" in startReply(item(), null, brief, "ses_1"), false);
});

test("a handoff's facts are short, and leave out what is empty or already said", () => {
  const facts = {
    at: Date.UTC(2026, 11, 22, 14, 2, 30), branch: "feat/search", commit: "b".repeat(40), commits: [{ id: "b".repeat(40), subject: "Add the menu" }],
    files: ["api.ts", "menu.tsx"], uncommitted: ["menu.tsx"], unpushed: 0, shared: false, stopped: null,
    checks: [
      { shown: "pnpm test", subdir: "", result: "passed" as const, full: true, ranOn: "older" as const, ranAt: 2 },
      { shown: "pnpm lint", subdir: "web", result: "failed" as const, full: true, ranOn: "current" as const, ranAt: 1 },
      { shown: "pnpm typecheck", subdir: "", result: "passed" as const, full: true, ranOn: "current" as const, ranAt: 1 },
      { shown: "pnpm build", subdir: "", result: "passed" as const, full: true, ranOn: "unknown" as const, ranAt: 1 },
      { shown: "pnpm e2e", subdir: "", result: "passed" as const, full: false, ranOn: "elsewhere" as const, ranAt: 1 },
    ],
  };
  const reply = (over = {}) => startReply(item(), { ...handoff, facts: { ...facts, ...over } }, brief, "ses_1").resume!.facts;
  assert.deepEqual(reply(), {
    at: "2026-12-22T14:02Z",
    commit: "bbbbbbb",
    commits: ["bbbbbbb Add the menu"],
    files: ["api.ts"],
    uncommitted: ["menu.tsx"],
    checks: [
      "pnpm lint in web: failed",
      "pnpm test: passed on older code",
      "pnpm typecheck: passed",
      "pnpm build: passed, but it isn't known on which code",
      "pnpm e2e: passed in another folder, and only part of it ran",
    ],
  });
  const many = reply({ uncommitted: Array.from({ length: 50 }, (_, i) => `f${i}`), unpushed: 2, shared: true, stopped: "limit" })!;
  assert.deepEqual([many.uncommitted!.length, many.uncommitted!.at(-1)], [21, "and 30 more"]);
  assert.deepEqual([many.unpushed, many.shared, many.stopped], [2, "May include another session's changes", "limit"]);
});

test("reading work returns the newest comments and counts the older ones", () => {
  const comments = Array.from({ length: 8 }, (_, i) => ({ authorName: "Sam", body: `c${i}`, createdAt: i }));
  const reply = workReply(item(), comments, handoff, null);
  assert.deepEqual(reply.comments, [3, 4, 5, 6, 7].map((i) => ({ by: "Sam", body: `c${i}` })));
  assert.equal(reply.olderComments, 3);
});

test("reading work says who holds it while a session is active", () => {
  const session = { actorName: "Codex", machine: "Laptop", status: "active" };
  assert.deepEqual(workReply(item(), [], null, session).lastSession, session);
});

test("replies are sent without indentation", () => {
  assert.equal(replyText({ ok: true, list: [1] }), '{"ok":true,"list":[1]}');
});
