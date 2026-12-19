import type { Db } from "../db";
import { activity } from "../db/schema";
import { id, now } from "./ids";

export async function recordActivity(
  db: Db,
  input: {
    workspaceId: string;
    workItemId: string;
    actorName: string;
    kind: string;
    body: string;
  },
) {
  await db.insert(activity).values({
    id: id("act"),
    workspaceId: input.workspaceId,
    workItemId: input.workItemId,
    actorName: input.actorName,
    kind: input.kind,
    body: input.body,
    createdAt: now(),
  });
}
