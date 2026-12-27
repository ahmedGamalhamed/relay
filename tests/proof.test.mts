import assert from "node:assert/strict";
import { test } from "node:test";
import { checkWords, decideProof, isClean, type CheckRow } from "../apps/web/src/lib/proof.ts";
import { parseChecks } from "../packages/agent-plugin/src/checks.mjs";

// "now" is the content in the folder, "old" is what it was before an edit. A row's time is its place in the list.
type Run = Partial<CheckRow>;
const run = (command: string, more: Run = {}): Run => ({
  checkId: `${more.subdir ?? ""}:${command}`,
  shown: command,
  core: command,
  kind: "test",
  ...more,
});
const pass = (command = "pnpm test", more: Run = {}) => run(command, { result: "passed", ...more });
const fail = (command = "pnpm test", more: Run = {}) => run(command, { result: "failed", ...more });
const unsure = (why: CheckRow["why"], more: Run = {}) => run("pnpm test", { result: "unknown", why, ...more });
/** A run of only part of the tests. Two filters look the same once trimmed, and differ only by their id. */
const part = (filter: string, result: CheckRow["result"], more: Run = {}) =>
  run("pnpm test", { checkId: `--filter=${filter}`, shown: "pnpm test --filter", full: false, result, ...more });
/** A script with a suffix, such as "pnpm test:e2e": only part of the tests, even when nothing is added to it. */
const e2e = (result: CheckRow["result"], more: Run = {}) => run("pnpm test:e2e", { full: false, whole: true, result, ...more });
const types = (result: CheckRow["result"], more: Run = {}) => run("pnpm typecheck", { kind: "types", result, ...more });
const lint = (result: CheckRow["result"], more: Run = {}) => run("pnpm lint", { kind: "lint", result, ...more });
/** A check the project lists, as the plugin reports it: a command it knows keeps its own kind. */
const KINDS: Record<string, string> = { "pnpm test": "test", "pnpm typecheck": "types", "pnpm lint": "lint" };
const listed = (command: string, result: CheckRow["result"], more: Run = {}) =>
  run(command, { kind: KINDS[command] ?? "listed", listed: command, result, ...more });

const rows = (runs: Run[]): CheckRow[] =>
  runs.map(
    (more, i) =>
      ({ subdir: "", full: true, whole: more.full ?? true, why: null, contentId: "now", listed: null, ranAt: (i + 1) * 1000, ...more }) as CheckRow,
  );

type Case = {
  name: string;
  runs: Run[];
  reason: string;
  rerun?: string | null;
  required?: string[];
  contentId?: string | null;
  fresh?: boolean;
};

const OK = "Checks passed on the current code.";
const CHANGED = "Code changed after the last passing check.";
const PARTIAL = "Only part of the tests ran.";
const NO_TEST = "No test ran.";
const UNCONFIRMED = "Couldn't confirm which code was tested.";
const ELSEWHERE = "pnpm test in x passed in another worktree or an ignored folder, so it says nothing about the code here.";
const away = () => pass("pnpm test", { subdir: "x", why: "elsewhere", contentId: null });
const awayBuild = () => run("pnpm build", { kind: "build", result: "passed", subdir: "x", why: "elsewhere", contentId: null });
const failed = (name: string) => `${name} failed and hasn't passed since.`;
/** For a failure that an undone edit brought back: it has passed since, on other code. */
const failedHere = (name: string) => `${name} failed on the current code.`;
const missing = (name: string) => `${name} hasn't passed on the current code.`;
const BOTH = ["pnpm test", "pnpm typecheck"];

const cases: Case[] = [
  // The brief's table.
  { name: "full test passed on the current content", runs: [pass()], reason: OK },
  { name: "the content changed after the pass", runs: [pass("pnpm test", { contentId: "old" })], reason: CHANGED, rerun: "pnpm test" },
  { name: "only a narrowed test passed", runs: [part("a", "passed")], reason: PARTIAL, rerun: "pnpm test" },
  { name: "only lint passed", runs: [lint("passed")], reason: NO_TEST, rerun: null },
  {
    name: "type-check failed earlier and wasn't run again",
    runs: [types("failed", { contentId: "old" }), pass()],
    reason: failed("pnpm typecheck"),
    rerun: "pnpm typecheck",
  },
  {
    name: "one filter failed, another passed, the full test passed before both",
    runs: [pass(), part("a", "failed"), part("b", "passed")],
    reason: failed("pnpm test --filter"),
    rerun: "pnpm test",
  },
  { name: "a full pass clears a narrowed failure", runs: [part("a", "failed"), pass()], reason: OK },
  {
    name: "a full pass in another folder doesn't clear a failure",
    runs: [fail("pnpm test", { subdir: "web" }), pass("pnpm test", { subdir: "api" })],
    reason: failed("pnpm test in web"),
    rerun: "cd web && pnpm test",
  },
  { name: "the test was piped", runs: [unsure("piped")], reason: "The last pnpm test was piped, so its result is unknown.", rerun: "pnpm test" },
  { name: "the pass has no content id", runs: [pass("pnpm test", { contentId: null })], reason: UNCONFIRMED, rerun: "pnpm test" },
  { name: "a required check didn't run", runs: [listed("pnpm test", "passed")], required: BOTH, reason: missing("pnpm typecheck"), rerun: "pnpm typecheck" },
  { name: "both required checks passed", runs: [listed("pnpm test", "passed"), listed("pnpm typecheck", "passed")], required: BOTH, reason: OK },
  { name: "the facts aren't fresh", runs: [pass()], fresh: false, reason: "The latest facts didn't arrive.", rerun: null },

  // A pass in a folder that this content says nothing about. Running it again would change nothing.
  { name: "a pass elsewhere", runs: [away()], reason: ELSEWHERE, rerun: null },
  { name: "a pass elsewhere, when the content isn't known", runs: [away()], contentId: null, reason: ELSEWHERE, rerun: null },
  { name: "a pass elsewhere, with required checks", runs: [away()], required: BOTH, reason: ELSEWHERE, rerun: null },
  { name: "a pass elsewhere after an outdated one here", runs: [pass("pnpm test", { contentId: "old" }), away()], reason: ELSEWHERE, rerun: null },
  { name: "tests elsewhere, then lint here", runs: [away(), lint("passed")], reason: ELSEWHERE, rerun: null },
  { name: "a pass elsewhere, then an unsure one here", runs: [away(), unsure("piped")], reason: "The last pnpm test was piped, so its result is unknown.", rerun: "pnpm test" },
  { name: "a pass elsewhere, then a required check is missing", runs: [away(), listed("pnpm test", "passed")], required: BOTH, reason: missing("pnpm typecheck"), rerun: "pnpm typecheck" },
  { name: "a pass elsewhere takes nothing from one here", runs: [pass(), away()], reason: OK },
  { name: "a failure comes before a pass elsewhere", runs: [types("failed"), away()], reason: failed("pnpm typecheck"), rerun: "pnpm typecheck" },
  { name: "a pass elsewhere clears the failure there", runs: [fail("pnpm test", { subdir: "x", contentId: null }), away()], reason: ELSEWHERE, rerun: null },
  { name: "tests elsewhere, the content isn't known", runs: [away(), lint("passed")], contentId: null, reason: ELSEWHERE, rerun: null },
  // The latest test decides, not the latest check.
  { name: "tests here, an edit, then a build elsewhere", runs: [pass("pnpm test", { contentId: "old" }), awayBuild()], reason: CHANGED, rerun: "pnpm test" },
  { name: "the same with required checks", runs: [listed("pnpm test", "passed", { contentId: "old" }), awayBuild()], required: BOTH, reason: missing("pnpm test"), rerun: "pnpm test" },
  { name: "the same when the content isn't known", runs: [pass(), awayBuild()], contentId: null, reason: "Couldn't confirm what the code looks like now.", rerun: "pnpm test" },
  { name: "a build elsewhere and no test at all", runs: [lint("passed"), awayBuild()], reason: ELSEWHERE.replace("test", "build"), rerun: null },
  { name: "a build elsewhere, then lint here", runs: [awayBuild(), lint("passed")], reason: NO_TEST, rerun: null },

  // The other ways a result is unknown.
  { name: "hidden", runs: [unsure("hidden")], reason: "The last pnpm test was part of a longer command, so its result is unknown.", rerun: "pnpm test" },
  { name: "background", runs: [unsure("background")], reason: "The last pnpm test ran in the background, so its result is unknown.", rerun: "pnpm test" },
  { name: "changed", runs: [unsure("changed")], reason: "Code changed while pnpm test ran, so its result is unknown.", rerun: "pnpm test" },
  {
    name: "a narrowed unknown run is rerun in full",
    runs: [part("a", "unknown", { why: "piped", subdir: "web" })],
    reason: "The last pnpm test --filter in web was piped, so its result is unknown.",
    rerun: "cd web && pnpm test",
  },
  { name: "the reason follows the latest test", runs: [pass("pnpm test", { contentId: "old" }), part("a", "passed")], reason: PARTIAL, rerun: "pnpm test" },
  { name: "nothing ran", runs: [], reason: NO_TEST, rerun: null },

  // What unknown leaves standing.
  { name: "an unknown run leaves a pass on the same content", runs: [pass(), unsure("piped")], reason: OK },
  { name: "an unknown run leaves a failure", runs: [fail(), unsure("piped")], reason: failed("pnpm test"), rerun: "pnpm test" },
  {
    name: "an unknown run after an edit doesn't carry the old pass over",
    runs: [pass("pnpm test", { contentId: "old" }), unsure("piped")],
    reason: "The last pnpm test was piped, so its result is unknown.",
    rerun: "pnpm test",
  },

  // Order.
  { name: "a failure after a pass", runs: [pass(), fail()], reason: failed("pnpm test"), rerun: "pnpm test" },
  { name: "rows out of order", runs: [fail("pnpm test", { ranAt: 2000 }), pass("pnpm test", { ranAt: 1000 })], reason: failed("pnpm test"), rerun: "pnpm test" },
  { name: "at the same time a failure beats a pass", runs: [fail("pnpm test", { ranAt: 5 }), pass("pnpm test", { ranAt: 5 })], reason: failed("pnpm test"), rerun: "pnpm test" },

  // Failures that must keep standing.
  { name: "a narrowed pass doesn't clear a full failure", runs: [fail(), part("a", "passed")], reason: failed("pnpm test"), rerun: "pnpm test" },
  { name: "a full pass of another check doesn't clear it", runs: [fail("pnpm test:e2e", { full: false }), pass()], reason: failed("pnpm test:e2e"), rerun: "pnpm test:e2e" },
  {
    name: "a full pass doesn't clear a failure of every package",
    runs: [fail("pnpm -r test"), pass()],
    reason: failed("pnpm -r test"),
    rerun: "pnpm -r test",
  },
  { name: "a pass with no content id clears a failure but can't verify", runs: [fail("pnpm test", { contentId: "old" }), pass("pnpm test", { contentId: null })], reason: UNCONFIRMED, rerun: "pnpm test" },
  { name: "a pass with no content id doesn't clear a failure on this code", runs: [fail(), pass("pnpm test", { contentId: null })], reason: failedHere("pnpm test"), rerun: "pnpm test" },
  {
    name: "a type-check that failed on this code, and passed only on other code",
    runs: [types("failed"), pass(), types("passed", { contentId: "old" })],
    reason: failedHere("pnpm typecheck"),
    rerun: "pnpm typecheck",
  },
  {
    name: "a failure brought back in a subfolder",
    runs: [fail("pnpm test", { subdir: "web" }), pass(), pass("pnpm test", { subdir: "web", contentId: "old" })],
    reason: failedHere("pnpm test in web"),
    rerun: "cd web && pnpm test",
  },
  {
    name: "a pass, then a failure on the same content, fixed only on other content and undone",
    runs: [pass(), fail(), pass("pnpm test", { contentId: "old" })],
    reason: failedHere("pnpm test"),
    rerun: "pnpm test",
  },
  {
    name: "the same with a narrowed failure and a pass with no content id",
    runs: [pass(), part("a", "failed"), part("a", "passed", { contentId: null })],
    reason: failedHere("pnpm test --filter"),
    rerun: "pnpm test",
  },
  {
    name: "a failure with no content id after a pass, cleared on other content",
    runs: [pass(), fail("pnpm test", { contentId: null }), pass("pnpm test", { contentId: "old" })],
    reason: failedHere("pnpm test"),
    rerun: "pnpm test",
  },
  { name: "a narrowed failure passing again on the same content", runs: [pass(), part("a", "failed"), part("a", "passed")], reason: OK },
  { name: "a failure fixed on the current content", runs: [fail("pnpm test", { contentId: "old" }), pass()], reason: OK },

  // Scripts with a suffix.
  {
    name: "a bare suffix script clears its failure with arguments",
    runs: [e2e("failed", { checkId: "login", whole: false }), e2e("passed"), pass()],
    reason: OK,
  },
  {
    name: "a suffix script with arguments doesn't clear the bare script's failure",
    runs: [e2e("failed"), e2e("passed", { checkId: "login", whole: false }), pass()],
    reason: failed("pnpm test:e2e"),
    rerun: "pnpm test:e2e",
  },
  { name: "a suffix script can't verify alone", runs: [e2e("passed")], reason: PARTIAL, rerun: "pnpm test" },
  { name: "after an edit, a suffix script suggests all the tests", runs: [pass("pnpm test", { contentId: "old" }), e2e("passed")], reason: PARTIAL, rerun: "pnpm test" },
  { name: "the suffix is dropped in a subfolder too", runs: [e2e("passed", { subdir: "web" })], reason: PARTIAL, rerun: "cd web && pnpm test" },
  {
    name: "the latest test without a suffix is suggested",
    runs: [pass("pnpm test", { subdir: "web", contentId: "old" }), e2e("passed")],
    reason: PARTIAL,
    rerun: "cd web && pnpm test",
  },
  {
    name: "an unknown suffix run suggests all the tests",
    runs: [e2e("unknown", { why: "piped" })],
    reason: "The last pnpm test:e2e was piped, so its result is unknown.",
    rerun: "pnpm test",
  },
  { name: "a suffix script with unknown current content", runs: [e2e("passed")], contentId: null, reason: "Couldn't confirm what the code looks like now.", rerun: "pnpm test" },

  // The project's list changes.
  { name: "a listed check that isn't listed any more doesn't stay stuck", runs: [listed("./ci.sh", "failed"), pass()], reason: OK },
  { name: "a listed check that is still listed blocks", runs: [listed("./ci.sh", "failed")], required: ["./ci.sh"], reason: failed("./ci.sh"), rerun: "./ci.sh" },
  { name: "a known check that isn't listed any more still blocks", runs: [listed("pnpm typecheck", "failed"), pass()], reason: failed("pnpm typecheck"), rerun: "pnpm typecheck" },
  { name: "a required check needn't be a full run", runs: [listed("pnpm test:unit", "passed", { kind: "test", full: false, whole: true })], required: ["pnpm test:unit"], reason: OK },
  { name: "once unlisted, it can't verify alone", runs: [listed("pnpm test:unit", "passed", { kind: "test", full: false, whole: true })], reason: PARTIAL, rerun: "pnpm test" },

  // Unknown current content.
  { name: "the current content is unknown", runs: [pass()], contentId: null, reason: "Couldn't confirm what the code looks like now.", rerun: "pnpm test" },
  { name: "unknown current content, unknown pass content", runs: [pass("pnpm test", { contentId: null })], contentId: null, reason: "Couldn't confirm what the code looks like now.", rerun: "pnpm test" },
  { name: "a failure comes before unknown content", runs: [fail()], contentId: null, reason: failed("pnpm test"), rerun: "pnpm test" },

  // Subfolders.
  { name: "a full test in a subfolder counts", runs: [pass("pnpm test", { subdir: "web" })], reason: OK },
  {
    name: "a folder with a space is quoted",
    runs: [fail("pnpm test", { subdir: "my app" })],
    reason: failed("pnpm test in my app"),
    rerun: "cd 'my app' && pnpm test",
  },
  {
    name: "a folder name can't run anything",
    runs: [fail("pnpm test", { subdir: "a'$(x)" })],
    reason: failed("pnpm test in a'$(x)"),
    rerun: "cd 'a'\\''$(x)' && pnpm test",
  },
  { name: "a plain nested folder isn't quoted", runs: [fail("pnpm test", { subdir: "apps/web-2.0_é" })], reason: failed("pnpm test in apps/web-2.0_é"), rerun: "cd apps/web-2.0_é && pnpm test" },

  // Required checks.
  {
    name: "a required check in a subfolder doesn't count",
    runs: [listed("pnpm test", "passed", { subdir: "web" })],
    required: ["pnpm test"],
    reason: missing("pnpm test"),
    rerun: "pnpm test",
  },
  { name: "a listed cd counts from the root", runs: [listed("cd web && pnpm test", "passed")], required: ["cd web && pnpm test"], reason: OK },
  { name: "a full test doesn't stand in for a required check", runs: [pass()], required: ["./ci.sh"], reason: missing("./ci.sh"), rerun: "./ci.sh" },
  { name: "required checks don't need a full test too", runs: [listed("pnpm lint", "passed")], required: ["pnpm lint"], reason: OK },
  {
    name: "a required check passed before an edit",
    runs: [listed("pnpm test", "passed", { contentId: "old" })],
    required: ["pnpm test"],
    reason: missing("pnpm test"),
    rerun: "pnpm test",
  },
  {
    name: "a required check passed with no content id",
    runs: [listed("pnpm test", "passed", { contentId: null })],
    required: ["pnpm test"],
    reason: missing("pnpm test"),
    rerun: "pnpm test",
  },
  {
    name: "a required check with an unknown result",
    runs: [listed("pnpm test", "unknown", { why: "piped" })],
    required: ["pnpm test"],
    reason: missing("pnpm test"),
    rerun: "pnpm test",
  },
  {
    name: "another check's failure still blocks",
    runs: [lint("failed"), listed("pnpm test", "passed")],
    required: ["pnpm test"],
    reason: failed("pnpm lint"),
    rerun: "pnpm lint",
  },
  { name: "required, and the current content is unknown", runs: [], required: ["pnpm test"], contentId: null, reason: "Couldn't confirm what the code looks like now.", rerun: "pnpm test" },
];

for (const c of cases) {
  test(c.name, () => {
    const proof = decideProof({
      checks: rows(c.runs),
      contentId: c.contentId === undefined ? "now" : c.contentId,
      required: c.required ?? [],
      fresh: c.fresh ?? true,
    });
    assert.deepEqual(
      { verdict: proof.verdict, reason: proof.reason, rerun: proof.rerun },
      { verdict: c.reason === OK ? "verified" : "unverified", reason: c.reason, rerun: c.rerun ?? null },
    );
  });
}

// Running what is suggested, and seeing it pass, ends in Verified or says what else to do. Only a folder named with "$" can't be followed.
for (const c of cases.filter((c) => c.rerun && !c.rerun.includes("$"))) {
  test(`following the suggestions verifies: ${c.name}`, () => {
    const required = c.required ?? [];
    let checks = rows(c.runs);
    let proof = decideProof({ checks, contentId: c.contentId === undefined ? "now" : c.contentId, required, fresh: true });
    for (let ranAt = 1e6; proof.rerun && ranAt < 1e6 + 5; ranAt++) {
      checks = [...checks, ...report(proof.rerun, "passed", ranAt, required, "")];
      proof = decideProof({ checks, contentId: "now", required, fresh: true });
    }
    // With no test at all there is nothing to suggest, and nothing in this folder helps after a pass elsewhere.
    if (proof.reason !== NO_TEST && proof.reason !== ELSEWHERE) assert.equal(proof.verdict, "verified", `${proof.reason} -> ${proof.rerun}`);
  });
}

test("shows the latest run of each different check, newest first", () => {
  const checks = rows([
    part("a", "failed", { contentId: "old" }),
    part("b", "passed", { contentId: null }),
    types("passed"),
    part("a", "passed", { subdir: "" }),
  ]).reverse();
  const before = checks.map((row) => row.ranAt);
  const shown = { shown: "pnpm test --filter", subdir: "", result: "passed", full: false, ranOn: "current" };
  assert.deepEqual(decideProof({ checks, contentId: "now", required: [], fresh: true }).checks, [
    { ...shown, ranAt: 4000 },
    { ...shown, shown: "pnpm typecheck", full: true, ranAt: 3000 },
    { ...shown, ranOn: "unknown", ranAt: 2000 },
  ]);
  // The caller's rows are left as they were.
  assert.deepEqual(checks.map((row) => row.ranAt), before);
});

test("says on which code a check ran, and only knows it when both contents are known and up to date", () => {
  const read = { runId: "r1", at: 5000, earliest: 3000 };
  const ranOn = (more: Run, contentId: string | null, fresh = true) =>
    decideProof({ checks: rows([pass("pnpm test", { runId: "r1", ...more })]), contentId, read, required: [], fresh }).checks[0].ranOn;
  assert.equal(ranOn({}, "now"), "current");
  assert.equal(ranOn({ contentId: "old" }, "now"), "older");
  assert.equal(ranOn({ contentId: null }, "now"), "unknown");
  assert.equal(ranOn({}, null), "unknown");
  assert.equal(ranOn({ contentId: null }, null), "unknown");
  // The code may have changed since the facts that did arrive.
  assert.equal(ranOn({}, "now", false), "unknown");
  for (const contentId of ["now", null]) assert.equal(ranOn({ contentId: null, why: "elsewhere" }, contentId), "elsewhere");

  // Other code is only older if the check surely ran before the content was read. After an edit it can be newer.
  const old = (ranAt: number, runId = "r1") => ranOn({ contentId: "old", ranAt, runId }, "now");
  assert.deepEqual([old(4999), old(5000), old(6000)], ["older", "unknown", "unknown"]);
  // Another run's time is the latest it can have run, and is held against the earliest that this one can have read.
  assert.deepEqual([old(2999, "r2"), old(3000, "r2"), old(4999, "r2")], ["older", "unknown", "unknown"]);
  const unread = decideProof({ checks: rows([pass("pnpm test", { contentId: "old" })]), contentId: "now", required: [], fresh: true });
  assert.equal(unread.checks[0].ranOn, "unknown");
});

test("a check says in words what it is, and only a full pass on the current code is plainly passed", () => {
  const seen = (over: object) => {
    const check = { shown: "pnpm test", subdir: "", result: "passed", full: true, ranOn: "current", ranAt: 1, ...over } as Parameters<typeof isClean>[0];
    assert.equal(isClean(check), checkWords(check) === "passed", JSON.stringify(over));
    return checkWords(check);
  };
  assert.equal(seen({}), "passed");
  assert.equal(seen({ ranOn: "older" }), "passed on older code");
  assert.equal(seen({ ranOn: "elsewhere" }), "passed in another folder");
  assert.equal(seen({ ranOn: "unknown" }), "passed, but it isn't known on which code");
  assert.equal(seen({ ranOn: undefined }), "passed, but it isn't known on which code");
  assert.equal(seen({ full: false }), "passed, but only part of it ran");
  assert.equal(seen({ full: false, ranOn: "older" }), "passed on older code, and only part of it ran");
  assert.equal(seen({ full: false, ranOn: "elsewhere" }), "passed in another folder, and only part of it ran");
  assert.equal(seen({ full: false, ranOn: "unknown" }), "passed, but it isn't known on which code, and only part of it ran");
  assert.equal(seen({ result: "failed" }), "failed");
  assert.equal(seen({ result: "failed", full: false, ranOn: "older" }), "failed on older code");
  assert.equal(seen({ result: "failed", ranOn: "unknown" }), "failed, but it isn't known on which code");
  assert.equal(seen({ result: "unknown", ranOn: "older" }), "result unknown");
});

/** The rows the plugin would report for a command run from `folder`, in a repo whose own checks are `listed`. */
function report(command: string, result: CheckRow["result"], ranAt: number, listed: string[], folder: string) {
  const checks = parseChecks(command, { root: "/repo", cwd: `/repo/${folder}`, listed });
  assert.ok(checks.length > 0 && checks.every((check) => check.why === null), `${command}: ${JSON.stringify(checks)}`);
  return checks.map(({ exact, shown, core, subdir, kind, full, whole, listed, swapped }): CheckRow => {
    const row = { checkId: `${subdir}:${exact}`, shown, core, subdir, kind, full, whole, listed, ranAt };
    // A pass on files that may have been swapped is unknown.
    return swapped && result === "passed" ? { ...row, result: "unknown", why: "hidden", contentId: null } : { ...row, result, why: null, contentId: "now" };
  });
}

// Each failure is [the command, the project's own checks, the folder it ran from].
const failures: [string, string[]?, string?][] = [
  ["pnpm test"],
  ["pnpm test one.test.ts"],
  ["pnpm test --filter=web"],
  ["ONLY=a pnpm test"],
  ["cd web && pnpm test"],
  ["pnpm test", [], "web"],
  ["cd 'my app' && pnpm test one.test.ts"],
  ["cd \"a'b\" && pnpm test"],
  ["pnpm -C web test"],
  ["npm --prefix web test"],
  ["npm run lint -- src"],
  ["yarn test a"],
  ["bun run test a"],
  ["pnpm test:e2e"],
  ["pnpm test:e2e login"],
  ["ONLY=a pnpm test:e2e"],
  ["cd web && pnpm run test:e2e --headed"],
  ["npm run test:e2e -- login"],
  ["pnpm -r test --bail"],
  ["pnpm --filter web jest"],
  ["pnpm exec vitest watch"],
  ["npx tsc -p web"],
  ["pytest tests/a.py"],
  ["python -m pytest -k login"],
  ["uv run pytest -x"],
  ["go test ./api"],
  ["cargo test --workspace one"],
  ["mvn -pl api clean test"],
  ["make -C web test"],
  ["timeout 60 pnpm test a"],
  ["./ci.sh --all", ["./ci.sh --all"]],
  ["cd web && ./ci.sh", ["./ci.sh"]],
  ["pnpm test:e2e", ["pnpm test:e2e"]],
  ["pnpm test:e2e login", ["pnpm test:e2e"]],
  ["cd web && pnpm test", ["cd web && pnpm test"]],
  ["cd web && pnpm test --filter=a", ["cd web && pnpm test"]],
  ["cd web && ./ci.sh", ["cd web && ./ci.sh", "./ci.sh"]],
  ["pnpm lint && pnpm test", ["pnpm lint && pnpm test"]],
  ["cd api && pnpm test", ["cd api && pnpm test"], "web"],
  ["cp a b && pnpm test && rm b", ["cp a b && pnpm test && rm b"]],
  ["cp a b && cd web && pnpm test && cd .. && rm b", ["cp a b && cd web && pnpm test && cd .. && rm b"]],
];

for (const [command, listed = [], folder = ""] of failures) {
  test(`the suggested command clears the failure of: ${command}${folder && ` (in ${folder})`}`, () => {
    const failed = report(command, "failed", 1, listed, folder);
    const decide = (checks: CheckRow[]) => decideProof({ checks, contentId: "now", required: listed, fresh: true });
    const { reason, rerun } = decide(failed);
    assert.match(reason, /failed and hasn't passed since/);
    // Every check that failed has to go, so follow the suggestions until none is left.
    let rows = failed;
    let next = rerun;
    for (let ranAt = 2; next !== null && ranAt <= failed.length + 1; ranAt++) {
      const before = decide(rows);
      rows = [...rows, ...report(next, "passed", ranAt, listed, "")];
      const after = decide(rows);
      if (!after.reason.includes("failed and")) return;
      assert.notDeepEqual([after.reason, after.rerun], [before.reason, before.rerun], `${next} passed and changed nothing`);
      next = after.rerun;
    }
    assert.fail(`still failed after ${next}`);
  });
}

test("a listed chain's pass clears a narrowed failure in its folder", () => {
  const listed = ["cd web && pnpm test"];
  const checks = [
    ...report("cd web && pnpm test --filter=a", "failed", 1, listed, ""),
    ...report("cd web && pnpm test", "passed", 2, listed, ""),
  ];
  assert.equal(decideProof({ checks, contentId: "now", required: listed, fresh: true }).verdict, "verified");
});

for (const [subdir, chain] of [["", "cp a b && pnpm test && rm b"], ["web", "cp a b && cd web && pnpm test && cd .. && rm b"]]) {
  const plain = subdir ? "cd web && pnpm test" : "pnpm test";
  const name = subdir ? "pnpm test in web" : "pnpm test";
  const decide = (checks: CheckRow[], required = [chain]) => {
    const { verdict, reason, rerun } = decideProof({ checks, contentId: "now", required, fresh: true });
    return verdict === "verified" ? verdict : [reason, rerun];
  };
  const inside = report(chain, "failed", 1, [chain], "");
  const passed = report(chain, "passed", 2, [chain], "");

  test(`a failure inside a listed chain belongs to that chain: ${chain}`, () => {
    // Whichever way the rows arrive, the chain is the one to report.
    assert.deepEqual(decide(inside), [failed(chain), chain]);
    assert.deepEqual(decide([...inside].reverse()), [failed(chain), chain]);
    assert.equal(decide([...inside, ...passed]), "verified");
    assert.deepEqual(decide([...passed, ...report(chain, "failed", 3, [chain], "")]), [failed(chain), chain]);
    // When only the check inside is left, the chain is still what to run, from the root.
    const [, check] = inside;
    assert.deepEqual(decide([check]), [failed(name), chain]);
    // Another chain with the same check in it says nothing about this one.
    const other = chain.replace("cp a b", "cp c b");
    assert.deepEqual(decide([check, ...report(other, "passed", 2, [chain, other], "")], [chain, other]), [failed(name), chain]);
    // Without the chain on the list, the check counts by itself again.
    assert.deepEqual(decide([...inside, ...passed], []), [failed(name), plain]);
    assert.equal(decide([...inside, ...passed, ...report(plain, "passed", 3, [], "")], []), "verified");
  });

  test(`a listed chain's pass clears no failure from outside it: ${chain}`, () => {
    const outside = report(plain, "failed", 1, [chain], "");
    assert.deepEqual(decide([...outside, ...passed]), [failed(name), plain]);
    assert.deepEqual(decide([...outside, ...passed], []), [failed(name), plain]);
    // Nor for a check that is listed on its own too, wherever it failed.
    const both = [chain, "pnpm test"];
    const passedToo = report(chain, "passed", 2, both, "");
    assert.deepEqual(decide([...report(plain, "failed", 1, both, ""), ...passedToo], both), [failed(name), plain]);
    assert.deepEqual(decide([...report(chain, "failed", 1, both, ""), ...passedToo], both), [failed(name), plain]);
    assert.deepEqual(decide(passedToo, both), [missing("pnpm test"), "pnpm test"]);
    const silent = [chain, "pnpm test --silent"];
    const runs = [...report(silent[1], "passed", 1, silent, ""), ...report(silent[1], "failed", 2, silent, ""), ...report(chain, "passed", 3, silent, "")];
    assert.deepEqual(decide(runs, silent), [failed(silent[1]), silent[1]]);
  });
}

test("a listed check that isn't a chain clears its failure only in the folder it failed in", () => {
  for (const command of ["pnpm test", "./check.sh", "pnpm test --filter=api"]) {
    const listed = [command];
    for (const [from, to] of [["web", ""], ["", "web"]]) {
      const checks = [...report(command, "failed", 1, listed, from), ...report(command, "passed", 2, listed, to)];
      const { reason, rerun } = decideProof({ checks, contentId: "now", required: listed, fresh: true });
      assert.deepEqual([reason, rerun], from ? [failed(`${command} in web`), `cd web && ${command}`] : [failed(command), command]);
    }
  }
});

// [the list, the command, the list later, what is said then]
const changes: [string[], string, string[], string][] = [
  [["pnpm typecheck"], "pnpm typecheck", [], failed("pnpm typecheck")],
  [["./ci.sh"], "./ci.sh", [], NO_TEST],
  [["./ci.sh"], "./ci.sh", ["pnpm test"], missing("pnpm test")],
  [["pnpm -C web test"], "pnpm -C web test", [], failed("pnpm test -C in web")],
];

for (const [before, command, after, reason] of changes) {
  test(`${command} failed, then the list became [${after}]`, () => {
    const failure = report(command, "failed", 1, before, "");
    const proof = decideProof({ checks: failure, contentId: "now", required: after, fresh: true });
    assert.equal(proof.reason, reason);
  });
}

test("a required check that names a folder is satisfied from the root", () => {
  const required = ["pnpm -C web test"];
  const checks = report(required[0], "passed", 1, required, "");
  assert.equal(decideProof({ checks, contentId: "now", required, fresh: true }).verdict, "verified");
});

test("a suffix script that was listed once can't verify by itself later", () => {
  const checks = report("pnpm test:unit", "passed", 1, ["pnpm test:unit"], "");
  const decide = (required: string[]) => decideProof({ checks, contentId: "now", required, fresh: true }).verdict;
  assert.equal(decide(["pnpm test:unit"]), "verified");
  assert.equal(decide([]), "unverified");
});

// A project lists a narrower form when the plain one may not work there. [the listed command, the suggestion]
const narrower: [string, string, string?][] = [
  ["pnpm test --filter=api", "pnpm test --filter=api"],
  ["NODE_OPTIONS=--max-old-space-size=4096 pnpm test", "NODE_OPTIONS=--max-old-space-size=4096 pnpm test"],
  ["pnpm -C web test a.ts", "pnpm -C web test a.ts"],
  ["cd web && pnpm test a.ts", "cd web && pnpm test a.ts"],
  ["pnpm test --filter=api", "cd web && pnpm test --filter=api", "web"],
];

for (const [command, suggested, folder = ""] of narrower) {
  test(`a failed listed check is suggested as listed: ${command}${folder && ` (in ${folder})`}`, () => {
    const listed = [command];
    const failure = report(command, "failed", 1, listed, folder);
    const decide = (checks: CheckRow[]) => decideProof({ checks, contentId: "now", required: listed, fresh: true });
    // Whichever way the rows arrive.
    assert.equal(decide(failure).rerun, suggested);
    assert.equal(decide([...failure].reverse()).rerun, suggested);
    const after = decide([...failure, ...report(suggested, "passed", 2, listed, "")]);
    assert.ok(!after.reason.includes("failed"), after.reason);
  });
}

test("a failed check that left the list is suggested in full", () => {
  const checks = report("pnpm test --filter=api", "failed", 1, ["pnpm test --filter=api"], "");
  assert.equal(decideProof({ checks, contentId: "now", required: [], fresh: true }).rerun, "pnpm test");
});

test("a listed check clears its failure from another computer, in the same folder only", () => {
  // On another computer the id of a trimmed command differs.
  const elsewhere = (row: CheckRow) => ({ ...row, checkId: `laptop:${row.checkId}` });
  const listed = ["pnpm test --filter=api"];
  const failure = report(listed[0], "failed", 1, listed, "").map(elsewhere);
  const decide = (passes: CheckRow[]) => decideProof({ checks: [...failure, ...passes], contentId: "now", required: listed, fresh: true });
  assert.equal(decide(report(listed[0], "passed", 2, listed, "")).verdict, "verified");
  assert.equal(decide(report(listed[0], "passed", 2, listed, "web")).reason, failed("pnpm test --filter=api"));
  // Rows that aren't listed have nothing in common here.
  const plain = report(listed[0], "passed", 2, [], "");
  assert.equal(decide(plain).reason, failed("pnpm test --filter=api"));
});

test("the reason for a person's mark speaks of the code the agent last reported", async () => {
  const { reasonWords } = await import("../apps/web/src/app/logic.ts");
  const proof = { reason: "Checks passed on the current code." };
  assert.equal(reasonWords(proof, null), "Checks passed on the code as it was when this was marked built.");
  assert.equal(reasonWords(proof, "Sam"), "Checks passed on the code as the agent last reported it.");
  assert.equal(reasonWords({ reason: "No test ran." }, "Sam"), "No test ran.");
});
