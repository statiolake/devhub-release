/**
 * The page places of the one key-binding table: `docs/keybindings.md`,
 * "Places", says what each is and holds.
 *
 * A key a page place leaves is the page's own (a list's keys, what a text field
 * types). So is Esc outside the picker and the dialog (a page of the board, the
 * find bar, a composer, a card): the way out is the same key everywhere and no
 * row, and `picker:cancel` is not its row: it is Ctrl-C too, which stops the
 * turn in a conversation and copies in a field.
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

export interface PageCommandIds {
  readonly files: FileTreeCommandId;
  readonly picker: PickerCommandId;
  readonly field: FieldCommandId;
  readonly screen: ScreenCommandId;
  readonly move: MoveCommandId;
  readonly popover: PopoverCommandId;
}

/**
 * `keys`: DevHub's defaults (`DefaultKeys`: alone, in the place on every
 * platform).
 */
export interface PageCommand<Id extends string = string> {
  readonly id: Id;
  readonly title: string;
  readonly keys: readonly DefaultKeys[];
}

export interface PagePlace<P extends PagePlaceName = PagePlaceName> {
  readonly place: P;
  readonly commands: readonly PageCommand<PageCommandIds[P]>[];
  /**
   * It is drawn in these: main's layer takes `global`'s and theirs before it,
   * so a binding of the person's is checked against them.
   */
  readonly regions: readonly KeyRegion[];
  /** Whether a binding may be a sequence of keys (the tree's `gy`). */
  readonly sequences: boolean;
  /** Else it types. */
  readonly optionIsMeta: boolean;
}

/** Command's on the Mac, Control's on Windows and Linux. */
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
 * Off the Mac Command's keys are Control's: the field has no Vim key on them.
 * `scope` alone is Alt's, for Control's I is Tab.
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
 * `copy` has a key off the Mac alone, the one every terminal there has:
 * Control-C is the program's, and on the Mac Command-C is the Edit menu's.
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

/** `reset`: back where it stands by itself. */
export const MOVE_COMMANDS: readonly PageCommand<MoveCommandId>[] = [
  { id: "up", title: "上へ動かす", keys: ["<M-Up>"] },
  { id: "down", title: "下へ動かす", keys: ["<M-Down>"] },
  { id: "left", title: "左へ動かす", keys: ["<M-Left>"] },
  { id: "right", title: "右へ動かす", keys: ["<M-Right>"] },
  { id: "reset", title: "元の位置に戻す", keys: ["<M-Home>"] },
];

/** As a browser's way back on the platform. */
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

export function pagePlace(place: PagePlaceName): PagePlace {
  const found = PAGE_PLACES.find((one) => one.place === place);
  if (found === undefined) throw new Error(`no page place ${place}`);
  return found;
}

/** Every page place but the tree. */
export function takesOneKey(place: string): boolean {
  return isPagePlace(place) && !pagePlace(place).sequences;
}

/**
 * Whether Option with a key is read as Meta in `place`, whatever it types:
 * where a page has keys and no text of its own. Everywhere else it types the
 * layout's third characters, and is a chord only with the arrows and their like
 * (`readKey`).
 */
export function optionIsMeta(place: string): boolean {
  return isPagePlace(place) && pagePlace(place).optionIsMeta;
}

/** `files:copy`, `picker:send`. */
export function pageCommandName(place: PagePlaceName, id: string): string {
  return `${place}:${id}`;
}

/** Undefined: it names none of its. */
export function boundPageCommandId<P extends PagePlaceName>(
  place: P,
  command: string,
): PageCommandIds[P] | undefined {
  return IDS[place].find((id) => pageCommandName(place, id) === command) as
    | PageCommandIds[P]
    | undefined;
}

export function pagePlaceOf(command: string): PagePlaceName | undefined {
  return PAGE_PLACE_NAMES.find(
    (place) => boundPageCommandId(place, command) !== undefined,
  );
}

export function pageCommandTitle(command: string): string | undefined {
  const place = pagePlaceOf(command);
  return place === undefined
    ? undefined
    : pagePlace(place).commands.find(
        (one) => pageCommandName(place, one.id) === command,
      )?.title;
}
