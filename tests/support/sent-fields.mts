/**
 * Everything the Claude Code plugin sends, with the words the privacy page says it in. plugin-script.test.mts compares
 * it with what the script really sent, and site.test.mts with the page. So a new field has to be explained there first.
 */
export const SENT: Record<string, RegExp> = {
  v: /the plugin's version/,
  agent: /the agent's name/,
  machine: /the computer's name/,
  session: /Claude Code's own ids for the session/,
  agentId: /its subagents/,
  source: /whether it's new, resumed, cleared or compacted/,
  stopped: /how it stopped \(ended, a usage limit or another error\)/,
  open: /whether its last turn was finished/,
  sentAt: /the time of each report/,
  folder: /hash of the folder's path/,
  repo: /address of the git remote, without any login/,
  project: /the short name of the repository in Versolle it used last/,
  "state.repo": /address of the git remote, without any login/,
  "state.branch": /the branch/,
  "state.commit": /the latest commit's id/,
  "state.commits.id": /the ids and subject lines of up to 50 commits/,
  "state.commits.subject": /the ids and subject lines of up to 50 commits/,
  "state.commits.made.at": /made in the folder itself, it also sends when that was/,
  "state.commits.made.branch": /made in the folder itself, it also sends when that was and on which branch/,
  "state.commits.made.wrote": /when the commit was first written/,
  "state.files": /the names of up to 50 files/,
  "state.uncommitted": /not committed yet/,
  "state.unpushed": /how many commits aren't pushed/,
  "state.contentId": /a fingerprint of the files/,
  "checks.shown": /the command, cut down as described below/,
  "checks.core": /the command, cut down as described below/,
  "checks.listed": /checks your repository lists/,
  "checks.kind": /test, type-check, lint and build commands/,
  "checks.subdir": /the subfolder it ran in/,
  "checks.result": /whether it passed, failed or has no clear result/,
  "checks.why": /no clear result, and why/,
  "checks.full": /whether it covered everything or only a part/,
  "checks.whole": /whether it covered everything or only a part/,
  "checks.ranAt": /when it ran/,
  "checks.contentId": /the fingerprint of the files it ran on/,
  "checks.checkId": /a code that says whether two commands were the same/,
  "checks.toolUseId": /each check it ran/,
  "claimed.work": /the ids of the task a session claims/,
  "claimed.session": /and of that claim/,
  before: /marks as built or released/,
};

/** The names of a request's fields, as above. */
export function fieldsOf(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((entry) => fieldsOf(entry, path));
  if (!value || typeof value !== "object") return [path];
  return Object.entries(value).flatMap(([name, inner]) => {
    const field = path ? `${path}.${name}` : name;
    return Array.isArray(inner) && !inner.length ? [] : fieldsOf(inner, field);
  });
}
