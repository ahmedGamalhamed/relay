// Who is told about a change to several tickets.
import type { Notice } from "./notify";
import type { Team } from "./teams";
import type { WorkRow } from "./work";

/** A ticket as it was, and what changed. */
type Told = { number: string; plan: { item: WorkRow; status: string; fields: { assigneeId?: string | null } } };

/**
 * Who is told what. For a single ticket it is what updateWorkItem tells. For several each person gets one notice, and a
 * person whom only one of them concerns gets that one's.
 */
export function noticesFor(entries: Told[], single: boolean, actorId: string, teamOf: (item: WorkRow) => Team | undefined): Notice[] {
  const people = new Map<string, { assigned: Told[]; blocked: Told[] }>();
  const about = (userId: string) => people.get(userId) ?? people.set(userId, { assigned: [], blocked: [] }).get(userId)!;
  for (const entry of entries) {
    const { fields } = entry.plan;
    if (fields.assigneeId) about(fields.assigneeId).assigned.push(entry);
  }
  for (const entry of entries) {
    const { item, status } = entry.plan;
    if (status === "blocked" && item.status !== "blocked") about(item.assigneeId || actorId).blocked.push(entry);
  }
  const one = (title: string, { plan: { item } }: Told) => ({ title, body: item.title, href: `/app/work/${item.id}` });
  const numbers = (tickets: Told[]) => tickets.map(({ number }) => number).join(", ");
  return [...people].flatMap(([userId, { assigned, blocked }]) => {
    if (single || assigned.length + blocked.length === 1) {
      return [...assigned.map((entry) => one("Assigned to you", entry)), ...blocked.map((entry) => one("Work blocked", entry))].map((notice) => ({ userId, ...notice }));
    }
    const many = assigned.length || blocked.length;
    const teams = new Set([...assigned, ...blocked].map(({ plan }) => teamOf(plan.item)?.key));
    const [key] = teams;
    return {
      userId,
      title: `${many} ${many === 1 ? "ticket" : "tickets"} ${assigned.length ? "assigned to you" : "blocked"}`,
      body: assigned.length ? `${numbers(assigned)}${blocked.length ? `\nBlocked: ${numbers(blocked)}` : ""}` : numbers(blocked),
      href: teams.size === 1 && key ? `/app/team/${key}` : "/app",
    };
  });
}
