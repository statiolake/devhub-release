/**
 * The person's bindings in the Editor's keymap (`docs/keybindings.md`): each
 * put in the tables of its mode, or left out and said why.
 */

import { keysOfSequence, sequenceId } from "../../model/keySequence";
import { failureText } from "../../model/failure";
import { entryName } from "./entryKeys";
import {
  ACT_KEYS,
  CHAR_KEY,
  COMMIT_KEY,
  ESCAPE_KEYS,
  isPlainChar,
  printKeys,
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
} from "../../model/keybindings";
import type { Key } from "./types";
import {
  Table,
  bindingOf,
  entryModes,
  lookupIn,
  type Tables,
} from "./keymapTables";
import type { CharCount, Entry } from "./registry";
import { noSuchCommand } from "../../model/noSuchCommand";

/** What is read of a binding whose keys main's layer takes before the Editor. */
export type BoundKeys = Pick<EditorBinding, "keys" | "command" | "source">;

/** What a person's binding resolves to: a binding to add, or a removal. */
type Resolved =
  | {
      readonly kind: "add";
      readonly binding: BoundTo;
      readonly chars?: CharCount;
    }
  | { readonly kind: "remove" };

/** An entry by its kind and id, if there is one. */
type FindEntry = (kind: string, id: string) => Entry | undefined;

/** The keymap with the person's bindings, what is left out of it, and an action's keys in it. */
export interface PersonKeymap {
  readonly keymap: Keymap;
  readonly problems: readonly string[];
  /** The keys pressed for the action, the motion or the alias `id` in normal mode, as they are written, the person's own first. */
  readonly keysOf: (
    kind: "action" | "motion" | "alias",
    id: string,
  ) => readonly string[];
}

/** The acts' own keys: a menu types them, no keyboard does. */
const NEVER_PRESSED: ReadonlySet<string> = new Set(Object.values(ACT_KEYS));

/** The keymap `base` with the person's bindings (`Registry.withBindings`); `find`: an entry by its kind and id. */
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
  const named: [string, Table][] = [
    ...[...modes].map(([m, t]) => [m, t] as [string, Table]),
    ...[...extras].map(
      ([id, t]) => [`オペレータの後 (${id})`, t] as [string, Table],
    ),
  ];
  for (const [name, t] of named)
    for (const [id, list] of t.bindings) {
      const keys = keysOfSequence(id);
      const by = keys.map((k) => takenFirst.get(k)).find((x) => x);
      if (by === undefined) continue;
      const mine = list.find((c) => c.person === true);
      if (mine === undefined && by.source === "default") continue;
      problems.push(
        `${mine?.source ?? bindingSourceSaid(by.source)}: ${name} の ${printKeys(keys)} (${list[0].source}) はエディタに届きません。DevHub が先に ${by.keys[0]} を ${by.command} として受け取ります (${bindingSourceSaid(by.source)})`,
      );
    }
  const tables: Tables = { modes, extras };
  return {
    keysOf: (kind, id) =>
      [...modes.get("normal")!.bindings]
        .flatMap(([keys, list]) => {
          const row = list.find(
            ({ binding }) => binding.kind === kind && binding.id === id,
          );
          return row === undefined
            ? []
            : [[keys, row.person === true] as const];
        })
        .sort(([, a], [, b]) => Number(b) - Number(a))
        .map(([keys]) => printKeys(keysOfSequence(keys)))
        .filter((keys) => !takenFirst.has(keys) && !NEVER_PRESSED.has(keys)),
    keymap: {
      lookup: (mode, keys, context) =>
        lookupIn(context.noremap === true ? base : tables, mode, keys, context),
    },
    problems,
  };
}

/** Put one of the person's bindings in `modes` / `extras`; what is wrong with it, if anything. */
function bindPerson(
  b: EditorBinding,
  find: FindEntry,
  modes: Map<KeymapMode, Table>,
  extras: Map<string, Table>,
): string | undefined {
  const mode = b.place;
  const resolved = resolvePerson(b, find, mode);
  if (typeof resolved === "string") return resolved;
  const keys = b.keys;
  const pseudo = keys.find((k) => k === CHAR_KEY || k === COMMIT_KEY);
  if (pseudo !== undefined)
    return `${pseudo} は項目の目印で、押されるキーではありません`;
  const cancel = keys.find((k) => ESCAPE_KEYS.includes(k));
  if (cancel !== undefined)
    return `${cancel} は入力の途中を取り消すエディタ自身のキーなので、割り当てられません`;
  if (RESERVED[mode].includes(keys[0]))
    return `${keys[0]} は ${b.place} モードの文法のキー (回数、レジスタ、動きの種類の指定、テキストオブジェクトの i / a) なので、割り当ての始まりにできません`;
  if (
    (mode === "insert" || mode === "completion" || mode === "replace") &&
    isPlainChar(keys[0])
  )
    return `${b.place} モードではふつうの文字はそのまま入力されるので、割り当ての始まりにできません (続きを時間で待つキーはありません)`;

  // Where it goes: after an operator whose keys begin these (`ds`
  // after `d`), as DevHub's own entries are; a motion's keys stand alone.
  const normal = modes.get("normal") as Table;
  let table = modes.get(mode) as Table;
  let rest = keys;
  let after: string | undefined;
  const continues =
    mode === "normal" &&
    !(resolved.kind === "add" && resolved.binding.kind === "motion");
  if (continues) {
    for (let i = 1; i < keys.length && after === undefined; i++) {
      const op = normal.bindings
        .get(sequenceId(keys.slice(0, i)))
        ?.find((c) => c.binding.kind === "operator");
      if (op && op.binding.kind === "operator") {
        after = op.binding.id;
        rest = keys.slice(i);
        const t = extras.get(after) ?? new Table();
        extras.set(after, t);
        table = t;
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
    return `${where}では、このキーの始まりに ${shorter} が割り当てられているので、このキーは打てません。先に、そちらを command = "" で消してください`;
  const longer = table.prefixes.get(id);
  if (longer !== undefined)
    return `${where}では、このキーが ${longer} のキーの始まりなので、${longer} が打てなくなります。先に、そちらを command = "" で消してください`;
  // While the completion menu shows, its table is looked up before
  // insert mode's: neither may be a prefix of the other (the same keys
  // may be in both).
  if (mode === "completion" || mode === "insert") {
    const other = modes.get(
      mode === "completion" ? "insert" : "completion",
    ) as Table;
    const clash = other.shorter(rest) ?? other.prefixes.get(id);
    if (clash !== undefined)
      return `${mode === "completion" ? "insert" : "completion"} モードの ${clash} とは、一方のキーがもう一方の始まりです。${b.place} モードと一緒に引くので、両方は割り当てられません`;
  }
  // While an operator waits, what follows it is looked up before the
  // motions: neither may be a prefix of the other.
  if (mode === "operator" || after !== undefined) {
    const others =
      after !== undefined
        ? [modes.get("operator") as Table]
        : [...extras.values()];
    for (const other of others) {
      const clash = other.shorter(rest) ?? other.prefixes.get(id);
      if (clash !== undefined)
        return `オペレータの続きを待つ間の ${clash} とは、一方のキーがもう一方の始まりなので、両方は割り当てられません`;
    }
  }
  table.add(rest, {
    binding: resolved.binding,
    chars: resolved.chars,
    source: bindingSourceSaid(b.source),
    person: true,
  });
  return undefined;
}

/** What one of the person's bindings binds, or what is wrong with it. */
function resolvePerson(
  b: EditorBinding,
  find: FindEntry,
  mode: KeymapMode,
): Resolved | string {
  if (b.command === "") return { kind: "remove" };
  if (b.command === KEYS_COMMAND) {
    let parts: readonly FeedPart[];
    try {
      parts = parseFedKeys(b.args[0] ?? "").map(
        (p): FeedPart => (p.kind === "keys" ? { ...p, noremap: true } : p),
      );
    } catch (error) {
      return failureText(error);
    }
    return { kind: "add", binding: { kind: "feed", parts } };
  }
  const owner = commandOwner(b.command);
  if (owner === "devhub" || owner === "extension") {
    return {
      kind: "add",
      binding: {
        kind: "feed",
        parts: [{ kind: "command", command: b.command, args: b.args }],
      },
    };
  }
  const named = editorCommandOf(b.command);
  if (named === undefined) return noSuchCommand(b.command);
  const entry = find(named.kind, named.id);
  if (entry === undefined) return `エディタに ${entryName(named)} はありません`;
  // An insert mode command is the menu's too (`completion`: insert mode
  // while it shows).
  const misplaced = (modes: readonly string[]) =>
    modes.includes(mode) || (mode === "completion" && modes.includes("insert"))
      ? undefined
      : `${b.command} は ${modes.join(", ")} モードのコマンドなので、${b.place} には割り当てられません`;
  switch (entry.kind) {
    case "motion": {
      const no = misplaced(entryModes(entry));
      if (no !== undefined) return no;
      return {
        kind: "add",
        binding: bindingOf(entry),
        chars: entry.chars,
      };
    }
    case "textObject": {
      // Bound on keys of its own it stands alone, as a bare object does
      // (`gn`): its inner kind.
      const no = misplaced(["operator", "visual"]);
      if (no !== undefined) return no;
      return { kind: "add", binding: bindingOf(entry) };
    }
    case "operator": {
      const no = misplaced(entryModes(entry));
      if (no !== undefined) return no;
      return {
        kind: "add",
        binding: bindingOf(entry),
        chars: entry.charsAfterTarget,
      };
    }
    case "action": {
      const no = misplaced(entryModes(entry));
      if (no !== undefined) return no;
      return {
        kind: "add",
        binding: bindingOf(entry),
        chars: entry.chars,
      };
    }
    case "insert": {
      // One of the menu's own is an insert mode command too.
      const no = misplaced([
        ...entryModes(entry),
        ...(entry.modes?.includes("completion") === true ? ["insert"] : []),
      ]);
      if (no !== undefined) return no;
      return {
        kind: "add",
        binding: bindingOf(entry),
        chars: entry.chars,
      };
    }
    case "alias": {
      const no = misplaced(entryModes(entry));
      if (no !== undefined) return no;
      return {
        kind: "add",
        binding: bindingOf(entry),
      };
    }
    default:
      return `${b.command} はキーに割り当てるコマンドではありません`;
  }
}
