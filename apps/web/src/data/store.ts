import {
  SYNC_COLLECTIONS,
  type SyncChange,
  type SyncCollection,
  type SyncEntity,
  type SyncTables,
} from "@helix/contracts";

/**
 * The workspace, in memory. Every list, search, preview and navigation reads from here, so none of them waits for
 * the network. Two layers:
 *   base     what the server has confirmed
 *   pending  optimistic edits, applied on top until the server's own change arrives
 * Rows are replaced, never mutated, so components can compare by reference.
 */
export interface OptimisticEdit<C extends SyncCollection = SyncCollection> {
  collection: C;
  id: string;
  /** A partial update, a whole new row, or null to remove. */
  change: Partial<SyncEntity<C>> | null;
}
interface Pending {
  mutationId: string;
  edits: OptimisticEdit[];
}
type Row = { id: string } & Record<string, unknown>;
type Listener = () => void;

const emptyTables = <T>(make: () => T) =>
  Object.fromEntries(SYNC_COLLECTIONS.map((name) => [name, make()])) as Record<SyncCollection, T>;

export class Store {
  private base = emptyTables(() => new Map<string, Row>());
  private visible = emptyTables(() => new Map<string, Row>());
  private pending: Pending[] = [];
  private versions = emptyTables(() => 0);
  private lists = new Map<SyncCollection, { version: number; rows: Row[] }>();
  private relations = new Map<string, { version: number; map: Map<unknown, Row[]> }>();
  private collectionListeners = emptyTables(() => new Set<Listener>());
  private rowListeners = new Map<string, Set<Listener>>();
  private changeListeners = new Set<(collection: SyncCollection, ids: string[]) => void>();
  /** Sequence number of the last server change applied. */
  seq = 0;

  /* ── Reading ── */

  get<C extends SyncCollection>(collection: C, id: string | null | undefined): SyncEntity<C> | undefined {
    return id ? (this.visible[collection].get(id) as SyncEntity<C> | undefined) : undefined;
  }
  /** Every row, in stable insertion order. The array keeps its identity until the collection changes. */
  all<C extends SyncCollection>(collection: C): readonly SyncEntity<C>[] {
    const version = this.versions[collection];
    let list = this.lists.get(collection);
    if (list?.version !== version) {
      list = { version, rows: [...this.visible[collection].values()] };
      this.lists.set(collection, list);
    }
    return list.rows as unknown as readonly SyncEntity<C>[];
  }
  /** Rows whose `field` equals `value`, through an index rebuilt only when the collection changes. */
  by<C extends SyncCollection, F extends keyof SyncEntity<C> & string>(
    collection: C,
    field: F,
    value: SyncEntity<C>[F] | null | undefined,
  ): readonly SyncEntity<C>[] {
    if (value === null || value === undefined) return EMPTY;
    const key = `${collection}.${field}`;
    const version = this.versions[collection];
    let relation = this.relations.get(key);
    if (relation?.version !== version) {
      const map = new Map<unknown, Row[]>();
      for (const row of this.visible[collection].values()) {
        const at = row[field];
        const bucket = map.get(at);
        if (bucket) bucket.push(row);
        else map.set(at, [row]);
      }
      relation = { version, map };
      this.relations.set(key, relation);
    }
    return (relation.map.get(value) as unknown as readonly SyncEntity<C>[] | undefined) ?? EMPTY;
  }
  version(collection: SyncCollection): number {
    return this.versions[collection];
  }
  /** Whether an optimistic edit on this row is still unconfirmed. */
  isPending(collection: SyncCollection, id: string): boolean {
    return this.pending.some((mutation) =>
      mutation.edits.some((edit) => edit.collection === collection && edit.id === id),
    );
  }
  get pendingCount(): number {
    return this.pending.length;
  }

  /* ── Subscribing ── */

  subscribe(collection: SyncCollection, listener: Listener): () => void {
    this.collectionListeners[collection].add(listener);
    return () => this.collectionListeners[collection].delete(listener);
  }
  subscribeRow(collection: SyncCollection, id: string, listener: Listener): () => void {
    const key = `${collection}/${id}`;
    const set = this.rowListeners.get(key) ?? new Set();
    set.add(listener);
    this.rowListeners.set(key, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.rowListeners.delete(key);
    };
  }
  /** Every visible change with its ids. Drives the search index and the on-disk copy. */
  onChange(listener: (collection: SyncCollection, ids: string[]) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /* ── Writing ── */

  /** Replaces everything with a snapshot. Optimistic edits still in flight stay on top. */
  load(tables: Partial<SyncTables>, seq: number): void {
    this.seq = seq;
    const touched = new Map<SyncCollection, Set<string>>();
    for (const collection of SYNC_COLLECTIONS) {
      const next = new Map((tables[collection] ?? []).map((row) => [row.id, row as unknown as Row]));
      const ids = new Set<string>([...this.base[collection].keys(), ...next.keys()]);
      this.base[collection] = next;
      // Insertion order comes from the snapshot, so rebuild rather than patch.
      this.visible[collection] = new Map(next);
      for (const mutation of this.pending)
        for (const edit of mutation.edits) if (edit.collection === collection) ids.add(edit.id);
      touched.set(collection, ids);
    }
    this.refresh(touched);
  }

  /** Applies one committed server change and drops the optimistic copy it confirms. */
  apply(changes: SyncChange[], mutationId: string | null = null): void {
    const touched = new Map<SyncCollection, Set<string>>();
    for (const change of changes) {
      if (change.op === "delete") this.base[change.collection].delete(change.id);
      else this.base[change.collection].set(change.id, change.data as unknown as Row);
      mark(touched, change.collection, change.id);
    }
    if (mutationId) this.dropPending(mutationId, touched);
    this.refresh(touched);
  }

  addOptimistic(mutationId: string, edits: OptimisticEdit[]): void {
    if (edits.length === 0) return;
    this.pending.push({ mutationId, edits });
    const touched = new Map<SyncCollection, Set<string>>();
    for (const edit of edits) mark(touched, edit.collection, edit.id);
    this.refresh(touched);
  }
  /** Rolls an optimistic edit back, or clears it once the server's version is in. Safe to call twice. */
  settle(mutationId: string): void {
    const touched = new Map<SyncCollection, Set<string>>();
    this.dropPending(mutationId, touched);
    this.refresh(touched);
  }

  private dropPending(mutationId: string, touched: Map<SyncCollection, Set<string>>): void {
    const index = this.pending.findIndex((mutation) => mutation.mutationId === mutationId);
    if (index < 0) return;
    const [mutation] = this.pending.splice(index, 1);
    for (const edit of mutation?.edits ?? []) mark(touched, edit.collection, edit.id);
  }

  private refresh(touched: Map<SyncCollection, Set<string>>): void {
    const rows = new Set<Listener>();
    for (const [collection, ids] of touched) {
      if (ids.size === 0) continue;
      for (const id of ids) {
        let row = this.base[collection].get(id);
        for (const mutation of this.pending) {
          for (const edit of mutation.edits) {
            if (edit.collection !== collection || edit.id !== id) continue;
            // An edit of a row that someone else has deleted. Applied to nothing, it would show a row of a few fields.
            if (!row && edit.change && !("id" in edit.change)) continue;
            row = edit.change === null ? undefined : ({ ...row, ...edit.change, id } as Row);
          }
        }
        if (row) this.visible[collection].set(id, row);
        else this.visible[collection].delete(id);
        const listeners = this.rowListeners.get(`${collection}/${id}`);
        if (listeners) for (const listener of listeners) rows.add(listener);
      }
      this.versions[collection]++;
    }
    for (const [collection, ids] of touched)
      if (ids.size > 0)
        for (const listener of this.changeListeners)
          try {
            listener(collection, [...ids]);
          } catch (error) {
            // The search index or the copy on disk is behind now. That must not keep the change off the screen.
            console.error(error);
          }
    for (const listener of rows) listener();
    for (const [collection, ids] of touched)
      if (ids.size > 0) for (const listener of [...this.collectionListeners[collection]]) listener();
  }

  /** Confirmed rows only: what the on-disk copy stores. */
  snapshot(collection: SyncCollection): unknown[] {
    return [...this.base[collection].values()];
  }
}

const EMPTY: readonly never[] = Object.freeze([]);

function mark(touched: Map<SyncCollection, Set<string>>, collection: SyncCollection, id: string): void {
  const set = touched.get(collection);
  if (set) set.add(id);
  else touched.set(collection, new Set([id]));
}

export const store = new Store();
