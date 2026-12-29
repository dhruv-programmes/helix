import { type DestinationStream, type Logger, type LoggerOptions, pino } from "pino";

/**
 * Classes of Postgres errors that speak of the server: connections, sign-in, conflicts, resources, shutdown, damage.
 * The messages of all others can quote what somebody typed.
 */
const ABOUT_THE_SERVER = /^(?:08|28|40|53|55|57|58|XX)/;

/** What the two database drivers and Drizzle put on their errors. The drivers do not agree on every name. */
interface DatabaseErrorFields {
  code?: unknown;
  severity?: unknown;
  query?: unknown;
  params?: unknown;
  routine?: unknown;
  table?: unknown;
  table_name?: unknown;
  column?: unknown;
  column_name?: unknown;
  constraint?: unknown;
  constraint_name?: unknown;
  statusCode?: unknown;
}

/**
 * An error as the log may show it. A failed statement carries every value it was given: password hashes, email
 * addresses, what a customer wrote. Of those errors the log gets the statement with its placeholders, the error code
 * and the names of the table, column and constraint, which is what it takes to find the fault.
 */
export function describeError(error: unknown, depth = 0): unknown {
  if (!(error instanceof Error) || depth > 5) return error instanceof Error ? error.name : error;
  const fields = error as DatabaseErrorFields;
  const isStatement = typeof fields.query === "string" && "params" in fields && !("severity" in fields);
  const isRefusal = "severity" in fields && !ABOUT_THE_SERVER.test(String(fields.code));
  const message = isStatement
    ? "A database statement failed"
    : isRefusal
      ? `Postgres refused a statement with the error ${fields.code}`
      : error.message;
  const start = error.stack?.indexOf(error.message) ?? -1;
  return {
    type: error.name,
    message,
    code: fields.code,
    statusCode: fields.statusCode,
    statement: isStatement ? fields.query : undefined,
    table: fields.table_name ?? fields.table,
    column: fields.column_name ?? fields.column,
    constraint: fields.constraint_name ?? fields.constraint,
    routine: fields.routine,
    // The stack begins with the message. The values in it can look like a stack too, so it is cut by length.
    stack: start < 0 ? undefined : `${error.name}: ${message}${error.stack?.slice(start + error.message.length)}`,
    cause: error.cause === undefined ? undefined : describeError(error.cause, depth + 1),
    errors: error instanceof AggregateError ? error.errors.map((each) => describeError(each, depth + 1)) : undefined,
  };
}

/** Invitations, password links and signed file addresses carry in their address what lets somebody in. */
const withoutSecrets = (url: string) => url.replace(/hlx_\w+?_[\w-]+/g, "hlx_…").replace(/\?.*/, "?…");

const messageOf = (error: Error) => (describeError(error) as { message: string }).message;

export function createLogger(level: string, stream?: DestinationStream): Logger {
  const options: LoggerOptions = {
    level,
    redact: ["req.headers.authorization", "req.headers.cookie", "*.password", "*.secret", "*.token"],
    serializers: {
      err: (error: unknown) => describeError(error),
      req: ({ method, url, ip }: { method: string; url: string; ip?: string }) => ({
        method,
        url: withoutSecrets(url),
        remoteAddress: ip,
      }),
    },
    hooks: {
      // Without a text of its own, pino repeats the error's message as the text of the line.
      logMethod(args, method) {
        const [first, text, ...rest] = args as unknown as [unknown, string | undefined, ...unknown[]];
        const error = first instanceof Error ? first : (first as { err?: unknown } | null | undefined)?.err;
        const isRepeated = error instanceof Error && (text === undefined || text === error.message);
        const fields = first instanceof Error ? { err: first } : first;
        method.apply(this, (isRepeated ? [fields, messageOf(error), ...rest] : args) as typeof args);
      },
    },
  };
  return stream ? pino(options, stream) : pino(options);
}
