/** The commands people run to connect an agent, for the site's own address. */
export function connectCommands(mcpUrl: string) {
  return {
    claude: `claude mcp add --transport http relay ${mcpUrl} --header "Authorization: Bearer rly_..."`,
    codex: `codex mcp add relay --url ${mcpUrl} --bearer-token-env-var RELAY_TOKEN`,
    bridge: `RELAY_TOKEN=rly_... RELAY_MCP_URL=${mcpUrl} pnpm run mcp-stdio`,
    hook: `git config --global relay.url ${new URL(mcpUrl).origin}\ngit config --global relay.token rly_...\nnode <path-to-the-cloned-repository>/packages/git-hook/src/relay-hook.mjs install`,
  };
}
