import type { Webhook, WebhookDelivery } from "@helix/contracts";
import { plural } from "@/lib/format.ts";

export type WebhookEvent = Webhook["events"][number];
/** In the order things happen. The names are what a receiver sees in X-Helix-Event. */
export const EVENT_GROUPS: { name: string; events: Partial<Record<WebhookEvent, string>> }[] = [
  {
    name: "Feedback and errors",
    events: { "feedback.created": "Feedback arrives", "error_group.created": "A new error appears" },
  },
  {
    name: "Issues",
    events: {
      "issue.created": "An issue is created",
      "issue.updated": "An issue changes",
      "issue.resolved": "An issue is resolved",
    },
  },
  {
    name: "Agent runs",
    events: {
      "execution.started": "A run starts",
      "execution.ready": "A run is ready for review",
      "execution.failed": "A run fails",
      "execution.reviewed": "A run is reviewed",
    },
  },
  { name: "Pull requests", events: { "pull_request.merged": "A pull request is merged" } },
];
export const EVENT_TEXT = Object.assign({}, ...EVENT_GROUPS.map((group) => group.events)) as Record<
  WebhookEvent,
  string
>;
export const eventText = (event: string) => (event === "test" ? "Test" : (EVENT_TEXT[event as WebhookEvent] ?? event));

/* The server's schedule: apps/api/src/modules/webhooks.ts. */
const RETRY_AFTER = ["10 seconds", "1 minute", "5 minutes", "30 minutes", "2 hours"];
export const TRIES = RETRY_AFTER.length + 1;
export const GIVEN_UP_LIMIT = 50;
export const SCHEDULE = `HELIX waits 10 seconds for an answer. If there is none, or it is not a 2xx status, it tries again after ${RETRY_AFTER.slice(0, -1).join(", ")} and ${RETRY_AFTER.at(-1)}. After ${GIVEN_UP_LIMIT} deliveries in a row that never arrived, it turns the webhook off and tells the admins.`;

/** Where a delivery stands, and what happens to it next. */
export function deliveryText(
  delivery: Pick<WebhookDelivery, "status" | "attempts" | "responseStatus" | "error" | "event">,
): string {
  const { status, attempts, responseStatus, error, event } = delivery;
  const answer = responseStatus ? `status ${responseStatus}` : null;
  if (status === "delivered")
    return [`Delivered${answer ? ` with ${answer}` : ""}`, attempts > 1 ? `on try ${attempts}` : ""]
      .filter(Boolean)
      .join(" ");
  const why = error || (answer ? `Answered with ${answer}` : "No answer");
  const sentence = /[.!?]$/.test(why) ? why : `${why}.`;
  if (status === "pending") {
    const wait = RETRY_AFTER[attempts - 1];
    if (attempts === 0 || !wait) return "Waiting to be sent.";
    return `${sentence} Tried ${attempts} of ${TRIES} times. The next try is ${wait} after the last one.`;
  }
  return event === "test"
    ? `${sentence} A test is tried once.`
    : `${sentence} Gave up after ${plural(attempts, "try", "tries")}.`;
}

/** Shortens an address to what tells webhooks apart. */
export function shortUrl(url: string): { host: string; path: string } {
  try {
    const { host, pathname, search } = new URL(url);
    return { host, path: `${pathname === "/" ? "" : pathname}${search}` };
  } catch {
    return { host: url, path: "" };
  }
}
/** Turned off by HELIX, rather than by a person. */
export const gaveUp = (hook: Pick<Webhook, "enabled" | "failureCount">) =>
  !hook.enabled && hook.failureCount >= GIVEN_UP_LIMIT;

/** The last message did not arrive, whether or not HELIX is still trying. */
export const isFailing = (hook: Pick<Webhook, "lastDeliveryAt" | "lastStatus" | "failureCount">) =>
  hook.failureCount > 0 ||
  (hook.lastDeliveryAt !== null && !(hook.lastStatus !== null && hook.lastStatus >= 200 && hook.lastStatus < 300));

/** The events of a webhook, as one line. */
export function eventList(events: readonly WebhookEvent[]): string {
  if (events.length === Object.keys(EVENT_TEXT).length) return "Everything";
  return events.map((event, i) => (i === 0 ? EVENT_TEXT[event] : EVENT_TEXT[event].toLowerCase())).join(", ");
}

/** What is wrong with an address, before the server has a look at it. */
export function urlProblem(input: string): string | null {
  const url = input.trim();
  if (!url) return "Enter the address HELIX should send to";
  try {
    if (["https:", "http:"].includes(new URL(url).protocol)) return null;
  } catch {
    // Falls through to the same advice.
  }
  return "Enter a full address that starts with https://";
}
