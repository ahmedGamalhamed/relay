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

// A login runs up to the last "@" before the first "/", because a password can hold an "@" itself.
const REMOTE = /^(?:(?:https?|ssh|git):\/\/(?:[^/]*@)?(?![^/]*@)|[^/@:]+@)([^/:]+)(?::\d+(?=\/))?[/:](.+?)\/*$/i;

/** One name for a repo, whichever form its address takes: "github.com/owner/repo". */
export function repoKey(address: string | null | undefined): string | null {
  const match = address
    ?.trim()
    .match(REMOTE);
  const path = match?.[2].replace(/\.git$/i, "");
  if (!match || !path?.includes("/")) return null;
  return `${match[1].replace(/^www\./i, "")}/${path}`.toLowerCase();
}

/** One https address for a repo, whatever form the remote took, with no credentials in it. */
export function canonicalRepoUrl(remote: string | null | undefined): string | null {
  // Without a scheme nothing below would take off a login that has a password. An "@" before the first ":" means a
  // scp address, where a later one is part of the path, and "C:\" starts a Windows path.
  const text = remote?.trim().replace(/^(?![a-z][a-z0-9+.-]*:\/\/|[a-z]:\\)[^/:@]*:[^/]*@/i, "");
  if (!text) return null;
  const match = text.match(REMOTE);
  const path = match?.[2].replace(/\.git$/i, "").replace(/\/+$/, "");
  if (match && path?.includes("/")) return `https://${match[1].replace(/^www\./i, "")}/${path}`;
  const bare = text.match(/^([^/\s:@]+\.[^/\s:@]+)\/(.+?)\/*$/);
  const barePath = bare?.[2].replace(/\.git$/i, "");
  if (bare && barePath?.includes("/")) return `https://${bare[1].replace(/^www\./i, "")}/${barePath}`;
  return text.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i, "$1").replace(/^[^/@:]+@/, "");
}
