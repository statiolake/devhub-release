import type { WrapKey } from "../../../model/editorSettings";
import type { CommandContext } from "../context";
import { defineOption } from "../registry";

export const whichwrap = defineOption({
  setting: "editor.which_wrap",
});

export function wraps(
  ctx: Pick<CommandContext, "option">,
  flag: WrapKey,
): boolean {
  return ctx.option(whichwrap).includes(flag);
}
