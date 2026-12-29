/** Keeps the best `capacity` entries it is offered. Equal scores are ordered by key, so the result never depends on the order of offers. */
export class TopList {
  private readonly slotAt: number[] = [];
  private readonly scoreAt: number[] = [];
  private readonly keyAt: string[] = [];

  private readonly capacity: number;

  constructor(capacity: number) {
    this.capacity = capacity;
  }

  get length(): number {
    return this.slotAt.length;
  }

  clear(): void {
    this.slotAt.length = 0;
    this.scoreAt.length = 0;
    this.keyAt.length = 0;
  }

  slots(): readonly number[] {
    return this.slotAt;
  }

  accepts(score: number, key: string): boolean {
    if (this.slotAt.length < this.capacity) return true;
    const lowest = this.scoreAt[0]!;
    return score > lowest || (score === lowest && key < this.keyAt[0]!);
  }

  /** Only call this for something `accepts` said yes to. */
  add(slot: number, score: number, key: string): void {
    // A binary heap with the worst entry on top.
    if (this.slotAt.length < this.capacity) {
      let at = this.slotAt.length;
      while (at > 0) {
        const parent = (at - 1) >> 1;
        if (!isWorse(score, key, this.scoreAt[parent]!, this.keyAt[parent]!)) break;
        this.move(parent, at);
        at = parent;
      }
      this.place(at, slot, score, key);
      return;
    }
    let at = 0;
    for (;;) {
      let child = 2 * at + 1;
      if (child >= this.capacity) break;
      const other = child + 1;
      if (
        other < this.capacity &&
        isWorse(this.scoreAt[other]!, this.keyAt[other]!, this.scoreAt[child]!, this.keyAt[child]!)
      ) {
        child = other;
      }
      if (!isWorse(this.scoreAt[child]!, this.keyAt[child]!, score, key)) break;
      this.move(child, at);
      at = child;
    }
    this.place(at, slot, score, key);
  }

  private move(from: number, to: number): void {
    this.place(to, this.slotAt[from]!, this.scoreAt[from]!, this.keyAt[from]!);
  }

  private place(at: number, slot: number, score: number, key: string): void {
    this.slotAt[at] = slot;
    this.scoreAt[at] = score;
    this.keyAt[at] = key;
  }
}

const isWorse = (score: number, key: string, otherScore: number, otherKey: string) =>
  score < otherScore || (score === otherScore && key > otherKey);
