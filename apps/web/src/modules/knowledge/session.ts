import type { Actor } from "@helix/contracts";
import { type Choice, type Merge, merge } from "./merge.ts";

/**
 * One document while it is open. It saves by itself, keeps a copy on this device until the server has the text, and
 * combines changes when someone else saved in between. It knows nothing about React or the network, so its rules can
 * be tested: the page gives it a Port.
 */
export interface Text {
  title: string;
  body: string;
}
/** What the server has. */
export interface Saved extends Text {
  version: number;
  by: Actor;
  at: string;
}
export interface Draft extends Text {
  base: Saved;
  /** Texts that were on their way when the page went away. The server may or may not have one of them. */
  sent: readonly Text[];
}
export type Phase =
  /** The server has this text. */
  | "saved"
  /** Changed a moment ago. */
  | "waiting"
  | "saving"
  /** The server cannot be reached. Tried again by itself. */
  | "offline"
  /** The server said no. Tried again after the next change, or on request. */
  | "refused"
  /** Someone else changed the same lines. Nothing is sent until a person has decided. */
  | "conflict";

export interface SessionState extends Text {
  phase: Phase;
  saved: Saved;
  /** Whether unsaved text is stored on this device. False when there is no room, or storage is blocked. */
  isKept: boolean;
  /** Why the server said no. */
  problem: string | null;
  /** The other version in a conflict. */
  theirs: Saved | null;
  /** What was done to the text without being asked, to say so. */
  notice: { kind: "merged"; by: Actor } | { kind: "restored" } | null;
}

export type SendResult =
  | { ok: true; saved: Saved }
  | { ok: false; reason: "stale" }
  | { ok: false; reason: "offline" }
  | { ok: false; reason: "refused"; problem: string };
export interface Port {
  send(patch: Partial<Text> & { version: number }, text: Text): Promise<SendResult>;
  /** The current text on the server. */
  latest(): Promise<Saved>;
  /** Keeps unsaved text on this device. Null forgets it. False when there is no room for it. */
  keep(draft: Draft | null): boolean;
}

export const SAVE_AFTER = 800;
/** Someone who never pauses is saved this often. */
const SAVE_AT_LEAST_EVERY = 5000;
const KEEP_AFTER = 250;
const MAX_SENT = 8;
const RETRY = [3000, 8000, 20_000, 30_000];

const same = (a: Text, b: Text) => a.title === b.title && a.body === b.body;

export class DocumentSession {
  private state: SessionState;
  private readonly port: Port;
  private readonly listeners = new Set<() => void>();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private keepTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the oldest change that is not saved was made. */
  private since: number | null = null;
  private sending: Promise<void> | null = null;
  /** Texts sent without an answer. If the server turns out to have one of them, it is ours. */
  private sent: Text[] = [];
  /** A newer version that arrived while saving. */
  private arrived: Saved | null = null;
  private failures = 0;

  constructor(saved: Saved, port: Port) {
    this.port = port;
    this.state = {
      title: saved.title,
      body: saved.body,
      phase: "saved",
      saved,
      isKept: true,
      problem: null,
      theirs: null,
      notice: null,
    };
  }

  getState = (): SessionState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private set(next: Partial<SessionState>): void {
    this.state = { ...this.state, ...next };
    for (const listener of [...this.listeners]) listener();
  }

  get isSaved(): boolean {
    return this.state.phase === "saved";
  }
  /** Whether closing the page now would lose something: unsaved text that does not fit on this device. */
  isAtRisk(): boolean {
    return !this.keepNow();
  }

  /** The person changed the text. */
  edit(patch: Partial<Text>): void {
    const next = { title: this.state.title, body: this.state.body, ...patch };
    if (same(next, this.state)) return;
    this.write(next);
  }

  private write(next: Text, extra: Partial<SessionState> = {}): void {
    if (this.state.phase !== "conflict" && !this.sending && same(next, this.state.saved)) {
      this.settle({ ...next, ...extra });
      return;
    }
    const { phase } = this.state;
    const isBusy = this.sending !== null || phase === "conflict" || phase === "offline";
    this.set({ ...next, ...(isBusy ? {} : { phase: "waiting" }), ...extra });
    this.since ??= Date.now();
    this.keepTimer ??= setTimeout(() => this.keepNow(), KEEP_AFTER);
    if (!isBusy) this.schedule();
  }
  private settle(next: Partial<SessionState> = {}): void {
    clearTimeout(this.saveTimer);
    clearTimeout(this.keepTimer);
    this.keepTimer = undefined;
    this.since = null;
    this.sent = [];
    this.failures = 0;
    this.port.keep(null);
    this.set({ phase: "saved", problem: null, theirs: null, ...next });
  }
  private schedule(): void {
    clearTimeout(this.saveTimer);
    const latest = (this.since ?? Date.now()) + SAVE_AT_LEAST_EVERY - Date.now();
    this.saveTimer = setTimeout(() => void this.save(), Math.max(0, Math.min(SAVE_AFTER, latest)));
  }
  private keepNow(): boolean {
    clearTimeout(this.keepTimer);
    this.keepTimer = undefined;
    if (this.isSaved) return true;
    const { title, body, saved } = this.state;
    const isKept = this.port.keep({ title, body, base: saved, sent: this.sent });
    if (isKept !== this.state.isKept) this.set({ isKept });
    return isKept;
  }

  /** Sends what is not saved yet, now. Used when leaving. */
  async flush(): Promise<void> {
    this.keepNow();
    await this.save();
    if (this.state.phase === "waiting") await this.save();
  }
  /** After a refusal or while offline, on request. */
  retry(): void {
    this.failures = 0;
    void this.save();
  }

  private save(): Promise<void> {
    if (this.sending) return this.sending;
    clearTimeout(this.saveTimer);
    const { phase, saved, title, body } = this.state;
    if (phase === "saved" || phase === "conflict") return Promise.resolve();
    const text = { title, body };
    if (same(text, saved)) {
      this.settle();
      return Promise.resolve();
    }
    this.since = null;
    if (!this.sent.some((other) => same(other, text))) this.sent.push(text);
    // The first is the likeliest to have arrived, on the connection that then broke.
    if (this.sent.length > MAX_SENT) this.sent.splice(1, 1);
    // While the server is away, trying again is not worth a flicker.
    this.set({ phase: this.failures > 0 ? "offline" : "saving", problem: null });
    this.sending = this.port
      .send(
        {
          ...(title === saved.title ? {} : { title }),
          ...(body === saved.body ? {} : { body }),
          version: saved.version,
        },
        text,
      )
      .then((result) => this.answered(result))
      .catch(() => this.wait())
      .finally(() => {
        this.sending = null;
        const { arrived } = this;
        this.arrived = null;
        if (arrived) this.receive(arrived);
        if (this.state.phase === "waiting") this.schedule();
      });
    return this.sending;
  }

  private async answered(result: SendResult): Promise<void> {
    if (result.ok) {
      this.failures = 0;
      this.confirm(result.saved);
    } else if (result.reason === "stale") this.meet(await this.port.latest());
    else if (result.reason === "offline") this.wait();
    else {
      this.sent = [];
      this.set({ phase: "refused", problem: result.problem });
      this.keepNow();
    }
  }
  /** The server has a text of ours. Anything typed since goes next. */
  private confirm(saved: Saved): void {
    this.sent = [];
    if (same(this.state, saved)) this.settle({ saved });
    else {
      this.set({ saved, phase: "waiting" });
      this.since ??= Date.now();
      this.keepNow();
    }
  }
  private wait(): void {
    this.set({ phase: "offline" });
    this.keepNow();
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save(), RETRY[Math.min(this.failures++, RETRY.length - 1)]);
  }

  /** A version read from the server, for example because the live stream reported a change. */
  receive(saved: Saved): void {
    if (saved.version <= this.state.saved.version) return;
    if (this.sending) {
      if (!this.arrived || saved.version > this.arrived.version) this.arrived = saved;
      return;
    }
    this.meet(saved);
  }

  /** Brings the text here and a newer version from the server together. */
  private meet(theirs: Saved): void {
    const { state, sent } = this;
    if (theirs.version <= state.saved.version) return;
    // An answer got lost on the way: this is our own text, not someone else's.
    if (same(state, theirs) || sent.some((text) => same(text, theirs))) {
      this.confirm(theirs);
      return;
    }
    if (same(state, state.saved)) {
      this.settle({ saved: theirs, title: theirs.title, body: theirs.body });
      return;
    }
    const result = this.compare(theirs);
    if (result.overlaps.length > 0) {
      clearTimeout(this.saveTimer);
      this.set({ phase: "conflict", theirs });
      this.keepNow();
      return;
    }
    this.take(theirs, result.text(), { kind: "merged", by: theirs.by });
  }
  private compare(theirs: Saved): Merge {
    return merge(this.state.saved.body, this.state.body, theirs.body);
  }
  private take(theirs: Saved, body: string, notice: SessionState["notice"] = null): void {
    const { title, saved } = this.state;
    // A new name given here wins. The other one stays in the earlier versions.
    const next = { title: title === saved.title ? theirs.title : title, body };
    this.sent = [];
    this.set({ saved: theirs, theirs: null, phase: "waiting" });
    this.write(next, { notice });
  }

  /** What has to be decided. Follows the text while someone keeps typing. */
  conflict(): Merge | null {
    return this.state.theirs && this.compare(this.state.theirs);
  }
  resolve(choices: readonly Choice[]): void {
    const { theirs } = this.state;
    if (!theirs) return;
    this.take(theirs, this.compare(theirs).text(choices));
    void this.save();
  }

  /** Text an earlier visit could not save. */
  restore(draft: Draft): void {
    const current = this.state.saved;
    if (same(draft, this.state) || same(draft, current) || same(draft, draft.base)) return;
    if (!this.isSaved) {
      // Two windows were closed with different text in them. Both are kept.
      const body = merge(draft.base.body, this.state.body, draft.body).text();
      this.write({ title: draft.title === draft.base.title ? this.state.title : draft.title, body });
      return;
    }
    // The server has what was on its way, so only what came after it is new.
    const base = draft.sent.some((text) => same(text, current)) ? current : draft.base;
    if (base.version >= current.version) {
      this.write({ title: draft.title, body: draft.body }, { notice: { kind: "restored" } });
      return;
    }
    this.set({ title: draft.title, body: draft.body, saved: base, phase: "waiting", notice: { kind: "restored" } });
    this.meet(current);
    if (this.state.phase === "waiting") this.schedule();
  }
  dismissNotice(): void {
    if (this.state.notice) this.set({ notice: null });
  }
}
