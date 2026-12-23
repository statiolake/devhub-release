/**
 * Editing a TOML document in place.
 *
 * `settings.toml` is a file a person writes and keeps: they group things their
 * way, leave comments explaining a choice, and expect to still recognise it
 * after DevHub has written to it. A save that re-serialises the whole document
 * destroys all of that — the file still means the same thing, but it is no
 * longer theirs.
 *
 * So a save rewrites only the spans that changed, over a real TOML CST: parse
 * the file, find the exact source range of each value, and splice. Anything
 * nobody edited (comments, blank lines, key order, inline-vs-standard table
 * style, alignment) is never touched, because it is never re-rendered.
 *
 * The rules, in one place. Each holds for a key however its path is spelled,
 * by a heading, with dots or inside the braces of an inline table: what
 * changes is found by the path a key resolves to.
 *
 * - A value that is unchanged is left exactly as written, even if this module
 *   would have rendered it differently.
 * - A value that changed replaces only itself; its key, its spacing and its
 *   trailing comment stay. A list or an inline table replaces only what of it
 *   changed.
 * - A key that is new goes after the last one of its table, written as that
 *   one is: under the heading, with the same dots, between the same braces. A
 *   table that is only its sub-tables' headings gets a heading for it.
 * - A key that is gone takes its whole line with it, including a comment that
 *   is only about that line. A key spelled as a `[heading]` is the same key:
 *   it takes its heading, everything under it, and the comment lines written
 *   immediately above it. The document is what `desired` says and nothing
 *   else — a heading nobody claims is an entry that comes back on the next
 *   read. A `[heading]` stays when its last key goes; a table that is only
 *   the dots of its keys goes with the last of them.
 * - A list changes entry by entry (`align`), whether its entries are
 *   `[[blocks]]` or elements of an array, and whether they have an `id` or
 *   not. An entry that did not change is not touched, one that changed
 *   changes where it is written, one that moved takes its own text and
 *   comments with it, changed or not, and one that is gone takes its own
 *   block or line and nothing else.
 * - A comment goes only with the key or the entry it is on, or touches from
 *   above when that is a heading or an entry of a list. Every other one stays,
 *   in a list or a table that is empty now too.
 * - An array of tables has two spellings — a run of `[[key]]` blocks, or one
 *   inline `key = [ { … } ]` — and the document's own spelling wins. An empty
 *   array has no block spelling at all, so `key = []` is the empty marker
 *   rather than a choice of spelling: emptying an array removes every block
 *   *and* writes `key = []`, and refilling it takes the blocks back (not where
 *   a comment is on it, or where a heading cannot stand). The key is still
 *   written because `desired` says it is there, and a reader that tells an
 *   absent key from an empty one (DevHub's loader does — an absent
 *   `workspace_sources` means the defaults) would otherwise read back
 *   something nobody asked for. Writing one spelling without removing the
 *   other is how a document ends up defining the same key twice, which is not
 *   TOML at all.
 *
 * What a document is to say is its caller's: a default a save should not
 * write is not in `desired` (`documentToWrite.ts`). That the text says it is
 * made sure of here: it is read back before anyone has it (`readBack`).
 */

import type { AST } from "toml-eslint-parser";
import { type PlacedEntry, align } from "./listAlignment.js";
import { readBack } from "./tomlReadBack.js";
import {
  listEntries,
  parseTomlDocument,
  pathOf,
  type Span,
  lineSpan,
  lineEnd,
  type TomlDocument,
  entriesIn,
  blockSpan,
} from "./tomlSource.js";
import {
  isTable,
  valuesEqual,
  renderKey,
  renderValue,
  type TomlValue,
  isTableList,
} from "./tomlValue.js";
import { samePath, startsWith, type TomlPath } from "./tomlPath.js";

/**
 * A whole block, for a table the document does not have yet: `[path]`, or
 * `[[path]]` for an element of a list (`inList`). A table of nothing but
 * tables has their headings, which say it is there, and none of its own; an
 * element's says that there is one more.
 *
 * A table in it is a block too, an empty one as well: a heading with nothing
 * under it says where the lines go, and `key = {}` would make the
 * `[path.key.more]` somebody adds define the key twice. An array is a value.
 */
function renderBlock(
  path: readonly string[],
  value: TomlValue,
  inList = false,
): string {
  const lines: string[] = [];
  const nested: string[] = [];
  for (const [key, entry] of Object.entries(
    value as Record<string, TomlValue>,
  )) {
    if (isTable(entry)) nested.push(renderBlock([...path, key], entry));
    else lines.push(`${renderKey(key)} = ${renderValue(entry)}`);
  }
  const name = path.map(renderKey).join(".");
  const heading = inList ? `[[${name}]]` : `[${name}]`;
  return [
    ...(inList || lines.length > 0 || nested.length === 0
      ? [[heading, ...lines].join("\n")]
      : []),
    ...nested,
  ].join("\n\n");
}

interface Edit extends Span {
  readonly text: string;
}

/**
 * How a table path is written in a heading.
 *
 * A numeric segment is an element of an array of tables, and TOML has no way
 * to name one by position: `[agent_profiles.env]` means "the `env` of the
 * `[[agent_profiles]]` block most recently opened". So the element's index is
 * dropped from the spelling — and that spelling only says the right thing when
 * the heading is written inside that element's block, which is what
 * `Changes.blocks` is for.
 */
function spelled(path: TomlPath): string[] {
  return path.filter((part): part is string => typeof part === "string");
}

/**
 * A place keys are written in: the top of the document, under a `[heading]`
 * or a `[[heading]]`, or inside an inline table.
 */
interface Body {
  readonly path: TomlPath;
  readonly node: AST.TOMLTopLevelTable | AST.TOMLTable | AST.TOMLInlineTable;
  readonly pairs: readonly Pair[];
}

/** One `key = value`, by the path it resolves to, however much of it its body says and however much the key itself, with dots. */
interface Pair {
  readonly path: TomlPath;
  readonly node: AST.TOMLKeyValue;
  readonly body: Body;
}

/** Every place of the document keys are written in, those inside inline tables and arrays too. */
function bodiesOf(ast: AST.TOMLProgram): readonly Body[] {
  const bodies: Body[] = [];
  const add = (
    path: TomlPath,
    node: Body["node"],
    nodes: readonly AST.TOMLKeyValue[],
  ): void => {
    const pairs: Pair[] = [];
    const body: Body = { path, node, pairs };
    bodies.push(body);
    for (const pair of nodes) {
      const at = pathOf(path, pair);
      pairs.push({ path: at, node: pair, body });
      inside(at, pair.value);
    }
  };
  const inside = (path: TomlPath, value: AST.TOMLContentNode): void => {
    if (value.type === "TOMLInlineTable") add(path, value, value.body);
    if (value.type === "TOMLArray")
      value.elements.forEach((one, index) => {
        inside([...path, index], one);
      });
  };
  const [top] = ast.body;
  add(
    [],
    top,
    top.body.filter((node) => node.type === "TOMLKeyValue"),
  );
  for (const node of top.body)
    if (node.type === "TOMLTable") add(node.resolvedKey, node, node.body);
  return bodies;
}

/** What is to be between two brackets: an entry that is there, or a new one. */
interface Item extends PlacedEntry {
  /** Undefined: as it is written. */
  readonly text: string | undefined;
}

/**
 * An array or an inline table with `items` for entries. One that is gone takes
 * the text that is its own with it, one that moved has it with it, and every
 * other comment stays.
 */
function listed(
  source: string,
  node: AST.TOMLArray | AST.TOMLInlineTable,
  items: readonly Item[],
): string {
  const { head, entries, tail } = entriesIn(source, node);
  const closing = node.range[1] - 1;

  /** What a new entry on a line of its own is indented by. */
  const indent = /[ \t]*$/u.exec(entries[0]?.own ?? "  ")?.[0] ?? "";
  /** The text so far, apart where a comma goes when another entry follows. */
  const parts = [head];
  const say = (text: string): void => {
    parts[parts.length - 1] += text;
  };

  let next = 0;
  /** The comments of nobody above the entries that went or moved, up to `end`. */
  const passTo = (end: number): void => {
    for (; next < end; next += 1)
      if (entries[next].apart.trim() !== "") say(entries[next].apart);
  };
  items.forEach(({ from, stays, text }, index) => {
    const entry = from === undefined ? undefined : entries[from];
    const gap = entry?.gap ?? "";
    let { own, rest } = entry ?? { own: indent, rest: "" };
    if (entry !== undefined && from !== undefined && stays) {
      passTo(from);
      next = from + 1;
      say(entry.apart);
    } else if (parts.at(-1)?.endsWith("\n") === true) {
      if (!rest.endsWith("\n")) rest += "\n";
    } else if (`${own}${gap}${rest}`.trim() !== "") {
      say("\n");
      if (!rest.endsWith("\n")) rest += "\n";
    } else {
      own = " ";
      rest = "";
    }
    // On the bracket's own line, the first has the blank the first had.
    if (index === 0 && !parts[0].endsWith("\n") && own.trim() === "")
      own = entries[0] === undefined ? " " : entries[0].own;
    say(`${own}${text ?? entry?.value ?? ""}${gap}`);
    parts.push(rest);
  });
  passTo(entries.length);
  say(tail);

  if (items.length === 0 && !parts[0].includes("#"))
    return `${source[node.range[0]]}${source[closing]}`;
  if (
    entries.length === 0 &&
    tail === "" &&
    parts.at(-1)?.endsWith("\n") !== true
  )
    say(" ");
  const end = parts.pop() ?? "";
  // The last one has a comma when the last one there had.
  const trails = parts.length > 0 && entries.at(-1)?.hasComma === true;
  return `${parts.join(",")}${trails ? "," : ""}${end}${source[closing]}`;
}

/** `source` from `start` to `end`, with `edits` made to it. */
function edited(source: string, { start, end }: Span, edits: readonly Edit[]) {
  // Back to front, so an earlier edit cannot move a later one's range. At one
  // point, what is taken out or replaced there comes first, and insertions
  // come out in the order they were made — a new key of a block, then a new
  // sub-table after it, then a new block — so the later one is applied first
  // and the earlier one lands in front of it.
  const order = new Map(edits.map((edit, index) => [edit, index]));
  const last = [...edits].sort(
    (left, right) =>
      right.start - left.start ||
      Number(right.end > right.start) - Number(left.end > left.start) ||
      (order.get(right) ?? 0) - (order.get(left) ?? 0),
  );
  let text = source.slice(start, end);
  for (const edit of last)
    text = `${text.slice(0, edit.start - start)}${edit.text}${text.slice(edit.end - start)}`;
  return text;
}

/** What is done to the document beside the keys of its bodies. */
interface Changes {
  /** Blocks taken out, and blocks put between the ones there. */
  readonly edits: Edit[];
  /** New blocks, to go at the end: of the document, or of the element of a list they belong to. */
  readonly blocks: string[];
}

/** Where a new key of a table goes. */
interface Home {
  readonly body: Body;
  /** The key it follows; undefined: it is the first of its body. */
  readonly after: Pair | undefined;
  /** What is before its name, dots included, as the keys beside it have it. */
  readonly prefix: string;
}

/** `name = value`, a key for each value of a table: how a table written with dots gets more. */
function dotted(name: string, value: TomlValue): string[] {
  return isTable(value) && Object.keys(value).length > 0
    ? Object.entries(value).flatMap(([key, one]) =>
        dotted(`${name}.${renderKey(key)}`, one),
      )
    : [`${name} = ${renderValue(value)}`];
}

/**
 * Rewrite `source`, the text of `file`, so it expresses `desired`, changing as
 * little as possible.
 *
 * Anything the two agree about is not touched at all — not re-rendered, not
 * reordered, not reindented — which is what keeps a hand-written config
 * recognisable after a save.
 *
 * What it answers was read back (`readBack`): it says what is `desired`, or
 * this refuses and there is nothing to write.
 */
export function updateTomlDocument(
  source: string,
  desired: Record<string, TomlValue>,
  file = "設定ファイル",
): string {
  // Every line of it ends, so that another can follow it.
  const document = parseTomlDocument(
    source === "" || source.endsWith("\n") ? source : `${source}\n`,
  );
  return readBack(document, desired, changedText(document, desired), file);
}

/**
 * The text of a document changed to say `desired`.
 *
 * What changes is found by the path of each key, and what becomes of each
 * `key = value` is said once, whatever spells its path: a heading, dots, the
 * braces of an inline table. Only the last step asks where it is written: on
 * a line, or between brackets.
 */
function changedText(
  { source, ast, value: current }: TomlDocument,
  desired: Record<string, TomlValue>,
): string {
  const bodies = bodiesOf(ast);
  const headings = ast.body[0].body.filter((node) => node.type === "TOMLTable");

  /** What becomes of the pairs there: a new value, or out; and the keys that follow one, or that a body without any gets. */
  const values = new Map<Pair, string>();
  const gone = new Set<Pair>();
  const added = new Map<Pair | Body, string[]>();

  const bodyAt = (path: TomlPath): Body | undefined =>
    bodies.find((body) => samePath(body.path, path));

  const pairAt = (path: TomlPath): Pair | undefined =>
    bodies
      .find((body) => body.pairs.some((pair) => samePath(pair.path, path)))
      ?.pairs.find((pair) => samePath(pair.path, path));

  /** How many `[[path]]` blocks the document has. */
  const elementsAt = (path: TomlPath): number =>
    headings.filter(
      ({ kind, resolvedKey }) =>
        kind === "array" && samePath(resolvedKey.slice(0, -1), path),
    ).length;

  /**
   * The blocks at or under `path`, each run of them that nothing else is
   * between as one. `[agent_profiles.env]` belongs to the
   * `[[agent_profiles]]` above it: taken out or moved without it, it would be
   * another's, or the document would not parse.
   */
  const blocksUnder = (
    path: TomlPath,
  ): readonly (Span & { readonly last: AST.TOMLTable })[] => {
    const runs: AST.TOMLTable[][] = [];
    let open = false;
    for (const heading of headings) {
      const under = startsWith(heading.resolvedKey, path);
      if (under && open) runs.at(-1)?.push(heading);
      else if (under) runs.push([heading]);
      open = under;
    }
    return runs.map((run) => {
      const last = run[run.length - 1];
      return {
        start: blockSpan(source, run[0]).start,
        end: blockSpan(source, last).end,
        last,
      };
    });
  };

  /**
   * Take out everything at or under `path`, however it is written. A heading
   * left behind is an entry that comes back on the next read, and one whose
   * key is a value now defines it twice, which does not parse.
   */
  const remove = (path: TomlPath, { edits }: Changes): void => {
    // One at or under it goes with its heading, or with the value it is in.
    for (const body of bodies)
      if (!startsWith(body.path, path))
        for (const pair of body.pairs)
          if (startsWith(pair.path, path)) gone.add(pair);
    for (const { start, end } of blocksUnder(path))
      edits.push({ start, end, text: "" });
  };

  /**
   * Where a new key of the table at `path` goes: under its heading or between
   * its braces, after the last one there; for a table written with dots,
   * after the last of its keys, with dots as well. Undefined for one that
   * only the headings of its sub-tables imply.
   */
  const homeOf = (path: TomlPath): Home | undefined => {
    const body = bodyAt(path);
    if (body !== undefined)
      return { body, after: body.pairs.at(-1), prefix: "" };
    const after = bodies
      .filter((one) => one.path.length < path.length)
      .flatMap(({ pairs }) => pairs)
      .filter((pair) => startsWith(pair.path, path))
      .at(-1);
    if (after === undefined) return undefined;
    const { keys } = after.node.key;
    const end = keys[path.length - after.body.path.length - 1].range[1];
    return {
      body: after.body,
      after,
      prefix: `${source.slice(keys[0].range[0], end)}.`,
    };
  };

  /** Whether what goes there is `key = value` whatever the value is: a heading would be another table's. */
  const isInLine = ({ body, prefix }: Home): boolean =>
    prefix !== "" || body.node.type === "TOMLInlineTable";

  /** Put new keys into the table at `path`. */
  const add = (
    path: TomlPath,
    entries: readonly (readonly [string, TomlValue])[],
    { blocks }: Changes,
  ): void => {
    const home = homeOf(path);
    const keys: (readonly [string, TomlValue])[] = [];
    const tables: string[] = [];
    for (const entry of entries) {
      const [key, value] = entry;
      const name = [...spelled(path), key];
      if (home !== undefined && isInLine(home)) keys.push(entry);
      else if (isTable(value)) tables.push(renderBlock(name, value));
      else if (isTableList(value))
        tables.push(...value.map((one) => renderBlock(name, one, true)));
      else keys.push(entry);
    }
    if (keys.length > 0 && home === undefined)
      blocks.push(renderBlock(spelled(path), Object.fromEntries(keys)));
    else if (keys.length > 0 && home !== undefined) {
      const { body, after, prefix } = home;
      const at = after ?? body;
      added.set(at, [
        ...(added.get(at) ?? []),
        ...keys.flatMap(([key, value]) =>
          prefix === ""
            ? [`${renderKey(key)} = ${renderValue(value)}`]
            : dotted(`${prefix}${renderKey(key)}`, value),
        ),
      ]);
    }
    blocks.push(...tables);
  };

  /** The text of the value `node`, at `path`, once it is `want`: what of it stays is as it is written. */
  const changedValue = (
    node: AST.TOMLContentNode,
    path: TomlPath,
    was: unknown,
    want: TomlValue,
    changes: Changes,
  ): string => {
    if (node.type === "TOMLArray" && Array.isArray(want)) {
      const before = listEntries(was);
      return listed(
        source,
        node,
        align(before, want).map(({ from, stays }, index) => ({
          from,
          stays,
          text:
            from === undefined
              ? renderValue(want[index])
              : valuesEqual(before[from], want[index])
                ? undefined
                : changedValue(
                    node.elements[from],
                    [...path, from],
                    before[from],
                    want[index],
                    changes,
                  ),
        })),
      );
    }
    const body = bodyAt(path);
    if (
      node.type === "TOMLInlineTable" &&
      isTable(was) &&
      isTable(want) &&
      body !== undefined
    ) {
      change(path, was, want, changes);
      const news = (after: Pair | Body): Item[] =>
        (added.get(after) ?? []).map((text) => ({
          from: undefined,
          stays: false,
          text,
        }));
      return listed(source, node, [
        ...news(body),
        ...body.pairs.flatMap((pair, from): Item[] => {
          const value = values.get(pair);
          const { range } = pair.node;
          return [
            ...(gone.has(pair)
              ? []
              : [
                  {
                    from,
                    stays: true,
                    text:
                      value === undefined
                        ? undefined
                        : `${source.slice(range[0], pair.node.value.range[0])}${value}`,
                  },
                ]),
            ...news(pair),
          ];
        }),
      ]);
    }
    return renderValue(want);
  };

  /** Whether `pair` has a comment in its value or on its line. */
  const isCommented = ({ node }: Pair): boolean => {
    const { start, end } = lineSpan(source, node);
    return ast.comments.some(
      ({ range }) => range[0] >= start && range[0] < end,
    );
  };

  /**
   * Change the table at `path` from what it says, `was`, to `want`. A table
   * that is written only as the dots of its keys, or as the headings of its
   * sub-tables, is gone with the last of them.
   */
  const change = (
    path: TomlPath,
    was: Readonly<Record<string, unknown>>,
    want: Readonly<Record<string, TomlValue>>,
    changes: Changes,
  ): void => {
    const entries: [string, TomlValue][] = [];
    for (const key of new Set([...Object.keys(was), ...Object.keys(want)])) {
      const at = [...path, key];
      if (!Object.hasOwn(want, key)) {
        remove(at, changes);
        continue;
      }
      const value = want[key];
      if (!Object.hasOwn(was, key)) {
        entries.push([key, value]);
        continue;
      }
      if (valuesEqual(was[key], value)) continue;

      const pair = pairAt(at);
      const elements = elementsAt(at);
      const home = homeOf(path);
      // An empty list has no block spelling: `key = []` is how DevHub writes
      // that there is none, not a choice of spelling, so one that gets
      // entries has blocks, where a block can stand.
      const becomesBlocks =
        pair !== undefined &&
        isTableList(value) &&
        listEntries(was[key]).length === 0 &&
        home !== undefined &&
        !isInLine(home) &&
        !isCommented(pair);
      if (pair !== undefined && !becomesBlocks)
        values.set(
          pair,
          changedValue(pair.node.value, at, was[key], value, changes),
        );
      else if (
        elements > 0 &&
        Array.isArray(value) &&
        (value.length === 0 || isTableList(value))
      ) {
        changeBlocks(
          at,
          elements,
          listEntries(was[key]) as readonly Record<string, unknown>[],
          value as readonly Record<string, TomlValue>[],
          changes,
        );
        // Exactly one of the two spellings: blocks when there is anything to
        // put in them, `key = []` when there is not.
        if (value.length === 0) entries.push([key, value]);
      } else if (
        pair === undefined &&
        elements === 0 &&
        isTable(was[key]) &&
        isTable(value)
      )
        change(at, was[key], value, changes);
      else {
        // The key has another shape now.
        remove(at, changes);
        entries.push([key, value]);
      }
    }
    if (entries.length > 0) add(path, entries, changes);
  };

  /** Text put at `at`, with a blank line between it and what is around it. */
  const between = (at: number, text: string): Edit => ({
    start: at,
    end: at,
    text: `${at === 0 || source.slice(0, at).endsWith("\n\n") ? "" : "\n"}${text}\n${at === source.length ? "" : "\n"}`,
  });

  /** The first keys of the top of the document: before the first heading and the comment on it, after what else is said there. */
  const beforeHeadings = (lines: readonly string[]): Edit => {
    const [heading] = headings;
    const at =
      heading === undefined ? source.length : blockSpan(source, heading).start;
    return {
      start: at,
      end: at,
      text: `${lines.join("\n")}\n${heading === undefined ? "" : "\n"}`,
    };
  };

  /** What is done to the pairs of a body that is lines. */
  const linesOf = (body: Body): Edit[] => {
    const put = (
      at: number,
      indent: string,
      lines: readonly string[],
    ): Edit => ({
      start: at,
      end: at,
      text: lines.map((line) => `${indent}${line}\n`).join(""),
    });
    const first = added.get(body);
    return [
      ...(first === undefined
        ? []
        : [
            body.node.type === "TOMLTable"
              ? put(lineEnd(source, body.node.range[0]), "", first)
              : beforeHeadings(first),
          ]),
      ...body.pairs.flatMap((pair) => {
        const { start, end } = lineSpan(source, pair.node);
        const value = values.get(pair);
        const after = added.get(pair);
        return [
          ...(gone.has(pair) ? [{ start, end, text: "" }] : []),
          ...(value === undefined
            ? []
            : [
                {
                  start: pair.node.value.range[0],
                  end: pair.node.value.range[1],
                  text: value,
                },
              ]),
          ...(after === undefined
            ? []
            : [put(end, source.slice(start, pair.node.range[0]), after)]),
        ];
      }),
    ];
  };

  /** Blocks whose keys are written with them, where they moved to. */
  const moved = new Set<Body>();

  const changeBlocks = (
    path: TomlPath,
    elements: number,
    was: readonly Record<string, unknown>[],
    want: readonly Record<string, TomlValue>[],
    changes: Changes,
  ): void => {
    const placed = align(was, want);
    const staying = placed.flatMap(({ from, stays }) =>
      stays && from !== undefined ? [from] : [],
    );
    const blocks = Array.from({ length: elements }, (_, index) =>
      blocksUnder([...path, index]),
    );

    /** The blocks put after each element that stays; `undefined`: before the first of them. */
    const put = new Map<number | undefined, string[]>();
    let after: number | undefined;
    placed.forEach(({ from, stays }, index) => {
      if (from === undefined) {
        put.set(after, [
          ...(put.get(after) ?? []),
          renderBlock(spelled(path), want[index], true),
        ]);
        return;
      }
      const own: Changes = { edits: [], blocks: [] };
      if (!valuesEqual(was[from], want[index]))
        change([...path, from], was[from], want[index], own);
      if (own.blocks.length > 0) {
        const end = lineEnd(source, blocks[from][0].last.range[1]);
        own.edits.push({
          start: end,
          end,
          text: `\n${own.blocks.join("\n\n")}\n`,
        });
      }
      if (stays) {
        after = from;
        changes.edits.push(...own.edits);
        return;
      }
      const text = blocks[from].flatMap((span) => {
        // What moved within it is written where that went.
        const inside = bodies.filter(
          (body) =>
            !moved.has(body) &&
            body.node.type === "TOMLTable" &&
            body.node.range[0] >= span.start &&
            body.node.range[0] < span.end,
        );
        for (const body of inside) moved.add(body);
        const block = edited(source, span, [
          ...inside.flatMap(linesOf),
          ...own.edits.filter(
            ({ start, end }) => start >= span.start && end <= span.end,
          ),
        ]).trimEnd();
        return block === "" ? [] : [block];
      });
      put.set(after, [...(put.get(after) ?? []), ...text]);
    });

    // Every element the list is not to have goes: a block left behind is an
    // entry that comes back on the next read. So does one that moved, from
    // where it was.
    blocks.forEach((spans, index) => {
      if (!staying.includes(index))
        for (const { start, end } of spans)
          changes.edits.push({ start, end, text: "" });
    });

    for (const [at, texts] of put)
      if (staying.length === 0) changes.blocks.push(...texts);
      else
        changes.edits.push(
          between(
            at === undefined
              ? blocks[Math.min(...staying)][0].start
              : (blocks[at].at(-1)?.end ?? source.length),
            texts.join("\n\n"),
          ),
        );
  };

  const changes: Changes = { edits: [], blocks: [] };
  change([], current, desired, changes);
  const output = edited(source, { start: 0, end: source.length }, [
    ...bodies
      .filter(
        (body) => body.node.type !== "TOMLInlineTable" && !moved.has(body),
      )
      .flatMap(linesOf),
    ...changes.edits,
  ]);
  return changes.blocks.length === 0
    ? output
    : `${output}${output === "" || output.endsWith("\n\n") ? "" : "\n"}${changes.blocks.join("\n\n")}\n`;
}
