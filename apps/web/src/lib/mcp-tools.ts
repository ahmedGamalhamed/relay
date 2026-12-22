import { PRIORITIES, SEVERITIES, WORK_STATUSES, WORK_TYPES } from "@relay/shared";

export const TOOL_DEFS = [
  {
    name: "open_project",
    description:
      "Call first in every repo. Finds this repo's project from its git remote, or creates it, and returns its rules, context, notes, open work and in-flight sessions. No remote: pass folder, then project or create: true.",
    inputSchema: {
      type: "object",
      properties: {
        repoUrl: { type: "string", description: "Output of git remote get-url origin" },
        folder: { type: "string", description: "Folder name, used to name a new project" },
        project: { type: "string", description: "Project slug or id, to open it directly" },
        create: { type: "boolean", description: "Create a project for this folder when there is no remote" },
        agent: { type: "string" },
        machine: { type: "string", description: "This computer's hostname" },
      },
    },
  },
  {
    name: "create_project",
    description: "Create a project when the person asks for one. open_project already creates a repo's project.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, description: { type: "string" }, repoUrl: { type: "string" }, agent: { type: "string" }, machine: { type: "string" } },
      required: ["name"],
    },
  },
  {
    name: "update_project",
    description: "Rename a project, change its description or repo. A repo belongs to one project.",
    inputSchema: {
      type: "object",
      properties: { project: { type: "string" }, name: { type: "string" }, description: { type: "string" }, repoUrl: { type: "string" }, agent: { type: "string" }, machine: { type: "string" } },
      required: ["project"],
    },
  },
  {
    name: "get_workspace_brief",
    description: "Load the rules and context without starting work. Skip it if you are about to claim or resume: those return the same.",
    inputSchema: {
      type: "object",
      properties: { project: { type: "string", description: "Project slug or id" } },
    },
  },
  {
    name: "get_now",
    description: "See what needs a human, what is in flight, and what is next, across projects.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_projects",
    description: "List projects in the workspace.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_work",
    description: "List or search open work, newest first: id, title, type, status, priority. Search before creating work, so you don't add a duplicate. Set status to see released or dropped work.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to find in the title or description, in any order" },
        project: { type: "string" },
        status: { type: "string", enum: [...WORK_STATUSES] },
        type: { type: "string", enum: [...WORK_TYPES] },
        offset: { type: "integer", description: "Items to skip, when the last reply had more" },
      },
    },
  },
  {
    name: "get_work",
    description: "Read one work item without starting it: description, newest comments, latest handoff.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Id, or a link copied from the app" },
        skipComments: { type: "integer", description: "Newest comments to skip, when the last reply had olderComments" },
      },
      required: ["id"],
    },
  },
  {
    name: "create_issue",
    description: "Create an issue in a project.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        severity: { type: "string" },
      },
      required: ["project", "title"],
    },
  },
  {
    name: "create_task",
    description: "Create a task in a project.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        priority: { type: "string" },
      },
      required: ["project", "title"],
    },
  },
  {
    name: "capture_idea",
    description: "Capture an idea in a project inbox.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
      },
      required: ["project", "title"],
    },
  },
  {
    name: "resume_work",
    description: "Start a session on work that has a handoff. Returns the task, the handoff, the rules and the context.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        agent: { type: "string" },
        machine: { type: "string", description: "This computer's hostname" },
        accountHint: { type: "string" },
        takeover: { type: "boolean" },
      },
      required: ["id"],
    },
  },
  {
    name: "claim_work",
    description: "Start a session on a work item. Returns the task, the rules, the context and the latest handoff if there is one.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        agent: { type: "string" },
        machine: { type: "string", description: "This computer's hostname" },
        accountHint: { type: "string" },
        takeover: { type: "boolean", description: "Replace a session that died. Only when a refused claim says you may" },
      },
      required: ["id"],
    },
  },
  {
    name: "update_progress",
    description: "Record a decision that changes the plan. Do not use it for routine progress: the handoff covers that.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        body: { type: "string" },
        agent: { type: "string" },
      },
      required: ["id", "body"],
    },
  },
  {
    name: "comment_work",
    description: "Add a comment to a work item.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        body: { type: "string" },
        agent: { type: "string" },
      },
      required: ["id", "body"],
    },
  },
  {
    name: "leave_handoff",
    description: "Call once, before stopping. Keep it short: what changed, what remains, the next action. Leave out fields with nothing to add. Branch, commit and files come from the git hook if it is installed.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        summary: { type: "string" },
        done: { type: "array", items: { type: "string" } },
        remaining: { type: "array", items: { type: "string" } },
        filesTouched: { type: "array", items: { type: "string" } },
        decisions: { type: "array", items: { type: "string" } },
        blockers: { type: "array", items: { type: "string" } },
        nextAction: { type: "string" },
        resumeInstructions: { type: "string" },
        gitBranch: { type: "string" },
        gitCommit: { type: "string" },
        machine: { type: "string" },
        agent: { type: "string" },
        status: { type: "string", enum: [...WORK_STATUSES] },
      },
      required: ["id", "summary", "nextAction"],
    },
  },
  {
    name: "block_work",
    description: "Mark work blocked and record what a human must do.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        reason: { type: "string" },
        agent: { type: "string" },
      },
      required: ["id", "reason"],
    },
  },
  {
    name: "mark_built",
    description: "Mark work built but not released.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "create_work",
    description: "Create a work item of any type, optionally under a parent.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project slug." },
        type: { type: "string", enum: [...WORK_TYPES] },
        title: { type: "string" },
        body: { type: "string" },
        status: { type: "string", enum: [...WORK_STATUSES] },
        priority: { type: "string", enum: [...PRIORITIES] },
        severity: { type: "string", enum: [...SEVERITIES] },
        parentId: { type: "string", description: "Id of the parent work item." },
        agent: { type: "string" },
      },
      required: ["project", "type", "title"],
    },
  },
  {
    name: "update_work",
    description: "Change a work item's title, body, type, status, priority, severity or parent.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        type: { type: "string", enum: [...WORK_TYPES] },
        status: { type: "string", enum: [...WORK_STATUSES] },
        priority: { type: "string", enum: [...PRIORITIES] },
        severity: { type: "string", enum: [...SEVERITIES] },
        parentId: { type: "string" },
        agent: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "write_context",
    description: "Write a context page (stack, structure, how things work). Pass id to replace an existing page's body; the old text is kept in history.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        scope: { type: "string", enum: ["project", "workspace"] },
        project: { type: "string", description: "Project slug; required when scope is project." },
        agent: { type: "string" },
        machine: { type: "string" },
      },
      required: ["title", "body", "scope"],
    },
  },
  {
    name: "add_rule",
    description: "Only when a person asked for this rule in this session. Adds a rule every agent must follow.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        body: { type: "string" },
        enforcement: { type: "string", description: "How an agent checks it, if it can." },
        scope: { type: "string", enum: ["project", "workspace"] },
        project: { type: "string", description: "Project slug; required when scope is project." },
        agent: { type: "string" },
        machine: { type: "string" },
      },
      required: ["title", "body", "scope"],
    },
  },
  {
    name: "update_rule",
    description: "Only when a person asked for this rule in this session. Changes a rule by id; the old text is kept in history.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        enforcement: { type: "string" },
        agent: { type: "string" },
        machine: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "save_note",
    description:
      "One fact a later session would need. Pass id to correct a note instead of adding a near-duplicate.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        scope: { type: "string", enum: ["project", "workspace"] },
        project: { type: "string", description: "Project slug; required when scope is project." },
        agent: { type: "string" },
        machine: { type: "string" },
      },
      required: ["title", "body", "scope"],
    },
  },
  {
    name: "remove_note",
    description: "Remove a note that is wrong or stale. It can be restored.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, reason: { type: "string" }, agent: { type: "string" }, machine: { type: "string" } },
      required: ["id", "reason"],
    },
  },
  {
    name: "search_notes",
    description: "Find notes whose title or body has every word of the query, in any order.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, project: { type: "string" } },
      required: ["query"],
    },
  },
];

export const SERVER_INSTRUCTIONS = [
  "Versolle is this user's shared memory and progress tracker for coding agents. Every session: 1) First call open_project with this repo's git remote (git remote get-url origin), the folder name, your agent name and this computer's hostname. 2) Follow its rules, notes and handoff. 3) Save what a later session would need with save_note. 4) Before changing code, claim_work on the item that covers it, or create_work a task for what the user asked and claim it. 5) Before stopping, leave_handoff.",
  "",
  "A note is one fact a later session on another computer would need and couldn't get from the code or git: how to run or test, a gotcha, a decision and why, a person's preference.",
  "Update an existing note instead of adding a near-duplicate. No progress in notes.",
  "Questions and read-only requests get no task. Never invent tasks.",
  "A new project: replace its context page (write_context id=<ctx id>, from the open_project reply) with what you learn from the README and the stack.",
  "No remote: pick a project from the list open_project returns, or ask the person.",
  "Change rules only when a person asked for that rule in this session.",
  "Need a human: block_work.",
].join("\n");
