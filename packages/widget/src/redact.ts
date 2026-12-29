const REDACTED = "[redacted]";
const MAX_STRING = 2_000;
const MAX_DEPTH = 5;
const MAX_ENTRIES = 50;

const SECRET_KEY =
  /pass(?:word|wd|phrase|code)|^pwd$|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|credential|cookie|session[_-]?id|card[_-]?number|^(?:cvv|cvc|ssn|otp|pin)$/i;

const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED],
  [/\b(Bearer|Basic|Digest)\s+[\w.~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?/g, REDACTED],
  [
    /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant)?[-_]?[\w-]{16,}|\bgh[pousr]_\w{20,}|\bgithub_pat_\w{20,}|\bxox[a-z]-[\w-]{10,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[\w-]{30,}/g,
    REDACTED,
  ],
  [/((?:set-)?cookie["']?\s*[:=]\s*["']?)[^\n"']+/gi, `$1${REDACTED}`],
  // name=value, name: "value" and the same inside escaped JSON. Skips what is already redacted.
  [
    /((?:pass(?:word|wd|phrase|code)|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|credential|session[_-]?id|\b(?:pwd|cvv|cvc|ssn|otp|pin))\\*["']?\s*[:=]\s*)(?!\[redacted)(?:\\*"[^"]*"?|\\*'[^']*'?|[^\s"',;&}\])]+)/gi,
    `$1${REDACTED}`,
  ],
  // Query strings and fragments inside text. A trailing :line:column belongs to a stack frame and stays.
  [/(https?:\/\/[^\s?#"'<>)]+)[?#][^\s"'<>)]*?((?::\d+){1,2})?(?=[\s"'<>)]|$)/g, "$1$2"],
];

export const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The Luhn check: from the end, every second digit counts double, and a double of two digits counts as their sum. */
const isCardNumber = (candidate: string) =>
  [...candidate.replace(/\D/g, "")].reverse().reduce((sum, digit, i) => {
    const value = Number(digit);
    return sum + (i % 2 ? (value * 2) % 9 || value : value);
  }, 0) %
    10 ===
  0;

/** Removes values that look like credentials or card numbers, and the query strings of addresses. */
export function redactText(text: string, max = MAX_STRING): string {
  // Clipped first so that logging a huge string stays cheap, with room for what redaction removes.
  let out = text.length > max * 2 ? text.slice(0, max * 2) : text;
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  out = out.replace(/\b[3-6]\d(?:[ -]?\d){11,17}\b/g, (match) => (isCardNumber(match) ? REDACTED : match));
  return clip(out, max);
}

/** Drops credentials, the fragment and every query parameter that is not listed. */
export function stripUrl(raw: string, keep: readonly string[] = [], base: string = location.href): string {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return "(invalid address)";
  }
  // data: and blob: addresses can carry content.
  if (!/^(?:https?|file):$/.test(url.protocol)) return `${url.protocol}…`;
  const kept = new URLSearchParams();
  for (const [name, value] of url.searchParams) if (keep.includes(name)) kept.append(name, value);
  const query = kept.toString();
  return `${url.protocol}//${url.host}${redactText(url.pathname)}${query ? `?${query}` : ""}`;
}

/**
 * A JSON-safe copy of anything a page may log: bounded in depth, width and total size, with credentials removed.
 * Getters are named and never run, because running them could change the host page.
 */
export function toPlain(input: unknown, maxSize = 8_000): unknown {
  let budget = maxSize;
  const parents: object[] = [];

  const text = (value: string) => {
    const out = redactText(value, Math.max(1, Math.min(MAX_STRING, budget)));
    budget -= out.length;
    return out;
  };

  const visit = (value: unknown): unknown => {
    if (budget <= 0) return "…";
    budget -= 4;
    if (typeof value === "string") return text(value);
    if (typeof value === "function") return `[Function ${value.name}]`;
    if (value === null || typeof value === "boolean" || Number.isFinite(value)) return value;
    // NaN, undefined, symbols and big integers have no JSON form.
    if (typeof value !== "object") return String(value);
    const object = value;
    try {
      if (object instanceof Node) return describeNode(object);
      if (object instanceof Error) return { name: object.name, message: text(object.message), stack: stackOf(object) };
      if (object instanceof Date) return Number.isNaN(object.getTime()) ? "Invalid Date" : object.toISOString();
      if (parents.includes(object)) return "[Circular]";
      if (parents.length >= MAX_DEPTH) return Array.isArray(object) ? "[Array]" : "[Object]";
      parents.push(object);
      try {
        return Array.isArray(object) ? list(object) : record(object);
      } finally {
        parents.pop();
      }
    } catch {
      return "[Unreadable]";
    }
  };

  const property = (object: object, key: string): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (!descriptor) return "undefined";
    return "value" in descriptor ? visit(descriptor.value) : "[Getter]";
  };

  const list = (items: unknown[]) => {
    const out: unknown[] = [];
    for (let i = 0; i < Math.min(items.length, MAX_ENTRIES) && budget > 0; i++) out.push(property(items, String(i)));
    if (items.length > out.length) out.push(`… ${items.length - out.length} more`);
    return out;
  };

  const record = (object: object) => {
    const tag = Object.prototype.toString.call(object).slice(8, -1);
    if (tag !== "Object") {
      const size = (object as { size?: unknown; byteLength?: unknown }).size ?? (object as ArrayBufferView).byteLength;
      return typeof size === "number" ? `[${tag} ${size}]` : `[${tag}]`;
    }
    const keys = Object.keys(object);
    const out: Record<string, unknown> = {};
    for (const key of keys.slice(0, MAX_ENTRIES)) {
      if (budget <= 0) break;
      budget -= key.length;
      out[clip(key, 100)] = SECRET_KEY.test(key) ? REDACTED : property(object, key);
    }
    if (keys.length > MAX_ENTRIES) out["…"] = `${keys.length - MAX_ENTRIES} more`;
    return out;
  };

  return visit(input);
}

const stackOf = (error: Error) => (error.stack ? redactText(error.stack, MAX_STRING) : null);

/** `<button#pay.primary>`: enough to find the element, without its content. */
function describeNode(node: Node): string {
  if (!(node instanceof Element)) return `[${node.nodeName}]`;
  const id = node.id ? `#${node.id}` : "";
  const classes = [...node.classList].slice(0, 3).map((name) => `.${name}`);
  return clip(`<${node.localName}${id}${classes.join("")}>`, 200);
}

export function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  const plain = toPlain(value);
  return typeof plain === "string" ? plain : JSON.stringify(plain);
}

/** Joins console arguments the way the console shows them, including %s and %c placeholders. */
export function formatConsole(args: readonly unknown[]): string {
  const rest = [...args];
  const parts: string[] = [];
  if (typeof rest[0] === "string" && rest.length > 1) {
    const template = rest.shift() as string;
    parts.push(
      template.replace(/%([sdifoOc%])/g, (token, type: string) => {
        if (type === "%") return "%";
        if (rest.length === 0) return token;
        const value = rest.shift();
        return type === "c" ? "" : asText(value);
      }),
    );
  }
  parts.push(...rest.map(asText));
  // Redacted once more as a whole: ("password:", "hunter2") only looks like a secret when joined.
  return redactText(parts.join(" "), MAX_STRING);
}
