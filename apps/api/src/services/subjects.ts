import type { ObjectType } from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, eq } from "drizzle-orm";
import { notFound } from "../kernel/errors.ts";

export interface Subject {
  type: ObjectType;
  id: string;
  projectId: string | null;
  /** Short human label, e.g. "HEL-42 Checkout hangs". */
  title: string;
}

const s = schema;

/**
 * Looks an object up inside one workspace. Everything that accepts a type and an id from a caller (comments, links,
 * files, activity) goes through here, so an id from another workspace is always "not found".
 */
export async function findSubject(
  on: Database,
  workspaceId: string,
  type: ObjectType,
  id: string,
): Promise<Subject | null> {
  const one = <T>(rows: T[]) => rows[0];
  const make = (projectId: string | null, title: string): Subject => ({ type, id, projectId, title });
  switch (type) {
    case "issue": {
      const r = one(
        await on
          .select({ p: s.issues.projectId, k: s.issues.identifier, t: s.issues.title })
          .from(s.issues)
          .where(and(eq(s.issues.workspaceId, workspaceId), eq(s.issues.id, id))),
      );
      return r ? make(r.p, `${r.k} ${r.t}`) : null;
    }
    case "project": {
      const r = one(
        await on
          .select({ t: s.projects.name })
          .from(s.projects)
          .where(and(eq(s.projects.workspaceId, workspaceId), eq(s.projects.id, id))),
      );
      return r ? make(id, r.t) : null;
    }
    case "feedback": {
      const r = one(
        await on
          .select({ p: s.feedback.projectId, t: s.feedback.title })
          .from(s.feedback)
          .where(and(eq(s.feedback.workspaceId, workspaceId), eq(s.feedback.id, id))),
      );
      return r ? make(r.p, r.t) : null;
    }
    case "customer": {
      const r = one(
        await on
          .select({ t: s.customers.name })
          .from(s.customers)
          .where(and(eq(s.customers.workspaceId, workspaceId), eq(s.customers.id, id))),
      );
      return r ? make(null, r.t) : null;
    }
    case "execution": {
      const r = one(
        await on
          .select({ p: s.executions.projectId, n: s.executions.number })
          .from(s.executions)
          .where(and(eq(s.executions.workspaceId, workspaceId), eq(s.executions.id, id))),
      );
      return r ? make(r.p, `Run ${r.n}`) : null;
    }
    case "pull_request": {
      const r = one(
        await on
          .select({ p: s.pullRequests.projectId, n: s.pullRequests.number, t: s.pullRequests.title })
          .from(s.pullRequests)
          .where(and(eq(s.pullRequests.workspaceId, workspaceId), eq(s.pullRequests.id, id))),
      );
      return r ? make(r.p, `#${r.n} ${r.t}`) : null;
    }
    case "document": {
      const r = one(
        await on
          .select({ p: s.documents.projectId, t: s.documents.title })
          .from(s.documents)
          .where(and(eq(s.documents.workspaceId, workspaceId), eq(s.documents.id, id))),
      );
      return r ? make(r.p, r.t || "Untitled") : null;
    }
    case "agent": {
      const r = one(
        await on
          .select({ t: s.agents.name })
          .from(s.agents)
          .where(and(eq(s.agents.workspaceId, workspaceId), eq(s.agents.id, id))),
      );
      return r ? make(null, r.t) : null;
    }
    case "error_group": {
      const r = one(
        await on
          .select({ p: s.errorGroups.projectId, t: s.errorGroups.title })
          .from(s.errorGroups)
          .where(and(eq(s.errorGroups.workspaceId, workspaceId), eq(s.errorGroups.id, id))),
      );
      return r ? make(r.p, r.t) : null;
    }
    default:
      return null;
  }
}

export async function requireSubject(
  on: Database,
  workspaceId: string,
  type: ObjectType,
  id: string,
): Promise<Subject> {
  const subject = await findSubject(on, workspaceId, type, id);
  if (!subject) throw notFound("That object");
  return subject;
}
