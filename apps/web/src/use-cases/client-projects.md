Client work means coming back to a repo you haven't opened in weeks. You remember roughly where you were. Your agent remembers nothing useful: which branch the client signed off, why you didn't upgrade that library, what they asked for in the last call. So the first half hour goes on explaining, and it's hard to bill.

Versolle keeps that for each repo. When your agent opens the repo, it gets the client's rules, your notes, the open tasks and the last handoff in its first call.

## What each client's repo keeps in Versolle

- **Rules for that client.** "Never push to main, they deploy from it." "Use British spelling." They apply only in that repo. Your own habits, such as running the tests before every commit, are workspace rules that apply everywhere.
- **Notes.** Facts the code doesn't show: "The test shop's password expires monthly, ask Dana." The agent saves them as it learns them.
- **Tasks.** What the client asked for, what's in progress, and what's blocked waiting for them.
- **The last handoff.** What was done, what's left and the next action, as of the moment you stopped.

Versolle knows the repo by its git address, so there's nothing to select. Open a different client's repo, and the agent gets that client's rules, notes and tasks.

## Coming back after three weeks

1. You open the repo and type "carry on with the import".
2. The agent opens the repo in Versolle and reads the handoff from three weeks ago: "CSV import works up to 5,000 rows. Client wants an error report by email. Next: add the email after the import job."
3. It claims the task and starts on the email, following that client's rules.

You didn't look for an old chat. Claude Code would have [deleted it after 30 days](/guides/claude-code-search-history) anyway.

The board also answers the client's Friday question. Everything under Built and Released since last week is your status update, and everything under Blocked is what you need from them. When you mention one of those tickets, use its number, such as ENG-42. Your agent finds it by the same number.

## Across accounts and computers

Some clients give you a seat on their Claude or ChatGPT plan. Versolle isn't tied to an agent's account, so the same rules, tasks and handoff open from your own login, the client's seat, your laptop or your desktop. Connect each one once ([docs](/docs)). To keep the agent accounts themselves apart, see [Claude Code with a work and a personal account](/guides/claude-code-multiple-accounts).

## Keeping clients apart

This matters, so here is exactly what Versolle does and doesn't do:

- **An agent is given one repo at a time.** In client A's repo, it gets client A's rules, notes and tasks, plus your workspace-wide ones. Don't put client details in workspace-wide rules or notes.
- **A connected agent could ask for another repo.** Access covers your whole workspace, and can't yet be limited to one repo.
- **Don't invite a client to a workspace that holds other clients.** Everyone in it can see every repo and every team. A separate team gives a client their own board, but hides nothing.
- **From a repo you haven't added, the Claude Code plugin reports only that a session started:** the repo's address, your computer's name and a few technical ids. In a session with a repo you added, it reports the branch, commit titles, file names and check results. These reports never contain code.
- **Claude can add a repo too,** by opening it in Versolle. To keep Claude Code from doing that, [turn the plugin off there](/docs#plugin-off). If you also connected Claude Code without the plugin, [turn that connection off there too](/docs#plugin-off). Codex and other agents you connected can still add it, so don't use them in that repo while they're connected to Versolle.
- **Start a new Claude Code session for each client.** Once a session has a repo in Versolle, the plugin also reports from other repos that session works in.
- **If a contract says project data must stay on systems you control,** [host Versolle yourself](/use-cases/self-hosted), or leave that client out.

## What it costs

Working alone is free on the hosted workspace, for as many repos as you open. You pay only if you bring in teammates: $19 a month or $199 a year for the whole workspace. [See pricing](/pricing).

## Questions

### Do I need a separate workspace for each client?

No. Each repo has its own rules, notes and tasks. Your account has one workspace of its own, so keep client details in the client's repo.

### Can I use it without the client knowing or installing anything?

There's nothing to install in their repo. The optional git hook lives in your local `.git` folder and isn't committed. Versolle does store notes and handoffs about the project, and with the Claude Code plugin also commit titles, file names and check results, so check your contract if it covers where project information may be kept.

### What if the client has several repos?

Add each one. Put what they share, such as the client's naming rules, in each repo's rules. To see all of that client's tickets on one board, [add a team](/docs#teams) for the client, send each repo's new tickets there, and move the tickets you already have. Those stay in their old team until you do.
