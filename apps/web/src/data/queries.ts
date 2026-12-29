import type { EndpointName, ResponseOf } from "@helix/contracts";
import { keepPreviousData, QueryClient, type UseQueryResult, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { ApiError, type ApiInput, api } from "@/lib/api.ts";
import { store } from "./store.ts";

/** For what is not held in memory: descriptions, comments, logs, diffs, recordings, analytics. */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // The live stream says when something changed, so cached answers are good until then.
      staleTime: 30_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
      retry: (failures, error) =>
        (!(error instanceof ApiError) || error.status === 0 || error.status >= 500) && failures < 2,
    },
  },
});

type Input = { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown };
/** Keys are readable and predictable: ["issues.get", id] or ["comments.list", { subjectType, subjectId }]. */
export function keyOf(name: EndpointName, input: Input = {}): unknown[] {
  const id = input.params && Object.keys(input.params).length === 1 ? Object.values(input.params)[0] : input.params;
  // The body belongs to the question too. Without it, two different questions would share one answer.
  return [name, ...[id, input.query, input.body].filter((part) => part !== undefined)];
}

type Options = { enabled?: boolean; staleTime?: number; refetchInterval?: number | false; keepPrevious?: boolean };
/** Reads an endpoint, cached. `useApi("issues.get", { params: { id } })`. */
export function useApi<N extends EndpointName>(
  name: N,
  input: Omit<ApiInput<N>, "signal" | "mutationId">,
  options: Options = {},
): UseQueryResult<ResponseOf<N>, Error> {
  const { keepPrevious, ...rest } = options;
  return useQuery({
    queryKey: keyOf(name, input as Input),
    queryFn: ({ signal }) => (api as (name: N, input: unknown) => Promise<ResponseOf<N>>)(name, { ...input, signal }),
    ...(keepPrevious ? { placeholderData: keepPreviousData } : {}),
    ...rest,
  });
}
/** Starts loading early, for example when a row is hovered, so opening it feels immediate. */
export function prefetchApi<N extends EndpointName>(name: N, input: Omit<ApiInput<N>, "signal" | "mutationId">): void {
  void queryClient.prefetchQuery({
    queryKey: keyOf(name, input as Input),
    queryFn: () => (api as (name: N, input: unknown) => Promise<ResponseOf<N>>)(name, input),
  });
}

/** Refreshes open details when the live stream reports a change to the object they describe. */
export function useDetailRefresh(): void {
  useEffect(
    () =>
      store.onChange((collection, ids) => {
        const prefix = DETAIL_PREFIX[collection];
        if (!prefix) return;
        // An edit that is still on its way changed nothing on the server. Asking now would bring the old text back.
        const changed = new Set(ids.filter((id) => !store.isPending(collection, id)));
        if (changed.size === 0) return;
        void queryClient.invalidateQueries({
          predicate: ({ queryKey: [name, subject] }) => {
            if (typeof name !== "string") return false;
            if (typeof subject === "string") return name.startsWith(prefix) && changed.has(subject);
            const query = subject as { subjectId?: string } | undefined;
            return Boolean(query?.subjectId && changed.has(query.subjectId));
          },
        });
      }),
    [],
  );
}
const DETAIL_PREFIX: Partial<Record<string, string>> = {
  issues: "issues.",
  feedback: "feedback.",
  executions: "executions.",
  pullRequests: "pullRequests.",
  documents: "documents.",
  errorGroups: "errorGroups.",
};
