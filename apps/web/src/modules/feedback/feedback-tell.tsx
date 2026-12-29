import type { Feedback, Issue } from "@helix/contracts";
import { useId, useState } from "react";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import { Button, Textarea } from "@/components/ui/basics.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived } from "@/data/hooks.ts";
import { mutate } from "@/data/mutate.ts";
import { store } from "@/data/store.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { markHandled } from "./feedback-actions.ts";
import { audienceOf, outcomeOf } from "./feedback-state.ts";

/** Mirrors the server: a broken connection still queues mail and retries, a disabled one does not. */
export const useCanEmail = () =>
  useDerived(["integrations"], () =>
    store.all("integrations").some((each) => each.kind === "email" && each.status !== "disabled"),
  );

const draftFor = (issue: Issue | undefined) =>
  issue?.status === "resolved"
    ? "Hello,\n\nThank you for telling us about this. It is fixed now. If you still run into it, please tell us again."
    : issue?.status === "closed"
      ? "Hello,\n\nThank you for telling us about this. We looked into it and decided not to change it for now, because "
      : "Hello,\n\nThank you for telling us about this. We are working on it and will write again when it is done.";

/**
 * Writes to the people behind reports. Nothing here is optimistic: whether a message goes out is exactly what the
 * person needs to know, so it says "queued" only after the server did it, and names everyone who was left out.
 */
export function TellCustomers({
  item,
  issue,
  onDone,
}: {
  item: Feedback;
  issue: Issue | undefined;
  onDone: () => void;
}) {
  const field = useId();
  const canEmail = useCanEmail();
  const canConnect = useCan("integrations.manage");
  const [message, setMessage] = useState(() => draftFor(issue));
  const [scope, setScope] = useState<"all" | "one">("all");
  const [state, setState] = useState<"writing" | "sending">("writing");
  const [problem, setProblem] = useState<string | null>(null);
  const others = useDerived(
    ["feedback", "issues"],
    () =>
      store
        .by("feedback", "issueId", item.issueId)
        .filter((each) => each.id !== item.id && outcomeOf(each, issue) !== "told"),
    [item.issueId, item.id, issue],
  );
  const chosen = scope === "one" ? [item] : [item, ...others];
  const ids = chosen.map((each) => each.id).join();
  const audience = useDerived(["feedback", "customers"], () => {
    const found = audienceOf(
      ids.split(",").flatMap((id) => store.get("feedback", id) ?? []),
      (id) => store.get("customers", id)?.email,
    );
    // One flat object of text and numbers, so an unrelated change does not draw this again.
    return {
      reachable: found.reachable.join(),
      noAddress: found.noAddress.length,
      anonymous: found.anonymous.length,
      people: found.people,
    };
  }, [ids]);
  const left = [
    audience.noAddress > 0 && `${plural(audience.noAddress, "report")} from people without an email address`,
    audience.anonymous > 0 && `${plural(audience.anonymous, "report")} from people nobody knows`,
  ].filter(Boolean);

  const send = async () => {
    setState("sending");
    setProblem(null);
    const told = audience.reachable.split(",");
    markHandled(told, true);
    try {
      const { sent, skipped } = await mutate(
        "feedback.notify",
        { body: { feedbackIds: told, message: message.trim() } },
        { failure: null },
      );
      if (sent === 0) {
        markHandled(told, false);
        setProblem(`Nothing was sent. ${skipped[0]?.reason ?? "Nobody could be reached"}.`);
        setState("writing");
        return;
      }
      toast({
        message: `${plural(sent, "email")} queued`,
        ...(skipped.length > 0
          ? { detail: `${plural(skipped.length, "report")} left out: ${skipped[0]?.reason.toLowerCase()}` }
          : {}),
      });
      onDone();
    } catch (error) {
      markHandled(told, false);
      setProblem(error instanceof Error ? error.message : "The message could not be sent. Try again.");
      setState("writing");
    }
  };
  /** Someone was called, or written to from another mailbox. Only the person can know, so only they can say so. */
  const markTold = async () => {
    const feedbackIds = chosen.map((each) => each.id);
    setState("sending");
    setProblem(null);
    markHandled(feedbackIds, true);
    try {
      await mutate(
        "feedback.notify",
        { body: { feedbackIds, message: message.trim() || "Told outside HELIX", delivery: "elsewhere" } },
        { failure: null },
      );
      toast({ message: `${plural(feedbackIds.length, "report")} marked as told` });
      onDone();
    } catch (error) {
      markHandled(feedbackIds, false);
      setProblem(error instanceof Error ? error.message : "This could not be saved. Try again.");
      setState("writing");
    }
  };
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ message: `${what} copied` });
    } catch {
      setProblem("The browser did not allow copying. Select the text and copy it yourself.");
    }
  };
  const addresses = () =>
    [
      ...new Set(
        audience.reachable
          .split(",")
          .flatMap((id) => store.get("customers", store.get("feedback", id)?.customerId)?.email ?? []),
      ),
    ].join(", ");
  const nobody = audience.people === 0;

  return (
    <form
      className="border-t border-line px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (canEmail && !nobody && message.trim() && state === "writing") void send();
      }}
    >
      {others.length > 0 && (
        <Parts>
          <Segmented
            label="Who to tell"
            value={scope}
            options={[
              { id: "all", label: `All ${others.length + 1} reports` },
              { id: "one", label: "Only this one" },
            ]}
            onChange={setScope}
          />
        </Parts>
      )}
      <label htmlFor={field} className={cn("mb-1.5 block text-xs text-muted", others.length > 0 && "mt-2.5")}>
        {nobody ? "Nobody can be reached by email" : `Message to ${plural(audience.people, "person", "people")}`}
        {left.length > 0 && <span className="text-subtle">, without {left.join(" and ")}</span>}
      </label>
      <Textarea
        id={field}
        autoFocus
        rows={5}
        maxLength={5000}
        value={message}
        disabled={state === "sending"}
        onChange={(event) => setMessage(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onDone();
          } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
      />
      {!canEmail && !nobody && (
        <p className="mt-2 text-xs text-muted">
          HELIX cannot send this, because no email service is connected.{" "}
          {canConnect ? (
            <Link href="/integrations" className="font-medium text-ink underline underline-offset-3">
              Connect one
            </Link>
          ) : (
            "An administrator can connect one"
          )}
          , or copy the message and the addresses and write from your own mailbox.
        </p>
      )}
      {problem && (
        <p role="alert" className="mt-2 text-xs text-bad">
          {problem}
        </p>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {canEmail ? (
          <Button type="submit" variant="primary" disabled={nobody || !message.trim() || state === "sending"}>
            {state === "sending" ? "Sending" : `Send ${plural(audience.people, "email")}`}
          </Button>
        ) : (
          !nobody && (
            <>
              <Button onClick={() => void copy(message.trim(), "Message")}>Copy message</Button>
              <Button onClick={() => void copy(addresses(), audience.people === 1 ? "Address" : "Addresses")}>
                Copy {audience.people === 1 ? "address" : `${audience.people} addresses`}
              </Button>
            </>
          )
        )}
        <Button
          data-tip="You called them, or wrote from your own mailbox"
          disabled={state === "sending"}
          onClick={() => void markTold()}
        >
          I told {chosen.length === 1 ? "them" : `all ${chosen.length}`}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          {canEmail ? "Cancel" : "Close"}
        </Button>
      </div>
    </form>
  );
}
