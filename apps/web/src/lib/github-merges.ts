import { GithubError, githubGet } from "./github";
import { parseGithubRepo } from "./github-url";

export type Candidate = {
  id: string;
  status: "active" | "built";
  branch: string | null;
  commit: string | null;
  createdAt: number;
  handoffAt: number | null;
};
export type Merge = { at: number; pr: number | null; url: string };

type Pull = { number: number; html_url: string; merged_at: string | null; head: { ref: string }; base: { ref: string } };
type Commit = { html_url: string; commit: { committer: { date: string } } };

const PAGE = 100;

/** No definite answer: GitHub stopped answering, the budget ran out, or a list was cut off. */
class Unsure extends Error {}

// A recorded commit is free text, and GitHub would read "main" or "HEAD" as main's newest commit.
const commitHash = (text: string | null) => (/^[0-9a-f]{7,40}$/i.test(text ?? "") ? text!.toLowerCase() : null);

/** Throws GithubError when the repo can't be read. A ticket it can't be sure about is left out. */
export async function findMerges(repoUrl: string, candidates: Candidate[], token: string | null, budget: { left: number }) {
  const merges = new Map<string, Merge>();
  const checked: string[] = [];
  const repo = parseGithubRepo(repoUrl);
  if (!repo || budget.left <= 0) return { merges, checked };
  const tickets = candidates.map((ticket) => ({ ...ticket, commit: commitHash(ticket.commit) }));
  if (tickets.every((ticket) => !ticket.branch && !ticket.commit)) {
    return { merges, checked: tickets.map((ticket) => ticket.id) };
  }

  budget.left--;
  let main: string;
  try {
    main = (await githubGet<{ default_branch: string }>(`/repos/${repo.fullName}`, token)).default_branch;
  } catch (error) {
    // 0 stands for no reply at all.
    throw error instanceof GithubError ? error : new GithubError(0);
  }

  const answers = new Map<string, unknown>();
  let stopped = false;
  // null means GitHub has no such thing, which is an answer too.
  async function ask<T>(path: string): Promise<T | null> {
    if (answers.has(path)) return answers.get(path) as T | null;
    if (stopped || budget.left <= 0) throw new Unsure();
    budget.left--;
    let answer: T | null = null;
    try {
      answer = await githubGet<T>(`/repos/${repo!.fullName}${path}`, token);
    } catch (error) {
      if (!(error instanceof GithubError && (error.status === 404 || error.status === 422))) {
        stopped = true;
        throw new Unsure();
      }
    }
    answers.set(path, answer);
    return answer;
  }

  async function onMain(commit: string) {
    const compared = await ask<{ status: string }>(`/compare/${encodeURIComponent(main)}...${commit}`);
    return compared?.status === "behind" || compared?.status === "identical";
  }

  type Ticket = (typeof tickets)[number];

  async function pullMerge(ticket: Ticket, branch: string): Promise<Merge | null> {
    const query = new URLSearchParams({ state: "closed", head: `${repo!.owner}:${branch}`, base: main, per_page: `${PAGE}` });
    const pulls = (await ask<Pull[]>(`/pulls?${query}`)) ?? [];
    // An unmerged one has no date, which no comparison passes.
    const [newest] = pulls
      .filter((pull) => pull.head.ref === branch && pull.base.ref === main)
      .map((pull) => ({ at: Date.parse(pull.merged_at ?? ""), pr: pull.number, url: pull.html_url }))
      .filter((merge) => merge.at > ticket.createdAt)
      .sort((a, b) => b.at - a.at);
    if (!newest) return null;

    // A shared branch or a later handoff needs proof that this ticket's work is what merged.
    const shared = tickets.some((other) => other.id !== ticket.id && other.branch === branch);
    const handedOffLater = ticket.handoffAt !== null && ticket.handoffAt > newest.at;
    if (!shared && !handedOffLater) return newest;
    const { commit } = ticket;
    if (!commit) return null;
    const commits = (await ask<Array<{ sha: string }>>(`/pulls/${newest.pr}/commits?per_page=${PAGE}`)) ?? [];
    if (commits.some((one) => one.sha.startsWith(commit))) return newest;
    // Being on main says nothing about which ticket on a shared branch the pull request was.
    if (!shared && (await onMain(commit))) return newest;
    if (commits.length >= PAGE) throw new Unsure();
    return null;
  }

  // Work committed straight to main has no pull request. Only a built ticket says that work is finished.
  async function commitMerge({ status, commit, createdAt }: Ticket): Promise<Merge | null> {
    if (status !== "built" || !commit) return null;
    const found = await ask<Commit>(`/commits/${commit}`);
    if (!found) return null;
    const at = Date.parse(found.commit.committer.date);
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
  return { merges, checked };
}
