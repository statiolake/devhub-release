/**
 * Vim's 'formatoptions' (`:help fo-table`), one setting per behaviour
 * (`model/editorSettings.ts`, `docs/editor.md` "Formatting and joining"),
 * and `formatSettings`: every one of them, with `editor.text_width`,
 * `editor.join_spaces` and the language's comment leaders, as the rules
 * of `textFormat.ts` take them. Read by `J` `gJ` `:join`
 * (`actions/join.ts`, `ex/commands/lines.ts`), `gq` `gw`
 * (`operators/format.ts`), typing (`insert/wrap.ts`) and `o` `O`.
 */

import type { EditorSettingKey } from "../../../model/editorSettings";
import type { CommandContext } from "../context";
import { defineOption } from "../registry";
import { commentTokens, type FormatSettings } from "../textFormat";
import { expandtab, tabstop } from "./indent";
import { joinspaces, textwidth } from "./textwidth";

const flag = <K extends EditorSettingKey>(setting: K) =>
  defineOption({ setting });

export const autoWrapText = flag("editor.auto_wrap_text");
export const autoWrapComments = flag("editor.auto_wrap_comments");
export const commentLeaderOnEnter = flag("editor.comment_leader_on_enter");
export const commentLeaderOnOpen = flag("editor.comment_leader_on_open");
export const formatComments = flag("editor.format_comments");
export const formatNumberedLists = flag("editor.format_numbered_lists");
export const formatSecondLineIndent = flag("editor.format_second_line_indent");
export const trailingBlankContinuesParagraph = flag(
  "editor.trailing_blank_continues_paragraph",
);
export const autoWrapLongLines = flag("editor.auto_wrap_long_lines");
export const breakAtMultibyte = flag("editor.break_at_multibyte");
export const hangPunctuation = flag("editor.hang_punctuation");
export const breakAfterOneLetterWord = flag(
  "editor.break_after_one_letter_word",
);
export const breakAfterSingleSpacedPeriod = flag(
  "editor.break_after_single_spaced_period",
);
export const joinRemovesCommentLeader = flag(
  "editor.join_removes_comment_leader",
);
export const joinSpaceAtMultibyte = defineOption({
  setting: "editor.join_space_at_multibyte",
});

/** The settings in effect in the command's buffer, for `textFormat.ts`. */
export function formatSettings(
  ctx: Pick<CommandContext, "option" | "language">,
): FormatSettings {
  return {
    textWidth: ctx.option(textwidth),
    tabSize: ctx.option(tabstop),
    insertSpaces: ctx.option(expandtab),
    tokens: commentTokens(ctx.language),
    joinSpaces: ctx.option(joinspaces),
    joinMultibyte: ctx.option(joinSpaceAtMultibyte),
    joinRemovesLeader: ctx.option(joinRemovesCommentLeader),
    wrapText: ctx.option(autoWrapText),
    wrapComments: ctx.option(autoWrapComments),
    wrapLongLines: ctx.option(autoWrapLongLines),
    leaderOnEnter: ctx.option(commentLeaderOnEnter),
    leaderOnOpen: ctx.option(commentLeaderOnOpen),
    formatComments: ctx.option(formatComments),
    numberedLists: ctx.option(formatNumberedLists),
    secondLineIndent: ctx.option(formatSecondLineIndent),
    trailingBlank: ctx.option(trailingBlankContinuesParagraph),
    breaks: {
      multibyte: ctx.option(breakAtMultibyte),
      hang: ctx.option(hangPunctuation),
      afterOneLetter: ctx.option(breakAfterOneLetterWord),
      afterSingleSpacedPeriod: ctx.option(breakAfterSingleSpacedPeriod),
    },
  };
}
