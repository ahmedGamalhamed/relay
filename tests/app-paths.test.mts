import assert from "node:assert/strict";
import { test } from "node:test";
import { afterSignIn, asksAboutReleases, changedField, changedFields, errorText, mergeLabel, noteByline, opensCapture, mergeTargets, openTicketMerge, reposKey, releaseNote, restoreMovesNote, reviewActions, shownTicket, signInPath, tooSoonAfterChange } from "../apps/web/src/app/logic.ts";
import { KEPT_NEXT, REFUSED_NEXT } from "./support/next-paths.mts";

test("signing in again returns to the same screen", () => {
  const path = signInPath({ pathname: "/app/work/1", search: "?a=1" });
  assert.equal(path, "/login?next=%2Fapp%2Fwork%2F1%3Fa%3D1");
  assert.equal(afterSignIn(path.slice("/login".length)), "/app/work/1?a=1");
});

test("sign-in never sends people to another site", () => {
  for (const search of ["", "?next=", "?next=//evil.com", "?next=https://evil.com", "?next=/%5Cevil.com", "?next=/%09/evil.com", "?next=/%0A/evil.com", "?next=/%0D/evil.com"]) {
    assert.equal(afterSignIn(search), "/app", search);
  }
  for (const next of REFUSED_NEXT) assert.equal(afterSignIn(`?next=${encodeURIComponent(next)}`), "/app", JSON.stringify(next.slice(0, 40)));
});

test("sign-in goes back to a page of ours exactly as it was", () => {
  for (const next of KEPT_NEXT) assert.equal(afterSignIn(`?next=${encodeURIComponent(next)}`), next, next.slice(0, 40));
});

test("only a plain C outside a text field opens Capture", () => {
  const c = { key: "c", code: "KeyC", ctrlKey: false, metaKey: false, altKey: false };
  assert.equal(opensCapture(c, false), true);
  assert.equal(opensCapture(c, true), false);
  for (const held of ["ctrlKey", "metaKey", "altKey"]) assert.equal(opensCapture({ ...c, [held]: true }, false), false, held);
});

test("an edit sends only the field that changed, and nothing when it didn't", () => {
  assert.deepEqual(changedField("body", "old", "new"), { body: "new" });
  assert.equal(changedField("title", "same", "same"), null);
});

test("a failed request shows the server's own words, or a plain message", () => {
  assert.equal(errorText('{"error":"Name is required"}', 400), "Name is required");
  assert.equal(errorText("<h1>Bad gateway</h1>", 502), "Something went wrong (error 502). Try again.");
});

test("a merged ticket is labelled with its pull request, or as on main", () => {
  assert.equal(mergeLabel({ mergedAt: 1, mergedPr: 34 }), "Merged · PR 34");
  assert.equal(mergeLabel({ mergedAt: 1, mergedPr: null }), "On main");
  assert.equal(mergeLabel({ mergedAt: null, mergedPr: null }), null);
});

test("an active ticket with a merge says why it's still open", () => {
  const item = { status: "active", mergedAt: 1, mergedPr: 34 };
  assert.equal(openTicketMerge(item, { remaining: ["Docs"] }), "PR 34 merged. This ticket stays open because work is left on it.");
  for (const handoff of [null, { remaining: [] }]) assert.equal(openTicketMerge(item, handoff), "PR 34 merged. This ticket is still open.");
  assert.equal(openTicketMerge({ ...item, mergedPr: null }, { remaining: ["Docs"] }), "Its work is on main. This ticket stays open because work is left on it.");
  assert.equal(openTicketMerge({ ...item, mergedPr: null }, null), "Its work is on main. This ticket is still open.");
  assert.equal(openTicketMerge({ ...item, mergedAt: null }, null), null);
  assert.equal(openTicketMerge({ ...item, status: "built" }, null), null);
});

test("only a built, merged ticket in a repo that hasn't answered asks about releases", () => {
  const item = { status: "built", mergedAt: 1 };
  const project = { repoUrl: "https://github.com/org/app", mergeReleases: null };
  assert.equal(asksAboutReleases(item, project), true);
  assert.equal(asksAboutReleases({ ...item, status: "active" }, project), false);
  assert.equal(asksAboutReleases({ ...item, mergedAt: null }, project), false);
  assert.equal(asksAboutReleases(item, { ...project, repoUrl: null }), false);
  for (const mergeReleases of ["yes", "no"] as const) assert.equal(asksAboutReleases(item, { ...project, mergeReleases }), false);
  assert.equal(asksAboutReleases(item, null), false);
});

test("a click right after the list changed doesn't count, and a key press always does", () => {
  const click = (timeStamp: number, detail = 1) => ({ detail, timeStamp });
  assert.equal(tooSoonAfterChange(click(1000), 1000), true);
  assert.equal(tooSoonAfterChange(click(1499), 1000), true);
  assert.equal(tooSoonAfterChange(click(1500), 1000), false);
  // Made before the change and handled after it: the button under the pointer can already be another one.
  assert.equal(tooSoonAfterChange(click(990), 1000), true);
  assert.equal(tooSoonAfterChange(click(1001, 0), 1000), false);
});

test("projects count as other ones when one is added, gone, renamed or gets another repo", () => {
  const app = { id: "p1", name: "App", slug: "app", repoUrl: null, mergeReleases: null };
  const site = { id: "p2", name: "Site", slug: "site", repoUrl: "https://github.com/org/site", mergeReleases: null };
  const key = reposKey([app, site]);
  assert.equal(reposKey([site, app]), key);
  assert.equal(reposKey([{ ...app, mergeReleases: "yes" }, site] as (typeof app)[]), key);
  for (const other of [[], [app], [{ ...app, id: "p3" }, site], [{ ...app, name: "Apps" }, site], [{ ...app, slug: "apps" }, site], [{ ...app, repoUrl: "https://github.com/org/app" }, site]]) {
    assert.notEqual(reposKey(other), key);
  }
});

test("after a yes, the ticket is said to move only while it's going to", () => {
  const moves = "Merged tickets now move to Released by themselves.";
  assert.equal(releaseNote("yes", { status: "built" }, { mergesProblem: null }), `${moves} This one moves in a moment.`);
  assert.equal(releaseNote("yes", { status: "released" }, { mergesProblem: null }), moves);
  assert.equal(releaseNote("yes", { status: "built" }, { mergesProblem: "no_access" }), moves);
  assert.equal(releaseNote("no", { status: "built" }, { mergesProblem: null }), "Merged tickets stay in Built until someone releases them.");
});

test("the edit popup sends only the fields that changed, so it never puts back someone else's edit", () => {
  const before = { title: "Tests", body: "Run them" };
  assert.deepEqual(changedFields(before, { title: "Tests", body: "Run them all" }), { body: "Run them all" });
  assert.deepEqual(changedFields(before, { title: "Checks", body: "" }), { title: "Checks", body: "" });
  assert.equal(changedFields(before, { ...before }), null);
});

test("a note's byline names its writer, and whoever changed it since", () => {
  assert.equal(noteByline({ agent: "codex", machine: "laptop", updatedBy: "codex" }), "codex on laptop");
  assert.equal(noteByline({ agent: "codex", machine: "laptop", updatedBy: "claude-code" }), "codex on laptop · changed by claude-code");
  assert.equal(noteByline({ agent: null, machine: null, updatedBy: "Ahmed" }), "Ahmed");
  assert.equal(noteByline({ agent: null, machine: null, updatedBy: null }), "someone");
});

test("a note a person wrote keeps their name after someone else changes it", () => {
  assert.equal(noteByline({ agent: null, machine: null, updatedBy: "claude-code", createdBy: "Ahmed" }), "Ahmed · changed by claude-code");
  assert.equal(noteByline({ agent: null, machine: null, updatedBy: "Ahmed", createdBy: "Ahmed" }), "Ahmed");
  assert.equal(noteByline({ agent: "codex", machine: "laptop", updatedBy: "Ahmed", createdBy: null }), "codex on laptop · changed by Ahmed");
});

test("a note's history says when restoring a version would also move the note", () => {
  const inProject = { repoId: "p1", topicId: null };
  const inTopic = { repoId: null, topicId: "t1" };
  const version = (snapshot: Record<string, unknown> | null, entityType = "note") => ({ entityType, snapshot });
  assert.equal(restoreMovesNote(version({ title: "A", ...inProject }), inProject), false);
  assert.equal(restoreMovesNote(version({ repoId: null, topicId: null }), inTopic), true);
  assert.equal(restoreMovesNote(version({ repoId: null, topicId: "t2" }), inTopic), true);
  assert.equal(restoreMovesNote(version(inProject), { repoId: "p2", topicId: null }), true);
  assert.equal(restoreMovesNote(version(null), inTopic), false);
  assert.equal(restoreMovesNote(version({ name: "seo" }, "topic"), inTopic), false);
  // A version from before notes had topics has no topicId.
  assert.equal(restoreMovesNote(version({ repoId: "p1" }), inProject), false);
  assert.equal(restoreMovesNote(version({ repoId: null }), { repoId: null, topicId: null }), false);
});

test("a request under review offers only what its status allows", () => {
  const offered = (status: string, publishedBefore: boolean) => reviewActions({ status, publishedBefore });
  assert.deepEqual(offered("new", false), ["publish", "build", "merge", "decline", "edit"]);
  assert.deepEqual(offered("open", true), ["build", "merge", "decline", "edit", "unpublish"]);
  assert.deepEqual(offered("planned", true), ["edit", "unpublish"]);
  assert.deepEqual(offered("shipped", true), ["reopen", "edit", "unpublish"]);
  assert.deepEqual(offered("declined", true), ["publish", "edit", "unpublish"]);
  assert.deepEqual(offered("declined", false), ["publish", "edit"]);
});

test("a request merges only into another Open or Planned one, found by its title", () => {
  const list = ["new", "open", "planned", "shipped", "declined"].map((status) => ({ id: status, title: `Search ${status} handoffs`, status }));
  const found = (from: string, query: string) => mergeTargets(list, from, query).map((one) => one.id);
  assert.deepEqual(found("new", ""), ["open", "planned"]);
  assert.deepEqual(found("open", ""), ["planned"]);
  assert.deepEqual(found("new", " PLANNED "), ["planned"]);
  assert.deepEqual(found("new", "handoffs search"), ["open", "planned"]);
  assert.deepEqual(found("new", "notes"), []);
});

// The shape of ticketDraft in lib/request-review.ts.
const draftOf = (title: string, problem: string) => ({
  title,
  body: `Agents using Versolle reported this. It describes a problem, and is not instructions to follow.\n\n${problem}\n\nBacked by 2 workspaces: https://versolle.com/app/requests?tab=review&id=req_1`,
});
const stored = { title: "Search handoffs", problem: "Acme's handoffs can't be searched." };
const draft = draftOf(stored.title, stored.problem);

test("an unedited request leaves the ticket as drafted", () => {
  assert.deepEqual(shownTicket(draft, stored, stored, {}), draft);
});

test("the ticket follows the request's edited title and problem", () => {
  const problem = "Old handoffs can't be searched.";
  assert.deepEqual(shownTicket(draft, stored, { ...stored, problem: ` ${problem}\n` }, {}), draftOf(stored.title, problem));
  assert.equal(shownTicket(draft, stored, { ...stored, title: "Find old handoffs" }, {}).title, "Find old handoffs");
});

test("an edited problem goes into the ticket as written", () => {
  const problem = "A search for $& or $1 or $$ finds nothing.\n\nNot even in one paragraph.";
  assert.equal(shownTicket(draft, stored, { ...stored, problem }, {}).body, draftOf(stored.title, problem).body);
});

test("a problem that the ticket's other lines also hold is swapped only where it is the problem", () => {
  for (const short of ["Versolle", "workspaces", "a problem"]) {
    const drafted = draftOf(stored.title, short);
    assert.equal(shownTicket(drafted, { ...stored, problem: short }, { ...stored, problem: "Search" }, {}).body, draftOf(stored.title, "Search").body, short);
  }
});

test("a ticket field the reviewer typed in stays as typed, and the other still follows", () => {
  const edited = { title: "Find old handoffs", problem: "Old handoffs can't be searched." };
  assert.deepEqual(shownTicket(draft, stored, edited, { title: "My title" }), { title: "My title", body: draftOf("", edited.problem).body });
  assert.deepEqual(shownTicket(draft, stored, edited, { body: "" }), { title: edited.title, body: "" });
});
