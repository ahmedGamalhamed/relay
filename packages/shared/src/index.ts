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

export const PRIORITIES = ["urgent", "high", "medium", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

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
