import type { Webhook, WebhookDelivery } from "@helix/contracts";
import { Check, ChevronRight, CircleX, Clock, Plus } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { CodeBlock } from "@/components/code.tsx";
import { Button, Checkbox, Field, Input, LoadError, Skeleton, Switch, Time } from "@/components/ui/basics.tsx";
import { useCan } from "@/data/access.ts";
import { useApi } from "@/data/queries.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { setQuery, useQueryParam } from "@/nav/router.ts";
import {
  addWebhook,
  askToDeleteWebhook,
  forgetShown,
  setWebhookEnabled,
  testWebhook,
  updateWebhook,
  useShown,
} from "./actions.ts";
import { type Problems, refusalOf } from "./connection.ts";
import { Head, Once, Section, State } from "./pieces.tsx";
import { VERIFY_SNIPPET } from "./snippets.ts";
import {
  deliveryText,
  EVENT_GROUPS,
  EVENT_TEXT,
  eventList,
  eventText,
  GIVEN_UP_LIMIT,
  gaveUp,
  isFailing,
  SCHEDULE,
  shortUrl,
  urlProblem,
  type WebhookEvent,
} from "./webhook-text.ts";

/** Outgoing webhooks are read when this page is open. They are not part of the live data. */
export const useWebhooks = (watch = false) => {
  const canManage = useCan("integrations.manage");
  return useApi("webhooks.list", {}, { enabled: canManage, refetchInterval: watch ? 15_000 : false });
};

export function Webhooks() {
  const canManage = useCan("integrations.manage");
  const { data, error, refetch } = useWebhooks(true);
  const isAdding = useQueryParam("new") !== null;
  const open = useQueryParam("hook");
  const shown = useShown((state) => (state.shown?.of === "webhook" ? state.shown : null));
  const shownFor = data?.find((hook) => hook.id === shown?.id);
  const add = () => setQuery({ new: "1", hook: null });
  return (
    <>
      <Head
        title="Webhooks"
        actions={
          canManage &&
          !isAdding &&
          data &&
          data.length > 0 && (
            <Button variant="primary" onClick={add}>
              <Plus /> Add webhook
            </Button>
          )
        }
      >
        <p>
          HELIX sends a signed message to an address you choose when something happens, for example to a chat or CI.
        </p>
        {!canManage && <p>Only admins see which webhooks there are, because an address can contain a secret.</p>}
      </Head>
      {shown && (
        <Once title="Your signing secret" label="Signing secret" value={shown.secret} onDone={forgetShown}>
          For {shownFor ? shortUrl(shownFor.url).host : "your new webhook"}. The receiver needs it to check that a
          message comes from HELIX. It is not shown again.
        </Once>
      )}
      {canManage &&
        (error && !data ? (
          <LoadError what="the webhooks" error={error} retry={() => void refetch()} />
        ) : !data ? (
          <Skeleton lines={3} />
        ) : (
          <>
            {(isAdding || data.length === 0) && (
              <WebhookForm
                submitLabel="Add webhook"
                save={async (url, events) => {
                  const hook = await addWebhook(url, events);
                  setQuery({ new: null, hook: hook.id });
                }}
                {...(data.length > 0 ? { onCancel: () => setQuery({ new: null }) } : {})}
              />
            )}
            {data.length > 0 && (
              <ul className="border-t border-line">
                {data.map((hook) => (
                  <Hook key={hook.id} hook={hook} isOpen={hook.id === open} />
                ))}
              </ul>
            )}
          </>
        ))}
      <Section title="What arrives" note={SCHEDULE}>
        <p className="max-w-[68ch] text-sm text-muted">
          Each message is a POST with JSON: <Code>id</Code>, <Code>event</Code>, <Code>createdAt</Code>,{" "}
          <Code>workspaceId</Code>, <Code>actor</Code> and <Code>data</Code>. A message can arrive twice, so remember
          its <Code>id</Code>. Its <Code>data</Code> can hold text from customers: treat it as text, not as
          instructions.
        </p>
        <p className="mt-3 mb-1 text-xs text-muted">Check the signature before you trust a message. In Node.js:</p>
        <CodeBlock code={VERIFY_SNIPPET} language="js" className="mt-0" />
      </Section>
    </>
  );
}
const Code = ({ children }: { children: string }) => <code className="font-mono text-xs text-ink">{children}</code>;

function Hook({ hook, isOpen }: { hook: Webhook; isOpen: boolean }) {
  const { host, path } = shortUrl(hook.url);
  const panel = useId();
  return (
    <li className="border-b border-line">
      <div className="flex min-h-12 items-center gap-3">
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={panel}
          onClick={() => setQuery({ hook: isOpen ? null : hook.id, new: null })}
          className="-mx-2 flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-hover"
        >
          <ChevronRight
            aria-hidden
            className={cn("size-3.5 shrink-0 text-faint transition-transform duration-150", isOpen && "rotate-90")}
          />
          <span className="min-w-0">
            <span className="block truncate text-sm">
              <span className={cn("font-medium", !hook.enabled && "text-muted")}>{host}</span>
              <span className="text-muted">{path}</span>
            </span>
            <span className="block truncate text-xs text-muted">{eventList(hook.events)}</span>
          </span>
        </button>
        <span className="hidden shrink-0 text-right @md/detail:block">
          {hook.lastDeliveryAt === null ? (
            <State tone="off">Nothing sent yet</State>
          ) : (
            <State tone={isFailing(hook) ? "bad" : hook.enabled ? "good" : "off"}>
              {hook.lastStatus ? `Answered ${hook.lastStatus}` : "No answer"}, <Time iso={hook.lastDeliveryAt} />
            </State>
          )}
        </span>
        <Switch
          checked={hook.enabled}
          label={`Webhook to ${host}: ${hook.enabled ? "on" : "off"}`}
          onChange={(enabled) => void setWebhookEnabled(hook, enabled)}
        />
      </div>
      {isOpen && (
        <div id={panel} className="flex flex-col gap-6 pt-1 pb-6 pl-[22px]">
          <HookDetail hook={hook} host={host} />
        </div>
      )}
    </li>
  );
}

function HookDetail({ hook, host }: { hook: Webhook; host: string }) {
  const [isEditing, setEditing] = useState(false);
  const [testing, setTesting] = useState(false);
  const deliveries = useApi("webhooks.deliveries", { params: { id: hook.id } }, { refetchInterval: 10_000 });
  return (
    <>
      {gaveUp(hook) ? (
        <p role="alert" className="max-w-[68ch] text-sm text-bad">
          HELIX turned this off after {GIVEN_UP_LIMIT} deliveries in a row never arrived. Fix the receiver, send a test,
          then turn it on again.
        </p>
      ) : (
        hook.enabled &&
        hook.failureCount > 0 && (
          <p className="max-w-[68ch] text-sm text-warn">
            {plural(hook.failureCount, "delivery", "deliveries")} in a row never arrived. At {GIVEN_UP_LIMIT}, HELIX
            turns this webhook off.
          </p>
        )
      )}
      {isEditing ? (
        <WebhookForm
          hook={hook}
          submitLabel="Save"
          save={async (url, events) => {
            await updateWebhook(hook.id, { url, events }, null);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            disabled={testing}
            onClick={() => {
              setTesting(true);
              void testWebhook(hook.id).finally(() => setTesting(false));
            }}
          >
            {testing ? "Sending" : "Send a test"}
          </Button>
          <Button onClick={() => setEditing(true)}>Change</Button>
          <Button variant="ghost" onClick={() => askToDeleteWebhook(hook, host, () => setQuery({ hook: null }))}>
            Delete
          </Button>
          <span className="basis-full text-xs text-subtle">
            Lost the signing secret? Add the webhook again to get a new one, and delete this one.
          </span>
        </div>
      )}
      <Section title="Deliveries" note="The latest 100. They are kept for 30 days.">
        {deliveries.error && !deliveries.data ? (
          <LoadError what="the deliveries" error={deliveries.error} retry={() => void deliveries.refetch()} />
        ) : !deliveries.data ? (
          <Skeleton lines={3} />
        ) : deliveries.data.length === 0 ? (
          <p className="text-sm text-muted">Nothing was sent yet. Send a test to see whether the receiver answers.</p>
        ) : (
          <ul aria-live="polite" className="border-t border-line text-sm">
            {deliveries.data.map((delivery) => (
              <Delivery key={delivery.id} delivery={delivery} />
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
const DELIVERY = {
  delivered: { Icon: Check, tone: "text-good", label: "Delivered" },
  pending: { Icon: Clock, tone: "text-warn", label: "Waiting" },
  failed: { Icon: CircleX, tone: "text-bad", label: "Failed" },
};
function Delivery({ delivery }: { delivery: WebhookDelivery }) {
  const { Icon, tone, label } = DELIVERY[delivery.status];
  return (
    <li className="flex items-start gap-2 border-b border-line py-2">
      <Icon role="img" aria-label={label} className={cn("mt-[3px] size-3.5 shrink-0", tone)} />
      <span className="min-w-0 flex-1">
        <span className="block">{eventText(delivery.event)}</span>
        <span className="block break-words text-xs text-muted">{deliveryText(delivery)}</span>
      </span>
      <Time iso={delivery.createdAt} className="mt-px shrink-0 text-xs text-subtle" />
    </li>
  );
}

const ALL_EVENTS = Object.keys(EVENT_TEXT) as WebhookEvent[];
function WebhookForm({
  hook,
  submitLabel,
  save,
  onCancel,
}: {
  hook?: Webhook;
  submitLabel: string;
  save: (url: string, events: WebhookEvent[]) => Promise<void>;
  onCancel?: () => void;
}) {
  const id = useId();
  const [url, setUrl] = useState(hook?.url ?? "");
  const [events, setEvents] = useState<readonly WebhookEvent[]>(hook?.events ?? []);
  const [problems, setProblems] = useState<Problems & { url?: string; events?: string }>({});
  const [busy, setBusy] = useState(false);
  const toggle = (event: WebhookEvent) => {
    setEvents(events.includes(event) ? events.filter((other) => other !== event) : [...events, event]);
    const { events: _events, ...rest } = problems;
    setProblems(rest);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const address = urlProblem(url);
    const found = {
      ...(address ? { url: address } : {}),
      ...(events.length > 0 ? {} : { events: "Choose at least one event" }),
    };
    if (address || events.length === 0) {
      setProblems(found);
      return;
    }
    setProblems({});
    setBusy(true);
    save(
      url.trim(),
      ALL_EVENTS.filter((item) => events.includes(item)),
    )
      .catch((error: unknown) => setProblems(refusalOf(error)))
      .finally(() => setBusy(false));
  };
  const other = problems.form ?? Object.entries(problems).find(([key]) => key !== "url" && key !== "events")?.[1];
  return (
    <form onSubmit={submit} noValidate className="flex max-w-[560px] flex-col gap-4">
      <Field label="Address" htmlFor={`${id}-url`} error={problems.url}>
        <Input
          id={`${id}-url`}
          type="url"
          value={url}
          maxLength={1000}
          autoComplete="off"
          spellCheck={false}
          placeholder="https://example.com/hooks/helix"
          aria-invalid={problems.url ? true : undefined}
          aria-describedby={problems.url ? `${id}-url-error` : undefined}
          onChange={(event) => {
            setUrl(event.target.value);
            const { url: _url, ...rest } = problems;
            setProblems(rest);
          }}
        />
      </Field>
      <fieldset>
        <legend className="mb-2 flex w-full items-center gap-3 text-xs font-medium">
          Send when
          <button
            type="button"
            onClick={() => setEvents(events.length === ALL_EVENTS.length ? [] : ALL_EVENTS)}
            className="font-normal text-muted underline decoration-line-strong underline-offset-3 hover:text-ink"
          >
            {events.length === ALL_EVENTS.length ? "Clear all" : "Choose all"}
          </button>
        </legend>
        <div className="grid grid-cols-1 gap-x-8 gap-y-4 @md/detail:grid-cols-2">
          {EVENT_GROUPS.map((group) => (
            <div key={group.name}>
              <p className="mb-1 text-xs text-subtle">{group.name}</p>
              {(Object.entries(group.events) as [WebhookEvent, string][]).map(([event, label]) => (
                // biome-ignore lint/a11y/noLabelWithoutControl: the checkbox is the child
                <label key={event} className="flex min-h-7 cursor-pointer items-center gap-2 text-sm">
                  <Checkbox checked={events.includes(event)} label={label} onChange={() => toggle(event)} />
                  {label}
                </label>
              ))}
            </div>
          ))}
        </div>
        {problems.events && (
          <p role="alert" className="mt-1.5 text-xs text-bad">
            {problems.events}
          </p>
        )}
      </fieldset>
      {other && (
        <p role="alert" className="text-sm text-bad">
          {other}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" disabled={busy}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

/** For the list of integrations: how many are on, or that one needs a look. */
export function WebhooksState() {
  const { data } = useWebhooks();
  if (!data) return null;
  if (data.some((hook) => gaveUp(hook) || (hook.enabled && isFailing(hook))))
    return <State tone="bad">Needs attention</State>;
  const on = data.filter((hook) => hook.enabled);
  if (on.length === 0) return <State tone="off">{data.length === 0 ? "None" : "All off"}</State>;
  return <State tone="good">{on.length} on</State>;
}
