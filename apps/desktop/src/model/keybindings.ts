/**
 * The key-binding table (`docs/keybindings.md`): what every key DevHub
 * interprets does, in one table, for the Editor and everywhere else.
 *
 * **One rule.** A binding is keys in a place → a command, with arguments,
 * on every platform or on those its `on` names (`PLATFORMS`). DevHub's
 * defaults and the person's `[[keybindings]]` (settings.toml) are one table
 * of the same rows: on the platform it runs on, the person's binding on the
 * same keys in the same place replaces the default, `command = ""` removes
 * it. A key is looked up at
 * each layer it passes, outermost first: main's key layer, in front of
 * every web contents, takes the `global` bindings and the focused region's
 * (`main/shell/keyboard.ts`); the Editor's engine takes its modes'
 * (`editor/core/registry.ts`). A key no binding claims is the focused
 * thing's own: what a text field types, a terminal's program (and its
 * tmux), a web page, an extension's page or frame, and a key an input
 * method composes (which never reaches DevHub's layer as a key).
 *
 * **Keys** are Vim notation (`model/vimKeys.ts`), a sequence: `<D-q>N`,
 * `<D-b>`, `gd`, `<C-w>n`, `<Space>ff`.
 *
 * **Places** (`in`): `global`; the window's regions (`KEY_REGIONS`, where the
 * keyboard is: `main/shell/keySurface.ts`); the Editor's modes
 * (`EDITOR_MODES`); the page places (`model/pagePlaces.ts`), which a page
 * looks up itself: `files` (the file tree with the keys), `picker` (the
 * one picker), `field` (a text field DevHub draws), `screen` (a terminal's
 * screen), `move` (what can be moved), `popover`.
 *
 * **Commands** are names in one registry, by their shape:
 *
 * - DevHub's (`model/commands.ts`: `show_terminal`, `show_page:o/r`, …);
 * - an extension's `ext:<owner/repo>:<id>`, and the person's own
 *   `user:<id>` (`<config>/commands.ts`, `main/extensions/userCommands.ts`):
 *   both run by the extension broker, wherever they are bound;
 * - a page place's, `<place>:<id>` (`files:copy`, `picker:send`,
 *   `field:submit`: `model/pagePlaces.ts`), bound in that place only and
 *   run by the page;
 * - the Editor's entries, `<kind>:<id>` (`motion:wordForward`,
 *   `operator:delete`, `action:diagnosticFloat`, `textObject:…`,
 *   `insert:…`, `alias:…`), and `keys` (its one argument typed as keys,
 *   not through the person's own bindings: Vim's `noremap`; a
 *   `<Cmd>{command} {args}<CR>` in it runs that command). The Editor's are
 *   bound in its modes only: they are its grammar.
 *
 * **Conflicts.** Keys are taken by the first layer that binds them, so in
 * any one place a key sequence may not be a prefix of another, nor equal
 * one, counting `global` with every place. What breaks that, an unknown
 * place, key or command, is reported: what main can tell when the file is
 * read refuses the file (`checkKeybindings`, the config's own rule); what
 * only the Editor or an extension knows (its entries' ids, its commands)
 * is said by it when it finds it.
 */

import { REVIEW_EXTENSION } from "./reviewExtension.js";
import { sameList } from "./sameList.js";
import { isOneOf } from "./oneOf.js";
import { FILES_NAME, PREVIEW_NAME } from "./editorSession.js";
import { sequenceId, typedOf } from "./keySequence.js";
import { failureText } from "./failure.js";
import { joined } from "./japaneseSpacing.js";
import {
  isPaneCommandName,
  PANE_DEFAULT_KEYS,
  readPaneArgs,
} from "./paneCommands.js";
import {
  COMMANDS,
  ID_IN_COMMAND,
  REPOSITORY_IN_COMMAND,
  isBoundCommandId,
} from "./commands.js";
import {
  PAGE_PLACE_NAMES,
  PAGE_PLACES,
  isPagePlace,
  pageCommandName,
  pagePlaceOf,
  type PagePlaceName,
  takesOneKey,
} from "./pagePlaces.js";
import { parseKeys, printKeys, type Key } from "./vimKeys.js";
import {
  displayKeys,
  formatKeys,
  hostKeyPlatform,
  PLATFORMS,
  type KeyPlatform,
  type Platform,
  withKeys,
} from "./keyNotation.js";
import { Refusal } from "./refusal.js";
import { noSuchCommand } from "./noSuchCommand.js";
import { spelled, type TomlPath } from "./tomlPath.js";

/** Why two bindings of one table cannot both be reached. */
export const ONE_BEGINS_OTHER = "一方のキーがもう一方の始まり";
/** How a binding is taken away. */
export const UNBIND_IT = 'command = "" で消してください';

/**
 * Where the keyboard can be, beside `global`: the window's regions
 * (`main/shell/keySurface.ts`), and a browser tab's page.
 */
export const KEY_REGIONS = [
  /** The title bar, or nothing in particular: the document's own ground. */
  "shell",
  "sidebar",
  /** Where Agents are worked with: a conversation, a group's chat, the Orchestrator's board (`KEY_PLACE`). */
  "agents",
  /** A terminal of DevHub's own: a Workspace's, an Agent's. */
  "terminal",
  /** A page host's own chrome: its strip, its browser's toolbar. */
  "pageHost",
  /** A browser tab's page, its own web contents (`keySurface.ts` `keyPlaceOf`). */
  "browser",
  /** A Workspace's Editor: main's layer, before its engine's modes. */
  "editor",
  /**
   * An Editor whose current window is a Markdown preview: its rows first,
   * then `editor`'s (`bindingPlaces`).
   */
  "preview",
  /** A modal standing over everything. */
  "modal",
] as const;
export type KeyRegion = (typeof KEY_REGIONS)[number];

/**
 * The places a key typed in `region` is looked up in at main's layer, in
 * order (none: a page that is not the window's document).
 */
export function bindingPlaces(
  region: KeyRegion | undefined,
): readonly BindingPlace[] {
  if (region === undefined) return ["global"];
  // A preview is a window of the Editor's: the Editor's keys are its too.
  return region === "preview"
    ? ["global", "preview", "editor"]
    : ["global", region];
}

/**
 * The Editor's modes, as places (`operator`: an operator waits for its
 * target; `completion`: insert mode while the completion menu shows, looked
 * up before `insert`, so a key bound there is the menu's and the same key
 * in `insert` is what it does without the menu).
 */
export const EDITOR_MODES = [
  "normal",
  "visual",
  "operator",
  "insert",
  "completion",
  "replace",
] as const;
export type EditorMode = (typeof EDITOR_MODES)[number];

export type BindingPlace = "global" | KeyRegion | EditorMode | PagePlaceName;

/** Every place there is, the one that is everywhere first. */
const ALL_PLACES: readonly BindingPlace[] = [
  "global",
  ...KEY_REGIONS,
  ...PAGE_PLACE_NAMES,
  ...EDITOR_MODES,
];
const PLACES: ReadonlySet<string> = new Set<string>(ALL_PLACES);

/** Each place of the table, as the person knows it. */
export const PLACE_NAMES: Readonly<Record<BindingPlace, string>> = {
  global: "どこでも",
  shell: "タイトルバー",
  sidebar: "サイドバー",
  agents: "エージェント、グループ、ボード",
  terminal: "ターミナル",
  pageHost: "ペーンの見出しとツールバー",
  browser: "ブラウザ",
  editor: "エディタ",
  preview: PREVIEW_NAME,
  modal: "ダイアログ",
  files: FILES_NAME,
  picker: "ピッカー、ダイアログ",
  field: "入力欄",
  screen: "ターミナルの画面",
  move: "動かせるもの",
  popover: "ポップオーバー",
  normal: "エディタのノーマルモード",
  visual: "エディタのビジュアルモード",
  operator: "エディタのオペレータの対象待ち",
  insert: "エディタの挿入モード",
  completion: "エディタの補完メニュー",
  replace: "エディタの置換モード",
};

/** A place as a problem says it: as the file writes it, and its name. */
const placeSaid = (place: BindingPlace) => `${place}（${PLACE_NAMES[place]}）`;

const placesSaid = (places: readonly BindingPlace[]) =>
  places.map(placeSaid).join("、");

export function isEditorMode(place: BindingPlace): place is EditorMode {
  return isOneOf(EDITOR_MODES, place);
}

/**
 * A command with its arguments: what a key runs. A binding whose command is `""` removes what is
 * bound on its keys in its places.
 */
export interface Line {
  readonly command: string;
  readonly args: readonly string[];
}

/** Whether a row or a binding takes its keys away (`UNBIND_IT`). */
export const unbinds = (line: Pick<Line, "command">): boolean =>
  line.command === "";

/**
 * One row of the table: a `[[keybindings]]` entry as the file writes it,
 * and every default DevHub ships (`defaultRows`), in the same shape.
 */
export interface KeybindingSpec extends Line {
  readonly keys: string;
  readonly in: readonly string[];
  /** The platforms it is for (`PLATFORMS`); none: every one. */
  readonly on?: readonly string[];
}

/** One binding, read: in one place. */
export interface Binding extends Line {
  readonly keys: readonly Key[];
  readonly place: BindingPlace;
  /** Its row's platforms (`KeybindingSpec.on`); none: every one. */
  readonly on?: readonly Platform[];
  readonly source: BindingSource;
}

/** Where a binding was written: DevHub's own table, or the person's row there. */
export type BindingSource = "default" | readonly ["keybindings", number];

/** One of the person's bindings in the Editor's modes. */
export type EditorBinding = Binding & { readonly place: EditorMode };

/** Whose a command is, by its id's shape. */
export type CommandOwner =
  /** DevHub's own, run by main. */
  | "devhub"
  /** An extension's, or the person's: run by the broker. */
  | "extension"
  /** The Editor's: its grammar, bound in its modes. */
  | "editor"
  /** A page place's (`<place>:<id>`), bound in that place (`pagePlaces.ts`). */
  | "page";

const EXTENSION_COMMAND = new RegExp(
  `^ext:(${REPOSITORY_IN_COMMAND}):(${ID_IN_COMMAND})$`,
);
const USER_COMMAND = new RegExp(`^user:(${ID_IN_COMMAND})$`);
/** The Editor registry's kinds a binding may name. */
export const EDITOR_COMMAND_KINDS = [
  "motion",
  "textObject",
  "operator",
  "action",
  "insert",
  "alias",
] as const;
export type EditorCommandKind = (typeof EDITOR_COMMAND_KINDS)[number];
const EDITOR_COMMAND = new RegExp(
  `^(${EDITOR_COMMAND_KINDS.join("|")}):([A-Za-z0-9_]+)$`,
);
/** `keys`: its argument typed as keys (Vim's `noremap`). */
export const KEYS_COMMAND = "keys";

/** An extension's command (`ext:o/r:id`) or the person's (`user:id`), as the broker runs it. */
export interface ExtensionCommand {
  /** `owner/repo`, or `USER_COMMANDS_REPOSITORY` for the person's own. */
  readonly repository: string;
  readonly id: string;
}

/**
 * The repository key of the person's own commands (`user:<id>`) in the
 * broker: no GitHub repository can be named so (an owner has no `_`).
 */
export const USER_COMMANDS_REPOSITORY = "_user/commands";

/** The file of the person's own commands, in the config directory. */
export const USER_COMMANDS_FILE = "commands.ts";

export function extensionCommandOf(
  command: string,
): ExtensionCommand | undefined {
  const ext = EXTENSION_COMMAND.exec(command);
  if (ext !== null) return { repository: ext[1], id: ext[2] };
  const user = USER_COMMAND.exec(command);
  if (user !== null)
    return { repository: USER_COMMANDS_REPOSITORY, id: user[1] };
  return undefined;
}

/** The binding's id of an extension's command. */
export function extensionCommandId(repository: string, id: string): string {
  return repository === USER_COMMANDS_REPOSITORY
    ? `user:${id}`
    : `ext:${repository}:${id}`;
}

/** How a command that is not DevHub's own is written, as the person is told it. */
export const COMMAND_FORMS = {
  extension: extensionCommandId("<owner/repo>", "<id>"),
  person: extensionCommandId(USER_COMMANDS_REPOSITORY, "<id>"),
  editor: "<kind>:<id>",
} as const;

export function editorCommandOf(
  command: string,
): { readonly kind: EditorCommandKind; readonly id: string } | undefined {
  const m = EDITOR_COMMAND.exec(command);
  return m === null ? undefined : { kind: m[1] as EditorCommandKind, id: m[2] };
}

/** Whose `command` is, or `undefined` for no command DevHub knows the shape of. */
export function commandOwner(command: string): CommandOwner | undefined {
  if (isBoundCommandId(command) || isPaneCommandName(command)) return "devhub";
  if (extensionCommandOf(command) !== undefined) return "extension";
  if (pagePlaceOf(command) !== undefined) return "page";
  if (command === KEYS_COMMAND || editorCommandOf(command) !== undefined)
    return "editor";
  return undefined;
}

/**
 * One part of `keys`' argument: keys to type, or a command to run there
 * (`<Cmd>user:x a b<CR>`, Neovim's `<Cmd>`).
 */
export type FedPart =
  | { readonly kind: "keys"; readonly keys: readonly Key[] }
  | ({ readonly kind: "command" } & Line);

const CMD = /<Cmd>(.*?)<CR>/giu;

/** `keys`' argument, read; throws with what is wrong. */
export function parseFedKeys(text: string): readonly FedPart[] {
  const parts: FedPart[] = [];
  let at = 0;
  for (const m of text.matchAll(CMD)) {
    if (m.index > at)
      parts.push({ kind: "keys", keys: parseKeys(text.slice(at, m.index)) });
    const [command, ...args] = m[1].trim().split(/\s+/u);
    if (command === undefined || command === "")
      throw new Refusal(
        `${JSON.stringify(text)} の <Cmd><CR> にコマンドがありません`,
      );
    if (
      commandOwner(command) !== "devhub" &&
      commandOwner(command) !== "extension"
    )
      throw new Refusal(
        `<Cmd>${command}<CR>: <Cmd> で動かせるのは DevHub のコマンド、拡張機能のコマンド（ext:）、自分のコマンド（user:）だけです（エディタのコマンドは、そのキーを書きます）`,
      );
    parts.push({ kind: "command", command, args });
    at = m.index + m[0].length;
  }
  if (at < text.length)
    parts.push({ kind: "keys", keys: parseKeys(text.slice(at)) });
  if (parts.length === 0) throw new Refusal("keys には打つキーが要ります");
  return parts;
}

// ---- platforms -----------------------------------------------------------------

/**
 * Whether a row is for `platform`: its `on` names it, or it names none
 * (every platform). The one test of a row's `on`, DevHub's defaults and
 * the person's rows alike.
 */
export function appliesOn(
  on: readonly string[] | undefined,
  platform: Platform,
): boolean {
  return on === undefined || on.includes(platform);
}

// ---- DevHub's defaults ---------------------------------------------------------

/**
 * A default as a command's definition writes it (`CommandDefinition.defaultKeys`,
 * `FileTreeCommand.keys`): a row of the one table (`KeybindingSpec`) without
 * the command and its arguments, which are the definition's own. Keys alone
 * are keys in the definition's place (`global`; the tree's `files`) on every
 * platform.
 */
export type DefaultKeys =
  | string
  | {
      readonly keys: string;
      readonly in: readonly BindingPlace[];
      readonly on?: readonly Platform[];
    };

/** A definition's defaults (`DefaultKeys`) as rows of the table for `command`. */
function rowsOf(
  command: string,
  defaults: readonly DefaultKeys[],
  place: BindingPlace,
): KeybindingSpec[] {
  return defaults.map((one) =>
    typeof one === "string"
      ? { keys: one, in: [place], command, args: [] }
      : { ...one, command, args: [] },
  );
}

/**
 * Every row DevHub ships, in the one shape the person's `[[keybindings]]`
 * has: each command's `defaultKeys` (`model/commands.ts`), the `pane`
 * lines' (`PANE_DEFAULT_KEYS`) and the page places' (`PAGE_PLACES`).
 * The Editor's grammar is its registry's entries' `keys`
 * (`editor/core/registry.ts`), which only the Editor reads.
 */
export function defaultRows(): readonly KeybindingSpec[] {
  return [
    ...COMMANDS.flatMap((command) =>
      rowsOf(command.id, command.defaultKeys, "global"),
    ),
    ...PANE_DEFAULT_KEYS,
    ...PAGE_PLACES.flatMap(({ place, commands }) =>
      commands.flatMap((command) =>
        rowsOf(pageCommandName(place, command.id), command.keys, place),
      ),
    ),
  ];
}

const defaultsByPlatform = new Map<Platform, readonly Binding[]>();

/**
 * DevHub's own defaults on `platform`, as bindings: `defaultRows` read by
 * the reader of the person's rows. A row it refuses, or one not written in
 * the canonical form, is DevHub's bug, thrown.
 */
export function defaultBindings(platform: Platform): readonly Binding[] {
  const known = defaultsByPlatform.get(platform);
  if (known !== undefined) return known;
  const rows = defaultRows();
  const read = readRows(rows, platform, () => "default");
  const problem = read.problems[0];
  if (problem !== undefined)
    throw new Error(
      `DevHub's default ${JSON.stringify(rows[problem.path[1] as number])}: ${problem.detail}`,
    );
  for (const row of rows) {
    const canonical = printKeys(parseKeys(row.keys));
    if (canonical !== row.keys)
      throw new Error(
        `${row.command}'s default ${JSON.stringify(row.keys)} is not in the canonical form ${JSON.stringify(canonical)}`,
      );
  }
  defaultsByPlatform.set(platform, read.bindings);
  return read.bindings;
}

// ---- reading and checking the person's table -----------------------------------

export interface KeybindingProblem {
  readonly code:
    | "invalid_key"
    | "unknown_place"
    | "unknown_platform"
    | "unknown_command"
    | "misplaced_command"
    | "invalid_args"
    | "duplicate_key"
    | "conflicting_keys";
  /** Where in the settings: `keybindings`, the row, its key. */
  readonly path: TomlPath;
  /** What is wrong, in words. */
  readonly detail: string;
}

/** Places DevHub no longer has: a row in one is refused naming where to write instead (no alias). */
const RETIRED_PLACES: Readonly<Record<string, string>> = {
  conversations:
    "conversations という場所はなくなりました。エージェントの会話で打つキーは、代わりに in に agents を書いてください",
};

/**
 * Commands DevHub no longer has, and what took their place: a binding of
 * one is refused naming it (no alias).
 */
const RETIRED_COMMANDS: Readonly<Record<string, string>> = {
  show_review: `show_review は DevHub のレビュータブとともになくなりました。代わりに show_page:${REVIEW_EXTENSION} を割り当ててください`,
  continue_in_terminal:
    "continue_in_terminal は、会話画面のあるエージェントをターミナルで動かす形とともになくなりました。代わりに open_cli_in_terminal を割り当ててください（CLI の再開コマンドをふつうのターミナルに入力します）",
  continue_in_gui:
    "continue_in_gui は、会話画面のあるエージェントをターミナルで動かす形とともになくなりました。いつも会話画面で表示するので、この割り当ては消してください",
};

/** The bindings rows make, and what is wrong with the rows that make none. */
export interface KeybindingsRead {
  readonly bindings: readonly Binding[];
  readonly problems: readonly KeybindingProblem[];
}

/**
 * The person's entries, each read into a binding per place, with what is
 * wrong with each. Every entry is checked, whatever platform it is for; only
 * those for `platform` become bindings.
 */
export function readKeybindings(
  specs: readonly KeybindingSpec[],
  platform: Platform,
): KeybindingsRead {
  return readRows(specs, platform, (index) => ["keybindings", index]);
}

/**
 * Rows of the table, DevHub's or the person's, read on `platform`: each
 * problem at `keybindings[i]`, each binding's `source` what `sourceOf`
 * says for its row there.
 */
function readRows(
  specs: readonly KeybindingSpec[],
  platform: Platform,
  sourceOf: (index: number) => BindingSource,
): KeybindingsRead {
  const bindings: Binding[] = [];
  const problems: KeybindingProblem[] = [];
  specs.forEach((spec, index) => {
    const bad = (
      code: KeybindingProblem["code"],
      field: string,
      detail: string,
    ) => problems.push({ code, path: ["keybindings", index, field], detail });
    let keys: Key[];
    try {
      keys = parseKeys(spec.keys);
    } catch (error) {
      bad("invalid_key", "keys", failureText(error));
      return;
    }
    if (keys.length === 0) {
      bad("invalid_key", "keys", "キーがありません");
      return;
    }
    if (spec.in.length === 0) {
      bad("unknown_place", "in", "割り当てる場所がありません");
      return;
    }
    const unknown = spec.in.filter((p) => !PLACES.has(p));
    if (unknown.length > 0) {
      bad(
        "unknown_place",
        "in",
        unknown
          .map((p) => RETIRED_PLACES[p])
          .find((words) => words !== undefined) ??
          `${unknown.join(", ")} という場所はありません（${[...PLACES].join(", ")}）`,
      );
      return;
    }
    const places = spec.in as readonly BindingPlace[];
    const single = places.filter(takesOneKey);
    if (keys.length > 1 && single.length > 0) {
      bad(
        "invalid_key",
        "keys",
        `${placesSaid(single)}に割り当てられるのはキー 1 つで、続けて打つキーは割り当てられません`,
      );
      return;
    }
    if (spec.on !== undefined) {
      if (spec.on.length === 0) {
        bad("unknown_platform", "on", "OS がありません");
        return;
      }
      const strange = spec.on.filter((p) => !isOneOf(PLATFORMS, p));
      if (strange.length > 0) {
        bad(
          "unknown_platform",
          "on",
          `${strange.join(", ")} という OS はありません（${PLATFORMS.join(", ")}）`,
        );
        return;
      }
    }
    if (!unbinds(spec)) {
      const owner = commandOwner(spec.command);
      if (owner === undefined) {
        bad(
          "unknown_command",
          "command",
          RETIRED_COMMANDS[spec.command] ??
            `${noSuchCommand(spec.command)}（書けるのは DevHub のコマンド、${COMMAND_FORMS.extension}、${COMMAND_FORMS.person}、${KEYS_COMMAND}、エディタの ${COMMAND_FORMS.editor} です）`,
        );
        return;
      }
      // A page place holds its own commands only: the page runs them.
      const home = pagePlaceOf(spec.command);
      const elsewhere = places.filter((p) =>
        home === undefined ? isPagePlace(p) : p !== home,
      );
      if (elsewhere.length > 0) {
        bad(
          "misplaced_command",
          "in",
          home === undefined
            ? `${placesSaid(elsewhere)}に割り当てられるのは、そこのコマンド（${elsewhere[0]}:<id>）だけです。${spec.command} は割り当てられません`
            : `${spec.command} は ${placeSaid(home)}のコマンドなので、${placesSaid(elsewhere)}には割り当てられません。in には ${home} を書いてください`,
        );
        return;
      }
      if (owner === "editor") {
        const outside = places.filter((p) => !isEditorMode(p));
        if (outside.length > 0) {
          bad(
            "misplaced_command",
            "in",
            `${spec.command} はエディタのコマンドなので、${placesSaid(outside)}には割り当てられません。in にはエディタのモード（${EDITOR_MODES.join(", ")}）を書いてください`,
          );
          return;
        }
      }
      if (spec.command === KEYS_COMMAND) {
        if (spec.args.length !== 1) {
          bad("invalid_args", "args", "keys の引数は 1 つ、打つキーです");
          return;
        }
        try {
          parseFedKeys(spec.args[0]);
        } catch (error) {
          bad("invalid_args", "args", failureText(error));
          return;
        }
      } else if (isPaneCommandName(spec.command)) {
        // Read as the `:` line and `devhub --tell` read the same words.
        const asked = readPaneArgs(spec.command, spec.args);
        if ("error" in asked) {
          bad("invalid_args", "args", asked.error);
          return;
        }
      } else if (owner !== "extension" && spec.args.length > 0) {
        bad("invalid_args", "args", `${spec.command} に引数はありません`);
        return;
      }
    } else if (spec.args.length > 0) {
      bad("invalid_args", "args", "割り当てを消す項目には引数を書けません");
      return;
    }
    if (!appliesOn(spec.on, platform)) return;
    for (const place of places)
      bindings.push({
        keys,
        place,
        command: spec.command,
        args: spec.args,
        ...(spec.on === undefined
          ? {}
          : { on: spec.on as readonly Platform[] }),
        source: sourceOf(index),
      });
  });
  return { bindings, problems };
}

/** Whether one key sequence is a prefix of the other, or the same: no table can tell them apart. */
export function overlaps(a: readonly Key[], b: readonly Key[]): boolean {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Where a binding was written, as a problem says it. */
export function bindingSourceSaid(source: BindingSource): string {
  return source === "default" ? "DevHub の既定" : spelled(source);
}

/** Keys and where they came from, as a problem says them. */
function said(binding: Binding): string {
  const what = unbinds(binding) ? "なし" : binding.command;
  return `${placeSaid(binding.place)}の ${printKeys(binding.keys)}（${what}、${bindingSourceSaid(binding.source)}）`;
}

/**
 * The table in one place, after the person's word: each default the
 * person's binding of the same keys in the same place replaced (or, with
 * `""`, removed), then theirs. Pure; `MainKeymap` and the Editor read it.
 */
export function placeTable(
  defaults: readonly Binding[],
  person: readonly Binding[],
  place: BindingPlace,
): Binding[] {
  const mine = person.filter((b) => b.place === place);
  const replaced = new Set(mine.map((b) => sequenceId(b.keys)));
  return [
    ...defaults.filter(
      (b) => b.place === place && !replaced.has(sequenceId(b.keys)),
    ),
    ...mine.filter((b) => !unbinds(b)),
  ];
}

/**
 * The conflicts among the bindings one focus sees (`global` and one
 * place): two the same keys, or one a prefix of another. Only those that
 * involve one of the person's bindings are said: DevHub's own defaults
 * conflicting is DevHub's bug, which `keybindings.test.ts` catches.
 */
export function conflicts(seen: readonly Binding[]): KeybindingProblem[] {
  const problems: KeybindingProblem[] = [];
  for (let i = 0; i < seen.length; i++) {
    for (let j = i + 1; j < seen.length; j++) {
      const a = seen[i];
      const b = seen[j];
      if (!overlaps(a.keys, b.keys)) continue;
      const theirs = [a.source, b.source].find((one) => one !== "default");
      if (theirs === undefined) continue;
      const same = a.keys.length === b.keys.length;
      problems.push({
        code:
          same && a.place === b.place ? "duplicate_key" : "conflicting_keys",
        path: [...theirs, "keys"],
        detail: same
          ? `${joined(said(a), "と", said(b), "は")}同じキーです`
          : `${joined(said(a), "と", said(b), "は")}、${ONE_BEGINS_OTHER}なので、どちらかは動きません${
              a.source === "default" || b.source === "default"
                ? `。先に、DevHub の割り当てをそのキーの ${UNBIND_IT}`
                : ""
            }`,
      });
    }
  }
  return problems;
}

/**
 * Everything wrong with the person's table that main can tell, all of it:
 * what does not read, and the conflicts in `global` and the regions, on
 * every platform (a file goes to every machine the person has; a conflict
 * on some platforms only names them). The Editor's modes are checked by
 * the Editor, which knows its entries.
 */
export function checkKeybindings(
  specs: readonly KeybindingSpec[],
): readonly KeybindingProblem[] {
  // Every entry is read on every platform; what is wrong with one is the same on each.
  const problems = [...readKeybindings(specs, PLATFORMS[0]).problems];
  // A conflict, by what it says, and the platforms it is on. Two of the
  // person's own on the same keys in one place are a conflict like any
  // other (`placeTable` keeps both): said once, as one.
  const found = new Map<
    string,
    { problem: KeybindingProblem; on: Platform[] }
  >();
  for (const platform of PLATFORMS) {
    const person = readKeybindings(specs, platform).bindings;
    const defaults = defaultBindings(platform);
    const global = placeTable(defaults, person, "global");
    // What a region's keys are looked up in after `global`'s, in order: a
    // row on the very keys of an earlier place's is that one's there.
    const seenIn = (region: KeyRegion): Binding[] =>
      bindingPlaces(region)
        .filter((place) => place !== "global")
        .reduce<Binding[]>((rows, place) => {
          const first = new Set(rows.map((b) => sequenceId(b.keys)));
          return [
            ...rows,
            ...placeTable(defaults, person, place).filter(
              (b) => !first.has(sequenceId(b.keys)),
            ),
          ];
        }, []);
    const sets = [
      global,
      ...KEY_REGIONS.map((r) => [...global, ...seenIn(r)]),
      // A page place sees what main's layer leaves it: `global`'s and its
      // region's are taken first.
      ...PAGE_PLACES.flatMap(({ place, regions }) =>
        regions.map((region) => [
          ...global,
          ...placeTable(defaults, person, region),
          ...placeTable(defaults, person, place),
        ]),
      ),
    ];
    for (const set of sets)
      for (const problem of conflicts(set)) {
        const key = `${spelled(problem.path)}\u0000${problem.detail}`;
        const seen = found.get(key);
        if (seen === undefined) found.set(key, { problem, on: [platform] });
        else if (!seen.on.includes(platform)) seen.on.push(platform);
      }
  }
  for (const { problem, on } of found.values())
    problems.push(
      on.length === PLATFORMS.length
        ? problem
        : { ...problem, detail: `${problem.detail}（${on.join(", ")} で）` },
    );
  return problems;
}

// ---- editing the person's table (Settings) ------------------------------------

/**
 * `spec` with `place` taken out on `platforms`: the row in its other
 * places as it was, and in `place` on the platforms it is for that are
 * not `platforms` (none: gone there). What the row does elsewhere stays.
 */
function narrowed(
  spec: KeybindingSpec,
  place: string,
  platforms: readonly Platform[],
): KeybindingSpec[] {
  const left = spec.in.filter((p) => p !== place);
  const on = (spec.on ?? PLATFORMS).filter((p) => !isOneOf(platforms, p));
  return [
    ...(left.length === 0 ? [] : [{ ...spec, in: left }]),
    ...(spec.in.includes(place) && on.length > 0
      ? [{ ...spec, in: [place], on }]
      : []),
  ];
}

/** `written` as DevHub writes keys; undefined: it names none. */
function canonicalKeys(written: string): string | undefined {
  try {
    return printKeys(parseKeys(written));
  } catch {
    return undefined;
  }
}

/** The line as written: the command and its arguments. */
export const lineText = ({ command, args }: Line) =>
  [command, ...args].join(" ");

const sameLine = (a: Line, b: Line) =>
  a.command === b.command && sameList(a.args, b.args);

/** A line of the table, and every key that runs it. */
export interface KeyLine extends Line {
  /**
   * Where its keys are written: the places DevHub's defaults of it are in;
   * without any, its page place, everywhere for a command of DevHub's, and
   * for a line only the person binds the places they bound it in.
   */
  readonly places: readonly BindingPlace[];
  /** The keys in effect, in whatever place. */
  readonly bindings: readonly Binding[];
  /** The keys DevHub ships it with. */
  readonly defaults: readonly Binding[];
}

/**
 * The whole table on `platform` by its lines, each once: every command of
 * DevHub's and of its page places, bound or not, the `pane` lines, and
 * whatever else the person bound. The Editor's own keys in its modes are its
 * registry's and are not here.
 */
export function keyLines(
  specs: readonly KeybindingSpec[],
  platform: Platform,
): readonly KeyLine[] {
  const shipped = defaultRows();
  const defaults = defaultBindings(platform);
  const person = readKeybindings(specs, platform).bindings;
  const bound = ALL_PLACES.flatMap((place) =>
    placeTable(defaults, person, place),
  );
  const alone = (command: string): Line => ({ command, args: [] });
  const lines: Line[] = [];
  for (const line of [
    ...COMMANDS.map((one) => alone(one.id)),
    ...PANE_DEFAULT_KEYS,
    ...PAGE_PLACES.flatMap(({ place, commands }) =>
      commands.map((one) => alone(pageCommandName(place, one.id))),
    ),
    ...bound,
  ])
    if (!lines.some((one) => sameLine(one, line))) lines.push(line);
  return lines.map(({ command, args }) => {
    const line = { command, args };
    const bindings = bound.filter((one) => sameLine(one, line));
    const home = shipped
      .filter((one) => sameLine(one, line))
      .flatMap((one) => one.in as readonly BindingPlace[]);
    const page = pagePlaceOf(command);
    return {
      ...line,
      places: [
        ...new Set(
          home.length > 0
            ? home
            : page !== undefined
              ? [page]
              : isBoundCommandId(command)
                ? (["global"] as const)
                : bindings.map((one) => one.place),
        ),
      ],
      bindings,
      defaults: defaults.filter((one) => sameLine(one, line)),
    };
  });
}

/**
 * What an edit of `line` on `platform` is for: that platform alone when
 * the line's keys differ by platform (a row of it names platforms:
 * DevHub's, the person's, or the person's that removes one of its
 * defaults), every platform otherwise, as its rows are.
 */
function editedOn(
  specs: readonly KeybindingSpec[],
  line: Line,
  platform: Platform,
): readonly Platform[] {
  const shipped = defaultRows().filter((row) => sameLine(row, line));
  const onShipped = new Set(
    shipped.flatMap((row) =>
      row.in.map((place) => `${place}\u0000${row.keys}`),
    ),
  );
  // A row of the person's that removes one of its defaults is of it too.
  const removesOne = (row: KeybindingSpec) => {
    const keys = canonicalKeys(row.keys);
    return row.in.some((place) => onShipped.has(`${place}\u0000${keys}`));
  };
  const varies = [...shipped, ...specs].some(
    (row) =>
      row.on !== undefined &&
      (sameLine(row, line) || (unbinds(row) && removesOne(row))),
  );
  return varies ? [platform] : PLATFORMS;
}

/** `on` for a row an edit on `platforms` writes: none when that is every one. */
function onFor(platforms: readonly Platform[]): {
  readonly on?: readonly Platform[];
} {
  return platforms.length === PLATFORMS.length ? {} : { on: platforms };
}

/**
 * The person's rows with one line's keys on `platform` replaced by `next`
 * in its places (`KeyLine.places`), or by none.
 *
 * One intention, one edit: every binding that reached the line stops —
 * a default by a row that removes it (`command = ""`), the person's own by
 * taking it out of its row — and then the new keys are written. When the
 * line's keys differ by platform (`editedOn`) all of it is on
 * `platform` alone, so what the line has on the others stays: a row of
 * the person's keeps its other platforms, and the rows written name
 * `platform`. Otherwise it is on every platform, as the rows are.
 */
export function rebindLine(
  specs: readonly KeybindingSpec[],
  { bindings, places, ...line }: Omit<KeyLine, "defaults">,
  next: readonly Key[] | undefined,
  platform: Platform,
): KeybindingSpec[] {
  const on = editedOn(specs, line, platform);
  let rows = [...specs];
  // Back to front, so an index still names its row (a split row's rest
  // goes right after it).
  const own = bindings
    .flatMap(({ source, place }) =>
      source === "default" ? [] : [{ at: source[1], place }],
    )
    .sort((x, y) => y.at - x.at);
  for (const { at, place } of own) {
    rows = [
      ...rows.slice(0, at),
      ...narrowed(rows[at], place, on),
      ...rows.slice(at + 1),
    ];
  }
  for (const b of bindings.filter((one) => one.source === "default"))
    rows.push({
      keys: printKeys(b.keys),
      in: [b.place],
      ...onFor(on),
      command: "",
      args: [],
    });
  if (next !== undefined)
    rows.push({
      keys: printKeys(next),
      in: places,
      ...onFor(on),
      command: line.command,
      args: line.args,
    });
  return rows;
}

/**
 * The person's rows with everything about one line taken out: the keys
 * they gave it, and the rows that removed its defaults. What is left is
 * silence, and silence is the default. When the line's keys differ by platform (`editedOn`) that is
 * on `platform` alone, each row keeping what it does on the others.
 */
export function resetLine(
  specs: readonly KeybindingSpec[],
  line: Pick<KeyLine, "command" | "args" | "defaults">,
  platform: Platform,
): KeybindingSpec[] {
  const on = editedOn(specs, line, platform);
  return specs.flatMap((spec): KeybindingSpec[] => {
    if (!appliesOn(spec.on, platform)) return [spec];
    const places = sameLine(spec, line)
      ? spec.in
      : unbinds(spec)
        ? spec.in.filter((place) => {
            const keys = canonicalKeys(spec.keys);
            return line.defaults.some(
              (d) => d.place === place && printKeys(d.keys) === keys,
            );
          })
        : [];
    let rows = [spec];
    for (const place of places)
      rows = rows.flatMap((row) =>
        row.in.includes(place) ? narrowed(row, place, on) : [row],
      );
    return rows;
  });
}

// ---- main's layer ------------------------------------------------------------------

/** What a sequence comes to at main's layer. */
export type MainLookup =
  | { readonly kind: "none" }
  | { readonly kind: "prefix" }
  | { readonly kind: "binding"; readonly binding: Binding };

/**
 * The table main's layer resolves (`main/shell/keyRouter.ts`): `global`'s
 * bindings and each region's. A table that `checkKeybindings` would refuse
 * never gets here (the config keeps the last that read), so an entry it
 * cannot read is skipped rather than thrown on.
 */
export class MainKeymap {
  private readonly byPlace = new Map<BindingPlace, readonly Binding[]>();
  /** Every binding main's layer takes, for lists (the help). */
  readonly bindings: readonly Binding[];

  constructor(
    specs: readonly KeybindingSpec[],
    /** The platform the table is for: its rows' `on`. */
    readonly platform: Platform,
  ) {
    const read = readKeybindings(specs, platform);
    const defaults = defaultBindings(platform);
    const all: Binding[] = [];
    for (const place of ["global", ...KEY_REGIONS] as const) {
      const table = placeTable(defaults, read.bindings, place);
      this.byPlace.set(place, table);
      all.push(...table);
    }
    this.bindings = all;
  }

  /** `keys` typed with the keyboard in `region` (none: a page that is not the window's document). */
  lookup(keys: readonly Key[], region: KeyRegion | undefined): MainLookup {
    const tables = bindingPlaces(region).map(
      (place) => this.byPlace.get(place) ?? [],
    );
    let prefix = false;
    for (const table of tables)
      for (const binding of table) {
        const how = typedOf(binding.keys, keys);
        if (how === "all") return { kind: "binding", binding };
        if (how === "beginning") prefix = true;
      }
    return prefix ? { kind: "prefix" } : { kind: "none" };
  }
}

/**
 * `bindings` in the order keys are read out in: each line's rows with the
 * one to press first (the lines themselves stay where they are). First the
 * keys that work in `place`, then those that work everywhere, then those of
 * other places; among those, the person's own, then those DevHub binds for
 * this platform by name (`on`). So a list that has room for one key names
 * one that does the thing where the person is. No `place`: a hint read
 * anywhere, by the person's and the platform's alone.
 */
export function toPressFirst(
  bindings: readonly Binding[],
  place?: KeyRegion,
): readonly Binding[] {
  const here: readonly BindingPlace[] =
    place === undefined ? [] : bindingPlaces(place);
  const rank = (b: Binding): number =>
    (place === undefined
      ? 0
      : b.place === "global"
        ? 1
        : here.includes(b.place)
          ? 0
          : 2) *
      3 +
    (b.source !== "default" ? 0 : b.on !== undefined ? 1 : 2);
  const lines = new Map<string, Binding[]>();
  for (const b of bindings) {
    const line = lineText(b);
    const rows = lines.get(line);
    if (rows === undefined) lines.set(line, [b]);
    else rows.push(b);
  }
  return [...lines.values()].flatMap((rows) =>
    rows.sort((a, b) => rank(a) - rank(b)),
  );
}

/** Every key sequence that reaches one DevHub command in `bindings`, in their order (`toPressFirst`). */
export function chordsForCommand(
  bindings: readonly Binding[],
  command: string,
): readonly (readonly Key[])[] {
  const chords: (readonly Key[])[] = [];
  // One key bound in several places is one key to the person.
  for (const b of bindings)
    if (b.command === command && !chords.some((one) => sameKeys(one, b.keys)))
      chords.push(b.keys);
  return chords;
}

/** `chordsForCommand`, written on screen. */
export const keysForCommand = (
  bindings: readonly Binding[],
  command: string,
): readonly string[] => chordsForCommand(bindings, command).map(describeKeys);

/** Whether two chords read the same on screen. */
const sameKeys = (a: readonly Key[], b: readonly Key[]): boolean =>
  describeKeys(a) === describeKeys(b);

/**
 * Every line a key runs in `bindings` (`[command, ...args]` joined, a `pane`
 * line's words too), with every key that runs it, written as `describeKeys`
 * writes them: the table every key hint of DevHub's reads (`nameWithKeys`).
 * Main builds it from the bindings in effect (`MainKeymap`) and hands it to
 * the document with the snapshot (`AppSnapshotWire.keysByLine`), so a key
 * the person rebinds is the key every hint names.
 */
export type KeysByLine = Readonly<Record<string, readonly string[]>>;

export function keysByLine(bindings: readonly Binding[]): KeysByLine {
  const rows = new Map<string, Set<string>>();
  for (const binding of bindings) {
    const line = lineText(binding);
    const keys = rows.get(line) ?? new Set<string>();
    keys.add(describeKeys(binding.keys));
    rows.set(line, keys);
  }
  return Object.fromEntries([...rows].map(([line, keys]) => [line, [...keys]]));
}

/**
 * A control's tooltip: its name, then the keys that do what it does
 * (`docs/design-language.md`, "Where a key is told"), read from `keys`,
 * the bindings in effect (`keysByLine`) — never a literal of the
 * control's own, nor the shipped defaults, which drift from what the
 * person bound. Every key that runs the line (`[command, ...args]`),
 * apart by a dot (a key may be a comma). A line no key runs, or a table
 * main has not said yet, is the name alone.
 */
export function nameWithKeys(
  name: string,
  line: readonly string[],
  keys: KeysByLine | undefined,
  platform: KeyPlatform = hostKeyPlatform(),
): string {
  const bound = keys?.[line.join(" ")] ?? [];
  return withKeys(name, bound.map((k) => displayKeys(k, platform)).join(" · "));
}

/**
 * The lines bound to keys that are no command of the registry (`pane …`,
 * `term …`, a `user:` command), each once with every key that runs it: the
 * help's rows for them.
 */
export function boundLines(
  bindings: readonly Binding[],
  isCommand: (id: string) => boolean,
): readonly (Line & {
  readonly keys: readonly (readonly Key[])[];
})[] {
  const rows: (Line & {
    keys: (readonly Key[])[];
  })[] = [];
  for (const { command, args, keys } of bindings) {
    if (isCommand(command)) continue;
    let row = rows.find((one) => sameLine(one, { command, args }));
    if (row === undefined) {
      row = { command, args, keys: [] };
      rows.push(row);
    }
    if (!row.keys.some((one) => sameKeys(one, keys))) row.keys.push(keys);
  }
  return rows;
}

/** Keys as a person reads them on screen (`⌘Q ⇧N`). */
export function describeKeys(keys: readonly Key[]): string {
  return formatKeys(printKeys(keys));
}

/**
 * What the Editor resolves (`EditorKeybindings`): the person's bindings
 * in its modes, `global`'s and the `editor` region's, whose keys main
 * takes first, and each page place's table (`places`: DevHub's defaults
 * after the person's word, `placeTable`).
 */
export function editorKeybindings(
  specs: readonly KeybindingSpec[],
  keymap: MainKeymap,
): EditorKeybindings {
  const { bindings } = readKeybindings(specs, keymap.platform);
  const table = (place: PagePlaceName) =>
    placeTable(defaultBindings(keymap.platform), bindings, place);
  const taken = bindingPlaces("editor");
  return {
    bindings: bindings.filter((b): b is EditorBinding => isEditorMode(b.place)),
    // Main's layer takes `global`'s and the `editor` region's first.
    taken: keymap.bindings.filter((b) => taken.includes(b.place)),
    places: {
      files: table("files"),
      picker: table("picker"),
      field: table("field"),
      screen: table("screen"),
      move: table("move"),
      popover: table("popover"),
    },
  };
}

/**
 * What the Editor resolves of the key-binding table (`editorKeybindings`): the person's bindings in its modes, and the
 * keys main's layer takes before the Editor sees them.
 */
export interface EditorKeybindings {
  readonly bindings: readonly EditorBinding[];
  /** The `global` and the `editor` region's bindings, as main takes them. */
  readonly taken: readonly Binding[];
  /** Each page place's table (`model/pagePlaces.ts`): DevHub's defaults after the person's word. */
  readonly places: Readonly<Record<PagePlaceName, readonly Binding[]>>;
}
