import { and, eq, isNull } from "drizzle-orm";
import type { WorkspaceBrief } from "@relay/shared";
import type { Db } from "../db";
import { contextPages, repos, rules, workspaces } from "../db/schema";

/** The reads a brief needs, to send in one batch with others. */
export function briefReads(db: Db, workspaceId: string, repoId?: string | null) {
  const repo = repoId || ""; // No repo has an empty id.
  return [
    db.select().from(workspaces).where(eq(workspaces.id, workspaceId)),
    db.select().from(repos).where(eq(repos.id, repo)),
    db.select().from(contextPages).where(and(eq(contextPages.workspaceId, workspaceId), isNull(contextPages.repoId))),
    db.select().from(contextPages).where(and(eq(contextPages.workspaceId, workspaceId), eq(contextPages.repoId, repo))),
    db.select().from(rules).where(and(eq(rules.workspaceId, workspaceId), isNull(rules.repoId))),
    db.select().from(rules).where(and(eq(rules.workspaceId, workspaceId), eq(rules.repoId, repo))),
  ] as const;
}
type Results<Reads extends readonly unknown[]> = { [K in keyof Reads]: Awaited<Reads[K]> };

export async function getWorkspaceBrief(db: Db, workspaceId: string, repoId?: string | null): Promise<WorkspaceBrief> {
  return toBrief(await db.batch(briefReads(db, workspaceId, repoId)));
}

export function toBrief([[workspace], [repo], workspaceContext, repoContext, workspaceRules, repoRules]: Results<ReturnType<typeof briefReads>>): WorkspaceBrief {
  if (!workspace) throw new Error("Workspace not found");
  return {
    workspace: { id: workspace.id, name: workspace.name },
    repo: repo
      ? {
          id: repo.id,
          name: repo.name,
          slug: repo.slug,
          description: repo.description,
        }
      : undefined,
    context: [
      ...workspaceContext.map((page) => ({
        id: page.id,
        title: page.title,
        body: page.body,
        scope: "workspace" as const,
      })),
      ...repoContext.map((page) => ({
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
      ...repoRules.map((rule) => ({
        id: rule.id,
        title: rule.title,
        body: rule.body,
        enforcement: rule.enforcement,
        scope: "project" as const,
      })),
    ],
  };
}
