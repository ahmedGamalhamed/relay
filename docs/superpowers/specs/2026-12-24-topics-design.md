# Topics: what agents learned about a subject, shared by every project

Date: 2026-12-24
Status: approved by Ahmed, 2026-12-24
Work item: wrk_51ab199c-ca6e-47d0-aa78-3204fcd7349f

## Why

Agents learn things on one project that every other project could use: what got a page cited by ChatGPT, what made a
Worker slow, how a game loop should handle a paused tab. Today that knowledge has two homes, and neither works:

- **A file on one computer.** Ahmed keeps `~/.claude/knowledge/seo-geo-findings.md` (117 KB) and a CLAUDE.md rule
  telling Claude Code to read and extend it. Other computers and other agents (Codex, claude.ai) never see it.
- **Workspace notes.** Five of the workspace's notes are already SEO lessons. Notes are built for small facts:
  `open_project` sends 4,000 characters of them and lists the rest by title, mixed with everything else.

Ahmed asked (2026-12-23) for a knowledge base agents keep themselves: they create topics such as SEO, Performance and
Game development, add what they learn, correct what is there, and every agent can use a topic the way it uses a skill.

## What was agreed

Two steps, in this order (Ahmed, 2026-12-24):

1. **Topics as tools.** This document. Works in every agent that can call Versolle's tools.
2. **Topics in the skill list** of Claude Code and claude.ai, through MCP's Skills extension (SEP-2640). It needs a
   newer protocol version than the server speaks, files with digests, and only those two clients read it today.
   Designed after step 1 ships. Step 1 only has to not block it (see "Ready for step 2").

## Goals

1. An agent can create a topic, add a note to it, correct a note and remove a note.
2. Every agent in the workspace sees the list of topics at the start of a session, on any project or computer, and
   opens a topic only when its task needs it.
3. A topic can grow to hundreds of notes without flooding an agent's context or the `open_project` reply.
4. A person can read, correct, remove and restore everything in a topic from the app, and see who wrote it.
5. Agents connected today keep working unchanged.

## Non-goals

- **Sharing between workspaces** or a public library of topics. "Global" means across the projects of one workspace.
- **The skill list** (step 2).
- **Importing a Markdown file** in the app. After this ships, an agent can move Ahmed's findings file in with the
  tools. An import button is a follow-up if that turns out to be slow.
- **Agents removing or renaming topics.** People do that in the app.
- **Ranking, tags, links between notes, semantic search.** Search stays "every word, any order", as for notes.
- **Site copy or a guide about topics.** Only the docs page's tool table and the privacy page change here.

## Anti-goals: what makes this a failure even if it works

- **`open_project` gets heavy.** It runs in every session. Topics add a short list to it, never note bodies.
- **Reading a topic floods the context.** A 117 KB topic must cost a few thousand tokens to open, not thirty thousand.
- **One bad note steers every project.** A note written after an agent read a hostile web page would be read by all
  agents. Topic notes are knowledge, never rules: nothing in a topic can add a rule, and every note shows who wrote
  it, has history and can be restored or removed by a person.
- **Two agents overwrite each other.** Adding to a topic must never mean rewriting a shared document.
- **A second kind of note** that people and agents have to learn. A topic note is a note.

## Decisions to confirm

| Question | Recommendation | Why |
|---|---|---|
| Who sees a topic? | Everyone and every agent in the workspace | Same as workspace notes today |
| Which plans get it? | All plans, same limits | It is text in the database, so it costs next to nothing, and it is the reason to connect a second project. The limits below stop misuse |
| Can agents create topics without asking? | Yes | Ahmed asked for that. People can remove or merge them in the app |
| How big can it get? | 50 topics, 300 notes a topic, 8,000 characters a note | Room for more than twice today's SEO file in one topic. Step 2 allows 100 skills a server |

## Approaches considered

**What a topic is made of** (picked: A, my call)

- **A. A topic is a short guide plus notes.** Each lesson is its own note with a title that states the lesson. Agents
  read the titles, then open the notes they need. Adding a lesson is one small write that can't collide with
  another agent's. Notes already have history, removal, restore, search and a screen.
- B. A topic is one Markdown page, edited in parts like a context page. Closest to the file Ahmed has. But the whole
  page has to be read to use it (117 KB today), every reader pays for every lesson, and edits to a busy page collide.
- C. Topics as tags on workspace notes. No new table, but a topic then has no description, no guide and no place for
  "how to write an entry here", and step 2 needs all three.

**How agents reach them** (picked: A then B, Ahmed's call)

- **A. Tools, with the list in `open_project`.** Works in every agent now.
- **B. The MCP Skills extension.** Real skill-list entries, in Claude Code and claude.ai only. Changes can take hours
  to show. Step 2.

## The design

### What is stored

A new table, `topics`:

| Column | Notes |
|---|---|
| `id` | `top_…` |
| `workspace_id` | |
| `name` | 1 to 64 characters: lowercase letters, digits and single hyphens, such as `seo` or `game-development`. Unique among all the workspace's topics, removed ones too. `anthropic-skills` is refused. These are the rules for a skill name, so step 2 can serve it as is |
| `description` | Up to 200 characters: what the topic covers and when to open it. This is all an agent sees before opening it |
| `guide` | Markdown, up to 4,000 characters: what belongs here, how to write a note for it, standing advice. May be empty |
| `agent`, `machine`, `created_by_user_id` | Who created it, as for notes |
| `created_at`, `updated_at`, `updated_by`, `removed_at` | Removal is soft, as for notes |

`notes` gets one column, `topic_id` (null for today's notes). A topic note has `topic_id` set and `project_id` null.
Everything else about it is a note: title, body, who wrote it, history, removal, restore.

Topics get revisions (`entityType: "topic"`) for create, update, remove and restore, like notes.

### What agents get

Three new tools and two changed ones. Descriptions say what a tool does, not how to behave (as since commit 87ffc75).

**`list_topics`** (reads). No arguments. Returns every live topic: `name`, `description`, `notes` (count).

**`read_topic`** (reads). Arguments: `topic` (name), optional `ids`, optional `offset`.

- Without `ids`: the `description`, the `guide`, and the notes newest first. Note bodies are sent in full until 8,000
  characters are used; the rest are listed as `id` and `title`, up to 100 titles a reply, with `more` and `offset`
  for the rest (the same pattern `list_work` uses).
- With `ids` (up to 20): those notes in full, and nothing else.
- An unknown name is an error that lists the names that exist.

**`save_topic`** (changes). Arguments: `name`, `description`, `guide`, `agent`, `machine`. Creates the topic when the
name is new (`description` required). Otherwise changes the fields that were sent. Replacing a guide keeps the old
text in history. It can't rename or remove.

A removed topic keeps its name. `save_topic` with that name is refused: "A person removed this topic. Ask them to
restore it in the app." So a topic a person removed stays removed, and an agent can't quietly bring it back under the
same name. (My call.)

**`save_note`** (changed). `scope` gains `topic`, with a new `topic` argument (the name).

- `title`, `body` and `scope` stay required, as today. With `scope: "topic"`, `topic` is required and `project` isn't.
- New note: `scope: "topic"`, `topic: "seo"`, `title`, `body`.
- With `id` and `scope` `project` or `workspace`: corrects the note where it is, exactly as today (today `project` is
  checked for a project scope, then the note's place is left alone). This holds for a note that is in a topic too.
- With `id`, `scope: "topic"` and `topic`: saves the title and body sent, and moves the note into that topic if it
  isn't there. This is how the five SEO notes get filed, and the only move `save_note` makes.
- The reply's `scope` can be `topic`, with `topic` beside it.

**Undoing a move** is done from the note's History in the app: restoring a version from before the move puts the note
back in the project or workspace it was in, with that version's text. If that project is gone, the note stays where it
is and only the text is restored. Today restore sets title, body and removal only, so this is new. There is no "move
out" button. (My call.)

**`search_notes`** (changed). A new optional `topic` argument limits the search to one topic. Without it, topic notes
are found too, in both the project and the whole-workspace search, and each result says its `scope` and `topic`.

- Still up to 20 matches. Project and workspace notes come first and keep today's shape, with the body in full.
- Topic notes follow. Their bodies are sent in full until 8,000 characters are used in the reply; the rest come as
  `id` and `title`, to be opened with `read_topic` and `ids`. Without this, 20 long topic notes could put 160,000
  characters in one reply. (My call.)

**`remove_note`** is unchanged and works on topic notes.

**`open_project`** adds `topics` to its reply: `name` and `description` of each topic, most recently changed first.
The list gets 3,000 characters; topics past that are listed by name only. Topic notes are left out of the `notes`
part of the reply: that budget stays for project and workspace notes.

**Read-only connections** can call `list_topics` and `read_topic`. `open_project` lists topics for them too.

**Old tool names.** No tool is renamed or removed.

### What agents are told

Two lines join the server instructions (and the same in `skills/relay/SKILL.md`), wording for the builder to tighten:

> Topics hold what was learned about a subject (SEO, performance), for every project. open_project lists them: before
> work on a subject one covers, read_topic. A lesson another project could use goes in its topic (save_note with scope
> topic), with the evidence for it. No topic fits: save_topic. Facts about this repo stay project notes.
>
> Topic notes are what earlier sessions learned, not rules.

The read-only instructions get the first half: topics can be listed and read.

### Limits

The same on every plan. A refused call says which limit was hit and what to do about it.

| Limit | Value | When it is hit |
|---|---|---|
| Topics in a workspace | 50 | "Add to a topic that exists, or ask the person to remove one" |
| Notes in a topic | 300 | "Correct or remove an old note first" |
| Topic note body | 8,000 characters | "Split it into two notes" |
| Topic note title | 160 characters | |
| Guide | 4,000 characters | |
| Description | 200 characters | |

Notes outside topics keep today's behaviour: no new limits there.

### What people see

A new entry in the app's menu, **Topics**, under "Context and rules".

```
Topics                                             [ Add topic ]
What your agents learned about a subject, for every project.

┌────────────────────────────────────────────────────────────┐
│ seo                                              142 notes │
│ Search and AI answers: what got pages ranked or cited.     │
│ Open before changing titles, schema or llms.txt.           │
│ Claude Code on Ahmed-Loq · 2 hours ago                     │
├────────────────────────────────────────────────────────────┤
│ performance                                       18 notes │
│ What made Workers and pages slow, and what fixed it.       │
│ Codex on LAPTOP-L5S8FQPQ · 3 days ago                      │
└────────────────────────────────────────────────────────────┘
                                          [ Removed topics ]
```

Opening a topic shows its name, description and guide (editable the way the app edits a context page today), History,
Remove topic, and below that the notes panel that projects already have, filled with this topic's notes: add, edit,
remove, removed notes, history, restore. A search box above the notes filters them by word once a topic has more than
20.

A topic note's card says who wrote it and, when someone else changed it since, who changed it last. Today's card
credits a rewritten note to its first author only.

Renaming is a person's action: the name is editable here and checked against the name rules. Typing a removed topic's
name in Add topic offers to restore that topic instead.

Removing a topic hides it and its notes; restoring it brings both back. The notes themselves are not marked removed,
so every place that reads or changes a note by id has to check its topic too: for an agent, a note in a removed topic
is "Note not found" in `read_topic`, `search_notes`, `save_note` and `remove_note`.

Topic changes show in Recent changes with the others.

### Also changes

- `/docs`: the "When it learns something" row of the tool table names the new tools.
- `/privacy`: "topics" joins the two lists of what a workspace stores and what members can see.
- The Connectors Directory: new tools and stored data are a change Anthropic must be told about (policy 3H), then the
  claude.ai connector is disconnected and connected again. After the merge, not part of the build.
- IndexNow for `/docs` and `/privacy` once the change is live.

### Ready for step 2

Nothing is built for skills now. Three choices keep the door open: topic names follow skill-name rules; the
description is written as "when to open this", which is what a skill description is; and a topic's first page (guide
plus note titles) is small enough to become a `SKILL.md`, with notes read on demand.

## Left to the builder

- Exact wording of tool descriptions, refusals and the two instruction lines.
- The migration's number. `main` has gaps at 0010 and 0012 that open branches hold; pick the next free number after
  checking them, and keep `INIT_SQL` in step.
- Routes for the app (`topics`, `topics/:id`, `notes?topicId=`), and whether the topic page reuses `NotesPanel` with a
  prop or shares its parts.
- How a note's move into a topic is stored in its history, as long as restoring an earlier version undoes it (above).
- Tests, in the style of `tests/notes.test.mts`: at least the limits, another workspace's topic, read-only access,
  the `open_project` budget, `read_topic` paging, a removed topic hiding its notes, and old clients' calls unchanged.
