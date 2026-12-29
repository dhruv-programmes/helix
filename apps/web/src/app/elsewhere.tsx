import { useState } from "react";
import { Button } from "@/components/ui/basics.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { enterWorkspace, returnToWorkspace, useSession } from "@/data/sync.ts";
import { navigate } from "@/nav/router.ts";

/**
 * All tabs share one session, and a session is in one workspace. After a switch in another tab this one asks which it
 * should be, instead of following by itself: something half typed may be on screen, and it stays there until then.
 */
export function Elsewhere() {
  const elsewhere = useSession((session) => session.elsewhere);
  const shown = useSession((session) => session.workspace?.name ?? "this workspace");
  const [isBusy, setBusy] = useState(false);
  if (!elsewhere) return null;
  const run = (work: () => Promise<void>, failure: string) => {
    setBusy(true);
    work()
      .catch((error: Error) => toast({ tone: "error", message: failure, detail: error.message }))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog
      open
      mustChoose
      title={`You switched to ${elsewhere.name ?? "another workspace"} in another tab`}
      description={`This tab still shows ${shown}. HELIX works in one workspace at a time, so nothing you change here is saved until you choose.`}
      className="max-w-md"
      footer={
        <>
          <Button
            className="ml-auto"
            disabled={isBusy}
            onClick={() => run(returnToWorkspace, `Could not go back to ${shown}`)}
          >
            Go back to {shown}
          </Button>
          <Button
            variant="primary"
            disabled={isBusy}
            onClick={() => {
              navigate("/");
              run(enterWorkspace, "Could not switch workspace");
            }}
          >
            Show {elsewhere.name ?? "the other one"}
          </Button>
        </>
      }
    >
      {null}
    </Dialog>
  );
}
