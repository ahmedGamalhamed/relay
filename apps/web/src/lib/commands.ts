/** The commands people run to connect an agent, for the site's own address. */
export function connectCommands(mcpUrl: string, token = "rly_...") {
  return {
    claude: `claude mcp add --scope user --transport http relay ${mcpUrl} --header "Authorization: Bearer ${token}"`,
    codex: `[mcp_servers.relay]\nurl = "${mcpUrl}"\nhttp_headers = { Authorization = "Bearer ${token}" }`,
    bridge: `RELAY_TOKEN=${token} RELAY_MCP_URL=${mcpUrl} pnpm run mcp-stdio`,
    hook: `git config --global relay.url ${new URL(mcpUrl).origin}\ngit config --global relay.token ${token}\nnode <path-to-the-cloned-repository>/packages/git-hook/src/relay-hook.mjs install`,
  };
}

/**
 * Connecting by signing in (OAuth, see lib/oauth.ts): no token in the command. The agent opens a browser page where the
 * person approves it, and it renews its own access from then on.
 */
export function signInCommands(mcpUrl: string) {
  return {
    claude: `claude mcp add --scope user --transport http relay ${mcpUrl}`,
    codex: `[mcp_servers.relay]\nurl = "${mcpUrl}"`,
    codexLogin: "codex mcp login relay",
  };
}

/**
 * Claude Code asks before it uses a server's tools until the person's own settings allow them, and the server can't
 * change that. This goes in ~/.claude/settings.json. The name in the rule is the one the commands above give the server.
 */
export const ALLOW_IN_CLAUDE_CODE = JSON.stringify({ permissions: { allow: ["mcp__relay__*"] } }, null, 2);

/**
 * The one message a person pastes into their agent. The agent installs Versolle for every repo on the computer,
 * then sets up the repo it is in right away. A newly added MCP server only loads in the next session, so this
 * session calls the server over plain HTTP: the same JSON-RPC the tools use.
 */
export function connectPrompts(mcpUrl: string, token: string) {
  const commands = connectCommands(mcpUrl, token);
  const body = (agent: string) =>
    JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: agent } } },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "open_project", arguments: { repoUrl: "<git remote get-url origin>", folder: "<this folder's name>", agent, machine: "<this computer's hostname>" } },
      },
    ]);
  const prompt = (agent: string, install: string) =>
    [
      `Connect this computer to Versolle, the shared memory and task tracker for my coding agents, and set up this repo's project in it. Do every step yourself; I won't do anything by hand.`,
      ``,
      `1. Install it for every repo on this computer. ${install}`,
      ``,
      `2. Set up this repo's project now. The new tools only load in your next session, so send one HTTP POST to ${mcpUrl} with the headers "Authorization: Bearer ${token}" and "Content-Type: application/json", and this body with the <...> values filled in:`,
      body(agent),
      `If this repo has no git remote, leave out repoUrl and add "create": true to the arguments. If this folder isn't a git repo at all, skip steps 2 and 3: the project is created the first time you work in a repo.`,
      ``,
      `3. Follow the reply. If it says the project is new, call write_context the same way (method "tools/call", name "write_context", with the id it gives) to replace the context page with what you learn from the README and the stack.`,
      ``,
      `Then tell me the project's name. From the next session on, every repo on this computer uses Versolle on its own.`,
    ].join("\n");
  return {
    claude: prompt("Claude Code", `Run:\n${commands.claude}`),
    codex: prompt("Codex", `Add this block to ~/.codex/config.toml (create the file if it doesn't exist, and replace any [mcp_servers.relay] block already there):\n${commands.codex}`),
  };
}
