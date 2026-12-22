import { env } from "cloudflare:workers";
import { parseGithubRepo } from "./github-url";

export const GITHUB_TIMEOUT = 10_000;

export class GithubError extends Error {
  status: number;
  constructor(status: number) {
    super(`GitHub request failed (${status})`);
    this.status = status;
  }
}

export async function githubGet<T>(path: string, token?: string | null) {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "relay-app",
  };
  const auth = token || env.GITHUB_TOKEN;
  if (auth) headers.authorization = `Bearer ${auth}`;
  const res = await fetch(`https://api.github.com${path}`, { headers, signal: AbortSignal.timeout(GITHUB_TIMEOUT) });
  if (!res.ok) {
    throw new GithubError(res.status);
  }
  return res.json() as Promise<T>;
}

export async function getGithubOverview(repoUrl: string | null | undefined, token?: string | null) {
  const parsed = parseGithubRepo(repoUrl);
  if (!parsed) return null;
  const repo = await githubGet<{
    full_name: string;
    html_url: string;
    default_branch: string;
    description: string | null;
    private: boolean;
  }>(`/repos/${parsed.fullName}`, token);
  const [branches, pulls, issues] = await Promise.all([
    githubGet<Array<{ name: string }>>(`/repos/${parsed.fullName}/branches?per_page=20`, token),
    githubGet<Array<{ number: number; title: string; html_url: string }>>(
      `/repos/${parsed.fullName}/pulls?state=open&per_page=20`,
      token,
    ),
    githubGet<Array<{ number: number; title: string; html_url: string; pull_request?: unknown }>>(
      `/repos/${parsed.fullName}/issues?state=open&per_page=20`,
      token,
    ),
  ]);
  return {
    repo: {
      fullName: repo.full_name,
      url: repo.html_url,
      defaultBranch: repo.default_branch,
      description: repo.description,
      private: repo.private,
    },
    branches: branches.map((branch) => ({
      name: branch.name,
      url: `${repo.html_url}/tree/${branch.name}`,
    })),
    pulls: pulls.map((pull) => ({
      number: pull.number,
      title: pull.title,
      url: pull.html_url,
    })),
    issues: issues
      .filter((issue) => !issue.pull_request)
      .map((issue) => ({
        number: issue.number,
        title: issue.title,
        url: issue.html_url,
      })),
  };
}
