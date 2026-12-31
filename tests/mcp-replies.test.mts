import assert from "node:assert/strict";
import { test } from "node:test";
import { listReply, notesFound, replyText, startReply, topicReply, topicsForBrief, workReply } from "../apps/web/src/lib/mcp-replies.ts";

const item = (over = {}) => ({
  id: "wrk_1",
  number: "ENG-42",
  workspaceId: "wsp_1",
  repoId: "prj_1",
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
    work: [{ id: "wrk_1", number: "ENG-42", title: "Filter search", type: "task", status: "active", priority: "high", repo: "relay" }],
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

test("a work list in an order it is given is cut after that, and what was asked for by number stays first", () => {
  const rows = Array.from({ length: 35 }, (_, i) => item({ id: `w${i}`, updatedAt: i, place: i }));
  const order = (a: { place: number | null }, b: { place: number | null }) => a.place! - b.place!;
  const reply = listReply(rows, projects, { order });
  assert.deepEqual([reply.work[0].id, reply.work.at(-1)!.id, reply.more], ["w0", "w29", 5]);
  assert.deepEqual(listReply(rows, projects, { order, offset: 30 }).work.map((row) => row.id), ["w30", "w31", "w32", "w33", "w34"]);
  assert.deepEqual(listReply(rows, projects, { order }, rows[20]).work.slice(0, 3).map((row) => row.id), ["w20", "w0", "w1"]);
});

test("starting work returns the task, handoff, rules and context once each", () => {
  assert.deepEqual(startReply(item(), handoff, brief, "ses_1"), {
    work: { id: "wrk_1", number: "ENG-42", title: "Filter search", type: "task", body: "A long description" },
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

const topic = { name: "seo", description: "Search and AI answers", guide: "One lesson a note" };
const lessons = (count: number, size: number, title = "Lesson") =>
  Array.from({ length: count }, (_, i) => ({ id: `note_${i}`, title, body: "x".repeat(size), topicId: "top_1" }));

test("a topic's first page has the guide, full notes up to the budget, then titles", () => {
  const reply = topicReply(topic, lessons(5, 3000), {}) as any;
  assert.equal(reply.guide, "One lesson a note");
  assert.deepEqual(reply.notes, [0, 1].map((i) => ({ id: `note_${i}`, title: "Lesson", body: "x".repeat(3000) })));
  assert.deepEqual(reply.titles, [2, 3, 4].map((i) => ({ id: `note_${i}`, title: "Lesson" })));
  assert.equal(reply.more, undefined);
});

// Pages through a topic with the longest guide and description and ids like the real ones, and returns the reply sizes.
function pageThrough(size: number, title = "t".repeat(160)) {
  const all = lessons(300, size, title).map((note) => ({ ...note, id: `note_${crypto.randomUUID()}` }));
  const largest = { name: "seo", description: "d".repeat(200), guide: "g".repeat(4000) };
  const sizes: number[] = [];
  const seen: string[] = [];
  let offset = 0;
  for (;;) {
    const reply = topicReply(largest, all, { offset }) as any;
    sizes.push(JSON.stringify(reply).length);
    assert.equal("guide" in reply, offset === 0);
    const got = [...reply.notes, ...reply.titles].map((note: any) => note.id);
    assert.ok(got.length, `nothing at ${offset}`);
    seen.push(...got);
    offset += got.length;
    if (reply.more === undefined) break;
    assert.equal(reply.more, all.length - offset);
  }
  assert.deepEqual(seen, all.map((note) => note.id));
  return sizes;
}

// The bounds hold for these two uniform topics: 8,000 characters of titles and bodies in full (8,160 when a page's one
// note is larger), 100 more titles of up to 160 characters, their ids, and a 4,000-character guide. Each full note is
// also charged for its id and JSON.
test("paging a topic at its largest reaches every note once and no reply is heavy", () => {
  const sizes = pageThrough(8000);
  assert.ok(Math.max(...sizes) < 36000, `${Math.max(...sizes)} characters`);
});

test("short notes with long titles are held to the budget too", () => {
  const sizes = pageThrough(20);
  // Higher than above: about 32 notes fit in full.
  assert.ok(Math.max(...sizes) < 39000, `${Math.max(...sizes)} characters`);
});

test("a topic of tiny notes is held to the budget by what surrounds each one", () => {
  const sizes = pageThrough(1, "t");
  assert.ok(sizes[0] < 40000, `${sizes[0]} characters`);
});

test("many short notes ahead of long titles don't make a heavy first page", () => {
  // 40 characters of title and body each, so 200 of them used to fill the budget and all go out in full.
  const all = [...lessons(200, 39, "t"), ...lessons(100, 1, "t".repeat(160))].map((note) => ({ ...note, id: `note_${crypto.randomUUID()}` }));
  const reply = topicReply({ name: "seo", description: "d".repeat(200), guide: "g".repeat(4000) }, all, {});
  assert.ok(JSON.stringify(reply).length < 40000, `${JSON.stringify(reply).length} characters`);
});

test("a page's first note is sent in full even past the budget, and an offset past the end is empty", () => {
  const over = topicReply(topic, lessons(2, 8000, "t".repeat(160)), {}) as any;
  assert.deepEqual([over.notes.length, over.titles.length], [1, 1]);
  assert.deepEqual(topicReply(topic, lessons(2, 1), { offset: 5 }), { notes: [], titles: [] });
});

test("ids returns those notes in full and names the ones it couldn't find", () => {
  const all = lessons(30, 8000);
  assert.deepEqual(topicReply(topic, all, { ids: ["note_3", "note_1", "note_99"] }), {
    notes: [3, 1].map((i) => ({ id: `note_${i}`, title: "Lesson", body: "x".repeat(8000) })),
    missing: ["note_99"],
  });
  assert.equal("missing" in topicReply(topic, all, { ids: ["note_1"] }), false);
  assert.throws(() => topicReply(topic, all, { ids: all.slice(0, 21).map((note) => note.id) }), { message: "Invalid ids: 20 at most" });
});

// Each full note costs its title, its body and 70 more, out of 24,000.
const byIds = (all: ReturnType<typeof lessons>, ids = all.map((note) => note.id)) => topicReply(topic, all, { ids }) as any;
const fullIds = (reply: any) => reply.notes.map((note: any) => note.id);
const titleIds = (reply: any) => reply.titles?.map((note: any) => note.id);

test("ids sends notes in full up to 24,000 characters and the rest as titles", () => {
  // 3 x (7,924 + 6 + 70) is 24,000 exactly, and one more character each doesn't fit.
  const exact = byIds(lessons(3, 7924));
  assert.deepEqual([fullIds(exact), titleIds(exact)], [["note_0", "note_1", "note_2"], undefined]);
  assert.deepEqual(fullIds(byIds(lessons(3, 7925))), ["note_0", "note_1"]);
  // 3 x (8,000 + 6 + 70) is 24,228.
  const three = byIds(lessons(3, 8000));
  assert.deepEqual([fullIds(three), three.titles], [["note_0", "note_1"], [{ id: "note_2", title: "Lesson" }]]);
  // In the order asked for, not the topic's.
  const four = byIds(lessons(4, 8000), ["note_3", "note_2", "note_1", "note_0", "note_9"]);
  assert.deepEqual([fullIds(four), titleIds(four), four.missing], [["note_3", "note_2"], ["note_1", "note_0"], ["note_9"]]);
});

test("ids sends a repeated note once, and the first one in full whatever its size", () => {
  const all = lessons(2, 100);
  assert.deepEqual(byIds(all, ["note_1", "note_1", "note_0", "note_1", "note_x", "note_x"]), {
    notes: [1, 0].map((i) => ({ id: `note_${i}`, title: "Lesson", body: "x".repeat(100) })),
    missing: ["note_x"],
  });
  // No saved note is this large.
  const huge = byIds(lessons(2, 30000));
  assert.deepEqual([fullIds(huge), titleIds(huge)], [["note_0"], ["note_1"]]);
});

test("ids for 20 notes at their largest is not a heavy reply", () => {
  const all = lessons(20, 8000, "t".repeat(160)).map((note) => ({ ...note, id: `note_${crypto.randomUUID()}` }));
  const reply = byIds(all);
  assert.deepEqual([reply.notes.length, reply.titles.length], [2, 18]);
  assert.ok(JSON.stringify(reply).length < 30000, `${JSON.stringify(reply).length} characters`);
});

test("the topic list keeps descriptions until its budget is used, then names only", () => {
  const topics = Array.from({ length: 20 }, (_, i) => ({ name: `topic-${String(i).padStart(4, "0")}`, description: "d".repeat(190) }));
  assert.deepEqual(topicsForBrief(topics), [...topics.slice(0, 15), ...topics.slice(15).map(({ name }) => ({ name }))]);
  // A short one after the first that didn't fit carries its name only too.
  const short = { name: "seo", description: "Search" };
  assert.deepEqual(topicsForBrief([...topics.slice(0, 16), short]).at(-1), { name: "seo" });
});

test("found notes keep today's shape, and topic notes stop carrying bodies past the budget", () => {
  const row = (id: string, size: number, over: { repoId?: string | null; topicId?: string | null }) =>
    ({ id, title: id, body: "x".repeat(size), repoId: null, topicId: null, ...over }) as Parameters<typeof notesFound>[0][number];
  const rows = [row("a", 9000, { repoId: "prj_1" }), ...["b", "c", "d"].map((id) => row(id, 4000, { topicId: "top_1" }))];
  const full = (id: string) => ({ id, title: id, body: "x".repeat(4000), scope: "topic", topic: "seo" });
  assert.deepEqual(notesFound(rows, new Map([["top_1", "seo"]])), [
    { id: "a", title: "a", body: "x".repeat(9000), scope: "repo" },
    full("b"),
    full("c"),
    { id: "d", title: "d", scope: "topic", topic: "seo" },
  ]);
});
