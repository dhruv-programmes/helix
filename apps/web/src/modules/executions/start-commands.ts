import type { Repository } from "@helix/contracts";

export type Shell = "sh" | "powershell";

/** As one argument, whatever it contains. Inside single quotes neither shell replaces or runs anything. */
export function quoteFor(shell: Shell, value: string): string {
  // PowerShell also ends such a text at a typographic quote, so all of them are doubled.
  return shell === "sh" ? `'${value.replaceAll("'", "'\\''")}'` : `'${value.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
}

const isWindowsPath = (path: string) => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path);
/** The shell of the machine a folder is on. */
export const shellOf = (path: string): Shell => (isWindowsPath(path) ? "powershell" : "sh");

/** Windows PowerShell hands `C:\my code\` over with its last quote escaped, so a path never ends in a separator. */
const withoutLastSeparator = (path: string) =>
  isWindowsPath(path) ? path.replace(/(?<=[^:\\/])[\\/]+$/, "") : path.replace(/(?<=[^/])\/+$/, "");

/** The option that lets a runner work in this folder. */
export const allowPath = (shell: Shell, folder: string): string =>
  `--allow-path ${quoteFor(shell, withoutLastSeparator(folder))}`;

/** The folders of local repositories that can be on a machine with this shell, each once. */
export function localFolders(
  shell: Shell,
  repositories: readonly Pick<Repository, "provider" | "location">[],
): string[] {
  const folders = repositories.flatMap(({ provider, location }) =>
    provider === "local" && shellOf(location) === shell ? [withoutLastSeparator(location)] : [],
  );
  return [...new Set(folders)].sort((a, b) => a.localeCompare(b));
}

/** The commands of apps/runner/README.md, for this server and the local repositories it knows. */
export function startCommands(shell: Shell, url: string, token: string, folders: readonly string[]): string[] {
  const set = (name: string, value: string) =>
    shell === "sh" ? `export ${name}=${value}` : `$env:${name} = "${value}"`;
  // On doctor too, so that it finds a folder that is misspelled or on another machine.
  const allowed = folders.map((folder) => ` ${allowPath(shell, folder)}`).join("");
  return [
    "pnpm --filter @helix/runner build",
    set("HELIX_URL", url),
    set("HELIX_RUNNER_TOKEN", token),
    `node apps/runner/dist/main.js doctor${allowed}`,
    `node apps/runner/dist/main.js${allowed}`,
  ];
}
