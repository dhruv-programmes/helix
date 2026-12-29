import type { Integration, IntegrationKind, Webhook } from "@helix/contracts";
import { create } from "zustand";
import { confirmAction } from "@/components/ui/dialog.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { change, mutate } from "@/data/mutate.ts";
import { keyOf, queryClient } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { catchUp, useSession } from "@/data/sync.ts";
import { api } from "@/lib/api.ts";
import { configOf, type Form, KIND_NAME, newWebhookSecret, SECRET_NAME } from "./connection.ts";
import type { WebhookEvent } from "./webhook-text.ts";

/* ── Secrets that are shown once ── */

/** Kept in memory only, until the person says they have it. Moving around the page does not lose it. */
export interface Shown {
  /** GitHub's webhook secret, or the signing secret of an outgoing webhook. */
  of: "github" | "webhook";
  id: string;
  secret: string;
}
export const useShown = create<{ shown: Shown | null }>()(() => ({ shown: null }));
export const forgetShown = () => useShown.setState({ shown: null });
useSession.subscribe(({ workspace }, before) => workspace?.id !== before.workspace?.id && forgetShown());

/* ── GitHub, AI, email ── */

const rowOf = (kind: IntegrationKind): Integration | undefined =>
  store.all("integrations").find((row) => row.kind === kind);

/** Checks the credential with its service, then saves. Rejects with the reason when the service says no. */
export async function connect(kind: IntegrationKind, form: Form, removeSecret: boolean): Promise<void> {
  const secret = form.secret.trim() ? form.secret : removeSecret ? "" : undefined;
  const saved = await mutate(
    "integrations.save",
    { params: { kind }, body: { config: configOf(kind, form), ...(secret === undefined ? {} : { secret }) } },
    { failure: null },
  );
  if (saved?.webhookSecret) useShown.setState({ shown: { of: "github", id: saved.id, secret: saved.webhookSecret } });
  if (rowOf(kind)?.updatedAt !== saved?.updatedAt) await catchUp().catch(() => {});
  if (kind === "github") void queryClient.invalidateQueries({ queryKey: keyOf("integrations.githubRepos") });
  toast({ message: `${KIND_NAME[kind]} is connected` });
}
/** Asks the service again. The outcome is stored either way, so a failure appears on the page and not as an error. */
export async function test(kind: IntegrationKind): Promise<void> {
  try {
    const checked = await mutate(
      "integrations.check",
      { params: { kind } },
      { failure: `test ${kind === "github" ? "GitHub" : kind === "ai" ? "the AI provider" : "email"}` },
    );
    if (rowOf(kind)?.lastCheckedAt !== checked?.lastCheckedAt) await catchUp().catch(() => {});
    if (checked?.status === "connected") toast({ message: `${KIND_NAME[kind]} answered. The connection works.` });
  } catch {
    // Already explained.
  }
}
const LOSS: Record<IntegrationKind, string> = {
  github:
    "HELIX can no longer push branches or open and merge pull requests, and it stops hearing from GitHub. Pull requests it already knows stay.",
  ai: "Questions are answered from recorded facts again. Coding agents are not affected.",
  email: "You have to send invitation links yourself, and customers no longer hear from HELIX.",
};
export function askToDisconnect(kind: IntegrationKind): void {
  const row = rowOf(kind);
  if (!row) return;
  confirmAction({
    title: `Disconnect ${kind === "ai" ? "the AI provider" : KIND_NAME[kind].replace("Email", "email")}?`,
    description: `${LOSS[kind]} The stored ${SECRET_NAME[kind]} is deleted, so you need it to connect again.`,
    confirmLabel: "Disconnect",
    tone: "danger",
    onConfirm: () => {
      if (kind === "github") forgetShown();
      change(
        "integrations.delete",
        { params: { kind } },
        {
          optimistic: [{ collection: "integrations", id: row.id, change: null }],
          failure: `disconnect ${KIND_NAME[kind]}`,
        },
      );
    },
  });
}
export function askForNewWebhookSecret(): void {
  confirmAction({
    title: "Make a new webhook secret?",
    description:
      "The old one stops working at once. GitHub's messages are refused until you enter the new one in its webhook settings.",
    confirmLabel: "Make a new secret",
    onConfirm: () => {
      const row = rowOf("github");
      if (!row) return;
      const secret = newWebhookSecret();
      mutate(
        "integrations.save",
        { params: { kind: "github" }, body: { config: { ...row.config, webhookSecret: secret } } },
        { failure: "change the webhook secret" },
      ).then(
        () => useShown.setState({ shown: { of: "github", id: row.id, secret } }),
        () => {},
      );
    },
  });
}

/* ── Outgoing webhooks ── */

const LIST = keyOf("webhooks.list");
/** Webhooks are not part of the live data, so the cached list is what gets edited ahead of the answer. */
function editList(edit: (hooks: Webhook[]) => Webhook[]): void {
  queryClient.setQueryData<Webhook[]>(LIST, (hooks) => hooks && edit(hooks));
}
const refresh = () => void queryClient.invalidateQueries({ queryKey: LIST });
export async function addWebhook(url: string, events: WebhookEvent[]): Promise<Webhook> {
  const { webhook, secret } = await api("webhooks.create", { body: { url, events } });
  useShown.setState({ shown: { of: "webhook", id: webhook.id, secret } });
  editList((hooks) => [...hooks, webhook]);
  return webhook;
}
export async function updateWebhook(
  id: string,
  body: { url?: string; events?: WebhookEvent[]; enabled?: boolean },
  failure: string | null,
): Promise<void> {
  await queryClient.cancelQueries({ queryKey: LIST });
  const before = queryClient.getQueryData<Webhook[]>(LIST)?.find((hook) => hook.id === id);
  editList((hooks) =>
    hooks.map((hook) => (hook.id === id ? { ...hook, ...body, ...(body.enabled ? { failureCount: 0 } : {}) } : hook)),
  );
  try {
    const saved = await mutate("webhooks.update", { params: { id }, body }, { failure });
    if (saved) editList((hooks) => hooks.map((hook) => (hook.id === id ? saved : hook)));
  } catch (error) {
    if (before) editList((hooks) => hooks.map((hook) => (hook.id === id ? before : hook)));
    refresh();
    throw error;
  }
}
/** For switches, which have nowhere to show a reason. The toast has it. */
export const setWebhookEnabled = (hook: Webhook, enabled: boolean) =>
  updateWebhook(hook.id, { enabled }, `turn the webhook ${enabled ? "on" : "off"}`).catch(() => {});

export function askToDeleteWebhook(hook: Webhook, host: string, onDeleted: () => void): void {
  confirmAction({
    title: `Delete the webhook to ${host}?`,
    description:
      "Its deliveries and its signing secret go with it. A new webhook for the same address gets a new secret.",
    confirmLabel: "Delete webhook",
    tone: "danger",
    onConfirm: () => {
      onDeleted();
      editList((hooks) => hooks.filter((other) => other.id !== hook.id));
      mutate("webhooks.delete", { params: { id: hook.id } }, { failure: "delete the webhook" }).then(
        () => useShown.getState().shown?.id === hook.id && forgetShown(),
        refresh,
      );
    },
  });
}
export async function testWebhook(id: string): Promise<void> {
  try {
    await mutate("webhooks.test", { params: { id } }, { failure: "send a test" });
  } catch {
    // Already explained.
  }
  void queryClient.invalidateQueries({ queryKey: keyOf("webhooks.deliveries", { params: { id } }) });
  refresh();
}
