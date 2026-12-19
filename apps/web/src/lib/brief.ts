import { and, eq, isNull } from "drizzle-orm";
import type { WorkspaceBrief } from "@relay/shared";
import type { Db } from "../db";
import { contextPages, projects, rules, workspaces } from "../db/schema";

export async function getWorkspaceBrief(
  db: Db,
  workspaceId: string,
  projectId?: string | null,
): Promise<WorkspaceBrief> {
  const workspace = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
  if (!workspace) throw new Error("Workspace not found");

  const project = projectId
    ? await db.select().from(projects).where(eq(projects.id, projectId)).get()
    : undefined;

  const workspaceContext = await db
    .select()
    .from(contextPages)
    .where(and(eq(contextPages.workspaceId, workspaceId), isNull(contextPages.projectId)));
  const projectContext = projectId
    ? await db
        .select()
        .from(contextPages)
        .where(and(eq(contextPages.workspaceId, workspaceId), eq(contextPages.projectId, projectId)))
    : [];

  const workspaceRules = await db
    .select()
    .from(rules)
    .where(and(eq(rules.workspaceId, workspaceId), isNull(rules.projectId)));
  const projectRules = projectId
    ? await db
        .select()
        .from(rules)
        .where(and(eq(rules.workspaceId, workspaceId), eq(rules.projectId, projectId)))
    : [];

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
