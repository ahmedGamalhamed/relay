import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { notifications, users } from "../db/schema";
import { sendEmail } from "./email";
import { id, now } from "./ids";

export async function notifyUser(
  db: Db,
  input: {
    workspaceId: string;
    userId: string | null | undefined;
    title: string;
    body: string;
    href: string;
  },
) {
  if (!input.userId) return;
  await db.insert(notifications).values({
    id: id("ntf"),
    workspaceId: input.workspaceId,
    userId: input.userId,
    title: input.title,
    body: input.body,
    href: input.href,
    readAt: null,
    createdAt: now(),
  });
  const user = await db.select().from(users).where(eq(users.id, input.userId)).get();
  if (!user?.email) return;
  const origin = env.PUBLIC_APP_URL || "";
  await sendEmail({
    to: user.email,
    subject: input.title,
    text: `${input.body}\n\n${origin}${input.href}`,
  });
}
