export const WORK_TYPES = ["issue", "task", "idea", "feature"] as const;
export type WorkType = (typeof WORK_TYPES)[number];

export const WORK_STATUSES = [
  "inbox",
  "backlog",
  "next",
  "active",
  "blocked",
  "built",
  "released",
  "dropped",
] as const;
export type WorkStatus = (typeof WORK_STATUSES)[number];
export const CLOSED_STATUSES: WorkStatus[] = ["released", "dropped"];
export const OPEN_STATUSES = WORK_STATUSES.filter((status) => !CLOSED_STATUSES.includes(status));

/** Why something wasn't saved. All tabs of a browser have one session, so its workspace can be another than the page's. */
export const WORKSPACE_CHANGED = "You changed the workspace in another tab, so this wasn't saved.";
/** With a save, the id of the workspace it is for. The server refuses it while the session has another one open. */
export const WORKSPACE_HEADER = "x-workspace-id";

/** What a new team calls its first column of each status. */
export const COLUMN_NAMES: Record<WorkStatus, string> = {
  inbox: "Triage",
  backlog: "Backlog",
  next: "Next",
  active: "Active",
  blocked: "Blocked",
  built: "Built",
  released: "Released",
  dropped: "Dropped",
};

export const TEAM_KEY = /^[A-Z][A-Z0-9]{0,6}$/;

/** A key for a team with this name that isn't among those taken. migrate.ts makes a first team's key by the same rule. */
export function suggestKey(name: string, taken: string[]): string {
  const base = name.replace(/[^a-z0-9]/gi, "").replace(/^[0-9]+/, "").slice(0, 3).toUpperCase() || "TEAM";
  let key = base;
  for (let next = 2; taken.includes(key); next++) key = `${base}${next}`;
  return key;
}

/** The parts of a ticket number such as ENG-42, or null when the text isn't one. */
export function parseNumber(text: string): { key: string; number: number } | null {
  const match = text.trim().match(/^([a-z][a-z0-9]{0,6})-([1-9][0-9]{0,8})$/i);
  return match && { key: match[1].toUpperCase(), number: Number(match[2]) };
}

/**
 * Where to go after signing in: `next` as it is when it's a path on this site, and the workspace for anything else.
 * Browsers read "\" as "/" and drop tabs and line breaks from an address, so a path with any of them can end up on
 * another site.
 */
export function safeNextPath(next: unknown): string {
  if (typeof next !== "string" || !next.startsWith("/") || next.startsWith("//") || /[\\\p{Cc}]/u.test(next)) return "/app";
  // The browser's own rules have the last word. Any site will do here, as a path stays on the one it's opened from.
  const site = "https://site.invalid";
  return new URL(next, site).origin === site ? next : "/app";
}

export const PRIORITIES = ["urgent", "high", "medium", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

/**
 * What a board is narrowed to. Several choices in one filter mean any of them, and different filters must all match.
 * People and repos are ids, and "none" stands for nobody and for no repo. In an address each choice is a parameter of its
 * own, as in ?type=issue&type=task&person=none&agent=true. A repo's page has no repo filter.
 */
export type Filter = {
  /** Words that are all in the title, or the ticket's number: "ENG-42", or "42" for that of any team. */
  find?: string;
  type?: string[];
  priority?: string[];
  person?: string[];
  repo?: string[];
  /** Only open tickets with an agent's claim, blocked ones too. */
  agent?: boolean;
};
/** The filters with choices, by their name in an address. */
export const FILTER_CHOICES = ["type", "priority", "person", "repo"] as const;
export const FILTER_LIMITS = { choices: 100, words: 20, find: 200 } as const;

/** The plugin sends its agent's short name. */
export const agentName = (name: string) => (name === "claude-code" ? "Claude Code" : name);

export const MEMBER_ROLES = ["owner", "member"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const TOPIC_LIMITS = { topics: 50, notes: 300, noteBody: 8000, noteTitle: 160, guide: 4000, description: 200, name: 64 } as const;

/** Why a topic can't have this name, or null when it can. A name doubles as a skill name. */
export function topicNameProblem(name: string): string | null {
  const valid = (value: string) =>
    value.length <= TOPIC_LIMITS.name && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) && value !== "anthropic-skills";
  if (valid(name)) return null;
  if (name === "anthropic-skills") return "Invalid topic name: that name is reserved";
  const suggestion = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-/, "").slice(0, TOPIC_LIMITS.name).replace(/-$/, "");
  const rule = `Invalid topic name: use 1 to ${TOPIC_LIMITS.name} lowercase letters, digits and single hyphens.`;
  return valid(suggestion) ? `${rule} Try "${suggestion}".` : rule;
}

export type HandoffPayload = {
  summary: string;
  done: string[];
  remaining: string[];
  filesTouched: string[];
  decisions: string[];
  blockers: string[];
  nextAction: string;
  resumeInstructions: string;
  gitBranch?: string;
  gitCommit?: string;
  machine?: string;
  agent?: string;
};

export type WorkspaceBrief = {
  workspace: { id: string; name: string };
  repo?: { id: string; name: string; slug: string; description: string | null };
  context: Array<{ id: string; title: string; body: string; scope: "workspace" | "project" }>;
  rules: Array<{
    id: string;
    title: string;
    body: string;
    enforcement: string | null;
    scope: "workspace" | "project";
  }>;
};

// The tools agents see. mcp.ts also answers to the names of tools that are no longer listed.
export const MCP_TOOLS = [
  "open_project",
  "create_project",
  "update_project",
  "update_repo",
  "get_workspace_brief",
  "get_now",
  "list_projects",
  "list_teams",
  "list_work",
  "get_work",
  "create_work",
  "update_work",
  "write_context",
  "add_rule",
  "update_rule",
  "claim_work",
  "comment_work",
  "leave_handoff",
  "block_work",
  "mark_built",
  "save_note",
  "remove_note",
  "search_notes",
  "list_topics",
  "read_topic",
  "save_topic",
] as const;

// The requests board's limits. A day is a UTC date.
export const REQUEST_LIMITS = { newADay: 5, waiting: 20, reportsADay: 20, title: 120, problem: 1000, example: 300, note: 300, reason: 300 } as const;

// What other customers may come to read must hold nothing that names one of them or opens anything of theirs.
const PRIVATE_TEXT: Array<[string, RegExp]> = [
  ["an email address", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/],
  ["a link", /https?:\/\/|\bwww\./i],
  [
    "an id, key or token",
    // The prefixes only count at the start of a word: "task-scheduling" holds "sk-".
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?<![A-Za-z0-9])(sk-|ghp_|gho_|github_pat_|xox|AKIA|rly_)[\w-]{8,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  ],
  // A JWT always starts "eyJ" in this case, unlike "surveyJson.pages.length".
  ["an id, key or token", /(?<![A-Za-z0-9])eyJ[\w-]+\.[\w-]+\.[\w-]+/],
];

/** What the text holds that other customers shouldn't read, or null. */
export function privateTextProblem(text: string): string | null {
  const found = PRIVATE_TEXT.find(([, pattern]) => pattern.test(text));
  if (found) return found[0];
  // Any other long run is taken for a key if a piece of it mixes letters and digits for more than 4 characters. File
  // paths, test names and setting names are words and numbers joined by "-" or "_".
  const pieces = (text.match(/[\w-]{32,}/g) ?? []).flatMap((run) => run.split(/[-_]/));
  return pieces.some((piece) => piece.length > 4 && /[A-Za-z]/.test(piece) && /[0-9]/.test(piece)) ? "an id, key or token" : null;
}
