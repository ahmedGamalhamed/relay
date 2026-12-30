// The titles that a person types at the top of a column, until the board has their tickets. They are kept outside their
// fields, as in `renames.ts`, so another layout, another column on a phone or another page loses nothing. Only in memory.
import { isLost } from "./changes.ts";
import { inQuotes, type InRow, type Made } from "./adding.ts";

export type NewTicket = {
  key: number;
  title: string;
  /** `failed` ones wait for the person, who can change them. `saved` ones stand for their cards until the board has those. */
  state: "waiting" | "failed" | "saved";
  why: string | null;
  /** Titles that were sent and got no answer. The ticket can be there all the same. */
  unanswered: string[];
  failedAt?: number;
  savedAt?: number;
  /** The tickets that the board had before this one was sent. */
  known?: Set<string>;
  made?: Made;
  /** From when it was added, as the row and the filters can be others by the time that it is sent. */
  page?: AddPage;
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
  /** The column's name. */
  column: string;
  post: (title: string) => Promise<Made>;
  /** Gets the tickets that are on the board now. */
  look: () => Promise<Made[]>;
  onSaved: (ticket: Made) => void;
  /** No box on screen says this. */
  onFailed: (text: string) => void;
  /** What was said isn't true any more, or the box says it. */
  onFine: () => void;
};

const boxes = new Map<string, Box>();
const fields = new Map<string, number>(); // How often a box is on screen. In another layout, the new one comes as the old one goes.
const told = new Set<string>(); // The boxes whose failures were said somewhere else.
const onBoards = new Map<string, Set<string>>(); // The tickets that each board had when it was loaded last.
const claimed = new Set<string>(); // Tickets that a title is known to have become.
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((hear) => hear());
let lastKey = 0;
let last: Promise<unknown> = Promise.resolve();

export function onNew(hear: () => void) {
  listeners.add(hear);
  return () => void listeners.delete(hear);
}

const EMPTY: Box = { isOpen: false, isFocused: false, turn: 0, title: "", row: null, tickets: [] };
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

/** The ticket that a title became although no answer came, among those of a board. */
const arrived = ({ unanswered, known }: NewTicket, there: Made[]) => there.find(({ id, title }) => unanswered.includes(title) && !known?.has(id) && !claimed.has(id));

/** Says what isn't saved where no box does. */
function sayWhy(name: string) {
  const failed = boxes.get(name)?.tickets.filter(({ state, why }) => state === "failed" && why !== null) ?? [];
  if (!failed.length || isShown(name)) return;
  const [{ title, why, page }] = failed;
  told.add(name);
  page?.onFailed(`${failed.length === 1 ? `${inQuotes(title)} wasn't` : `${failed.length} tickets weren't`} added to ${page.column}. ${why}`);
}

function fail(key: number, what: Partial<NewTicket>) {
  change(key, { state: "failed", failedAt: performance.now(), ...what });
  sayWhy(find(key)![0]);
}

/** Whether the title is this ticket. When it was changed since, the person has to say what they want. */
function settle(ticket: NewTicket, made: Made): boolean {
  claimed.add(made.id);
  if (made.title === ticket.title.trim()) {
    change(ticket.key, { state: "saved", why: null, unanswered: [], savedAt: performance.now(), made });
    ticket.page!.onSaved(made);
    return true;
  }
  fail(ticket.key, { unanswered: [], why: `It was added as ${made.number ?? "a ticket"} ${inQuotes(made.title)} after all. Try again to add this too.` });
  return false;
}

async function send(key: number) {
  const ticket = find(key)?.[1];
  if (!ticket) return; // The person signed out meanwhile.
  const page = ticket.page!;
  const title = ticket.title.trim();
  let isSent = false;
  try {
    if (ticket.unanswered.length) {
      const there = arrived(ticket, await page.look());
      if (!find(key)) return;
      if (there) return void settle(ticket, there);
    }
    change(key, { known: ticket.known ?? new Set(onBoards.get(page.address)) });
    isSent = true;
    const made = await page.post(title);
    if (find(key)) settle(find(key)![1], made);
  } catch (cause) {
    if (!find(key)) return;
    fail(key, { why: cause instanceof Error ? cause.message : "Something went wrong. Try again.", ...(isSent && isLost(cause) && { unanswered: [...ticket.unanswered, title] }) });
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
  const asTicket = (title: string, page?: AddPage): NewTicket => ({ key: ++lastKey, title, state: "failed", why: null, unanswered: [], page });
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
    /** Sends one that wasn't saved once more. With `page` for one that has none from before. */
    again(key: number, page?: AddPage) {
      const ticket = find(key)?.[1];
      if (ticket?.state !== "failed" || isBlank(ticket)) return;
      change(key, { state: "waiting", why: null, page: ticket.page ?? page });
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
    gone(page: AddPage) {
      fields.set(name, fields.get(name)! - 1);
      queueMicrotask(() => {
        if (isShown(name) || !get()) return;
        if (isBlank(box())) put(name, { isOpen: false, isFocused: false });
        if (box().tickets.some((one) => !one.page)) put(name, { tickets: box().tickets.map((one) => ({ ...one, page: one.page ?? page })) });
        sayWhy(name);
      });
    },
  };
}

/** A board came from the server, asked for at `askedAt`, by performance.now. */
export function boardCame(address: string, askedAt: number, cards: Made[]) {
  onBoards.set(address, new Set(cards.map(({ id }) => id)));
  const here = [...boxes.values()].flatMap(({ tickets }) => tickets).filter(({ page }) => page?.address === address);
  for (const ticket of here) {
    if (ticket.state !== "failed" || !ticket.unanswered.length || ticket.failedAt! >= askedAt) continue;
    const there = arrived(ticket, cards);
    const name = find(ticket.key)![0];
    if (!there || !settle(ticket, there)) continue;
    take(({ key }) => key !== ticket.key);
    if (!boxes.get(name)?.tickets.some(({ state }) => state === "failed") && told.delete(name)) ticket.page!.onFine();
  }
  // Someone closed it or moved it to another team before this board was asked for.
  take(({ savedAt, page, made }) => savedAt === undefined || page!.address !== address || savedAt >= askedAt || onBoards.get(address)!.has(made!.id));
}

/** The page shows these tickets now, so nothing has to stand for them. */
export const dropShown = (ids: Set<string>) => take(({ made }) => !made || !ids.has(made.id));

/** The boxes of a page that are open, as `column:by:key`. A text, so that it is the same while they are. */
export const openBoxes = (page: string) =>
  [...boxes].flatMap(([name, { row }]) => (name.startsWith(`${page} `) ? [`${name.slice(page.length + 1)}:${row?.by ?? "none"}:${row?.key ?? ""}`] : [])).join(" ");

/** The columns of a page are these now. What was typed in one that is gone goes on in `fallback`. */
export function moveBoxes(page: string, columnIds: string[], fallback: string) {
  for (const [name, { title, tickets }] of [...boxes]) {
    if (!name.startsWith(`${page} `) || columnIds.includes(name.slice(page.length + 1))) continue;
    boxes.delete(name);
    const to = `${page} ${fallback}`;
    const there = boxes.get(to) ?? EMPTY;
    const isTaken = !isBlank(there) && title.trim() !== "";
    put(to, {
      isOpen: there.isOpen || title.trim() !== "",
      title: isTaken ? there.title : title || there.title,
      tickets: [...(isTaken ? [{ key: ++lastKey, title, state: "failed" as const, why: null, unanswered: [] }] : []), ...tickets, ...there.tickets],
    });
  }
}

/** Also of a ticket that is still on its way. */
export const hasUnsavedTitles = () => [...boxes.values()].some((box) => !isBlank(box) || box.tickets.some(({ state }) => state !== "saved"));

/** When someone signs out or changes the workspace. What still waits isn't sent for whoever is next. */
export function forgetTitles() {
  boxes.clear();
  told.clear();
  onBoards.clear();
  claimed.clear();
  last = Promise.resolve(); // Not behind an answer that is still to come.
  tell();
}
