import { type LookupAddress, lookup } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { SpanKind } from "@opentelemetry/api";
import type { AppContext } from "../kernel/context.ts";
import { badRequest } from "../kernel/errors.ts";
import { traced } from "../telemetry.ts";

const PRIVATE = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  PRIVATE.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  PRIVATE.addSubnet(net, prefix, "ipv6");
}

/** True for loopback, private, link-local (cloud metadata), multicast and reserved addresses. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  return family === 0 || PRIVATE.check(address, family === 6 ? "ipv6" : "ipv4");
}

export class BlockedAddressError extends Error {
  constructor(host: string) {
    super(`${host} is on a private network. Set ALLOW_PRIVATE_NETWORK=true if this server should reach it.`);
  }
}

export interface OutboundRequest {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
  maxBytes?: number;
}
export interface OutboundResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
}

/** Rejects an address a person typed, before it is saved. Delivery checks again, because DNS can change later. */
export function parseOutboundUrl(ctx: AppContext, input: string, field = "url"): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw badRequest("Enter a full address such as https://example.com/hook", { [field]: "Not a valid address" });
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw badRequest("Only http and https addresses work", { [field]: "Unsupported protocol" });
  if (url.username || url.password)
    throw badRequest("Do not put credentials in the address", { [field]: "Contains credentials" });
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    !ctx.config.allowPrivateNetwork &&
    (host === "localhost" || host.endsWith(".localhost") || (isIP(host) !== 0 && isPrivateAddress(host)))
  ) {
    throw badRequest(new BlockedAddressError(host).message, { [field]: "Private address" });
  }
  return url;
}

/**
 * The only way HELIX calls an address someone configured. The connection is made to the address that was checked,
 * so a DNS answer that changes between check and connect cannot reach the internal network. Redirects are returned,
 * never followed, for the same reason.
 */
export async function outbound(
  ctx: AppContext,
  input: string,
  options: OutboundRequest = {},
): Promise<OutboundResponse> {
  const url = parseOutboundUrl(ctx, input);
  return traced("outbound request", () => send(ctx, url, options), SpanKind.CLIENT, { "server.address": url.hostname });
}

function send(ctx: AppContext, url: URL, options: OutboundRequest): Promise<OutboundResponse> {
  const { method = "GET", headers = {}, body, timeoutMs = 15_000, maxBytes = 5 * 1024 * 1024 } = options;
  const allowPrivate = ctx.config.allowPrivateNetwork;
  return new Promise((resolve, reject) => {
    const open = url.protocol === "https:" ? httpsRequest : httpRequest;
    const request = open(
      url,
      {
        method,
        headers: {
          "user-agent": `HELIX/${ctx.version}`,
          ...headers,
          ...(body === undefined ? {} : { "content-length": String(Buffer.byteLength(body)) }),
        },
        signal: AbortSignal.timeout(timeoutMs),
        // Runs for every connection, including retries on another address.
        lookup: (hostname, lookupOptions, callback) => {
          lookup(hostname, { ...lookupOptions, all: true }, (error, found) => {
            if (error) return callback(error, "", 0);
            const addresses = found as unknown as LookupAddress[];
            if (!allowPrivate && addresses.some((entry) => isPrivateAddress(entry.address)))
              return callback(new BlockedAddressError(hostname), "", 0);
            if ((lookupOptions as { all?: boolean }).all)
              return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses);
            const [first] = addresses;
            return first
              ? callback(null, first.address, first.family)
              : callback(new Error(`${hostname} has no address`), "", 0);
          });
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size <= maxBytes) return void chunks.push(chunk);
          reject(new Error(`${url.hostname} sent more than ${maxBytes} bytes`));
          response.removeAllListeners("end");
          request.destroy();
        });
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}
