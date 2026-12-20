export function parseGithubRepo(repoUrl: string | null | undefined) {
  if (!repoUrl) return null;
  try {
    const url = new URL(repoUrl);
    if (url.hostname !== "github.com" && url.hostname !== "www.github.com") return null;
    const [owner, repo] = url.pathname.replace(/\.git$/, "").split("/").filter(Boolean);
    if (!owner || !repo) return null;
    return { owner, repo, fullName: `${owner}/${repo}` };
  } catch {
    return null;
  }
}

export function splitList(value: string) {
  return value
    .split(/\n|,/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** One name for a repo, whichever form its address takes: "github.com/owner/repo". */
export function repoKey(address: string | null | undefined): string | null {
  const match = address
    ?.trim()
    .match(/^(?:(?:https?|ssh|git):\/\/(?:[^/@]+@)?|[^/@:]+@)([^/:]+)(?::\d+(?=\/))?[/:](.+?)\/*$/i);
  const path = match?.[2].replace(/\.git$/i, "");
  if (!match || !path?.includes("/")) return null;
  return `${match[1].replace(/^www\./i, "")}/${path}`.toLowerCase();
}
