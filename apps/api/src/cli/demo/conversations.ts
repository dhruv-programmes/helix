import type { PersonKey } from "./people.ts";

/*
 * In every text `{{slug}}` becomes a reference to that issue, `{{@person}}` mentions someone, `{{doc:slug}}` links a
 * document and `{{run:slug}}` the latest execution on an issue.
 */

/** On an issue: which one, who wrote it, how many days ago, and what. */
export const ISSUE_COMMENTS: [issue: string, by: PersonKey, age: number, text: string][] = [
  [
    "pay-button",
    "hana",
    8.3,
    "Three more people wrote about this overnight. I tell them to reload the page after changing the address, that works.",
  ],
  [
    "pay-button",
    "priya",
    8.1,
    "I can reproduce it. It started with the release on the evening before the first report, when we moved the quote out of the basket.",
  ],
  [
    "pay-button",
    "tomas",
    6.9,
    "The payments side is fine: no request reaches us. So nobody was charged without an order.",
  ],
  [
    "pay-button",
    "leila",
    4.2,
    "Trade customers are hit hardest, they often ship to a site address. Wren Offices asked for a call.",
  ],
  [
    "pay-button",
    "hana",
    1.4,
    "New reports every few hours. {{@owner}} can we get this out today? Ines Duarte is waiting to order the chairs for her new café.",
  ],
  [
    "pay-button",
    "owner",
    0.35,
    "I'm giving this to Claude Code now. {{@priya}} please review it when it's done, you know the quote code best.",
  ],

  ["bank-loop", "tomas", 4.9, "Two banks so far. Both answer within a few milliseconds, before our attempt is stored."],
  ["bank-loop", "hana", 3.6, "Henrik Moe asks whether he was charged several times. I need a sure answer for him."],
  [
    "bank-loop",
    "tomas",
    3.5,
    "He was not. The payment is only approved at the bank, we never captured it. The approval disappears after a few days.",
  ],
  [
    "bank-loop",
    "priya",
    1.8,
    "This also blocks {{slot-change}}, which uses the same confirmation page for the extra fee.",
  ],

  ["refund-partial", "hana", 10.8, "I am doing these refunds by hand for now, with the discount worked out on paper."],
  [
    "refund-partial",
    "tomas",
    5.4,
    "The rules are in {{doc:refund-rules}}. The hard part is the penny that is left over, {{rounding}} solved the same thing for charges.",
  ],
  ["refund-partial", "owner", 2.1, "{{@tomas}} what do you need to finish this? The date is getting close."],
  [
    "refund-partial",
    "tomas",
    1.9,
    "One more attempt with clearer instructions. If that does not work, I'll write it myself tomorrow.",
  ],

  [
    "stock-stale",
    "hana",
    15.7,
    "23 orders during the lamp promotion. I have refunded all of them and sent each customer a voucher.",
  ],
  [
    "stock-stale",
    "priya",
    14.2,
    "The cache was meant for bots. We should have looked at this when we built {{basket-limit}}.",
  ],
  [
    "stock-stale",
    "priya",
    1.2,
    "The proposal looks right at first sight, but our own test run fails in the basket. See {{run:stock-stale}}.",
  ],

  [
    "webhook-timeouts",
    "tomas",
    13.8,
    "It only happens between 02:00 and 02:20, which is exactly how long the export takes.",
  ],
  ["webhook-timeouts", "leila", 9.5, "The warehouse can live with it for another week, not longer."],

  ["filter-back", "priya", 37.9, "Fixed by keeping the filters in memory."],
  [
    "filter-back",
    "hana",
    12.6,
    "Samuel Adeyemi says that it is broken again. I see it too, after opening a product in the same tab for a few minutes.",
  ],
  [
    "filter-back",
    "priya",
    12.4,
    "Browsers now throw away the page in memory much earlier. The filters have to be in the address, there is no way around it.",
  ],
  ["filter-back", "priya", 8.7, "Too big for one run. I will split it: first the address, then the facet counts."],

  ["db-pool", "tomas", 79.8, "We went down for eleven minutes. Written up in {{doc:incident-flash-sale}}."],
  [
    "db-pool",
    "owner",
    30.1,
    "Same picture as last time, only later. Can we find out what holds the connections instead of adding more?",
  ],
  [
    "db-pool",
    "tomas",
    24.3,
    "Found: every request held one connection and waited for a second one. Load test with 400 requests a second is stable now.",
  ],

  ["idempotency", "tomas", 53.4, "Together with {{double-order}} this explains all eleven double charges."],
  ["idempotency", "leila", 52.8, "All eleven are refunded. I called the two trade customers myself."],
  ["idempotency", "tomas", 45.1, "Live. No repeated charge since. Notes are in {{doc:incident-double-charges}}."],

  [
    "crash-tracking",
    "kofi",
    60.7,
    "Only split deliveries. The second parcel has no stop until it leaves the warehouse.",
  ],
  ["crash-tracking", "hana", 57, "Confirmed on my phone with an order in three parcels."],

  [
    "vat-total",
    "hana",
    35.1,
    "Four trade customers stopped at the last step. Dervla Quinn sent a photo of the summary next to her quote.",
  ],
  [
    "vat-total",
    "priya",
    34,
    "Trade prices are stored with VAT since the import in spring, and the summary still added it.",
  ],

  ["slow-category", "priya", 28.6, "Measured again: 2.9 of the 4.4 seconds are images."],
  ["slow-category", "owner", 0.1, "Starting with the images. The facet counts come next."],

  [
    "push-late",
    "kofi",
    11.6,
    "The queue holds about 40,000 messages at 09:00 and drains at noon. Deliveries wait behind the campaign.",
  ],
  ["push-late", "hana", 7.7, "Could marketing send in the evening until this is fixed?"],
  ["push-late", "leila", 7.5, "I asked them. They start tomorrow."],

  ["photo-upload", "hana", 13.9, "Without photos I have to believe or doubt people. Neither is nice."],
  ["photo-upload", "kofi", 0.55, "Paused the run, I want to try the smaller size on a slow phone before it goes on."],

  ["form-errors", "priya", 27.3, "Colin Drury offered to test this with his screen reader. Let's take him up on it."],
  [
    "basket-note",
    "hana",
    21.5,
    "Jonas Falk asks for this every month. For hotels it decides whether they order from us.",
  ],
  ["basket-note", "leila", 12.2, "Finance would like the number on the invoice, not only in the order."],
  [
    "slot-change",
    "kofi",
    29.4,
    "The delivery service has an interface for this. We only have to ask for the fee before we confirm.",
  ],
  ["currency-sek", "leila", 16.3, "Three offices in Malmö are waiting. Rounding to whole kronor is fine for them."],
  ["checkout-e2e", "priya", 6.8, "{{pay-button}} would not have reached anyone if we had this."],
  [
    "safari-date",
    "priya",
    5.9,
    "One line to change, but the build in the cloud did not even start. The lockfile on `main` is out of date.",
  ],
  [
    "sort-price",
    "priya",
    2.8,
    "Good find by the agent: the code is right and the index is old. {{@tomas}} can you start a rebuild on the server?",
  ],
  [
    "tax-ni",
    "leila",
    2.6,
    "Our accountant says that deliveries to Northern Ireland count as domestic. I will send the rule in writing.",
  ],
  ["scan-slow", "kofi", 18.8, "Only on phones with more than one camera. The scanner picks the wrong one first."],
  [
    "react-upgrade",
    "priya",
    11.9,
    "Stopped the run. Without a browser test of the whole checkout nobody can tell whether it still works.",
  ],
  ["map-battery", "kofi", 41.2, "The map asks for a new position every second, even when the van does not move."],
  [
    "key-rotation",
    "tomas",
    33.8,
    "Two keys at the same time for a week should be enough. {{doc:webhook-events}} has to explain it.",
  ],
  [
    "invoice-gaps",
    "tomas",
    53.2,
    "Numbers are given out before the payment. A gap is allowed as long as we can explain it, and we can.",
  ],
];

export interface RunComment {
  /** The issue, and which of its runs, counted from 0. */
  run: [issue: string, index: number];
  by: PersonKey;
  /** Hours after the run was ready. */
  after: number;
  text: string;
  /** A line of the new version of a changed file. */
  at?: [path: string, line: string];
  resolved?: true;
}
export const RUN_COMMENTS: RunComment[] = [
  {
    run: ["crash-tracking", 0],
    by: "kofi",
    after: 4,
    text: "People have paid for both parcels. If one is not in the list, they call us.",
    at: ["src/tracking/TrackingScreen.tsx", "  const parcels = order.parcels.filter((parcel) => parcel.stop);"],
  },
  {
    run: ["idempotency", 0],
    by: "tomas",
    after: 2.6,
    text: "Two requests can both get `undefined` here.",
    at: ["src/charges/idempotency.ts", "  const earlier = await db.idempotencyKeys.find({ accountId, key });"],
    resolved: true,
  },
  {
    run: ["refund-partial", 1],
    by: "tomas",
    after: 3.5,
    text: "Rounding each line on its own is what makes three refunds add up to more than one.",
    at: [
      "src/refunds/refund-amount.ts",
      "  return lines.reduce((sum, line) => sum + Math.round(line.unitPrice * line.quantity * share), 0);",
    ],
  },
  {
    run: ["refund-partial", 1],
    by: "tomas",
    after: 3.7,
    text: "Please add a test with three separate refunds of the same item.",
    at: ["src/refunds/refund-amount.test.ts", 'it("takes the discount into account", () => {'],
  },
  {
    run: ["webhook-timeouts", 0],
    by: "owner",
    after: 5.2,
    text: "Is four a guess? I am fine with it, I would just like to know what to watch.",
    at: ["src/jobs/queues.ts", '  webhooks: { kinds: ["webhook.deliver"], workers: 4 },'],
  },
  {
    run: ["webhook-timeouts", 0],
    by: "tomas",
    after: 5.6,
    text: "Two would do on a normal night. Watch the age of the oldest delivery, it should stay under a minute.",
  },
  {
    run: ["stock-stale", 0],
    by: "priya",
    after: 2,
    text: "The two failing tests are about exactly this call. I am not sure yet whether the tests or the change is wrong.",
    at: ["src/basket/add-item.ts", "  const { available } = await readStock(item.sku);"],
  },
  {
    run: ["pay-button", 0],
    by: "priya",
    after: 1.4,
    text: "Is `address` the same object on every render? If the parent creates a new one, this asks for a quote each time.",
    at: ["src/checkout/use-delivery-quote.ts", "  }, [basketId, address]);"],
  },
];

export const DOCUMENT_COMMENTS: [document: string, by: PersonKey, age: number, text: string][] = [
  ["refund-rules", "hana", 9.4, "Can we add what I should tell customers when the bank needs longer than ten days?"],
  ["refund-rules", "tomas", 8.9, "Added a section at the end."],
  ["triage-guide", "leila", 26.5, "Please mention that trade customers call when they do not hear back within a day."],
];
