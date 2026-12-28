// What a connected agent may do. The person chooses it when they connect the agent, and it is kept on the connection
// (api_tokens.access), so the agent can't change it.
import type { MCP_TOOLS } from "@relay/shared";

type Connection = { access: string | null };

/** The only tools a read-only connection can call. A tool that isn't here is refused, so a new one starts refused. */
const READ_TOOLS: readonly (typeof MCP_TOOLS)[number][] = [
  "open_project",
  "get_workspace_brief",
  "get_now",
  "list_projects",
  "list_teams",
  "list_work",
  "get_work",
  "search_notes",
  "list_topics",
  "read_topic",
];

export const READ_ONLY_REFUSAL = "This connection is read-only. Ask the person to connect with full access if you need to change something.";

/** Connections made before there was a choice have no value and keep full access. Any other value only reads. */
export function isReadOnly(connection: Connection): boolean {
  return connection.access !== null;
}

export function mayCall(connection: Connection, tool: string): boolean {
  return !isReadOnly(connection) || (READ_TOOLS as readonly string[]).includes(tool);
}
