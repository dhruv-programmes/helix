function translate(pattern: string): string {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    const close = char === "{" ? pattern.indexOf("}", i) : -1;
    if (pattern.startsWith("**/", i)) {
      source += "(?:.*/)?";
      i += 2;
    } else if (pattern.startsWith("**", i)) {
      source += ".*";
      i += 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else if (close > 0) {
      const options = pattern.slice(i + 1, close).split(",");
      source += `(?:${options.map(translate).join("|")})`;
      i = close;
    } else source += char.replace(/[.+^$()|[\]{}]/, "\\$&");
  }
  return source;
}

const normalize = (path: string) =>
  path
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.?\//, "")
    .replace(/\/+$/, "");

/**
 * Path globs as people write them for allowed and protected paths, relative to the repository's root. A star stays
 * inside one folder, a double star crosses folders, and a pattern that names a folder covers what is inside it.
 */
export const matchesGlob = (path: string, glob: string): boolean =>
  new RegExp(`^${translate(normalize(glob))}(?:/.*)?$`).test(path);

/** `.env` without a folder protects such files wherever they are, and on case-insensitive disks too. */
const isProtected = (path: string, globs: readonly string[]) =>
  globs.some((glob) => {
    const pattern = normalize(glob).toLowerCase();
    return matchesGlob(path.toLowerCase(), pattern.includes("/") ? pattern : `**/${pattern}`);
  });

/** A first answer for the runner's own events. The API classifies every file again by the same rules. */
export const isOutOfScope = (path: string, allowed: readonly string[], protectedPaths: readonly string[]): boolean =>
  (allowed.length > 0 && !allowed.some((glob) => matchesGlob(path, glob))) || isProtected(path, protectedPaths);

const TEST_PATH =
  /(^|\/)(__tests__|__snapshots__|tests?|specs?|e2e|cypress)\/|\.(test|spec|e2e|cy)\.[a-z]+$|\.snap$|_(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|(^|\/)conftest\.py$|[a-z0-9](Test|Tests|Spec)\.(java|kt|kts|cs|swift|scala|groovy|php)$/;
export const isTestPath = (path: string): boolean => TEST_PATH.test(path);
