/**
 * The page's pickers, opened from normal mode (drawn by
 * `page/picker/pickers.ts`; keys by platform: `docs/editor.md` "GUI keys the
 * editor owns"). `resume` is the last one again, as it was closed. Where there
 * are none (a command line, a page's code view) the command says so.
 */

import { uncoded } from "../../../model/vimErrors";
import type { ChangeContext } from "../context";
import type { PickerKind } from "../languageFeatures";
import { offMac, onMac } from "../entryKeys";
import { defineAction } from "../registry";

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
    apart: true,
    run(ctx: ChangeContext) {
      if (!ctx.pickers.open(kind))
        ctx.error(uncoded("ここではピッカーを開けません"));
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
  "最後のピッカーを開き直す",
  "Resume Last Picker",
);
