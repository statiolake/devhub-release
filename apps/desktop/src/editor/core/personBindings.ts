/**
 * The person's bindings in the Editor's keymap (`docs/keybindings.md`): each
 * put in the tables of its mode, or left out and said why.
 */

import { ok, refused, type Result } from "../../model/result";
import { sequenceId, beginningsOf } from "../../model/keySequence";
import { failureText } from "../../model/failure";
import { entryName, type NamedEntryKind } from "./entryKeys";
import {
  ACT_KEYS,
  ESCAPE_KEYS,
  isPlainChar,
  printKeys,
  isEntryMark,
} from "./keys";
import {
  type BoundTo,
  type FeedPart,
  type Keymap,
  type KeymapMode,
  RESERVED,
} from "./parser";
import {
  KEYS_COMMAND,
  commandOwner,
  editorCommandOf,
  parseFedKeys,
  type EditorBinding,
  bindingSourceSaid,
  ONE_BEGINS_OTHER,
  UNBIND_IT,
  unbinds,
} from "../../model/keybindings";
import { isTyping, type Key } from "./types";
import {
  KeymapTable,
  bindingOf,
  entryModes,
  lookupIn,
  type KeyedEntry,
  type Tables,
  BARE_MODES,
} from "./keymapTables";
import type { Entry } from "./registry";
import { noSuchCommand } from "../../model/noSuchCommand";

const CLEAR_IT_FIRST = `先に、そちらを ${UNBIND_IT}`;

/** What is read of a binding whose keys main's layer takes before the Editor. */
export type BoundKeys = Pick<EditorBinding, "keys" | "command" | "source">;

type Resolved =
  | {
      readonly kind: "add";
      readonly binding: BoundTo;
    }
  | { readonly kind: "remove" };

type FindEntry = (kind: string, id: string) => Entry | undefined;

export type KeyedKind = NamedEntryKind | "motion" | "operator";

export interface PersonKeymap {
  readonly keymap: Keymap;
  readonly problems: readonly string[];
  /** The keys pressed for the entry `id` of `kind` in normal mode, as they are written, the person's own first. */
  readonly keysOf: (kind: KeyedKind, id: string) => readonly string[];
}

/** The acts' own keys: a menu types them, no keyboard does. */
const NEVER_PRESSED: ReadonlySet<string> = new Set(Object.values(ACT_KEYS));

export function withPersonBindings(
  base: Tables,
  find: FindEntry,
  person: readonly EditorBinding[],
  taken: readonly BoundKeys[],
): PersonKeymap {
  const modes = new Map(
    [...base.modes].map(([m, t]) => [m, t.clone()] as const),
  );
  const extras = new Map(
    [...base.extras].map(([id, t]) => [id, t.clone()] as const),
  );
  const problems: string[] = [];
  for (const b of person) {
    const problem = bindPerson(b, find, modes, extras);
    if (problem !== undefined)
      problems.push(
        `${bindingSourceSaid(b.source)}: ${b.place} の ${printKeys(b.keys)}: ${problem}`,
      );
  }
  // Keys main's layer takes never reach the Editor: what the person
  // bound on one, either side, is said (DevHub's own defaults on both
  // sides are kept apart by a test).
  const takenFirst = new Map<Key, BoundKeys>();
  for (const t of taken)
    if (!takenFirst.has(t.keys[0])) takenFirst.set(t.keys[0], t);
  const named: [string, KeymapTable][] = [
    ...[...modes].map(([m, t]) => [m, t] as [string, KeymapTable]),
    ...[...extras].map(
      ([id, t]) => [`オペレータの後 (${id})`, t] as [string, KeymapTable],
    ),
  ];
  for (const [name, t] of named)
    for (const { keys, list } of t.bindings.values()) {
      const by = keys.map((k) => takenFirst.get(k)).find((x) => x);
      if (by === undefined) continue;
      const mine = list.find((c) => c.person === true);
      if (mine === undefined && by.source.kind === "default") continue;
      problems.push(
        `${mine?.source ?? bindingSourceSaid(by.source)}: ${name} の ${printKeys(keys)} (${list[0].source}) はエディタに届きません。DevHub が先に ${by.keys[0]} を ${by.command} として受け取ります (${bindingSourceSaid(by.source)})`,
      );
    }
  const tables: Tables = { modes, extras };
  return {
    keysOf: (kind, id) =>
      [...modes.get("normal")!.bindings.values()]
        .flatMap(({ keys, list }) => {
          const row = list.find(
            ({ binding }) => binding.kind === kind && binding.id === id,
          );
          return row === undefined
            ? []
            : [[keys, row.person === true] as const];
        })
        .sort(([, a], [, b]) => Number(b) - Number(a))
        .map(([keys]) => printKeys(keys))
        .filter((keys) => !takenFirst.has(keys) && !NEVER_PRESSED.has(keys)),
    keymap: {
      lookup: (mode, keys, context) =>
        lookupIn(context.noremap === true ? base : tables, mode, keys, context),
    },
    problems,
  };
}

function bindPerson(
  b: EditorBinding,
  find: FindEntry,
  modes: Map<KeymapMode, KeymapTable>,
  extras: Map<string, KeymapTable>,
): string | undefined {
  const mode = b.place;
  const read = resolvePerson(b, find, mode);
  if (read.kind === "refused") return read.refusal;
  const resolved = read.value;
  const keys = b.keys;
  const pseudo = keys.find(isEntryMark);
  if (pseudo !== undefined)
    return `${pseudo} は項目の目印で、押されるキーではありません`;
  const cancel = keys.find((k) => ESCAPE_KEYS.includes(k));
  if (cancel !== undefined)
    return `${cancel} は入力の途中を取り消すエディタ自身のキーなので、割り当てられません`;
  if (RESERVED[mode].includes(keys[0]))
    return `${keys[0]} は ${b.place} モードの文法のキー (回数、レジスタ、動きの種類の指定、テキストオブジェクトの i / a) なので、割り当ての始まりにできません`;
  if ((mode === "completion" || isTyping(mode)) && isPlainChar(keys[0]))
    return `${b.place} モードではふつうの文字はそのまま入力されるので、割り当ての始まりにできません (続きを時間で待つキーはありません)`;

  // Where it goes: after an operator whose keys begin these (`ds`
  // after `d`), as DevHub's own entries are; a motion's keys stand alone.
  const normal = modes.get("normal") as KeymapTable;
  let table = modes.get(mode) as KeymapTable;
  let rest = keys;
  let after: string | undefined;
  const continues =
    mode === "normal" &&
    !(resolved.kind === "add" && resolved.binding.kind === "motion");
  if (continues) {
    for (const beginning of beginningsOf(keys)) {
      const op = normal.bindings
        .get(sequenceId(beginning))
        ?.list.find((c) => c.binding.kind === "operator");
      if (op && op.binding.kind === "operator") {
        after = op.binding.id;
        rest = keys.slice(beginning.length);
        const t = extras.get(after) ?? new KeymapTable();
        extras.set(after, t);
        table = t;
        break;
      }
    }
  }
  const removed = table.remove(rest);
  if (resolved.kind === "remove")
    return removed
      ? undefined
      : "そこではこのキーに何も割り当てられていないので、消すものがありません";

  const where =
    after === undefined ? `${b.place} モード` : `オペレータ ${after} の後`;
  const id = sequenceId(rest);
  const shorter = table.shorter(rest);
  if (shorter !== undefined)
    return `${where}では、このキーの始まりに ${shorter} が割り当てられているので、このキーは打てません。${CLEAR_IT_FIRST}`;
  const longer = table.prefixes.get(id);
  if (longer !== undefined)
    return `${where}では、このキーが ${longer} のキーの始まりなので、${longer} が打てなくなります。${CLEAR_IT_FIRST}`;
  // While the completion menu shows, its table is looked up before
  // insert mode's: neither may be a prefix of the other (the same keys
  // may be in both).
  if (mode === "completion" || mode === "insert") {
    const beside = mode === "completion" ? "insert" : "completion";
    const other = modes.get(beside) as KeymapTable;
    const clash = other.clash(rest);
    if (clash !== undefined)
      return `${beside} モードの ${clash} とは、${ONE_BEGINS_OTHER}です。${b.place} モードと一緒に引くので、両方は割り当てられません`;
  }
  // While an operator waits, what follows it is looked up before the
  // motions: neither may be a prefix of the other.
  if (mode === "operator" || after !== undefined) {
    const others =
      after !== undefined
        ? [modes.get("operator") as KeymapTable]
        : [...extras.values()];
    for (const other of others) {
      const clash = other.clash(rest);
      if (clash !== undefined)
        return `オペレータの続きを待つ間の ${clash} とは、${ONE_BEGINS_OTHER}なので、両方は割り当てられません`;
    }
  }
  table.add(rest, {
    binding: resolved.binding,
    source: bindingSourceSaid(b.source),
    person: true,
  });
  return undefined;
}

function resolvePerson(
  b: EditorBinding,
  find: FindEntry,
  mode: KeymapMode,
): Result<Resolved> {
  if (unbinds(b)) return ok({ kind: "remove" });
  if (b.command === KEYS_COMMAND) {
    let parts: readonly FeedPart[];
    try {
      parts = parseFedKeys(b.args[0] ?? "").map(
        (p): FeedPart => (p.kind === "keys" ? { ...p, noremap: true } : p),
      );
    } catch (error) {
      return refused(failureText(error));
    }
    return ok({ kind: "add", binding: { kind: "feed", parts } });
  }
  const owner = commandOwner(b.command);
  if (owner === "devhub" || owner === "extension") {
    return ok({
      kind: "add",
      binding: {
        kind: "feed",
        parts: [{ kind: "command", command: b.command, args: b.args }],
      },
    });
  }
  const named = editorCommandOf(b.command);
  if (named === undefined) return refused(noSuchCommand(b.command));
  const entry = find(named.kind, named.id);
  if (entry === undefined)
    return refused(`エディタに ${entryName(named)} はありません`);
  // An insert mode command is the menu's too (`completion`: insert mode
  // while it shows).
  const placed = (
    modes: readonly string[],
    one: KeyedEntry,
  ): Result<Resolved> =>
    modes.includes(mode) || (mode === "completion" && modes.includes("insert"))
      ? ok({ kind: "add", binding: bindingOf(one) })
      : refused(
          `${b.command} は ${modes.join(", ")} モードのコマンドなので、${b.place} には割り当てられません`,
        );
  switch (entry.kind) {
    case "motion":
    case "operator":
    case "action":
    case "alias":
      return placed(entryModes(entry), entry);
    case "textObject":
      // Bound on keys of its own it stands alone, as a bare object does
      // (`gn`): its inner kind.
      return placed(BARE_MODES, entry);
    case "insert":
      // One of the menu's own is an insert mode command too.
      return placed(
        [
          ...entryModes(entry),
          ...(entry.modes?.includes("completion") === true ? ["insert"] : []),
        ],
        entry,
      );
    default:
      return refused(`${b.command} はキーに割り当てるコマンドではありません`);
  }
}
