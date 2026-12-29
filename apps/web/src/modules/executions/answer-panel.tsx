import type { Execution } from "@helix/contracts";
import { Clock, MessageSquareReply } from "lucide-react";
import { type ReactNode, useId, useMemo, useRef } from "react";
import { openResolve } from "@/app/dialogs.ts";
import { type Command, useCommands } from "@/commands/registry.ts";
import { Button, CommandKeys, Kbd, Textarea } from "@/components/ui/basics.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { useCan } from "@/data/access.ts";
import { useRelated, useRow, useTable } from "@/data/hooks.ts";
import { keepUnfinished, useUnfinished } from "@/data/unfinished.ts";
import { answerKey, placeToGoOn, sendAnswer, useSentAnswers, wentOnIn } from "./answer.ts";
import { alreadyOnIt, whyItWaits } from "./dispatch.ts";
import { Claim } from "./evidence-panel.tsx";

/** For a run that ended with a question: what the agent said, and the place to answer it. */
export function AnswerPanel({ run }: { run: Execution }) {
  const agent = useRow("agents", run.agentId);
  const runs = useRelated("executions", "issueId", run.issueId);
  const canDispatch = useCan("executions.dispatch");
  const sent = useSentAnswers((answers) => answers[run.id]);
  const next = wentOnIn(run, runs);
  const name = agent?.name ?? "The agent";
  return (
    <section
      aria-label={`${name} needs an answer`}
      className="hx-scroll mb-3 max-h-[60%] shrink-0 overflow-y-auto border-y border-line bg-raised px-5 py-3"
    >
      <div className="flex max-w-2xl flex-col gap-3">
        <div>
          <h3 className="text-sm font-medium">
            {next ? `${name} needed an answer` : `${name} changed nothing and needs an answer`}
          </h3>
          {run.failureDetail && <Claim text={run.failureDetail} className="text-ink" />}
        </div>
        {next ? (
          <Note>
            It went on in{" "}
            <ObjectLink target={{ type: "execution", id: next.id }} mark={false}>
              run {next.number}
            </ObjectLink>
            .
          </Note>
        ) : sent !== undefined ? (
          <div role="status" className="text-sm">
            <p className="text-muted">Sending your answer</p>
            <p className="mt-1 whitespace-pre-line [overflow-wrap:anywhere]">{sent}</p>
          </div>
        ) : !canDispatch ? (
          <Note>Waiting for someone who may start agents.</Note>
        ) : agent?.enabled ? (
          <Answer run={run} />
        ) : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Note>{agent ? `${name} is turned off, so it cannot go on.` : "This agent was removed."}</Note>
            <Button onClick={() => openResolve(run.issueId, { previousExecutionId: run.id })}>
              Send another agent
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
const Note = ({ children }: { children: ReactNode }) => <p className="text-sm text-muted">{children}</p>;

function Answer({ run }: { run: Execution }) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const key = answerKey(run.id);
  const text = useUnfinished(key);
  const agent = useRow("agents", run.agentId);
  const runners = useTable("runners");
  const busy = alreadyOnIt(useRelated("executions", "issueId", run.issueId), run.agentId);
  const place = placeToGoOn(run, runners);
  const waits = agent ? whyItWaits(runners, agent.kind, place) : null;
  const commands = useMemo(
    (): Command[] => [
      {
        id: "run.answer",
        title: "Answer the agent",
        group: "Execution",
        icon: MessageSquareReply,
        shortcut: "a",
        keywords: "reply question",
        run: () => field.current?.focus(),
      },
    ],
    [],
  );
  useCommands(commands);
  const isReady = text.trim() !== "" && !busy;
  const send = () => {
    if (isReady) void sendAnswer(run, text);
  };
  return (
    <form
      className="flex flex-col gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.stopPropagation();
          send();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          field.current?.blur();
        }
      }}
    >
      <label htmlFor={id} className="flex items-center gap-2 text-sm font-medium">
        Your answer <CommandKeys id="run.answer" />
      </label>
      <Textarea
        id={id}
        ref={field}
        value={text}
        maxLength={20_000}
        aria-describedby={`${id}-next`}
        onChange={(event) => keepUnfinished(key, event.target.value)}
      />
      <p id={`${id}-next`} aria-live="polite" className="flex items-start gap-1.5 text-xs text-pretty text-muted">
        {busy ? (
          <span>
            {agent?.name} is already on this issue in{" "}
            <ObjectLink target={{ type: "execution", id: busy.id }} mark={false}>
              run {busy.number}
            </ObjectLink>
            . Cancel that run or wait for it to finish.
          </span>
        ) : (
          <>
            {waits && <Clock className="mt-0.5 size-3 shrink-0 text-warn" aria-hidden />}
            <span>
              This starts a new run with the same agent, repository and rules
              {place.runnerId ? ", on the same runner" : ""}. {waits}
            </span>
          </>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="agent" disabled={!isReady}>
          {waits ? "Queue the answer" : "Send the answer"}
          <Kbd keys="mod+enter" className="text-inherit" />
        </Button>
        <Button
          variant="ghost"
          onClick={() => openResolve(run.issueId, { previousExecutionId: run.id, instructions: text })}
        >
          Change the agent or rules
        </Button>
      </div>
    </form>
  );
}
