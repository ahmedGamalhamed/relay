import { and, eq, isNull } from "drizzle-orm";
import type { WorkspaceBrief } from "@relay/shared";
import type { Db } from "../db";
import { contextPages, projects, rules, workspaces } from "../db/schema";

/** The reads a brief needs, to send in one batch with others. */
export function briefReads(db: Db, workspaceId: string, projectId?: string | null) {
  const project = projectId || ""; // No project has an empty id.
  return [
    db.select().from(workspaces).where(eq(workspaces.id, workspaceId)),
    db.select().from(projects).where(eq(projects.id, project)),
    db.select().from(contextPages).where(and(eq(contextPages.workspaceId, workspaceId), isNull(contextPages.projectId))),
    db.select().from(contextPages).where(and(eq(contextPages.workspaceId, workspaceId), eq(contextPages.projectId, project))),
    db.select().from(rules).where(and(eq(rules.workspaceId, workspaceId), isNull(rules.projectId))),
    db.select().from(rules).where(and(eq(rules.workspaceId, workspaceId), eq(rules.projectId, project))),
  ] as const;
}
type Results<Reads extends readonly unknown[]> = { [K in keyof Reads]: Awaited<Reads[K]> };

export async function getWorkspaceBrief(db: Db, workspaceId: string, projectId?: string | null): Promise<WorkspaceBrief> {
  return toBrief(await db.batch(briefReads(db, workspaceId, projectId)));
}

export function toBrief([[workspace], [project], workspaceContext, projectContext, workspaceRules, projectRules]: Results<ReturnType<typeof briefReads>>): WorkspaceBrief {
  if (!workspace) throw new Error("Workspace not found");
  return {
    workspace: { id: workspace.id, name: workspace.name },
    project: project
      ? {
          id: project.id,
          name: project.name,
          slug: project.slug,
          description: project.description,
        }
      : undefined,
    context: [
      ...workspaceContext.map((page) => ({
        id: page.id,
        title: page.title,
        body: page.body,
        scope: "workspace" as const,
      })),
      ...projectContext.map((page) => ({
        id: page.id,
        title: page.title,
        body: page.body,
        scope: "project" as const,
      })),
    ],
    rules: [
      ...workspaceRules.map((rule) => ({
        id: rule.id,
        title: rule.title,
        body: rule.body,
        enforcement: rule.enforcement,
        scope: "workspace" as const,
      })),
      ...projectRules.map((rule) => ({
        id: rule.id,
        title: rule.title,
        body: rule.body,
        enforcement: rule.enforcement,
        scope: "project" as const,
      })),
    ],
  };
}
