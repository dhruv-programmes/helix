import type { Integration, IntegrationKind } from "@helix/contracts";
import { ApiError } from "@/lib/api.ts";

/* What a connection asks for, and how it is told. The server checks everything again; this explains it earlier. */

export const GITHUB_API = "https://api.github.com";
export const ANTHROPIC_API = "https://api.anthropic.com";

export const KIND_NAME: Record<IntegrationKind, string> = { github: "GitHub", ai: "AI provider", email: "Email" };
/** What the secret is called, in a sentence and as a label. */
export const SECRET_NAME: Record<IntegrationKind, string> = {
  github: "access token",
  ai: "API key",
  email: "password",
};

export interface Form {
  secret: string;
  apiUrl: string;
  provider: "anthropic" | "openai_compatible";
  baseUrl: string;
  model: string;
  host: string;
  port: string;
  secure: boolean;
  username: string;
  from: string;
}
export type Problems = Partial<Record<keyof Form | "form", string>>;

const text = (value: unknown) => (typeof value === "string" ? value : "");
/** The form for what is stored. An address nobody changed stays empty, with the usual one shown as a hint. */
export function formOf(stored: Integration | undefined): Form {
  const config = stored?.config ?? {};
  const provider = config.provider === "openai_compatible" ? "openai_compatible" : "anthropic";
  const unless = (value: unknown, usual: string) => (value === usual ? "" : text(value));
  return {
    secret: "",
    apiUrl: unless(config.apiUrl, GITHUB_API),
    provider,
    baseUrl: unless(config.baseUrl, ANTHROPIC_API),
    model: text(config.model),
    host: text(config.host),
    port: typeof config.port === "number" ? String(config.port) : "465",
    secure: typeof config.secure === "boolean" ? config.secure : true,
    username: text(config.username),
    from: text(config.from),
  };
}

/** What is sent. Fields left empty are left out, so the server's own defaults apply. */
export function configOf(kind: IntegrationKind, form: Form): Record<string, unknown> {
  const filled = (fields: Partial<Record<keyof Form, string>>) =>
    Object.fromEntries(Object.entries(fields).flatMap(([key, value]) => (value?.trim() ? [[key, value.trim()]] : [])));
  if (kind === "github") return filled({ apiUrl: form.apiUrl });
  if (kind === "ai") return { provider: form.provider, ...filled({ baseUrl: form.baseUrl, model: form.model }) };
  return {
    ...filled({ host: form.host, from: form.from, username: form.username }),
    port: Number(form.port),
    secure: form.secure,
  };
}

/** Whether this connection works at all without a secret. */
export function needsSecret(kind: IntegrationKind, form: Form): boolean {
  if (kind === "github") return true;
  if (kind === "ai") return form.provider === "anthropic";
  return form.username.trim() !== "";
}

const plainUrl = (input: string) => {
  try {
    return new URL(input.trim()).href.replace(/\/+$/, "").replace(/\/(?:v1|chat\/completions)$/, "");
  } catch {
    return input.trim();
  }
};
/** Where the secret goes. A stored one is only ever sent to the address it was given for. */
function targetOf(kind: IntegrationKind, form: Form): string {
  if (kind === "github") return plainUrl(form.apiUrl || GITHUB_API);
  if (kind === "ai") return plainUrl(form.baseUrl || (form.provider === "anthropic" ? ANTHROPIC_API : ""));
  return [form.host.trim(), Number(form.port), form.secure].join(" ");
}
export const targetChanged = (kind: IntegrationKind, form: Form, stored: Integration | undefined) =>
  Boolean(stored?.hasSecret) && targetOf(kind, form) !== targetOf(kind, formOf(stored));

/** What keeps the form from being sent. */
export function problemsOf(
  kind: IntegrationKind,
  form: Form,
  stored: Integration | undefined,
  removeSecret = false,
): Problems {
  const problems: Problems = {};
  const need = (key: keyof Form, message: string) => {
    if (!String(form[key]).trim()) problems[key] = message;
  };
  if (kind === "ai" && form.provider === "openai_compatible") {
    need("baseUrl", "Enter the address of the provider's API");
    need("model", "Enter the name of the model to ask");
  }
  if (kind === "email") {
    need("host", "Enter your mail server, such as smtp.example.com");
    need("from", "Enter the address people see, such as HELIX <helix@example.com>");
    const port = Number(form.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) problems.port = "A port is a number from 1 to 65535";
  }
  if (form.secret.trim()) return problems;
  const required = needsSecret(kind, form);
  if (removeSecret) {
    if (required) problems.secret = `This connection does not work without its ${SECRET_NAME[kind]}`;
  } else if (targetChanged(kind, form, stored))
    problems.secret = `Enter the ${SECRET_NAME[kind]} again. HELIX does not send a stored one to a different address.`;
  else if (required && !stored?.hasSecret)
    problems.secret =
      kind === "email"
        ? "Enter the password for this user name"
        : `Enter ${kind === "ai" ? "an" : "an"} ${SECRET_NAME[kind]}`;
  return problems;
}

/** What the server refused, at the field it is about, in its full sentence. */
export function refusalOf(error: unknown): Problems {
  if (!(error instanceof ApiError))
    return { form: error instanceof Error ? error.message : "That did not work. Try again." };
  const fields = Object.entries(error.fields).map(
    ([path, message]) => [path.replace(/^config\./, ""), message] as const,
  );
  const [first] = fields;
  if (!first) return { form: error.message };
  // The sentence names the field when the format was wrong, which the label already does.
  const sentence = error.message.replace(new RegExp(`^${first[0].replace(/\W/g, "\\$&")}: `), "");
  return Object.fromEntries(fields.map(([key, message], i) => [key, i === 0 ? sentence : message]));
}

/** "Push branches: GitHub does not say in advance" is a permission and a remark about it. */
export function permissionParts(label: string): { what: string; note: string | null } {
  const at = label.indexOf(": ");
  if (at < 0) return { what: label, note: null };
  const note = label.slice(at + 2);
  return { what: label.slice(0, at), note: note.charAt(0).toUpperCase() + note.slice(1) };
}

/** Whose connection it is. HELIX puts GitHub's account into the default name. */
export function accountOf(connection: Pick<Integration, "kind" | "name" | "config">): string | null {
  const { kind, name, config } = connection;
  if (kind === "github") return /^GitHub \((.+)\)$/.exec(name)?.[1] ?? null;
  if (kind === "email") return text(config.username) || text(config.from) || null;
  return text(config.model) || null;
}

const USUAL_PORT = { tls: "465", starttls: "587" };
/** Changes the kind of encryption, and the port with it unless someone chose an unusual one. */
export function withEncryption(form: Form, secure: boolean): Form {
  const before = form.secure ? USUAL_PORT.tls : USUAL_PORT.starttls;
  const port = form.port === before || form.port === "" ? (secure ? USUAL_PORT.tls : USUAL_PORT.starttls) : form.port;
  return { ...form, secure, port };
}

/** GitHub can only send to an address the internet can reach. */
export function isLocalAddress(origin: string): boolean {
  const { hostname } = new URL(origin);
  return (
    hostname === "localhost" ||
    hostname === "[::1]" ||
    /\.(?:localhost|local|internal|lan|home|test)$/.test(hostname) ||
    /^(?:127|10)\.|^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\./.test(hostname)
  );
}

/** A new secret for GitHub to sign with, made here because the server only makes the first one. */
export function newWebhookSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `hlx_ghk_${btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")}`;
}
