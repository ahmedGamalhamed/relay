import type { ReactNode } from "react";
import { keysOnSelected } from "../../lib/board-keys";
import { pluginNeeds, testCommands, testScripts } from "../../lib/commands";
import { guidePath, guides } from "../../lib/guides";
import { repoUrl } from "../../lib/site";
import BoardKeys from "../ui/BoardKeys";
import SiteFrame, { selfHostUrl, shell } from "./SiteFrame";

const link = "text-fg underline decoration-faint underline-offset-4 transition-colors hover:decoration-fg";
const InlineCode = ({ children }: { children: string }) => <code className="rounded bg-raised px-1.5 py-0.5 font-mono text-[0.88em] text-fg">{children}</code>;

const Part = ({ title, children }: { title: string; children: ReactNode }) => <div className="space-y-3 pt-5"><h3 className="text-lg font-medium text-fg">{title}</h3>{children}</div>;
const List = ({ children }: { children: ReactNode }) => <ul className="list-disc space-y-2 pl-5 marker:text-faint">{children}</ul>;

// What a built task says, in the words the app uses.
const verdicts: [string, string][] = [
  ["Verified", "A full test run, or every check your repo lists in Versolle, passed on the code as it was when the agent marked the task built. For a task that a person marked built, that is the code as the agent last reported it. For one that a merge moved, it is the code of that pull request. No check's latest result was a failure."],
  ["Unverified", "Something is missing: no check ran, or one failed, ran on older code, covered only a part or has no clear result. The task's page says which, and the agent is told what to do about it."],
  ["No proof recorded", "On a card this is just No proof. No session with the plugin worked on the task. Work done in Codex says this, and so does every task from before you installed the plugin."],
];

// Guides that pick up where these steps stop, in the order a new user meets the problem.
const nextGuides = ["claude-code-and-codex", "claude-code-handoff", "claude-code-multiple-computers", "claude-code-usage-limit", "claude-code-multiple-agents", "recover-lost-claude-code-session"]
  .map((slug) => guides.find((guide) => guide.slug === slug))
  .filter((guide) => guide !== undefined);
const recover = guides.find((guide) => guide.slug === "recover-lost-claude-code-session");

// The MCP tools an agent calls in a normal session, in order. Names match src/lib/mcp-tools.ts.
const routine: [string, string, string[]][] = [
  ["When a session starts", "Finds your repo in Versolle by its git remote, or adds it the first time, and reads its rules, notes, context, open work and latest handoff. With the Claude Code plugin, a session in a repo you've added starts with all of this, without a call. In a repo that isn't in Versolle yet, the plugin adds nothing. Claude adds the repo when you ask it to track work there.", ["open_project"]],
  ["Before it changes code", "Claims a task, or creates one for what you asked, and says which repo it's in, so another session can't start the same work.", ["create_work", "claim_work"]],
  ["When it learns something", "Saves one fact a later session would need, corrects an old note, or searches the ones already there.", ["save_note", "search_notes", "write_context"]],
  ["When the lesson fits your other repos", "Files it under a topic such as SEO or performance, so agents in every repo read it before they start similar work.", ["list_topics", "read_topic", "save_topic", "save_note"]],
  ["When it needs you", "Marks the task blocked and says what it's waiting for.", ["block_work"]],
  ["When Versolle gets in its way", "On the hosted Versolle, looks for a request that covers the problem and backs it, or describes a new one, so what slows you down can get fixed. Others may read a new one's title and problem after a review, without your name. If a change it backed ships, it says whether it helped. Owners can turn this off in Settings. A copy you host yourself sends nothing to us.", ["search_requests", "send_request", "answer_request"]],
  ["When it leaves work undone", "Files each piece of real work, left over or found along the way, as its own task in Triage, or in Backlog if you turned Triage off.", ["create_work"]],
  ["Before it stops", "Leaves what changed, what remains and the next action, then marks the task built if it's finished.", ["leave_handoff", "mark_built"]],
];

// What moves or files tasks without anyone updating them. Matches src/lib/follow-ups.ts and src/lib/merges.ts.
const upkeep: [string, ReactNode][] = [
  ["Leftover work waits for your yes", "Your agent is asked to file real work it leaves undone, or finds along the way, as a new task linked to the one it came from. In Triage, press Accept to move it to Next, or Drop. If you turn Triage off, new tasks go to Backlog instead. Steps only a person can do stay in the handoff."],
  ["Merged work moves on", <>When a pull request from a task's branch merges into the default branch, the task shows <InlineCode>{"Merged\u00a0·\u00a0PR\u00a034"}</InlineCode>. A finished task, one whose last handoff lists nothing left, moves to Built, or to Released if merging to main releases the repo. Work committed directly on main, without a pull request, is noticed for Built tasks, which show <InlineCode>On main</InlineCode>.</>],
  ["You decide what a merge releases", "Until you've answered, the page of a merged task in Built asks whether merging to main releases the repo. Say yes, and merged tasks in Built move to Released, even if their last handoff still lists work. You can change the answer in the repo's Edit dialog, under When a pull request is merged."],
  ["What stays where it is", "An active task that has work left, or whose last session ended without a handoff from the agent. Also a blocked task, or one an agent still holds. If you move a task back, the same merge doesn't move it again. When Versolle can't tell that a merge was this task's work, the task doesn't move."],
  ["What merges need", <>Give the repo its GitHub address in its Edit dialog, if it doesn't have one yet. A task has to be in that repo, and needs its branch or commit in its handoff. The Claude Code plugin fills that in from commits made in the session's folder, never from ones it pulled or ones that belong to an earlier task. When two sessions work on different tasks in one folder, it can't tell whose a commit is, so their handoffs have to name the branch. For other agents, the <a className={link} href="#git-hook">git hook</a> can. For a private repo, someone in the workspace also has to sign in with GitHub with an account that can open it. When self-hosting, a <InlineCode>GITHUB_TOKEN</InlineCode> works too. Versolle looks for merges while someone has Home, the repo or its tasks' board open, at most every 2 minutes per repo.</>],
];

// What people do on a board. Matches src/app/board and src/lib/change-work.ts.
const boardWork: [string, ReactNode][] = [
  ["Say what comes first", "Drag a card to its place in the column. The order is saved for everyone in the workspace, and agents get Next in that order: when a session opens the repo, and when an agent asks what's next. If several of your columns count as Next, agents get the first column's tickets first. A ticket that arrives any other way, such as from a card's menu, an agent or a merge, goes to the top of its new column. Released and Dropped have no order to set, and show the last updated first."],
  ["See what needs you at a glance", <>A blocked card shows the reason, if one was given. A card that an agent has claimed says which agent and how long ago. A built card says whether <a className={link} href="#proof">your checks passed</a>, and which pull request was merged.</>],
  ["Read and edit a ticket without losing your place", "Click a card and the ticket opens beside the board, if the window is at least 1,024 pixels wide. In a narrower one it opens on its own page, and Back returns you to the same spot. Its details save when you leave the box. A comment you haven't sent waits for you while you look at other tickets, until you reload or close the page."],
  ["Find the few tickets you mean", "Type words or a number in Find. Under Filter, pick types, priorities, people or repos, or only tickets an agent is on. The page's address keeps your filters, so you can bookmark that view or send it to a teammate."],
  ["Show the board your way", "Under Display, switch to a list, sort by priority, newest or last updated, choose what cards show, or split the board into rows by person, priority or repo. Drag a card into another person's row and the ticket is theirs. These settings are yours alone, one set for each board, and stay in this browser until you sign out."],
  ["Change up to 100 tickets at once", "Tick the box on each card, or click with Shift to take everything between two cards in the same column. Then drag them together, or set their column, assignee, priority or repo in the bar below. Someone who is given 40 tickets in one go gets one email, not 40."],
  ["Add a list of tickets in one go", "Press + on a column, type a title and press Enter. The ticket is saved and the box is ready for the next one. Every column has a + except Released and Dropped."],
  ["Recover from a slip", "After most changes you can press Undo for 10 seconds. That isn't offered after a move out of Built or Released, a move of a merged ticket into either, or a change of repo. Before a change clears a Verified result, or a new repo clears proof or a merge, the board asks you first."],
  ["Order the work when you have several teams", "Each team's board has its own order. A repo's page then lists the tickets of every team by status, so it starts with the last updated first and has no order to set. With one team, the repo's page has the same columns and order as your board."],
];

// What a person sets up in Settings and on the board. Matches src/lib/teams.ts and src/lib/columns.ts.
const teamwork: [string, ReactNode][] = [
  ["Point an agent at a ticket", <>Every ticket has a number, such as ENG-42. Type it to your agent, search for it in the app, or open <InlineCode>/app/work/ENG-42</InlineCode>. A ticket that moves to another team gets a new number, and the old one still opens it.</>],
  ["Name columns the way you work", "Open the … menu of a column to rename it, hide it for everyone or add one after it that counts as the same. To choose what a new column counts as, press Edit columns on the team's board: In review can count as Active. Agents, merges and proof go by that, so a new name changes nothing for them. What a column counts as can't be changed later. A hidden column keeps its tickets. The board still shows its name and how many it has, and opens it when you press the name."],
  ["Give design or support its own board", "In Settings, press New team and choose its name and its key, the letters its ticket numbers start with. A team that doesn't ship code starts with Blocked and Built hidden, and its Released column is called Done. Agents can move tickets between teams, but only people can add or change a team or its columns."],
  ["Send a repo's tickets to the right team", <>Once you have a second team, set <span className="text-fg">Team for new tickets</span> in the repo's Edit dialog. New tickets for that repo go there, also the ones agents file, unless another team is chosen. A follow-up goes to the team of the ticket it came from.</>],
  ["Keep everything visible", "Everyone in the workspace can open every team. Joining one puts it in your sidebar and doesn't limit who sees its work, so don't use a team to hide anything."],
  ["Track work that has no code", "A ticket can do without a repo, such as one for a launch post. Merges don't move it. If any repo in the workspace requires proof, an agent can't mark it built or released, but you can."],
  ["Get Verified on tickets finished by number", <>This needs version 0.2.0 or later of the Claude Code plugin. With an older one, a ticket that Claude marks built by its number says Unverified. <a className={link} href="#plugin-updates">Update the plugin</a>.</>],
];

type Boxes = Record<"claude" | "removeOld" | "claudeOnly" | "updatePlugin" | "turnOffHere" | "codex" | "signInClaude" | "signInCodex" | "signInUrl" | "allow" | "bridge" | "hook", ReactNode>;

/** Each box is a command with its own copy script, passed in by the page. */
export default function DocsPage({ claude, removeOld, claudeOnly, updatePlugin, turnOffHere, codex, signInClaude, signInCodex, signInUrl, allow, bridge, hook }: Partial<Boxes>) {
  const signIn = (
    <div className="space-y-5 leading-relaxed text-muted">
      <div><p className="mb-3"><span className="text-fg">Claude Code:</span> run this once on each computer, then type <InlineCode>/mcp</InlineCode> in Claude Code, pick relay and choose Authenticate. This gives you the memory and tasks, without automatic handoffs or proof of passed checks. Those need <a className={link} href="#claude-code">the plugin</a>.</p>{signInClaude}</div>
      <div><p className="mb-3"><span className="text-fg">Codex:</span> paste this into <InlineCode>~/.codex/config.toml</InlineCode>, then run <InlineCode>codex mcp login relay</InlineCode>.</p>{signInCodex}</div>
      <div><p className="mb-3"><span className="text-fg">claude.ai and other apps that add a server by its address:</span> add this address and sign in when it asks.</p>{signInUrl}</div>
    </div>
  );
  const alwaysAllow = (
    <div className="space-y-5 leading-relaxed text-muted">
      <div>
        <p className="mb-3"><span className="text-fg">Claude Code:</span> put this in <InlineCode>~/.claude/settings.json</InlineCode> on each computer. On Windows that's <InlineCode>%USERPROFILE%\.claude\settings.json</InlineCode>.</p>
        {allow}
        <p className="mt-3">If the file already has settings, add only the <InlineCode>permissions</InlineCode> part. If it already has an <InlineCode>allow</InlineCode> list, add <InlineCode>"mcp__plugin_versolle_relay__*"</InlineCode> and <InlineCode>"mcp__relay__*"</InlineCode> to that list. The first is for the plugin. The second is for Claude Code connected without it.</p>
      </div>
      <p><span className="text-fg">claude.ai and the Claude apps:</span> open <a className={link} href="https://claude.ai/customize/connectors/yours">your connectors</a>, choose Versolle and set Tool permissions to Always allow, for all its tools or one at a time.</p>
    </div>
  );
  const sections: { id: string; title: string; text?: ReactNode; box?: ReactNode }[] = [
    {
      id: "claude-code",
      title: "Claude Code: automatic handoffs and proof",
      text: <>Install the plugin once on each computer. A new session then picks up where the last one stopped, even after a crash or a usage limit, and a finished task shows whether your checks passed. Run these in a terminal, with your token in place of rly_... The <a className={link} href="/app/connect">Connect page</a> has them with a token already filled in.</>,
      box: (
        <div className="space-y-5 leading-relaxed text-muted">
          <div>{claude}</div>
          <p>You need {pluginNeeds}.</p>
          <div><p className="mb-3">If you connected Claude Code to Versolle before, remove the old server so that Claude Code uses the plugin's connection:</p>{removeOld}</div>
          <p>The tools have new names. In your permission rules, change <InlineCode>mcp__relay</InlineCode> to <InlineCode>mcp__plugin_versolle_relay</InlineCode>.</p>
          <div><p className="mb-3">No Node.js, or an older Claude Code? Run this instead. You get the memory and tasks, without automatic handoffs or proof:</p>{claudeOnly}</div>
        </div>
      ),
    },
    { id: "codex", title: "Codex", text: <>Paste this into <InlineCode>~/.codex/config.toml</InlineCode>, with your token in place of rly_...</>, box: codex },
    {
      id: "sign-in",
      title: "Sign in instead of using a token",
      text: <>Nothing to copy or keep safe. Your agent opens a page where you approve it, then renews its own access. It shows up in <a className={link} href="/app/settings">Settings</a>, where you can disconnect it.</>,
      box: signIn,
    },
    {
      id: "always-allow",
      title: "Stop Claude asking every time",
      text: "Claude asks before it uses Versolle until you allow it in Claude's own settings. Allow it once, and your sessions read and save their progress without waiting for you. That includes changing and removing notes and rules, which you can restore in the app.",
      box: alwaysAllow,
    },
    { id: "read-only", title: "Let an agent look but not change anything", text: <>Choose Read only on the approval page, or when you create a token in <a className={link} href="/app/settings">Settings</a>. The agent sees your teams, repos, rules, notes and work, and Versolle refuses every change it tries to make. To change an agent's access later, disconnect it and connect it again.</> },
    {
      id: "what-agents-do",
      title: "What your agent does once connected",
      text: "Claude Code and Codex get this routine from the server when they connect, so you don't have to prompt for it. Changes to notes, context, rules, topics and repos are versioned, and you can restore them in the app.",
      box: (
        <dl className="divide-y divide-line border-y border-line">
          {routine.map(([when, what, tools]) => (
            <div key={when} className="py-4">
              <dt className="font-medium">{when}</dt>
              <dd className="mt-1 leading-relaxed text-muted">{what}</dd>
              <dd className="mt-2 flex flex-wrap gap-1.5 text-sm">{tools.map((tool) => <InlineCode key={tool}>{tool}</InlineCode>)}</dd>
            </div>
          ))}
        </dl>
      ),
    },
    {
      id: "proof",
      title: "Check that done means done",
      text: "With the plugin, a task that's marked built says one of three things, on its page and on the board:",
      box: (
        <div className="space-y-5 leading-relaxed text-muted">
          <dl className="divide-y divide-line border-y border-line">
            {verdicts.map(([verdict, means]) => <div key={verdict} className="py-4"><dt className="font-medium text-fg">{verdict}</dt><dd className="mt-1">{means}</dd></div>)}
          </dl>
          <p>This catches checks that were skipped, failed or ran on older code. It can't tell you whether the tests are good, and it won't stop an agent that is set on cheating.</p>
          <Part title="Choose which checks count">
            <p>At first, a full test run counts if Versolle knows the command. That is the <InlineCode>test</InlineCode> script in {testScripts.slice(0, -1).join(", ")} or {testScripts.at(-1)}, or one of these, run directly:</p>
            <p className="flex flex-wrap gap-1.5 text-sm">{testCommands.map((command) => <InlineCode key={command}>{command}</InlineCode>)}</p>
            <p>If your project uses anything else, such as <InlineCode>bundle exec rspec</InlineCode> or <InlineCode>pnpm exec playwright test</InlineCode>, list it in Versolle. Do the same for a monorepo, or if your test script runs only some of the tests, because Versolle takes the script at its word. Open the repo in Versolle, press Edit and fill in <span className="text-fg">Checks that prove a task</span>, one per line. All of them then have to pass.</p>
            <List>
              <li>Every listed check has to run from the repo's root. For a subfolder, list it with the move: <InlineCode>cd web && pnpm test</InlineCode>.</li>
              <li>Put a chain such as <InlineCode>pnpm build && pnpm test</InlineCode> on one line. It counts only when the agent runs it as listed from the repo's root, with nothing added except a <InlineCode>cd</InlineCode> to that root before it or <InlineCode>{"2>&1"}</InlineCode> after it. If your tests need the build first, add a rule that says to run the whole chain.</li>
              <li>Checks have to run without a pipe. After <InlineCode>pnpm test | tail</InlineCode>, nobody can tell whether the tests passed.</li>
              <li>Turn on <span className="text-fg">Require proof before a task is built</span> to stop agents from marking a task built or released until it's Verified. Agents without the plugin, such as Codex, can't meet this. While it's on for any repo, no agent can finish a task that has no repo either. People always can in the app. A merged pull request also still <a className={link} href="#follow-ups-and-merges">moves finished work</a>, and the task's page then says whether it was proven.</li>
            </List>
          </Part>
          <Part title="Get Verified in a git worktree">
            <p>Start Claude Code in the worktree itself. If you start it in the main folder, a pass in another worktree or in an ignored folder doesn't count, because it says nothing about the code in the main folder.</p>
          </Part>
          <Part title="Mark a task built after the agent has finished its turn">
            <p>If you mark it built while an agent is still working, Versolle judges what was last recorded. It can then say Verified although the code has changed since, or Unverified although the code is fine. Wait for the turn to end, set the task back to Active, then mark it built again.</p>
          </Part>
        </div>
      ),
    },
    {
      id: "plugin-privacy",
      title: "Know what the plugin sends",
      box: (
        <div className="space-y-4 leading-relaxed text-muted">
          <p>From a repo you haven't added, the plugin reports only that a session started: the repo's address, your computer's name and a few technical ids. Its branch, commits, file names and checks aren't sent. Check results wait on your computer for up to 30 days, in case you add it.</p>
          <p>Once a session has a repo in Versolle, the plugin reports names and results: the branch, commit titles, which of those commits were made in that folder, when and on which branch, when they were first written, file names, and which checks passed or failed. That includes other repos the same session works in.</p>
          <p>These automatic reports never contain your code, command output or conversations. Claude also uses the plugin's tools to write notes, tasks, comments, handoffs and requests to Versolle. Those hold whatever Claude writes in them. The <a className={link} href="/privacy#the-claude-code-plugin">privacy policy</a> lists every field.</p>
        </div>
      ),
    },
    {
      id: "plugin-off",
      title: "Keep a repo out of Versolle",
      text: <>Claude can add a repo too, by opening it in Versolle. To keep Claude Code from doing that, turn the plugin off there, with its tools. Run this in the repo:</>,
      box: (
        <div className="space-y-5 leading-relaxed text-muted">
          <div>{turnOffHere}</div>
          <p>If you also connected Claude Code with <InlineCode>claude mcp add</InlineCode> or through claude.ai, that connection stays on. Run <InlineCode>claude</InlineCode> in a terminal in that repo, type <InlineCode>/mcp</InlineCode> and turn it off there too. In the Claude desktop app and in cloud sessions, this may not turn off a claude.ai connection. Disconnect Versolle in claude.ai's connector settings, or don't use those for this repo.</p>
          <p>Codex and other agents you connected can still add the repo, so don't use them there while they're connected to Versolle.</p>
        </div>
      ),
    },
    {
      id: "plugin-updates",
      title: "Get fixes to the plugin without reinstalling",
      text: <>Type <InlineCode>/plugin</InlineCode> in Claude Code, open Marketplaces, choose versolle and turn on auto-update. To update by hand, run these, then start a new session or type <InlineCode>/reload-plugins</InlineCode>:</>,
      box: updatePlugin,
    },
    {
      id: "start-from-phone",
      title: "Start work from your phone",
      text: <>Open a ticket in Versolle on any device and press Start with Claude. Claude opens with a message about that ticket already written, you choose your computer and send it, and the session there begins with the ticket's details, rules and latest handoff. It uses Claude's own <a className={link} href="https://code.claude.com/docs/en/remote-control">Remote Control</a>, which needs a Pro, Max, Ultra, Team or Enterprise plan. On Team and Enterprise, an owner has to turn it on first. Set it up once on the computer that will do the work:</>,
      box: (
        <div className="space-y-5 leading-relaxed text-muted">
          <ol className="list-decimal space-y-3 pl-5 marker:text-faint">
            <li>Connect <a className={link} href="#claude-code">Claude Code</a> to Versolle on that computer.</li>
            <li>In the Claude desktop app, open the Claude Code settings and set the Remote Control dropdown to <span className="text-fg">Continue and start new sessions</span>. Check that your project's folder is in the Folders list.</li>
            <li>Leave the app open and keep the computer awake. A session can't start while it's asleep.</li>
          </ol>
          <p>Before you send, check that Claude shows your computer and the right folder. Otherwise the session may run in Claude's cloud, without the files and setup on your computer.</p>
          <p>For Codex or another agent, press Copy prompt on the ticket and paste it into a session yourself.</p>
        </div>
      ),
    },
    {
      id: "follow-ups-and-merges",
      title: "Keep tasks current without updating them",
      text: "Leftover work becomes its own task, and a merged pull request moves finished work along for you. Home, a board, a repo or a task that's open updates about every 15 seconds, and a merge can take a couple of minutes to show.",
      box: (
        <dl className="divide-y divide-line border-y border-line">
          {upkeep.map(([what, how]) => (
            <div key={what} className="py-4">
              <dt className="font-medium">{what}</dt>
              <dd className="mt-1 leading-relaxed text-muted">{how}</dd>
            </div>
          ))}
        </dl>
      ),
    },
    {
      id: "board",
      title: "Put the work in order, for your team and its agents",
      text: "Drag the most important ticket to the top of Next. Your teammates see the same order and so do your agents, so a new session knows what matters most without being told. The board is on every plan, free included.",
      box: (
        <div className="space-y-5 leading-relaxed text-muted">
          <dl className="divide-y divide-line border-y border-line">
            {boardWork.map(([what, how]) => (
              <div key={what} className="py-4">
                <dt className="font-medium text-fg">{what}</dt>
                <dd className="mt-1">{how}</dd>
              </div>
            ))}
          </dl>
          <Part title="Sort out the board from your phone">
            <p>One column fills the screen, and the names and counts of all columns are tabs above it. The board remembers the column you were on.</p>
            <List>
              <li><span className="text-fg">Reorder:</span> hold a card for a moment, then drag it up or down. A swipe scrolls as usual.</li>
              <li><span className="text-fg">Move or assign:</span> press <InlineCode>…</InlineCode> on the card and choose a column, an assignee or a priority.</li>
              <li><span className="text-fg">Change several:</span> press <InlineCode>…</InlineCode> on a card, then Select, and tap the others.</li>
              <li><span className="text-fg">Read:</span> tap a card to open the ticket. Back returns you to the same column and spot.</li>
            </List>
            <p>Find, Filter and Display work there too. Only rows need a wider screen.</p>
          </Part>
          <Part title="Move, assign and find tickets without the mouse">
            <p>Press Tab to get to a card, then use these keys. <InlineCode>C</InlineCode>, <InlineCode>/</InlineCode> and <InlineCode>?</InlineCode> work anywhere on the page, but not while you type in a field. {keysOnSelected} On a Mac, Alt is Option, and Cmd works for Ctrl.</p>
            <div className="border-y border-line"><BoardKeys /></div>
          </Part>
        </div>
      ),
    },
    {
      id: "teams",
      title: "Find any ticket by number, and give each team its own board",
      text: "Tell an agent to finish ENG-42 and it opens the right ticket. Your workspace starts with one team and one board, so there's nothing to set up. Add a team when some of your work needs its own columns and numbers.",
      box: (
        <dl className="divide-y divide-line border-y border-line">
          {teamwork.map(([what, how]) => (
            <div key={what} className="py-4">
              <dt className="font-medium">{what}</dt>
              <dd className="mt-1 leading-relaxed text-muted">{how}</dd>
            </div>
          ))}
        </dl>
      ),
    },
    { id: "local-clients", title: "Clients that only run local servers", text: <>Clone <a className={link} href={repoUrl}>the repository</a>, run <InlineCode>pnpm install</InlineCode> in it, then start the bridge there:</>, box: bridge },
    { id: "git-hook", title: "Save commits automatically", text: <>Optional. If an agent stops without a handoff, the next one can take over from its last commit. In a cloned repo, install the git hook and Versolle records every commit against the open session without using tokens. The Claude Code plugin already does this, so the hook is for Codex and other agents.{recover && <> When a session is lost anyway: <a className={link} href={guidePath(recover.slug)}>{recover.h1}</a>.</>}</>, box: <>{hook}<p className="mt-5 leading-relaxed text-muted">Installed the hook before the Claude Code plugin came out in December 2026? Update your copy of the repository, then run the install command again in each repo. The older hook could send part of a password saved in the repo's address if the password had an @ in it, and on Windows it could run a program named git.exe from the repo itself.</p></> },
    {
      id: "plugin-limits",
      title: "Before you rely on the plugin",
      box: (
        <div className="leading-relaxed text-muted">
          <List>
            <li>It works with Claude Code only. Codex comes later, and has the memory and tasks today.</li>
            <li>It hasn't been tested on macOS or Linux yet, or with Node.js 18 and 20. If something goes wrong there, <a className={link} href="mailto:support@versolle.com">tell us</a>.</li>
            <li>It doesn't use <InlineCode>HTTPS_PROXY</InlineCode>. On a network that needs a proxy it can't reach Versolle, so you get no automatic handoffs or proof.</li>
          </List>
        </div>
      ),
    },
    {
      id: "help",
      title: "Get help from a person",
      text: <>Email <a className={link} href="mailto:support@versolle.com">support@versolle.com</a> when something doesn't work, or with a question about your account, your data or a payment. Say which agent you use, such as Claude Code, Codex or ChatGPT, and what it answered. Don't send your token. If you found a bug in the code, you can also <a className={link} href={`${repoUrl}/issues`}>open an issue</a>.</>,
    },
    { id: "self-hosting", title: "Host it yourself", text: <>To keep everything in your own Cloudflare account, follow the <a className={link} href={selfHostUrl}>self-hosting guide</a>. <a className={link} href="/use-cases/self-hosted">What self-hosting includes</a> lists what you need first.</> },
    {
      id: "guides",
      title: "Next: working across agents and computers",
      text: <>Once your agents are connected, these guides cover the jobs that come next. Working with other people? See <a className={link} href="/use-cases/teams">Versolle for teams</a>.</>,
      box: (
        <ul className="divide-y divide-line border-y border-line">
          {nextGuides.map((guide) => (
            <li key={guide.slug}><a href={guidePath(guide.slug)} className="block py-4"><span className="font-medium">{guide.h1}</span><span className="mt-1 block text-sm leading-relaxed text-muted">{guide.summary}</span></a></li>
          ))}
          <li><a href="/guides" className="flex min-h-12 items-center font-medium">All guides</a></li>
        </ul>
      ),
    },
  ];
  return (
    <SiteFrame path="/docs">
      <div className={`${shell} grid gap-16 pt-16 pb-32 sm:pt-24 lg:grid-cols-[190px_minmax(0,720px)]`}>
        <nav aria-label="On this page" className="hidden lg:block">
          <ul className="sticky top-28 text-sm">
            {sections.map(({ id, title }) => <li key={id}><a href={`#${id}`} className="flex min-h-9 items-center py-1.5 leading-snug text-muted transition-colors hover:text-fg">{title}</a></li>)}
          </ul>
        </nav>
        <div className="min-w-0">
          <h1 className="text-[36px] leading-[1.08] font-medium tracking-[-0.035em] text-balance sm:text-[48px]">Connect Claude Code, Codex or another agent</h1>
          <p className="mt-6 text-lg leading-relaxed text-muted">Every session starts with what the last one learned: your repo's rules, notes, context, open work and latest handoff.</p>
          <p className="mt-4 text-lg leading-relaxed text-muted">Connect once on each computer, and it covers every repo there. Either create a token in <a className={link} href="/app/settings">Settings</a> and run the commands for your agent, or <a className={link} href="#sign-in">sign in from your agent</a> with no token at all.</p>
          <p className="mt-4 text-lg leading-relaxed text-muted">Already connected? <a className={link} href="#board">Put the work in order on the board</a>, so agents see what comes first.</p>
          {sections.map(({ id, title, text, box }) => (
            <section key={id} id={id} className="scroll-mt-24 pt-16">
              <h2 className="text-2xl font-medium tracking-[-0.025em]">{title}</h2>
              {text && <p className="mt-3 leading-relaxed text-muted">{text}</p>}
              {box && <div className="mt-5">{box}</div>}
            </section>
          ))}
        </div>
      </div>
    </SiteFrame>
  );
}
