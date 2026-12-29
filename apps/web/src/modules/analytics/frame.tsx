import type { Analytics } from "@helix/contracts";
import type { ReactNode } from "react";
import { KpiCard, StatGrid } from "@/components/obsidian/analytics/parts.tsx";
import { cn } from "@/lib/utils.ts";
import { FIGURES, figureOf } from "./figures.ts";

/** What every part of the page needs: the answer, or nothing while the first one is on its way. */
export interface PartProps {
  data: Analytics | undefined;
  /** The key of the project the page is limited to. */
  project: string | null;
}

export function Group({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  const id = `analytics-${title.toLowerCase().replaceAll(" ", "-")}`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <header className="flex flex-wrap items-baseline gap-x-3 px-1">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        {note && <p className="text-xs text-subtle">{note}</p>}
      </header>
      {children}
    </section>
  );
}
export const Pair = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-1 gap-3 @[760px]/page:grid-cols-2">{children}</div>
);
/** Holds the place of a chart until its numbers are there. */
export const Waiting = ({ height = 196 }: { height?: number }) => (
  <div className="hx-skeleton w-full" style={{ height }} />
);

export function Figures({ data, project, group }: PartProps & { group: keyof typeof FIGURES }) {
  const wide = FIGURES[group].length === 5;
  return (
    <div className="@container/figures">
      <div
        className={cn(
          "[&>.stats]:grid-cols-2!",
          wide ? "@min-[860px]/figures:[&>.stats]:grid-cols-5!" : "@min-[620px]/figures:[&>.stats]:grid-cols-4!",
          // Five cards in two columns would leave a hole; the last one takes both.
          wide && "@min-[860px]/figures:[&>.stats>li:last-child]:col-auto! [&>.stats>li:last-child]:col-span-2!",
        )}
      >
        <StatGrid label={group === "issues" ? "Issues in numbers" : "Agent runs in numbers"}>
          {FIGURES[group].map(({ id, label }) => {
            const figure = data && figureOf(data, id, label, project);
            return (
              <KpiCard
                key={`${id}-${figure ? "ready" : "loading"}`}
                kpi={{
                  id,
                  label,
                  value: figure?.value ?? "–",
                  loading: !figure,
                  delta: figure?.change.delta ?? null,
                  ...(figure?.change.text ? { deltaText: figure.change.text } : {}),
                  lowerIsBetter: figure?.lowerIsBetter ?? false,
                  neutral: figure?.neutral ?? false,
                  spark: figure?.spark ?? [],
                  note: figure?.note ?? " ",
                }}
                {...(figure ? { href: figure.href } : {})}
              />
            );
          })}
        </StatGrid>
      </div>
    </div>
  );
}
