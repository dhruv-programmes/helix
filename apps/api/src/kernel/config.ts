import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

const bool = z.enum(["true", "false", "1", "0"]).transform((value) => value === "true" || value === "1");

/** The checkout HELIX runs from, or null where only its built files are, as in the container. */
const CHECKOUT = (() => {
  for (let folder = import.meta.dirname; ; folder = dirname(folder)) {
    if (existsSync(join(folder, "pnpm-workspace.yaml"))) return folder;
    if (folder === dirname(folder)) return null;
  }
})();
const FROM_SOURCE = import.meta.filename.endsWith(".ts");

/** Reads the .env beside compose.yaml, so that one file serves HELIX with and without Docker. The shell's values win. */
export function loadEnvFile(): void {
  const file = join(CHECKOUT ?? process.cwd(), ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}

type TrustProxy = false | string[] | ((address: string, hop: number) => boolean);

const PRIVATE = new BlockList();
for (const [network, bits] of [
  ["127.0.0.0", 8],
  ["10.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["100.64.0.0", 10],
  ["169.254.0.0", 16],
] as const)
  PRIVATE.addSubnet(network, bits);
PRIVATE.addAddress("::1", "ipv6");
PRIVATE.addSubnet("fc00::", 7, "ipv6");
PRIVATE.addSubnet("fe80::", 10, "ipv6");

/**
 * Believes the nearest proxies, by number. The nearest has to be on this machine or a private network: somebody who
 * reaches HELIX past the proxy could otherwise claim any address.
 */
const nearest = (count: number) => (address: string, hop: number) => {
  if (hop >= count) return false;
  const ip = address.replace(/^::ffff:(?=\d+\.)/i, "");
  return hop > 0 || PRIVATE.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
};

function parseProxies(value: string, context: z.RefinementCtx): TrustProxy {
  if (value === "false") return false;
  if (value === "true") return nearest(1);
  if (/^\d{1,2}$/.test(value)) return Number(value) > 0 && nearest(Number(value));
  const addresses = value.split(",").map((address) => address.trim());
  const isRange = (address: string) => {
    const [ip = "", bits, ...rest] = address.split("/");
    const size = { 0: 0, 4: 32, 6: 128 }[isIP(ip)] ?? 0;
    return size > 0 && rest.length === 0 && (bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= size));
  };
  if (addresses.every(isRange)) return addresses;
  context.addIssue({
    code: "custom",
    message: 'Use the number of proxies in front of HELIX, such as 1, or their addresses, such as "10.0.0.0/8"',
  });
  return z.NEVER;
}

const port = z.coerce.number().int().min(0).max(65535);
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default(FROM_SOURCE ? "development" : "production"),
  HOST: z.string().optional(),
  PORT: port.optional(),
  /** The names compose.yaml uses for the same two, so that .env means the same without Docker. */
  HELIX_BIND: z.string().default("127.0.0.1"),
  HELIX_PORT: port.default(4000),
  /** Where people reach HELIX. Used for links, cookies and origin checks. */
  PUBLIC_URL: z.url().optional(),
  /** Without one, the embedded database keeps everything in the data folder. */
  DATABASE_URL: z.string().optional(),
  /** 32 bytes as hex or base64. Encrypts stored credentials. Generated on first start when absent. */
  HELIX_SECRET_KEY: z.string().optional(),
  HELIX_DATA_DIR: z.string().default(CHECKOUT ? join(CHECKOUT, "apps", "api", ".helix") : ".helix"),
  /** file: or s3://bucket. S3 works with MinIO and any compatible store. */
  STORAGE_URL: z.string().optional(),
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().default("us-east-1"),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool.default(true),
  /**
   * Set when a reverse proxy in front of HELIX sets X-Forwarded-*: how many there are in a row, or their addresses.
   * Only what those proxies wrote is believed. The rest of the header comes from the visitor.
   */
  TRUST_PROXY: z.string().default("false").transform(parseProxies),
  /** When set, the first-run page asks for it, so nobody else can claim a fresh public instance. */
  SETUP_TOKEN: z.string().optional(),
  /** Allow webhooks, AI and GitHub endpoints on private networks. Off by default to prevent SSRF. */
  ALLOW_PRIVATE_NETWORK: bool.default(false),
  WEB_DIR: z.string().optional(),
  WIDGET_DIR: z.string().optional(),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
});

export interface Config {
  env: "development" | "production" | "test";
  host: string;
  port: number;
  publicUrl: string;
  databaseUrl: string;
  secretKey: Buffer;
  dataDir: string;
  storageUrl: string;
  s3: { endpoint?: string; region: string; accessKeyId?: string; secretAccessKey?: string; forcePathStyle: boolean };
  trustProxy: TrustProxy;
  setupToken: string | null;
  allowPrivateNetwork: boolean;
  webDir: string | null;
  widgetDir: string | null;
  logLevel: string;
  otlpEndpoint: string | null;
}

function parseKey(value: string): Buffer {
  const key = /^[0-9a-fA-F]{64}$/.test(value) ? Buffer.from(value, "hex") : Buffer.from(value, "base64");
  if (key.length !== 32)
    throw new Error(
      "HELIX_SECRET_KEY must be 32 bytes, as 64 hex characters or base64. Generate one with: openssl rand -hex 32",
    );
  return key;
}

/** Keeps a generated key next to the data it protects, so a restart can still read stored credentials. */
function loadOrCreateKey(dataDir: string): Buffer {
  const file = resolve(dataDir, "secret.key");
  if (existsSync(file)) return parseKey(readFileSync(file, "utf8").trim());
  mkdirSync(dirname(file), { recursive: true });
  const key = randomBytes(32);
  writeFileSync(file, key.toString("hex"), { mode: 0o600, flag: "wx" });
  return key;
}

/** Where a build of this checkout leaves its files. */
function builtFolder(...path: string[]): string | null {
  const folder = CHECKOUT && join(CHECKOUT, ...path);
  return folder && existsSync(folder) ? folder : null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Compose files pass unset variables as empty strings; treat those as unset.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ""));
  const parsed = envSchema.safeParse(present);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`);
    throw new Error(`Configuration problem:\n${lines.join("\n")}`);
  }
  const e = parsed.data;
  const dataDir = resolve(e.HELIX_DATA_DIR);
  const listensOn = e.PORT ?? e.HELIX_PORT;
  // In development Next serves the page. The one built last would only be mistaken for it.
  const webDir = e.WEB_DIR ?? (e.NODE_ENV === "production" ? builtFolder("apps", "web", "out") : null);
  const widgetDir = e.WIDGET_DIR ?? (e.NODE_ENV === "test" ? null : builtFolder("packages", "widget", "dist"));
  return {
    env: e.NODE_ENV,
    host: e.HOST ?? e.HELIX_BIND,
    port: listensOn,
    publicUrl: (e.PUBLIC_URL ?? `http://localhost:${e.NODE_ENV === "development" ? 3000 : listensOn}`).replace(
      /\/$/,
      "",
    ),
    databaseUrl: e.DATABASE_URL ?? `embedded:${join(dataDir, "db")}`,
    secretKey: e.HELIX_SECRET_KEY
      ? parseKey(e.HELIX_SECRET_KEY)
      : e.NODE_ENV === "test"
        ? Buffer.alloc(32, 7)
        : loadOrCreateKey(dataDir),
    dataDir,
    storageUrl: e.STORAGE_URL ?? `file:${resolve(dataDir, "files")}`,
    s3: {
      endpoint: e.S3_ENDPOINT,
      region: e.S3_REGION,
      accessKeyId: e.S3_ACCESS_KEY_ID,
      secretAccessKey: e.S3_SECRET_ACCESS_KEY,
      forcePathStyle: e.S3_FORCE_PATH_STYLE,
    },
    trustProxy: e.TRUST_PROXY,
    setupToken: e.SETUP_TOKEN ?? null,
    allowPrivateNetwork: e.ALLOW_PRIVATE_NETWORK,
    webDir: webDir && resolve(webDir),
    widgetDir: widgetDir && resolve(widgetDir),
    logLevel: e.LOG_LEVEL,
    otlpEndpoint: e.OTEL_EXPORTER_OTLP_ENDPOINT ?? null,
  };
}
