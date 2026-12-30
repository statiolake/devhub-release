/**
 * `"split"` draws what `"nosplit"` does (`:help 'inccommand'`): there is no
 * preview window, as the buffer is not changed while typing.
 */

import { defineOption } from "../registry";

export const inccommand = defineOption({
  setting: "editor.incremental_command",
});
