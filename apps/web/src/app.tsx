import { QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { useEffect } from "react";
import { useLoaded } from "@/lib/loadable.ts";
import { AuthScreens } from "@/modules/auth/auth.tsx";
import { CreateIssueDialog } from "./app/create-issue.tsx";
import { useOverlays } from "./app/dialogs.ts";
import { Elsewhere } from "./app/elsewhere.tsx";
import { FileHost } from "./app/file-host.tsx";
import { preloadScreens, RESOLVE_DIALOG } from "./app/routes.ts";
import { Shell } from "./app/shell.tsx";
import { ShortcutReference } from "./app/shortcut-reference.tsx";
import { CommandBar } from "./commands/bar.tsx";
import { ContextMenuHost } from "./commands/context-menu.tsx";
import { CORE_COMMANDS } from "./commands/core.tsx";
import { startShortcuts } from "./commands/keys.ts";
import { registerCommands } from "./commands/registry.ts";
import { Button, EmptyState } from "./components/ui/basics.tsx";
import { ConfirmHost } from "./components/ui/dialog.tsx";
import { HelixMark } from "./components/ui/strand.tsx";
import { Toaster } from "./components/ui/toast.tsx";
import { useAppearance } from "./data/preferences.ts";
import { queryClient, useDetailRefresh } from "./data/queries.ts";
import { startRecents } from "./data/recents.ts";
import { startSession, useSession } from "./data/sync.ts";
import { PULL_COMMANDS } from "./modules/development/commands.ts";
import { startRouter, usePath } from "./nav/router.ts";
import { HoverLayer } from "./preview/layer.tsx";
import { startIndexing } from "./search/local.ts";

startRouter();

export function App() {
  useAppearance();
  useEffect(() => void startSession(), []);
  const phase = useSession((session) => session.phase);
  const path = usePath();
  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
        {path.startsWith("/invite/") ? (
          <AuthScreens mode="invite" />
        ) : path.startsWith("/password/") ? (
          <AuthScreens mode="password" />
        ) : path === "/forgot" && phase !== "loading" ? (
          <AuthScreens mode="forgot" />
        ) : phase === "ready" ? (
          <Workspace />
        ) : phase === "loading" ? (
          <Starting />
        ) : phase === "error" ? (
          <Unreachable />
        ) : (
          <AuthScreens mode={phase === "setup" ? "setup" : "sign_in"} />
        )}
        <HoverLayer />
        <Toaster />
      </MotionConfig>
    </QueryClientProvider>
  );
}

function Workspace() {
  useDetailRefresh();
  // Another workspace starts everything over.
  const workspaceId = useSession((session) => session.workspace?.id);
  // biome-ignore lint/correctness/useExhaustiveDependencies: restarts for another workspace
  useEffect(() => {
    const stops = [
      registerCommands(CORE_COMMANDS),
      registerCommands(PULL_COMMANDS),
      startShortcuts(),
      startIndexing(),
      startRecents(),
      preloadScreens(),
    ];
    return () => {
      for (const stop of stops) stop();
      useOverlays.setState({ createIssue: null, resolve: null, shortcuts: false, peek: null });
      queryClient.clear();
    };
  }, [workspaceId]);
  return (
    <>
      <Shell key={workspaceId} />
      <CommandBar />
      <ContextMenuHost />
      <CreateIssueDialog />
      <FileHost />
      <Resolve />
      <ShortcutReference />
      <ConfirmHost />
      <Elsewhere />
    </>
  );
}
function Resolve() {
  const open = useOverlays((state) => state.resolve !== null);
  const Dialog = useLoaded(open ? RESOLVE_DIALOG : null);
  return open && Dialog ? <Dialog /> : null;
}

/** Shown on the very first visit only; later ones start from the local copy. */
function Starting() {
  return (
    <div role="status" aria-label="Opening HELIX" className="grid h-dvh place-items-center">
      <HelixMark size={48} className="hx-live" />
    </div>
  );
}
function Unreachable() {
  const error = useSession((session) => session.error);
  return (
    <div className="grid h-dvh place-items-center">
      <EmptyState
        title="HELIX could not start"
        action={
          <Button variant="primary" onClick={() => void startSession()}>
            Try again
          </Button>
        }
      >
        <p>{error}</p>
        <p className="mt-1">Check that the HELIX server is running and that this device can reach it.</p>
      </EmptyState>
    </div>
  );
}
