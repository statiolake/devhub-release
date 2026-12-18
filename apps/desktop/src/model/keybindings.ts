/**
 * The key-binding table (`docs/keybindings.md`): what every key DevHub
 * interprets does, in one table, for the Editor and everywhere else.
 *
 * **One rule.** A binding is keys in a place → a command, with arguments.
 * DevHub's defaults and the person's `[[keybindings]]` (settings.toml) are
 * one table: the person's binding on the same keys in the same place
 * replaces the default, `command = ""` removes it. A key is looked up at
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
 * **Places** (`in`): `global`; the window's regions (`REGIONS`, where the
 * keyboard is: `main/shell/keySurface.ts`); the Editor's modes
 * (`EDITOR_MODES`); `files`, the file tree with the keys (`FILES_PLACE`).
 *
 * **Commands** are names in one registry, by their shape:
 *
 * - DevHub's (`model/commands.ts`: `show_terminal`, `show_page:o/r`, …);
 * - an extension's `ext:<owner/repo>:<id>`, and the person's own
 *   `user:<id>` (`<config>/commands.ts`, `main/extensions/userCommands.ts`):
 *   both run by the extension broker, wherever they are bound;
 * - the file tree's, `files:<id>` (`model/fileTreeCommands.ts`), bound in
 *   `files` only and run by the tree;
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

import {
  isPaneCommandName,
  PANE_DEFAULT_KEYS,
  paneArgsProblem,
} from "./paneCommands.js";
import { isBoundCommandId, COMMANDS } from "./commands.js";
import {
  FILE_TREE_COMMANDS,
  fileTreeCommandName,
  fileTreeCommandOf,
} from "./fileTreeCommands.js";
import { parseKeys, printKeys, type Key } from "./vimKeys.js";
import {
  displayKeys,
  formatKeys,
  hostKeyPlatform,
  type KeyPlatform,
} from "./keyNotation.js";

/** The window's regions that can hold the keyboard (`main/shell/keySurface.ts`). */
export const REGIONS = [
  /** The title bar, or nothing in particular: the document's own ground. */
  "shell",
  "sidebar",
  "agents",
  "conversations",
  /** A terminal of DevHub's own: a Workspace's, the board's, a pane's. */
  "terminal",
  /** A page host's own chrome: its strip, its browser's toolbar. */
  "pageHost",
  /** A Workspace's Editor: main's layer, before its engine's modes. */
  "editor",
  /** A modal standing over everything. */
  "modal",
] as const;
export type Region = (typeof REGIONS)[number];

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

/**
 * The file tree with the keys (its window current in the Editor): looked
 * up by the tree before its own list keys (`j` `k` `l` …), after main's
 * layer has taken `global`'s and the `editor` region's.
 */
export const FILES_PLACE = "files";

export type Place = "global" | Region | EditorMode | typeof FILES_PLACE;

const PLACES: ReadonlySet<string> = new Set<string>([
  "global",
  ...REGIONS,
  ...EDITOR_MODES,
  FILES_PLACE,
]);

export function isEditorMode(place: Place): place is EditorMode {
  return (EDITOR_MODES as readonly string[]).includes(place);
}

/** One `[[keybindings]]` entry as the file writes it. */
export interface KeybindingSpec {
  readonly keys: string;
  readonly in: readonly string[];
  /** A command id; `""` removes what is bound on these keys in these places. */
  readonly command: string;
  readonly args: readonly string[];
}

/** One binding, read: in one place. */
export interface Binding {
  readonly keys: readonly Key[];
  readonly place: Place;
  /** `""`: removes the default on these keys here. */
  readonly command: string;
  readonly args: readonly string[];
  /** Where it was written: `keybindings[3]`, or `default`. */
  readonly source: string;
}

/** Whose a command is, by its id's shape. */
export type CommandOwner =
  /** DevHub's own, run by main. */
  | "devhub"
  /** An extension's, or the person's: run by the broker. */
  | "extension"
  /** The Editor's: its grammar, bound in its modes. */
  | "editor"
  /** The file tree's (`files:<id>`), bound in `files`. */
  | "files";

const EXTENSION_COMMAND =
  /^ext:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+):([A-Za-z0-9_.-]+)$/;
const USER_COMMAND = /^user:([A-Za-z0-9_.-]+)$/;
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
  if (fileTreeCommandOf(command) !== undefined) return "files";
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
  | {
      readonly kind: "command";
      readonly command: string;
      readonly args: readonly string[];
    };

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
      throw new Error(`<Cmd><CR> names no command in ${JSON.stringify(text)}`);
    if (
      commandOwner(command) !== "devhub" &&
      commandOwner(command) !== "extension"
    )
      throw new Error(
        `<Cmd>${command}<CR>: only DevHub's, an extension's or your own command runs from <Cmd> (the Editor's are typed as keys)`,
      );
    parts.push({ kind: "command", command, args });
    at = m.index + m[0].length;
  }
  if (at < text.length)
    parts.push({ kind: "keys", keys: parseKeys(text.slice(at)) });
  if (parts.length === 0) throw new Error("keys needs keys to type");
  return parts;
}

// ---- DevHub's defaults ---------------------------------------------------------

/** What platform a default is for (`displayKeys`' `KeyPlatform`). */
export type BindingPlatform = "mac" | "other";

/** A default of a command (`CommandDefinition.defaultKeys`): keys in `global`, or keys in places. */
export type DefaultKeys =
  | string
  | {
      readonly keys: string;
      readonly in: readonly Place[];
      /** Only on this platform. */
      readonly on?: BindingPlatform;
    };

/**
 * DevHub's own defaults, as bindings: each command's `defaultKeys`
 * (`model/commands.ts`). The Editor's are its registry's entries' `keys`,
 * which only the Editor reads (`editor/core/registry.ts`).
 */
export function defaultBindings(platform: BindingPlatform): readonly Binding[] {
  return [...commandDefaults(platform), ...paneDefaults(), ...filesDefaults()];
}

/** The file tree commands' default keys (`FILE_TREE_COMMANDS`), in `files`. */
function filesDefaults(): readonly Binding[] {
  return FILE_TREE_COMMANDS.flatMap((command) =>
    command.keys.map((written) => {
      const keys = parseKeys(written);
      if (printKeys(keys) !== written)
        throw new Error(
          `${fileTreeCommandName(command.id)}'s default ${JSON.stringify(written)} is not in the canonical form ${JSON.stringify(printKeys(keys))}`,
        );
      return {
        keys,
        place: FILES_PLACE,
        command: fileTreeCommandName(command.id),
        args: [],
        source: "default",
      };
    }),
  );
}

/** `pane` lines' default keys (`PANE_DEFAULT_KEYS`), in `global`. */
function paneDefaults(): readonly Binding[] {
  return PANE_DEFAULT_KEYS.map((one) => {
    const keys = parseKeys(one.keys);
    if (printKeys(keys) !== one.keys)
      throw new Error(
        `pane ${one.args.join(" ")}'s default ${JSON.stringify(one.keys)} is not in the canonical form ${JSON.stringify(printKeys(keys))}`,
      );
    const problem = paneArgsProblem(one.command, one.args);
    if (problem !== undefined)
      throw new Error(`the default ${one.keys}: ${problem}`);
    return {
      keys,
      place: "global" as const,
      command: one.command,
      args: one.args,
      source: "default",
    };
  });
}

function commandDefaults(platform: BindingPlatform): readonly Binding[] {
  return COMMANDS.flatMap((command) =>
    command.defaultKeys.flatMap((spec): Binding[] => {
      const one =
        typeof spec === "string"
          ? { keys: spec, in: ["global"] as const, on: undefined }
          : spec;
      if (one.on !== undefined && one.on !== platform) return [];
      const keys = parseKeys(one.keys);
      if (printKeys(keys) !== one.keys)
        throw new Error(
          `${command.id}'s default ${JSON.stringify(one.keys)} is not in the canonical form ${JSON.stringify(printKeys(keys))}`,
        );
      return one.in.map((place) => ({
        keys,
        place,
        command: command.id,
        args: [],
        source: "default",
      }));
    }),
  );
}

// ---- reading and checking the person's table -----------------------------------

export interface KeybindingProblem {
  readonly code:
    | "invalid_key"
    | "unknown_place"
    | "unknown_command"
    | "misplaced_command"
    | "invalid_args"
    | "duplicate_key"
    | "conflicting_keys";
  /** The config path: `keybindings[3].keys`. */
  readonly path: string;
  /** What is wrong, in words. */
  readonly detail: string;
}

/**
 * Commands DevHub no longer has, and what took their place: a binding of
 * one is refused naming it (no alias).
 */
const RETIRED_COMMANDS: Readonly<Record<string, string>> = {
  show_review:
    "show_review went with DevHub's own レビュー tab: bind show_page:statiolake/review-relay instead",
};

/** The person's entries, each read into a binding per place, with what is wrong with each. */
export function readKeybindings(specs: readonly KeybindingSpec[]): {
  readonly bindings: readonly Binding[];
  readonly problems: readonly KeybindingProblem[];
} {
  const bindings: Binding[] = [];
  const problems: KeybindingProblem[] = [];
  specs.forEach((spec, index) => {
    const at = `keybindings[${String(index)}]`;
    const bad = (
      code: KeybindingProblem["code"],
      field: string,
      detail: string,
    ) => problems.push({ code, path: `${at}.${field}`, detail });
    let keys: Key[];
    try {
      keys = parseKeys(spec.keys);
    } catch (error) {
      bad("invalid_key", "keys", (error as Error).message);
      return;
    }
    if (keys.length === 0) {
      bad("invalid_key", "keys", "no keys");
      return;
    }
    if (spec.in.length === 0) {
      bad("unknown_place", "in", "names no place");
      return;
    }
    const unknown = spec.in.filter((p) => !PLACES.has(p));
    if (unknown.length > 0) {
      bad(
        "unknown_place",
        "in",
        `${unknown.join(", ")} is no place (${[...PLACES].join(", ")})`,
      );
      return;
    }
    const places = spec.in as readonly Place[];
    if (spec.command !== "") {
      const owner = commandOwner(spec.command);
      if (owner === undefined) {
        bad(
          "unknown_command",
          "command",
          RETIRED_COMMANDS[spec.command] ??
            `${spec.command} is no command (DevHub's, ext:<owner/repo>:<id>, user:<id>, keys, or the Editor's <kind>:<id>)`,
        );
        return;
      }
      // `files` holds the tree's commands only: it runs them on its row.
      const filesOnly =
        owner === "files"
          ? places.filter((p) => p !== FILES_PLACE)
          : places.filter((p) => p === FILES_PLACE);
      if (filesOnly.length > 0) {
        bad(
          "misplaced_command",
          "in",
          owner === "files"
            ? `${spec.command} is the file tree's: it is bound in ${FILES_PLACE}, not in ${filesOnly.join(", ")}`
            : `${FILES_PLACE} holds the file tree's commands (files:<id>) only, not ${spec.command}`,
        );
        return;
      }
      if (owner === "editor") {
        const outside = places.filter((p) => !isEditorMode(p));
        if (outside.length > 0) {
          bad(
            "misplaced_command",
            "in",
            `${spec.command} is the Editor's: it is bound in the Editor's modes (${EDITOR_MODES.join(", ")}), not in ${outside.join(", ")}`,
          );
          return;
        }
      }
      if (spec.command === KEYS_COMMAND) {
        if (spec.args.length !== 1) {
          bad(
            "invalid_args",
            "args",
            "keys takes one argument: the keys to type",
          );
          return;
        }
        try {
          parseFedKeys(spec.args[0]);
        } catch (error) {
          bad("invalid_args", "args", (error as Error).message);
          return;
        }
      } else if (isPaneCommandName(spec.command)) {
        // Read as the `:` line and `devhub --tell` read the same words.
        const problem = paneArgsProblem(spec.command, spec.args);
        if (problem !== undefined) {
          bad("invalid_args", "args", problem);
          return;
        }
      } else if (owner !== "extension" && spec.args.length > 0) {
        bad("invalid_args", "args", `${spec.command} takes no arguments`);
        return;
      }
    } else if (spec.args.length > 0) {
      bad(
        "invalid_args",
        "args",
        `an entry that removes a binding has no arguments`,
      );
      return;
    }
    for (const place of places)
      bindings.push({
        keys,
        place,
        command: spec.command,
        args: spec.args,
        source: at,
      });
  });
  return { bindings, problems };
}

const id = (keys: readonly Key[]) => keys.join("\u0000");

/** Whether one key sequence is a prefix of the other, or the same. */
function overlaps(a: readonly Key[], b: readonly Key[]): boolean {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Keys and where they came from, as a problem says them. */
function said(binding: Binding): string {
  const what = binding.command === "" ? "nothing" : binding.command;
  return `${printKeys(binding.keys)} (${what}, ${binding.source === "default" ? "DevHub's default" : binding.source}) in ${binding.place}`;
}

/**
 * The table in one place, after the person's word: each default the
 * person's binding of the same keys in the same place replaced (or, with
 * `""`, removed), then theirs. Pure; `MainKeymap` and the Editor read it.
 */
export function placeTable(
  defaults: readonly Binding[],
  person: readonly Binding[],
  place: Place,
): Binding[] {
  const mine = person.filter((b) => b.place === place);
  const replaced = new Set(mine.map((b) => id(b.keys)));
  return [
    ...defaults.filter((b) => b.place === place && !replaced.has(id(b.keys))),
    ...mine.filter((b) => b.command !== ""),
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
      const theirs = [a, b].find((x) => x.source !== "default");
      if (theirs === undefined) continue;
      const same = a.keys.length === b.keys.length;
      problems.push({
        code:
          same && a.place === b.place ? "duplicate_key" : "conflicting_keys",
        path: `${theirs.source}.keys`,
        detail: same
          ? `${said(a)} and ${said(b)} are the same keys`
          : `${said(a)} and ${said(b)}: one is a prefix of the other, so one could never run${
              a.source === "default" || b.source === "default"
                ? ` (remove DevHub's with command = "" on its keys first)`
                : ""
            }`,
      });
    }
  }
  return problems;
}

/**
 * Everything wrong with the person's table that main can tell, all of it:
 * what does not read, and the conflicts in `global` and the regions. The
 * Editor's modes are checked by the Editor, which knows its entries.
 */
export function checkKeybindings(
  specs: readonly KeybindingSpec[],
  platform: BindingPlatform,
): readonly KeybindingProblem[] {
  const read = readKeybindings(specs);
  const defaults = defaultBindings(platform);
  const problems = [...read.problems];
  // Two of the person's own on the same keys in one place are a conflict
  // like any other (`placeTable` keeps both): said once, as one.
  const seen = new Set<string>();
  const global = placeTable(defaults, read.bindings, "global");
  const pairs = [
    global,
    ...REGIONS.map((r) => [
      ...global,
      ...placeTable(defaults, read.bindings, r),
    ]),
    // The tree sees what main's layer leaves it: `global`'s and the
    // `editor` region's are taken first.
    [
      ...global,
      ...placeTable(defaults, read.bindings, "editor"),
      ...placeTable(defaults, read.bindings, FILES_PLACE),
    ],
  ];
  for (const set of pairs)
    for (const p of conflicts(set)) {
      const key = `${p.path}\u0000${p.detail}`;
      if (seen.has(key)) continue;
      seen.add(key);
      problems.push(p);
    }
  return problems;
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
  private readonly byPlace = new Map<Place, readonly Binding[]>();
  /** Every binding main's layer takes, for lists (the help, Settings). */
  readonly bindings: readonly Binding[];

  constructor(specs: readonly KeybindingSpec[], platform: BindingPlatform) {
    const read = readKeybindings(specs);
    const defaults = defaultBindings(platform);
    const all: Binding[] = [];
    for (const place of ["global", ...REGIONS] as const) {
      const table = placeTable(defaults, read.bindings, place);
      this.byPlace.set(place, table);
      all.push(...table);
    }
    this.bindings = all;
  }

  /** `keys` typed with the keyboard in `region` (none: a page that is not the window's document). */
  lookup(keys: readonly Key[], region: Region | undefined): MainLookup {
    const tables = [
      this.byPlace.get("global") ?? [],
      region === undefined ? [] : (this.byPlace.get(region) ?? []),
    ];
    let prefix = false;
    for (const table of tables)
      for (const binding of table) {
        if (!overlaps(binding.keys, keys)) continue;
        if (binding.keys.length === keys.length)
          return { kind: "binding", binding };
        if (binding.keys.length > keys.length) prefix = true;
      }
    return prefix ? { kind: "prefix" } : { kind: "none" };
  }
}

/** Every key sequence that reaches one DevHub command in `bindings`, written on screen. */
export function keysForCommand(
  bindings: readonly Binding[],
  command: string,
): readonly string[] {
  // One key bound in several places is one key to the person.
  return [
    ...new Set(
      bindings
        .filter((b) => b.command === command)
        .map((b) => describeKeys(b.keys)),
    ),
  ];
}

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
    const line = [binding.command, ...binding.args].join(" ");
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
  if (bound.length === 0) return name;
  return `${name} (${bound.map((k) => displayKeys(k, platform)).join(" · ")})`;
}

/**
 * The lines bound to keys that are no command of the registry (`pane …`,
 * `term …`, a `user:` command), each once with every key that runs it: the
 * help's rows for them, named by the line the `:` line takes.
 */
export function boundLines(
  bindings: readonly Binding[],
  isCommand: (id: string) => boolean,
): readonly { readonly line: string; readonly keys: readonly string[] }[] {
  const rows = new Map<string, Set<string>>();
  for (const binding of bindings) {
    if (isCommand(binding.command)) continue;
    const line = [binding.command, ...binding.args].join(" ");
    const keys = rows.get(line) ?? new Set<string>();
    keys.add(describeKeys(binding.keys));
    rows.set(line, keys);
  }
  return [...rows].map(([line, keys]) => ({ line, keys: [...keys] }));
}

/** Keys as a person reads them on screen (`⌘Q ⇧N`). */
export function describeKeys(keys: readonly Key[]): string {
  return formatKeys(printKeys(keys));
}

/**
 * What the Editor resolves (`EditorKeybindingsWire`): the person's bindings
 * in its modes, `global`'s and the `editor` region's, whose keys main
 * takes first, and the file tree's table (`files`: DevHub's defaults after
 * the person's word, `placeTable`).
 */
export function editorKeybindingsWire(
  specs: readonly KeybindingSpec[],
  keymap: MainKeymap,
): {
  readonly bindings: readonly {
    readonly keys: string;
    readonly place: EditorMode;
    readonly command: string;
    readonly args: readonly string[];
    readonly source: string;
  }[];
  readonly taken: readonly {
    readonly keys: string;
    readonly command: string;
    readonly source: string;
  }[];
  readonly files: readonly {
    readonly keys: string;
    readonly command: string;
    readonly source: string;
  }[];
} {
  const read = readKeybindings(specs);
  return {
    bindings: read.bindings.flatMap((b) =>
      isEditorMode(b.place)
        ? [
            {
              keys: printKeys(b.keys),
              place: b.place,
              command: b.command,
              args: b.args,
              source: b.source,
            },
          ]
        : [],
    ),
    // Main's layer takes `global`'s and the `editor` region's first.
    taken: keymap.bindings
      .filter((b) => b.place === "global" || b.place === "editor")
      .map((b) => ({
        keys: printKeys(b.keys),
        command: b.command,
        source: b.source,
      })),
    files: placeTable(filesDefaults(), read.bindings, FILES_PLACE).map((b) => ({
      keys: printKeys(b.keys),
      command: b.command,
      source: b.source,
    })),
  };
}
