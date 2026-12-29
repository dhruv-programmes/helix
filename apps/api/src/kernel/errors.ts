import type { ApiErrorCode } from "@helix/contracts";

const STATUS: Record<ApiErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  stale: 409,
  workspace_changed: 409,
  too_large: 413,
  rate_limited: 429,
  unavailable: 503,
  internal: 500,
};

/** An error whose message is safe and useful to show to the person who caused it. */
export class HelixError extends Error {
  readonly status: number;
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "HelixError";
    this.status = STATUS[code];
  }
}

export const badRequest = (message: string, fields?: Record<string, string>) =>
  new HelixError("bad_request", message, fields);
export const unauthorized = (message = "Sign in to continue") => new HelixError("unauthorized", message);
export const forbidden = (message = "Your role does not allow this") => new HelixError("forbidden", message);
export const notFound = (what: string) => new HelixError("not_found", `${what} was not found`);
export const conflict = (message: string, fields?: Record<string, string>) =>
  new HelixError("conflict", message, fields);
/**
 * The id a client made for a new object is taken. It tells the client that a create whose answer got lost was stored
 * after all, so only an existing id may answer with this.
 */
export const alreadyCreated = (message: string) => conflict(message, { id: "Already exists" });
export const stale = (message: string) => new HelixError("stale", message);
export const unavailable = (message: string) => new HelixError("unavailable", message);

/** Narrows a possibly missing row, or answers 404. */
export function found<T>(row: T | null | undefined, what: string): T {
  if (row === null || row === undefined) throw notFound(what);
  return row;
}
