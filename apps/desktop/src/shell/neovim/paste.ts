/**
 * A paste in DevHub's Neovim GUI, as Neovim's paste API takes it
 * (`nvim_paste`, `docs/neovim-editor.md`, "Paste").
 */

/** A paste longer than this is streamed to `nvim_paste` in phases. */
export const PASTE_CHUNK = 64 * 1024;

/**
 * A paste as `nvim_paste` takes it: one call (phase -1), or a stream of
 * `PASTE_CHUNK`-long chunks — 1 starts it, 2 continues, 3 ends it — that
 * Neovim pastes as one change and draws between. A chunk never ends inside
 * a CR LF (`crlf` is one break) or a surrogate pair.
 */
export function pastePhases(
  text: string,
  size = PASTE_CHUNK,
): [string, -1 | 1 | 2 | 3][] {
  if (text.length <= size) return [[text, -1]];
  const chunks: string[] = [];
  for (let at = 0; at < text.length; ) {
    let end = Math.min(at + size, text.length);
    const last = text.charCodeAt(end - 1);
    if (
      end < text.length &&
      (last === 0x0d || (last >= 0xd800 && last <= 0xdbff))
    )
      end += 1;
    chunks.push(text.slice(at, end));
    at = end;
  }
  return chunks.map((chunk, i) => [
    chunk,
    i === 0 ? 1 : i === chunks.length - 1 ? 3 : 2,
  ]);
}
