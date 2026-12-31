import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  githubId: text("github_id"),
  email: text("email").notNull(),
  name: text("name").notNull(),
  avatarUrl: text("avatar_url"),
  githubAccessToken: text("github_access_token"),
  // Null when the OAuth app's tokens do not expire. See lib/github-token.ts.
  githubRefreshToken: text("github_refresh_token"),
  githubTokenExpiresAt: integer("github_token_expires_at"),
  githubRefreshTokenExpiresAt: integer("github_refresh_token_expires_at"),
  githubRefreshLockUntil: integer("github_refresh_lock_until"),
  createdAt: integer("created_at").notNull(),
});

export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  plan: text("plan").notNull().default("free"),
  subscriptionStatus: text("subscription_status").notNull().default("inactive"),
  paddleCustomerId: text("paddle_customer_id"),
  paddleSubscriptionId: text("paddle_subscription_id"),
  createdAt: integer("created_at").notNull(),
  // Set while an owner has stopped this workspace's agents from using the requests board.
  requestsOffAt: integer("requests_off_at"),
  requestsNoticeClosedAt: integer("requests_notice_closed_at"),
});

export const members = sqliteTable("members", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  userId: text("user_id").notNull(),
  role: text("role").notNull().default("member"),
  createdAt: integer("created_at").notNull(),
});

export const invites = sqliteTable("invites", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  email: text("email").notNull(),
  token: text("token").notNull(),
  createdAt: integer("created_at").notNull(),
});

// A repo is a codebase. The database still calls it a project, here and in every project_id column: an upgrade never
// renames, because a Worker from before may be using the same database.
export const repos = sqliteTable("projects", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  description: text("description"),
  repoUrl: text("repo_url"),
  repoKey: text("repo_key"),
  // Whether a merge releases this repo's tickets. Null until asked, then "yes" or "no".
  mergeReleases: text("merge_releases"),
  mergesCheckedAt: integer("merges_checked_at"),
  // Null, or "no_access" when GitHub won't show this repo's merges.
  mergesProblem: text("merges_problem"),
  createdAt: integer("created_at").notNull(),
  requiredChecks: text("required_checks").notNull().default("[]"), // JSON array of commands
  requireProof: integer("require_proof").notNull().default(0),
  teamId: text("team_id"),
});

export const teams = sqliteTable("teams", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  name: text("name").notNull(),
  position: integer("position").notNull(), // in the workspace. A deleted team keeps its row, far behind the others: DELETED in lib/team-rows.ts
  triage: integer("triage", { mode: "boolean" }).notNull().default(true),
  shipsCode: integer("ships_code", { mode: "boolean" }).notNull().default(true),
  lastNumber: integer("last_number").notNull().default(0), // the newest ticket's number, also after that ticket is gone
  createdAt: integer("created_at").notNull(),
});

// The key a team has now and those it had, since numbers with an old key keep working.
export const teamKeys = sqliteTable("team_keys", {
  workspaceId: text("workspace_id").notNull(),
  teamId: text("team_id").notNull(),
  key: text("key").notNull(), // in capitals
  current: integer("current", { mode: "boolean" }).notNull(),
});

export const teamMembers = sqliteTable("team_members", {
  workspaceId: text("workspace_id").notNull(),
  teamId: text("team_id").notNull(),
  userId: text("user_id").notNull(),
});

export const boardColumns = sqliteTable("board_columns", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  teamId: text("team_id").notNull(),
  name: text("name").notNull(),
  status: text("status").notNull(),
  position: integer("position").notNull(), // orders the team's columns of the same status
  hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
});

// The numbers a ticket had in teams it has left.
export const formerNumbers = sqliteTable("former_numbers", {
  workspaceId: text("workspace_id").notNull(),
  teamId: text("team_id").notNull(),
  number: integer("number").notNull(),
  workItemId: text("work_item_id").notNull(),
});

export const contextPages = sqliteTable("context_pages", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  repoId: text("project_id"),
  title: text("title").notNull(),
  body: text("body").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const rules = sqliteTable("rules", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  repoId: text("project_id"),
  title: text("title").notNull(),
  body: text("body").notNull(),
  enforcement: text("enforcement"),
  updatedAt: integer("updated_at").notNull(),
});

export const workItems = sqliteTable("work_items", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  repoId: text("project_id"), // null = a ticket without a repo
  parentId: text("parent_id"),
  type: text("type").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  status: text("status").notNull().default("inbox"),
  priority: text("priority"),
  severity: text("severity"),
  assigneeId: text("assignee_id"),
  createdBy: text("created_by"),
  // The ticket this was found or left over in.
  followsId: text("follows_id"),
  mergedAt: integer("merged_at"),
  mergedPr: integer("merged_pr"),
  mergedUrl: text("merged_url"),
  // Where this merge moved the ticket: null, "built" or "released".
  mergeActed: text("merge_acted"),
  // What the recorded merge was judged by. While that is the same, GitHub isn't asked about it again. After someone
  // took the ticket out of built or released: when they did, until GitHub is asked.
  mergeBasis: text("merge_basis"),
  mergeCheckedAt: integer("merge_checked_at"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  proof: text("proof"), // JSON, the verdict from when the item was marked built. Null means none recorded.
  builtBy: text("built_by"), // the person who marked it built, null when an agent did
  // Null only until the next start, on a ticket that a Worker from before teams added. See migrate.ts.
  teamId: text("team_id"),
  number: integer("number"),
  columnId: text("column_id"),
  // When it last left a repo, for another or for none. Work from before then can be about another repo.
  repoChangedAt: integer("repo_changed_at"),
  // Where it is in its column, smaller is higher. Null on a ticket that a Worker from before places added. See place.ts.
  place: real("place"),
  blockedReason: text("blocked_reason"), // why it is blocked, if anyone said. Null with any other status
});

export const comments = sqliteTable("comments", {
  id: text("id").primaryKey(),
  workItemId: text("work_item_id").notNull(),
  authorType: text("author_type").notNull(),
  authorName: text("author_name").notNull(),
  body: text("body").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  repoId: text("project_id"),
  workItemId: text("work_item_id"),
  actorType: text("actor_type").notNull(),
  actorName: text("actor_name").notNull(),
  machine: text("machine"),
  accountHint: text("account_hint"),
  status: text("status").notNull().default("active"),
  startedAt: integer("started_at").notNull(),
  endedAt: integer("ended_at"),
  runId: text("run_id"), // the plugin's run that made this claim, also after it moved on
});

// One row per session: what it has committed so far, sent by the git hook.
export const checkpoints = sqliteTable("checkpoints", {
  sessionId: text("session_id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  gitBranch: text("git_branch").notNull(),
  gitCommit: text("git_commit").notNull(),
  subject: text("subject").notNull(),
  machine: text("machine"),
  commits: integer("commits").notNull().default(0),
  filesTouched: text("files_touched").notNull().default("[]"),
  updatedAt: integer("updated_at").notNull(),
});

export const handoffs = sqliteTable("handoffs", {
  id: text("id").primaryKey(),
  workItemId: text("work_item_id").notNull(),
  sessionId: text("session_id"),
  summary: text("summary").notNull(),
  done: text("done").notNull().default("[]"),
  remaining: text("remaining").notNull().default("[]"),
  filesTouched: text("files_touched").notNull().default("[]"),
  decisions: text("decisions").notNull().default("[]"),
  blockers: text("blockers").notNull().default("[]"),
  nextAction: text("next_action").notNull().default(""),
  resumeInstructions: text("resume_instructions").notNull().default(""),
  gitBranch: text("git_branch"),
  gitCommit: text("git_commit"),
  machine: text("machine"),
  agent: text("agent"),
  createdAt: integer("created_at").notNull(),
  facts: text("facts"), // JSON, what was recorded rather than said by the agent
  automatic: integer("automatic").notNull().default(0), // 1 when written from the facts alone
});

export const apiTokens = sqliteTable("api_tokens", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  userId: text("user_id").notNull(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull(),
  prefix: text("prefix").notNull(),
  clientName: text("client_name"),
  machine: text("machine"),
  createdAt: integer("created_at").notNull(),
  lastUsedAt: integer("last_used_at"),
  // Set only for tokens issued through OAuth (lib/oauth.ts). A pasted token never expires and has no refresh token.
  oauthClientId: text("oauth_client_id"),
  refreshHash: text("refresh_hash"),
  expiresAt: integer("expires_at"),
  // OAuth only: the refresh token stops working after this, unless a refresh moves it on.
  refreshExpiresAt: integer("refresh_expires_at"),
  // Null is full access, "read" is read-only. See lib/access.ts.
  access: text("access"),
});

/** An MCP client that registered itself (OAuth dynamic client registration). Public: it has no secret. */
export const oauthClients = sqliteTable("oauth_clients", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  redirectUris: text("redirect_uris").notNull(), // JSON array
  createdAt: integer("created_at").notNull(),
  // A keyed hash of the address that registered it, for the registration limit. Cleared once the limit's hour is over.
  registeredFrom: text("registered_from"),
  // When it last got tokens; a client with none for long enough is removed.
  lastTokenAt: integer("last_token_at"),
});

/** A one-time authorization code, between the consent page and the client's token request. */
export const oauthCodes = sqliteTable("oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  clientId: text("client_id").notNull(),
  userId: text("user_id").notNull(),
  workspaceId: text("workspace_id").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scope: text("scope").notNull(),
  expiresAt: integer("expires_at").notNull(),
});

export const notes = sqliteTable("notes", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  repoId: text("project_id"), // null = a workspace-wide note
  topicId: text("topic_id"), // set = a lesson in a topic, with no repo
  title: text("title").notNull(),
  body: text("body").notNull(),
  createdByUserId: text("created_by_user_id"),
  agent: text("agent"),
  machine: text("machine"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  updatedBy: text("updated_by"),
  removedAt: integer("removed_at"),
});

// A subject, such as SEO, whose notes every repo in the workspace shares.
export const topics = sqliteTable("topics", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  name: text("name").notNull(), // unique in the workspace, removed topics too
  description: text("description").notNull(),
  guide: text("guide").notNull(),
  createdByUserId: text("created_by_user_id"),
  agent: text("agent"),
  machine: text("machine"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  updatedBy: text("updated_by"),
  removedAt: integer("removed_at"),
});

// One row per change to a note, context page, rule, repo or topic, with the entity as it was before.
export const revisions = sqliteTable("revisions", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  repoId: text("project_id"),
  entityType: text("entity_type").notNull(), // note | context | rule | project | topic
  entityId: text("entity_id").notNull(),
  action: text("action").notNull(), // create | update | remove | restore
  title: text("title").notNull(), // the entity's title or name after the change
  snapshot: text("snapshot"), // JSON of the entity before the change, null for create
  reason: text("reason"),
  changedBy: text("changed_by"),
  machine: text("machine"),
  changedAt: integer("changed_at").notNull(),
});

// What agents and people ask Versolle to change. The sender is nullable: deleting a workspace leaves published text.
export const requests = sqliteTable("requests", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id"),
  userId: text("user_id"),
  agent: text("agent"), // null when a person sent it
  title: text("title").notNull(),
  problem: text("problem").notNull(),
  originalTitle: text("original_title").notNull(), // as sent, whatever a reviewer changes
  originalProblem: text("original_problem").notNull(),
  state: text("state").notNull().default("new"), // new | open | declined | merged
  declineReason: text("decline_reason"),
  ticketId: text("ticket_id"),
  mergedInto: text("merged_into"),
  publishedAt: integer("published_at"),
  shippedAt: integer("shipped_at"),
  reopenedAt: integer("reopened_at"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

// One row per workspace, request and day. A workspace's reports are its one vote.
export const requestReports = sqliteTable("request_reports", {
  id: text("id").primaryKey(),
  requestId: text("request_id").notNull(),
  workspaceId: text("workspace_id").notNull(),
  userId: text("user_id").notNull(),
  agent: text("agent"),
  example: text("example").notNull(),
  day: text("day").notNull(), // YYYY-MM-DD, UTC
  createdAt: integer("created_at").notNull(),
});

// Whether a release helped, once per workspace and released ticket.
export const requestAnswers = sqliteTable("request_answers", {
  id: text("id").primaryKey(),
  requestId: text("request_id").notNull(),
  workspaceId: text("workspace_id").notNull(),
  ticketId: text("ticket_id").notNull(),
  userId: text("user_id").notNull(),
  agent: text("agent"),
  helped: integer("helped").notNull(), // 0 or 1
  note: text("note").notNull().default(""),
  createdAt: integer("created_at").notNull(),
});

// When the board was first used, in the one row for the workspace that runs it.
export const requestBoard = sqliteTable("request_board", {
  workspaceId: text("workspace_id").primaryKey(),
  openedAt: integer("opened_at").notNull(),
});

export const paddleEvents = sqliteTable("paddle_events", {
  eventId: text("event_id").primaryKey(),
  processedAt: integer("processed_at").notNull(),
});

// The newest state Paddle reported for each subscription to the hosted plan. The workspace's plan follows from these.
export const paddleSubscriptions = sqliteTable("paddle_subscriptions", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  customerId: text("customer_id"),
  status: text("status").notNull(),
  occurredAt: integer("occurred_at").notNull(), // Paddle's time for that state, in microseconds.
});

export const notifications = sqliteTable("notifications", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  userId: text("user_id").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  href: text("href").notNull(),
  readAt: integer("read_at"),
  createdAt: integer("created_at").notNull(),
});

export const activity = sqliteTable("activity", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  workItemId: text("work_item_id").notNull(),
  actorName: text("actor_name").notNull(),
  kind: text("kind").notNull(),
  body: text("body").notNull(),
  createdAt: integer("created_at").notNull(),
});

// One row per agent session, and one per subagent that claims its own task.
export const agentRuns = sqliteTable("agent_runs", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  repoId: text("project_id"), // null when no repo matches the folder
  agent: text("agent").notNull(),
  agentSessionId: text("agent_session_id").notNull(), // the agent's own id for its session
  agentId: text("agent_id").notNull().default(""), // empty for the main session
  machine: text("machine"),
  folderHash: text("folder_hash"),
  workItemId: text("work_item_id"),
  sessionId: text("session_id"), // the claim
  claims: text("claims"), // JSON list of Claim in lib/facts.ts, oldest first
  commitsSeen: text("commits_seen"), // JSON {commit id: when a state first had it, on the computer's clock}
  state: text("state"), // JSON
  stateAt: integer("state_at"),
  clockOffset: integer("clock_offset"), // our clock minus the computer's, from the least delayed report
  statusCheckAt: integer("status_check_at"),
  stopped: text("stopped", { enum: ["limit", "error", "ended"] }),
  endedAt: integer("ended_at"), // on the computer's clock
  resumedAt: integer("resumed_at"), // when the session last started again, on the computer's clock
  ends: text("ends"), // on the main run: JSON {agent id: its last end}, because a subagent's can arrive before its claim. Also where its folders are: see placeOf in lib/runs.ts
  scriptVersion: text("script_version").notNull(),
  startedAt: integer("started_at").notNull(),
  lastSeenAt: integer("last_seen_at").notNull(),
});

// One row per check a run reported. The fields after toolUseId are CheckRow in lib/proof.ts.
export const runChecks = sqliteTable("run_checks", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull(),
  agentId: text("agent_id").notNull().default(""), // who reported it, also when it counts for the main run
  workspaceId: text("workspace_id").notNull(),
  workItemId: text("work_item_id"),
  toolUseId: text("tool_use_id").notNull(),
  checkId: text("check_id").notNull(),
  shown: text("shown").notNull(),
  core: text("core").notNull(),
  subdir: text("subdir").notNull(),
  kind: text("kind").notNull(),
  full: integer("full", { mode: "boolean" }).notNull(),
  whole: integer("whole", { mode: "boolean" }).notNull(),
  result: text("result", { enum: ["passed", "failed", "unknown"] }).notNull(),
  why: text("why", { enum: ["piped", "hidden", "background", "changed", "elsewhere"] }),
  contentId: text("content_id"),
  listed: text("listed"),
  ranAt: integer("ran_at").notNull(),
});
