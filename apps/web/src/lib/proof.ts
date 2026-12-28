// Turns the checks an agent ran into Verified or Unverified. When in doubt it is Unverified.

/**
 * One check as it ran. `contentId` names the folder's content at the time, `listed` the repo's own check it was, or the
 * repo's chain it ran inside.
 * Checks of different runs come from different clocks: `ranAt` is then the latest it can have run, `earliest` the
 * earliest, if that is known.
 */
export type CheckRow = {
  checkId: string; shown: string; core: string; subdir: string; kind: string; full: boolean; whole: boolean;
  // Why the result is unknown. "elsewhere" is for a pass in a folder that no content id of this one covers.
  result: "passed" | "failed" | "unknown"; why: "piped" | "hidden" | "background" | "changed" | "elsewhere" | null;
  contentId: string | null; listed: string | null; ranAt: number;
  runId?: string; agentId?: string; earliest?: number;
};
/**
 * On which code a check ran. "current" and "older" need both content ids, and "older" also that the check surely ran
 * before the current one was read. "elsewhere" is a folder no content id covers.
 */
export type RanOn = "current" | "older" | "elsewhere" | "unknown";
/** When a run read the current content: `at` is comparable with its own checks, `earliest` with those of other runs. */
export type Read = { runId: string; at: number; earliest: number };
export type Proof = {
  verdict: "verified" | "unverified" | "none"; reason: string; rerun: string | null;
  checks: Array<{ shown: string; subdir: string; result: CheckRow["result"]; full: boolean; ranOn: RanOn; ranAt: number }>;
  merge?: { pr: number | null; to: string }; // the merge on GitHub that moved the task to a status. No pr: a commit on main
};
export const NO_PROOF: Proof = { verdict: "none", reason: "No proof recorded.", rerun: null, checks: [] };

const ON = { current: "", older: " on older code", elsewhere: " in another folder", unknown: ", but it isn't known on which code" };

/** What a check's result says, in words, for people and agents alike. Only a full pass on the current code is plainly "passed". */
export function checkWords({ result, full, ranOn }: Pick<Proof["checks"][number], "result" | "full" | "ranOn">): string {
  if (result === "unknown") return "result unknown";
  const on = ON[ranOn] ?? ON.unknown;
  const part = result === "passed" && !full ? `, ${on ? "and" : "but"} only part of it ran` : "";
  return result + on + part;
}

export const isClean = (check: Parameters<typeof checkWords>[0]) => check.result === "passed" && check.full && check.ranOn === "current";

/** A stored proof. One that can't be read counts as none, and so do checks in it that can't. A list's has only the verdict. */
export function readProof(stored: string | null | undefined): Proof | null {
  let proof: Partial<Proof> | null;
  try {
    proof = JSON.parse(stored ?? "null");
  } catch {
    return null;
  }
  if (!proof || !["verified", "unverified", "none"].includes(proof.verdict!)) return null;
  const known = ["passed", "failed", "unknown"];
  const checks = (Array.isArray(proof.checks) ? proof.checks : []).filter((check) => check && typeof check.shown === "string" && known.includes(check.result));
  return {
    verdict: proof.verdict!,
    reason: String(proof.reason ?? ""),
    rerun: proof.rerun ? String(proof.rerun) : null,
    checks: checks.map(({ shown, subdir, result, full, ranOn, ranAt }) => ({
      shown, subdir: String(subdir ?? ""), result, full: full === true, ranOn: Object.hasOwn(ON, String(ranOn)) ? ranOn : "unknown", ranAt: new Date(ranAt).getTime() || 0,
    })),
    ...(proof.merge && { merge: { pr: Number(proof.merge.pr) || null, to: String(proof.merge.to) } }),
  };
}

const MOST_CHECKS = 10;
/** Shortens a text in the middle, as a reason's end says what happened. */
export const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 61)}…${text.slice(-60)}` : text);

/** The checks worth showing: failures and the newest others, with long commands cut. */
export function fewChecks(checks: Proof["checks"]): Proof["checks"] {
  const failures = checks.filter((check) => check.result === "failed");
  const others = checks.filter((check) => check.result !== "failed");
  const kept = new Set([...failures, ...others].slice(0, MOST_CHECKS));
  return checks.filter((check) => kept.has(check)).map((check) => ({ ...check, shown: cut(check.shown, 200), subdir: cut(check.subdir, 200) }));
}

// At the same time, the later of these wins.
const RANK = { unknown: 0, passed: 1, failed: 2 };
const UNKNOWN_BECAUSE = {
  piped: (name: string) => `The last ${name} was piped, so its result is unknown.`,
  hidden: (name: string) => `The last ${name} was part of a longer command, so its result is unknown.`,
  background: (name: string) => `The last ${name} ran in the background, so its result is unknown.`,
  changed: (name: string) => `Code changed while ${name} ran, so its result is unknown.`,
};

/** Whether a check ran inside a chain that the repo lists, on files the chain may have swapped. `listed` is that chain. */
const isInside = (row: CheckRow) => row.listed !== null && row.listed !== row.shown;

// A listed check is known by its text as well, so that it clears across computers. A chain runs from the repo's root and
// also clears what failed inside it, in any folder.
const sameCheck = (pass: CheckRow, failure: CheckRow) =>
  pass.checkId === failure.checkId ||
  (pass.subdir === failure.subdir && pass.whole && pass.core === failure.core) ||
  (pass.listed !== null && pass.listed === failure.listed && (pass.subdir === failure.subdir || isInside(failure)));

/** Whether the pass surely came after the failure. */
const isLater = (pass: CheckRow, failure: CheckRow) =>
  pass.runId === failure.runId ? pass.ranAt > failure.ranAt : pass.earliest !== undefined && pass.earliest > failure.ranAt;

/** The failures no later pass has cleared. */
const standing = (rows: CheckRow[]) =>
  rows.filter(
    (failure) => failure.result === "failed" && !rows.some((row) => row.result === "passed" && sameCheck(row, failure) && isLater(row, failure)),
  );

/**
 * The failure to report and what to say of it, or undefined. Besides those still standing, a failure on this code
 * stays until it passes on this code: a pass on other code says nothing once the edit is undone. A failure with no
 * content id may have been on this code, and counts if it undid a pass here.
 */
function blocking(rows: CheckRow[], contentId: string | null): { failure: CheckRow; says: string } | undefined {
  const here = contentId === null ? [] : rows.filter((r) => r.contentId === contentId || (r.result === "failed" && r.contentId === null));
  const undone = standing(here).filter(
    (failure) => failure.contentId !== null || here.some((r) => r.result === "passed" && sameCheck(r, failure) && !isLater(r, failure)),
  );
  const open = standing(rows);
  // Of failures at the same time, the repo's own check is the one to report.
  const isOwn = (row: CheckRow) => row.listed !== null && !isInside(row);
  const failure = [...open, ...undone].sort((a, b) => a.ranAt - b.ranAt || Number(isOwn(a)) - Number(isOwn(b))).at(-1);
  return failure && { failure, says: open.includes(failure) ? "failed and hasn't passed since" : "failed on the current code" };
}

/** Whether the proof's reason is a failed check. */
export const isFailure = (proof: Proof) => / failed (and hasn't passed since|on the current code)\.$/.test(proof.reason);

// A script such as "test:e2e" never runs all the tests.
const SUFFIX = /(\btest):[\w.:-]+$/;

const inFolder = (text: string, subdir: string) => (subdir ? `${text} in ${subdir}` : text);

/** The command that runs a check again, in full. */
function again({ core, subdir }: CheckRow): string {
  if (!subdir) return core;
  // Quoted so that nothing in a folder's name is run.
  const folder = /^[\p{L}\p{N}._/-]+$/u.test(subdir) ? subdir : `'${subdir.replaceAll("'", `'\\''`)}'`;
  return `cd ${folder} && ${core}`;
}

/** The folder and command in what `again` wrote, or null for a command to run from the repo's root. */
export function placeOf(rerun: string): { folder: string; command: string } | null {
  const [, quoted, plain, command] = rerun.match(/^cd (?:'((?:[^']|'\\'')*)'|(\S+)) && (.+)$/s) ?? [];
  return command ? { folder: plain ?? quoted.replaceAll(`'\\''`, "'"), command } : null;
}

/** A pass in another worktree or an ignored folder. The same command would only give the same again. */
const isElsewhere = (row: CheckRow | undefined) => row?.result === "passed" && row.why === "elsewhere";
const NOT_HERE = "passed in another worktree or an ignored folder, so it says nothing about the code here.";
/** Whether that is the proof's reason. */
export const isNotHere = (proof: Proof) => proof.reason.endsWith(" so it says nothing about the code here.");

/** The command to run all the tests: the latest test run without a suffix, or else the latest without its suffix. */
function allTests(rows: CheckRow[]): string | null {
  const tests = rows.filter((row) => row.kind === "test" && !isElsewhere(row));
  const row = tests.filter((test) => !SUFFIX.test(test.core)).at(-1) ?? tests.at(-1);
  return row ? again({ ...row, core: row.core.replace(SUFFIX, "$1") }) : null;
}

/** Why the tests don't verify, going by the latest test run. */
function testReason(last: CheckRow | undefined, contentId: string): string {
  if (!last) return "No test ran.";
  const name = inFolder(last.shown, last.subdir);
  if (last.result === "unknown") return last.why && last.why !== "elsewhere" ? UNKNOWN_BECAUSE[last.why](name) : `The last ${name} has no known result.`;
  if (last.result === "passed") {
    if (!last.full) return "Only part of the tests ran.";
    if (last.contentId === null) return "Couldn't confirm which code was tested.";
    if (last.contentId !== contentId) return "Code changed after the last passing check.";
  }
  return "No full test passed on the current code.";
}

export const NOT_ARRIVED = "The latest facts didn't arrive.";
export const PASSED = "Checks passed on the current code.";
export const UNSURE = "Couldn't confirm what the code looks like now.";

/**
 * `required` are the repo's own checks, and `fresh` says the latest facts arrived. `read` is when the content id was
 * read. It only decides what is said of each check, never the verdict.
 */
export function decideProof(input: { checks: CheckRow[]; contentId: string | null; read?: Read; required: string[]; fresh: boolean }): Proof {
  const { contentId, read, fresh } = input;
  const rows = [...input.checks].sort((a, b) => a.ranAt - b.ranAt || RANK[a.result] - RANK[b.result]);
  const required = input.required.map((text) => text.trim()).filter(Boolean);

  const latest = [...new Map(rows.map((row) => [row.checkId, row])).values()].sort((a, b) => b.ranAt - a.ranAt);
  const ranOn = (row: CheckRow): RanOn => {
    if (row.why === "elsewhere") return "elsewhere";
    // Without the latest facts, the code may have changed since the content id that did arrive.
    if (!fresh || contentId === null || row.contentId === null) return "unknown";
    if (row.contentId === contentId) return "current";
    // After an edit, a check can have run on newer code than was read last.
    return read && row.ranAt < (row.runId === read.runId ? read.at : read.earliest) ? "older" : "unknown";
  };
  const checks = latest.map((row) => ({
    shown: row.shown,
    subdir: row.subdir,
    result: row.result,
    full: row.full,
    ranOn: ranOn(row),
    ranAt: row.ranAt,
  }));
  const unverified = (reason: string, rerun: string | null): Proof => ({ verdict: "unverified", reason, rerun, checks });
  const verified: Proof = { verdict: "verified", reason: PASSED, rerun: null, checks };

  if (!fresh) return unverified(NOT_ARRIVED, null);

  // A command only the repo's list knows can't be asked for once it has left the list.
  const gone = (row: CheckRow) => row.kind === "listed" && !required.includes(row.core);
  const blocked = blocking(rows.filter((row) => !gone(row)), contentId);
  if (blocked) {
    const { failure, says } = blocked;
    // A listed check is run as listed: the plain command may not work in this repo.
    const listed = failure.listed !== null && required.includes(failure.listed) ? failure.listed : null;
    const rerun = listed !== null && isInside(failure) ? listed : again({ ...failure, core: listed ?? failure.core });
    return unverified(`${inFolder(failure.shown, failure.subdir)} ${says}.`, rerun);
  }

  // Said before asking for the repo's checks: here they would pass on code that nobody changed.
  const notHere = (row: CheckRow | undefined) => (row && isElsewhere(row) ? unverified(`${inFolder(row.shown, row.subdir)} ${NOT_HERE}`, null) : null);
  const lastTest = rows.filter((row) => row.kind === "test").at(-1);
  const last = notHere(lastTest ?? rows.at(-1));
  if (contentId === null) return last ?? unverified(UNSURE, required[0] ?? allTests(rows));

  const passes = rows.filter((row) => row.result === "passed" && row.contentId === contentId);
  if (required.length) {
    // A required check counts only from the repo root. One for a subfolder is listed with its own "cd".
    const missing = required.find((text) => !passes.some((row) => row.listed === text && row.subdir === ""));
    return missing === undefined ? verified : last ?? unverified(`${missing} hasn't passed on the current code.`, missing);
  }
  if (passes.some((row) => row.kind === "test" && row.full)) return verified;
  return last ?? unverified(testReason(lastTest, contentId), allTests(rows));
}

/**
 * The proof by the code as it was last known: as the run read it, or as its checks since then showed it. `until` ends the
 * time those checks count for. They can only take Verified away: nobody knows of an edit after such a check until the
 * turn ends. A handoff's facts and the task page both go by this, so that they say the same of each check.
 */
export function decideLast(input: { checks: CheckRow[]; contentId: string | null; read?: Read; agentId: string; required: string[]; until?: number }): Proof {
  const { checks, contentId, read, agentId, required, until = Infinity } = input;
  const proof = decideProof({ checks, contentId, read, required, fresh: true });
  if (contentId === null || !read) return proof;
  // They show it by their content id, or by a change while one ran.
  const newer = checks
    .filter((check) => check.runId === read.runId && check.ranAt > read.at && check.ranAt < until && (check.contentId !== null || check.why === "changed"))
    .sort((a, b) => b.ranAt - a.ranAt);
  const judgeAt = (check: CheckRow) => {
    const { runId, at, earliest } = read;
    return decideProof({ checks, contentId: check.contentId, read: { runId, at: check.ranAt, earliest: earliest + check.ranAt - at }, required, fresh: true });
  };
  const own = newer.find((check) => check.agentId === agentId);
  const last = own ? judgeAt(own) : proof;
  // A helper may work in the same folder or in one of its own, so each of its checks since then counts against the task.
  const shown = own ? own.contentId : contentId;
  const helpers = newer.filter((check) => check.agentId !== agentId && check.ranAt > (own?.ranAt ?? read.at) && check.contentId !== shown).map(judgeAt);
  return [last, proof, ...helpers].find(({ verdict }) => verdict !== "verified") ?? last;
}
