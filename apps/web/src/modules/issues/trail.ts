/** The issues of the list that was looked at last, to step through them from an issue page. */
let trail: readonly string[] = [];
export const setTrail = (ids: readonly string[]) => {
  trail = ids;
};
export function neighbour(id: string, step: 1 | -1): string | undefined {
  const at = trail.indexOf(id);
  return at < 0 ? undefined : trail[at + step];
}
export function placeInTrail(id: string): { position: number; total: number } | null {
  const at = trail.indexOf(id);
  return at < 0 ? null : { position: at + 1, total: trail.length };
}
