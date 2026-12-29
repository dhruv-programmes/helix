import { type Database, schema } from "@helix/db";
import { getTableColumns } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";

/** Every table the seed fills, parents before children. */
const TABLES = {
  memberships: schema.memberships,
  apiTokens: schema.apiTokens,
  projects: schema.projects,
  repositories: schema.repositories,
  applications: schema.applications,
  labels: schema.labels,
  agents: schema.agents,
  runners: schema.runners,
  customers: schema.customers,
  issues: schema.issues,
  issueTransitions: schema.issueTransitions,
  links: schema.links,
  comments: schema.comments,
  documents: schema.documents,
  documentVersions: schema.documentVersions,
  recordings: schema.recordings,
  recordingChunks: schema.recordingChunks,
  feedback: schema.feedback,
  errorGroups: schema.errorGroups,
  errorCounts: schema.errorCounts,
  diagnostics: schema.diagnostics,
  executions: schema.executions,
  runnerJobs: schema.runnerJobs,
  executionEvents: schema.executionEvents,
  changedFiles: schema.changedFiles,
  verifications: schema.verifications,
  pullRequests: schema.pullRequests,
  savedViews: schema.savedViews,
  notifications: schema.notifications,
  automations: schema.automations,
  automationRuns: schema.automationRuns,
  activity: schema.activity,
  auditLog: schema.auditLog,
  searchDocuments: schema.searchDocuments,
};
type TableName = keyof typeof TABLES;
export type Row<Name extends TableName> = (typeof TABLES)[Name]["$inferInsert"];
export type Rows = { [Name in TableName]: Row<Name>[] };

const NAMES = Object.keys(TABLES) as TableName[];
export const createRows = () => Object.fromEntries(NAMES.map((name) => [name, []])) as unknown as Rows;

/** Postgres takes at most 65,535 parameters in one statement. */
const MAX_PARAMETERS = 30_000;

export async function insertRows(tx: Database, rows: Rows): Promise<void> {
  for (const name of NAMES) {
    const table: PgTable = TABLES[name];
    const size = Math.floor(MAX_PARAMETERS / Object.keys(getTableColumns(table)).length);
    for (let i = 0; i < rows[name].length; i += size) await tx.insert(table).values(rows[name].slice(i, i + size));
  }
}
