/**
 * How a file's name gets into a command the person wrote for `sh` (`%` in
 * `:!cmd`, `docs/editor.md` "The command line"): never as text of the
 * command, which would be read as `sh` reads text (`$(…)`, `;`, a space),
 * but as a variable of the shell, set from an argument before the command
 * is evaluated (`main/editorHost/shell.ts`). The page writes the reference
 * where the name goes; both take the variable's name from here.
 */

/** The variable that holds the command's path `index` (from 0). */
export function shellPathVariable(index: number): string {
  return `devhub_path_${String(index + 1)}`;
}
