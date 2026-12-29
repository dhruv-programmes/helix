import type { Automation, ResponseOf } from "@helix/contracts";
import { confirmAction } from "@/components/ui/dialog.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { change, mutate } from "@/data/mutate.ts";
import { store } from "@/data/store.ts";
import { catchUp } from "@/data/sync.ts";
import { navigate } from "@/nav/router.ts";
import { type Draft, definitionOf, draftOf, type Exists } from "./draft.ts";
import { getKept, keep } from "./kept.ts";
import type { NameOf } from "./sentence.ts";

export function setEnabled(ids: string[], enabled: boolean): void {
  for (const id of ids) {
    const rule = store.get("automations", id);
    if (!rule || rule.enabled === enabled) continue;
    change(
      "automations.update",
      { params: { id }, body: { enabled } },
      {
        optimistic: [{ collection: "automations", id, change: { enabled } }],
        failure: `turn ${enabled ? "on" : "off"} “${rule.name}”`,
      },
    );
  }
}
export function rename(id: string, name: string): Promise<boolean> {
  return change(
    "automations.update",
    { params: { id }, body: { name } },
    { optimistic: [{ collection: "automations", id, change: { name } }], failure: "rename the rule" },
  );
}
export function askToDelete(id: string): void {
  const rule = store.get("automations", id);
  if (!rule) return;
  confirmAction({
    title: `Delete “${rule.name}”?`,
    description: "Its history goes with it. What the rule already did stays. This cannot be undone.",
    confirmLabel: "Delete rule",
    tone: "danger",
    onConfirm: () => {
      if (window.location.pathname === `/automations/${id}`) navigate("/automations", { replace: true });
      keep(id, null);
      change(
        "automations.delete",
        { params: { id } },
        {
          optimistic: [{ collection: "automations", id, change: null }],
          failure: `delete “${rule.name}”`,
        },
      );
    },
  });
}
/** Opens a copy to change and save. Nothing runs twice by accident, because a copy is not a rule until it is saved. */
export function duplicate(id: string): void {
  const rule = store.get("automations", id);
  if (!rule) return;
  const open = () => {
    keep("new", {
      draft: { ...draftOf(rule), name: `${rule.name} (copy)`.slice(0, 120) },
      base: null,
      at: new Date().toISOString(),
    });
    navigate("/automations/new");
  };
  if (!getKept("new")) {
    open();
    return;
  }
  confirmAction({
    title: "Replace the rule you started?",
    description: "There is a new rule you have not saved yet. The copy would take its place.",
    confirmLabel: "Replace it",
    onConfirm: open,
  });
}

/** For event handlers. While rendering, use the hooks in lookup.ts. */
export const nameOf: NameOf = (type, id) => {
  switch (type) {
    case "user":
      return store.get("users", id)?.name ?? null;
    case "label":
      return store.get("labels", id)?.name ?? null;
    case "agent":
      return store.get("agents", id)?.name ?? null;
    case "application":
      return store.get("applications", id)?.name ?? null;
    case "repository":
      return store.get("repositories", id)?.name ?? null;
    case "project":
      return store.get("projects", id)?.name ?? null;
  }
};
/** Whether the server would accept a reference. People have to be active members. */
export const exists: Exists = (type, id) => {
  if (type === "user") return store.get("users", id)?.active ?? false;
  return nameOf(type, id) !== null;
};

/** Saves, and rejects with the server's reason. The caller shows it at the line it is about. */
export async function saveRule(id: string, draft: Draft, name: string, enabled: boolean): Promise<Automation | null> {
  const body = definitionOf(draft);
  if (id !== "new") {
    const saved: ResponseOf<"automations.update"> | undefined = await mutate(
      "automations.update",
      { params: { id }, body },
      { optimistic: [{ collection: "automations", id, change: body }], failure: null },
    );
    keep(id, null);
    return saved ?? null;
  }
  const saved = await mutate("automations.create", { body: { ...body, name, enabled } }, { failure: null });
  keep("new", null);
  // The live stream normally brings the new rule first. Its page needs it now.
  if (!saved || !store.get("automations", saved.id)) await catchUp().catch(() => {});
  toast({ message: enabled ? `“${name}” is on` : `“${name}” is saved, and off` });
  return saved ?? null;
}
