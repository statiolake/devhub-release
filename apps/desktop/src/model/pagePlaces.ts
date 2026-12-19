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
 *   other ways to choose, closing, sending the query on. One key each.
 * - `field`: a text field DevHub draws (a conversation's composer and
 *   every other field a GUI Agent sends from, a dialog's field of several
 *   lines, the Orchestrator's composers, a page host's, an extension
 *   page's composer): what it does besides typing, through
 *   `editor/page/personKeymap.ts` `submitsField`. One key each.
 *
 * A key a page place leaves is the page's own (a list's keys, what a text
 * field types).
 */

import type { DefaultKeys, Region } from "./keybindings.js";
import {
  FILE_TREE_COMMAND_IDS,
  FILE_TREE_COMMANDS,
  type FileTreeCommandId,
} from "./fileTreeCommands.js";
import type { Platform } from "./keyNotation.js";

export const PAGE_PLACE_NAMES = ["files", "picker", "field"] as const;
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
] as const;
export type PickerCommandId = (typeof PICKER_COMMAND_IDS)[number];

export const FIELD_COMMAND_IDS = ["submit"] as const;
export type FieldCommandId = (typeof FIELD_COMMAND_IDS)[number];

/** Each page place's command ids. */
interface PageCommandIds {
  readonly files: FileTreeCommandId;
  readonly picker: PickerCommandId;
  readonly field: FieldCommandId;
}

/** A page place's command: its id, and DevHub's default keys (`DefaultKeys`: alone, in the place on every platform). */
export interface PageCommand<Id extends string = string> {
  readonly id: Id;
  readonly keys: readonly DefaultKeys[];
}

export interface PagePlace<P extends PagePlaceName = PagePlaceName> {
  readonly place: P;
  readonly commands: readonly PageCommand<PageCommandIds[P]>[];
  /**
   * The regions it is drawn in: main's layer takes `global`'s and theirs
   * before it, so a binding of the person's is checked against them.
   */
  readonly regions: readonly Region[];
  /** Whether a binding may be a sequence of keys (the tree's `gy`); otherwise one key. */
  readonly sequences: boolean;
}

const OFF_MAC: readonly Platform[] = ["windows", "linux"];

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
 * are Control's: the field has no Vim key on them.
 */
export const PICKER_COMMANDS: readonly PageCommand<PickerCommandId>[] = [
  { id: "down", keys: ["<Down>", "<C-n>"] },
  { id: "up", keys: ["<Up>", "<C-p>"] },
  { id: "pageDown", keys: ["<PageDown>"] },
  { id: "pageUp", keys: ["<PageUp>"] },
  { id: "choose", keys: ["<CR>"] },
  { id: "alternate", keys: platformKey("picker", "<D-CR>", "<C-CR>") },
  { id: "split", keys: platformKey("picker", "<D-S-CR>", "<C-S-CR>") },
  { id: "cancel", keys: ["<Esc>", "<C-c>"] },
  { id: "send", keys: platformKey("picker", "<D-l>", "<C-l>") },
];

/** A DevHub-drawn text field's keys: the platform's Return chord submits (sends, saves, answers). */
export const FIELD_COMMANDS: readonly PageCommand<FieldCommandId>[] = [
  { id: "submit", keys: platformKey("field", "<D-CR>", "<C-CR>") },
];

export const PAGE_PLACES: readonly PagePlace[] = [
  {
    place: "files",
    commands: FILE_TREE_COMMANDS,
    regions: ["editor"],
    sequences: true,
  },
  {
    place: "picker",
    commands: PICKER_COMMANDS,
    regions: ["shell", "modal", "editor"],
    sequences: false,
  },
  {
    place: "field",
    commands: FIELD_COMMANDS,
    regions: ["conversations", "agents", "pageHost", "editor", "modal"],
    sequences: false,
  },
];

const IDS: { readonly [P in PagePlaceName]: readonly string[] } = {
  files: FILE_TREE_COMMAND_IDS,
  picker: PICKER_COMMAND_IDS,
  field: FIELD_COMMAND_IDS,
};

export function isPagePlace(place: string): place is PagePlaceName {
  return (PAGE_PLACE_NAMES as readonly string[]).includes(place);
}

/** The page place a place name is, with its definition. */
export function pagePlace(place: PagePlaceName): PagePlace {
  const found = PAGE_PLACES.find((one) => one.place === place);
  if (found === undefined) throw new Error(`no page place ${place}`);
  return found;
}

/** The binding's name of a page place's command: `files:copy`, `picker:send`. */
export function pageCommandName(place: PagePlaceName, id: string): string {
  return `${place}:${id}`;
}

/** The command of `place` a binding names, or undefined for none of its. */
export function pageCommandId<P extends PagePlaceName>(
  place: P,
  command: string,
): PageCommandIds[P] | undefined {
  const prefix = `${place}:`;
  if (!command.startsWith(prefix)) return undefined;
  const id = command.slice(prefix.length);
  return IDS[place].includes(id) ? (id as PageCommandIds[P]) : undefined;
}

/** The page place whose command a binding names, or undefined. */
export function pagePlaceOf(command: string): PagePlaceName | undefined {
  return PAGE_PLACE_NAMES.find(
    (place) => pageCommandId(place, command) !== undefined,
  );
}
