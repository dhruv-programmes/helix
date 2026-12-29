import type { Execution } from "@helix/contracts";
import { useEffect, useState } from "react";
import { duration } from "@/lib/format.ts";
import { runTime } from "./proof.ts";

/** Counts seconds while a run is going. The shared clock moves twice a minute, which reads as a stopped run. */
export function useRunTime(run: Pick<Execution, "startedAt" | "finishedAt">): string | null {
  const counting = run.startedAt !== null && run.finishedAt === null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!counting) return;
    const tick = () => {
      if (!document.hidden) setNow(Date.now());
    };
    tick();
    const timer = setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [counting]);
  const took = runTime(run, now);
  if (took === null) return null;
  return counting && took < 1000 ? "0 s" : duration(took);
}
