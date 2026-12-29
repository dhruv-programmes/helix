import type { BodyOf } from "@helix/contracts";
import { mutate } from "@/data/mutate.ts";
import { useSession } from "@/data/sync.ts";

/** Shows the change at once and sends it. Rejects, with the old value back on screen, when the server refuses. */
export async function saveWorkspace(change: BodyOf<"workspace.update">, failure: string | null = null): Promise<void> {
  const { workspace } = useSession.getState();
  if (!workspace) throw new Error("You are signed out");
  const { retention, ...settings } = change.settings ?? {};
  await mutate(
    "workspace.update",
    { body: change },
    {
      optimistic: [
        {
          collection: "workspaces",
          id: workspace.id,
          change: {
            name: change.name ?? workspace.name,
            settings: {
              ...workspace.settings,
              ...settings,
              retention: { ...workspace.settings.retention, ...retention },
            },
          },
        },
      ],
      failure,
    },
  );
}
