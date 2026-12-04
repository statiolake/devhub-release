/**
 * A file kind's content test (`FileKindManifest.keys`): whether a YAML or
 * JSON file has one of the named keys at its top level.
 *
 * It is a manifest's test run by DevHub's host on every machine, so it takes
 * no regular expression from the manifest. It is one linear scan of the
 * file's head:
 *
 * - **JSON** is a head whose first non-blank character is `{`. A small
 *   tokenizer walks strings and nesting and takes each string followed by
 *   `:` at depth 1. A key past the head is not seen.
 * - **YAML** is any other head. A key is a line starting at column 0 with the
 *   name, bare or quoted, then optional blanks and `:`. A multi-document file
 *   (`---`) matches on any document in the head.
 *
 * Pure: the tracker reads the head and the size (`tracker.ts`).
 */

/** How much of a file is read for the test. */
export const KEY_TEST_HEAD_BYTES = 8 * 1024;

/** A larger file is never tested, and does not match. */
export const KEY_TEST_MAX_FILE_BYTES = 4 * 1024 * 1024;

/** Whether `head` (a file's first bytes, as text) has one of `keys` at its top level. */
export function hasTopLevelKey(head: string, keys: readonly string[]): boolean {
  const text = head.startsWith("﻿") ? head.slice(1) : head;
  const first = /\S/u.exec(text);
  if (first === null) return false;
  return first[0] === "{"
    ? jsonTopLevelKeys(text, first.index).some((key) => keys.includes(key))
    : yamlTopLevelKeys(text).some((key) => keys.includes(key));
}

/** The keys at depth 1 of the JSON object starting at `start`, as far as the text goes. */
export function jsonTopLevelKeys(text: string, start = 0): string[] {
  const keys: string[] = [];
  let depth = 0;
  let i = start;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      let value = "";
      while (j < text.length && text[j] !== '"') {
        if (text[j] === "\\") {
          value += text[j + 1] ?? "";
          j += 2;
        } else {
          value += text[j];
          j += 1;
        }
      }
      if (j >= text.length) return keys; // cut off by the head
      j += 1;
      while (j < text.length && /\s/u.test(text[j]!)) j += 1;
      if (depth === 1 && text[j] === ":") keys.push(value);
      i = j;
      continue;
    }
    if (c === "{" || c === "[") depth += 1;
    else if (c === "}" || c === "]") {
      depth -= 1;
      if (depth === 0) return keys;
    }
    i += 1;
  }
  return keys;
}

/** The keys of lines starting at column 0 with a (bare or quoted) key and `:`. */
export function yamlTopLevelKeys(text: string): string[] {
  const keys: string[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const first = line[0];
    if (first === undefined || first === " " || first === "\t") continue;
    if (first === "#" || first === "-" || first === "%") continue;
    let key: string;
    let rest: string;
    if (first === '"' || first === "'") {
      const end = line.indexOf(first, 1);
      if (end < 0) continue;
      key = line.slice(1, end);
      rest = line.slice(end + 1);
    } else {
      const colon = line.indexOf(":");
      if (colon < 0) continue;
      key = line.slice(0, colon).trimEnd();
      rest = line.slice(colon);
    }
    if (/^[ \t]*:(?:\s|$)/u.test(rest)) keys.push(key);
  }
  return keys;
}
