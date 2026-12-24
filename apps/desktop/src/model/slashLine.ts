/** What follows `/<command>` in a line that starts with it; undefined: `text` is another line. */
export function slashArgs(text: string, command: string): string | undefined {
  const found = new RegExp(`^\\s*/${command}(?:\\s+|$)`, "u").exec(text);
  return found === null ? undefined : text.slice(found[0].length);
}
