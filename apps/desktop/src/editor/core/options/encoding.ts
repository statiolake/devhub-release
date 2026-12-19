/**
 * `editor.encoding` and `editor.fallback_encoding` (`docs/editor.md`
 * "Encodings"): what a file's bytes are read and written in.
 *
 * - `editor.encoding` is the encoding the file was read in. In the page it
 *   is the file's (`FileState.encoding`, `OptionStore.bind`), and
 *   `:set editor.encoding shift_jis` changes how it is next written, as
 *   Vim's 'fileencoding' does. Without a page (the tests) it is a plain
 *   buffer option.
 * - `editor.fallback_encoding` is which of Shift_JIS and EUC-JP a file is
 *   opened in when it reads as both.
 */

import { defineOption } from "../registry";

export const encoding = defineOption<string>({
  setting: "editor.encoding",
});

export const fallbackencoding = defineOption<string>({
  setting: "editor.fallback_encoding",
});
