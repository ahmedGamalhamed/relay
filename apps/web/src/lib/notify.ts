import type { Db } from "../db";
import { notifications } from "../db/schema";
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
}
