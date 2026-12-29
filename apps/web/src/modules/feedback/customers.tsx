import { type Customer, ISSUE_STATUS_LABEL, isOpenStatus, type ObjectRef } from "@helix/contracts";
import { ArrowDown, ArrowUp, Building2, MessageSquarePlus, MoreHorizontal, Plus, SearchX, Trash2 } from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";
import { openContextMenu } from "@/commands/context-menu.tsx";
import { type Command, useCommands } from "@/commands/registry.ts";
import { FilterBar } from "@/components/filter-bar.tsx";
import { ObjectList } from "@/components/list.tsx";
import { Page, TitleNote } from "@/components/page.tsx";
import { Avatar, Button, EmptyState, IconButton, Time } from "@/components/ui/basics.tsx";
import { StatusIcon } from "@/components/ui/icons.tsx";
import { InlineText } from "@/components/ui/inline-text.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { iCan, useCan } from "@/data/access.ts";
import { useDerived, useRow } from "@/data/hooks.ts";
import { refKey } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { dateTime, money, plural, shortDate } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { navigate, setQuery, useQueryParam } from "@/nav/router.ts";
import { compileFilter } from "@/search/filters.ts";
import {
  askToErase,
  FieldRow,
  numberIn,
  planOptions,
  problemWith,
  updateCustomer,
  ValueField,
} from "./customer-fields.tsx";
import { NewCustomerDialog } from "./customer-new.tsx";
import { type CustomerSort, compareCustomers, isCustomerSort, type Ranked, standingOf } from "./customer-state.ts";
import { unfold } from "./feedback-actions.ts";
import { hueOf } from "./feedback-detail.tsx";
import { above, cover, KindIcon, OutcomeText, Part, Rows, rowClass, Side } from "./feedback-parts.tsx";
import { decidingIssue, outcomeOf } from "./feedback-state.ts";

const issueFor = (issueId: string | null) =>
  decidingIssue(store.get("issues", issueId), (id) => store.get("issues", id));
function standing(customerId: string) {
  const items = store.by("feedback", "customerId", customerId);
  return standingOf(items, (index) => {
    const item = items[index];
    return item ? outcomeOf(item, issueFor(item.issueId)) : "new";
  });
}

/* ── The list ── */

const COLUMNS: { id: CustomerSort; label: string; rest?: string; className: string }[] = [
  { id: "name", label: "Customer", className: "min-w-0 flex-1" },
  { id: "plan", label: "Plan", className: "hidden w-28 shrink-0 @xl/customers:flex" },
  { id: "value", label: "Yearly value", className: "hidden w-28 shrink-0 justify-end @2xl/customers:flex" },
  { id: "open", label: "Open", rest: "requests", className: "w-14 shrink-0 justify-end @xl/customers:w-28" },
  { id: "heard", label: "Last wrote", className: "w-20 shrink-0 justify-end" },
];

export function CustomersPage(_props: { params: Record<string, string> }) {
  const query = useQueryParam("q") ?? "";
  const sorted = useQueryParam("sort");
  const isAdding = useQueryParam("new") !== null;
  const reversed = sorted?.startsWith("-") ?? false;
  const wanted = sorted?.replace(/^-/, "") ?? null;
  const sort: CustomerSort = isCustomerSort(wanted) ? wanted : "heard";
  const canWrite = useCan("feedback.write");
  const text = useDeferredValue(query);
  const rows = useDerived(
    ["customers", "feedback", "issues"],
    () =>
      store
        .all("customers")
        .filter(compileFilter("customer", text))
        .map((customer): Ranked => ({ ...customer, ...standing(customer.id) }))
        .sort(compareCustomers(sort, reversed)),
    [text, sort, reversed],
  );
  const total = useDerived(["customers"], () => store.all("customers").length);
  const groups = useMemo(() => [{ key: "all", items: rows }], [rows]);
  const commands = useMemo(
    (): Command[] => [
      {
        id: "customer.create",
        title: "Add a customer",
        group: "Create",
        icon: Building2,
        keywords: "new person company account",
        when: () => iCan("feedback.write"),
        run: () => setQuery({ new: "1" }),
      },
    ],
    [],
  );
  useCommands(commands);
  return (
    <Page
      title="Customers"
      madeOf={["customers", "feedback"]}
      scroll={false}
      status={
        total > 0 ? <TitleNote>{rows.length === total ? total : `${rows.length} of ${total}`}</TitleNote> : undefined
      }
      headerActions={
        <>
          <Button asChild variant="ghost">
            <Link href="/feedback">Feedback</Link>
          </Button>
          {canWrite && (
            <Button variant="primary" onClick={() => setQuery({ new: "1" })}>
              <Plus /> Add customer
            </Button>
          )}
        </>
      }
      filters={
        <FilterBar type="customer" value={query} onChange={(q) => setQuery({ q: q || null })} noun="customers" />
      }
    >
      <div className="@container/customers flex min-h-0 flex-1 flex-col">
        {rows.length > 0 && (
          <div className="flex h-8 shrink-0 items-center gap-4 border-b border-line bg-canvas px-4 text-xs text-subtle">
            {COLUMNS.map((column) => {
              const isOn = column.id === sort;
              return (
                <span key={column.id} className={cn("flex", column.className)}>
                  <button
                    type="button"
                    aria-label={`Sort by ${[column.label, column.rest].filter(Boolean).join(" ").toLowerCase()}`}
                    aria-pressed={isOn}
                    onClick={() => {
                      const next = isOn && !reversed ? `-${column.id}` : column.id;
                      setQuery({ sort: next === "heard" ? null : next });
                    }}
                    className={cn(
                      "relative -mx-1 flex h-6 items-center gap-1 rounded-md px-1 transition-colors pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2 hover:text-ink",
                      isOn && "font-medium text-ink",
                    )}
                  >
                    {column.label}
                    {column.rest && <span className="hidden @xl/customers:inline">{column.rest}</span>}
                    {isOn && (reversed ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
                  </button>
                </span>
              );
            })}
          </div>
        )}
        <ObjectList
          id="customers"
          type="customer"
          label="Customers"
          groups={groups}
          renderRow={renderCustomer}
          selectable={false}
          empty={
            total === 0 ? (
              <EmptyState
                icon={<Building2 />}
                title="No customers yet"
                action={
                  canWrite && (
                    <Button variant="primary" onClick={() => setQuery({ new: "1" })}>
                      <Plus /> Add customer
                    </Button>
                  )
                }
              >
                People appear here with their first report. You can also add those you know already.
              </EmptyState>
            ) : (
              <EmptyState
                icon={<SearchX />}
                title="No customers match"
                action={<Button onClick={() => setQuery({ q: null })}>Show all customers</Button>}
              >
                Remove a filter, or search for part of a name, company or email address.
              </EmptyState>
            )
          }
        />
      </div>
      <NewCustomerDialog
        open={isAdding && canWrite}
        onClose={() => setQuery({ new: null })}
        onCreated={(id) => navigate(`/customers/${id}`, { replace: true })}
      />
    </Page>
  );
}

const renderCustomer = (row: Ranked) => (
  <span className="flex min-w-0 flex-1 items-center gap-4">
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <Avatar user={{ name: row.name, hue: hueOf(row.id) }} />
      <span className="shrink truncate font-medium">{row.name}</span>
      {row.company && (
        <span className="hidden min-w-0 shrink-[2] truncate text-subtle @md/customers:block">{row.company}</span>
      )}
    </span>
    <span className="hidden w-28 shrink-0 truncate text-muted @xl/customers:block">{row.plan}</span>
    <span className="hidden w-28 shrink-0 text-right tabular-nums text-muted @2xl/customers:block">
      {row.value !== null && money(row.value)}
    </span>
    <span className="flex w-14 shrink-0 items-center justify-end gap-2 text-right tabular-nums @xl/customers:w-28">
      {row.untold > 0 && <span className="hidden text-xs text-warn @3xl/customers:inline">{row.untold} to tell</span>}
      <span className={row.open === 0 ? "text-subtle" : undefined}>{row.open}</span>
    </span>
    <span className="w-20 shrink-0 text-right text-xs text-subtle">
      {row.heardAt ? <Time iso={row.heardAt} /> : "Never"}
    </span>
  </span>
);

/* ── One customer ── */

export function CustomerPage({ params }: { params: Record<string, string> }) {
  const customer = useRow("customers", params.id);
  const canWrite = useCan("feedback.write");
  if (!customer)
    return (
      <Page title="Customer">
        <EmptyState
          title="This customer does not exist"
          action={
            <Button asChild>
              <Link href="/customers">Show all customers</Link>
            </Button>
          }
        >
          They were erased, or the address is wrong.
        </EmptyState>
      </Page>
    );
  const target: ObjectRef = { type: "customer", id: customer.id };
  return (
    <Page
      target={target}
      label={customer.name}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <Link href="/customers" className="shrink-0 font-normal text-muted hover:text-ink">
            Customers
          </Link>
          <span className="font-normal text-faint">/</span>
          <span className="truncate">{customer.name}</span>
        </span>
      }
      headerActions={
        <>
          <IconButton label="More actions" onClick={(event) => openContextMenu(target, event.currentTarget)}>
            <MoreHorizontal />
          </IconButton>
          {canWrite && (
            <Button asChild>
              <Link href={`/feedback?new=1&customer=${customer.id}`}>
                <MessageSquarePlus /> <span className="hidden sm:inline">Record feedback</span>
              </Link>
            </Button>
          )}
        </>
      }
    >
      <CustomerDetail key={customer.id} id={customer.id} />
    </Page>
  );
}

const SHOWN = 12;

export function CustomerDetail({ id }: { id: string }) {
  const customer = useRow("customers", id);
  const reports = useDerived(
    ["feedback"],
    () => [...store.by("feedback", "customerId", id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [id],
  );
  const untold = useDerived(
    ["feedback", "issues"],
    () =>
      store
        .by("feedback", "customerId", id)
        .filter((item) => outcomeOf(item, issueFor(item.issueId)) === "fixed")
        .map((item) => item.id),
    [id],
  );
  // One entry for each issue, however many of their reports are on it.
  const waiting = useDerived(
    ["feedback", "issues"],
    () => [
      ...new Set(
        store.by("feedback", "customerId", id).flatMap((item) => {
          const issue = issueFor(item.issueId);
          return issue && isOpenStatus(issue.status) ? [issue.id] : [];
        }),
      ),
    ],
    [id],
  );
  const canWrite = useCan("feedback.write");
  const [all, setAll] = useState(false);
  if (!customer) return <EmptyState title="This customer is not available" />;
  return (
    <div className="@container/detail flex min-h-full flex-col">
      <div className="mx-auto grid w-full max-w-[1176px] flex-1 grid-cols-1 content-start @3xl/detail:grid-cols-[minmax(0,1fr)_var(--hx-side)] @3xl/detail:grid-rows-[auto_1fr] @3xl/detail:content-stretch">
        <div className="min-w-0 px-5 pt-6 @3xl/detail:px-8">
          <div className="flex items-start gap-3">
            <Avatar user={{ name: customer.name, hue: hueOf(customer.id) }} size={32} />
            <div className="min-w-0 flex-1">
              <InlineText
                value={customer.name}
                label="Name"
                disabled={!canWrite}
                className="text-xl font-semibold leading-snug tracking-[-0.01em]"
                onSave={(name) => updateCustomer(id, { name: name.slice(0, 200) })}
              />
              <p className="text-sm text-muted">
                {[
                  customer.company,
                  reports.length > 0
                    ? `${plural(reports.length, "report")} since ${shortDate(reports.at(-1)?.createdAt ?? customer.createdAt)}`
                    : "has not written yet",
                ]
                  .filter(Boolean)
                  .join(", ")}
              </p>
            </div>
          </div>
        </div>
        <aside
          aria-label="About this customer"
          className="px-5 pt-4 @3xl/detail:col-start-2 @3xl/detail:row-span-2 @3xl/detail:row-start-1 @3xl/detail:border-l @3xl/detail:border-line @3xl/detail:px-4 @3xl/detail:pt-6 @3xl/detail:pb-16"
        >
          <Facts customer={customer} canWrite={canWrite} />
        </aside>
        <div className="flex min-w-0 flex-col gap-7 px-5 pt-6 pb-16 @3xl/detail:px-8">
          {untold.length > 0 && (
            <Part title="Fixed, and they do not know yet">
              <Rows>
                {untold.map((each) => (
                  <Untold key={each} id={each} canWrite={canWrite} />
                ))}
              </Rows>
            </Part>
          )}
          {waiting.length > 0 && (
            <Part title="Waiting for" note={plural(waiting.length, "open issue")}>
              <Rows>
                {waiting.map((each) => (
                  <WaitingFor key={each} issueId={each} />
                ))}
              </Rows>
            </Part>
          )}
          <Part title="What they wrote">
            {reports.length === 0 ? (
              <p className="text-sm text-muted">
                Nothing yet. Their reports appear here with what became of them.
                {canWrite && " Record what they told you outside HELIX, so it is not forgotten."}
              </p>
            ) : (
              <Rows>
                {reports.slice(0, all ? undefined : SHOWN).map((item) => (
                  <li key={item.id} className={cn(rowClass, "flex items-start gap-2.5 py-2")}>
                    <span className="flex h-[18px] items-center">
                      <KindIcon kind={item.kind} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-3">
                        <Link
                          href={`/feedback/${item.id}`}
                          data-cover=""
                          data-obj={refKey({ type: "feedback", id: item.id })}
                          className={cn("min-w-0 flex-1 truncate", cover)}
                        >
                          {item.title}
                        </Link>
                        <Time iso={item.createdAt} className="shrink-0 text-xs text-subtle" />
                      </span>
                      <OutcomeText item={item} className="max-w-full" />
                    </span>
                  </li>
                ))}
              </Rows>
            )}
            {reports.length > SHOWN && !all && (
              <button
                type="button"
                onClick={() => setAll(true)}
                className="mt-2 text-xs text-muted underline decoration-line-strong underline-offset-3 hover:text-ink pointer-coarse:min-h-10"
              >
                Show {reports.length - SHOWN} more
              </button>
            )}
          </Part>
          <Erase customer={customer} className="@3xl/detail:hidden" />
        </div>
      </div>
    </div>
  );
}

function Untold({ id, canWrite }: { id: string; canWrite: boolean }) {
  const item = useRow("feedback", id);
  if (!item) return null;
  return (
    <li className={cn(rowClass, "flex items-center gap-2.5 py-2")}>
      <span className="min-w-0 flex-1">
        <Link
          href={`/feedback/${id}`}
          data-cover=""
          data-obj={refKey({ type: "feedback", id })}
          className={cn("block truncate", cover)}
        >
          {item.title}
        </Link>
        <OutcomeText item={item} className="max-w-full" />
      </span>
      {canWrite && (
        <Button
          className={above}
          onClick={() => {
            unfold(id, "tell");
            navigate(`/feedback/${id}`);
          }}
        >
          Tell them
        </Button>
      )}
    </li>
  );
}

function WaitingFor({ issueId }: { issueId: string }) {
  const issue = useRow("issues", issueId);
  const assignee = useRow("users", issue?.assigneeId);
  if (!issue) return null;
  return (
    <li className={cn(rowClass, "flex h-10 items-center gap-2")}>
      <StatusIcon status={issue.status} />
      <span className="shrink-0 tabular-nums text-subtle">{issue.identifier}</span>
      <Link
        href={`/issues/${issue.identifier}`}
        data-cover=""
        data-obj={refKey({ type: "issue", id: issue.id })}
        className={cn("min-w-0 flex-1 truncate", cover)}
      >
        {issue.title}
      </Link>
      <span className="shrink-0 text-xs text-muted">{ISSUE_STATUS_LABEL[issue.status]}</span>
      {assignee && <Avatar user={assignee} />}
    </li>
  );
}

function Facts({ customer, canWrite }: { customer: Customer; canWrite: boolean }) {
  const { id } = customer;
  return (
    <>
      <div>
        <ValueField
          label="Email"
          value={customer.email ?? ""}
          maxLength={320}
          inputMode="email"
          disabled={!canWrite}
          check={problemWith.email}
          onSave={(email) => updateCustomer(id, { email })}
        />
        <ValueField
          label="Company"
          value={customer.company ?? ""}
          maxLength={200}
          disabled={!canWrite}
          onSave={(company) => updateCustomer(id, { company })}
        />
        <FieldRow label="Plan">
          {canWrite ? (
            <Picker
              label="Change the plan"
              placeholder="Find or add a plan"
              options={() => planOptions((plan) => updateCustomer(id, { plan }), customer.plan)}
              create={{
                label: (text) => `Use ${text}`,
                run: (plan) => updateCustomer(id, { plan: plan.slice(0, 80) }),
              }}
              className="-ml-1.5 h-7 w-[calc(100%+6px)] px-1.5 text-left"
            >
              <span className={cn("truncate", !customer.plan && "text-subtle")}>{customer.plan ?? "Add"}</span>
            </Picker>
          ) : (
            (customer.plan ?? <span className="text-subtle">Not known</span>)
          )}
        </FieldRow>
        <ValueField
          label="Yearly value"
          value={customer.value === null ? "" : String(customer.value)}
          {...(customer.value === null ? {} : { shown: money(customer.value) })}
          maxLength={20}
          inputMode="decimal"
          disabled={!canWrite}
          check={problemWith.value}
          onSave={(value) => updateCustomer(id, { value: value === null ? null : numberIn(value) })}
        />
        <ValueField
          label="Your own id"
          value={customer.externalId ?? ""}
          maxLength={200}
          disabled={!canWrite}
          onSave={(externalId) => updateCustomer(id, { externalId })}
        />
        <FieldRow label="Last seen">
          {customer.lastSeenAt ? dateTime(customer.lastSeenAt) : <span className="text-subtle">Not known</span>}
        </FieldRow>
        <FieldRow label="Added">{dateTime(customer.createdAt)}</FieldRow>
      </div>
      <Erase customer={customer} className="hidden @3xl/detail:block" />
    </>
  );
}

/** Beside the facts where there is room, at the very end where there is not. */
function Erase({ customer, className }: { customer: Customer; className: string }) {
  if (!useCan("projects.manage")) return null;
  return (
    <div className={className}>
      <Side title="Personal data">
        <p className="mb-2 text-xs text-muted">
          When somebody asks to be forgotten, HELIX can erase who they are and keep the problem they found.
        </p>
        <Button onClick={() => askToErase(customer)}>
          <Trash2 /> Erase customer
        </Button>
      </Side>
    </div>
  );
}
