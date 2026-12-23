/** `:[range]diffget`: the git changes the lines touch, put back (`actions/change.ts`). */

import { putBackIn } from "../../actions/change";
import { defineEx } from "../../registry";
import { exSpans } from "../dispatch";

export const diffget = defineEx({
  name: "diffget",
  title: "行にかかる Git の変更を元に戻す",
  english: "Put back the Git changes on the lines",
  abbreviation: "diffg",
  range: true,
  bar: true,
  args: "none",
  run(ctx, command) {
    putBackIn(ctx, exSpans(ctx, command, "."));
  },
});
