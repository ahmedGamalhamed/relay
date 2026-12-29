// What a board is narrowed to: how its address says that, which cards it leaves, and what a new ticket takes from it.
import { CLOSED_STATUSES, FILTER_CHOICES, FILTER_LIMITS, parseNumber, PRIORITIES, WORK_TYPES, type Filter } from "@relay/shared";
import type { Change } from "../../lib/change-request.ts";
import { capitalize } from "../logic.ts";
import type { Card } from "../types.ts";

export type Choice = (typeof FILTER_CHOICES)[number];

/** A repo's page is one repo already, and `repo` in its address means nothing. */
const choicesOn = (onRepo: boolean) => FILTER_CHOICES.filter((name) => !onRepo || name !== "repo");

/** The words to find. The server refuses more than it can search for. */
const wordsOf = (find = "") => [...new Set(find.slice(0, FILTER_LIMITS.find).split(/\s+/).filter(Boolean))].slice(0, FILTER_LIMITS.words);
const few = (chosen: string[] = []) => [...new Set(chosen.filter(Boolean))].slice(0, FILTER_LIMITS.choices);

/** The filter in an address. Choices that nobody knows any more are kept, so that they can be seen and removed. */
export function readFilter(params: URLSearchParams, onRepo = false): Filter {
  const chosen = choicesOn(onRepo).map((name) => [name, few(params.getAll(name))]);
  return { find: wordsOf(params.get("find") ?? "").join(" "), ...Object.fromEntries(chosen), agent: params.get("agent") === "true" };
}

/** The address's query with this filter in place of the one it had. The rest of it stays. */
export function writeFilter(params: URLSearchParams, filter: Filter, onRepo = false): URLSearchParams {
  const next = new URLSearchParams(params);
  const names = choicesOn(onRepo);
  for (const name of ["find", ...names, "agent"]) next.delete(name);
  const words = wordsOf(filter.find);
  if (words.length) next.set("find", words.join(" "));
  for (const name of names) for (const value of few(filter[name])) next.append(name, value);
  if (filter.agent) next.set("agent", "true");
  return next;
}

/** A filter as text, for the server. Two that ask for the same have the same, and one that is off has none. */
export const queryOf = (filter: Filter, onRepo = false) => writeFilter(new URLSearchParams(), filter, onRepo).toString();

const isNumbered = ({ number }: Card, find: string) => {
  if (!number) return false;
  if (/^\s*\d+\s*$/.test(find)) return Number(number.split("-")[1]) === Number(find);
  const named = parseNumber(find);
  return named !== null && number === `${named.key}-${named.number}`;
};

/**
 * Whether a filter leaves a card, by the rules of `readClosed` on the server. Only the server knows the numbers that a
 * ticket had before.
 */
export function matches(card: Card, { find = "", agent, ...choices }: Filter): boolean {
  const { state } = card;
  if (agent && (CLOSED_STATUSES.includes(card.status) || !(state?.kind === "agent" || (state?.kind === "blocked" && state.claimed)))) return false;
  const values = { type: card.type, priority: card.priority, person: card.assigneeId || "none", repo: card.repoId || "none" };
  if (FILTER_CHOICES.some((name) => choices[name]?.length && !choices[name].some((value) => value === values[name]))) return false;
  const title = card.title.toLowerCase();
  return wordsOf(find).every((word) => title.includes(word.toLowerCase())) || isNumbered(card, find);
}

/** The filter with this choice, or without it when it was there. */
export function toggled(filter: Filter, key: Choice | "agent", value: string): Filter {
  if (key === "agent") return { ...filter, agent: !filter.agent };
  const chosen = filter[key] ?? [];
  return { ...filter, [key]: chosen.includes(value) ? chosen.filter((one) => one !== value) : [...chosen, value] };
}

/** By id. */
export type Names = { people: Map<string, string>; repos: Map<string, string> };

const titles: Record<Choice, string> = { type: "Type", priority: "Priority", person: "Person", repo: "Repo" };

/** What a choice is called. Someone who left, or a repo that was removed, has no name any more. */
export function choiceName(key: Choice, value: string, { people, repos }: Names): string {
  if (key === "person") return value === "none" ? "Nobody" : (people.get(value) ?? "Unknown");
  if (key === "repo") return value === "none" ? "No repo" : (repos.get(value) ?? "Unknown");
  const known: readonly string[] = key === "type" ? WORK_TYPES : PRIORITIES;
  return known.includes(value) ? capitalize(value) : "Unknown";
}

export type Chip = { key: Choice | "agent"; value: string; label: string };

/** Each choice, to show and to remove. What is typed in Find has its own field. */
export function chips(filter: Filter, names: Names): Chip[] {
  const chosen = FILTER_CHOICES.flatMap((key) => (filter[key] ?? []).map((value) => ({ key, value, label: `${titles[key]}: ${choiceName(key, value, names)}` })));
  return [...chosen, ...(filter.agent ? [{ key: "agent" as const, value: "true", label: "An agent is on it" }] : [])];
}

/** What a new ticket takes from the filters of the board it is made on. Null is nobody, or no repo. */
export type Given = Partial<Pick<Change, "priority" | "assigneeId" | "repoId">> & { type?: string };

/** Only filters with one choice say what is wanted. A type or a priority that doesn't exist can't be given to a ticket. */
export function fromFilter({ type, priority, person, repo }: Filter): Given {
  const only = (chosen: string[] = [], known: readonly string[] = chosen) => (chosen.length === 1 && known.includes(chosen[0]) ? chosen[0] : undefined);
  const orNone = (value: string) => (value === "none" ? null : value);
  const given = { type: only(type, WORK_TYPES), priority: only(priority, PRIORITIES), assigneeId: only(person), repoId: only(repo) };
  return {
    ...(given.type && { type: given.type }),
    ...(given.priority && { priority: given.priority }),
    ...(given.assigneeId && { assigneeId: orNone(given.assigneeId) }),
    ...(given.repoId && { repoId: orNone(given.repoId) }),
  };
}

/** The filter of the tickets that an address shows. Empty where it shows none, also on a repo's tab without tickets. */
export function filterAt(pathname: string, search: string): Filter {
  const [, page] = pathname.match(/^\/app\/(team|repos)\/[^/]+\/?$/) ?? [];
  const params = new URLSearchParams(search);
  if (!page || (page === "repos" && ["github", "context", "notes"].includes(params.get("tab") ?? ""))) return {};
  return readFilter(params, page === "repos");
}

/** Where a repo's Issues tab went, for an address from before. Null for any other address. */
export function fromIssuesTab(search: string): string | null {
  const params = new URLSearchParams(search);
  if (params.get("tab") !== "issues") return null;
  params.delete("tab");
  return `?${writeFilter(params, { ...readFilter(params, true), type: ["issue"] }, true)}`;
}

/** The filter as the person has it. Its address follows a moment later, so `sent` are the queries that are on their way there. */
export type Own = { filter: Filter; seen: string; sent: string[] };

/** After the address changed. One that the page didn't send, as with Back, takes the place of what the person has. */
export function followAddress(own: Own, query: string, inAddress: Filter): Own {
  if (query === own.seen) return own;
  const at = own.sent.indexOf(query);
  return at < 0 ? { filter: inAddress, seen: query, sent: [] } : { ...own, seen: query, sent: own.sent.slice(at + 1) };
}
