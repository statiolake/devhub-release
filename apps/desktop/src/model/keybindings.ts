/**
 * The key-binding table (`docs/keybindings.md`): what every key DevHub
 * interprets does, in one table, for the Editor and everywhere else.
 *
 * What breaks the table is reported: what main can tell when the file is read
 * refuses the file (`checkKeybindings`); what only the Editor or an extension
 * knows (its entries' ids, its commands) is said by it when it finds it.
 */

import { REVIEW_EXTENSION } from "./reviewExtension.js";
import { lineWords } from "./commandLine.js";
import { sameList } from "./sameList.js";
import { isOneOf } from "./oneOf.js";
import { FILES_NAME, PREVIEW_NAME } from "./editorSession.js";
import { sequenceId, typedOf } from "./keySequence.js";
import { failureText } from "./failure.js";
import { PAGE_KIND } from "./page.js";
import { type ExtensionKey } from "./extensionKey.js";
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

export const ONE_BEGINS_OTHER = "一方のキーがもう一方の始まり";
export const UNBIND_IT = 'command = "" で消してください';

/** Where the keyboard can be, beside `global`. */
export const KEY_REGIONS = [
  /** The title bar, or nothing in particular: the document's own ground. */
  "shell",
  "sidebar",
  "agents",
  /** A terminal of DevHub's own: a Workspace's, an Agent's. */
  "terminal",
  /** A page host's own chrome: its strip, its browser's toolbar. */
  "pageHost",
  /** A browser tab's page, its own web contents (`keySurface.ts` `keyPlaceOf`). */
  "browser",
  /** A Workspace's Editor: main's layer, before its engine's modes. */
  "editor",
  /** An Editor whose current window is a Markdown preview. */
  "preview",
  /** A modal standing over everything. */
  "modal",
] as const;
export type KeyRegion = (typeof KEY_REGIONS)[number];

/**
 * The places a key typed in `region` is looked up in at main's layer, in order.
 * `undefined`: a page that is not the window's document.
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
 * The Editor's modes, as places. `operator`: an operator waits for its target.
 * `completion`: insert mode while the completion menu shows, looked up before
 * `insert`.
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

const ALL_PLACES: readonly BindingPlace[] = [
  "global",
  ...KEY_REGIONS,
  ...PAGE_PLACE_NAMES,
  ...EDITOR_MODES,
];
const PLACES: ReadonlySet<string> = new Set<string>(ALL_PLACES);

export const PLACE_NAMES: Readonly<Record<BindingPlace, string>> = {
  global: "どこでも",
  shell: "タイトルバー",
  sidebar: "サイドバー",
  agents: (["agent", "group", "board"] as const)
    .map((kind) => PAGE_KIND[kind].word)
    .join("、"),
  terminal: PAGE_KIND.terminal.word,
  pageHost: "ペーンの見出しとツールバー",
  browser: PAGE_KIND.browser.word,
  editor: PAGE_KIND.editor.word,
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

const placeSaid = (place: BindingPlace) => `${place}（${PLACE_NAMES[place]}）`;

/** A command of `home` bound in `places`, which run none of its commands; `write`: what `in` takes instead. */
const notThere = (
  home: string,
  places: readonly BindingPlace[],
  write: string,
): string =>
  `${home}のコマンドなので、${placesSaid(places)}には割り当てられません。in には${write}を書いてください`;

const placesSaid = (places: readonly BindingPlace[]) =>
  places.map(placeSaid).join("、");

export function isEditorMode(place: BindingPlace): place is EditorMode {
  return isOneOf(EDITOR_MODES, place);
}

/**
 * What a key runs. A row whose command is `""` takes its keys away in its
 * places.
 */
export interface Line {
  readonly command: string;
  readonly args: readonly string[];
}

export const unbinds = (line: Pick<Line, "command">): boolean =>
  line.command === "";

/**
 * One row of the table: a `[[keybindings]]` entry as the file writes it,
 * and every default DevHub ships (`defaultRows`), in the same shape.
 */
export interface KeybindingSpec extends Line {
  readonly keys: string;
  readonly in: readonly string[];
  /** None: every platform. */
  readonly on?: readonly string[];
}

/** A row read, in one place. */
export interface Binding extends Line {
  readonly keys: readonly Key[];
  readonly place: BindingPlace;
  /** None: every platform. */
  readonly on?: readonly Platform[];
  readonly source: BindingSource;
}

/** Where a binding was written: DevHub's own table, or the person's row there. */
export type BindingSource =
  | { readonly kind: "default" }
  /** `[[keybindings]]`, counted from 0. */
  | { readonly kind: "person"; readonly row: number };

const rowPath = (row: number) => ["keybindings", row] as const;

export type EditorBinding = Binding & { readonly place: EditorMode };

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

export interface ExtensionCommand {
  readonly repository: ExtensionKey;
  readonly id: string;
}

/**
 * The repository key of the person's own commands (`user:<id>`) in the
 * broker: no GitHub repository can be named so (an owner has no `_`).
 */
export const USER_COMMANDS_REPOSITORY = "_user/commands" as ExtensionKey;

/** The file of the person's own commands, in the config directory. */
export const USER_COMMANDS_FILE = "commands.ts";

export function extensionCommandOf(
  command: string,
): ExtensionCommand | undefined {
  const ext = EXTENSION_COMMAND.exec(command);
  if (ext !== null) return { repository: ext[1] as ExtensionKey, id: ext[2] };
  const user = USER_COMMAND.exec(command);
  if (user !== null)
    return { repository: USER_COMMANDS_REPOSITORY, id: user[1] };
  return undefined;
}

export function extensionCommandId(
  repository: ExtensionKey,
  id: string,
): string {
  return repository === USER_COMMANDS_REPOSITORY
    ? `user:${id}`
    : `ext:${repository}:${id}`;
}

export const COMMAND_FORMS = {
  extension: extensionCommandId("<owner/repo>" as ExtensionKey, "<id>"),
  person: extensionCommandId(USER_COMMANDS_REPOSITORY, "<id>"),
  editor: "<kind>:<id>",
} as const;
const DEVHUBS_OR_ADDED = `DevHub のコマンド、${COMMAND_FORMS.extension}、${COMMAND_FORMS.person}`;

export function editorCommandOf(
  command: string,
): { readonly kind: EditorCommandKind; readonly id: string } | undefined {
  const m = EDITOR_COMMAND.exec(command);
  return m === null ? undefined : { kind: m[1] as EditorCommandKind, id: m[2] };
}

/** Undefined: no command DevHub knows the shape of. */
export function commandOwner(command: string): CommandOwner | undefined {
  if (isBoundCommandId(command) || isPaneCommandName(command)) return "devhub";
  if (extensionCommandOf(command) !== undefined) return "extension";
  if (pagePlaceOf(command) !== undefined) return "page";
  if (command === KEYS_COMMAND || editorCommandOf(command) !== undefined)
    return "editor";
  return undefined;
}

/** Keys to type, or a command to run there (Neovim's `<Cmd>`). */
export type FedPart =
  | { readonly kind: "keys"; readonly keys: readonly Key[] }
  | ({ readonly kind: "command" } & Line);

const CMD = /<Cmd>(.*?)<CR>/giu;

/** Throws with what is wrong. */
export function parseFedKeys(text: string): readonly FedPart[] {
  const parts: FedPart[] = [];
  let at = 0;
  for (const m of text.matchAll(CMD)) {
    if (m.index > at)
      parts.push({ kind: "keys", keys: parseKeys(text.slice(at, m.index)) });
    const [command, ...args] = lineWords(m[1]);
    if (command === undefined || command === "")
      throw new Refusal(
        `${JSON.stringify(text)} の <Cmd><CR> にコマンドがありません`,
      );
    if (
      commandOwner(command) !== "devhub" &&
      commandOwner(command) !== "extension"
    )
      throw new Refusal(
        `<Cmd>${command}<CR>: <Cmd> で動かせるのは ${DEVHUBS_OR_ADDED} だけです（エディタのコマンドは、そのキーを書きます）`,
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

/** The one test of a row's `on`: a row without one is for every platform. */
export function appliesOn(
  on: readonly string[] | undefined,
  platform: Platform,
): boolean {
  return on === undefined || on.includes(platform);
}

// ---- DevHub's defaults ---------------------------------------------------------

/**
 * A default as a command's definition writes it: a row (`KeybindingSpec`)
 * without the command and its arguments, which are the definition's own. Keys
 * alone are keys in the definition's place on every platform.
 */
export type DefaultKeys =
  | string
  | {
      readonly keys: string;
      readonly in: readonly BindingPlace[];
      readonly on?: readonly Platform[];
    };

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
 * Every row DevHub ships. The Editor's grammar is not here: it is its
 * registry's entries' `keys` (`editor/core/registry.ts`), which only the Editor
 * reads.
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
 * DevHub's own defaults on `platform`, read by the reader of the person's rows.
 * A row it refuses, or one not written in the canonical form, is DevHub's bug,
 * thrown.
 */
export function defaultBindings(platform: Platform): readonly Binding[] {
  const known = defaultsByPlatform.get(platform);
  if (known !== undefined) return known;
  const rows = defaultRows();
  const read = readRows(rows, platform, () => ({ kind: "default" }));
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
  readonly path: TomlPath;
  readonly detail: string;
}

/** Places DevHub no longer has, and where to write instead. */
const RETIRED_PLACES: Readonly<Record<string, string>> = {
  conversations:
    "conversations という場所はなくなりました。エージェントの会話で打つキーは、代わりに in に agents を書いてください",
};

const WENT_WITH_THE_TERMINAL_FORM =
  "会話画面のあるエージェントをターミナルで動かす形とともになくなりました。";

/** Commands DevHub no longer has, and what took their place. */
const RETIRED_COMMANDS: Readonly<Record<string, string>> = {
  show_review: `show_review は DevHub のレビュータブとともになくなりました。代わりに show_page:${REVIEW_EXTENSION} を割り当ててください`,
  continue_in_terminal: `continue_in_terminal は、${WENT_WITH_THE_TERMINAL_FORM}代わりに open_cli_in_terminal を割り当ててください（CLI の再開コマンドをふつうのターミナルに入力します）`,
  continue_in_gui: `continue_in_gui は、${WENT_WITH_THE_TERMINAL_FORM}いつも会話画面で表示するので、この割り当ては消してください`,
};

export interface KeybindingsRead {
  readonly bindings: readonly Binding[];
  readonly problems: readonly KeybindingProblem[];
}

/**
 * Every entry is checked, whatever platform it is for; only those for
 * `platform` become bindings.
 */
export function readKeybindings(
  specs: readonly KeybindingSpec[],
  platform: Platform,
): KeybindingsRead {
  return readRows(specs, platform, (row) => ({ kind: "person", row }));
}

/**
 * Rows of the table, DevHub's or the person's: each problem at
 * `keybindings[i]`, each binding's `source` what `sourceOf` says of its row.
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
    ) => problems.push({ code, path: [...rowPath(index), field], detail });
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
            `${noSuchCommand(spec.command)}（書けるのは ${DEVHUBS_OR_ADDED}、${KEYS_COMMAND}、エディタの ${COMMAND_FORMS.editor} です）`,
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
            : `${spec.command} は${notThere(` ${placeSaid(home)}`, elsewhere, ` ${home} `)}`,
        );
        return;
      }
      if (owner === "editor") {
        const outside = places.filter((p) => !isEditorMode(p));
        if (outside.length > 0) {
          bad(
            "misplaced_command",
            "in",
            `${spec.command} は${notThere("エディタ", outside, `エディタのモード（${EDITOR_MODES.join(", ")}）`)}`,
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
        if (asked.kind === "refused") {
          bad("invalid_args", "args", asked.message);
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

export function bindingSourceSaid(source: BindingSource): string {
  return source.kind === "default"
    ? "DevHub の既定"
    : spelled(rowPath(source.row));
}

function said(binding: Binding): string {
  const what = unbinds(binding) ? "なし" : binding.command;
  return `${placeSaid(binding.place)}の ${printKeys(binding.keys)}（${what}、${bindingSourceSaid(binding.source)}）`;
}

/** The table in one place, the person's word over the defaults. */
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
 * The conflicts among the bindings one focus sees (`global` and one place), of
 * those that involve one of the person's: DevHub's own defaults conflicting is
 * DevHub's bug, which `keybindings.test.ts` catches.
 */
export function conflicts(seen: readonly Binding[]): KeybindingProblem[] {
  const problems: KeybindingProblem[] = [];
  for (let i = 0; i < seen.length; i++) {
    for (let j = i + 1; j < seen.length; j++) {
      const a = seen[i];
      const b = seen[j];
      if (!overlaps(a.keys, b.keys)) continue;
      const theirs = [a.source, b.source].find((one) => one.kind === "person");
      if (theirs === undefined) continue;
      const same = a.keys.length === b.keys.length;
      problems.push({
        code:
          same && a.place === b.place ? "duplicate_key" : "conflicting_keys",
        path: [...rowPath(theirs.row), "keys"],
        detail: same
          ? `${joined(said(a), "と", said(b), "は")}同じキーです`
          : `${joined(said(a), "と", said(b), "は")}、${ONE_BEGINS_OTHER}なので、どちらかは動きません${
              a.source.kind === "default" || b.source.kind === "default"
                ? `。先に、DevHub の割り当てをそのキーの ${UNBIND_IT}`
                : ""
            }`,
      });
    }
  }
  return problems;
}

/**
 * Everything wrong with the person's table that main can tell, on every
 * platform: a file goes to every machine the person has. The Editor's modes are
 * checked by the Editor, which knows its entries.
 */
export function checkKeybindings(
  specs: readonly KeybindingSpec[],
): readonly KeybindingProblem[] {
  // What is wrong with an entry is the same on each platform.
  const problems = [...readKeybindings(specs, PLATFORMS[0]).problems];
  // A conflict, by what it says, and the platforms it is on: two of the
  // person's own on the same keys in one place are said once.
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

/** `spec` without `place` on `platforms`. What the row does elsewhere stays. */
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

/** Undefined: `written` names no keys. */
function canonicalKeys(written: string): string | undefined {
  try {
    return printKeys(parseKeys(written));
  } catch {
    return undefined;
  }
}

export const lineText = ({ command, args }: Line) =>
  [command, ...args].join(" ");

const sameLine = (a: Line, b: Line) =>
  a.command === b.command && sameList(a.args, b.args);

export interface KeyLine extends Line {
  /**
   * Where its keys are written: the places DevHub's defaults of it are in;
   * without any, its page place, everywhere for a command of DevHub's, and
   * for a line only the person binds the places they bound it in.
   */
  readonly places: readonly BindingPlace[];
  readonly bindings: readonly Binding[];
  readonly defaults: readonly Binding[];
}

/**
 * Every command of DevHub's and of its page places, bound or not, the `pane`
 * lines, and whatever else the person bound, each once. The Editor's own keys
 * in its modes are its registry's and are not here.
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
 * What an edit of `line` is for: `platform` alone when a row of the line names
 * platforms (DevHub's, the person's, or one that removes one of its defaults),
 * every platform otherwise.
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
  // A row that removes one of its defaults is of the line too.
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

function onFor(platforms: readonly Platform[]): {
  readonly on?: readonly Platform[];
} {
  return platforms.length === PLATFORMS.length ? {} : { on: platforms };
}

/**
 * The person's rows with one line's keys on `platform` replaced by `next` in
 * its places, or by none: every binding that reached the line stops, a default
 * by a row that removes it, the person's own by being taken out of its row.
 * What the line has on platforms the edit is not for (`editedOn`) stays.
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
      source.kind === "default" ? [] : [{ at: source.row, place }],
    )
    .sort((x, y) => y.at - x.at);
  for (const { at, place } of own) {
    rows = [
      ...rows.slice(0, at),
      ...narrowed(rows[at], place, on),
      ...rows.slice(at + 1),
    ];
  }
  for (const b of bindings.filter((one) => one.source.kind === "default"))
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
 * The person's rows with everything about one line taken out: the keys they
 * gave it, and the rows that removed its defaults. What the line has on
 * platforms the edit is not for (`editedOn`) stays.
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

export type MainLookup =
  | { readonly kind: "none" }
  | { readonly kind: "prefix" }
  | { readonly kind: "binding"; readonly binding: Binding };

/**
 * The table main's layer resolves (`main/shell/keyRouter.ts`). One that
 * `checkKeybindings` would refuse never gets here (the config keeps the last
 * that read), so an entry it cannot read is skipped.
 */
export class MainKeymap {
  private readonly byPlace = new Map<BindingPlace, readonly Binding[]>();
  /** Every binding main's layer takes, for lists (the help). */
  readonly bindings: readonly Binding[];

  constructor(
    specs: readonly KeybindingSpec[],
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
 * `bindings` in the order keys are read out in: each line's rows with the one
 * to press first (the lines themselves stay where they are), so a list that has
 * room for one key names one that does the thing where the person is. No
 * `place`: a hint read anywhere.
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
    (b.source.kind === "person" ? 0 : b.on !== undefined ? 1 : 2);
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

export const keysForCommand = (
  bindings: readonly Binding[],
  command: string,
): readonly string[] => chordsForCommand(bindings, command).map(describeKeys);

const sameKeys = (a: readonly Key[], b: readonly Key[]): boolean =>
  describeKeys(a) === describeKeys(b);

/**
 * Every line a key runs (`lineText`), with its keys as `describeKeys` writes
 * them: the table every key hint reads (`nameWithKeys`). Main builds it from
 * the bindings in effect and hands it to the document with the snapshot
 * (`AppSnapshotWire.keysByLine`), so a key the person rebinds is the key every
 * hint names.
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
 * A control's tooltip: its name, then every key that does what it does
 * (`docs/design-language.md`, "Where a key is told"), never a literal of the
 * control's own, nor the shipped defaults, which drift from what the person
 * bound. The keys stand apart by a dot: a key may be a comma.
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
 * The lines bound to keys that are no command of the registry (`pane …`, a
 * `user:` command): the help's rows for them.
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

export function describeKeys(keys: readonly Key[]): string {
  return formatKeys(printKeys(keys));
}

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
 * What the Editor resolves of the key-binding table: the person's bindings in
 * its modes, and each page place's table.
 */
export interface EditorKeybindings {
  readonly bindings: readonly EditorBinding[];
  /** The keys main's layer takes before the Editor sees them. */
  readonly taken: readonly Binding[];
  readonly places: Readonly<Record<PagePlaceName, readonly Binding[]>>;
}
