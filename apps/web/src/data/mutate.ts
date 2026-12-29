import { type EndpointName, endpoints, type ResponseOf } from "@helix/contracts";
import { toast } from "@/components/ui/toast.tsx";
import { ApiError, type ApiInput, api } from "@/lib/api.ts";
import { randomId } from "@/lib/random-id.ts";
import { type OptimisticEdit, store } from "./store.ts";
import { catchUp, useSession } from "./sync.ts";

export interface MutationOptions<N extends EndpointName> {
  /** What the store should look like right away. */
  optimistic?: OptimisticEdit[];
  /** Completes "Could not …", for example "change the status of HEL-42". Set to null to handle errors yourself. */
  failure: string | null;
  /** A button in the message when the server refuses: the way back to what was typed. */
  refused?: { label: string; run: () => void };
  /** Shown as an Undo button after success. */
  undo?: { message: string; run: () => void };
  /** Without a response when only the server's refusal of a second copy proved that the first one was stored. */
  onSuccess?: (response: ResponseOf<N> | undefined) => void;
  /** For things that are not rows: changes with the same name are sent one after another. */
  queue?: string;
}

const queues = new Map<string, Promise<unknown>>();
const RETRY_DELAYS = [400, 1500, 4000];

const isOffline = () => useSession.getState().connection === "offline";
const reconnected = () =>
  new Promise<void>((resolve) => {
    const stop = useSession.subscribe(({ connection }) => {
      if (connection !== "live") return;
      stop();
      resolve();
    });
  });

/** Whether this tab shows the workspace again that a change was made in. False once it has left it for good. */
const isBackIn = (workspaceId: string | undefined) =>
  new Promise<boolean>((resolve) => {
    const look = ({ workspace, elsewhere } = useSession.getState()) => {
      if (workspace?.id === workspaceId && elsewhere) return false;
      resolve(workspace?.id === workspaceId);
      return true;
    };
    if (look()) return;
    const stop = useSession.subscribe((session) => look(session) && stop());
  });

/** Changes the server has not received. They live in this window only, so closing it would lose them. */
const unsent = new Set<string>();
if (typeof window !== "undefined")
  window.addEventListener("beforeunload", (event) => {
    if (unsent.size > 0) event.preventDefault();
  });

/**
 * Whether a refusal shows that an earlier attempt, whose answer got lost, was stored after all. Only a create can be
 * recognised, by the id this client made for it. A name that is taken, or a merge that GitHub no longer allows, is
 * also a conflict, and those are what they say: refused.
 */
const isStoredAlready = (name: EndpointName, input: { body?: unknown }, error: ApiError) =>
  endpoints[name].method === "POST" &&
  typeof (input.body as { id?: unknown } | undefined)?.id === "string" &&
  error.code === "conflict" &&
  error.fields.id !== undefined;

/**
 * Changes something on the server. The screen updates immediately; the edit is rolled back, with an explanation,
 * if the server refuses. Edits to the same row are sent one after another, so quick changes cannot arrive out of
 * order. Without a connection they wait for it to come back, and so do they when another tab switched workspace.
 */
export function mutate<N extends EndpointName>(
  name: N,
  input: ApiInput<N>,
  options: MutationOptions<N>,
): Promise<ResponseOf<N>> {
  const mutationId = randomId();
  const workspaceId = useSession.getState().workspace?.id;
  const edits = options.optimistic ?? [];
  store.addOptimistic(mutationId, edits);

  const rows = [...new Set(edits.map((edit) => `${edit.collection}/${edit.id}`))];
  const keys = rows.length > 0 ? rows : [options.queue ?? mutationId];
  const before = Promise.allSettled(keys.map((key) => queues.get(key)));
  const run = before.then(async () => {
    let anAnswerGotLost = false;
    for (let attempt = 0; ; attempt++) {
      try {
        return await (api as (name: N, input: unknown) => Promise<ResponseOf<N>>)(name, {
          ...input,
          mutationId,
          workspaceId,
        });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (error.code === "workspace_changed") {
          unsent.add(mutationId);
          if (!(await isBackIn(workspaceId))) throw error;
          attempt = -1;
          continue;
        }
        if (error.code !== "offline" || attempt >= RETRY_DELAYS.length) {
          if (anAnswerGotLost && error.code !== "offline") {
            // What is on screen may predate the lost request, whatever became of it.
            const current = catchUp().catch(() => {});
            if (isStoredAlready(name, input, error)) return current.then(() => undefined as ResponseOf<N>);
          }
          throw error;
        }
        anAnswerGotLost = true;
        unsent.add(mutationId);
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS[attempt]));
        if (isOffline()) {
          await reconnected();
          attempt = 0;
        }
      }
    }
  });
  const sent = () => unsent.delete(mutationId);
  run.then(sent, sent);
  for (const key of keys) {
    queues.set(key, run);
    const clear = () => {
      if (queues.get(key) === run) queues.delete(key);
    };
    run.then(clear, clear);
  }

  return run.then(
    (response) => {
      // The confirming change normally arrives over the stream first. If it does not, fetch it instead of waiting.
      const settle = () => store.settle(mutationId);
      if (edits.length > 0) setTimeout(() => void catchUp().then(settle, settle), 3000);
      if (options.undo) toast({ message: options.undo.message, action: { label: "Undo", run: options.undo.run } });
      options.onSuccess?.(response);
      return response;
    },
    (error: unknown) => {
      store.settle(mutationId);
      if (options.failure !== null) {
        toast({
          tone: "error",
          message: `Could not ${options.failure}`,
          detail: error instanceof Error ? error.message : undefined,
          ...(options.refused
            ? { action: options.refused }
            : error instanceof ApiError && error.code === "offline"
              ? { action: { label: "Try again", run: () => void mutate(name, input, options).catch(() => {}) } }
              : {}),
        });
      }
      throw error;
    },
  );
}

/** Same, for event handlers. Failures are already shown, so it never rejects: it resolves with whether it worked. */
export function change<N extends EndpointName>(
  name: N,
  input: ApiInput<N>,
  options: MutationOptions<N>,
): Promise<boolean> {
  return mutate(name, input, options).then(
    () => true,
    () => false,
  );
}
