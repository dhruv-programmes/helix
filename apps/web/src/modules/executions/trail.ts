/** The runs of the list that was looked at last, to step through them from a run's page. */
let trail: readonly string[] = [];
export const setRunTrail = (ids: readonly string[]) => {
  trail = ids;
};
export function neighbourRun(id: string, step: 1 | -1): string | undefined {
  const at = trail.indexOf(id);
  return at < 0 ? undefined : trail[at + step];
}
export function placeAmongRuns(id: string): { position: number; total: number } | null {
  const at = trail.indexOf(id);
  return at < 0 ? null : { position: at + 1, total: trail.length };
}
