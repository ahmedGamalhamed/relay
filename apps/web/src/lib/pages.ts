import { and, eq } from "drizzle-orm";
import type { Db } from "../db";
import { contextPages, rules } from "../db/schema";
import { id, now } from "./ids";
import { recordRevision, type Who } from "./revisions";

export type ContextRow = typeof contextPages.$inferSelect;
export type RuleRow = typeof rules.$inferSelect;

export type Edit = { oldText: string; newText: string };

/** Reads the edits an agent sent, or says what is wrong with them. */
export function parseEdits(value: unknown): Edit[] {
  if (!Array.isArray(value) || !value.length) throw new Error("edits needs at least one { oldText, newText }");
  return value.map((edit, i) => {
    if (typeof edit?.oldText !== "string" || !edit.oldText || typeof edit.newText !== "string") {
      throw new Error(`Edit ${i + 1}: oldText and newText are required`);
    }
    return { oldText: edit.oldText, newText: edit.newText };
  });
}

function applyEdits(body: string, edits: Edit[]): string {
  return edits.reduce((text, { oldText, newText }, i) => {
    const at = text.indexOf(oldText);
    if (at === -1) {
      throw new Error(`Edit ${i + 1}: that text isn't in the page. It may have changed: read it again with get_workspace_brief. Nothing was saved.`);
    }
    if (text.indexOf(oldText, at + 1) !== -1) {
      throw new Error(`Edit ${i + 1}: that text is in the page more than once. Include more of the text around it. Nothing was saved.`);
    }
    return text.slice(0, at) + newText + text.slice(at + oldText.length);
  }, body);
}

// With an id, fields left out keep their current value (the app saves one field at a time).
export async function writeContext(
  db: Db,
  workspaceId: string,
  input: { id?: string; title?: string; body?: string; edits?: Edit[]; projectId?: string | null },
  who: Who,
): Promise<ContextRow> {
  // Saves only over the text it read. If another agent saved in between, it starts again from the new text.
  for (let tries = 0; input.id; tries++) {
    if (tries === 5) throw new Error("The page keeps changing. Nothing was saved. Try again.");
    const old = await db
      .select()
      .from(contextPages)
      .where(and(eq(contextPages.id, input.id), eq(contextPages.workspaceId, workspaceId)))
      .get();
    if (!old) throw new Error("Context page not found");
    const body = input.edits ? applyEdits(old.body, input.edits) : input.body ?? old.body;
    const next = { title: input.title ?? old.title, body, updatedAt: now() };
    const [saved] = await db
      .update(contextPages)
      .set(next)
      .where(and(eq(contextPages.id, old.id), eq(contextPages.title, old.title), eq(contextPages.body, old.body)))
      .returning();
    if (!saved) continue;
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
    return saved;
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
