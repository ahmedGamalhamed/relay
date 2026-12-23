import { GithubError, githubGet } from "./github";
import { parseGithubRepo } from "./github-url";
import { now } from "./ids";

export type Candidate = {
  id: string;
  status: "active" | "built";
  branch: string | null;
  commit: string | null;
  createdAt: number;
  handoffAt: number | null;
  /** Another ticket in the project, whatever its status, has work on this branch. */
  shared: boolean;
};
/** `head` is the pull request's last commit. A merge read back from the ticket doesn't have it. */
export type Merge = { at: number; pr: number | null; url: string; head?: string };

/** Requests left, and the time after which no new one starts. */
export type Budget = { left: number; until: number };
export const isSpent = (budget: Budget) => budget.left <= 0 || now() >= budget.until;

type Repo = { full_name: string; default_branch: string };
type Pull = {
  number: number;
  html_url: string;
  merged_at: string | null;
  head: { ref: string; sha: string; repo: { id: number } | null };
  base: { ref: string; repo: { id: number } };
};
type Commit = { sha: string; html_url: string; commit: { committer: { date: string } | null } };

const PAGE = 100;

/** No definite answer: GitHub stopped answering, or the budget ran out. */
class Unsure extends Error {}

// A recorded commit is free text, and GitHub would read "main" or "HEAD" as main's newest commit.
const commitHash = (text: string | null) => (/^[0-9a-f]{7,40}$/i.test(text ?? "") ? text!.toLowerCase() : null);

/**
 * Throws GithubError when the repo can't be read. A ticket GitHub gave no answer for is left out of `checked`.
 * `stopped` is the status that ended the asking, 0 for no reply.
 */
export async function findMerges(
  repoUrl: string,
  candidates: Candidate[],
  token: string | null,
  budget: Budget,
): Promise<{ merges: Map<string, Merge>; checked: string[]; stopped: number | null }> {
  const merges = new Map<string, Merge>();
  const checked: string[] = [];
  const repo = parseGithubRepo(repoUrl);
  let stopped: number | null = null;
  if (!repo || isSpent(budget)) return { merges, checked, stopped };
  const tickets = candidates.map((ticket) => ({ ...ticket, commit: commitHash(ticket.commit) }));
  if (tickets.every((ticket) => !ticket.branch && !ticket.commit)) {
    return { merges, checked: tickets.map((ticket) => ticket.id), stopped };
  }

  budget.left--;
  let found: Repo;
  try {
    found = await githubGet<Repo>(`/repos/${repo.fullName}`, token);
  } catch (error) {
    // 0 stands for no reply at all.
    throw error instanceof GithubError ? error : new GithubError(0);
  }
  // Its name now: after a rename, GitHub redirects the old one here but not in the head filter.
  const { full_name: fullName, default_branch: main } = found;
  const [owner] = fullName.split("/");

  const answers = new Map<string, unknown>();
  // null means GitHub has no such thing, which is an answer too.
  async function ask<T>(path: string): Promise<T | null> {
    if (answers.has(path)) return answers.get(path) as T | null;
    if (stopped !== null || isSpent(budget)) throw new Unsure();
    budget.left--;
    let answer: T | null = null;
    try {
      answer = await githubGet<T>(`/repos/${fullName}${path}`, token);
    } catch (error) {
      if (!(error instanceof GithubError && (error.status === 404 || error.status === 422))) {
        stopped = error instanceof GithubError ? error.status : 0;
        throw new Unsure();
      }
    }
    answers.set(path, answer);
    return answer;
  }

  // A tag or branch can be named like a hash, so GitHub's reply has to be about that commit.
  async function onMain(commit: string) {
    const compared = await ask<{ status: string; merge_base_commit: { sha: string } }>(
      `/compare/${encodeURIComponent(main)}...${commit}`,
    );
    if (compared?.status !== "behind" && compared?.status !== "identical") return false;
    return compared.merge_base_commit.sha.startsWith(commit);
  }

  type Ticket = (typeof tickets)[number];

  async function pullMerge(ticket: Ticket, branch: string): Promise<Merge | null> {
    const query = new URLSearchParams({ state: "closed", head: `${owner}:${branch}`, base: main, per_page: `${PAGE}` });
    const pulls = (await ask<Pull[]>(`/pulls?${query}`)) ?? [];
    // An unmerged one has no date, which no comparison passes.
    const [newest] = pulls
      // The head filter names an owner, not a repo, so a fork can pass it. A deleted fork has no repo.
      .filter((pull) => pull.head.ref === branch && pull.base.ref === main && pull.head.repo?.id === pull.base.repo.id)
      .map((pull) => ({ at: Date.parse(pull.merged_at ?? ""), pr: pull.number, url: pull.html_url, head: pull.head.sha }))
      .filter((merge) => merge.at > ticket.createdAt)
      .sort((a, b) => b.at - a.at);
    if (!newest) return null;

    // A shared branch or a later handoff needs proof that this ticket's work is what merged.
    const handedOffLater = ticket.handoffAt !== null && ticket.handoffAt > newest.at;
    if (!ticket.shared && !handedOffLater) return newest;
    const { commit } = ticket;
    if (!commit) return null;
    const commits = (await ask<Array<{ sha: string }>>(`/pulls/${newest.pr}/commits?per_page=${PAGE}`)) ?? [];
    if (commits.some((one) => one.sha.startsWith(commit))) return newest;
    // Being on main says nothing about which ticket on a shared branch the pull request was.
    if (!ticket.shared && (await onMain(commit))) return newest;
    // Past a full page it could still be there. Calling that "no" keeps the ticket from being asked first forever.
    return null;
  }

  // Work committed straight to main has no pull request. Only a built ticket says that work is finished.
  async function commitMerge({ status, commit, createdAt }: Ticket): Promise<Merge | null> {
    if (status !== "built" || !commit) return null;
    const found = await ask<Commit>(`/commits/${commit}`);
    if (!found?.sha.startsWith(commit)) return null;
    const at = Date.parse(found.commit.committer?.date ?? "");
    return at > createdAt && (await onMain(commit)) ? { at, pr: null, url: found.html_url } : null;
  }

  for (const ticket of tickets) {
    try {
      const merge = ticket.branch && ticket.branch !== main ? await pullMerge(ticket, ticket.branch) : await commitMerge(ticket);
      if (merge) merges.set(ticket.id, merge);
      checked.push(ticket.id);
    } catch (error) {
      if (!(error instanceof Unsure)) throw error;
    }
  }
  return { merges, checked, stopped };
}
