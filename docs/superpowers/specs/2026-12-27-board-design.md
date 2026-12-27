# The board: small cards, the ticket beside them

Date: 2026-12-27
Status: approved by Ahmed, 2026-12-27
Work item: wrk_0f535ed0-9b2e-41f2-91b4-e28b674e03d5

Builds on:

- `2026-12-25-teams-structure-design.md` ("the structure design"): teams, numbers, columns, repos and projects. The board is
  built after its second release, which adds the team page.
- `2026-12-22-live-board-design.md` ("the live-board design"): what an agent's session is doing. If that isn't built yet, the
  board shows only what is known without it (see "An agent on a card").

Code facts were read on the branch `agent-plugin-design` (PR 46) at ee008b1.

## Why

Ahmed wants Versolle to offer what Linear offers at a lower price per person, and called for "a high quality kanban board"
(2026-12-25). Many small teams only want to track tickets, and the board is the screen they'd judge us by.

Today's board falls short:

- A card can be dropped in another column, but not at a place in it. So nobody can say what comes first.
- A card moves only by mouse drag. Otherwise you open the ticket and change its status there.
- Every card shows its last handoff, up to three lines, so few cards fit.
- Opening a ticket leaves the board.
- Nothing can be done to several tickets at once, and there are three filters.
- Every load reads all tickets of the project, closed ones too, with all their handoffs and sessions, and asks again every 15
  seconds.

## Goals

1. Someone who used Linear's or Jira's board can use this one without being taught.
2. The order in a column means something: people set it, everyone sees the same, and agents are given Next in that order.
3. You can read and edit a ticket without losing your place on the board.
4. Everything the board does works by mouse, by touch and by keyboard.
5. An agent at work, a blocked ticket and a proven one can be told apart at a glance.
6. A team with 500 open tickets gets a board that feels quick and costs little to keep open.

## Non-goals

Each needs its own design. The board leaves room for them:

- **Saved views,** and filters with "or" between them or nested groups.
- **Labels, due dates, estimates, cycles.** Each adds a card field, a filter and a way to group when it is built.
- **Columns by something other than the team's columns,** such as one per person. Rows cover most of the need until saved views.
- **Agents changing the order.** They read it.
- **Seeing teammates' cursors, and working offline.**
- **Limits on how many tickets a column holds.**
- **A new look for the ticket's own page.** It changes only as much as the panel needs.

## Anti-goals: what makes this a failure even if it works

- **A card jumps, or goes back, while someone is using it.**
- **A slip of the hand loses something.** Moving a ticket out of Built erases its proof today.
- **A card says an agent is working when nobody knows that.**
- **A filtered board looks complete** when tickets are left out.
- **Free teams cost more the longer they use it,** because closed tickets keep being read.
- **A solo developer meets a wall of controls.** The board opens with the cards, a find box, Filter, Display and New ticket.

## Constraints

- A move goes through `setStatus`, which judges proof and keeps the column and status in step. Nothing else may write them.
- People are never refused for missing proof. Agents can be. The board only acts for people.
- The app updates by asking every 15 seconds while the tab is visible (`live.ts`). There is no live connection, and this
  design adds none.
- D1 takes at most 100 bound values in a query.
- An old and a new Worker can use one database during a deploy. The old one can move a ticket without giving it a place.
- The app has one theme, dark.
- Ticket titles, names and filters never reach analytics. The address is already cleaned of its query there.
- Deploys happen only by merging to `main`.

## Approaches

- **A. Small cards, the ticket opens beside the board (picked by Ahmed, 2026-12-27).** Closest to Linear. Many tickets fit, and one
  can be edited in view of the rest. The next step moves from the card to the panel.
- **B. Large cards, the ticket opens on its own page.** Closest to today and the least work. Each card says what happens next, but
  few fit, and reading one leaves the board.
- **C. A ranked backlog beside the board.** Best for deciding what comes next. Less room for columns, and furthest from Linear.

Ahmed also saw this list with A: shared order, moving by mouse, touch, keyboard or menu, more filters, rows by person, priority,
project or repo, doing things to several tickets, choosing what cards show, hiding columns, and one column at a time on phones.
**Every other detail below is my call,** open to correction.

## The design

### What it looks like

```text
Engineering          [Board|List]  Find…   Filter   Display   [New ticket]
Priority: High ×   Person: Sam ×   Clear                              14 of 63

Next 4            +  Active 3          +  Built 2           +  │ ENG-42        ⤢  ×
┌───────────────┐    ┌────────────────┐   ┌────────────────┐   │ Password reset
│ENG-51  ▲   SA │    │ENG-42  ▲    SA │   │ENG-36  ▲    SA │   │ link expires too soon
│Export tickets │    │Password reset  │   │Sign in with    │   │
│as CSV         │    │link expires too│   │Google          │   │ Column    Active
└───────────────┘    │soon            │   │Verified · PR 34│   │ Assignee  Sam
┌───────────────┐    │Claude · 12 min │   └────────────────┘   │ Repo      app
│ENG-48  ■      │    └────────────────┘                        │ Latest handoff …
└───────────────┘                          Hidden: Blocked 2   │ Comments …
```

### Where it appears

- **A team's page:** the team's columns.
- **A repo's page and a project's page:** the same board with that repo's or project's tickets. In a workspace with one team it has
  that team's columns and shared order. With two or more teams it has the eight statuses and no shared order, even when
  every ticket listed is one team's. So a page's columns don't change because someone adds a ticket.
- **Dropping a ticket on a status** puts it in its own team's first column of that status.
- **Board and List** are two layouts of one page. Both have the same filters, order, selection and panel. The list has a heading per
  column and one line per ticket. The repo page's Issues tab goes: it is the filter "Type: Issue".
- A repo's board keeps "Sessions without a task" below it.

### A card

From top to bottom:

1. The number, a priority mark, and the assignee's picture or initials. The type shows as a small icon.
2. The title, up to three lines.
3. The repo's or project's name, when chosen under Display.
4. **At most one line about its state,** the first of these that applies:

| When | The line |
|---|---|
| An agent's session is on it | See "An agent on a card" |
| It is blocked | The latest reason given since it was blocked, or "Blocked". `block_work` saves its reason as a comment and a handoff lists blockers, so both count |
| It is built or released | The verdict, and the merge if there is one: "Verified · PR 34", "No proof" |

Every mark has a text name for screen readers, and nothing is told by colour alone.

### An agent on a card

- **With the live-board design built,** the line is the state from its section 2: "Claude · working · 12 min", "Claude needs you".
- **Without it,** the line says what is known: "Claimed by Claude, 12 min ago". It doesn't say "working".
- "Needs you" uses the handoff colour. The other states are quiet.
- An active ticket with nobody on it says so, once the live-board design is built.

### The order in a column

- **The order is one list per column, the same for everyone.** Dragging a card puts it exactly where it is dropped.
- **A ticket that gets to a column any other way goes to its top:** a menu, the keyboard, an agent, a merge, a new ticket. Linear
  does the same. Setting the column it is already in changes nothing.
- **A drop is saved as "after this ticket" or "before this one",** not as a position number. If that neighbour has moved away in the
  meantime, the other neighbour is used, and otherwise the top of the column. So two people can drop at once, and both cards stay.
- **Changing only the place isn't a change to the ticket.** "Last updated", the activity list, proof and merges stay as they are.
- **Going to the top must not read the column,** because agents and merges do it on every status change.
- A ticket an old Worker moved during a deploy may be anywhere in its column, but never missing or shown twice.
- **Existing tickets start in the order they show today:** last updated first.
- **Agents see it wherever they are given Next:** in `open_project`, the plugin's brief, `get_now`, and `list_work` with status `next`.
  Home shows it that way too. Next tickets are listed by place, and the repo's own team comes first when there are several teams.
  Where Next is mixed with other statuses, active and blocked tickets come first, latest updated first as today. So when a list is cut
  short, the top of Next stays in. Other lists keep today's order. The tools' descriptions say so.
- **Other orders,** under Display: priority, newest, last updated. With one of those, a drop changes the column only, and the whole
  column lights up instead of a line between cards.
- **Where there is no shared order** (see "Where it appears"), a board starts sorted by last updated.

### Moving cards

- **Mouse:** press and drag. A line shows where the card will land. The board scrolls when the card nears an edge. Escape cancels.
- **Touch:** hold for a moment, then drag. A swipe scrolls as usual.
- **Keyboard:** see "Keyboard".
- **Menu:** each card has a "…" button, and a right click opens the same menu: Column, Assignee, Priority, Open, Copy link, Copy
  start prompt. It is always visible on touch screens, and on hover or focus elsewhere.
- **A move shows at once** and is saved behind it. If saving fails, the card goes back, and a message says which ticket and why.
- **Nothing on screen moves by itself during a drag,** in an open menu, or while a move is being saved. Changes that came in show
  after it.
- **Undo:** a small message says what was done, with Undo, for 10 seconds. It puts back the column and place, assignee, priority, or
  project with its milestone. It changes only tickets that nobody has touched since, and names the others.
- **Undo is offered only when it can restore everything.** It isn't after a move out of Built or Released, a move between those two, a move into
  either of a ticket with a recorded merge, or a change of repo. Those change what is known about proof and
  merges, and going back would judge the ticket again. The message then only says what was done.
- **The board asks before a Verified verdict is lost:** "Move ENG-36 out of Built? Its proof will be cleared." That is a move from Built or
  Released to an open status, or from Released back to Built, where it is judged again. Moving from Built to Released, or
  between two columns of one status, keeps the verdict and doesn't ask.
- A screen reader hears what was picked up, where it is, and where it landed.

### The panel

- **A click on a card opens the ticket beside the board.** The board stays usable: another card replaces the ticket, and cards can be dragged.
- It is the ticket page's own content in one column, with nothing left out: status, assignee, details, proof, handoffs,
  comments, activity. There is one implementation, not two.
- **The address changes to `?ticket=ENG-42`,** so reloading keeps it open, Back closes it, and the link can be shared. "⤢" opens the ticket's page,
  and "Copy link" gives that page's address.
- **A card is a real link to the ticket's page,** so Ctrl or middle click opens a new tab. Neither selects.
- **Nothing typed is lost.** Text fields save when you leave them, as today. A comment that wasn't sent is still there when you
  come back to that ticket in the same tab.
- The ticket stays open when a filter or a move takes its card off the board. Escape or "×" closes it and puts focus on the card,
  or on the board if the card is gone.
- **Below 1024 pixels wide** there is no room beside the board, so a tap opens the ticket's page. Back returns to the same
  board, column, filters and scroll position.

### Finding tickets

- **Find** takes words or a number and narrows the board while you type. It looks in titles and numbers.
- **Filter** offers type, priority, person (with "nobody"), repo (with "no repo"), project, and "an agent is on it".
  A page leaves out the filter it already is: no repo filter on a repo's page. Several choices in one filter mean any of them.
  Different filters must all match.
- Filters show as removable chips, with "Clear" and the number of matches: "14 of 63".
- **Filters are in the address,** so a filtered board can be shared or bookmarked. They hold ids, never names or emails.
- With no matches, the board says "Nothing matches these filters" with a Clear button.
- **A new ticket made while filtering takes the filter's values** when each has one choice: with "Person: Sam" on, it is Sam's.

### Rows

- Under Display, cards can also be grouped into rows: by person, priority, repo or project. Off to begin with.
- Each row has a name and a count, and can be collapsed. Rows with no tickets aren't shown. "Nobody", "No repo" and "No
  project" come last.
- **Dropping a card in another row changes that too:** in Sam's row, it becomes Sam's. Changing a ticket's repo follows the
  structure design's rules, so when a verdict or a merge would be cleared, the board asks first, with that design's words.
- The order in a cell is the column's order, with the other rows' tickets left out.

### Display

| Setting | Choices | At first |
|---|---|---|
| Layout | Board, List | Board |
| Order | Your team's order, Priority, Newest, Last updated | Your team's order |
| Rows | None, Person, Priority, Repo, Project | None |
| Show on cards | Type, Priority, Person, Repo, Project | Type, Priority, Person, and Repo if the workspace has several |

- These are yours alone, one set per page, and **kept in this browser.** They follow you to another computer once saved
  views exist.
- **Hidden columns are the team's,** as in the structure design. They are a strip after the last column: "Hidden: Blocked 2". A card can be
  dropped on a name there. Choosing one shows its cards for now, without unhiding it for the team.
- A column's "…" menu has: hide or show it for the team, rename it, and add a column after it.

### Doing things to several tickets

- **Select** with the box that shows on a card on hover or focus, with `X`, or with Shift and a click, which takes
  everything between, within a column.
- A bar at the bottom says "3 selected" and offers Column, Assignee, Priority, Repo, Project and Clear. Dragging one selected
  card moves them all, and they keep their order among themselves.
- **Up to 100 at once.** Each ticket follows the same rules as when moved alone, so each succeeds or fails alone. The message
  says "Moved 12 tickets. 2 weren't moved", names those 2 and says why. They stay selected.
- When proof would be cleared, it asks once: "3 of these have proof that will be cleared."
- Undo covers every ticket it is allowed for, by the rules above, and says how many it leaves.
- **One action sends each person at most one notice and one email:** "12 tickets assigned to you", with their numbers and a link to the board.
  A single ticket sends what it sends today. Undo sends nothing.
- On touch, "Select" in a card's menu starts it. After that, a tap selects.

### Adding a ticket

- "+" on a column opens a small card at its top. Type a title and press Enter: the ticket is saved there, and the next one can be typed.
  Escape ends it. The type is Task, and everything else can be set later.
- "New ticket" and `C` open today's form, with the column to choose.
- If saving fails, the title stays in the box with the reason.

### Keyboard

These work while a card has focus. `C`, `/` and `?` work anywhere on the page. None works while typing in a field.

| Keys | What they do |
|---|---|
| Arrows, or `J` and `K` for down and up | Go to another card |
| `Enter` | Open the ticket |
| `S`, `A`, `P` | Choose a column, an assignee, a priority |
| `Alt` with up or down | Move the card one place. With `Shift` too, to the top or bottom |
| `Shift` with left or right | Move the card to the next column |
| `X`, `Shift` + `X` | Select this card, or everything up to it |
| `Escape` | Close what is open: menu, then selection, then panel |
| `/` | Find |
| `?` | List these keys |

With cards selected, `S`, `A`, `P` and the moving keys act on all of them. The board is one stop for Tab, and then arrows move
inside it.

### Phones

- Below 768 pixels, one column fills the width. The columns' names and counts are a row of tabs above it, which scrolls
  sideways. The board remembers the column you were on, and starts on Active, or the first column with tickets.
- Cards move to another column from their menu. Holding one drags it within its column.
- Filter and Display open as sheets. Buttons and menu rows are at least 44 pixels high.
- Rows and "Shift" selection aren't offered there.

### Keeping it quick and cheap

- **The board gets only what cards show.** Not descriptions, handoffs, or sessions, except the few words a state line needs.
- **Open tickets come all at once. Released and Dropped come 50 at a time,** latest updated first, with "Show 50 more" and the true
  total: "212". They have no shared order.
- **Filters and Find are applied by the server for those two,** so a count is never of the loaded ones only.
- **The 15-second refresh reads open tickets and the newest closed ones, and never counts or searches the rest.** Counting reads every
  closed ticket, so totals are worked out when the board opens, when a filter or Find changes, and after your own moves. A
  teammate's move can leave a total slightly old until then. While Find or a filter is on, the two closed columns
  don't refresh by themselves.
- So a refresh's cost doesn't grow with closed tickets, old handoffs or old sessions.
- Each column scrolls by itself, under a heading that stays. With rows on, the board scrolls as a whole and headings stay.
- Only cards near the screen are drawn when there are many.
- **Measured before release,** on 500 open and 2,000 released tickets: a drag stays smooth on a mid-range phone, and the rows
  read per refresh are written in the pull request. If a refresh reads more than about 2,000 rows, that is fixed first.

### Who gets it

All of it is on every plan, free included: it costs us no more than today's board. Everyone in a workspace can do
everything here, as in the structure design.

## How to tell it worked

- Two people drop different cards in one column at the same moment. After the next refresh both see the same order, with both cards.
- A card dropped between two others is still there after a reload, for someone else, and in `get_now` when it is in Next.
- Reordering a column leaves every ticket's "last updated", activity, proof and merge as they were.
- A merge, an agent's claim and a menu each put the ticket at the top of its new column.
- A new session with the plugin, and one that calls `open_project`, both see Next in the order set on the board.
- A ticket blocked with `block_work` shows that reason on its card.
- Assigning 100 tickets to someone sends one email.
- Dragging a Verified ticket out of Built asks first, and Cancel leaves everything as it was.
- Undo after a move puts the card back where it was. When a teammate has changed it since, it says so and changes nothing.
- After an Undo, the verdict, who built the ticket and the recorded merge are what they were before the move.
- With saving switched off, a drop puts the card back and says why.
- Every action in "Moving cards" and "Doing things to several tickets" can be done with only a keyboard, and with only a touch screen.
- A comment typed in the panel is still there after opening another ticket and coming back.
- A shared address with filters and a ticket shows someone else the same tickets and panel.
- A released ticket older than the newest 50 is found by Find and by a filter, and the count includes it.
- With the live-board design not built, no card says "working".
- With one team, the page never says "team", except "Your team's order", which reads "Your order".

## Order of building

Each step can go live on its own:

1. **Order and moving:** the shared order, the new cards, dragging by mouse and touch, menus, keyboard, Undo, less data.
2. **The panel.**
3. **Finding and grouping:** filters in the address, Find, Display, rows, the list.
4. **Several at once,** adding in a column, and phones' single column.

Between steps 1 and 4 phones keep a board that scrolls sideways. The project filter, rows and card field come with the structure's third release.

## Left to the builder

- How the order is stored, and how often it has to be tidied up.
- A drag library or our own code. A library has to earn its weight on phones and support touch, keyboard and scrolling.
- Exact sizes, spacing and icons, within the existing design system.
- How sessions and blockers are read cheaply for the state line.
- Wording not given here.
