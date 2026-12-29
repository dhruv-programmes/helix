import type { Execution } from "@helix/contracts";
import { ServerOff } from "lucide-react";
import { Button } from "@/components/ui/basics.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { plural } from "@/lib/format.ts";
import { Link } from "@/nav/link.tsx";

/**
 * Said once, above the runs it holds up. Gone as soon as a runner connects. On the page of one run it is about the
 * runners that run may use.
 */
export function RunnerNotice({ run }: { run?: Pick<Execution, "environment"> }) {
  const environment = run?.environment;
  const { total, online, waiting } = useDerived(["runners", "executions"], () => {
    const runners = store.all("runners").filter((runner) => !environment || runner.environment === environment);
    return {
      total: runners.length,
      online: runners.filter((runner) => runner.online).length,
      waiting: store.all("executions").filter((each) => each.state === "queued").length,
    };
  }, [environment]);
  const canManage = useCan("agents.manage");
  if (online > 0) return null;
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-sunken px-4 py-2 text-sm"
    >
      <ServerOff className="size-4 shrink-0 text-warn" aria-hidden />
      <p className="min-w-0 flex-1 basis-64 text-pretty">
        <span className="font-medium">
          No {environment ? `${environment} runner` : "runner"} is {total === 0 ? "connected" : "online"}.
        </span>{" "}
        <span className="text-muted">
          {run
            ? "This run waits until one connects."
            : waiting > 0
              ? `${plural(waiting, "run")} will start when one connects.`
              : "Agents work on a machine you control. New runs wait until it connects."}
        </span>
      </p>
      <Button asChild>
        <Link href="/agents?tab=runners">{canManage ? "Start a runner" : "Show runners"}</Link>
      </Button>
    </div>
  );
}
