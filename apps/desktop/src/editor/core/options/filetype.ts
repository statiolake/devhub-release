/**
 * 'filetype' (`:help 'filetype'`): the buffer's language, Monaco's language
 * id (`rust`, `plaintext`). `CommandContext.language` is its facts.
 *
 * In the page the value is the text model's own language (`OptionStore.bind`):
 * reading it reads the model's, and `:set ft=rust` calls `setModelLanguage`.
 * A name Monaco does not know is refused (Monaco would quietly take plain
 * text instead), an alias is taken for its language (`ft=sh` is `shell`),
 * and an empty value is plain text. Without a page (the tests) it is a plain
 * buffer option.
 */

import { defineOption } from "../registry";

export const filetype = defineOption<string>({
  name: "filetype",
  short: "ft",
  type: "string",
  default: "plaintext",
  scope: "buffer",
});
