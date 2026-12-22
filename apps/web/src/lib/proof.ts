// Turns the checks an agent ran into Verified or Unverified. When in doubt it is Unverified.

/** One check as it ran. `contentId` names the folder's content at the time, `listed` the project's own check it was. */
export type CheckRow = {
  checkId: string; shown: string; core: string; subdir: string; kind: string; full: boolean; whole: boolean;
  result: "passed" | "failed" | "unknown"; why: "piped" | "hidden" | "background" | "changed" | null;
  contentId: string | null; listed: string | null; ranAt: number;
};
export type Proof = {
  verdict: "verified" | "unverified" | "none"; reason: string; rerun: string | null;
  checks: Array<{ shown: string; subdir: string; result: CheckRow["result"]; full: boolean; outdated: boolean; ranAt: number }>;
};

// At the same time, the later of these wins.
const RANK = { unknown: 0, passed: 1, failed: 2 };
const UNKNOWN_BECAUSE = {
  piped: (name: string) => `The last ${name} was piped, so its result is unknown.`,
  hidden: (name: string) => `The last ${name} was part of a longer command, so its result is unknown.`,
  background: (name: string) => `The last ${name} ran in the background, so its result is unknown.`,
  changed: (name: string) => `Code changed while ${name} ran, so its result is unknown.`,
};

const clears = (pass: CheckRow, failure: CheckRow) =>
  pass.checkId === failure.checkId || (pass.whole && pass.core === failure.core && pass.subdir === failure.subdir);

/** The failures no later pass has cleared. `rows` are oldest first. */
function standing(rows: CheckRow[]): CheckRow[] {
  let failures: CheckRow[] = [];
  for (const row of rows) {
    if (row.result === "failed") failures.push(row);
    else if (row.result === "passed") failures = failures.filter((failure) => !clears(row, failure));
  }
  return failures;
}

/**
 * The failure to report, or undefined. Besides those still standing, a check that passed and then failed on this code
 * stays failed here: a pass on other code doesn't bring the first pass back once the edit is undone.
 */
function blocking(rows: CheckRow[], contentId: string | null): CheckRow | undefined {
  const here = contentId === null ? [] : rows.filter((r) => r.contentId === contentId || (r.result === "failed" && r.contentId === null));
  const undone = standing(here).filter((failure) =>
    here.slice(0, here.indexOf(failure)).some((r) => r.result === "passed" && clears(r, failure)),
  );
  return [...standing(rows), ...undone].sort((a, b) => a.ranAt - b.ranAt).at(-1);
}

const inFolder = (text: string, subdir: string) => (subdir ? `${text} in ${subdir}` : text);

/** The command that runs a check again, in full. */
function again({ core, subdir }: CheckRow): string {
  if (!subdir) return core;
  // Quoted so that nothing in a folder's name is run.
  const folder = /^[\p{L}\p{N}._/-]+$/u.test(subdir) ? subdir : `'${subdir.replaceAll("'", `'\\''`)}'`;
  return `cd ${folder} && ${core}`;
}

/** Why the tests don't verify, going by the latest test run. */
function testReason(last: CheckRow | undefined, contentId: string): string {
  if (!last) return "No test ran.";
  const name = inFolder(last.shown, last.subdir);
  if (last.result === "unknown") return last.why ? UNKNOWN_BECAUSE[last.why](name) : `The last ${name} has no known result.`;
  if (last.result === "passed") {
    if (!last.full) return "Only part of the tests ran.";
    if (last.contentId === null) return "Couldn't confirm which code was tested.";
    if (last.contentId !== contentId) return "Code changed after the last passing check.";
  }
  return "No full test passed on the current code.";
}

/** `required` are the project's own checks, and `fresh` says the latest facts arrived. */
export function decideProof(input: { checks: CheckRow[]; contentId: string | null; required: string[]; fresh: boolean }): Proof {
  const { contentId, fresh } = input;
  const rows = [...input.checks].sort((a, b) => a.ranAt - b.ranAt || RANK[a.result] - RANK[b.result]);
  const required = input.required.map((text) => text.trim()).filter(Boolean);

  const latest = [...new Map(rows.map((row) => [row.checkId, row])).values()].sort((a, b) => b.ranAt - a.ranAt);
  const checks = latest.map(({ shown, subdir, result, full, contentId: ranOn, ranAt }) => ({
    shown,
    subdir,
    result,
    full,
    outdated: ranOn !== null && contentId !== null && ranOn !== contentId,
    ranAt,
  }));
  const unverified = (reason: string, rerun: string | null): Proof => ({ verdict: "unverified", reason, rerun, checks });
  const verified: Proof = { verdict: "verified", reason: "Checks passed on the current code.", rerun: null, checks };

  if (!fresh) return unverified("The latest facts didn't arrive.", null);

  const failure = blocking(rows, contentId);
  if (failure) return unverified(`${inFolder(failure.shown, failure.subdir)} failed and hasn't passed since.`, again(failure));

  const lastTest = rows.filter((row) => row.kind === "test").at(-1);
  if (contentId === null) {
    return unverified("Couldn't confirm which code is here now.", required[0] ?? (lastTest ? again(lastTest) : null));
  }

  const passes = rows.filter((row) => row.result === "passed" && row.full && row.contentId === contentId);
  if (required.length) {
    // A required check counts only from the repo root. One for a subfolder is listed with its own "cd".
    const missing = required.find((text) => !passes.some((row) => row.listed === text && row.subdir === ""));
    return missing === undefined ? verified : unverified(`${missing} hasn't passed on the current code.`, missing);
  }
  if (passes.some((row) => row.kind === "test")) return verified;
  return unverified(testReason(lastTest, contentId), lastTest ? again(lastTest) : null);
}
