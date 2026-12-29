import { openCommandBar } from "@/commands/registry.ts";
import { toast } from "@/components/ui/toast.tsx";
import { endSession, enterWorkspace, useSession } from "@/data/sync.ts";
import { ApiError, api } from "@/lib/api.ts";
import { forgetDrafts } from "@/modules/knowledge/documents.ts";
import { navigate } from "@/nav/router.ts";

const detailOf = (error: unknown) => (error instanceof Error ? error.message : undefined);

/** The session is in another workspace now. If that one does not load, the screen says so and offers to try again. */
async function showWorkspace(): Promise<void> {
  navigate("/");
  await enterWorkspace().catch(() => {});
}

export async function switchWorkspace(workspaceId: string): Promise<void> {
  if (workspaceId === useSession.getState().workspace?.id) return;
  try {
    await api("auth.switch", { body: { workspaceId } });
  } catch (error) {
    toast({ tone: "error", message: "Could not switch workspace", detail: detailOf(error) });
    return;
  }
  await showWorkspace();
}

/** Whoever runs a workspace on this installation may add another. The server decides; this only hides the command. */
export const canCreateWorkspace = () => useSession.getState().workspaces.some(({ role }) => role === "owner");

export async function createWorkspace(name: string): Promise<void> {
  try {
    await api("workspaces.create", { body: { name } });
  } catch (error) {
    toast({
      tone: "error",
      message: `Could not create the workspace "${name}"`,
      detail: detailOf(error),
      action: {
        label: "Edit",
        run: () => openCommandBar({ commandId: "workspace.create", initialQuery: name }),
      },
    });
    return;
  }
  await showWorkspace();
}

/**
 * Only an answer from the server ends the session: without one it is still valid, and this browser must not look
 * signed out on a computer that someone else uses next.
 */
export async function signOut(): Promise<void> {
  try {
    await api("auth.logout");
  } catch (error) {
    // The session had ended already.
    if (!(error instanceof ApiError && error.status === 401)) {
      const isUnreachable = !(error instanceof ApiError) || error.code === "offline";
      toast({
        tone: "error",
        message: "You are still signed in",
        detail: isUnreachable
          ? "HELIX could not be reached. Try again before you leave this computer."
          : `${error.message} Try again before you leave this computer.`,
        action: { label: "Try again", run: () => void signOut() },
      });
      return;
    }
  }
  forgetDrafts();
  await endSession("signed_out", { chosen: true });
}
