import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { createTransport, type Transporter } from "nodemailer";
import type { AppContext } from "../kernel/context.ts";
import { loadIntegration } from "./credentials.ts";
import { BlockedAddressError, isPrivateAddress } from "./outbound.ts";

export interface OutgoingEmail {
  to: string;
  subject: string;
  /** Plain text. HELIX sends no HTML, tracking pixels or remote images. */
  text: string;
  replyTo?: string;
}

export interface MailServer {
  host: string;
  port: number;
  secure: boolean;
  username?: string | undefined;
}

/**
 * A connection to the mail server someone configured. It goes to the address that was checked, so neither a private
 * host name nor a DNS answer that changes in between leads into the internal network.
 */
export async function mailTransport(
  ctx: AppContext,
  { host, port, secure, username }: MailServer,
  password: string | null,
  timeoutMs: number,
): Promise<Transporter> {
  const allowPrivate = ctx.config.allowPrivateNetwork;
  const addresses = await lookup(host, { all: true });
  if (!allowPrivate && addresses.some((entry) => isPrivateAddress(entry.address))) throw new BlockedAddressError(host);
  return createTransport({
    host: addresses[0]?.address ?? host,
    port,
    secure,
    requireTLS: !secure && port !== 25 && !allowPrivate,
    // The certificate is for the name, not for the address.
    ...(isIP(host) ? {} : { tls: { servername: host } }),
    ...(username ? { auth: { user: username, pass: password ?? "" } } : {}),
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: 2 * timeoutMs,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}

export const EMAIL_JOB = "email";

/** Pass the transaction inside a write. */
export async function emailConfigured(ctx: AppContext, workspaceId: string, on = ctx.db): Promise<boolean> {
  return (await loadIntegration(ctx, workspaceId, "email", on)) !== null;
}

const emailContext = (workspaceId: string) => `email:${workspaceId}`;
/** For a text with a link that signs somebody in, because finished jobs stay in the database for a while. */
export const sealedEmail = (ctx: AppContext, workspaceId: string, { text, ...email }: OutgoingEmail) => ({
  ...email,
  sealedText: ctx.vault.seal(text, emailContext(workspaceId)),
});
export const openedEmail = (
  ctx: AppContext,
  workspaceId: string,
  { sealedText, ...email }: OutgoingEmail & { sealedText?: string },
): OutgoingEmail => (sealedText ? { ...email, text: ctx.vault.open(sealedText, emailContext(workspaceId)) } : email);

/** Sends now. Use `w.enqueue(EMAIL_JOB, email)` inside a write, so a mail is sent only if the write commits. */
export async function sendEmail(ctx: AppContext, workspaceId: string, email: OutgoingEmail): Promise<void> {
  const integration = await loadIntegration(ctx, workspaceId, "email");
  if (!integration) throw new Error("No email integration is connected");
  const config = integration.config as unknown as MailServer & { from: string };
  const transport = await mailTransport(ctx, config, integration.secret, 10_000);
  try {
    // Header injection: nodemailer encodes these, and line breaks are removed here as well.
    await transport.sendMail({
      from: config.from,
      to: email.to.replace(/[\r\n]/g, ""),
      subject: email.subject.replace(/[\r\n]+/g, " "),
      text: email.text,
      ...(email.replyTo ? { replyTo: email.replyTo } : {}),
    });
  } finally {
    transport.close();
  }
}
