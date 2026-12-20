/**
 * The file tree's file operations (`docs/editor.md` "The file tree"): one
 * list of commands, `files:<id>`, that the tree's keys (the `files` page
 * place of the binding table, `model/pagePlaces.ts`) and its right-click
 * menu both run, so a key and a menu item are one command. And the one rule a
 * move or a copy follows, read by the page (what a drop may land on) and
 * by main (what it does), so the two cannot differ.
 */

import type { DefaultKeys } from "./keybindings.js";
import type { Platform } from "./keyNotation.js";

/**
 * A file tree command: its id, its words in the menu and on the command
 * line (`files:<id>`, with its English), and DevHub's default keys in
 * `files`.
 */
export interface FileTreeCommand {
  readonly id: FileTreeCommandId;
  readonly title: string;
  readonly english: string;
  /**
   * Its default keys (`DefaultKeys`): Vim notation alone is keys in the
   * `files` place on every platform; a row names its platforms with `on`.
   * None: the menu and the person's own binding only.
   */
  readonly keys: readonly DefaultKeys[];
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
  "revealInFinder",
  "openInTerminal",
  "setRoot",
] as const;
export type FileTreeCommandId = (typeof FILE_TREE_COMMAND_IDS)[number];

const OFF_MAC: readonly Platform[] = ["windows", "linux"];

/** A key of the Mac's alone in the tree (a chord of Command's). */
const mac = (keys: string): DefaultKeys => ({
  keys,
  in: ["files"],
  on: ["mac"],
});

/**
 * Every command, in the menu's order. The keys are nvim-tree's (`a` `r`
 * `d` `x` `c` `p` `gy` `Y`) on every platform, and the platform's file
 * managers': on the Mac Finder's and VS Code's Explorer's (⌘X ⌘C ⌘V,
 * ⌘D, ⌘⌫); on Windows and Linux the Delete key trashes, and Control's
 * letters stay the tree's (`<C-x>` `<C-v>` open in a split, `<C-c>`
 * cancels), so cut, copy, paste and duplicate are `x` `c` `p` and the menu. Rename is not Return, as
 * Finder's is: Return opens, as in nvim-tree and the tree since FT1; `r`
 * and `<F2>` (VS Code's) rename.
 */
export const FILE_TREE_COMMANDS: readonly FileTreeCommand[] = [
  { id: "newFile", title: "新しいファイル", english: "New File", keys: ["a"] },
  {
    id: "newFolder",
    title: "新しいフォルダ",
    english: "New Folder",
    keys: ["A"],
  },
  { id: "cut", title: "切り取り", english: "Cut", keys: [mac("<D-x>"), "x"] },
  { id: "copy", title: "コピー", english: "Copy", keys: [mac("<D-c>"), "c"] },
  {
    id: "paste",
    title: "貼り付け",
    english: "Paste",
    keys: [mac("<D-v>"), "p"],
  },
  {
    id: "duplicate",
    title: "複製",
    english: "Duplicate",
    keys: [mac("<D-d>")],
  },
  { id: "rename", title: "名前を変更", english: "Rename", keys: ["r", "<F2>"] },
  {
    id: "trash",
    title: "ゴミ箱に入れる",
    english: "Move to Trash",
    keys: ["d", mac("<D-BS>"), { keys: "<Del>", in: ["files"], on: OFF_MAC }],
  },
  { id: "copyPath", title: "パスをコピー", english: "Copy Path", keys: ["gy"] },
  {
    id: "copyRelativePath",
    title: "相対パスをコピー",
    english: "Copy Relative Path",
    keys: ["Y"],
  },
  {
    id: "revealInFinder",
    title: "Finder で表示",
    english: "Reveal in Finder",
    keys: [],
  },
  {
    id: "openInTerminal",
    title: "ターミナルで開く",
    english: "Open in Terminal",
    keys: [],
  },
  {
    id: "setRoot",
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
];

// ---- paths (POSIX: the Workspace's machine) ----------------------------------

export function parentOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at <= 0 ? "/" : path.slice(0, at);
}

export function baseName(path: string): string {
  return path === "/" ? "/" : path.slice(path.lastIndexOf("/") + 1);
}

export function joinPath(directory: string, name: string): string {
  return directory === "/" ? `/${name}` : `${directory}/${name}`;
}

/** Whether `path` is `directory` or under it. */
export function isWithin(path: string, directory: string): boolean {
  return (
    path === directory ||
    path.startsWith(directory === "/" ? "/" : `${directory}/`)
  );
}

/** A move or a copy: the tree's rows dragged (copied with Option), pasted, duplicated. */
export type TransferWay = "move" | "copy";

/** What a move or a copy of `from` into `folder` does, before its name is chosen. */
export type TransferPlan =
  | { readonly kind: "go" }
  /** A move into its own folder: nothing to do. */
  | { readonly kind: "stay" }
  /** Refused, and why (said to the person). */
  | { readonly kind: "refused"; readonly why: string };

/**
 * The rule for one path: a folder never goes into itself or under itself;
 * a move into the folder it is in does nothing. A name the folder has is
 * no refusal: the new one is `freeName`'s.
 */
export function transferPlan(
  from: string,
  folder: string,
  way: TransferWay,
): TransferPlan {
  if (way === "move" && parentOf(from) === folder) return { kind: "stay" };
  if (isWithin(folder, from))
    return {
      kind: "refused",
      why: `${baseName(from)} をそれ自身の中に${way === "move" ? "移動" : "コピー"}することはできません`,
    };
  return { kind: "go" };
}

/**
 * `name`, or, when `taken` says the folder has it, Finder's and VS Code's
 * next free one: `a.txt` → `a copy.txt` → `a copy 2.txt`, `src` →
 * `src copy`. The extension is the part after the last dot that is not
 * the first character (`.env` → `.env copy`). Nothing is ever overwritten.
 */
export async function freeName(
  name: string,
  taken: (name: string) => boolean | Promise<boolean>,
): Promise<string> {
  if (!(await taken(name))) return name;
  const dot = name.lastIndexOf(".");
  const [stem, extension] =
    dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 1; ; n++) {
    const next = `${stem} copy${n === 1 ? "" : ` ${String(n)}`}${extension}`;
    if (!(await taken(next))) return next;
  }
}
