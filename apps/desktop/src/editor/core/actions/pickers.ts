/**
 * The page's pickers, opened from normal mode (`docs/editor.md` "Pickers";
 * `page/picker/pickers.ts` draws them): files, live grep, the buffers, and
 * the last picker again, as it was closed. With no pickers (a command
 * line, a page's code view) the command says so.
 *
 * **Keys by platform.** On the Mac each is Command's: `<D-e>` `<D-f>`
 * `<D-t>` `<D-s>` (normal mode's `<D-f>` and `<D-s>` are these; visual
 * mode's search and write). On Windows and Linux every Control letter of
 * these is Vim's in normal mode (`CTRL-E` `CTRL-F` `CTRL-T` scroll and pop
 * a tag, `<C-s>` writes there, `<C-p>` is the previous diagnostic), so they
 * are Control and Shift, as a terminal's own keys are beside its
 * program's: `<C-S-e>` `<C-S-f>` (VS Code's find in files) `<C-S-t>`
 * `<C-S-s>`.
 */

import type { ChangeContext } from "../context";
import type { PickerKind } from "../languageFeatures";
import { defineAction, offMac, onMac } from "../registry";

const opener = (
  id: string,
  kind: PickerKind,
  mac: string,
  pc: string,
  title: string,
  english: string,
) =>
  defineAction({
    id,
    title,
    english,
    keys: [onMac(mac), offMac(pc)],
    run(ctx: ChangeContext) {
      if (!ctx.pickers.open(kind)) ctx.error("E: ここではピッカーを開けません");
    },
  });

export const pickFiles = opener(
  "pickFiles",
  "files",
  "<D-e>",
  "<C-S-e>",
  "ファイルを探して開く",
  "Find File",
);
export const pickGrep = opener(
  "pickGrep",
  "grep",
  "<D-f>",
  "<C-S-f>",
  "ファイルの中身を検索",
  "Search in Files",
);
export const pickBuffers = opener(
  "pickBuffers",
  "buffers",
  "<D-t>",
  "<C-S-t>",
  "バッファを選ぶ",
  "Choose Buffer",
);
export const pickResume = opener(
  "pickResume",
  "resume",
  "<D-s>",
  "<C-S-s>",
  "前回のピッカーを開き直す",
  "Resume Last Picker",
);
