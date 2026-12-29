/**
 * Which of `paths` name a file, with more than one folder a relative path may
 * be relative to: `cwd` first, then each of `bases` in turn for the paths not
 * found yet; the first that has the file wins. An absolute or `~/` path is
 * asked about once. `resolve` answers for one folder, `null` for no file.
 */
import { isHomeOrAbsolutePath } from "./homePath.js";
import { isAbsolutePath } from "./pathNames.js";

export async function resolveInFolders(
  resolve: (
    cwd: string | undefined,
    paths: readonly string[],
  ) => Promise<readonly (string | null)[]>,
  cwd: string | undefined,
  bases: readonly string[],
  paths: readonly string[],
): Promise<readonly (string | null)[]> {
  const found = [...(await resolve(cwd, paths))];
  for (const base of bases) {
    if (base === cwd || !isAbsolutePath(base)) continue;
    const missing = paths.flatMap((path, index) =>
      found[index] === null && !isHomeOrAbsolutePath(path) ? [index] : [],
    );
    if (missing.length === 0) break;
    const more = await resolve(
      base,
      missing.map((index) => paths[index]!),
    );
    missing.forEach((index, at) => {
      found[index] = more[at] ?? null;
    });
  }
  return found;
}
