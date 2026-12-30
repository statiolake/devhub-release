import { FORMAT_WIDTH } from "../../../model/editorSettings";
import { defineOption } from "../registry";

export const textwidth = defineOption({
  setting: "editor.text_width",
});

/** For a command that needs a width. */
export function widthOf(textWidth: number): number {
  return textWidth || FORMAT_WIDTH;
}

export const joinspaces = defineOption({
  setting: "editor.join_spaces",
});
