import { and, eq } from "drizzle-orm";
import type { Db } from "../db";
import { contextPages, rules } from "../db/schema";
import { id, now } from "./ids";
import { recordRevision, type Who } from "./revisions";

export type ContextRow = typeof contextPages.$inferSelect;
export type RuleRow = typeof rules.$inferSelect;

// With an id, fields left out keep their current value (the app saves one field at a time).
export async function writeContext(
  db: Db,
  workspaceId: string,
  input: { id?: string; title?: string; body?: string; projectId?: string | null },
  who: Who,
): Promise<ContextRow> {
  if (input.id) {
    const old = await db
      .select()
      .from(contextPages)
      .where(and(eq(contextPages.id, input.id), eq(contextPages.workspaceId, workspaceId)))
      .get();
    if (!old) throw new Error("Context page not found");
    const next = { title: input.title ?? old.title, body: input.body ?? old.body, updatedAt: now() };
    await recordRevision(db, {
      workspaceId,
      projectId: old.projectId,
      entityType: "context",
      entityId: old.id,
      action: "update",
      title: next.title,
      before: old,
      who,
    });
    await db.update(contextPages).set(next).where(eq(contextPages.id, old.id));
    return { ...old, ...next };
  }
  if (!input.title) throw new Error("Title is required");
  const page: ContextRow = {
    id: id("ctx"),
    workspaceId,
    projectId: input.projectId || null,
    title: input.title,
    body: input.body ?? "",
    updatedAt: now(),
  };
  await db.insert(contextPages).values(page);
  await recordRevision(db, {
    workspaceId,
    projectId: page.projectId,
    entityType: "context",
    entityId: page.id,
    action: "create",
    title: page.title,
    before: null,
    who,
  });
  return page;
}

export async function writeRule(
  db: Db,
  workspaceId: string,
  input: { id?: string; title?: string; body?: string; enforcement?: string | null; projectId?: string | null },
  who: Who,
): Promise<RuleRow> {
  if (input.id) {
    const old = await db
      .select()
      .from(rules)
      .where(and(eq(rules.id, input.id), eq(rules.workspaceId, workspaceId)))
      .get();
    if (!old) throw new Error("Rule not found");
    const next = {
      title: input.title ?? old.title,
      body: input.body ?? old.body,
      enforcement: input.enforcement === undefined ? old.enforcement : input.enforcement || null,
      updatedAt: now(),
    };
    await recordRevision(db, {
      workspaceId,
      projectId: old.projectId,
      entityType: "rule",
      entityId: old.id,
      action: "update",
      title: next.title,
      before: old,
      who,
    });
    await db.update(rules).set(next).where(eq(rules.id, old.id));
    return { ...old, ...next };
  }
  if (!input.title) throw new Error("Title is required");
  const rule: RuleRow = {
    id: id("rule"),
    workspaceId,
    projectId: input.projectId || null,
    title: input.title,
    body: input.body ?? "",
    enforcement: input.enforcement || null,
    updatedAt: now(),
  };
  await db.insert(rules).values(rule);
  await recordRevision(db, {
    workspaceId,
    projectId: rule.projectId,
    entityType: "rule",
    entityId: rule.id,
    action: "create",
    title: rule.title,
    before: null,
    who,
  });
  return rule;
}
