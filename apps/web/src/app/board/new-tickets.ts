// The titles that a person types at the top of a column, until the board has their tickets. They are kept outside their
// fields, as in `renames.ts`, so another layout, another column on a phone or another page loses nothing. Only in memory.
import { inQuotes, newId, type InRow, type Made } from "./adding.ts";
import type { Given } from "./filters.ts";

export type NewTicket = {
  key: number;
  /** Of the ticket that it becomes. The same with every try, so that the server makes only one. */
  id: string;
  title: string;
  /** `failed` ones wait for the person, who can change them. `saved` ones stand for their cards until the board has those. */
  state: "waiting" | "failed" | "saved";
  why: string | null;
  savedAt?: number;
  made?: Made;
  /** The workspace that it was typed in. It is never sent for another one, whatever its page is by then. */
  workspaceId: string;
  /** Where it goes, with what the row and the filters gave it when it was typed. */
  page: AddPage;
};

/** One for each column of a page. */
export type Box = {
  isOpen: boolean;
  isFocused: boolean;
  /** Goes up each time that it is opened, also when it is open already. */
  turn: number;
  /** Of the next ticket, as typed. */
  title: string;
  /** Where it was opened, with rows on. */
  row: InRow | null;
  /** The last one first, as they will be in the column. */
  tickets: NewTicket[];
};

export type AddPage = {
  /** The board, as the server is asked for it. */
  address: string;
  workspaceId: string;
  /** The column's name. */
  column: string;
  /** What its tickets get besides the title. */
  given: Given;
  /** Saves a ticket. When it has saved one with this id before, it gives that one. */
  post: (title: string, id: string, workspaceId: string) => Promise<Made>;
  onSaved: (ticket: Made) => void;
  /** No box on screen says this. */
  onFailed: (text: string) => void;
  /** What was said isn't true any more, or the box says it. */
  onFine: () => void;
};

const boxes = new Map<string, Box>();
const fields = new Map<string, number>(); // How often a box is on screen. In another layout, the new one comes as the old one goes.
const told = new Set<string>(); // The boxes whose failures were said somewhere else.
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((hear) => hear());
let lastKey = 0;
let last: Promise<unknown> = Promise.resolve();

export function onNew(hear: () => void) {
  listeners.add(hear);
  return () => void listeners.delete(hear);
}

const EMPTY: Box = { isOpen: false, isFocused: false, turn: 0, title: "", row: null, tickets: [] };
const asTicket = (title: string, page: AddPage): NewTicket => ({ key: ++lastKey, id: newId(), title, state: "failed", why: null, workspaceId: page.workspaceId, page });
const isBlank = ({ title }: { title: string }) => !title.trim();
const isShown = (name: string) => (fields.get(name) ?? 0) > 0;

/** A box with nothing in it is none. */
function put(name: string, what: Partial<Box>) {
  const box = { ...(boxes.get(name) ?? EMPTY), ...what };
  if (box.isOpen || box.title || box.tickets.length) boxes.set(name, box);
  else boxes.delete(name);
  tell();
}

function find(key: number): [name: string, ticket: NewTicket] | null {
  for (const [name, { tickets }] of boxes) {
    const ticket = tickets.find((one) => one.key === key);
    if (ticket) return [name, ticket];
  }
  return null;
}
function change(key: number, what: Partial<NewTicket>) {
  const [name] = find(key)!;
  put(name, { tickets: boxes.get(name)!.tickets.map((one) => (one.key === key ? { ...one, ...what } : one)) });
}
function take(keep: (ticket: NewTicket) => boolean) {
  for (const [name, { tickets }] of [...boxes]) {
    const left = tickets.filter(keep);
    if (left.length < tickets.length) put(name, { tickets: left });
  }
}

/** Says what isn't saved where no box does. */
function sayWhy(name: string) {
  const failed = boxes.get(name)?.tickets.filter(({ state, why }) => state === "failed" && why !== null) ?? [];
  if (!failed.length || isShown(name)) return;
  const [{ title, why, page }] = failed;
  told.add(name);
  page.onFailed(`${failed.length === 1 ? `${inQuotes(title)} wasn't` : `${failed.length} tickets weren't`} added to ${page.column}. ${why}`);
}

function fail(key: number, what: Partial<NewTicket>) {
  change(key, { state: "failed", ...what });
  sayWhy(find(key)![0]);
}

/** Whether the title is this ticket. When it was changed since, the person has to say what they want. */
function settle(ticket: NewTicket, made: Made): boolean {
  if (made.title === ticket.title.trim()) {
    change(ticket.key, { state: "saved", why: null, savedAt: performance.now(), made });
    ticket.page.onSaved(made);
    return true;
  }
  fail(ticket.key, { id: newId(), why: `It was added as ${made.number ?? "a ticket"} ${inQuotes(made.title)} after all. Try again to add this too.` });
  return false;
}

async function send(key: number) {
  const ticket = find(key)?.[1];
  if (!ticket) return; // The person signed out meanwhile.
  try {
    const made = await ticket.page.post(ticket.title.trim(), ticket.id, ticket.workspaceId);
    const now = find(key)?.[1];
    if (now) settle(now, made);
  } catch (cause) {
    if (find(key)) fail(key, { why: cause instanceof Error ? cause.message : "Something went wrong. Try again." });
  }
}

/** One after the other: each goes to the top of its column, so another order would be another order there. */
function queue(key: number) {
  last = last.then(() => send(key));
}

export function boxOf(name: string) {
  const get = () => boxes.get(name) ?? null;
  const box = () => get() ?? EMPTY;
  const putTicket = (ticket: NewTicket) => put(name, { tickets: [ticket, ...box().tickets] });
  return {
    get,
    /** What was typed before is still in it. */
    open: (row: InRow | null) => put(name, { isOpen: true, isFocused: true, turn: box().turn + 1, row }),
    focus: () => box().isFocused || put(name, { isFocused: true }),
    /** Focus went elsewhere, so the box doesn't ask for it when it comes back on screen. */
    blur: () => get() && put(name, { isFocused: false }),
    type: (title: string) => put(name, { title }),
    /** Enter: the box is empty for the next one at once. */
    add(page: AddPage) {
      if (isBlank(box())) return;
      const ticket: NewTicket = { ...asTicket(box().title.trim(), page), state: "waiting" };
      put(name, { title: "", tickets: [ticket, ...box().tickets] });
      queue(ticket.key);
    },
    edit: (key: number, title: string) => find(key)?.[1].state === "failed" && change(key, { title }),
    /** Sends one that wasn't saved once more. `page` is where it goes now, as what it was going to can be gone. */
    again(key: number, page: AddPage) {
      const ticket = find(key)?.[1];
      if (ticket?.state !== "failed" || isBlank(ticket)) return;
      change(key, { state: "waiting", why: null, page });
      queue(key);
    },
    /** Takes one away that wasn't saved, and gives it for `putBack`. */
    discard(key: number) {
      const ticket = find(key)?.[1];
      take((one) => one.key !== key);
      return ticket;
    },
    putBack: putTicket,
    /** The person went on to something else. A title stays where it is. */
    leave: () => put(name, { isFocused: false, isOpen: box().isOpen && !isBlank(box()) }),
    /** Escape. Gives the title that was in it. */
    close() {
      const { title } = box();
      put(name, { isOpen: false, isFocused: false, title: "" });
      return title.trim();
    },
    /** Brings a title back that `close` gave. */
    restore(title: string, page: AddPage) {
      if (!isBlank(box())) putTicket(asTicket(title, page));
      else put(name, { isOpen: true, isFocused: true, turn: box().turn + 1, title });
    },
    /** It is on screen. */
    shown(page?: AddPage) {
      fields.set(name, (fields.get(name) ?? 0) + 1);
      if (told.delete(name)) page?.onFine();
    },
    /** It isn't any more. */
    gone() {
      fields.set(name, fields.get(name)! - 1);
      queueMicrotask(() => {
        if (isShown(name) || !get()) return;
        if (isBlank(box())) put(name, { isOpen: false, isFocused: false });
        sayWhy(name);
      });
    },
  };
}

/** A board came from the server, asked for at `askedAt`, by performance.now. */
export function boardCame(address: string, askedAt: number, cards: Made[]) {
  const there = new Map(cards.map((card) => [card.id, card]));
  for (const [name, { tickets }] of [...boxes]) {
    for (const ticket of tickets) {
      const made = ticket.state === "failed" && there.get(ticket.id); // It was saved, and only the answer got lost.
      if (!made || !settle(ticket, made)) continue;
      take(({ key }) => key !== ticket.key);
      if (!boxes.get(name)?.tickets.some(({ state }) => state === "failed") && told.delete(name)) ticket.page.onFine();
    }
  }
  // Someone closed it or moved it to another team before this board was asked for.
  take(({ savedAt, page, id }) => savedAt === undefined || page.address !== address || savedAt >= askedAt || there.has(id));
}

/** The page shows these tickets now, so nothing has to stand for them. */
export const dropShown = (ids: Set<string>) => take(({ made }) => !made || !ids.has(made.id));

/** The boxes of a page that are open, as `column:by:key`. A text, so that it is the same while they are. */
export const openBoxes = (page: string) =>
  [...boxes].flatMap(([name, { row }]) => (name.startsWith(`${page} `) ? [`${name.slice(page.length + 1)}:${row?.by ?? "none"}:${row?.key ?? ""}`] : [])).join(" ");

/** The columns of a page are these now. What was typed in one that is gone goes on in `fallback`, whose pages `pageOf` makes. */
export function moveBoxes(page: string, columnIds: string[], fallback: string, pageOf: (row: InRow | null, given?: Given) => AddPage) {
  const to = `${page} ${fallback}`;
  for (const [name, { title, row, isFocused, tickets }] of [...boxes]) {
    if (!name.startsWith(`${page} `) || columnIds.includes(name.slice(page.length + 1))) continue;
    if (told.delete(name)) tickets[0]?.page.onFine();
    boxes.delete(name);
    const there = boxes.get(to) ?? EMPTY;
    const isTyped = !isBlank({ title });
    const isFree = isBlank(there);
    const goesOn = isTyped || (isFocused && tickets.length > 0);
    put(to, {
      isOpen: there.isOpen || goesOn,
      ...(goesOn && isFree && { title, row, isFocused, turn: there.turn + 1 }),
      tickets: [
        ...(isTyped && !isFree ? [asTicket(title, pageOf(row))] : []),
        ...tickets.map((one) => ({ ...one, page: pageOf(null, one.page.given) })),
        ...there.tickets,
      ],
    });
    queueMicrotask(() => sayWhy(to)); // By then its box is on screen, if it will be.
  }
}

const isUnsaved = (box: Box) => !isBlank(box) || box.tickets.some(({ state }) => state !== "saved");
/** Of each title that isn't a ticket yet, whether it is on its way. Of those that wait, one is: they go one after the other. */
export function unsavedTitles(): boolean[] {
  const all = [...boxes.values()];
  const waiting = all.flatMap(({ tickets }) => tickets.filter(({ state }) => state === "waiting"));
  const failed = all.flatMap(({ tickets }) => tickets.filter(({ state }) => state === "failed"));
  return [...waiting.map((_, i) => i === 0), ...failed.map(() => false), ...all.filter((box) => !isBlank(box)).map(() => false)];
}
export const holdsTitles = (name: string) => isUnsaved(boxes.get(name) ?? EMPTY);

/** When someone signs out or changes the workspace. What still waits isn't sent for whoever is next. */
export function forgetTitles() {
  boxes.clear();
  told.clear();
  last = Promise.resolve(); // Not behind an answer that is still to come.
  tell();
}
