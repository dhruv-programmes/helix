import type { PersonKey, ProjectKey } from "./people.ts";

export interface DocumentSeed {
  slug: string;
  title: string;
  project?: ProjectKey;
  parent?: string;
  /** Days ago when it was written, and when this version was saved. */
  age: number;
  updated?: number;
  by: PersonKey;
  /** Earlier versions, oldest first. The document was created with the first of them. */
  earlier?: { by: PersonKey; age: number; body: string }[];
  body: string;
}

const REFUND_BASICS = `Written for support and for everyone who touches the refund code.

## What we refund
- The price the customer paid for the item, never the list price
- Delivery, when the whole order comes back or the mistake was ours
- Nothing for gift wrapping`;

export const DOCUMENTS: DocumentSeed[] = [
  {
    slug: "how-we-work",
    title: "How we work",
    age: 88,
    updated: 80.7,
    by: "owner",
    earlier: [
      {
        by: "owner",
        age: 88,
        body: `We are six people, so we keep this short.

- **Customers come first.** Feedback is read every morning. Everyone who wrote to us hears back when their problem is solved.
- **One list.** Work that is not an issue does not exist. If you start something, write it down first, even in one line.
- **Small changes.** A change that takes longer than two days is split.`,
      },
    ],
    body: `We are six people, so we keep this short.

- **Customers come first.** Feedback is read every morning. Everyone who wrote to us hears back when their problem is solved.
- **One list.** Work that is not an issue does not exist. If you start something, write it down first, even in one line.
- **Small changes.** A change that takes longer than two days is split.
- **Nobody approves their own work.** That goes for people and for agents.

## Who looks after what
| Area | Person |
|---|---|
| Storefront | Priya |
| Payments | Tomás |
| Companion app | Kofi |
| Support | Hana |
| Trade customers and finance | Leila |

New here? Read {{doc:triage-guide}} and {{doc:agents-guide}} next.`,
  },
  {
    slug: "triage-guide",
    title: "Triage guide",
    parent: "how-we-work",
    age: 86,
    updated: 26.1,
    by: "hana",
    earlier: [
      {
        by: "hana",
        age: 86,
        body: `Every morning at nine, one of us goes through the new feedback.

1. Is it already known? Link it to the issue.
2. Is it new? Create an issue from it.
3. Is there nothing to do? Dismiss it, and answer if a person is waiting.`,
      },
    ],
    body: `Every morning at nine, one of us goes through the new feedback.

1. **Is it already known?** Link it to the issue. People describe the same problem in very different words, so look at the errors and the page as well.
2. **Is it new?** Create an issue from it. The recording and the errors come along.
3. **Is there nothing to do?** Dismiss it, and answer if a person is waiting.

## Priority
- **Urgent**: money is lost or people cannot buy. Tell someone, do not wait for the morning. Example: {{vat-total}}.
- **High**: many people are affected, or there is no way around it.
- **Medium**: annoying, but there is a way around it.
- **Low**: nice to have.

## Trade customers
They call when they do not hear back within a day. Answer first, investigate second.`,
  },
  {
    slug: "agents-guide",
    title: "Working with agents",
    parent: "how-we-work",
    age: 81,
    updated: 23.4,
    by: "owner",
    earlier: [
      {
        by: "owner",
        age: 81,
        body: `We let coding agents fix small, well-described bugs. A person reviews every change before it is merged.`,
      },
    ],
    body: `Agents are good at bugs with a clear description. They are not good at guessing what we want.

## Before you start one
- The issue says how to see the problem and what should happen instead
- The fix probably touches fewer than ten files
- There is a test nearby that the agent can follow

## While it works
You do not have to watch. HELIX stops it at the limits we set and runs our own checks afterwards.

## When it is done
Read the diff, not the summary. What the agent says about its work is a claim, and only our own checks and your own eyes count. {{crash-tracking}} is a good example: the first proposal passed every test and still hid a parcel from the customer.

If you ask for changes, say what is wrong and what you expect. “Please improve” costs a whole run.`,
  },
  {
    slug: "on-call",
    title: "When something breaks at night",
    parent: "how-we-work",
    age: 72,
    updated: 13.2,
    by: "tomas",
    earlier: [
      {
        by: "tomas",
        age: 72,
        body: `The phone goes to Tomás in even weeks and to Kofi in odd weeks.

## First five minutes
1. Look at the errors of the last hour. Is one of them new?
2. Was anything released today? If so, go back to the version before. Find out why tomorrow.
3. Can people still pay? If not, wake {{@owner}}.

Write down what you did, with times. We talk about it the next morning and nobody gets blamed.`,
      },
    ],
    body: `The phone goes to Tomás in even weeks and to Kofi in odd weeks.

## First five minutes
1. Look at the errors of the last hour. Is one of them new?
2. Was anything released today? If so, go back to the version before. Find out why tomorrow.
3. Can people still pay? If not, wake {{@owner}}.

## Known at night
- The export runs between 02:00 and 02:20, and webhook deliveries are slow during that time, see {{webhook-timeouts}}
- The settlement report arrives at 04:00 and misses late orders, see {{settle-report}}

Write down what you did, with times. We talk about it the next morning and nobody gets blamed.`,
  },
  {
    slug: "checkout-overview",
    title: "How the checkout works",
    project: "SHOP",
    age: 69,
    updated: 7.2,
    by: "priya",
    earlier: [
      {
        by: "priya",
        age: 69,
        body: `The checkout is one page with four parts: address, delivery, card and summary.

The browser never calculates a price. It shows what the server sends.`,
      },
    ],
    body: `The checkout is one page with four parts: address, delivery, card and summary.

1. The basket is loaded from the server, with prices and stock.
2. The address is saved as soon as it is complete. That clears the delivery quote, because the price depends on the postcode.
3. The page asks for a quote and shows the possible days.
4. **Pay now** sends the basket, the quote and the card token to the payments service.

## Rules
- The browser never calculates a price. It shows what the server sends.
- Every button says what it is waiting for. A button that does nothing is a bug.
- Card numbers go to the vault directly and never touch our servers.

## Known weak spots
- {{pay-button}}: step 3 is skipped after a change of address
- {{form-errors}}: errors are only visible, not announced
- There is no test that runs through the whole page yet, see {{checkout-e2e}}`,
  },
  {
    slug: "quote-rules",
    title: "Delivery quotes",
    project: "SHOP",
    parent: "checkout-overview",
    age: 40,
    updated: 22.1,
    by: "kofi",
    earlier: [
      {
        by: "kofi",
        age: 40,
        body: `A quote is a promise: this basket, to this address, on this day, for this price.

- It is valid for 30 minutes
- It belongs to one address. Another postcode needs another quote
- A basket over 70 kg needs two drivers and costs £19 more

When there is no quote, the customer cannot pay. Show why, and offer to try again.`,
      },
    ],
    body: `A quote is a promise: this basket, to this address, on this day, for this price.

- It is valid for 30 minutes
- It belongs to one address. Another postcode needs another quote
- A basket over 70 kg needs two drivers and costs £19 more
- Ireland takes two days longer. Irish postcodes have seven characters and a space, see {{address-postcode}}

The delivery service answers within 300 ms on most days. Before bank holidays it can take three seconds, so the page has to say that it is waiting.

When there is no quote, the customer cannot pay. Show why, and offer to try again.`,
  },
  {
    slug: "a11y-checklist",
    title: "Accessibility checklist",
    project: "SHOP",
    age: 47,
    updated: 28.7,
    by: "priya",
    earlier: [
      {
        by: "priya",
        age: 47,
        body: `Before you merge a change to the interface:

- [ ] Everything works with the keyboard alone
- [ ] Text has a contrast of at least 4.5 to 1`,
      },
    ],
    body: `Before you merge a change to the interface:

- [ ] Everything works with the keyboard alone, in an order that makes sense
- [ ] You can always see where the focus is
- [ ] Text has a contrast of at least 4.5 to 1, also on photos
- [ ] Errors are announced, and say how to fix the problem
- [ ] Nothing is said with colour alone
- [ ] The page works at 200% zoom and at 320 pixels wide

The goal is {{a11y-epic}}. What is still missing: {{form-errors}} and {{kbd-gallery}}.

Colin Drury uses a screen reader every day and offered to try new versions. Ask Hana to contact him.`,
  },
  {
    slug: "refund-rules",
    title: "Refund rules",
    project: "PAY",
    age: 63,
    updated: 8.9,
    by: "tomas",
    earlier: [
      { by: "tomas", age: 63, body: REFUND_BASICS },
      {
        by: "tomas",
        age: 11.2,
        body: `${REFUND_BASICS}

## Discounts
A discount on the order is spread over all items by their price. An order of £80 with 25% off costs £60. Returning one of two equal items gives back £30, not £40.`,
      },
    ],
    body: `${REFUND_BASICS}

## Discounts
A discount on the order is spread over all items by their price. An order of £80 with 25% off costs £60. Returning one of two equal items gives back £30, not £40. The code does not do this yet, see {{refund-partial}}.

## Rounding
The shares are rounded down to whole pennies, and what is left over goes to the most expensive item, as in {{rounding}}. All refunds together can never be more than what was captured.

## How long it takes
We send the money on the same day. Banks need up to ten days to show it. After ten days, ask Tomás for the reference number, with which the bank can find the payment.`,
  },
  {
    slug: "incident-double-charges",
    title: "Incident: customers charged twice",
    project: "PAY",
    age: 45.2,
    by: "tomas",
    body: `**What happened.** In one week eleven customers were charged twice. All of them have their money back.

**Why.** Two things came together:
- The pay button could be pressed again while the first request was still running, see {{double-order}}
- The payments service treated a repeated request as a new one, see {{idempotency}}

**What went well.** Hana noticed after the second email that this was not a coincidence. We found the reason within a day.

**What did not.** We only learned about it from customers. A report of equal charges within a minute would have told us on the first evening.

**What we changed**
- One key per payment, and the database makes sure that it is used once
- The button is disabled while a payment runs
- A daily list of equal charges goes to Leila`,
  },
  {
    slug: "incident-flash-sale",
    title: "Incident: shop down during the flash sale",
    project: "PAY",
    age: 80,
    updated: 24.1,
    by: "tomas",
    earlier: [
      {
        by: "tomas",
        age: 80,
        body: `**What happened.** The shop did not answer for eleven minutes during the flash sale.

**Why.** We ran out of database connections, see {{db-pool}}.

**What we changed.** The limit is higher.`,
      },
    ],
    body: `**What happened.** The shop did not answer for eleven minutes during the flash sale. Seven weeks later the same thing happened again, for four minutes.

**Why.** We ran out of database connections, see {{db-pool}}. The first time we raised the limit. That was a mistake: every request held one connection and waited for a second one, so more connections only moved the moment when all of them were waiting for each other.

**What we changed**
- One request uses one connection
- A load test with 400 requests a second runs before every sale
- The service only reports that it is ready once it has a connection, see {{health-check}}

**What we learned.** When a limit is reached, first find out who holds what. Raising it is a way to buy time, not a fix.`,
  },
  {
    slug: "webhook-events",
    title: "Webhook events",
    project: "PAY",
    age: 57,
    by: "kofi",
    body: `Other services learn about payments through webhooks. The warehouse and the companion app both listen.

| Event | When |
|---|---|
| \`charge.captured\` | The money is ours, the order can be packed |
| \`charge.failed\` | The bank refused, or the customer gave up |
| \`refund.created\` | A refund is on its way |
| \`dispute.opened\` | The customer asked their bank to take the money back |

## Rules for receivers
- Check the signature before you read anything
- Answer within ten seconds, and do the work afterwards
- The same event can arrive twice. Use its \`id\` to notice
- Events can arrive in the wrong order. Use \`createdAt\`

A delivery that fails is tried again for a day, with longer and longer pauses. How to change the signing key without losing events is still open, see {{key-rotation}}.`,
  },
  {
    slug: "app-release",
    title: "App release checklist",
    project: "APP",
    age: 54,
    updated: 1.2,
    by: "kofi",
    earlier: [
      {
        by: "kofi",
        age: 54,
        body: `- [ ] Tests pass on iOS and Android
- [ ] An order in two parcels opens, see {{crash-tracking}}
- [ ] The texts are translated`,
      },
    ],
    body: `Releases go out on Tuesdays. Never on a Friday.

## Before
- [ ] Tests pass on iOS and Android
- [ ] An order in two parcels opens, see {{crash-tracking}}
- [ ] Turning the phone during a payment changes nothing, see {{crash-rotate}}
- [ ] Updating from the last version keeps people signed in, see {{android-signout}}
- [ ] The texts are translated into Portuguese and German

## Release
1. Send the build to Hana and Leila the day before
2. Release to 10% of people, wait a day, then to everyone
3. Watch the errors for two hours

## After
Write the store notes from the resolved issues. Doing this by hand takes an hour, and {{release-notes}} would save it.`,
  },
];
