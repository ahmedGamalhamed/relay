export const WORK_TYPES = ["issue", "task", "idea", "feature"] as const;
export type WorkType = (typeof WORK_TYPES)[number];

export const WORK_STATUSES = [
  "inbox",
  "next",
  "active",
  "blocked",
  "built",
  "released",
  "dropped",
] as const;
export type WorkStatus = (typeof WORK_STATUSES)[number];

export const PRIORITIES = ["urgent", "high", "medium", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const MEMBER_ROLES = ["owner", "member"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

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
  project?: { id: string; name: string; slug: string; description: string | null };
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
  "get_workspace_brief",
  "get_now",
  "list_projects",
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
] as const;
