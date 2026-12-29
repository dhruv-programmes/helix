import type { Bootstrap, Preferences, ResponseOf, SyncDelta } from "@helix/contracts";
import { create } from "zustand";
import {
  ApiError,
  api,
  setShownWorkspace,
  setUnauthorizedHandler,
  setWorkspaceChangedHandler,
  streamUrl,
} from "@/lib/api.ts";
import { forgetLocalCopy, readLocalCopy, startPersisting } from "./persist.ts";
import { queryClient } from "./queries.ts";
import { store } from "./store.ts";
import { claimUnfinished, forgetUnfinished } from "./unfinished.ts";

export type Connection = "connecting" | "live" | "offline";
interface SessionState {
  /** loading: nothing to show yet. ready: the store has a workspace. */
  phase: "loading" | "signed_out" | "setup" | "ready" | "error";
  connection: Connection;
  workspace: Bootstrap["workspace"] | null;
  me: Bootstrap["me"] | null;
  /**
   * Set when another tab switched workspace. This one keeps what it shows, so nothing half typed is lost, but the
   * server refuses its requests until someone chooses. The name is null until it is known.
   */
  elsewhere: { name: string | null } | null;
  /** Every workspace this person belongs to, and as what. Empty until the server has answered. */
  workspaces: ResponseOf<"auth.session">["workspaces"];
  /** Collections too large to hold completely. Search says so and also asks the server. */
  truncated: string[];
  error: string | null;
}
export const useSession = create<SessionState>()(() => ({
  phase: "loading",
  connection: "connecting",
  workspace: null,
  me: null,
  elsewhere: null,
  workspaces: [],
  truncated: [],
  error: null,
}));
useSession.subscribe(({ workspace }) => setShownWorkspace(workspace?.id ?? null));

// The workspace is a synced row as well, so a colleague's new name or setting shows up like any other change.
store.subscribe("workspaces", () => {
  const { workspace } = useSession.getState();
  const row = store.get("workspaces", workspace?.id);
  if (row && row !== workspace) useSession.setState({ workspace: row });
});

let stopLive: (() => void) | null = null;
let stopPersist: (() => void) | null = null;
let bootstrapping: Promise<void> | null = null;
/** Changes that arrive while a snapshot is loading. */
let buffered: SyncDelta[] = [];
/** Goes up when a workspace is left, so that an answer still on its way is not mixed into the next one. */
let visit = 0;

/** Empties the screen before another workspace, or nobody's, is shown. */
function leave(phase: SessionState["phase"]): void {
  visit++;
  bootstrapping = null;
  catchingUp = null;
  buffered = [];
  stopLive?.();
  stopPersist?.();
  stopPersist = null;
  store.load({}, 0);
  useSession.setState({ phase, workspace: null, me: null, elsewhere: null, workspaces: [], truncated: [] });
}

/** Shows the local copy at once if there is one, then brings it up to date. */
export async function startSession(): Promise<void> {
  setUnauthorizedHandler(() => void endSession("signed_out"));
  setWorkspaceChangedHandler(leftBehind);
  listenToEveryTab();
  const local = await readLocalCopy();
  if (local) {
    claimUnfinished(local.header.me.userId);
    store.load(local.tables, local.header.seq);
    const { workspace, me, truncated } = local.header;
    useSession.setState({ phase: "ready", workspace, me, truncated });
  }
  try {
    const status = await api("auth.status");
    if (status.needsSetup) return void (await endSession("setup"));
    if (!status.signedIn) return void (await endSession("signed_out"));
    // The session may belong to another workspace than the copy on this device.
    const session = local ? await api("auth.session") : null;
    const matches =
      local && session?.user.id === local.header.me.userId && session.workspace.id === local.header.workspace.id;
    if (matches) {
      // Both can have changed on another device, or just before a reload.
      useSession.setState({
        workspace: session.workspace,
        me: { userId: session.user.id, preferences: session.preferences ?? local.header.me.preferences },
        workspaces: session.workspaces,
      });
      await catchUp();
    } else {
      leave("loading");
      await bootstrap();
      loadWorkspaces();
    }
    goLive();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return;
    if (useSession.getState().phase === "ready") {
      useSession.setState({ connection: "offline" });
      window.addEventListener("online", () => void startSession(), { once: true });
      setTimeout(() => useSession.getState().connection === "offline" && void startSession(), 5000);
    } else fail(error);
  }
}
const fail = (error: unknown) =>
  useSession.setState({ phase: "error", error: error instanceof Error ? error.message : "HELIX could not start" });

/** What the menus offer. Nothing on screen waits for it. */
function loadWorkspaces(): void {
  const at = visit;
  api("auth.session").then(
    ({ workspaces }) => at === visit && useSession.setState({ workspaces }),
    () => {},
  );
}

function bootstrap(): Promise<void> {
  const at = visit;
  bootstrapping ??= api("sync.bootstrap")
    .then((snapshot) => {
      if (at !== visit) return;
      claimUnfinished(snapshot.me.userId);
      store.load(snapshot.tables, snapshot.seq);
      useSession.setState({
        phase: "ready",
        workspace: snapshot.workspace,
        me: snapshot.me,
        truncated: snapshot.truncated,
        error: null,
      });
    })
    .finally(() => {
      if (at !== visit) return;
      bootstrapping = null;
      const waiting = buffered;
      buffered = [];
      for (const delta of waiting) receive(delta);
    });
  return bootstrapping;
}

let catchingUp: Promise<void> | null = null;
/** Fetches whatever this client has missed. Concurrent calls share one request. */
export function catchUp(): Promise<void> {
  const at = visit;
  catchingUp ??= api("sync.since", { query: { since: store.seq } })
    .then(async (result) => {
      if (at !== visit) return;
      if (result.reset) return bootstrap();
      for (const delta of result.deltas) receive(delta as SyncDelta);
    })
    .finally(() => {
      if (at === visit) catchingUp = null;
    });
  return catchingUp;
}

function receive(delta: SyncDelta): void {
  if (bootstrapping) return void buffered.push(delta);
  if (delta.seq <= store.seq) return;
  // Sequence numbers have no gaps, so a jump means something was missed.
  if (delta.seq > store.seq + 1) return void catchUp().catch(() => {});
  store.seq = delta.seq;
  store.apply(delta.changes, delta.mutationId);
}

/**
 * One stream per browser, not per tab: browsers allow six connections to a server over HTTP/1.1, and a stream in
 * each of seven tabs would block every other request. The tab holding the lock listens and passes changes on.
 */
function goLive(): void {
  stopLive?.();
  const { workspace, me } = useSession.getState();
  if (!workspace || !me) return;
  const channelName = `helix:${workspace.id}:${me.userId}`;
  const channel = new BroadcastChannel(channelName);
  const release = new AbortController();
  let source: EventSource | null = null;

  const setConnection = (connection: Connection) => {
    if (release.signal.aborted) return;
    useSession.setState({ connection });
    channel.postMessage({ type: "connection", connection });
  };
  // A server that is restarting is back in a moment. After that, say so, and let changes wait.
  let patience: ReturnType<typeof setTimeout> | undefined;
  const lost = () => {
    if (!navigator.onLine) return setConnection("offline");
    if (useSession.getState().connection === "offline") return;
    setConnection("connecting");
    patience ??= setTimeout(() => {
      patience = undefined;
      if (useSession.getState().connection === "connecting") setConnection("offline");
    }, 4000);
  };
  const found = () => {
    clearTimeout(patience);
    patience = undefined;
    setConnection("live");
  };
  const listen = () => {
    // Catching up can end after this workspace was left. Its changes must not reach the next one.
    if (release.signal.aborted) return;
    source = new EventSource(streamUrl({ since: String(store.seq) }));
    source.addEventListener("hello", found);
    source.addEventListener("delta", (event) => {
      if (release.signal.aborted) return;
      const delta = JSON.parse((event as MessageEvent<string>).data) as SyncDelta;
      receive(delta);
      channel.postMessage({ type: "delta", delta });
    });
    source.addEventListener("reset", () => {
      if (release.signal.aborted) return;
      void bootstrap().catch(() => {});
      channel.postMessage({ type: "reset" });
    });
    source.onerror = () => {
      lost();
      // The browser reconnects by itself unless the server refused, for example because the session ended.
      if (source?.readyState !== EventSource.CLOSED) return;
      setTimeout(() => {
        if (release.signal.aborted) return;
        catchUp().then(listen, listen);
      }, 3000);
    };
  };

  channel.onmessage = ({ data }: MessageEvent<Told>) => {
    if (data.type === "delta" && data.delta) receive(data.delta);
    else if (data.type === "reset") void bootstrap().catch(() => {});
    else if (data.type === "connection" && data.connection) useSession.setState({ connection: data.connection });
    else if (data.type === "signed_out") void endSession("signed_out", { chosen: data.chosen ?? false, heard: true });
    else if (data.type === "preferences" && data.preferences) onPreferences(data.preferences);
    else if (data.type === "who" && source)
      channel.postMessage({ type: "connection", connection: useSession.getState().connection });
  };
  channel.postMessage({ type: "who" });

  const holdForever = () =>
    new Promise<void>((resolve) => release.signal.addEventListener("abort", () => resolve(), { once: true }));
  if (navigator.locks) {
    navigator.locks
      .request(channelName, { signal: release.signal }, () => {
        // Granted just after this workspace was left: holding on would keep every tab from listening.
        if (release.signal.aborted) return;
        listen();
        return holdForever();
      })
      .catch(() => {});
  } else listen();

  // Laptops wake up with a dead connection the browser has not noticed yet.
  const onVisible = () => document.visibilityState === "visible" && void catchUp().catch(() => {});
  document.addEventListener("visibilitychange", onVisible);
  // The browser knows at once, long before the stream notices.
  const onOffline = () => setConnection("offline");
  const onOnline = () =>
    void catchUp()
      .then(() => source?.readyState === EventSource.OPEN && found())
      .catch(() => {});
  window.addEventListener("offline", onOffline);
  window.addEventListener("online", onOnline);

  stopPersist?.();
  stopPersist = startPersisting(
    () => {
      const { workspace: shown, me: person, truncated } = useSession.getState();
      return shown && person ? { workspace: shown, me: person, truncated } : null;
    },
    (listener) =>
      useSession.subscribe(
        (next, before) => (next.me !== before.me || next.truncated !== before.truncated) && listener(),
      ),
  );
  stopLive = () => {
    release.abort();
    source?.close();
    channel.close();
    document.removeEventListener("visibilitychange", onVisible);
    clearTimeout(patience);
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("online", onOnline);
    stopLive = null;
  };
}

/** What the tabs that show the same workspace to the same person tell each other. */
interface Told {
  type: string;
  delta?: SyncDelta;
  connection?: Connection;
  /** Someone signed out on purpose, and their session did not just run out. */
  chosen?: boolean;
  preferences?: Preferences;
}
function tell(message: Told): void {
  const { workspace, me } = useSession.getState();
  if (!workspace || !me) return;
  const channel = new BroadcastChannel(`helix:${workspace.id}:${me.userId}`);
  channel.postMessage(message);
  channel.close();
}

let onPreferences: (preferences: Preferences) => void = () => {};
/** Preferences are not rows, so the stream does not carry them. The other tabs of this browser hear of them here. */
export function followPreferences(listener: (preferences: Preferences) => void): void {
  onPreferences = listener;
}
export const tellPreferences = (preferences: Preferences) => tell({ type: "preferences", preferences });

/** All tabs of this browser, whichever workspace they show: they share one session, and so one workspace. */
const EVERY_TAB = "helix:session";
interface Arrival {
  userId: string;
  workspace: { id: string; name: string };
}
/** The session is over. Tabs that still show another workspace hear it here and nowhere else. */
interface Departure {
  signedOut: true;
  chosen: boolean;
}
let everyTab: BroadcastChannel | null = null;
function listenToEveryTab(): void {
  if (everyTab) return;
  everyTab = new BroadcastChannel(EVERY_TAB);
  everyTab.onmessage = ({ data }: MessageEvent<Arrival | Departure>) => {
    if (!("signedOut" in data)) return sessionIsIn(data);
    if (useSession.getState().phase === "ready") void endSession("signed_out", { chosen: data.chosen, heard: true });
  };
}
function tellArrival(): void {
  const { workspace, me } = useSession.getState();
  if (workspace && me)
    everyTab?.postMessage({
      userId: me.userId,
      workspace: { id: workspace.id, name: workspace.name },
    } satisfies Arrival);
}

/** The session is known to be in this workspace. Compares that with what this tab shows. */
function sessionIsIn({ userId, workspace }: Arrival): void {
  const shown = useSession.getState();
  if (!shown.workspace || !shown.me) return;
  // Someone else signed in. Nothing here is theirs.
  if (shown.me.userId !== userId) return void enterWorkspace().catch(() => {});
  if (shown.workspace.id === workspace.id) {
    if (shown.elsewhere) resume();
    return;
  }
  // The copy on disk and the stream stop here. What is on screen stays.
  stopLive?.();
  stopPersist?.();
  stopPersist = null;
  useSession.setState({ elsewhere: { name: workspace.name } });
}
/** The server refused a request because the session is in another workspace. A message from that tab was missed. */
function leftBehind(): void {
  if (useSession.getState().elsewhere) return;
  useSession.setState({ elsewhere: { name: null } });
  api("auth.session").then(
    ({ user, workspace }) => sessionIsIn({ userId: user.id, workspace }),
    () => {},
  );
}
/** The session is back in the workspace this tab shows. */
function resume(): void {
  useSession.setState({ elsewhere: null });
  // Whatever was asked meanwhile got a refusal.
  void queryClient.invalidateQueries();
  void catchUp()
    .catch(() => {})
    .then(() => useSession.getState().elsewhere || goLive());
}
/** Takes the session, and with it the other tabs, back to the workspace this tab still shows. */
export async function returnToWorkspace(): Promise<void> {
  const { workspace } = useSession.getState();
  if (!workspace) return;
  await api("auth.switch", { body: { workspaceId: workspace.id } });
  resume();
  tellArrival();
}

/** After signing in, or switching workspace. */
export async function enterWorkspace(): Promise<void> {
  leave("loading");
  try {
    await bootstrap();
  } catch (error) {
    fail(error);
    throw error;
  }
  loadWorkspaces();
  goLive();
  tellArrival();
}

/**
 * Clears everything about the workspace from this browser, in every tab. `chosen` when someone signed out on purpose:
 * only then does what they left unfinished go too. A session that ran out is no reason to lose half a comment.
 */
export async function endSession(
  phase: "signed_out" | "setup",
  { chosen = false, heard = false }: { chosen?: boolean; heard?: boolean } = {},
): Promise<void> {
  if (!heard) {
    tell({ type: "signed_out", chosen });
    // Only for a choice: a tab that was refused may just have missed that the session went to another workspace.
    if (chosen) everyTab?.postMessage({ signedOut: true, chosen } satisfies Departure);
  }
  leave(phase);
  if (chosen) forgetUnfinished();
  await forgetLocalCopy();
}
