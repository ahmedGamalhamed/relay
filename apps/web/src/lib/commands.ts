/** What a computer needs for the plugin. */
export const pluginNeeds = "Node.js 18 or later and Claude Code 2.1.139 or later";

/** The full test runs the plugin recognizes without a list, for the docs. Compared with checks.mjs in site.test.mts. */
export const testScripts = ["pnpm", "npm", "yarn", "bun"];
export const testCommands = ["vitest", "jest", "pytest", "rspec", "phpunit", "go test ./...", "cargo test", "dotnet test", "mvn test", "gradle test", "make test"];

/** The commands people run to connect an agent, for the site's own address. */
export function connectCommands(mcpUrl: string, token = "rly_...") {
  const { origin } = new URL(mcpUrl);
  return {
    // The Claude Code plugin, from this repo's marketplace file. `claude` is the connection without it. The plugin has no
    // address of its own, so that a token never goes to another Versolle than the one that made it.
    claudePlugin: `claude plugin marketplace add ahmedGamalhamed/relay\nclaude plugin install versolle@versolle --config url=${origin} --config token=${token}`,
    updatePlugin: "claude plugin marketplace update versolle\nclaude plugin update versolle@versolle",
    // Turns the plugin off in the repo it is run in, for this person only.
    turnOffHere: "claude plugin disable versolle@versolle --scope local",
    // Takes away the server that the plugin replaces.
    removeOld: "claude mcp remove --scope user relay",
    claude: `claude mcp add --scope user --transport http relay ${mcpUrl} --header "Authorization: Bearer ${token}"`,
    codex: `[mcp_servers.relay]\nurl = "${mcpUrl}"\nhttp_headers = { Authorization = "Bearer ${token}" }`,
    bridge: `RELAY_TOKEN=${token} RELAY_MCP_URL=${mcpUrl} pnpm run mcp-stdio`,
    hook: `git config --global relay.url ${origin}\ngit config --global relay.token ${token}\nnode <path-to-the-cloned-repository>/packages/git-hook/src/relay-hook.mjs install`,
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
 * change that. This goes in ~/.claude/settings.json. The first rule is for the plugin, which names its tools after itself,
 * and the second for the server that `claude mcp add` makes. A rule for tools that aren't there does nothing.
 */
export const ALLOW_IN_CLAUDE_CODE = JSON.stringify({ permissions: { allow: ["mcp__plugin_versolle_relay__*", "mcp__relay__*"] } }, null, 2);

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
  const prompt = (agent: string, install: string, closing = `From the next session on, every repo on this computer uses Versolle on its own.`) =>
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
      `Then tell me the project's name. ${closing}`,
    ].join("\n");
  const plugin = [
    `Use the Versolle plugin for Claude Code. With it, my next session, on any computer, picks up where this one stopped, even after a crash or a usage limit, and finished work shows whether my checks passed on the code as it was when it was marked built.`,
    `a. Run: node --version and claude --version`,
    `The plugin needs ${pluginNeeds}. If either is missing or older, go to e.`,
    `b. Run these two commands, one after the other:`,
    commands.claudePlugin,
    `c. Only if both commands worked, remove the server I may have added before, so that Claude Code uses the plugin's connection:`,
    commands.removeOld,
    `If it says there is no such server, that's fine.`,
    `d. Also only if both worked: look in ~/.claude/settings.json, .claude/settings.json and .claude/settings.local.json for permission rules that start with mcp__relay. The tools have new names, so those rules no longer match. Don't edit them. Tell me each rule, its file, and what to change it to: mcp__plugin_versolle_relay in place of mcp__relay (mcp__relay__get_work becomes mcp__plugin_versolle_relay__get_work). Then go to step 2.`,
    `e. Only if Node.js or Claude Code is missing or too old, or a command in b failed. If claude plugin list shows versolle@versolle, the plugin is already installed: leave it, don't run the command below, and tell me what failed. Otherwise run this instead:`,
    commands.claude,
    `If it says relay already exists, run "${commands.removeOld}" and then the command again. If it works, tell me why the plugin isn't installed, and that I'm connected without automatic handoffs or proof of passed checks. If Claude Code was too old, add that updating Claude Code and pasting this prompt again gives me the plugin. If that command fails too, tell me that this computer isn't connected, and why.`,
  ].join("\n");
  return {
    claude: prompt(
      "Claude Code",
      plugin,
      `Only if b or e worked, also tell me that from the next session on, every repo that has a project in Versolle starts with its brief, and that I can ask you to add any other repo. Only if b worked, also tell me how to get fixes and improvements without reinstalling: type /plugin in Claude Code, open the Marketplaces tab, choose versolle and turn on auto-update.`,
    ),
    codex: prompt("Codex", `Add this block to ~/.codex/config.toml (create the file if it doesn't exist, and replace any [mcp_servers.relay] block already there):\n${commands.codex}`),
  };
}
