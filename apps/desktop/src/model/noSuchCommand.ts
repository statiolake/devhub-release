/**
 * Wherever it was typed or written: the command line, a key binding, the
 * Editor's line.
 *
 * Pure.
 */
export function noSuchCommand(typed: string): string {
  return `${typed} というコマンドはありません`;
}
