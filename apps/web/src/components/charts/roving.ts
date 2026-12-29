import { type KeyboardEvent, useState } from "react";

/**
 * One stop for Tab and the arrow keys inside it, for a row of bars. Ninety days must not be ninety stops. The newest
 * bar comes first, because that is the one people look at.
 */
export function useRoving(count: number) {
  const [chosen, setChosen] = useState<number | null>(null);
  const active = chosen !== null && chosen < count ? chosen : count - 1;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const next = {
      ArrowRight: active + 1,
      ArrowLeft: active - 1,
      Home: 0,
      End: count - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (next < 0 || next >= count) return;
    setChosen(next);
    event.currentTarget.querySelectorAll<HTMLElement>("[data-roving]")[next]?.focus();
  };
  return {
    onKeyDown,
    item: (index: number) => ({
      "data-roving": "",
      tabIndex: index === active ? 0 : -1,
      onFocus: () => setChosen(index),
    }),
  };
}
