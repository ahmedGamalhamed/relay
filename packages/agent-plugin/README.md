# Versolle for Claude Code

Start every session where the last one stopped, on any computer, without explaining your project again. Versolle keeps your repo's rules, notes, tasks and latest handoff, and this plugin gives them to Claude when a session starts, even if the last one crashed or hit a usage limit.

It also shows whether finished work was really checked. When Claude marks a task built, Versolle says if your tests passed on the code as it was at that moment, so you don't have to take "done" on trust.

## What you can ask

- "Pick up the CSV import where the last session stopped."
- "What's open in this repo, and what needs me?"
- "Add a high-priority task for the login bug."
- "Save a note that the tests need Node 22."
- "Leave a handoff with what's done and what comes next."

## Set it up

You need Claude Code 2.1.139 or later, Node.js 18 or later, git, and a Versolle account.

1. Sign in at [versolle.com](https://versolle.com) and create a token in Settings.
2. Install the plugin. It asks for two things:
   - **Versolle address:** `https://versolle.com`, or your own address if you host Versolle yourself.
   - **Versolle token:** the one you just made. Claude Code keeps it with its own sign-ins.
3. Start a new session in a repo and ask Claude to track the work there. That adds the repo to Versolle, and later sessions in it start with everything saved so far.

Did you add Versolle to Claude Code before, without the plugin? Remove that connection with `claude mcp remove --scope user relay`, so the tools aren't there twice.

## What it runs

- **A script at Claude Code's hooks.** `src/versolle.mjs` runs with Node.js when a session starts, compacts or ends, when you send a message, when a turn or a subagent ends, around shell commands, and around a few of Versolle's own tools. It is plain JavaScript without dependencies. It never blocks a command, and never changes your files or Claude Code's settings.
- **Git, to read.** It asks git for the branch, commits, changed file names and the remote's address. To tell whether two versions of the code are the same, git makes temporary copies of changed files in your computer's temporary folder, and they are removed afterwards.
- **A background process.** Reports are sent by a separate Node.js process, so that you don't wait for them. It stops by itself within 40 seconds.
- **Text for Claude.** When a session starts in a repo that is in Versolle, the plugin adds that repo's rules, notes, open work and latest handoff to Claude's context. It also tells Claude if someone else has taken over its task. All of that was written by you, your teammates and your agents, and you can read and change it in Versolle.
- **Versolle's MCP server.** Claude uses its tools to read and write tasks, notes, rules, context and handoffs.

## What it sends

Everything goes to the Versolle address you entered and nowhere else.

- **From a repo you haven't added:** normally only that a session started, with the address of the git remote, your computer's name and a few technical ids.
- **Once a session has a repo in Versolle:** the branch, commit titles and ids, names of changed files, which checks ran (tests, type checks, lint and builds) and whether they passed, and when the session started and stopped. This includes other repos that the same session works in.
- **Never, in these reports:** your code, the contents of files, command output, conversations or the values of environment variables.
- **What Claude writes:** notes, tasks, comments and handoffs hold whatever Claude puts in them.

The [privacy policy](https://versolle.com/privacy#the-claude-code-plugin) lists every field and how long it is kept.

**Your control.** With a read-only token, Claude can look at your workspace but change nothing, and Versolle stores none of these reports. To keep one repo out, turn the plugin off there in `/plugin`. Uninstalling the plugin also removes the folder where it keeps reports that are waiting to be sent.

## If something doesn't work

- **No handoff or rules at the start:** the repo may not be in Versolle yet. Ask Claude to open it in Versolle.
- **The tools don't connect:** check in `/plugin` that the address has no `/mcp` at the end and that the token wasn't deleted in Versolle's Settings.
- **Behind a proxy:** the plugin doesn't use `HTTPS_PROXY`, so it can't reach Versolle there.
- **macOS, Linux, and Node.js 18 and 20:** not tested yet. Tell us if something goes wrong.

The [docs](https://versolle.com/docs) explain the rest. For help, email [support@versolle.com](mailto:support@versolle.com).

## License

AGPL-3.0-only. The source is on [GitHub](https://github.com/ahmedGamalhamed/relay/tree/main/packages/agent-plugin).
