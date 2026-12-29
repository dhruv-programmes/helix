import type { IntegrationKind } from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, eq } from "drizzle-orm";
import type { AppContext } from "../kernel/context.ts";

export type IntegrationRow = typeof schema.integrations.$inferSelect;

/** Ties a stored secret to one row, so a ciphertext copied elsewhere does not decrypt. */
export const secretContext = (integrationId: string) => `integration:${integrationId}`;
export const webhookSecretContext = (integrationId: string) => `integration:${integrationId}:webhook`;

export interface ConnectedIntegration {
  row: IntegrationRow;
  /**
   * github: { apiUrl: string }                       secret = token
   * email:  { host, port, secure, username, from }   secret = SMTP password
   * ai:     { provider: "anthropic" | "openai_compatible", baseUrl, model }   secret = API key
   */
  config: Record<string, unknown>;
  secret: string | null;
  /** github only: verifies inbound webhooks. */
  webhookSecret: string | null;
}

/** The integration with its credentials decrypted, or null when it is not connected. Never return this to a client. */
export async function loadIntegration(
  ctx: AppContext,
  workspaceId: string,
  kind: IntegrationKind,
  on: Database = ctx.db,
): Promise<ConnectedIntegration | null> {
  const [row] = await on
    .select()
    .from(schema.integrations)
    .where(and(eq(schema.integrations.workspaceId, workspaceId), eq(schema.integrations.kind, kind)));
  if (!row || row.status === "disabled") return null;
  return {
    row,
    config: row.config,
    secret: row.secretCipher ? ctx.vault.open(row.secretCipher, secretContext(row.id)) : null,
    webhookSecret: row.webhookSecretCipher
      ? ctx.vault.open(row.webhookSecretCipher, webhookSecretContext(row.id))
      : null,
  };
}
