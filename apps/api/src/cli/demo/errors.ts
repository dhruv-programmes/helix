import { type ProjectKey, SHOP_ORIGIN } from "./people.ts";
import { CHECKOUT_ERROR, checkoutStack } from "./recording.ts";

export interface ErrorSeed {
  project: ProjectKey;
  staging?: true;
  type: string;
  message: string;
  stack: string;
  issue?: string;
  /** Days ago, when someone decided that this error does not matter. */
  ignored?: number;
  handled?: true;
  /** When it happened: from and until in days ago, and how often per day, rising or falling evenly in between. */
  spans: [from: number, until: number, perDayAtStart: number, perDayAtEnd: number][];
  /** Only in this hour of the day, UTC. */
  hour?: number;
}

const trace = (type: string, message: string, frames: string[]) =>
  [`${type}: ${message}`, ...frames.map((frame) => `    at ${frame}`)].join("\n");
const error = (
  project: ProjectKey,
  type: string,
  message: string,
  frames: string[],
  spans: ErrorSeed["spans"],
  more: Partial<ErrorSeed> = {},
): ErrorSeed => ({ project, type, message, stack: trace(type, message, frames), spans, ...more });

const shop = (path: string) => `${SHOP_ORIGIN}/assets/${path}`;
const service = (path: string) => `/srv/payments-api/${path}`;
const app = (path: string) => `app:///src/${path}`;
const NODE_SOCKET = "Socket.emit (node:events:518:28)";

export const ERRORS: ErrorSeed[] = [
  { project: "SHOP", ...CHECKOUT_ERROR, stack: checkoutStack(), issue: "pay-button", spans: [[8.6, 0.02, 9, 74]] },
  error(
    "SHOP",
    "RangeError",
    "Invalid time value",
    [
      "Date.toISOString (<anonymous>)",
      `toDay (${shop("delivery/calendar-days.js:17:24")})`,
      `DeliveryCalendar (${shop("delivery/delivery-calendar.js:63:19")})`,
    ],
    [[6.6, 0.1, 7, 12]],
    { issue: "safari-date" },
  ),
  error(
    "SHOP",
    "TypeError",
    "Cannot read properties of null (reading 'facets')",
    [
      `restoreFilters (${shop("catalogue/filter-state.js:34:21")})`,
      `CategoryPage (${shop("catalogue/category-page.js:88:5")})`,
    ],
    [
      [57.2, 38.1, 8, 14],
      [12.6, 0.1, 5, 11],
    ],
    { issue: "filter-back" },
  ),
  error(
    "SHOP",
    "ChunkLoadError",
    "Loading chunk product-gallery failed",
    [`loadChunk (${shop("runtime.js:211:18")})`, `openGallery (${shop("product/open-gallery.js:9:3")})`],
    [[84, 0.3, 3, 4]],
  ),
  error(
    "SHOP",
    "AbortError",
    "The user aborted a request",
    [`fetchSuggestions (${shop("search/suggestions.js:27:11")})`],
    [[80, 0.1, 9, 12]],
    { handled: true, ignored: 77 },
  ),
  error(
    "SHOP",
    "HydrationError",
    "The server rendered £1,249.00 and the browser rendered €1,449.00",
    [`PriceTag (${shop("product/price-tag.js:12:9")})`, `ProductCard (${shop("catalogue/product-card.js:41:7")})`],
    [[4.1, 0.1, 30, 38]],
    { issue: "price-flicker", handled: true },
  ),
  error(
    "SHOP",
    "QuotaExceededError",
    "Storage is full",
    [`saveRecentlyViewed (${shop("product/recently-viewed.js:22:16")})`],
    [[46, 0.6, 1.5, 2.5]],
  ),
  error(
    "SHOP",
    "TypeError",
    "Cannot read properties of undefined (reading 'lines')",
    [
      `mergeBaskets (${shop("basket/merge-baskets.js:14:27")})`,
      `afterSignIn (${shop("account/after-sign-in.js:31:5")})`,
    ],
    [[41.3, 33, 12, 15]],
    { issue: "basket-lost" },
  ),
  error(
    "SHOP",
    "TypeError",
    "flushSync was called from inside a lifecycle method",
    [`CardForm (${shop("checkout/card-form.js:57:11")})`],
    [[14, 12.2, 9, 5]],
    { staging: true, issue: "react-upgrade" },
  ),
  error(
    "PAY",
    "PaymentStateError",
    "Attempt patt_7Q2MX4 is not known",
    [
      `findAttempt (${service("src/attempts/find-attempt.ts:26:11")})`,
      `handleBankReturn (${service("src/bank/handle-return.ts:44:21")})`,
      "process.processTicksAndRejections (node:internal/process/task_queues:105:5)",
    ],
    [[5.6, 0.05, 28, 46]],
    { issue: "bank-loop" },
  ),
  error(
    "PAY",
    "Error",
    "timeout exceeded when trying to connect",
    [
      `Pool.connect (${service("node_modules/pg-pool/index.js:45:11")})`,
      `writeAudit (${service("src/audit/write-audit.ts:19:28")})`,
      `authorizeCharge (${service("src/charges/authorize.ts:71:9")})`,
    ],
    [
      [81.4, 73.4, 60, 85],
      [30.4, 24.7, 35, 50],
    ],
    { issue: "db-pool" },
  ),
  error(
    "PAY",
    "TimeoutError",
    "Delivery to the warehouse did not finish within 10000 ms",
    [
      `deliver (${service("src/webhooks/deliver.ts:52:13")})`,
      `runDelivery (${service("src/webhooks/worker.ts:33:5")})`,
      NODE_SOCKET,
    ],
    [[16, 0.4, 22, 41]],
    { issue: "webhook-timeouts", hour: 2, handled: true },
  ),
  error(
    "PAY",
    "RefundError",
    "Refund of 4000 exceeds the captured amount of 3000",
    [
      `assertRefundable (${service("src/refunds/assert-refundable.ts:14:11")})`,
      `createRefund (${service("src/refunds/create-refund.ts:38:3")})`,
    ],
    [[11.4, 0.3, 4, 6]],
    { issue: "refund-partial", handled: true },
  ),
  error(
    "APP",
    "TypeError",
    "undefined is not an object (evaluating 'stop.arrivesAt')",
    [
      `stopLabel (${app("tracking/stop-label.ts:18:31")})`,
      `TrackingScreen (${app("tracking/TrackingScreen.tsx:64:22")})`,
    ],
    [[61.5, 57.3, 55, 90]],
    { issue: "crash-tracking" },
  ),
  error(
    "APP",
    "NetworkError",
    "Network request failed",
    [
      `uploadPhotos (${app("returns/upload-photos.ts:41:17")})`,
      `ReportDamage (${app("returns/ReportDamage.tsx:92:9")})`,
    ],
    [[15.5, 0.2, 9, 16]],
    { issue: "photo-upload", handled: true },
  ),
  error(
    "APP",
    "Error",
    "Invalid deep link: quillmere://orders/undefined",
    [`openLink (${app("navigation/open-link.ts:23:13")})`, `onNotificationPress (${app("push/on-press.ts:12:3")})`],
    [[1.7, 0.03, 14, 33]],
  ),
];
