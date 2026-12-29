/** Keeps the newest `max` items. */
export function createRing<T>(max: number) {
  const items: T[] = [];
  return {
    push(item: T): T {
      items.push(item);
      if (items.length > max) items.shift();
      return item;
    },
    items: (): readonly T[] => items,
    clear: () => items.splice(0),
  };
}
export type Ring<T> = ReturnType<typeof createRing<T>>;
