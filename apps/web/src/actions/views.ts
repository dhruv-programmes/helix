import { createId, type SavedView, type ViewDisplay } from "@helix/contracts";
import { myId } from "@/data/access.ts";
import { change } from "@/data/mutate.ts";
import { store } from "@/data/store.ts";
import { navigate } from "@/nav/router.ts";

export function createView(input: { name: string; query: string; display: ViewDisplay; shared: boolean }): void {
  const id = createId("view");
  const now = new Date().toISOString();
  change(
    "views.create",
    { body: { id, ...input } },
    {
      optimistic: [
        { collection: "views", id, change: { id, ...input, ownerId: myId(), createdAt: now, updatedAt: now } },
      ],
      failure: `save the view "${input.name}"`,
    },
  );
  navigate(`/views/${id}`);
}
export function updateView(
  id: string,
  patch: Partial<Pick<SavedView, "name" | "query" | "display" | "shared">>,
): Promise<boolean> {
  return change(
    "views.update",
    { params: { id }, body: patch },
    { optimistic: [{ collection: "views", id, change: patch }], failure: "change the view" },
  );
}
export function deleteView(id: string): void {
  const name = store.get("views", id)?.name ?? "the view";
  change(
    "views.delete",
    { params: { id } },
    { optimistic: [{ collection: "views", id, change: null }], failure: `delete ${name}` },
  );
}
