/**
 * The file tree's file operations (`docs/editor.md` "The file tree"): one
 * list of commands, `files:<id>`, that the tree's keys (the `files` place
 * of the binding table, `model/keybindings.ts`) and its right-click menu
 * both run, so a key and a menu item are one command. And the one rule a
 * move or a copy follows, read by the page (what a drop may land on) and
 * by main (what it does), so the two cannot differ.
 */

/** A file tree command: its id, its words in the menu, and DevHub's default keys in `files`. */
export interface FileTreeCommand {
  readonly id: FileTreeCommandId;
  readonly title: string;
  /** Vim notation, in the `files` place; none: the menu and the person's own binding only. */
  readonly keys: readonly string[];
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
] as const;
export type FileTreeCommandId = (typeof FILE_TREE_COMMAND_IDS)[number];

/**
 * Every command, in the menu's order. The keys are the Mac's file
 * managers' (Finder, VS Code's Explorer: ⌘C ⌘X ⌘V, ⌘D, ⌘⌫) and
 * nvim-tree's (`a` `r` `d` `x` `c` `p` `gy` `Y`). Rename is not Return, as
 * Finder's is: Return opens, as in nvim-tree and the tree since FT1; `r`
 * and `<F2>` (VS Code's) rename.
 */
export const FILE_TREE_COMMANDS: readonly FileTreeCommand[] = [
  { id: "newFile", title: "新しいファイル", keys: ["a"] },
  { id: "newFolder", title: "新しいフォルダ", keys: ["A"] },
  { id: "cut", title: "切り取り", keys: ["<D-x>", "x"] },
  { id: "copy", title: "コピー", keys: ["<D-c>", "c"] },
  { id: "paste", title: "貼り付け", keys: ["<D-v>", "p"] },
  { id: "duplicate", title: "複製", keys: ["<D-d>"] },
  { id: "rename", title: "名前を変更", keys: ["r", "<F2>"] },
  { id: "trash", title: "ゴミ箱に入れる", keys: ["d", "<D-BS>"] },
  { id: "copyPath", title: "パスをコピー", keys: ["gy"] },
  { id: "copyRelativePath", title: "相対パスをコピー", keys: ["Y"] },
  { id: "revealInFinder", title: "Finder で表示", keys: [] },
  { id: "openInTerminal", title: "ターミナルで開く", keys: [] },
];

const PREFIX = "files:";

/** The binding's name of a file tree command: `files:copy`. */
export function fileTreeCommandName(id: FileTreeCommandId): string {
  return `${PREFIX}${id}`;
}

/** The file tree command a binding names, or undefined for none. */
export function fileTreeCommandOf(
  command: string,
): FileTreeCommandId | undefined {
  if (!command.startsWith(PREFIX)) return undefined;
  const id = command.slice(PREFIX.length);
  return (FILE_TREE_COMMAND_IDS as readonly string[]).includes(id)
    ? (id as FileTreeCommandId)
    : undefined;
}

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
