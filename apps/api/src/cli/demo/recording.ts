import type { Diagnostic } from "@helix/contracts";
import { SHOP_ORIGIN } from "./people.ts";
import type { Random } from "./random.ts";

/*
 * A visit to the checkout in rrweb's event format, written by hand: one full snapshot of a simple page, then what the
 * visitor does. They change the delivery address, and from then on the pay button does nothing. The numbers are those
 * of rrweb's EventType, NodeType, IncrementalSource and MouseInteractions.
 */

const EVENT = { domContentLoaded: 0, load: 1, fullSnapshot: 2, incremental: 3, meta: 4 } as const;
const NODE = { document: 0, documentType: 1, element: 2, text: 3 } as const;
const SOURCE = { mutation: 0, mouseMove: 1, mouseInteraction: 2, input: 5 } as const;
const MOUSE = { up: 0, down: 1, click: 2, focus: 5, blur: 6 } as const;
/** What the widget stores instead of anything typed. */
const MASK = "••••••";

export interface RrwebEvent {
  type: number;
  data: Record<string, unknown>;
  timestamp: number;
}
interface SnapshotNode {
  type: number;
  id: number;
  tagName?: string;
  attributes?: Record<string, string>;
  childNodes?: SnapshotNode[];
  textContent?: string;
  name?: string;
  publicId?: string;
  systemId?: string;
}

export interface CheckoutVisit {
  events: RrwebEvent[];
  durationMs: number;
  url: string;
  viewport: string;
  diagnostics: (Pick<Diagnostic, "kind" | "level" | "message" | "data"> & { offsetMs: number })[];
}

/** left, top, width, height */
type Box = [number, number, number, number];
const LAYOUT = {
  desktop: {
    size: [1280, 800],
    header: [0, 0, 1280, 64],
    title: [120, 96, 600, 40],
    address: [120, 152, 640, 128],
    change: [600, 176, 136, 40],
    form: [120, 296, 640, 232],
    street: [144, 344, 592, 44],
    postcode: [144, 404, 280, 44],
    save: [144, 464, 136, 44],
    delivery: [120, 544, 640, 96],
    summary: [800, 152, 360, 312],
    pay: [824, 392, 312, 48],
  },
  phone: {
    size: [390, 844],
    header: [0, 0, 390, 56],
    title: [16, 68, 358, 36],
    address: [16, 112, 358, 116],
    change: [234, 172, 124, 40],
    form: [16, 240, 358, 224],
    street: [32, 284, 326, 44],
    postcode: [32, 340, 180, 44],
    save: [32, 400, 124, 44],
    delivery: [16, 476, 358, 80],
    summary: [16, 568, 358, 256],
    pay: [32, 760, 326, 48],
  },
} satisfies Record<string, Record<string, number[]>>;

const CSS = `*{box-sizing:border-box}body{margin:0;background:#f7f5f1;color:#26231f;font:15px/1.5 system-ui,sans-serif}
.at{position:absolute}.card{background:#fff;border:1px solid #e4dfd6;border-radius:10px;padding:16px 24px}
header{background:#26231f;color:#fff;padding:0 24px;display:flex;align-items:center;gap:28px;font-weight:600}
header a{color:#d8d2c6;font-weight:400;text-decoration:none}h1{margin:0;font-size:26px}h2{margin:0 0 6px;font-size:16px}p{margin:0}
.muted{color:#6d665b}label{font-size:13px;color:#6d665b}.line{display:flex;justify-content:space-between;margin:6px 0}
.total{border-top:1px solid #e4dfd6;padding-top:10px;font-weight:600}
input{border:1px solid #c9c2b5;border-radius:6px;padding:0 12px;font:inherit}
button{border:1px solid #c9c2b5;border-radius:6px;background:#fff;font:inherit;cursor:pointer}
.primary{background:#2f5d50;border-color:#2f5d50;color:#fff;font-weight:600}.primary.pressed{background:#234639}`;

export function recordCheckout(startedAt: Date, random: Random, device: "desktop" | "phone"): CheckoutVisit {
  const layout = LAYOUT[device];
  const [width = 0, height = 0] = layout.size;
  const box = (name: Exclude<keyof typeof layout, "size">) => layout[name] as Box;
  const start = startedAt.getTime();
  const url = `${SHOP_ORIGIN}/checkout`;

  let lastId = 0;
  const text = (textContent: string): SnapshotNode => ({ type: NODE.text, textContent, id: ++lastId });
  const element = (
    tagName: string,
    attributes: Record<string, string> = {},
    children: (SnapshotNode | string)[] = [],
  ): SnapshotNode => ({
    type: NODE.element,
    tagName,
    attributes,
    childNodes: children.map((child) => (typeof child === "string" ? text(child) : child)),
    id: ++lastId,
  });
  const placed = (name: Exclude<keyof typeof layout, "size">, className = "") => {
    const [left, top, w, h] = box(name);
    return { class: `at ${className}`.trim(), style: `left:${left}px;top:${top}px;width:${w}px;height:${h}px` };
  };
  const line = (label: string, price: string, className = "line") =>
    element("div", { class: className }, [element("span", {}, [label]), element("span", {}, [price])]);

  /* ── The page ── */

  const street = text("14 Alder Row");
  const city = text("Leeds LS2 7EW");
  const quote = text("Tuesday, between 9 and 12. £4.95");
  const change = element("button", { ...placed("change"), id: "change-address", type: "button" }, ["Change address"]);
  const pay = element("button", { ...placed("pay", "primary"), id: "pay", type: "button" }, ["Pay now"]);
  const delivery = element("section", placed("delivery", "card"), [
    element("h2", {}, ["Delivery"]),
    element("p", { class: "muted" }, [quote]),
  ]);
  const body = element("body", {}, [
    element("header", placed("header"), ["Quillmere", ...["Furniture", "Lighting"].map((t) => element("a", {}, [t]))]),
    element("h1", placed("title"), ["Checkout"]),
    element("section", placed("address", "card"), [
      element("h2", {}, ["Deliver to"]),
      element("p", {}, [street]),
      element("p", {}, [city]),
    ]),
    change,
    delivery,
    element("section", placed("summary", "card"), [
      element("h2", {}, ["Your order"]),
      line("Marlow side chair × 2", "£178.00"),
      line("Tove shelf, oak", "£64.00"),
      line("Delivery", "£4.95"),
      line("Total", "£246.95", "line total"),
    ]),
    pay,
  ]);
  const page: SnapshotNode = {
    type: NODE.document,
    childNodes: [
      { type: NODE.documentType, name: "html", publicId: "", systemId: "", id: ++lastId },
      element("html", { lang: "en-GB" }, [
        element("head", {}, [
          element("meta", { name: "viewport", content: "width=device-width, initial-scale=1" }),
          element("title", {}, ["Checkout – Quillmere"]),
          element("style", { _cssText: CSS }),
        ]),
        body,
      ]),
    ],
    id: ++lastId,
  };

  /* ── The visit ── */

  const events: RrwebEvent[] = [];
  const diagnostics: CheckoutVisit["diagnostics"] = [];
  let clock = 0;
  const wait = (min: number, max: number) => {
    clock += random.int(min, max);
  };
  const emit = (type: number, data: Record<string, unknown>) => events.push({ type, data, timestamp: start + clock });
  const happen = (source: number, data: Record<string, unknown>) => emit(EVENT.incremental, { source, ...data });
  const note = (
    kind: Diagnostic["kind"],
    level: Diagnostic["level"],
    message: string,
    data: Record<string, unknown>,
    after = 0,
  ) => diagnostics.push({ kind, level, message, data, offsetMs: clock + after });
  const request = (method: string, path: string, status: number, durationMs: number, size: number) => {
    const address = `${SHOP_ORIGIN}${path}`;
    note("network", status >= 400 ? "warn" : "info", `${method} ${address} ${status} in ${durationMs} ms`, {
      method,
      url: address,
      status,
      durationMs,
      size,
    });
  };
  const mutate = (change_: Partial<Record<"texts" | "attributes" | "removes" | "adds", unknown[]>>) =>
    happen(SOURCE.mutation, { texts: [], attributes: [], removes: [], adds: [], ...change_ });

  let pointer = { x: Math.round(width * 0.55), y: Math.round(height * 0.3) };
  /** Moves in a slightly bent line, sampled every 50 ms and sent in batches of 500 ms, as rrweb does. */
  const moveTo = (node: SnapshotNode, [left, top, w, h]: Box) => {
    const from = pointer;
    const to = {
      x: Math.round(left + w * random.between(0.35, 0.65)),
      y: Math.round(top + h * random.between(0.35, 0.65)),
    };
    const steps = random.int(8, 14);
    const bend = random.between(-30, 30);
    const path = Array.from({ length: steps }, (_, i) => {
      const t = (i + 1) / steps;
      return {
        x: Math.round(from.x + (to.x - from.x) * t + Math.sin(t * Math.PI) * bend),
        y: Math.round(from.y + (to.y - from.y) * t),
        id: i === steps - 1 ? node.id : body.id,
      };
    });
    for (let i = 0; i < path.length; i += 10) {
      const batch = path.slice(i, i + 10);
      clock += batch.length * 50;
      const positions = batch.map((position, n) => ({ ...position, timeOffset: (n + 1 - batch.length) * 50 }));
      happen(SOURCE.mouseMove, { positions });
    }
    pointer = to;
  };
  const mouse = (type: number, node: SnapshotNode) =>
    happen(SOURCE.mouseInteraction, { type, id: node.id, ...pointer, pointerType: device === "phone" ? 2 : 0 });
  const press = (node: SnapshotNode, label: string) => {
    mouse(MOUSE.down, node);
    clock += 70;
    mouse(MOUSE.up, node);
    clock += 4;
    mouse(MOUSE.click, node);
    note("interaction", "info", `Clicked ${label}`, {
      type: "click",
      element: node.tagName,
      ...(node.attributes?.id ? { id: node.attributes.id } : {}),
    });
  };

  emit(EVENT.meta, { href: url, width, height });
  emit(EVENT.fullSnapshot, { node: page, initialOffset: { top: 0, left: 0 } });
  note("navigation", "info", `Opened ${url}`, { from: null, to: url });
  clock += 40;
  emit(EVENT.domContentLoaded, {});
  request("GET", "/api/basket", 200, random.int(60, 140), 1840);
  clock += 180;
  emit(EVENT.load, {});
  request("POST", "/api/delivery-quotes", 201, random.int(120, 260), 412);

  wait(1800, 3200);
  moveTo(change, box("change"));
  wait(150, 400);
  press(change, 'button "Change address"');
  clock += 30;

  // rrweb lists every added node on its own, parents first.
  const streetField = element("input", { ...placed("street"), id: "street", name: "street", value: MASK });
  const postcodeField = element("input", { ...placed("postcode"), id: "postcode", name: "postcode", value: "" });
  const save = element("button", { ...placed("save"), id: "save-address", type: "submit" }, ["Save address"]);
  const form = element("section", placed("form", "card"), [element("h2", {}, ["New address"])]);
  const added = [form, streetField, postcodeField, save];
  const adds = (node: SnapshotNode, parentId: number, nextId: number | null): unknown[] => [
    { parentId, nextId, node: node.childNodes ? { ...node, childNodes: [] } : node },
    ...(node.childNodes ?? []).flatMap((child) => adds(child, node.id, null)),
  ];
  mutate({ adds: added.flatMap((node) => adds(node, body.id, delivery.id)) });

  for (const [field, name, label] of [
    [streetField, "street", "Street"],
    [postcodeField, "postcode", "Postcode"],
  ] as const) {
    wait(300, 700);
    moveTo(field, box(name));
    press(field, `text field "${label}"`);
    mouse(MOUSE.focus, field);
    const keys = random.int(3, 5);
    for (let typed = 0; typed < keys; typed++) {
      wait(160, 420);
      happen(SOURCE.input, { id: field.id, text: MASK, isChecked: false });
    }
    mouse(MOUSE.blur, field);
    note("interaction", "info", `Changed text field "${label}"`, { type: "change", element: "input", id: name });
  }

  wait(300, 800);
  moveTo(save, box("save"));
  press(save, 'button "Save address"');
  request("PATCH", "/api/basket/address", 200, random.int(90, 210), 268);
  clock += 220;
  mutate({
    removes: added.map((node) => ({ parentId: body.id, id: node.id })),
    // Text is what the page shows after the change. Addresses are personal, so the widget hides them.
    texts: [
      { id: street.id, value: MASK },
      { id: city.id, value: MASK },
      { id: quote.id, value: "Choose the address first" },
    ],
  });

  wait(900, 1800);
  moveTo(pay, box("pay"));
  const stack = checkoutStack();
  const attempts = random.int(4, 7);
  for (let attempt = 0; attempt < attempts; attempt++) {
    wait(attempt === 0 ? 200 : 380, attempt === 0 ? 500 : 1900);
    mutate({ attributes: [{ id: pay.id, attributes: { class: "at primary pressed" } }] });
    press(pay, 'button "Pay now"');
    const { type, message } = CHECKOUT_ERROR;
    note("exception", "error", `${type}: ${message}`, { type, stack, handled: false }, 1);
    if (attempt === 0) note("console", "error", "Payment was not submitted: no delivery quote", { method: "error" }, 2);
    clock += 110;
    mutate({ attributes: [{ id: pay.id, attributes: { class: "at primary" } }] });
  }
  wait(1500, 2600);
  moveTo(body, [width * 0.7, height * 0.8, width * 0.2, height * 0.1]);

  return { events, durationMs: clock, url, viewport: `${width}x${height}`, diagnostics };
}

export const CHECKOUT_ERROR = {
  type: "TypeError",
  message: "Cannot read properties of undefined (reading 'id')",
} as const;
export const checkoutStack = () =>
  [
    `${CHECKOUT_ERROR.type}: ${CHECKOUT_ERROR.message}`,
    `    at submitPayment (${SHOP_ORIGIN}/assets/checkout/submit-payment.js:48:31)`,
    `    at onClick (${SHOP_ORIGIN}/assets/checkout/pay-button.js:22:7)`,
    `    at HTMLButtonElement.dispatch (${SHOP_ORIGIN}/assets/vendor/react-dom.js:8214:16)`,
  ].join("\n");
