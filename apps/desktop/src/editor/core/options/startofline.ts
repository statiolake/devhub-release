/**
 * `editor.start_of_line` (`:help 'startofline'`) for the line motions: `G`, `gg` and
 * `{N}G` go to the first non-blank of the line when it is on, and keep the
 * column (curswant) when it is off, which is DevHub's default.
 */

import { defineOption } from "../registry";

export const startofline = defineOption<boolean>({
  setting: "editor.start_of_line",
});
