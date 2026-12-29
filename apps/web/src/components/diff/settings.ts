import { create } from "zustand";

/** How this browser shows differences, and which files were marked as viewed. */
export interface DiffSettings {
  layout: "unified" | "split";
  asTree: boolean;
  showFiles: boolean;
  /** Paths by commit. A new commit starts with nothing viewed, because the files may have changed. */
  viewed: Record<string, readonly string[]>;
}
const STORAGE = "helix:diff";
const DEFAULTS: DiffSettings = { layout: "unified", asTree: true, showFiles: true, viewed: {} };
const KEPT_COMMITS = 50;

export const useDiffSettings = create<DiffSettings>()(() => {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(STORAGE) ?? "{}") as Partial<DiffSettings>) };
  } catch {
    return DEFAULTS;
  }
});
export function changeDiffSettings(change: Partial<DiffSettings>): void {
  useDiffSettings.setState(change);
  try {
    localStorage.setItem(STORAGE, JSON.stringify(useDiffSettings.getState()));
  } catch {
    // Without storage the choice lasts until the page is reloaded.
  }
}
export function setViewed(commit: string, path: string, viewed: boolean): void {
  const { [commit]: before = [], ...others } = useDiffSettings.getState().viewed;
  const paths = before.filter((each) => each !== path);
  if (viewed) paths.push(path);
  // The commit in use goes last, so the ones dropped are those not looked at for longest.
  const entries = Object.entries(others).slice(1 - KEPT_COMMITS);
  changeDiffSettings({ viewed: Object.fromEntries(paths.length > 0 ? [...entries, [commit, paths]] : entries) });
}
