/**
 * The page places of the one key-binding table (`model/keybindings.ts`):
 * places a page of DevHub's looks keys up in itself, after main's layer
 * has taken `global`'s and its region's. Each holds its own commands only,
 * `<place>:<id>`, and runs them itself; DevHub's defaults are its
 * commands' keys, rows of the same shape as the person's.
 *
 * - `files`: the file tree with the keys (`fileTree/tree.ts`), before its
 *   own list keys (`j` `k` `l` …): its file operations
 *   (`FILE_TREE_COMMANDS`), key sequences too (`gy`).
 * - `picker`: the one picker (`shell/components/shell/Picker.tsx`), whose
 *   field edits as the command line's input does: moving, choosing, the
 *   other ways to choose, closing, sending the query on. One key each. A
 *   dialog (`Dialog.tsx`) closes by its `cancel`, and a conversation's list
 *   of settings (`SettingPicker.tsx`) makes a row the default by its
 *   `makeDefault`.
 * - `field`: a text field DevHub draws (a conversation's composer and
 *   every other field a GUI Agent sends from, a dialog's field of several
 *   lines, the Orchestrator's composers, a page host's, an extension
 *   page's composer): what it does besides typing (submitting, dictating),
 *   through `editor/page/personKeymap.ts` `placeCommandOf`. One key each.
 * - `screen`: a terminal's screen (`shell/terminal/control/keyboard.ts`):
 *   what DevHub does with a key before the program gets it. One key each.
 * - `move`: what has the keyboard and can be put elsewhere: a row of the
 *   Sidebar, a task among the board's, the Smart Buttons. One key each.
 * - `popover`: a popover that shows one thing after another
 *   (`GraphPopover.tsx`): the way back. One key each.
 *
 * A key a page place leaves is the page's own (a list's keys, what a text
 * field types). So is Esc outside the picker and the dialog (a page of the
 * board, the find bar, a composer, a card): the way out is the same key
 * everywhere and no row, and `picker:cancel` is not its row: it is Ctrl-C
 * too, which stops the turn in a conversation and copies in a field. A hint writes it by `displayKeys`, as every key.
 */

import { isOneOf } from "./oneOf.js";
import { OFF_MAC } from "./keyNotation.js";
import type { DefaultKeys, KeyRegion } from "./keybindings.js";
import {
  FILE_TREE_COMMAND_IDS,
  FILE_TREE_COMMANDS,
  type FileTreeCommandId,
} from "./fileTreeCommands.js";

export const PAGE_PLACE_NAMES = [
  "files",
  "picker",
  "field",
  "screen",
  "move",
  "popover",
] as const;
export type PagePlaceName = (typeof PAGE_PLACE_NAMES)[number];

export const PICKER_COMMAND_IDS = [
  "down",
  "up",
  "pageDown",
  "pageUp",
  "choose",
  "alternate",
  "split",
  "cancel",
  "send",
  "scope",
  "complete",
  "makeDefault",
] as const;
export type PickerCommandId = (typeof PICKER_COMMAND_IDS)[number];

export const FIELD_COMMAND_IDS = ["submit", "dictate"] as const;
export type FieldCommandId = (typeof FIELD_COMMAND_IDS)[number];

export const SCREEN_COMMAND_IDS = ["copy", "openLink"] as const;
export type ScreenCommandId = (typeof SCREEN_COMMAND_IDS)[number];

export const MOVE_COMMAND_IDS = [
  "up",
  "down",
  "left",
  "right",
  "reset",
] as const;
export type MoveCommandId = (typeof MOVE_COMMAND_IDS)[number];

export const POPOVER_COMMAND_IDS = ["back"] as const;
export type PopoverCommandId = (typeof POPOVER_COMMAND_IDS)[number];

/** Each page place's command ids. */
export interface PageCommandIds {
  readonly files: FileTreeCommandId;
  readonly picker: PickerCommandId;
  readonly field: FieldCommandId;
  readonly screen: ScreenCommandId;
  readonly move: MoveCommandId;
  readonly popover: PopoverCommandId;
}

/** A page place's command: its id, its words, and DevHub's default keys (`DefaultKeys`: alone, in the place on every platform). */
export interface PageCommand<Id extends string = string> {
  readonly id: Id;
  readonly title: string;
  readonly keys: readonly DefaultKeys[];
}

export interface PagePlace<P extends PagePlaceName = PagePlaceName> {
  readonly place: P;
  readonly commands: readonly PageCommand<PageCommandIds[P]>[];
  /**
   * The regions it is drawn in: main's layer takes `global`'s and theirs
   * before it, so a binding of the person's is checked against them.
   */
  readonly regions: readonly KeyRegion[];
  /** Whether a binding may be a sequence of keys (the tree's `gy`); otherwise one key. */
  readonly sequences: boolean;
  /** Whether Option with any key is a chord there (`optionIsMeta`), or types. */
  readonly optionIsMeta: boolean;
}

/** A key of the platform's own: Command's on the Mac, Control's on Windows and Linux. */
function platformKey(
  place: PagePlaceName,
  mac: string,
  pc: string,
): readonly DefaultKeys[] {
  return [
    { keys: mac, in: [place], on: ["mac"] },
    { keys: pc, in: [place], on: OFF_MAC },
  ];
}

/**
 * The one picker's keys (`Picker.tsx`): Down / Ctrl-N and Up / Ctrl-P move,
 * PageDown / PageUp a page, Return chooses, the platform's Return chord
 * chooses the other way the entry names (`alternate`) and with Shift the
 * second one (`split`), Escape or Ctrl-C cancels, the platform's L sends
 * the query on (where a caller has somewhere to send it). Off the Mac they
 * are Control's: the field has no Vim key on them. The platform's I takes the
 * next of the list's scopes (where it has some); off the Mac it is Alt's, for
 * Control's is Tab. Tab puts the row's own text in the field (where it has
 * some: a folder's path). Option-Return makes the row what new sessions start
 * with (where the list is of an Agent's settings).
 */
export const PICKER_COMMANDS: readonly PageCommand<PickerCommandId>[] = [
  { id: "down", title: "次の項目へ", keys: ["<Down>", "<C-n>"] },
  { id: "up", title: "前の項目へ", keys: ["<Up>", "<C-p>"] },
  { id: "pageDown", title: "1 ページ下へ", keys: ["<PageDown>"] },
  { id: "pageUp", title: "1 ページ上へ", keys: ["<PageUp>"] },
  { id: "choose", title: "選んで決定", keys: ["<CR>"] },
  {
    id: "alternate",
    title: "もう 1 つの開き方で決定",
    keys: platformKey("picker", "<D-CR>", "<C-CR>"),
  },
  {
    id: "split",
    title: "3 つ目の開き方で決定",
    keys: platformKey("picker", "<D-S-CR>", "<C-S-CR>"),
  },
  { id: "cancel", title: "閉じる", keys: ["<Esc>", "<C-c>"] },
  {
    id: "send",
    title: "入力した言葉を送る",
    keys: platformKey("picker", "<D-l>", "<C-l>"),
  },
  {
    id: "scope",
    title: "一覧の範囲を切り替える",
    keys: platformKey("picker", "<D-i>", "<M-i>"),
  },
  { id: "complete", title: "項目のパスを入力欄に入れる", keys: ["<Tab>"] },
  {
    id: "makeDefault",
    title: "選んだ設定を新しいセッションの既定にする",
    keys: ["<M-CR>"],
  },
];

/**
 * A DevHub-drawn text field's keys: the platform's Return chord submits
 * (sends, saves, answers), and its Shift-M starts and stops voice input
 * (where the field has a microphone).
 */
export const FIELD_COMMANDS: readonly PageCommand<FieldCommandId>[] = [
  {
    id: "submit",
    title: "送信、保存",
    keys: platformKey("field", "<D-CR>", "<C-CR>"),
  },
  {
    id: "dictate",
    title: "音声入力を開始、停止",
    keys: platformKey("field", "<D-S-m>", "<C-S-m>"),
  },
];

/**
 * A terminal's screen: `copy` is Control-Shift-C off the Mac, as in every
 * terminal there (Control-C is the program's; on the Mac Command-C is the
 * Edit menu's), and `openLink` the platform's Shift-O.
 */
export const SCREEN_COMMANDS: readonly PageCommand<ScreenCommandId>[] = [
  {
    id: "copy",
    title: "選んだ範囲をコピー",
    keys: [{ keys: "<C-S-c>", in: ["screen"], on: OFF_MAC }],
  },
  {
    id: "openLink",
    title: "カーソル位置のリンクを開く",
    keys: platformKey("screen", "<D-S-o>", "<C-S-o>"),
  },
];

/** Moving what has the keyboard, as a drag would; `reset`: back where it stands by itself. */
export const MOVE_COMMANDS: readonly PageCommand<MoveCommandId>[] = [
  { id: "up", title: "上へ動かす", keys: ["<M-Up>"] },
  { id: "down", title: "下へ動かす", keys: ["<M-Down>"] },
  { id: "left", title: "左へ動かす", keys: ["<M-Left>"] },
  { id: "right", title: "右へ動かす", keys: ["<M-Right>"] },
  { id: "reset", title: "元の位置に戻す", keys: ["<M-Home>"] },
];

/** A popover's way back, as a browser's on the platform. */
export const POPOVER_COMMANDS: readonly PageCommand<PopoverCommandId>[] = [
  {
    id: "back",
    title: "前の表示に戻る",
    keys: ["<M-Left>", { keys: "<D-[>", in: ["popover"], on: ["mac"] }],
  },
];

export const PAGE_PLACES: readonly PagePlace[] = [
  {
    place: "files",
    commands: FILE_TREE_COMMANDS,
    regions: ["editor"],
    sequences: true,
    optionIsMeta: false,
  },
  {
    place: "picker",
    commands: PICKER_COMMANDS,
    regions: ["shell", "modal", "editor", "agents"],
    sequences: false,
    optionIsMeta: true,
  },
  {
    place: "field",
    commands: FIELD_COMMANDS,
    regions: ["agents", "pageHost", "editor", "modal"],
    sequences: false,
    optionIsMeta: false,
  },
  {
    place: "screen",
    commands: SCREEN_COMMANDS,
    regions: ["terminal"],
    sequences: false,
    optionIsMeta: true,
  },
  {
    place: "move",
    commands: MOVE_COMMANDS,
    regions: ["sidebar", "agents"],
    sequences: false,
    optionIsMeta: true,
  },
  {
    place: "popover",
    commands: POPOVER_COMMANDS,
    regions: ["agents"],
    sequences: false,
    optionIsMeta: true,
  },
];

const IDS: { readonly [P in PagePlaceName]: readonly string[] } = {
  files: FILE_TREE_COMMAND_IDS,
  picker: PICKER_COMMAND_IDS,
  field: FIELD_COMMAND_IDS,
  screen: SCREEN_COMMAND_IDS,
  move: MOVE_COMMAND_IDS,
  popover: POPOVER_COMMAND_IDS,
};

export function isPagePlace(place: string): place is PagePlaceName {
  return isOneOf(PAGE_PLACE_NAMES, place);
}

/** The page place a place name is, with its definition. */
export function pagePlace(place: PagePlaceName): PagePlace {
  const found = PAGE_PLACES.find((one) => one.place === place);
  if (found === undefined) throw new Error(`no page place ${place}`);
  return found;
}

/** Whether a binding in `place` is one key: every page place but the tree. */
export function takesOneKey(place: string): boolean {
  return isPagePlace(place) && !pagePlace(place).sequences;
}

/**
 * Whether Option with a key is read as Meta in `place`, whatever it types:
 * where a page has keys and no text of its own. Everywhere else (main's
 * layer, the Editor, a field) it types the layout's third characters, and is
 * a chord only with the arrows and their like (`readKey`).
 */
export function optionIsMeta(place: string): boolean {
  return isPagePlace(place) && pagePlace(place).optionIsMeta;
}

/** The binding's name of a page place's command: `files:copy`, `picker:send`. */
export function pageCommandName(place: PagePlaceName, id: string): string {
  return `${place}:${id}`;
}

/** The command of `place` a binding names, or undefined for none of its. */
export function boundPageCommandId<P extends PagePlaceName>(
  place: P,
  command: string,
): PageCommandIds[P] | undefined {
  return IDS[place].find((id) => pageCommandName(place, id) === command) as
    | PageCommandIds[P]
    | undefined;
}

/** The page place whose command a binding names, or undefined. */
export function pagePlaceOf(command: string): PagePlaceName | undefined {
  return PAGE_PLACE_NAMES.find(
    (place) => boundPageCommandId(place, command) !== undefined,
  );
}

/** What a page place's command (`files:rename`) does, in the person's words. */
export function pageCommandTitle(command: string): string | undefined {
  const place = pagePlaceOf(command);
  return place === undefined
    ? undefined
    : pagePlace(place).commands.find(
        (one) => pageCommandName(place, one.id) === command,
      )?.title;
}
