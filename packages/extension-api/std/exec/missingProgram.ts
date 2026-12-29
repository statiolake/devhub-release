/**
 * What is said of a program that was looked for and is not there, in the
 * program's words. DevHub says it with this too, through the symlink
 * `apps/desktop/src/model/missingProgram.ts` (`runtimeMissing.ts` has the
 * person's words), so it imports nothing and uses no Node or DOM types.
 */

/** How many searched directories one message names before it summarises. */
const MAX_SEARCHED_DIRECTORIES = 12;

/** How a program was looked for. */
export type ProgramLookup =
  | { readonly kind: "path"; readonly directories: readonly string[] }
  | { readonly kind: "explicit"; readonly path: string };

/** A program looked for and not there. */
export interface NotFoundProgram {
  /** The configured value, verbatim: a command name or a path. */
  readonly configured: string;
  readonly lookup: ProgramLookup;
}

/** The directories searched that a message names, and how many more there were. */
export function searchedDirectories(directories: readonly string[]): {
  readonly shown: readonly string[];
  readonly more: number;
} {
  const shown = directories.slice(0, MAX_SEARCHED_DIRECTORIES);
  return { shown, more: directories.length - shown.length };
}

/** `where`: the place searched, as it follows the program's name (`" on <host>"`); empty on the machine DevHub runs on. */
export function programMissing(
  missing: NotFoundProgram,
  where: string,
): string {
  const { configured, lookup } = missing;
  if (lookup.kind === "explicit") {
    // The path once: it is usually exactly what was configured, and only a
    // `~` expanded is worth saying twice.
    const named =
      lookup.path === configured
        ? configured
        : `'${configured}' (${lookup.path})`;
    return `DevHub could not find ${named}${where}.`;
  }
  const on = `DevHub could not find '${configured}' on PATH${where}`;
  if (lookup.directories.length === 0) return `${on} (PATH is empty).`;
  const { shown, more } = searchedDirectories(lookup.directories);
  return `${on} (looked in: ${shown.join(", ")}${more > 0 ? `, and ${String(more)} more` : ""}).`;
}
