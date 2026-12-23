# Add and edit in popups

Date: 2026-12-23
Status: approved by Ahmed 2026-12-23
Ticket: wrk_4e37decc-23bf-4dd5-9ec0-2f986061a150

## Why

Ahmed asked for adding rules, notes "and similar interactions" to open a popup. Today some forms sit in the page, some open
inside it, and Add rule and Add page save a blank "New rule" or "New context" at once, so agents can receive an empty rule.

## What changes

| Where | After |
|---|---|
| Rules, context pages, notes | Add opens a popup. Nothing is saved until Save |
| An existing rule, page or note | A card to read, with Edit, which opens the same popup. It sends only the fields that changed |
| Project board, list and issues | Add work or Add issue button, then a popup |
| Leave a handoff | Button on the ticket, then a popup |
| Create token, invite teammate | Popup, which then shows the token or the invite link to copy |
| Capture, New project, Edit project | Already popups. They use the shared form, so they close by the same rules. Edit project now sends only what changed too |

## What stays in the page

Comments, a ticket's details, and the status, priority, assignee and filter menus. They're used while reading.

## How a popup behaves

- Once something is typed, clicking outside doesn't close it. Escape, the X and Cancel do.
- While it's saving, nothing closes it. If saving fails it stays open, with the text and the reason.
- A new token can't be shown again, so clicking outside doesn't close that step either.
- Focus starts in the first field, and goes back to the button that opened the popup.

## Approaches

- **A. One shared form popup over the existing `Dialog` (picked).** Every form gets the same buttons, errors and closing rules.
- B. A popup written separately in each screen. Less to agree on, but the closing rules would drift apart.
- C. A component library. The redesign already chose the browser's own `<dialog>`.

## Build steps

1. `changedFields` in `app/logic.ts`, tested. `keep` and `busy` on `components/ui/Dialog.tsx`, and focus going back.
2. `app/FormDialog.tsx`: Cancel, the save button, the error and the closing rules.
3. `app/entries.tsx`: the card and the popup for rules, pages and notes. Use them in `ContextScreen` and `NotesPanel`.
4. Move the forms in `Overlays`, `ProjectScreen`, `WorkScreen` and `SettingsScreen`.
5. `pnpm test`, type check, `pnpm run build`, then every popup in the browser, on a computer and a phone width.
