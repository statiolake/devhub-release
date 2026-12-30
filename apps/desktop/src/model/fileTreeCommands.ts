/**
 * The file tree's file operations (`docs/editor.md`, "The file tree"): one list
 * of commands, `files:<id>`, that the tree's keys (the `files` page place of
 * the binding table, `model/pagePlaces.ts`) and its right-click menu both run.
 * And the one rule a move or a copy follows, read by the page (what a drop may
 * land on) and by main (what it does), so the two cannot differ.
 */

import { CLIPBOARD_WORDS } from "./clipboardWords.js";
import { fileManager } from "./machineName.js";
import type { DefaultKeys } from "./keybindings.js";
import type { PageCommand } from "./pagePlaces.js";
import { OFF_MAC, hostPlatform } from "./keyNotation.js";
import { isWithin } from "./pathWithin.js";
import { baseName, parentPath } from "./pathNames.js";

export const COPY_PATH = "パスをコピー";

/**
 * Its words are the menu's and the command line's (`files:<id>`, with its
 * English). No default key: the menu and the person's own binding only.
 */
export interface FileTreeCommand extends PageCommand<FileTreeCommandId> {
  /** Its group in the menu, a line between two. */
  readonly group: number;
  readonly english: string;
}

export const FILE_TREE_COMMAND_IDS = [
  "newFile",
  "newFolder",
  "cut",
  "copy",
  "paste",
  "duplicate",
  "rename",
  "trash",
  "copyPath",
  "copyRelativePath",
  "setRoot",
  "revealInFinder",
  "openInTerminal",
] as const;
export type FileTreeCommandId = (typeof FILE_TREE_COMMAND_IDS)[number];

/** A key of the Mac's alone (a chord of Command's). */
const mac = (keys: string): DefaultKeys => ({
  keys,
  in: ["files"],
  on: ["mac"],
});

/** Said on the menu and on the dialog that asks the name. */
export const NEW_FILE = "新しいファイル";
export const NEW_FOLDER = "新しいフォルダ";

export const TRASH = { title: "ゴミ箱に入れる", english: "Move to Trash" };

/** In the menu's order. Which keys, and why: `docs/editor.md`, "The file tree". */
export const FILE_TREE_COMMANDS: readonly FileTreeCommand[] = [
  {
    id: "newFile",
    group: 1,
    title: NEW_FILE,
    english: "New File",
    keys: ["a"],
  },
  {
    id: "newFolder",
    group: 1,
    title: NEW_FOLDER,
    english: "New Folder",
    keys: ["A"],
  },
  {
    id: "cut",
    group: 2,
    title: CLIPBOARD_WORDS.cut,
    english: "Cut",
    keys: [mac("<D-x>"), "x"],
  },
  {
    id: "copy",
    group: 2,
    title: CLIPBOARD_WORDS.copy,
    english: "Copy",
    keys: [mac("<D-c>"), "c"],
  },
  {
    id: "paste",
    group: 2,
    title: CLIPBOARD_WORDS.paste,
    english: "Paste",
    keys: [mac("<D-v>"), "p"],
  },
  {
    id: "duplicate",
    group: 2,
    title: "複製",
    english: "Duplicate",
    keys: [mac("<D-d>")],
  },
  {
    id: "rename",
    group: 3,
    title: "名前を変更",
    english: "Rename",
    keys: ["r", "<F2>"],
  },
  {
    id: "trash",
    group: 3,
    ...TRASH,
    keys: ["d", mac("<D-BS>"), { keys: "<Del>", in: ["files"], on: OFF_MAC }],
  },
  {
    id: "copyPath",
    group: 4,
    title: COPY_PATH,
    english: "Copy Path",
    keys: ["gy"],
  },
  {
    id: "copyRelativePath",
    group: 4,
    title: "相対パスをコピー",
    english: "Copy Relative Path",
    keys: ["Y"],
  },
  {
    id: "setRoot",
    group: 5,
    title: "ルートにする",
    english: "Set as Root",
    // nvim-tree's `;` (DevHub's `+` too), and the platform's chord on Return.
    keys: [
      ";",
      "+",
      { keys: "<D-CR>", in: ["files"], on: ["mac"] },
      { keys: "<C-CR>", in: ["files"], on: OFF_MAC },
    ],
  },
  {
    id: "revealInFinder",
    group: 5,
    title: fileManager("で表示"),
    english:
      hostPlatform() === "mac" ? "Reveal in Finder" : "Reveal in File Manager",
    keys: [],
  },
  {
    id: "openInTerminal",
    group: 5,
    title: "ターミナルで開く",
    english: "Open in Terminal",
    keys: [],
  },
];

/** The tree's rows dragged (copied with Option), pasted, duplicated. */
export type TransferWay = "move" | "copy";

/** What is decided of a move or a copy before its name is chosen. */
export type TransferPlan =
  | { readonly kind: "go" }
  | { readonly kind: "stay" }
  | { readonly kind: "refused"; readonly reason: string };

/**
 * A name the folder has is no refusal: the copy or the moved one gets a free
 * one (`treeActs.ts`).
 */
export function transferPlan(
  from: string,
  folder: string,
  way: TransferWay,
): TransferPlan {
  if (way === "move" && parentPath(from) === folder) return { kind: "stay" };
  if (isWithin(folder, from))
    return { kind: "refused", reason: intoItself(from, way) };
  return { kind: "go" };
}

export const TRANSFER_WORDS: Readonly<Record<TransferWay, string>> = {
  move: "移動",
  copy: CLIPBOARD_WORDS.copy,
};

export function intoItself(from: string, way: TransferWay): string {
  return `${baseName(from)} をそれ自身の中に${TRANSFER_WORDS[way]}することはできません`;
}
