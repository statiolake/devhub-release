/**
 * The menu a right-click in a window opens (`docs/editor.md` "Mouse").
 *
 * A native menu, put up by main (`showContextMenu`), as the Sidebar's rows
 * and the conversations' links have: drawn by DevHub, above every view.
 * Each item is keys the engine already has — the menu is another way to
 * type them, never a second implementation — so what it does is what the
 * key does, and an item that could not work is shown greyed:
 *
 * - 切り取り, コピー, 貼り付け, すべて選択: the GUI acts' own keys
 *   (`<Cut>` `<Copy>` `<Paste>` `<SelectAll>`, `ACT_KEYS`), which every mode
 *   binds on every platform beside the platform's chords (`core/actions/gui.ts`),
 *   so the menu types no platform's key. Cutting and pasting are greyed in
 *   a read-only buffer.
 * - 定義へ移動 `<C-]>`, 参照を検索 `gr`, 名前の変更 `gR`, コードアクション
 *   `g.`: the language server's keys, greyed when no server of the
 *   buffer provides the feature. They are normal-mode keys, so visual mode
 *   is left first (`<Esc>`) and insert mode runs them as `CTRL-O` does.
 * - 診断を表示 `:diagnostic` (greyed without a server) and すべての診断を表示
 *   `:diagnostics`, as Neovim's right-click menu has them.
 *
 * The seam for an extension's entries (decision 26: a context menu is a
 * contribution point DevHub hosts) is `extra`: they would come after a
 * separator, each acting through a command. The manifest has no such
 * contribution yet, so the page passes none.
 */

import type { Feature } from "../core/languageFeatures";
import { ACT_KEYS } from "../core/keys";
import type { Key, Mode } from "../core/types";

/** What decides which items can be chosen. */
export interface EditMenuFacts {
  readonly mode: Mode;
  /** The buffer may be changed (not a read-only one). */
  readonly modifiable: boolean;
  /** A language server of the buffer provides `feature`. */
  readonly provides: (feature: Feature) => boolean;
}

export interface EditMenuItem {
  readonly id: string;
  readonly label: string;
  /** What choosing it types. */
  readonly keys: readonly Key[];
  readonly enabled: boolean;
  readonly separatorBefore?: true;
}

/** The keys that run a normal-mode command from `mode`. */
function fromNormal(mode: Mode, keys: readonly Key[]): readonly Key[] {
  if (mode === "insert" || mode === "replace") return ["<C-o>", ...keys];
  if (mode === "normal") return keys;
  return ["<Esc>", ...keys];
}

/** The items, in order. `extra`: an extension's, after a separator. */
export function editMenu(
  facts: EditMenuFacts,
  extra: readonly EditMenuItem[] = [],
): readonly EditMenuItem[] {
  const server = (
    id: string,
    label: string,
    feature: Feature,
    keys: readonly Key[],
  ): EditMenuItem => ({
    id,
    label,
    keys: fromNormal(facts.mode, keys),
    enabled: facts.provides(feature),
  });
  const items: EditMenuItem[] = [
    {
      id: "cut",
      label: "切り取り",
      keys: [ACT_KEYS.cut],
      enabled: facts.modifiable,
    },
    { id: "copy", label: "コピー", keys: [ACT_KEYS.copy], enabled: true },
    {
      id: "paste",
      label: "貼り付け",
      keys: [ACT_KEYS.paste],
      enabled: facts.modifiable,
    },
    {
      id: "selectAll",
      label: "すべて選択",
      keys: [ACT_KEYS.selectAll],
      enabled: true,
    },
    {
      ...server("definition", "定義へ移動", "definition", ["<C-]>"]),
      separatorBefore: true,
    },
    server("references", "参照を検索", "references", ["g", "r"]),
    {
      ...server("rename", "名前の変更", "rename", ["g", "R"]),
      enabled: facts.provides("rename") && facts.modifiable,
    },
    server("codeAction", "コードアクション", "codeAction", ["g", "."]),
    // Neovim's right-click menu's "Show Diagnostics" and "Show All Diagnostics".
    {
      ...server("diagnostics", "診断を表示", "diagnostics", [
        ":",
        ..."diagnostic",
        "<CR>",
      ]),
      separatorBefore: true,
    },
    {
      id: "allDiagnostics",
      label: "すべての診断を表示",
      keys: fromNormal(facts.mode, [":", ..."diagnostics", "<CR>"]),
      enabled: true,
    },
  ];
  return extra.length === 0
    ? items
    : [
        ...items,
        ...extra.map((item, i) =>
          i === 0 ? { ...item, separatorBefore: true as const } : item,
        ),
      ];
}
