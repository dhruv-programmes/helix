import { z } from "zod";
import {
  agentSchema,
  applicationSchema,
  automationSchema,
  customerSchema,
  documentSchema,
  errorGroupSchema,
  executionSchema,
  feedbackSchema,
  integrationSchema,
  issueSchema,
  labelSchema,
  linkSchema,
  notificationSchema,
  preferencesSchema,
  projectSchema,
  pullRequestSchema,
  repositorySchema,
  runnerSchema,
  savedViewSchema,
  userSchema,
  workspaceSchema,
} from "./entities.ts";

/**
 * Collections every client keeps in memory. They drive lists, search, previews and navigation,
 * so none of those wait for the network. Anything long or rarely read (descriptions, logs, diffs,
 * recordings, documents' bodies) is fetched on demand instead.
 */
export const SYNC_SCHEMAS = {
  /** One row: the workspace itself, so a new name or setting reaches everyone like any other change. */
  workspaces: workspaceSchema,
  users: userSchema,
  projects: projectSchema,
  repositories: repositorySchema,
  applications: applicationSchema,
  labels: labelSchema,
  issues: issueSchema,
  links: linkSchema,
  customers: customerSchema,
  feedback: feedbackSchema,
  errorGroups: errorGroupSchema,
  agents: agentSchema,
  runners: runnerSchema,
  executions: executionSchema,
  pullRequests: pullRequestSchema,
  documents: documentSchema,
  views: savedViewSchema,
  automations: automationSchema,
  integrations: integrationSchema,
  notifications: notificationSchema,
} as const;
export type SyncCollection = keyof typeof SYNC_SCHEMAS;
export const SYNC_COLLECTIONS = Object.keys(SYNC_SCHEMAS) as SyncCollection[];
export type SyncEntity<C extends SyncCollection> = z.infer<(typeof SYNC_SCHEMAS)[C]>;
export type SyncTables = { [C in SyncCollection]: SyncEntity<C>[] };

export type SyncChange = {
  [C in SyncCollection]:
    | { collection: C; op: "upsert"; id: string; data: SyncEntity<C> }
    | { collection: C; op: "delete"; id: string };
}[SyncCollection];

/** One committed transaction. `seq` is gap-free per workspace, so a client can tell when it missed something. */
export type SyncDelta = {
  seq: number;
  changes: SyncChange[];
  /** Echo of the X-Mutation-Id header, so the author's client can drop its optimistic copy. */
  mutationId: string | null;
};

export const syncChangeSchema = z.object({
  collection: z.enum(SYNC_COLLECTIONS as [SyncCollection, ...SyncCollection[]]),
  op: z.enum(["upsert", "delete"]),
  id: z.string(),
  data: z.unknown().optional(),
});
export const syncDeltaSchema = z.object({
  seq: z.number().int(),
  changes: z.array(syncChangeSchema),
  mutationId: z.string().nullable(),
});

export const bootstrapSchema = z.object({
  seq: z.number().int(),
  workspace: workspaceSchema,
  me: z.object({ userId: z.string(), preferences: preferencesSchema }),
  tables: z.object(
    Object.fromEntries(SYNC_COLLECTIONS.map((name) => [name, z.array(SYNC_SCHEMAS[name])])) as {
      [C in SyncCollection]: z.ZodArray<(typeof SYNC_SCHEMAS)[C]>;
    },
  ),
  /** Collections cut off at the bootstrap limit. Older rows are still reachable through server search. */
  truncated: z.array(z.string()),
});
export type Bootstrap = z.infer<typeof bootstrapSchema>;

/** Response to GET /sync?since=N. `reset` means the gap is too old: bootstrap again. */
export const syncSinceSchema = z.union([
  z.object({ reset: z.literal(true), seq: z.number().int() }),
  z.object({ reset: z.literal(false), seq: z.number().int(), deltas: z.array(syncDeltaSchema) }),
]);

/**
 * Server-sent events on GET /sync/stream.
 *   event: delta      data: SyncDelta            id: seq
 *   event: execution  data: ExecutionStreamEvent (only for ?execution=<id>)
 *   event: hello      data: { seq }
 *   event: reset      data: { seq }               the missed changes are gone from the log: bootstrap again, and
 *                                                 keep deltas that arrive meanwhile, dropping those <= its seq
 * A comment line is sent every 20 s to keep proxies from closing the connection.
 */
export const MUTATION_ID_HEADER = "x-mutation-id";

/**
 * The workspace a browser tab shows. All tabs share one session, and the session has one workspace, so a tab can fall
 * behind when another one switches. A signed-in request that names another workspace than the session's is refused
 * with `workspace_changed` before anything is read or written. The live stream takes it as `?workspace=`, because an
 * EventSource cannot send headers. Clients that show one workspace only, and API tokens, leave it out.
 */
export const WORKSPACE_ID_HEADER = "x-workspace-id";
