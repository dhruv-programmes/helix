import { closestComposed } from "../composed.ts";
import type { Privacy } from "../privacy.ts";
import { stripUrl } from "../redact.ts";

/** The parts of rrweb's events that can carry personal data. */
interface SerializedNode {
  type: number;
  id: number;
  tagName?: string;
  attributes?: Record<string, unknown>;
  childNodes?: SerializedNode[];
  textContent?: string;
}
export interface RecordedEvent {
  type: number;
  timestamp: number;
  data: Record<string, unknown>;
}

const EVENT = { fullSnapshot: 2, incremental: 3, meta: 4 } as const;
const SOURCE = { mutation: 0, input: 5 } as const;
const ELEMENT = 2;
const TEXT = 3;

/** One fixed mask, so not even the length of what was typed is recorded. */
export const MASK = "••••••";
const BUTTON_TYPES = ["submit", "button", "reset"];
const TEXT_ATTRIBUTES = ["title", "alt", "placeholder", "aria-label", "aria-description", "aria-valuetext", "label"];
/** Every attribute that can hold an address. A signed link to a picture is as good as the picture. */
const ADDRESS_ATTRIBUTES = [
  ...["href", "xlink:href", "src", "srcset", "imagesrcset", "poster", "data", "action", "formaction", "background"],
  ...["cite", "longdesc", "ping", "rr_src"],
];

/** The way rrweb masks text itself: the length stays, so the page keeps its shape. */
const maskText = (text: string) => text.replace(/\S/g, "*");

/** Fields that are left out entirely, whatever the configuration says. */
export const SENSITIVE_FIELDS = [
  'input[type="password"]',
  'input[type="hidden"]',
  'input[type="file"]',
  '[autocomplete*="password" i]',
  '[autocomplete*="cc-" i]',
  '[autocomplete="one-time-code" i]',
  ...["ssn", "social-security", "socialsecurity", "cardnumber", "card-number", "card_number", "cvv", "cvc"].flatMap(
    (word) => [`input[name*="${word}" i]`, `input[id*="${word}" i]`],
  ),
].join(",");

/** Text areas and editors hold typed text, which rrweb's input masking does not cover. */
export const TYPED_TEXT = 'textarea,[contenteditable]:not([contenteditable="false"]),[role="textbox"]';

/**
 * Closes the gaps in rrweb's own masking: the page address, link targets, default values that sit in attributes,
 * tooltips or labels of masked elements, and masked components with a shadow root. Returns null for events about the widget itself.
 */
export function createScrubber(
  privacy: Privacy,
  nodeById: (id: number) => Node | null,
  isWidget: (element: Element) => boolean,
) {
  const maskSelector = `${privacy.maskSelector},${TYPED_TEXT}`;
  // Nodes inside a frame are made by another window, so `instanceof Element` is false for them.
  const asElement = (node: Node | null) => (node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : null);
  const elementById = (id: number) => asElement(nodeById(id));
  // Marking a frame as private covers the page in it, which `closestComposed` does not look beyond.
  const isInside = (element: Element | null): boolean =>
    element !== null &&
    (closestComposed(element, maskSelector) !== null ||
      isInside(element.ownerDocument.defaultView?.frameElement ?? null));
  const isMasked = (node: Node | null) => {
    if (privacy.maskAll) return true;
    const parent = node?.parentNode ?? null;
    // Text can sit directly in a shadow root.
    return isInside(asElement(node) ?? asElement(parent) ?? (parent as ShadowRoot | null)?.host ?? null);
  };

  const cleanAddress = (address: string) =>
    // An image inside the page is what the person saw, like the text around it. "#name" points into the page.
    /^(?:data:|#|$)/i.test(address) ? address : stripUrl(address, privacy.keepQueryParams);
  const cleanStyle = (css: string) =>
    css.replace(
      /url\(\s*(["']?)([^"')]*[?#][^"')]*)\1\s*\)/gi,
      (_all, quote: string, address: string) => `url(${quote}${cleanAddress(address)}${quote})`,
    );

  function scrubAddresses(tagName: string, attributes: Record<string, unknown>, element: Element | null) {
    // The address of a style sheet or an icon says something about the site, not about the visitor.
    const rel = String(attributes.rel ?? element?.getAttribute("rel") ?? "");
    if (tagName === "use" || (tagName === "link" && /stylesheet/i.test(rel))) return;
    for (const name of ADDRESS_ATTRIBUTES) {
      const value = attributes[name];
      if (typeof value !== "string") continue;
      attributes[name] = name.endsWith("srcset")
        ? value
            .split(/,\s+/)
            .map((candidate) => candidate.trim().replace(/^\S+/, cleanAddress))
            .join(", ")
        : cleanAddress(value);
    }
    const { style } = attributes;
    if (typeof style === "string") attributes.style = cleanStyle(style);
    else if (style && typeof style === "object")
      attributes.style = Object.fromEntries(
        Object.entries(style).map(([name, value]) => [name, typeof value === "string" ? cleanStyle(value) : value]),
      );
  }

  function scrubAttributes(
    tagName: string,
    attributes: Record<string, unknown>,
    element: Element | null,
    masked: boolean,
  ) {
    if (typeof attributes.value === "string" && attributes.value) {
      const type = (element?.getAttribute("type") ?? String(attributes.type ?? "text")).toLowerCase();
      const isButtonLabel = tagName === "button" || (tagName === "input" && BUTTON_TYPES.includes(type));
      const isField = tagName === "input" || tagName === "textarea" || tagName === "select";
      if (isButtonLabel ? masked : isField) attributes.value = MASK;
    }
    scrubAddresses(tagName, attributes, element);
    if (!masked) return;
    for (const name of TEXT_ATTRIBUTES) if (attributes[name]) attributes[name] = MASK;
    if (attributes.srcdoc) attributes.srcdoc = "";
  }

  /** Masked is handed down, so a large page costs one look per element, not one per element and ancestor. */
  function scrubNode(node: SerializedNode, isInMasked: boolean, parentTag = "") {
    const element = node.type === ELEMENT ? elementById(node.id) : null;
    const masked = isInMasked || Boolean(element?.matches(maskSelector));
    if (node.type === ELEMENT && node.attributes) scrubAttributes(node.tagName ?? "", node.attributes, element, masked);
    if (node.type === TEXT && masked && node.textContent && !/^(?:style|script)$/.test(parentTag))
      node.textContent = maskText(node.textContent);
    for (const child of node.childNodes ?? []) scrubNode(child, masked, node.tagName);
  }

  return function scrub(event: RecordedEvent): RecordedEvent | null {
    const { data } = event;
    if (event.type === EVENT.meta) data.href = stripUrl(String(data.href), privacy.keepQueryParams);
    if (event.type === EVENT.fullSnapshot) scrubNode(data.node as SerializedNode, privacy.maskAll);
    if (event.type !== EVENT.incremental) return event;

    const about = typeof data.id === "number" ? elementById(data.id) : null;
    if (about && isWidget(about)) return null;
    if (data.source === SOURCE.input && data.text) data.text = MASK;
    if (data.source === SOURCE.mutation) {
      for (const { node } of (data.adds as { node: SerializedNode }[]) ?? []) {
        const added = nodeById(node.id);
        scrubNode(node, isMasked(added), added?.parentElement?.localName);
      }
      for (const change of (data.texts as { id: number; value: string | null }[]) ?? []) {
        const text = nodeById(change.id);
        if (change.value && !/^(?:style|script)$/.test(text?.parentElement?.localName ?? "") && isMasked(text))
          change.value = maskText(change.value);
      }
      for (const change of (data.attributes as { id: number; attributes: Record<string, unknown> }[]) ?? []) {
        const element = elementById(change.id);
        scrubAttributes(element?.localName ?? "", change.attributes, element, isMasked(element));
      }
    }
    return event;
  };
}
