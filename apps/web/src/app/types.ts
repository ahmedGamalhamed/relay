import type { WorkStatus } from "@relay/shared";
import type { BoardColumn } from "../lib/board-columns";
import type { Facts } from "../lib/facts";
import type { Proof } from "../lib/proof";

export type Repo = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  repoUrl: string | null;
  /** Whether a merge releases the ticket. Null until someone answers. */
  mergeReleases: "yes" | "no" | null;
  mergesProblem: "no_access" | null;
  requiredChecks: string[];
  requireProof: boolean;
  /** Where its new tickets go. Null for the first team, and not in an old Worker's reply. */
  teamId?: string | null;
};

export type Team = {
  id: string;
  name: string;
  key: string;
  triage: boolean;
  position: number;
  /** Whether this person is in it. */
  mine: boolean;
  /** Tickets in Triage. Counted only for the teams in the sidebar. */
  inTriage: number;
};

/** A column of a team's board. Its status is what agents and merges go by. */
export type Column = { id: string; teamId: string; name: string; status: WorkStatus; position: number; hidden: boolean };

export type Handoff = {
  id: string;
  summary: string;
  nextAction: string;
  resumeInstructions: string;
  done: string[];
  remaining: string[];
  filesTouched: string[];
  decisions: string[];
  blockers: string[];
  gitBranch: string | null;
  gitCommit: string | null;
  agent: string | null;
  machine: string | null;
  createdAt: number;
  automatic: number; // 1 when it was written from the facts alone
  facts?: Facts | null; // not in lists
};

export type Session = {
  id: string;
  workItemId: string | null;
  actorName: string;
  actorType: string;
  machine: string | null;
  accountHint: string | null;
  status: string;
  startedAt: number;
};

/** An old Worker's ticket has no number until the next start. */
export type WorkLink = { id: string; number: string | null; title: string };

export type WorkItem = {
  id: string;
  number: string | null;
  repoId: string | null;
  /** Neither is in an old Worker's reply. */
  teamId?: string | null;
  columnId?: string | null;
  type: string;
  title: string;
  body: string;
  status: string;
  priority: string | null;
  severity: string | null;
  assigneeId: string | null;
  updatedAt: number;
  proof?: string | null; // JSON for readProof, only the verdict in lists.
  builtBy: string | null; // a person. Null when an agent marked it built.
  mergedAt: number | null;
  /** Null when the work reached main without a pull request. */
  mergedPr: number | null;
  mergedUrl: string | null;
  latestHandoff?: Handoff | null;
  lastSession?: Session | null;
  /** The ticket this one was filed from, when it's a follow-up. */
  follows?: WorkLink | null;
};

export type HomeData = {
  repos: Repo[];
  needsYou: WorkItem[];
  active: WorkItem[];
  next: WorkItem[];
  inbox: WorkItem[];
  inFlight: (Session & { workItem: { number: string | null; title: string; status: string } | null })[];
  /** Only counted, here and by the id of the repo and of the team. Not in an old Worker's reply, which a new page can get during a deploy. */
  backlog?: number;
  backlogByRepo?: Record<string, number>;
  backlogByTeam?: Record<string, number>;
};

export type Page = { id: string; title: string; body: string; enforcement?: string | null };
export type Comment = { id: string; authorName: string; body: string; createdAt: number };
export type Activity = { id: string; actorName: string; kind: string; body: string; createdAt: number };

export type WorkData = {
  item: WorkItem;
  checks: Proof["checks"]; // while it has no verdict
  repo: Repo | null;
  followUps: (WorkLink & { status: string })[];
  comments: Comment[];
  handoffs: Handoff[];
  latestHandoff: Handoff | null;
  lastSession: Session | null;
  activity: Activity[];
  brief: { rules: Page[] };
};

/** An agent's session that never claimed a task. */
export type Untracked = {
  id: string;
  agent: string;
  machine: string | null;
  lastSeenAt: number;
  stopped: Facts["stopped"];
  branch: string | null;
  commits: number;
  uncommitted: number;
  unpushed: number | null;
  shared: boolean;
  checks: Proof["checks"];
};
type ClosedCount = { status: string; columnId: string | null; many: number };
/**
 * `items` has every open ticket, and the latest of the released and of the dropped ones. `closed` counts all of those, and
 * `closedByColumn` the same by the column that is stored. An old Worker sends neither.
 */
export type RepoData = { repo: Repo; items: WorkItem[]; closed?: { released: number; dropped: number }; closedByColumn?: ClosedCount[]; untracked: Untracked[] };

export type TeamData = { team: Omit<Team, "mine" | "inTriage">; columns: Column[]; items: WorkItem[]; closed: { released: number; dropped: number }; closedByColumn: ClosedCount[] };
/** What the pages of a repo and a team get with `?items=0`: all but the tickets, which come from /api/board. */
type Tickets = "items" | "closed" | "closedByColumn";
export type RepoAround = Omit<RepoData, Tickets>;
export type TeamAround = Omit<TeamData, Tickets>;
export type TriageData = Pick<TeamData, "team" | "items">;

/** The one line on a card about its state: the first of these that applies. */
export type CardState =
  | { kind: "blocked"; reason: string | null; claimed?: true } // claimed: an agent's claim is still open, for the filter
  | { kind: "agent"; agent: string; since: number } // the open claim of an agent on an open ticket. It may have stopped without a word
  | { kind: "proof"; verdict: Proof["verdict"]; pr: number | null }; // of a built or released ticket. No pr: not merged, or not by one

/** A ticket as a board shows it. */
export type Card = {
  id: string;
  /** An old Worker's ticket has no number until the next start. */
  number: string | null;
  type: string;
  title: string;
  priority: string | null;
  status: WorkStatus;
  /** Always one of the board's columns. */
  columnId: string;
  /** Smaller is higher. It only means something on a board with a shared order. */
  place: number;
  assigneeId: string | null;
  repoId: string | null;
  createdAt: number;
  updatedAt: number;
  state: CardState | null;
};

/**
 * GET /api/board?team=ENG or ?repo=app. `cards` has every open ticket, by place, and then the latest 50 released and the
 * latest 50 dropped ones. `shared`: the columns are one team's and have an order. Otherwise they are the eight statuses.
 * It says whose it is, as another tab can change the workspace and the same address can then be another board.
 */
export type BoardData = { workspaceId: string; teamId?: string; repoId?: string; columns: BoardColumn[]; shared: boolean; cards: Card[] };
/**
 * GET /api/board/closed with the same page, the filters, `skip`, and which list: `column` with a shared order, else `status`.
 * 50 at a time, latest updated first. `total` counts all that match.
 */
export type ClosedData = { cards: Card[]; total: number };

export type GithubData =
  | { signInRequired: true }
  | {
      signInRequired?: false;
      repo: { fullName: string; description: string | null; defaultBranch: string };
      pulls: { number: number; title: string; url: string }[];
      issues: { number: number; title: string; url: string }[];
      branches: { name: string; url: string }[];
    };

export type Notification = { id: string; title: string; body: string; href: string; readAt: number | null; createdAt: number };
export type Invite = { id: string; email: string; url: string };
export type Token = { id: string; name: string; prefix: string; userId: string | null; access: string | null };

export type Me = {
  user: { id: string; name: string; email: string; role: string; githubLinked: boolean; admin: boolean };
  workspace: { id: string; name: string; plan: string; subscriptionStatus: string };
  repos: Repo[];
  teams: Team[];
  columns: Column[];
  members: { id: string; role: string; user: { id: string; name: string; email: string } | null }[];
  workspaces: { id: string; name: string; role: string }[];
  paddle: { enabled: boolean; clientToken: string | null; environment: "production" | "sandbox"; prices: { monthly: string | null; yearly: string | null } };
  billing: { hosted: boolean; paid: boolean; overdue: boolean };
  /** Null without a requests board. */
  requests: { reviewer: boolean; agentsMaySend: boolean; notice: boolean; waiting?: number } | null;
  unreadNotifications?: number;
  agentConnected: boolean;
};

export type NoteRow = {
  id: string;
  repoId: string | null;
  topicId: string | null;
  title: string;
  body: string;
  agent: string | null;
  machine: string | null;
  updatedBy: string | null;
  /** The person who wrote it. Null when an agent did. */
  createdBy: string | null;
  updatedAt: number;
  removedAt: number | null;
};

/** A subject every repo shares. Its lessons are the notes that carry its id. */
export type Topic = {
  id: string;
  name: string;
  description: string;
  guide: string;
  notes: number;
  agent: string | null;
  machine: string | null;
  updatedBy: string | null;
  /** The person who wrote it. Null when an agent did. */
  createdBy: string | null;
  updatedAt: number;
  removedAt: number | null;
};

export type Revision = {
  id: string;
  entityType: "note" | "context" | "rule" | "project" | "topic";
  entityId: string;
  action: "create" | "update" | "remove" | "restore";
  title: string | null;
  snapshot: Record<string, unknown> | null;
  reason: string | null;
  changedBy: string | null;
  machine: string | null;
  changedAt: number;
};
