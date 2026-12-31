// How a person wants to see a board: one set for each page, kept in this browser. Only what they chose is kept, so the rest
// still follows the workspace.
import type { Order } from "./order.ts";

export const LAYOUTS = ["board", "list"] as const;
export const ROWS = ["none", "person", "priority", "repo"] as const;
export const SHOWN = ["type", "priority", "person", "repo"] as const;
const ORDERS: readonly Order[] = ["shared", "priority", "newest", "updated"];

export type Shown = (typeof SHOWN)[number];
export type Prefs = {
  layout: (typeof LAYOUTS)[number];
  order: Order;
  rows: (typeof ROWS)[number];
  /** On each card. */
  show: Shown[];
  /** The rows that are closed, by `rowId`. */
  collapsed: string[];
  /** The column that was looked at last where there is room for one, by its id. */
  column?: string;
};

const KEY = "board-display";
const MOST_PAGES = 50;
const MOST_ROWS = 100;

const prefsOf = (userId: string) => `${userId}/`;
/** Whose page this is, and which one, by their ids. So another account on this computer has its own. */
export const prefsPage = (userId: string, page: { team: string } | { repo: string }) => prefsOf(userId) + ("team" in page ? `team/${page.team}` : `repo/${page.repo}`);

/** `shared`: the board has its team's order. */
export const firstPrefs = ({ shared, manyRepos }: { shared: boolean; manyRepos: boolean }): Prefs => ({
  layout: "board",
  order: shared ? "shared" : "updated",
  rows: "none",
  show: ["type", "priority", "person", ...(manyRepos ? (["repo"] as const) : [])],
  collapsed: [],
});

/** The newest first. A browser can refuse storage, and then there are none. */
function readAll(): [page: string, kept: Partial<Prefs>][] {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(all) ? all.filter((one) => Array.isArray(one) && one[1] && typeof one[1] === "object") : [];
  } catch {
    return [];
  }
}

/** What was chosen for a page, as it was kept. */
export const keptPrefs = (page: string): Partial<Prefs> => readAll().find(([one]) => one === page)?.[1] ?? {};

/** All settings of a page. One that was never chosen, or that this page can't have, is as in `defaults`. */
export function fittingPrefs({ layout, order, rows, show, collapsed, column }: Partial<Prefs>, defaults: Prefs): Prefs {
  const oneOf = <T>(value: T | undefined, known: readonly T[], first: T) => (value !== undefined && known.includes(value) ? value : first);
  return {
    layout: oneOf(layout, LAYOUTS, defaults.layout),
    order: oneOf(order, defaults.order === "shared" ? ORDERS : ORDERS.filter((one) => one !== "shared"), defaults.order),
    rows: oneOf(rows, ROWS, defaults.rows),
    show: Array.isArray(show) ? SHOWN.filter((one) => show.includes(one)) : defaults.show,
    collapsed: Array.isArray(collapsed) ? collapsed.filter((one) => typeof one === "string") : defaults.collapsed,
    ...(typeof column === "string" && { column }),
  };
}

export const readPrefs = (page: string, defaults: Prefs): Prefs => fittingPrefs(keptPrefs(page), defaults);

/** Adds to what was chosen for a page. */
export function keepPrefs(page: string, change: Partial<Prefs>) {
  const all = readAll();
  const kept: Partial<Prefs> = { ...all.find(([one]) => one === page)?.[1], ...change };
  // The rows that were closed last. A person who left never comes back to be opened again.
  if (Array.isArray(kept.collapsed)) kept.collapsed = kept.collapsed.slice(-MOST_ROWS);
  try {
    localStorage.setItem(KEY, JSON.stringify([[page, kept], ...all.filter(([one]) => one !== page)].slice(0, MOST_PAGES)));
  } catch {
    // Full, or refused. The page keeps them until it is loaded again.
  }
}

/** For signing out. Another account in this browser keeps its own. */
export function forgetPrefs(userId: string) {
  const others = readAll().filter(([page]) => typeof page === "string" && !page.startsWith(prefsOf(userId)));
  try {
    if (others.length) localStorage.setItem(KEY, JSON.stringify(others));
    else localStorage.removeItem(KEY);
  } catch {
    // Refused, so there is nothing in it.
  }
}

/** The orders that a board can have, with their names. A workspace with one team never says "team". */
export function orderNames({ shared, manyTeams }: { shared: boolean; manyTeams: boolean }): [Order, string][] {
  return [
    ...(shared ? ([["shared", manyTeams ? "Your team's order" : "Your order"]] as [Order, string][]) : []),
    ["priority", "Priority"],
    ["newest", "Newest"],
    ["updated", "Last updated"],
  ];
}
