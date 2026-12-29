/**
 * A text made to be written, read back before anyone has it: whether it says
 * what was wanted, and what of the person's comments it lost.
 */

import type { TextSpan } from "./textParts.js";
import { othersWords } from "./cutText.js";
import type { AST } from "toml-eslint-parser";
import { align } from "./listAlignment.js";
import { Refusal } from "./refusal.js";
import {
  listEntries,
  parseTomlDocument,
  pathOf,
  lineSpan,
  type TomlDocument,
  entriesIn,
  blockSpan,
} from "./tomlSource.js";
import {
  isTable,
  valuesEqual,
  type TomlValue,
  TomlSyntaxError,
} from "./tomlValue.js";
import { spelled, type TomlPath } from "./tomlPath.js";

/**
 * `made`, the text `file` is to have, once it was read back: it says what was
 * `desired`, or this refuses. Whatever is wrong with the writer above, the
 * person's file is then as it was, and not one DevHub cannot read or one that
 * says something nobody asked for.
 *
 * A comment that is lost though what it is on stays is no reason to refuse
 * what the person asked for: it is said on the log. Both name paths and lines,
 * never what is written there, which may be a key.
 */
export function readBack(
  was: TomlDocument,
  desired: Readonly<Record<string, TomlValue>>,
  made: string,
  file: string,
): string {
  let is: TomlDocument;
  try {
    is = parseTomlDocument(made);
  } catch (error) {
    if (!(error instanceof TomlSyntaxError)) throw error;
    throw notWritten(
      file,
      differences(was.value, desired),
      `書こうとした内容の ${String(error.line ?? 1)} 行目が TOML として読めません`,
      `it does not parse at line ${String(error.line ?? 1)}: ${error.message}`,
    );
  }
  const wrong = differences(is.value, desired);
  if (wrong.length > 0) {
    const paths = wrong.map(spelled).join(", ");
    throw notWritten(
      file,
      differences(was.value, desired),
      `書こうとした内容で違っていたのは ${paths}`,
      `it does not say what was wanted at ${paths}`,
    );
  }
  for (const { path, line } of lostComments(was, desired, is))
    console.error(
      `[devhub] ${file}: a save lost the comment on line ${String(line)}, which is on ${path.length === 0 ? "no key" : spelled(path)}`,
    );
  return made;
}

/** The refusal of a save whose text did not read back as `changes` wanted it, said on the log too. */
function notWritten(
  file: string,
  changes: readonly TomlPath[],
  detail: string,
  logged: string,
): Refusal {
  console.error(
    `[devhub] ${file} was not written: read back, the text made for it is wrong: ${logged}`,
  );
  const named = changes.slice(0, 3).map(spelled).join("、");
  const more = changes.length - 3;
  const keys = `${named}${more > 0 ? ` ${othersWords(more, "か所")}` : ""}`;
  const said = `変更を保存しませんでした。${file} は元のままです。DevHub が書こうとした内容を読み直すと、求めた変更と違っていました（DevHub の不具合です）。${file} を開いて、${keys} を直接書き換えてください。`;
  return new Refusal(`${said}（${detail}）`, said);
}

/**
 * Where what a text says, `is`, is not what is wanted. A table wanted with
 * nothing in it may be missing: one that is only the dots of its keys goes
 * with the last of them. A list whose entries are not the wanted ones in
 * their order differs as a whole.
 */
function differences(
  is: unknown,
  want: unknown,
  path: TomlPath = [],
): TomlPath[] {
  if (valuesEqual(is, want)) return [];
  if (isTable(want) && (is === undefined || isTable(is))) {
    const said = is ?? {};
    const at = (table: Readonly<Record<string, unknown>>, key: string) =>
      Object.hasOwn(table, key) ? table[key] : undefined;
    return [...new Set([...Object.keys(said), ...Object.keys(want)])].flatMap(
      (key) => differences(at(said, key), at(want, key), [...path, key]),
    );
  }
  if (
    Array.isArray(is) &&
    Array.isArray(want) &&
    is.length === want.length &&
    align(is, want).every(({ from }, index) => from === index)
  )
    return want.flatMap((one, index) =>
      differences(is[index], one, [...path, index]),
    );
  return [path];
}

/** The comments of `was` that `is` does not have, though what they are on is still `desired`. */
function lostComments(
  was: TomlDocument,
  desired: Readonly<Record<string, TomlValue>>,
  is: TomlDocument,
): readonly { readonly path: TomlPath; readonly line: number }[] {
  const left = new Map<string, number>();
  for (const { value } of is.ast.comments)
    left.set(value, (left.get(value) ?? 0) + 1);
  return was.ast.comments
    .filter(({ value }) => {
      const count = left.get(value) ?? 0;
      left.set(value, count - 1);
      return count <= 0;
    })
    .map(({ range, loc }) => ({
      path: commentedAt(was, range[0]),
      line: loc.start.line,
    }))
    .filter(({ path }) => isStill(was.value, desired, path));
}

/** What the comment at `at` is on, or in, the innermost: a block, a key, an entry of a list. */
function commentedAt({ source, ast }: TomlDocument, at: number): TomlPath {
  let found: TomlPath = [];
  const look = (
    { start, end }: TextSpan,
    path: TomlPath,
    value?: AST.TOMLContentNode,
  ): void => {
    if (at < start || at >= end) return;
    found = path;
    if (value?.type === "TOMLArray") {
      const { entries } = entriesIn(source, value);
      value.elements.forEach((one, index) => {
        look(entries[index], [...path, index], one);
      });
    }
    if (value?.type === "TOMLInlineTable") {
      const { entries } = entriesIn(source, value);
      value.body.forEach((one, index) => {
        look(entries[index], pathOf(path, one), one.value);
      });
    }
  };
  const [top] = ast.body;
  let before: (TextSpan & { readonly path: TomlPath }) | undefined;
  for (const node of top.body) {
    if (node.type === "TOMLKeyValue") {
      look(lineSpan(source, node), pathOf([], node), node.value);
      continue;
    }
    const span = blockSpan(source, node);
    const path = node.resolvedKey;
    // Between two blocks, it is in the table both are of.
    if (before !== undefined) {
      const { path: other } = before;
      const parts = path.findIndex((part, index) => part !== other[index]);
      look(
        { start: before.end, end: span.start },
        parts === -1 ? path : path.slice(0, parts),
      );
    }
    look(span, path);
    for (const pair of node.body)
      look(lineSpan(source, pair), pathOf(path, pair), pair.value);
    before = { ...span, path };
  }
  return found;
}

/** Whether what is at `path` in `was` is still there in `want`, an entry of a list wherever it is now. */
function isStill(was: unknown, want: unknown, path: TomlPath): boolean {
  const [step, ...deeper] = path;
  if (step === undefined) return true;
  if (typeof step === "number") {
    const before = listEntries(was);
    const wanted = listEntries(want);
    const now = align(before, wanted).findIndex(({ from }) => from === step);
    return now !== -1 && isStill(before[step], wanted[now], deeper);
  }
  return (
    isTable(was) &&
    isTable(want) &&
    Object.hasOwn(want, step) &&
    isStill(was[step], want[step], deeper)
  );
}
