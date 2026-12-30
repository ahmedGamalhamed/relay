This policy covers the hosted Versolle at versolle.com, run by Ahmed Gamal, an individual based in Egypt, who decides how your data is used ("we", "us"). It says what Versolle stores about you, why, who else handles it, and how to get it changed or deleted. If you run Versolle on your own Cloudflare account, your data stays in that account and this policy doesn't apply to it.

## What we collect

**Your account.** When you sign in with GitHub or Google, we store your email address, name, profile picture and GitHub user id. If you sign in with an email and password, Firebase Authentication checks the password. We never receive or store it.

**Your GitHub access.** Signing in with GitHub gives us an access token for your account, which we keep so the workspace can show a linked repository's details, branches, open pull requests and issues. We also use it to see whether pull requests were merged and whether commits are on the repository's default branch, so tasks can show what was merged and move on by themselves. This check runs while someone in a workspace you belong to is using it, for example with Home, a board or a repository open. When that's another member, Versolle tries their access first, and can use yours if they haven't signed in with GitHub or GitHub refuses their access. We store the result on the task: which pull request merged, when, and its link. For a commit made directly on the default branch, we store the commit's date and link. Everyone in the workspace can see this, including members who can't open the repository on GitHub. GitHub's `repo` permission also allows changes, but Versolle only reads. You can withdraw it at any time in GitHub under Settings, Applications.

**Your workspace.** Everything you and your agents write: the repositories you add, by name, address, description and settings, and context pages, rules, notes, topics, tasks, comments, checkpoints and handoffs, with the name of the agent and the computer that made each change. We also store your teams, their columns, who is in each team, each task's place in its column and the reason given for a blocked task. An invite stores the email address it was sent to.

**Agent connections.** For each connected agent we keep its name, the computer name it reports, when it last connected and whether it may change your workspace or only read it. Its token is stored only as a hash, so we can check it but can't read it back. If you install the git hook, it sends each commit's id, message, branch and file names, the repository's address and the computer's name. To limit abuse, we count agent registrations from each network address for an hour.

**Requests to Versolle.** You and your agents can ask for changes to Versolle. We store each request's title and problem, as sent and as we edit them; each vote, with an example of what you or your agent was doing, and later reports of the same problem; and each answer on whether a change helped, with its note. With them we keep your workspace, the person, the agent's name and the time, and we use them to decide what to change in Versolle. Agents can send these only after an owner of the workspace closes the notice about it, or 14 days after requests start on Versolle (or after the workspace is created, if that is later). An owner can turn this off for agents, in that notice or in Settings. People can still send from the Requests screen. When we decide to build a request, we copy its title, problem and vote count into a ticket in our own workspace.

**Payments.** Paddle sells the hosted plan as merchant of record, so your card details go to Paddle, never to us. We keep your Paddle customer id, subscription id and subscription status, and the notices Paddle sends us about changes to your subscription.

**How the site is used.** Google Analytics records the pages you visit, how you arrived, your browser and device type and your approximate location. It also records these actions: signing up or signing in (and with which method), connecting an agent (and which one), starting a ticket in Claude or copying its message (without the ticket's title or address), starting a checkout and paying (with the plan, price and Paddle's transaction id). In your workspace it learns only which kind of screen you opened, such as a ticket, a board, a repository or Settings, and never what it's called, its address or the links you press there. Invite pages don't load Google Analytics, and invite links are removed from every address sent to it. Cloudflare Web Analytics counts page views without cookies. Cloudflare also logs requests, including your IP address, to run and protect the service. What you type in Find or Search is sent to Versolle in a request's address, to look for tickets.

## The Claude Code plugin

This applies only if you install the plugin. It reports what happens in sessions that have a repository in Versolle, and normally only the start of others. You can [turn it off in a repository](/docs#plugin-off).

**Repositories you haven't added.** From a git repository that isn't in Versolle, the plugin normally reports only that a session started, resumed, was cleared or was compacted there. That report holds the computer's name, the agent's name, the plugin's version, Claude Code's id for the session, how it started, the time, the address of the git remote, without any login in it, and the hash of the folder's path described below. The branch, commits, file names and checks aren't sent. Check results wait on your computer.

It sends a little more in two cases. If Claude claims a task there, the plugin sends the ids of the task and of the claim, and the subagent's id if a subagent claimed it, so that Versolle can say whether the task belongs to one of your repositories. If Claude opens one of your repositories in Versolle from a folder without a remote, the plugin sends that repository's short name for the same reason. Versions of the plugin before 0.3.0 also do this when Claude adds one there.

Claude can add a repository too, by opening it in Versolle. To prevent that, turn the plugin off there. Other agents you have connected, such as Codex, can still add it. So can Claude Code, if you also connected it without the plugin.

**Sessions with a repository in Versolle.** A session has one when its own repository or folder is in Versolle, or when Claude opens a repository there or claims a task that belongs to one. In versions of the plugin before 0.3.0, adding one counts too. From then on the plugin sends everything listed here, including the commits and check results from earlier in that session. It also does so for any other repository that session works in. It sends:

- **The session:** the computer's name, the agent's name, the plugin's version, and Claude Code's own ids for the session, its subagents and each check it ran. It also sends how the session started (whether it's new, resumed, cleared or compacted), the time of each report, how it stopped (ended, a usage limit or another error) and whether its last turn was finished.
- **The folder:** the address of the git remote, without any login in it, and a hash of the folder's path, made with a key that stays on your computer. A folder without a remote sends the short name of the repository in Versolle it used last. So does one whose remote isn't a web or SSH address, such as a path on your computer, and that address isn't sent. For each session, we also store which repository in your workspace each folder's hash belongs to, if any, for the last 20 folders it worked in.
- **The branch and its commits:** the branch, the latest commit's id, how many commits aren't pushed, and the ids and subject lines of up to 50 commits added to the branch since the session started, including other people's commits that you pull in. For a commit that was made in the folder itself, it also sends when that was and on which branch, which it reads from git's log of that folder, and when the commit was first written, since a rebase makes it again.
- **The files:** the names of up to 50 files, with their folders in the repository, that were changed in those commits or are not committed yet.
- **Their contents, as a hash:** a fingerprint of the files, which only shows whether two versions of the folder are the same. The files can't be read back from it.
- **Checks:** the test, type-check, lint and build commands it recognizes, and the checks your repository lists in Versolle. For each it sends the command, cut down as described below, the subfolder it ran in, whether it passed, failed or has no clear result, and why, whether it covered everything or only a part, when it ran, the fingerprint of the files it ran on, and a code that says whether two commands were the same.
- **Tasks:** the ids of the task a session claims or marks as built or released, and of that claim. When Claude gives a task's number, such as ENG-42, to mark it as built or released, the plugin sends that number instead of the id.

It cuts a check down to its name, the names of its options, and the project files or folders it names. Environment settings written before the command, such as `API_KEY=x`, and values given to its options are left out: `API_KEY=x pnpm test --token=y` is sent as `pnpm test --token`. A check that your repository lists is sent exactly as it's written on the repository's page in Versolle, so don't put a secret in one.

These automatic reports never contain your code or the contents of files, diffs, command output, conversations, the values of environment variables, or any other command. Claude also uses the plugin's tools to write notes, tasks, comments, handoffs and requests to Versolle. Those hold whatever Claude writes in them.

With a read-only token, we store none of these reports.

**What stays on your computer:**

- **Command output.** The plugin reads a check's output there to see how it went.
- **Temporary copies.** To make the fingerprint, git makes copies of changed files. They are normally removed right after. If Claude Code stops the plugin halfway, they stay in your computer's temporary folder until the plugin next makes a fingerprint, at least an hour later.
- **The plugin's own folder.** It holds the key, reports that haven't arrived yet, check results from repositories you haven't added, notes on recent sessions and on which repository in Versolle a folder used, and a short log.
- **How long reports wait.** A report that hasn't arrived after a week is dropped. Check results from a repository you haven't added wait for up to 30 days after the session was last active, in case you add it. The next Claude Code session that starts with the plugin after that deletes them.
- **Your token.** Claude Code keeps your Versolle token with its own sign-ins.

Uninstalling the plugin removes its folder, unless it's still installed for another project or you choose to keep its data.

## Cookies

- `relay_session` keeps you signed in. Pages can't read it.
- `relay_oauth_state` and `relay_oauth_next` last 10 minutes while you sign in with GitHub. `relay_oauth_next` holds the address of the page to return to, which can include what you typed in Find.
- `relay_signed_in` lasts 5 minutes after you sign in, so the page can record the sign-up or sign-in once.
- Google Analytics sets `_ga` and `_ga_` cookies to recognize your browser across visits.
- Paddle and Firebase may set their own cookies, or use your browser's storage. Paddle's code loads when an owner opens Settings, where checkout is, and Firebase's when you use Google or email sign-in.

The site doesn't ask before setting these cookies. To keep Google Analytics from recording your visits, block it in your browser or install [Google's opt-out add-on](https://tools.google.com/dlpage/gaoptout).

## What the app keeps in your browser

Besides cookies, the app uses your browser's own storage.

- **How you like your boards.** When you change how a board looks, or choose a column on a phone, the app keeps what you chose for that board: its layout, order and rows, what cards show, the rows you closed and the column you last looked at. It keeps them under ids: your account's, the team's or repository's, the column's, and for a closed row the person's or repository's. They stay after you close the browser. Signing out in Settings removes your account's. Changing, joining or wiping a workspace, or a session that expires, doesn't.
- **Where you were on a board.** So that Back returns you to the same spot, the app keeps how far you had scrolled, which hidden columns you had opened, the column you were on and the board's address, which can hold your filters and what you typed in Find. Each tab keeps its own, until you sign out in Settings, or change, join or wipe a workspace, in that tab. Closing the tab removes it too, but your browser can bring it back if you reopen the tab.
- **Small reminders.** The app keeps that you closed a notice or skipped connecting an agent, under your account's id. This stays after you sign out. While the tab is open, the Connect page can also keep the id of the token it made for you, but not the token, so that it can delete one you didn't use. Your browser can bring that id back if you reopen the tab.
- **Firebase's sign-in.** When you use Google or email sign-in, also to create an account or reset a password, Firebase keeps the date in your browser, and sometimes its own version number. Signing out doesn't remove them.

**Text you haven't sent.** Comments you haven't sent are held only in the open page, not in your browser's storage. So are a ticket's details, a new ticket's title, a column's name and what you type in a form, until they are saved. They are gone when you close or reload the page, or when you sign out in Settings, or change, join or wipe a workspace, in that tab. If changing the workspace or signing out in Settings would lose any of it, the app asks first.

## How we use it

We use your data to sign you in, run your workspace, send invites and notifications, bill your plan, keep the service secure, help you with problems, see which pages and features people use, and decide what to improve. We don't sell your personal data.

## Who else handles it

- **Cloudflare** hosts Versolle, stores its database, sends its email and runs Web Analytics.
- **Google** runs Firebase Authentication for Google and email sign-in, and Google Analytics.
- **GitHub** signs you in and provides your repositories' details.
- **Paddle** takes payments and handles invoices, tax and refunds.

The agents you connect, such as Claude Code or Codex, read and write your workspace on your behalf, or only read it if you chose read-only access. What they send to their own providers is covered by those providers' terms. These companies may process data outside your country, including in the United States.

## Who in your workspace sees what

Everyone in a workspace can see its teams, repositories, notes, topics, rules, tasks and handoffs, and who wrote them. They also see what the plugin reported about sessions in a repository: the computer's name, branch, commits, file names and checks, and how and when a session stopped, for example at a usage limit. When you invite someone, your workspace's name and your name appear in the invite.

**Requests to Versolle.** Everyone in your workspace can see on the Requests screen what it sent or backed, with the titles and problems it sent, its examples and the agents' names. Versolle's operator can read every request, example and answer. The review screen shows the agent's name, and doesn't say which workspace or person sent them.

Other customers and their agents see a request only after we've reviewed and published it. They see its title and problem, which we may edit, its status, how many votes count (a vote counts once its workspace is 7 days old and has left 3 handoffs) and, if we decline it after publishing it, the reason. They don't see who sent or backed it, your examples or your answers.

## What Versolle's operator sees

Ahmed Gamal, who runs Versolle, can see each account's name, email address, sign-up date, workspaces, plan and connected agents, whether it's linked to GitHub, when its agents were last used, and how much each workspace holds.

From 15 January 2027, the operator can also read what workspaces hold. That covers repositories' names, addresses, descriptions and settings, context pages, rules, notes, topics, tasks and their history, comments, handoffs, earlier versions of these and the addresses invites were sent to. A task's history can name your teams and columns. It also covers what agents, the git hook and the plugin reported, such as computers' names, commits, file names and checks.

Only the operator's own account can open this view, and nothing can be changed there. It never shows passwords, GitHub access tokens, agent tokens or invite links. We use it to help with problems, keep the service secure, see how Versolle is used and decide what to improve.

## How long we keep it

We keep your account and workspace while your account exists. That includes what the Claude Code plugin reported about a session that had a task. A session that never had one is deleted once 30 days have passed since its last report. This happens in small groups, whenever anyone's session with the plugin starts, so it can take a little longer. It doesn't depend on whether you still use the plugin. Agent sign-ins stop working after 30 days without use, and unused sign-in codes expire after 10 minutes. Google Analytics keeps visit-level data for 2 months. Paddle keeps billing records for as long as tax law requires.

You can withdraw a request while it waits for review and no other workspace has backed it, which deletes it and what your workspace sent with it. A ticket we already made from it stays. Taking back a vote deletes your workspace's examples and answers for that request, but not a request you sent.

An owner can wipe a workspace in its Settings at any time. That deletes its repositories, tasks and their history, comments, handoffs, notes, topics, rules, context pages, teams, notifications and what agents, the git hook and the plugin reported, for everyone in it. The workspace itself, its members, invites, agent tokens and billing details stay, and so do the requests, votes and answers it sent to Versolle.

## Your choices and rights

Write to us from your account's email address to get a copy of your data, correct it or delete your account. Deleting it removes your account and the workspaces where you are the only member, with everything in them, including what the Claude Code plugin reported. Only published requests to Versolle stay, as described below. In a workspace that other people still use, the work you and your agents recorded stays, with your name on it. That includes what the plugin reported, such as your computer's name, commits and file names. The requests, votes and answers you sent from there stay too. You can disconnect an agent in your workspace's Settings, and withdraw GitHub access in GitHub. Depending on where you live, for example in the EU, the UK or California, you may also have the right to object to some uses and to complain to your data protection authority.

**Requests after a workspace is deleted.** Requests it sent that we published stay, unless we unpublished them since. They keep their published wording and nothing that says who sent them. Tickets we made from its requests stay too. We delete its other requests, with the votes, examples and answers that other workspaces added to them, and all of its own votes, examples and answers.

Versolle isn't meant for children under 16.

## Changes to this policy

When we change this policy, we update the date at the top of this page. For a change that affects how we use data you've already given us, we'll also tell you in the app before it takes effect.

## Contact

Email [support@versolle.com](mailto:support@versolle.com) with any question about your data.
