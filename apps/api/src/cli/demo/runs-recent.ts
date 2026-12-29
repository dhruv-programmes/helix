import { DEFAULT_EXECUTION_LIMITS } from "@helix/contracts";
import { create, edit, type RunSeed } from "./run-seed.ts";

const { maxRepeats } = DEFAULT_EXECUTION_LIMITS;
const FLAKY_COMMAND = "pnpm test refunds --retry 0";

/** The last two weeks: what waits for a person, what went wrong, and what is still open. */
export const RECENT_RUNS: RunSeed[] = [
  {
    issue: "react-upgrade",
    agent: "cursor",
    by: "priya",
    age: 12,
    minutes: 14,
    steps: [
      ["read", "package.json"],
      ["say", "I will start with the packages, then fix what no longer compiles."],
      ["edit", "package.json"],
      [
        "run",
        "pnpm build",
        1,
        "src/checkout/CardForm.tsx(57,11): error TS2345: Argument of type '() => void' is not assignable.",
      ],
      ["read", "src/checkout/CardForm.tsx"],
    ],
    outcome: { end: "canceled" },
  },
  {
    issue: "filter-back",
    agent: "claude",
    by: "priya",
    age: 9,
    minutes: 38,
    instructions: "Move the filters into the address. Keep the old links working.",
    steps: [
      ["read", "src/catalogue/filter-state.ts"],
      ["search", "useFilterState"],
      [
        "say",
        "Fourteen components read the filters from memory. I will add the address as the source and then change them one by one.",
      ],
      ["edit", "src/catalogue/filter-params.ts"],
      ["edit", "src/catalogue/CategoryPage.tsx"],
      [
        "run",
        "pnpm test catalogue",
        1,
        " Test Files  6 failed | 11 passed (17)\n      Tests  19 failed | 84 passed (103)",
      ],
      [
        "say",
        "The facet counts and the sort order share the same state. Splitting them needs more changes than I expected.",
      ],
      ["edit", "src/catalogue/facet-counts.ts"],
      [
        "run",
        "pnpm test catalogue",
        1,
        " Test Files  4 failed | 13 passed (17)\n      Tests  11 failed | 92 passed (103)",
      ],
    ],
    outcome: {
      end: "failed",
      reason: "budget_exceeded",
      detail: "Claude Code reached the spending limit of this run.",
    },
  },
  {
    issue: "flaky-refunds",
    agent: "codex",
    by: "tomas",
    age: 8.2,
    minutes: 11,
    steps: [
      ["read", "src/refunds/refunds.test.ts"],
      ["say", "I need to see the failure once before I change anything."],
      ...Array.from({ length: maxRepeats }, (): RunSeed["steps"][number] => [
        "run",
        FLAKY_COMMAND,
        0,
        " Test Files  1 passed (1)\n      Tests  23 passed (23)",
      ]),
    ],
    outcome: {
      end: "failed",
      reason: "loop_detected",
      detail: `The agent made the same call ${maxRepeats} times in a row: shell ${FLAKY_COMMAND}`,
    },
  },
  {
    issue: "search-synonyms",
    agent: "codex",
    by: "priya",
    age: 6.1,
    minutes: 13,
    instructions: "The word pairs go into a plain text file, one line per group.",
    steps: [
      ["read", "src/search/query.ts"],
      ["edit", "src/search/synonyms.txt"],
      ["edit", "src/search/synonyms.ts"],
      ["edit", "src/search/query.ts"],
      ["edit", "src/search/synonyms.test.ts"],
      ["run", "pnpm test search", 0, " Test Files  5 passed (5)\n      Tests  37 passed (37)"],
    ],
    files: [
      edit("src/search/query.ts", [
        11,
        ` export function toSearchQuery(input: string): SearchQuery {
   const words = tokenize(input);
-  return { all: words.map((word) => ({ any: [word] })) };
+  return { all: words.map((word) => ({ any: synonymsOf(word) })) };
 }`,
      ]),
      create(
        "src/search/synonyms.txt",
        `sofa, couch, settee
cupboard, cabinet
rug, carpet
lamp, light
bedside table, nightstand
footstool, ottoman, pouffe`,
      ),
      create(
        "src/search/synonyms.ts",
        `import source from "./synonyms.txt?raw";

/** One line per group. Every word in a group finds what the others find. */
const groups = source
  .split("\\n")
  .map((line) => line.split(",").map((word) => word.trim()).filter(Boolean))
  .filter((group) => group.length > 1);

const byWord = new Map(groups.flatMap((group) => group.map((word) => [word, group] as const)));

export const synonymsOf = (word: string): string[] => byWord.get(word) ?? [word];`,
      ),
      create(
        "src/search/synonyms.test.ts",
        `import { expect, it } from "vitest";
import { toSearchQuery } from "./query";

it("finds sofas for couch", () => {
  expect(toSearchQuery("couch").all[0]?.any).toContain("sofa");
});

it("leaves other words alone", () => {
  expect(toSearchQuery("mirror").all[0]?.any).toEqual(["mirror"]);
});`,
      ),
    ],
    summary:
      "Search treats the words of a group as the same. The groups are in `src/search/synonyms.txt`. I filled in six groups as a start, the list from support is not in the repository. Names of two words, like “bedside table”, are not matched yet.",
    outcome: {
      end: "approved",
      by: "priya",
      hours: 20,
      note: "The code is fine. Opening it as a draft until Hana's full list is in.",
      draft: true,
    },
  },
  {
    issue: "refund-partial",
    agent: "cursor",
    by: "tomas",
    age: 5,
    minutes: 8,
    investigate: true,
    instructions: "Only find out where the discount gets lost. Do not change anything yet.",
    steps: [
      ["search", "unitPrice"],
      ["read", "src/refunds/create-refund.ts"],
      [
        "say",
        "`createRefund` multiplies the list price by the quantity. The discount is stored on the order and never read here.",
      ],
      ["edit", "src/refunds/create-refund.ts"],
    ],
    outcome: {
      end: "failed",
      reason: "policy_violation",
      detail:
        "This run was not allowed to change files, but the agent changed src/refunds/create-refund.ts. The changes were discarded.",
    },
  },
  {
    issue: "safari-date",
    agent: "codex",
    cloud: true,
    by: "priya",
    age: 4.5,
    minutes: 1,
    steps: [],
    outcome: {
      end: "failed",
      reason: "setup_failed",
      detail:
        'The setup command failed: pnpm install --frozen-lockfile\nERR_PNPM_OUTDATED_LOCKFILE  Cannot install with "frozen-lockfile" because pnpm-lock.yaml is not up to date with package.json',
    },
  },
  {
    issue: "sort-price",
    agent: "claude",
    by: "priya",
    age: 3,
    minutes: 9,
    steps: [
      ["search", 'sort: "price"'],
      ["read", "src/catalogue/sort-options.ts"],
      ["read", "src/search/index-product.ts"],
      ["run", "pnpm test sort", 0, " Test Files  2 passed (2)\n      Tests  9 passed (9)"],
      [
        "say",
        "The shop already sorts by the price the customer pays. The search index still holds the list price for products that were indexed before that field existed.",
      ],
    ],
    summary:
      "I changed nothing. The code sorts by `priceToPay`, and new products are indexed with it. Products indexed before March do not have the field, so they are sorted by their list price. The index has to be built again on the server, which I cannot do from here.",
    solved: false,
    outcome: { end: "failed", reason: "no_changes", detail: "" },
  },
  {
    issue: "refund-partial",
    agent: "claude",
    by: "tomas",
    age: 1.5,
    minutes: 21,
    instructions: "Follow the document “Refund rules”. The sum of all refunds may never exceed what was captured.",
    steps: [
      ["read", "src/refunds/create-refund.ts"],
      ["read", "src/orders/discounts.ts"],
      ["edit", "src/refunds/refund-amount.test.ts"],
      ["run", "pnpm test refund-amount", 1, "AssertionError: expected 4000 to be 3000"],
      ["edit", "src/refunds/refund-amount.ts"],
      ["edit", "src/refunds/create-refund.ts"],
      ["run", "pnpm test refunds", 0, " Test Files  4 passed (4)\n      Tests  31 passed (31)"],
    ],
    files: [
      edit("src/refunds/create-refund.ts", [
        31,
        ` export async function createRefund(order: Order, lines: RefundLine[]) {
-  const amount = lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
+  const amount = refundAmount(order, lines);
   assertRefundable(order, amount);`,
      ]),
      create(
        "src/refunds/refund-amount.ts",
        `import type { Order, RefundLine } from "../orders/types";

/** What the customer paid for these items: the list price, less their share of the discount on the order. */
export function refundAmount(order: Order, lines: RefundLine[]): number {
  const listPrice = order.lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
  const share = 1 - order.discount / listPrice;
  return lines.reduce((sum, line) => sum + Math.round(line.unitPrice * line.quantity * share), 0);
}`,
      ),
      create(
        "src/refunds/refund-amount.test.ts",
        `import { expect, it } from "vitest";
import { refundAmount } from "./refund-amount";

const chair = { sku: "marlow-chair", unitPrice: 4000, quantity: 1 };

it("takes the discount into account", () => {
  const order = { lines: [{ ...chair, quantity: 2 }], discount: 2000 };
  expect(refundAmount(order, [chair])).toBe(3000);
});

it("refunds the list price without a discount", () => {
  const order = { lines: [chair], discount: 0 };
  expect(refundAmount(order, [chair])).toBe(4000);
});`,
      ),
    ],
    summary:
      "A refund now uses the price the customer paid. The test with the numbers from the issue failed before and passes now. Each line is rounded on its own.",
    outcome: {
      end: "changes_requested",
      by: "tomas",
      hours: 4,
      note: "The amount is right for one refund. With three equal items at 25% off, three separate refunds add up to one penny more than was captured. Look at how `rounding` spreads the remainder and use the same function here.",
    },
  },
  {
    issue: "stock-stale",
    agent: "claude",
    by: "priya",
    age: 1.3,
    minutes: 17,
    steps: [
      ["read", "src/product/stock.ts"],
      ["say", "The page asks a cache that is refreshed every hour. I will read the stock directly."],
      ["edit", "src/product/stock.ts"],
      ["edit", "src/basket/add-item.ts"],
      ["run", "pnpm test product/stock.test.ts", 0, " Test Files  1 passed (1)\n      Tests  6 passed (6)"],
      ["say", "The stock tests pass, so the change is complete."],
    ],
    files: [
      edit("src/basket/add-item.ts", [
        12,
        ` export async function addItem(basket: Basket, item: NewItem) {
+  const { available } = await readStock(item.sku);
+  if (available < item.quantity) throw new SoldOut(item.sku, available);
   const line = basket.lines.find((line) => line.sku === item.sku);
   if (line) line.quantity += item.quantity;`,
      ]),
      edit("src/product/stock.ts", [
        4,
        `-const HOUR = 60 * 60 * 1000;
-
-export const readStock = cached(HOUR, async (sku: string): Promise<Stock> => {
-  const response = await inventory.get(\`/stock/\${sku}\`);
-  return { available: response.available, updatedAt: response.updatedAt };
-});
+/** Never cached: during a promotion the last items are gone within minutes. */
+export async function readStock(sku: string): Promise<Stock> {
+  const response = await inventory.get(\`/stock/\${sku}\`);
+  return { available: response.available, updatedAt: response.updatedAt };
+}`,
      ]),
    ],
    summary:
      "Stock is read when the page opens and checked again when an item goes into the basket. The cache is gone. All tests pass.",
    testsFailed: ` FAIL  src/basket/add-item.test.ts > addItem > adds the quantity to an item that is already in the basket
AssertionError: expected 5 to be 3

 FAIL  src/basket/add-item.test.ts > addItem > stops at the number in stock
Error: No answer was prepared for GET /stock/marlow-chair

 Test Files  1 failed | 53 passed (54)
      Tests  2 failed | 341 passed (343)`,
    outcome: { end: "ready" },
  },
  {
    issue: "webhook-timeouts",
    agent: "codex",
    by: "tomas",
    age: 1.1,
    minutes: 19,
    instructions: "Give deliveries their own workers. Do not touch the export itself.",
    steps: [
      ["read", "src/jobs/worker.ts"],
      ["read", "src/webhooks/worker.ts"],
      [
        "say",
        "Exports and deliveries take jobs from one queue with a single worker, so a delivery waits until the export is done.",
      ],
      ["edit", "src/jobs/queues.ts"],
      ["edit", "src/jobs/worker.ts"],
      ["edit", "src/jobs/queues.test.ts"],
      ["run", "pnpm test jobs webhooks", 0, " Test Files  6 passed (6)\n      Tests  40 passed (40)"],
    ],
    files: [
      create(
        "src/jobs/queues.ts",
        `/** Each queue has its own workers, so a long export never makes a delivery wait. */
export const QUEUES = {
  webhooks: { kinds: ["webhook.deliver"], workers: 4 },
  exports: { kinds: ["export.nightly", "report.settlement"], workers: 1 },
} as const;

export type QueueName = keyof typeof QUEUES;`,
      ),
      create(
        "src/jobs/queues.test.ts",
        `import { expect, it } from "vitest";
import { startWorkers } from "./worker";
import { job, memoryStore } from "../test/jobs";

it("delivers webhooks while an export is running", async () => {
  const store = memoryStore([job("export.nightly", { never: true }), job("webhook.deliver")]);
  const workers = startWorkers(store);
  await store.finished("webhook.deliver");
  expect(store.running()).toEqual(["export.nightly"]);
  await workers.stop();
});`,
      ),
      edit("src/jobs/worker.ts", [
        18,
        `-export function startWorkers(store: JobStore) {
-  return runWorker(store, { kinds: ALL_KINDS });
+export function startWorkers(store: JobStore) {
+  const workers = Object.values(QUEUES).flatMap(({ kinds, workers }) =>
+    Array.from({ length: workers }, () => runWorker(store, { kinds })),
+  );
+  return { stop: () => Promise.all(workers.map((worker) => worker.stop())) };
 }`,
      ]),
    ],
    summary:
      "Webhook deliveries have four workers of their own, exports keep one. A test holds an export open and checks that a delivery still finishes. I have not measured this against the real warehouse endpoint.",
    outcome: {
      end: "approved",
      by: "owner",
      hours: 6,
      note: "Small and easy to follow. Let's merge it before tonight's export.",
    },
  },
  {
    issue: "offline-orders",
    agent: "cursor",
    by: "kofi",
    age: 0.8,
    minutes: 22,
    steps: [
      ["read", "src/orders/OrdersScreen.tsx"],
      ["edit", "src/orders/recent-orders.ts"],
      ["edit", "src/orders/recent-orders.test.ts"],
      ["edit", "src/orders/OrdersScreen.tsx"],
      ["edit", "src/i18n/en.json"],
      ["run", "pnpm test orders", 0, "Tests: 14 passed, 14 total"],
    ],
    files: [
      edit("src/i18n/en.json", [
        88,
        `   "orders.empty": "No orders yet",
+  "orders.updated": "Updated {{time}}. Connect to see changes.",
   "orders.title": "Orders",`,
      ]),
      edit("src/orders/OrdersScreen.tsx", [
        16,
        ` export function OrdersScreen() {
-  const { data: orders = [] } = useOrders();
+  const { data } = useOrders();
+  const saved = useSavedOrders(data);
+  const orders = data ?? saved?.orders ?? [];
 
   return (
     <Screen title={t("orders.title")}>
+      {!data && saved && <Notice>{t("orders.updated", { time: formatTime(saved.savedAt) })}</Notice>}
       <OrderList orders={orders} />
     </Screen>`,
      ]),
      create(
        "src/orders/recent-orders.ts",
        `import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Order } from "./types";

const KEY = "recent-orders";
const KEPT = 20;

export interface SavedOrders {
  orders: Order[];
  savedAt: string;
}

export async function saveRecentOrders(orders: Order[], now = new Date()): Promise<void> {
  const saved: SavedOrders = { orders: orders.slice(0, KEPT), savedAt: now.toISOString() };
  await AsyncStorage.setItem(KEY, JSON.stringify(saved));
}

export async function readRecentOrders(): Promise<SavedOrders | null> {
  const text = await AsyncStorage.getItem(KEY);
  return text ? (JSON.parse(text) as SavedOrders) : null;
}`,
      ),
      create(
        "src/orders/recent-orders.test.ts",
        `import { readRecentOrders, saveRecentOrders } from "./recent-orders";
import { order } from "../test/fixtures";

it("keeps the last twenty orders and when they were saved", async () => {
  const now = new Date("2026-01-05T09:30:00Z");
  await saveRecentOrders(Array.from({ length: 25 }, (_, i) => order({ id: \`ord_\${i}\` })), now);
  const saved = await readRecentOrders();
  expect(saved?.orders).toHaveLength(20);
  expect(saved?.savedAt).toBe(now.toISOString());
});`,
      ),
    ],
    summary:
      "The last 20 orders are kept on the phone and shown without a connection, with the time they were saved. Orders are removed at sign-out only if the app's storage is cleared there, which I did not check.",
    notVerified: true,
    outcome: { end: "ready" },
  },
  {
    issue: "photo-upload",
    agent: "claude",
    cloud: true,
    by: "kofi",
    age: 0.6,
    minutes: 12,
    steps: [
      ["read", "src/returns/upload-photos.ts"],
      [
        "say",
        "All four photos are sent in one request at full size. I will make them smaller first, then send them one by one.",
      ],
      ["edit", "src/returns/shrink-photo.ts"],
      ["run", "pnpm test shrink-photo", 0, "Tests: 4 passed, 4 total"],
      ["edit", "src/returns/upload-photos.ts"],
    ],
    outcome: { end: "paused" },
  },
  {
    issue: "pay-button",
    agent: "claude",
    by: "owner",
    age: 0.34,
    minutes: 23,
    instructions:
      "Customers cannot pay after changing their address. Fix the cause, and make sure the button never fails without saying why.",
    steps: [
      [
        "say",
        "The error comes from `submitPayment`, which reads `quote.id`. I will find out how the quote can be missing.",
      ],
      ["read", "src/checkout/submit-payment.ts"],
      ["search", "useDeliveryQuote"],
      ["read", "src/checkout/use-delivery-quote.ts"],
      ["read", "src/checkout/PayButton.tsx"],
      [
        "say",
        "Found it. Saving an address clears the quote on the server, but the page asks for a new one only when the basket changes. From then on there is no quote, and the button throws inside its click handler, where nobody sees it.",
      ],
      ["edit", "src/checkout/change-address.test.tsx"],
      [
        "run",
        "pnpm test change-address",
        1,
        ` FAIL  src/checkout/change-address.test.tsx > asks for a new quote after the address changes
TypeError: Cannot read properties of undefined (reading 'id')

 Test Files  1 failed (1)
      Tests  3 failed (3)`,
      ],
      ["say", "The test shows the same error as the customers' reports. Now the fix."],
      ["edit", "src/checkout/use-delivery-quote.ts"],
      ["edit", "src/checkout/submit-payment.ts"],
      ["edit", "src/checkout/PayButton.tsx"],
      ["edit", "src/checkout/copy.ts"],
      ["run", "pnpm test change-address", 0, " Test Files  1 passed (1)\n      Tests  3 passed (3)"],
      ["run", "pnpm test src/checkout", 0, " Test Files  12 passed (12)\n      Tests  87 passed (87)"],
      ["run", "pnpm lint", 0, "Checked 236 files in 1.2s. No fixes applied."],
    ],
    files: [
      edit("src/checkout/PayButton.tsx", [
        9,
        ` export function PayButton({ checkout }: Props) {
   const [paying, setPaying] = useState(false);
+  const [problem, setProblem] = useState<string>();
+  const { quote } = checkout;
 
   const onClick = async () => {
+    if (quote.status !== "ready") return;
     setPaying(true);
-    await submitPayment(checkout);
-    setPaying(false);
+    setProblem(undefined);
+    try {
+      await submitPayment({ ...checkout, quote: quote.value });
+    } catch (error) {
+      setProblem(copy.paymentNotStarted);
+      reportError(error);
+    } finally {
+      setPaying(false);
+    }
   };
 
   return (
-    <button type="button" className="primary" onClick={onClick} disabled={paying}>
-      Pay now
-    </button>
+    <>
+      <button type="button" className="primary" onClick={onClick} disabled={paying || quote.status !== "ready"}>
+        {quote.status === "loading" ? copy.updatingDelivery : copy.payNow}
+      </button>
+      <p role="alert">{quote.status === "failed" ? copy.noDeliveryPrice : problem}</p>
+    </>
   );
 }`,
      ]),
      create(
        "src/checkout/change-address.test.tsx",
        `import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { Checkout } from "./Checkout";
import { api, basket } from "../test/checkout";

async function changeAddress() {
  await userEvent.click(screen.getByRole("button", { name: "Change address" }));
  await userEvent.type(screen.getByLabelText("Postcode"), "LS2 7EW");
  await userEvent.click(screen.getByRole("button", { name: "Save address" }));
}

it("asks for a new quote after the address changes", async () => {
  render(<Checkout basket={basket()} />);
  await changeAddress();
  await waitFor(() => expect(api.requests("POST /delivery-quotes")).toHaveLength(2));
});

it("pays with the quote for the new address", async () => {
  render(<Checkout basket={basket()} />);
  await changeAddress();
  await userEvent.click(await screen.findByRole("button", { name: "Pay now" }));
  expect(api.requests("POST /charges")[0]?.body).toMatchObject({ quoteId: "quote_2" });
});

it("says so when there is no price for the new address", async () => {
  api.failOnce("POST /delivery-quotes", { after: 1 });
  render(<Checkout basket={basket()} />);
  await changeAddress();
  expect(await screen.findByRole("alert")).toHaveTextContent("We could not get a delivery price");
  expect(screen.getByRole("button", { name: "Pay now" })).toBeDisabled();
});`,
      ),
      edit("src/checkout/copy.ts", [
        3,
        ` export const copy = {
   payNow: "Pay now",
+  updatingDelivery: "Updating delivery…",
+  noDeliveryPrice: "We could not get a delivery price for this address. Check the postcode, or try again.",
+  paymentNotStarted: "The payment did not start. You have not been charged. Try again.",
   changeAddress: "Change address",`,
      ]),
      edit("src/checkout/submit-payment.ts", [
        38,
        ` interface ReadyCheckout {
   basket: Basket;
-  quote?: DeliveryQuote;
+  quote: DeliveryQuote;
   card: CardToken;
 }
 
 export async function submitPayment(checkout: ReadyCheckout) {`,
      ]),
      edit("src/checkout/use-delivery-quote.ts", [
        7,
        `-export function useDeliveryQuote(basketId: string, address: Address) {
-  const [quote, setQuote] = useState<DeliveryQuote>();
+export type QuoteState =
+  | { status: "loading" }
+  | { status: "ready"; value: DeliveryQuote }
+  | { status: "failed" };
+
+/** A quote belongs to one address, so saving another address asks for a new one. */
+export function useDeliveryQuote(basketId: string, address: Address): QuoteState {
+  const [quote, setQuote] = useState<QuoteState>({ status: "loading" });
 
   useEffect(() => {
-    requestQuote(basketId, address).then(setQuote);
-  }, [basketId]);
+    // The answer for an earlier address may arrive after the one for the current address.
+    const request = new AbortController();
+    setQuote({ status: "loading" });
+    requestQuote(basketId, address, request.signal).then(
+      (value) => setQuote({ status: "ready", value }),
+      () => {
+        if (!request.signal.aborted) setQuote({ status: "failed" });
+      },
+    );
+    return () => request.abort();
+  }, [basketId, address]);
 
   return quote;
 }`,
      ]),
    ],
    summary: `**Cause.** Saving a new address clears the delivery quote on the server, but the page only asked for a quote when the basket changed. After that there was no quote, and \`submitPayment\` failed inside the click handler without telling anyone.

**What changed**
- A new address asks for a new quote. An answer for an earlier address is ignored.
- The button waits for the quote and shows “Updating delivery…” in the meantime.
- If there is no price for the address, or the payment does not start, the page says so.

**What I checked.** Three new tests failed with the reported error before the change and pass now. The other checkout tests and the linter pass.

**What I did not check.** I did not open the page in a browser, and I did not try the trade checkout with several saved addresses.`,
    outcome: { end: "ready" },
  },
  {
    issue: "push-late",
    agent: "codex",
    cloud: true,
    by: "kofi",
    age: 0.19,
    minutes: 16,
    steps: [
      ["read", "src/push/register.ts"],
      [
        "say",
        "The app asks for one channel. It needs a second one for deliveries, so the service can send them first.",
      ],
      ["edit", "src/push/channels.ts"],
      ["edit", "src/push/channels.test.ts"],
      ["run", "pnpm test push", 0, "Tests: 8 passed, 8 total"],
    ],
    files: [
      edit("src/push/channels.ts", [
        3,
        `-export const CHANNELS = [{ id: "default", name: "Notifications", importance: "default" }] as const;
+/** Deliveries have their own channel, so a campaign to every customer cannot hold them up. */
+export const CHANNELS = [
+  { id: "deliveries", name: "Deliveries", importance: "high" },
+  { id: "offers", name: "Offers", importance: "low" },
+] as const;`,
      ]),
      create(
        "src/push/channels.test.ts",
        `import { CHANNELS } from "./channels";

it("keeps deliveries apart from offers", () => {
  expect(CHANNELS.map((channel) => channel.id)).toEqual(["deliveries", "offers"]);
});`,
      ),
    ],
    summary:
      "The app registers a channel for deliveries and one for offers. The service that sends the messages has to use them, and it is not in this repository.",
    outcome: { end: "verifying" },
  },
  {
    issue: "bank-loop",
    agent: "claude",
    by: "tomas",
    age: 0.21,
    minutes: 6,
    instructions: "Store the attempt before the customer is sent to the bank.",
    steps: [
      ["read", "src/bank/handle-return.ts"],
      ["read", "src/attempts/find-attempt.ts"],
      ["say", "The attempt is saved after the redirect is sent, so a fast bank can answer first."],
      ["edit", "src/bank/handle-return.test.ts"],
      ["run", "pnpm test handle-return", 1, "PaymentStateError: Attempt patt_1 is not known"],
      ["edit", "src/bank/start-confirmation.ts"],
    ],
    outcome: { end: "running" },
  },
  {
    issue: "payout-retry",
    agent: "codex",
    cloud: true,
    by: "tomas",
    age: 0.17,
    minutes: 0,
    steps: [],
    outcome: { end: "preparing" },
  },
  {
    issue: "slow-category",
    agent: "codex",
    by: "owner",
    age: 0.09,
    minutes: 0,
    instructions: "Start with the images: send the size that is shown. Leave the facet counts for a second run.",
    steps: [],
    outcome: { end: "queued" },
  },
];
