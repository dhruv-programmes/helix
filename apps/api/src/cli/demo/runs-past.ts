import { create, edit, type RunSeed } from "./run-seed.ts";

/** Runs whose work is finished: merged, or replaced by a later attempt. */
export const PAST_RUNS: RunSeed[] = [
  {
    issue: "date-format",
    agent: "claude",
    by: "priya",
    age: 80.5,
    minutes: 6,
    steps: [
      ["search", "formatDeliveryDate"],
      ["read", "src/checkout/delivery-date.ts"],
      ["say", "The month and day are joined by hand, so every visitor sees the American order."],
      ["edit", "src/checkout/delivery-date.test.ts"],
      ["run", "pnpm test delivery-date", 1, "AssertionError: expected '04/09' to be '9 April'"],
      ["edit", "src/checkout/delivery-date.ts"],
      ["run", "pnpm test delivery-date", 0, " Test Files  1 passed (1)\n      Tests  3 passed (3)"],
    ],
    files: [
      edit("src/checkout/delivery-date.ts", [
        1,
        `-import { pad } from "../format/pad";
+import { currentLocale } from "../i18n/locale";
 
-/** Shown on the confirmation page and in the order email. */
-export const formatDeliveryDate = (date: Date) =>
-  \`\${pad(date.getMonth() + 1)}/\${pad(date.getDate())}\`;
+/**
+ * Shown on the confirmation page and in the order email. The month is a word, so nobody has to guess whether 04/09 is
+ * in April or in September.
+ */
+export const formatDeliveryDate = (date: Date, locale = currentLocale()) =>
+  new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" }).format(date);`,
      ]),
      create(
        "src/checkout/delivery-date.test.ts",
        `import { expect, it } from "vitest";
import { formatDeliveryDate } from "./delivery-date";

const date = new Date(2026, 3, 9);

it.each([
  ["en-GB", "9 April"],
  ["en-US", "April 9"],
  ["pt-PT", "9 de abril"],
])("writes the month as a word in %s", (locale, expected) => {
  expect(formatDeliveryDate(date, locale)).toBe(expected);
});`,
      ),
    ],
    summary:
      "Delivery dates now use the customer's locale and write the month as a word. I added a test for British, American and Portuguese customers and saw it fail before the change. I did not look at the order email in a mail client.",
    outcome: { end: "merged", by: "priya", deployed: true },
  },
  {
    issue: "db-pool",
    agent: "codex",
    by: "tomas",
    age: 74,
    minutes: 9,
    steps: [
      ["read", "src/db/pool.ts"],
      ["search", "maxConnections"],
      ["say", "The pool is limited to 20 connections while the database accepts 100."],
      ["edit", "src/db/pool.ts"],
      ["run", "pnpm test db", 0, " Test Files  4 passed (4)\n      Tests  21 passed (21)"],
    ],
    files: [
      edit("src/db/pool.ts", [
        6,
        ` export const pool = new Pool({
   connectionString: config.databaseUrl,
-  max: 20,
+  max: 80,
   idleTimeoutMillis: 30_000,
   connectionTimeoutMillis: 5_000,
 });`,
      ]),
    ],
    summary:
      "Raised the connection limit from 20 to 80, below the 100 the database accepts. The existing tests pass. I could not reproduce the load of a flash sale here.",
    outcome: { end: "merged", by: "tomas", note: "Good enough to get through the weekend." },
  },
  {
    issue: "test-cards",
    agent: "claude",
    cloud: true,
    by: "tomas",
    age: 70.6,
    minutes: 5,
    steps: [
      ["read", "src/charges/create-charge.ts"],
      ["edit", "src/charges/test-cards.test.ts"],
      ["run", "pnpm test test-cards", 1, "Error: Failed to load ./test-cards.ts"],
      ["edit", "src/charges/test-cards.ts"],
      ["edit", "src/charges/create-charge.ts"],
      ["run", "pnpm test charges", 0, " Test Files  6 passed (6)\n      Tests  44 passed (44)"],
    ],
    files: [
      edit("src/charges/create-charge.ts", [
        22,
        ` export async function createCharge(input: ChargeInput) {
   const card = await vault.read(input.cardToken);
+  if (config.production && isTestCard(card.number)) throw new CardRefused("test_card");
   const attempt = await saveAttempt(input);
   return authorize(attempt, card);
 }`,
      ]),
      create(
        "src/charges/test-cards.ts",
        `/** Published by card networks for testing. They must never reach the bank from production. */
const TEST_CARDS = new Set(["4242424242424242", "4000000000000002", "5555555555554444"]);

export const isTestCard = (number: string) => TEST_CARDS.has(number.replace(/\\D/g, ""));`,
      ),
      create(
        "src/charges/test-cards.test.ts",
        `import { expect, it } from "vitest";
import { isTestCard } from "./test-cards";

it("recognises a test number however it is written", () => {
  expect(isTestCard("4242 4242 4242 4242")).toBe(true);
  expect(isTestCard("4242-4242-4242-4242")).toBe(true);
});

it("lets other numbers through", () => {
  expect(isTestCard("4929 1234 5678 9012")).toBe(false);
});`,
      ),
    ],
    summary:
      "Production refuses the published test numbers before anything is sent to the bank. Other environments still accept them. The list holds the three numbers from our logs, not every number that exists.",
    outcome: { end: "merged", by: "owner", deployed: true },
  },
  {
    issue: "crash-tracking",
    agent: "claude",
    cloud: true,
    by: "kofi",
    age: 59.5,
    minutes: 7,
    steps: [
      ["read", "src/tracking/stop-label.ts"],
      ["say", "The label reads `stop.arrivesAt`, and parcels in the warehouse have no stop yet."],
      ["edit", "src/tracking/TrackingScreen.tsx"],
      ["run", "pnpm test tracking", 0, "Tests: 9 passed, 9 total"],
    ],
    files: [
      edit("src/tracking/TrackingScreen.tsx", [
        58,
        ` export function TrackingScreen({ order }: Props) {
+  const parcels = order.parcels.filter((parcel) => parcel.stop);
   return (
     <Screen title={t("tracking.title")}>
-      {order.parcels.map((parcel) => (
+      {parcels.map((parcel) => (
         <ParcelRow key={parcel.id} label={stopLabel(parcel.stop)} />
       ))}
     </Screen>`,
      ]),
    ],
    summary:
      "The tracking screen no longer closes the app: parcels without a stop are left out of the list. The existing tests pass. I did not add one.",
    outcome: {
      end: "rejected",
      by: "kofi",
      hours: 5,
      note: "This hides the second parcel, so people will think it is lost. Show it with “Being packed” instead.",
    },
  },
  {
    issue: "crash-tracking",
    agent: "claude",
    cloud: true,
    by: "kofi",
    age: 58.1,
    minutes: 11,
    instructions: "Keep every parcel in the list. One without a stop says “Being packed”.",
    steps: [
      ["read", "src/tracking/stop-label.ts"],
      ["edit", "src/tracking/stop-label.test.ts"],
      ["run", "pnpm test stop-label", 1, "TypeError: Cannot read properties of undefined (reading 'arrivesAt')"],
      ["edit", "src/tracking/stop-label.ts"],
      ["edit", "src/i18n/en.json"],
      ["run", "pnpm test tracking", 0, "Tests: 12 passed, 12 total"],
    ],
    files: [
      edit("src/i18n/en.json", [
        141,
        `   "tracking.title": "Your delivery",
+  "tracking.packing": "Being packed",
   "tracking.arrives": "Arrives {{time}}",`,
      ]),
      edit("src/tracking/stop-label.ts", [
        14,
        `-export function stopLabel(stop: Stop) {
+/** A parcel has no stop until it leaves the warehouse. */
+export function stopLabel(stop: Stop | undefined) {
+  if (!stop) return t("tracking.packing");
   if (stop.deliveredAt) return t("tracking.delivered", { time: formatTime(stop.deliveredAt) });
   return t("tracking.arrives", { time: formatTime(stop.arrivesAt) });
 }`,
      ]),
      create(
        "src/tracking/stop-label.test.ts",
        `import { stopLabel } from "./stop-label";

it("says that a parcel without a stop is being packed", () => {
  expect(stopLabel(undefined)).toBe("Being packed");
});

it("shows when a parcel arrives", () => {
  expect(stopLabel({ arrivesAt: new Date(2026, 0, 5, 14, 30) })).toBe("Arrives 14:30");
});`,
      ),
    ],
    summary:
      "A parcel without a stop stays in the list and says “Being packed”. The new test failed with the reported error before the change. Only English has the new text, the other languages fall back to it.",
    outcome: { end: "merged", by: "kofi", deployed: true, confirmedBy: "hana" },
  },
  {
    issue: "cookie-banner",
    agent: "codex",
    by: "priya",
    age: 58.6,
    minutes: 5,
    steps: [
      ["read", "src/consent/save-choice.ts"],
      ["edit", "src/consent/save-choice.ts"],
      ["run", "pnpm test consent", 0, " Test Files  2 passed (2)\n      Tests  8 passed (8)"],
    ],
    files: [
      edit("src/consent/save-choice.ts", [
        9,
        ` export function saveChoice(choice: ConsentChoice) {
-  document.cookie = \`consent=\${choice}; path=/\`;
+  document.cookie = \`consent=\${choice}; path=/; max-age=\${SIX_MONTHS}\`;
 }
+
+const SIX_MONTHS = 182 * 24 * 60 * 60;`,
      ]),
    ],
    summary: "The choice is now kept for six months. The existing consent tests pass.",
    outcome: { end: "merged", by: "priya" },
  },
  {
    issue: "idempotency",
    agent: "codex",
    by: "tomas",
    age: 50,
    minutes: 24,
    instructions: "Keep the change inside `src/charges`. I will write the migration myself.",
    steps: [
      ["read", "src/charges/create-charge.ts"],
      ["read", "src/http/routes/charges.ts"],
      ["say", "Two requests can pass the lookup before either has stored its attempt."],
      ["edit", "src/charges/idempotency.ts"],
      ["edit", "src/http/routes/charges.ts"],
      ["edit", "src/charges/idempotency.test.ts"],
      ["run", "pnpm test charges", 0, " Test Files  7 passed (7)\n      Tests  49 passed (49)"],
    ],
    files: [
      create(
        "src/charges/idempotency.ts",
        `import { db } from "../db/client";

/** Returns the stored response when this key was used before. */
export async function once<T>(accountId: string, key: string, work: () => Promise<T>): Promise<T> {
  const earlier = await db.idempotencyKeys.find({ accountId, key });
  if (earlier) return earlier.response as T;
  const response = await work();
  await db.idempotencyKeys.insert({ accountId, key, response });
  return response;
}`,
      ),
      create(
        "src/charges/idempotency.test.ts",
        `import { expect, it, vi } from "vitest";
import { once } from "./idempotency";

it("answers a repeated key with the first response", async () => {
  const work = vi.fn(async () => ({ id: "ch_1" }));
  await once("acc_1", "k1", work);
  expect(await once("acc_1", "k1", work)).toEqual({ id: "ch_1" });
  expect(work).toHaveBeenCalledTimes(1);
});`,
      ),
      edit("src/http/routes/charges.ts", [
        18,
        ` router.post("/charges", async (request, reply) => {
   const input = chargeInput.parse(request.body);
-  return reply.code(201).send(await createCharge(input));
+  const key = request.headers["idempotency-key"];
+  if (typeof key !== "string") throw new BadRequest("Send an Idempotency-Key header");
+  return reply.code(201).send(await once(request.account.id, key, () => createCharge(input)));
 });`,
      ]),
    ],
    summary:
      "`POST /charges` needs an Idempotency-Key header and answers a repeated key with the stored response. All tests pass. Expiry after 24 hours is not part of this change.",
    outcome: {
      end: "changes_requested",
      by: "tomas",
      hours: 3,
      note: "This closes the window for slow retries, not for two requests at the same moment. Both can pass the lookup before either inserts. Claim the key first and let the unique constraint decide.",
    },
  },
  {
    issue: "idempotency",
    agent: "codex",
    by: "tomas",
    age: 47,
    minutes: 31,
    follows: true,
    instructions: "Keep the change inside `src/charges`. I will write the migration myself.",
    steps: [
      ["say", "I will insert the key before the charge is made, so the constraint picks one winner."],
      ["edit", "src/charges/idempotency.test.ts"],
      ["run", "pnpm test idempotency", 1, "AssertionError: expected work to be called 1 times, but got 2 times"],
      ["edit", "src/charges/idempotency.ts"],
      ["run", "pnpm test idempotency", 0, " Test Files  1 passed (1)\n      Tests  4 passed (4)"],
      ["run", "pnpm test", 0, " Test Files  38 passed (38)\n      Tests  271 passed (271)"],
    ],
    files: [
      create(
        "src/charges/idempotency.ts",
        `import { db } from "../db/client";
import { Conflict } from "../http/errors";

const DAY = 24 * 60 * 60 * 1000;

/**
 * Does the work once per key. The key is claimed before the work starts, so of two requests at the same moment the
 * unique constraint lets one through. The other is told to try again, or gets the response if it is there already.
 */
export async function once<T>(accountId: string, key: string, work: () => Promise<T>): Promise<T> {
  const claimed = await db.idempotencyKeys.insertOrIgnore({ accountId, key, expiresAt: new Date(Date.now() + DAY) });
  if (!claimed) {
    const earlier = await db.idempotencyKeys.find({ accountId, key });
    if (earlier?.response) return earlier.response as T;
    throw new Conflict("A request with this key is still running. Try again in a moment.");
  }
  try {
    const response = await work();
    await db.idempotencyKeys.complete({ accountId, key, response });
    return response;
  } catch (error) {
    await db.idempotencyKeys.release({ accountId, key });
    throw error;
  }
}`,
      ),
      create(
        "src/charges/idempotency.test.ts",
        `import { expect, it, vi } from "vitest";
import { once } from "./idempotency";

const charge = () => vi.fn(async () => ({ id: "ch_1" }));

it("answers a repeated key with the first response", async () => {
  const work = charge();
  await once("acc_1", "k1", work);
  expect(await once("acc_1", "k1", work)).toEqual({ id: "ch_1" });
  expect(work).toHaveBeenCalledTimes(1);
});

it("charges once when two requests arrive together", async () => {
  const work = charge();
  const results = await Promise.allSettled([once("acc_1", "k2", work), once("acc_1", "k2", work)]);
  expect(work).toHaveBeenCalledTimes(1);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
});

it("keeps the keys of two accounts apart", async () => {
  const work = charge();
  await once("acc_1", "k3", work);
  await once("acc_2", "k3", work);
  expect(work).toHaveBeenCalledTimes(2);
});

it("frees the key when the charge fails", async () => {
  await expect(once("acc_1", "k4", async () => Promise.reject(new Error("bank is down")))).rejects.toThrow();
  expect(await once("acc_1", "k4", charge())).toEqual({ id: "ch_1" });
});`,
      ),
      edit("src/http/routes/charges.ts", [
        18,
        ` router.post("/charges", async (request, reply) => {
   const input = chargeInput.parse(request.body);
-  return reply.code(201).send(await createCharge(input));
+  const key = request.headers["idempotency-key"];
+  if (typeof key !== "string") throw new BadRequest("Send an Idempotency-Key header");
+  return reply.code(201).send(await once(request.account.id, key, () => createCharge(input)));
 });`,
      ]),
    ],
    summary:
      "The key is claimed before the charge is made. A second request at the same moment gets a 409 until the first has answered. The test with two simultaneous requests failed before this change. Keys end after 24 hours, but nothing deletes the old rows yet.",
    outcome: {
      end: "merged",
      by: "tomas",
      note: "This is right. I will add the clean-up to the nightly job.",
      deployed: true,
      confirmedBy: "tomas",
    },
  },
  {
    issue: "contrast-sale",
    agent: "cursor",
    by: "priya",
    age: 44.3,
    minutes: 3,
    steps: [
      ["read", "src/product/SaleBadge.css"],
      ["edit", "src/product/SaleBadge.css"],
      ["run", "pnpm lint", 0, "Checked 231 files in 1.1s. No fixes applied."],
    ],
    files: [
      edit("src/product/SaleBadge.css", [
        1,
        ` .sale-badge {
-  background: #f28b82;
+  /* White on this red has a contrast of 6.5 to 1. */
+  background: #b3261e;
   color: #fff;
   border-radius: 4px;`,
      ]),
    ],
    summary:
      "The badge uses a darker red with a contrast of 6.5 to 1. I calculated the contrast and did not open the page.",
    outcome: { end: "merged", by: "priya" },
  },
  {
    issue: "invoice-pdf-cut",
    agent: "codex",
    by: "tomas",
    age: 41.5,
    minutes: 45,
    steps: [
      ["read", "src/invoices/render-pdf.ts"],
      ["run", "pnpm test invoices", 0, " Test Files  3 passed (3)\n      Tests  17 passed (17)"],
      ["say", "I want to see the page before changing the layout, so I am starting the preview server."],
      ["run", "pnpm invoices:preview --watch", 0, "Preview on http://localhost:4100. Waiting for changes."],
    ],
    outcome: { end: "failed", reason: "timeout", detail: "The agent was stopped after 45 minutes." },
  },
  {
    issue: "invoice-pdf-cut",
    agent: "claude",
    by: "tomas",
    age: 40.2,
    minutes: 12,
    instructions: "Do not start the preview server, it never exits.",
    steps: [
      ["read", "src/invoices/render-pdf.ts"],
      ["edit", "src/invoices/columns.test.ts"],
      ["run", "pnpm test columns", 1, "Error: Failed to load ./columns.ts"],
      ["edit", "src/invoices/columns.ts"],
      ["edit", "src/invoices/render-pdf.ts"],
      ["run", "pnpm test invoices", 0, " Test Files  4 passed (4)\n      Tests  19 passed (19)"],
    ],
    files: [
      create(
        "src/invoices/columns.ts",
        `/** Widths in points. Together they fill an A4 page between its margins, so no column can push out another. */
export const COLUMNS = { name: 255, quantity: 50, price: 80, vat: 60, total: 70 } as const;

export const PAGE_WIDTH = 515;`,
      ),
      create(
        "src/invoices/columns.test.ts",
        `import { expect, it } from "vitest";
import { COLUMNS, PAGE_WIDTH } from "./columns";

it("fills the page and no more", () => {
  const total = Object.values(COLUMNS).reduce((sum, width) => sum + width, 0);
  expect(total).toBe(PAGE_WIDTH);
});`,
      ),
      edit("src/invoices/render-pdf.ts", [
        47,
        `   for (const line of invoice.lines) {
-    page.text(line.name).text(line.quantity).text(money(line.price));
-    page.text(money(line.vat)).text(money(line.total)).newLine();
+    page.row([
+      { text: line.name, width: COLUMNS.name, wrap: true },
+      { text: String(line.quantity), width: COLUMNS.quantity },
+      { text: money(line.price), width: COLUMNS.price },
+      { text: money(line.vat), width: COLUMNS.vat },
+      { text: money(line.total), width: COLUMNS.total },
+    ]);
   }`,
      ]),
    ],
    summary:
      "Every column has a fixed width and long names wrap. A test checks that the widths add up to the page. I did not look at a finished PDF, so please open one with a long name.",
    outcome: {
      end: "merged",
      by: "tomas",
      note: "Checked with the longest name in the catalogue.",
      confirmedBy: "hana",
    },
  },
  {
    issue: "cookie-banner",
    agent: "claude",
    by: "priya",
    age: 29,
    minutes: 9,
    instructions: "This came back for people who arrive from the newsletter. The first fix is in `save-choice.ts`.",
    steps: [
      ["read", "src/consent/save-choice.ts"],
      ["search", "consent="],
      ["read", "src/middleware/clean-cookies.ts"],
      [
        "say",
        "The clean-up for old marketing cookies removes every cookie that is not on its list, and `consent` is missing.",
      ],
      ["edit", "src/middleware/clean-cookies.test.ts"],
      ["run", "pnpm test clean-cookies", 1, "AssertionError: expected [ 'session' ] to include 'consent'"],
      ["edit", "src/middleware/clean-cookies.ts"],
      ["run", "pnpm test clean-cookies consent", 0, " Test Files  3 passed (3)\n      Tests  11 passed (11)"],
    ],
    files: [
      edit("src/middleware/clean-cookies.ts", [
        5,
        ` /** Everything else is left over from the old shop and removed on the first visit. */
-const KEEP = ["session", "basket", "locale"];
+const KEEP = ["session", "basket", "locale", "consent"];`,
      ]),
      create(
        "src/middleware/clean-cookies.test.ts",
        `import { expect, it } from "vitest";
import { keptCookies } from "./clean-cookies";

it("keeps the cookie choice", () => {
  expect(keptCookies("consent=declined; session=1; utm_old=2")).toEqual(["consent", "session"]);
});`,
      ),
    ],
    summary:
      "The choice was saved correctly and then deleted by the clean-up of old marketing cookies. `consent` is now on the list of cookies to keep, with a test that failed before.",
    outcome: { end: "merged", by: "priya", deployed: true, confirmedBy: "priya" },
  },
  {
    issue: "crash-rotate",
    agent: "claude",
    cloud: true,
    by: "kofi",
    age: 2.7,
    minutes: 16,
    steps: [
      ["search", "usePayment"],
      ["read", "src/payment/PaymentScreen.tsx"],
      ["say", "The running payment lives in the state of the screen, and turning the phone creates that screen again."],
      ["edit", "src/payment/payment-store.test.ts"],
      ["run", "pnpm test payment-store", 1, "Cannot find module './payment-store'"],
      ["edit", "src/payment/payment-store.ts"],
      ["edit", "src/payment/PaymentScreen.tsx"],
      ["run", "pnpm test payment", 0, "Tests: 15 passed, 15 total"],
    ],
    files: [
      edit("src/payment/PaymentScreen.tsx", [
        21,
        ` export function PaymentScreen({ orderId }: Props) {
-  const [payment, setPayment] = useState<Payment>();
-
-  useEffect(() => {
-    startPayment(orderId).then(setPayment);
-  }, [orderId]);
+  const payment = useSyncExternalStore(payments.subscribe, () => payments.get(orderId));
+
+  useEffect(() => payments.start(orderId), [orderId]);
 
   return payment ? <PaymentProgress payment={payment} /> : <Loading />;`,
      ]),
      create(
        "src/payment/payment-store.ts",
        `import { type Payment, startPayment } from "./start-payment";

const running = new Map<string, Payment>();
const started = new Set<string>();
const listeners = new Set<() => void>();

/** Payments live outside the screen, because the system may create a screen again while the bank is answering. */
export const payments = {
  get: (orderId: string) => running.get(orderId),
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  start(orderId: string) {
    if (started.has(orderId)) return;
    started.add(orderId);
    startPayment(orderId).then((payment) => {
      running.set(orderId, payment);
      for (const listener of listeners) listener();
    });
  },
};`,
      ),
      create(
        "src/payment/payment-store.test.ts",
        `import { payments } from "./payment-store";
import { startPayment } from "./start-payment";

jest.mock("./start-payment", () => ({ startPayment: jest.fn(async () => ({ id: "pay_1" })) }));

it("starts one payment however often the screen is created", async () => {
  payments.start("ord_1");
  payments.start("ord_1");
  await Promise.resolve();
  expect(startPayment).toHaveBeenCalledTimes(1);
  expect(payments.get("ord_1")).toEqual({ id: "pay_1" });
});`,
      ),
    ],
    summary:
      "A running payment is kept outside the screen, so turning the phone shows it again instead of starting another. The test starts the same payment twice. I could not turn a real device.",
    outcome: {
      end: "merged",
      by: "kofi",
      note: "Tried on two Android phones, works.",
      deployed: true,
      confirmedBy: "kofi",
    },
  },
  {
    issue: "db-pool",
    agent: "claude",
    by: "tomas",
    age: 25.1,
    minutes: 18,
    instructions: "Raising the limit did not help for long. Find out why one request needs two connections.",
    steps: [
      ["read", "src/audit/write-audit.ts"],
      ["read", "src/charges/authorize.ts"],
      [
        "say",
        "`authorizeCharge` holds a connection in a transaction and then waits for a second one to write the audit entry. Under load every request waits for a connection that another waiting request holds.",
      ],
      ["edit", "src/audit/write-audit.test.ts"],
      ["run", "pnpm test write-audit", 1, "Error: timeout exceeded when trying to connect"],
      ["edit", "src/audit/write-audit.ts"],
      ["edit", "src/charges/authorize.ts"],
      ["run", "pnpm test", 0, " Test Files  41 passed (41)\n      Tests  288 passed (288)"],
    ],
    files: [
      edit("src/audit/write-audit.ts", [
        15,
        `-export async function writeAudit(entry: AuditEntry) {
-  const client = await pool.connect();
-  try {
-    await client.query(INSERT_AUDIT, toRow(entry));
-  } finally {
-    client.release();
-  }
-}
+/** Uses the caller's connection. A second one for the same request can never be free when all of them are waiting. */
+export async function writeAudit(client: PoolClient, entry: AuditEntry) {
+  await client.query(INSERT_AUDIT, toRow(entry));
+}`,
      ]),
      create(
        "src/audit/write-audit.test.ts",
        `import { expect, it } from "vitest";
import { createPool } from "../db/pool";
import { authorizeCharge } from "../charges/authorize";
import { charge } from "../test/fixtures";

it("needs one connection per request", async () => {
  const pool = createPool({ max: 1, connectionTimeoutMillis: 500 });
  await expect(authorizeCharge(charge(), pool)).resolves.toMatchObject({ status: "authorized" });
  await pool.end();
});`,
      ),
      edit("src/charges/authorize.ts", [
        64,
        `     const result = await bank.authorize(charge);
     await client.query(UPDATE_CHARGE, [charge.id, result.status]);
-    await writeAudit({ action: "charge.authorized", subject: charge.id });
+    await writeAudit(client, { action: "charge.authorized", subject: charge.id });
     return { ...charge, status: result.status };`,
      ]),
    ],
    summary:
      "One request now uses one connection: the audit entry is written on the connection that holds the transaction. The new test allows a single connection and timed out before the change. The higher limit from the first fix is still in place and could go back down.",
    outcome: { end: "merged", by: "tomas", deployed: true, confirmedBy: "tomas" },
  },
];
