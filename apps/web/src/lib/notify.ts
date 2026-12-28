import { env } from "cloudflare:workers";
import { inArray } from "drizzle-orm";
import type { Db } from "../db";
import { notifications, users } from "../db/schema";
import { sendEmail } from "./email";
import { id, idList, now } from "./ids";

export type Notice = { userId: string; title: string; body: string; href: string };

/** Saves these notices and emails each to its person. An email that can't be sent changes nothing else: see sendEmail. */
export async function notifyUsers(db: Db, workspaceId: string, notices: Notice[]) {
  if (!notices.length) return;
  const rows = notices.map((notice) => ({ ...notice, id: id("ntf"), workspaceId, readAt: null, createdAt: now() }));
  const [people] = await db.batch([
    db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.id, idList(notices.map((notice) => notice.userId)))),
    ...rows.map((row) => db.insert(notifications).values(row)),
  ]);
  const origin = env.PUBLIC_APP_URL || "";
  await Promise.all(
    notices.map(async ({ userId, title, body, href }) => {
      const to = people.find((person) => person.id === userId)?.email;
      if (to) await sendEmail({ to, subject: title, text: `${body}\n\n${origin}${href}` });
    }),
  );
}

export async function notifyUser(db: Db, { workspaceId, userId, ...notice }: Omit<Notice, "userId"> & { workspaceId: string; userId: string | null | undefined }) {
  if (userId) await notifyUsers(db, workspaceId, [{ userId, ...notice }]);
}
