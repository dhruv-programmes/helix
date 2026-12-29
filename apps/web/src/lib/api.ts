import {
  API_PREFIX,
  type ApiErrorCode,
  type BodyOf,
  type EndpointName,
  endpoints,
  MUTATION_ID_HEADER,
  type ParamsOf,
  type QueryOf,
  type ResponseOf,
  WORKSPACE_ID_HEADER,
} from "@helix/contracts";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode | "offline",
    message: string,
    /** Input path to message, for inline form errors. */
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

// An endpoint without input has the type Record<string, never>, whose "keys" are every string: nothing is required.
type RequiredKeys<T> = string extends keyof T
  ? never
  : T extends object
    ? { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T]
    : never;
/** `params`, `query` and `body` are required exactly when the contract requires something in them. */
type Part<K extends string, T> = [T] extends [undefined]
  ? { [P in K]?: undefined }
  : [RequiredKeys<T>] extends [never]
    ? { [P in K]?: T }
    : { [P in K]: T };
export type ApiInput<N extends EndpointName> = Part<"params", ParamsOf<N>> &
  Part<"query", QueryOf<N>> &
  Part<"body", BodyOf<N>> & {
    signal?: AbortSignal;
    mutationId?: string;
    /** The workspace a change was made in, when it is sent later than it was made. */
    workspaceId?: string | undefined;
  };
type ApiArgs<N extends EndpointName> = object extends ApiInput<N> ? [input?: ApiInput<N>] : [input: ApiInput<N>];

let onUnauthorized: () => void = () => {};
/** Called when the session has ended, from whichever request notices first. */
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

let onWorkspaceChanged: () => void = () => {};
/** Called when the server says that the session moved to another workspace than the one on screen. */
export function setWorkspaceChangedHandler(handler: () => void) {
  onWorkspaceChanged = handler;
}

/**
 * The workspace this tab shows. Every request names it, so that a tab left behind by a switch in another tab is
 * refused instead of mixing two workspaces. See WORKSPACE_ID_HEADER.
 */
let shownWorkspaceId: string | null = null;
export function setShownWorkspace(id: string | null): void {
  shownWorkspaceId = id;
}
export const workspaceHeader = (id: string | null = shownWorkspaceId): Record<string, string> =>
  id ? { [WORKSPACE_ID_HEADER]: id } : {};
/** Requests about the person and not about one workspace. They also work, and are needed, in a tab left behind. */
const namesNoWorkspace = (name: EndpointName) =>
  endpoints[name].auth === "public" || name.startsWith("auth.") || name === "workspaces.create";

/** The live stream. An EventSource cannot send headers, so the workspace goes into the address. */
export function streamUrl(query: Record<string, string>): string {
  const params = new URLSearchParams({ ...query, ...(shownWorkspaceId ? { workspace: shownWorkspaceId } : {}) });
  return `${API_PREFIX}/sync/stream?${params}`;
}

/** The error in an answer. Everything that sends requests goes through here, so no refusal passes unnoticed. */
export function refusal(status: number, payload: unknown, fallback: string, signedInOnly = true): ApiError {
  const problem = (payload as { error?: { code?: ApiErrorCode; message?: string; fields?: Record<string, string> } })
    ?.error;
  if (status === 401 && signedInOnly) onUnauthorized();
  if (problem?.code === "workspace_changed") onWorkspaceChanged();
  return new ApiError(status, problem?.code ?? "internal", problem?.message ?? fallback, problem?.fields);
}

export function endpointUrl(name: EndpointName, input: { params?: object; query?: object } = {}): string {
  const params = (input.params ?? {}) as Record<string, string>;
  const path = endpoints[name].path.replace(/:(\w+)/g, (_match, key: string) => encodeURIComponent(params[key] ?? ""));
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input.query ?? {}))
    if (value !== undefined && value !== null) query.set(key, String(value));
  return `${API_PREFIX}${path}${query.size > 0 ? `?${query}` : ""}`;
}

/** Calls an endpoint by its contract name. Rejects with ApiError, whose message is written for people. */
export async function api<N extends EndpointName>(name: N, ...[input]: ApiArgs<N>): Promise<ResponseOf<N>> {
  const def = endpoints[name];
  const { signal, mutationId, workspaceId, body, ...address } = (input ?? {}) as {
    signal?: AbortSignal;
    mutationId?: string;
    workspaceId?: string;
    body?: unknown;
    params?: object;
    query?: object;
  };
  let response: Response;
  try {
    response = await fetch(endpointUrl(name, address), {
      method: def.method,
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(mutationId ? { [MUTATION_ID_HEADER]: mutationId } : {}),
        ...(namesNoWorkspace(name) ? {} : workspaceHeader(workspaceId)),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, "offline", "HELIX cannot be reached. Check your connection.");
  }
  const payload = response.headers.get("content-type")?.includes("json") ? await response.json() : null;
  // The health check answers with 503 when something is down, and what is down is what was asked for.
  if (response.ok || (response.status === 503 && payload && !payload.error)) return payload as ResponseOf<N>;
  throw refusal(
    response.status,
    payload,
    `The server answered with an error (${response.status}).`,
    def.auth !== "public",
  );
}
