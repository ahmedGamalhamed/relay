import { parseGithubRepo, repoKey } from "./github-url.ts";

const TITLE_MAX = 200;

/** One line, cut by whole characters: half an emoji would make encodeURIComponent throw. */
function shortTitle(title: string) {
  const characters = Array.from(title.replace(/\s+/g, " ").trim());
  return characters.length > TITLE_MAX ? `${characters.slice(0, TITLE_MAX).join("")}…` : characters.join("");
}

/** The message that starts an agent on a ticket. The agent reads everything else from Versolle, so it's never out of date. */
export function startPrompt(ticket: { id: string; title: string }, repoUrl: string | null | undefined, origin: string): string {
  const repo = parseGithubRepo(repoUrl)?.fullName ?? repoKey(repoUrl);
  return [
    `Work on this Versolle ticket: ${shortTitle(ticket.title)}`,
    `${origin}/app/work/${ticket.id}`,
    "",
    // Before open_project, which would create a project for the wrong folder.
    ...(repo ? [`If this folder isn't ${repo}, stop and tell me before you do anything else.`] : []),
    "Call open_project for this repo, then claim_work with that link. Follow the rules and the latest handoff it returns.",
  ].join("\n");
}

/**
 * Opens a new session with the message filled in: in the Claude app if it's installed, else in the browser. Nothing runs
 * until the person sends it. See "Start a session from a link" at https://code.claude.com/docs/en/mobile.
 */
export function claudeLink(prompt: string): string {
  return `https://claude.ai/code/new?q=${encodeURIComponent(prompt)}`;
}
