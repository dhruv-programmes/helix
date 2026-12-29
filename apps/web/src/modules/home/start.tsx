import { Check } from "lucide-react";
import { openCreateIssue } from "@/app/dialogs.ts";
import { runCommand } from "@/commands/registry.ts";
import { Button } from "@/components/ui/basics.tsx";
import { useCan } from "@/data/access.ts";
import { useTable } from "@/data/hooks.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { type Step, startSteps } from "./start.ts";

/**
 * What a workspace without any issue, feedback or run shows instead of a page of empty panels. Once there is one
 * (`started`) it stands above them until agents can work, or until someone puts it away (`onHide`).
 */
export function Start({ started, onHide }: { started: boolean; onHide?: () => void }) {
  const steps = startSteps({
    projects: useTable("projects"),
    applications: useTable("applications"),
    repositories: useTable("repositories"),
    runners: useTable("runners"),
    agents: useTable("agents"),
  });
  const done = steps.filter((step) => step.done).length;
  const next = steps.find((step) => !step.done && step.action);
  const mayWrite = useCan("issues.write");
  const hasProject = steps[0]?.done;
  return (
    <section aria-labelledby="home-start" className="card max-w-2xl overflow-hidden">
      <header className="px-4 pt-3.5 pb-3">
        <div className="flex items-start justify-between gap-3">
          <h2 id="home-start" className="text-base font-semibold">
            Set up this workspace
          </h2>
          {started && onHide && (
            <Button variant="ghost" size="sm" aria-label="Hide the setup list" onClick={onHide}>
              Hide
            </Button>
          )}
        </div>
        <p className="mt-0.5 text-sm text-muted">
          {done === steps.length
            ? "Everything is connected. Issues, feedback and runs appear here as they come in."
            : `${done} of ${plural(steps.length, "step")} done. They are ticked off here when HELIX sees them working.`}
        </p>
      </header>
      <ol className="border-t border-line">
        {steps.map((step, i) => (
          <StepRow key={step.id} step={step} number={i + 1} next={step === next} />
        ))}
      </ol>
      {!started && hasProject && mayWrite && (
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-sm text-muted">
          You can also write the first issue yourself.
          <Button variant="secondary" size="sm" onClick={() => openCreateIssue()}>
            New issue
          </Button>
        </footer>
      )}
    </section>
  );
}
function StepRow({ step, number, next }: { step: Step; number: number; next: boolean }) {
  const may = useCan(step.needs);
  const { action } = step;
  const variant = next ? "primary" : "secondary";
  return (
    <li className="flex items-start gap-3 border-b border-line px-4 py-3 last:border-b-0">
      <span
        className={cn(
          "mt-px grid size-[18px] shrink-0 place-items-center rounded-full text-2xs font-medium tabular-nums",
          step.done ? "bg-good text-surface" : "text-muted shadow-control",
        )}
      >
        {step.done ? <Check aria-hidden="true" className="size-3" strokeWidth={3} /> : number}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">
          {step.title}
          {step.done && <span className="sr-only">, done</span>}
        </span>
        <span className="mt-0.5 block text-sm text-pretty text-muted">{step.text}</span>
      </span>
      {!step.done &&
        (!may ? (
          <span className="shrink-0 pt-px text-xs text-subtle">Needs an administrator</span>
        ) : !action ? (
          <span className="shrink-0 pt-px text-xs text-subtle">After the project</span>
        ) : action.href ? (
          <Button variant={variant} size="sm" asChild>
            <Link href={action.href}>{action.label}</Link>
          </Button>
        ) : (
          <Button variant={variant} size="sm" onClick={() => runCommand("project.create")}>
            {action.label}
          </Button>
        ))}
    </li>
  );
}
