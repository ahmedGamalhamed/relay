/** The commands people run to connect an agent, for the site's own address. */
export function connectCommands(mcpUrl: string, token = "rly_...") {
  return {
    claude: `claude mcp add --scope user --transport http relay ${mcpUrl} --header "Authorization: Bearer ${token}"`,
    codex: `[mcp_servers.relay]\nurl = "${mcpUrl}"\nhttp_headers = { Authorization = "Bearer ${token}" }`,
    bridge: `RELAY_TOKEN=${token} RELAY_MCP_URL=${mcpUrl} pnpm run mcp-stdio`,
    hook: `git config --global relay.url ${new URL(mcpUrl).origin}\ngit config --global relay.token ${token}\nnode <path-to-the-cloned-repository>/packages/git-hook/src/relay-hook.mjs install`,
  };
}
