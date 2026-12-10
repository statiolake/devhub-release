/**
 * Where an error a command said goes (`docs/editor.md` "Feedback"): the
 * Editor is a modern editor with Vim's keys, not Vim, so it says what VS
 * Code would say, where VS Code would say it. The engine still words its
 * errors as Vim does (`E486: …`, the core's tests read them); none of that
 * reaches the person as it is.
 *
 * 1. **Nothing** — not an error at all: the key just does nothing (`n` with
 *    no match, a mark that is not set, the end of the change list).
 * 2. **Where it happened** — a command line that failed opens again with
 *    what was typed and why under it, as a quick input's validation
 *    message (`line`); a key in a window that cannot do what it asks says
 *    so at the cursor, as VS Code's "No definition found" (`cursor`).
 * 3. **A notice** — a failure or a state the person must know, not tied to
 *    a widget (`notices.ts`): the file facts (`files.ts`), the servers'.
 * 4. **A question** — a close with unsaved changes asks, as a notice whose
 *    buttons are the answers (保存して閉じる / 破棄して閉じる).
 *
 * The words shown are the error's own without Vim's code (`plainText`).
 */

import type { CmdlineKind } from "../core/cmdline";

/** What ran: a command line typed after `:` `/` `?`, or keys (and what answers them later). */
export type Origin = CmdlineKind | "keys";

export type Feedback =
  | { readonly kind: "none" }
  | { readonly kind: "line"; readonly text: string }
  | { readonly kind: "cursor"; readonly text: string }
  | { readonly kind: "unsaved"; readonly text: string };

/**
 * Class 1: a key that cannot do anything does nothing, from any key or
 * search line. Vim's codes, with what each is.
 */
export const NOTHING: ReadonlyMap<string, string> = new Map([
  ["E20", "マークが設定されていない"],
  ["E23", "副ファイル (# のバッファ) がない"],
  ["E30", "繰り返す以前のコマンド行がない"],
  ["E33", "以前の置換パターンがない"],
  ["E34", "以前のシェルコマンドがない"],
  ["E35", "以前の検索パターンがない"],
  ["E78", "そのマークはありません"],
  ["E85", "リスト表示されるバッファがない"],
  ["E86", "そのバッファはない"],
  ["E348", "カーソルの位置に文字列がない"],
  ["E349", "カーソルの位置に識別子がない"],
  ["E384", "上まで検索して見つからない"],
  ["E385", "下まで検索して見つからない"],
  ["E443", "他のウィンドウが分割されていて回転できない"],
  ["E486", "検索パターンが見つからない"],
  ["E490", "折り畳みがない"],
  ["E662", "変更リストの先頭"],
  ["E663", "変更リストの末尾"],
  ["E664", "変更リストが空"],
  ["E748", "レジスタが空 / 以前のレジスタがない"],
  ["E784", "最後のタブページは閉じられない"],
]);

/** Class 4: a close (or a re-edit) that would lose unsaved changes. */
const UNSAVED = new Set(["E37", "E89", "E162"]);

/** The error's Vim code (`E486`), if it has one with a number. */
export function codeOf(text: string): string | undefined {
  return /^(E\d+):/u.exec(text)?.[1];
}

/** Vim's words a person who does not know Vim would not follow, said plainly instead. */
const PLAIN: ReadonlyMap<string, string> = new Map([
  ["E21", "読み取り専用のため変更できません"],
]);

/** The words without Vim's code (`E486: `, `E: `); a second code inside (`E37: …  E162: …`) goes too. */
export function plainText(text: string): string {
  const plain = PLAIN.get(codeOf(text) ?? "");
  if (plain !== undefined) return plain;
  const first = text.split("\n")[0] ?? "";
  return first
    .replace(/^[EW]\d*:\s*/u, "")
    .replace(/\s+[EW]\d+:\s*/gu, " ")
    .trim();
}

/** Where `text`, an error a command said, goes (the classes above). */
export function feedbackOf(text: string, origin: Origin): Feedback {
  const code = codeOf(text);
  const plain = plainText(text);
  if (code !== undefined && UNSAVED.has(code))
    return { kind: "unsaved", text: plain };
  if (text === "割込まれました") return { kind: "none" };
  if (origin === ":") return { kind: "line", text: plain };
  if (code !== undefined && NOTHING.has(code)) return { kind: "none" };
  if (origin === "/" || origin === "?") return { kind: "line", text: plain };
  return { kind: "cursor", text: plain };
}

/**
 * The two answers to an unsaved close, as command lines: write first then
 * do it, or do it with `!` (dropping the changes). `line` is what was
 * typed (`q`, `qa`, `bd 3`, `e`); a close by keys is `q`.
 */
export function unsavedAnswers(line: string): {
  readonly save: string;
  readonly discard: string;
} {
  const m = /^(\s*[^A-Za-z]*)([A-Za-z]+)(!?)(.*)$/u.exec(line);
  if (!m) return { save: `w | ${line}`, discard: line };
  const [, range = "", name = "", , rest = ""] = m;
  const all = /^(qa|qal|qall|quita|quitall|wqa|wqall|xa|xall)$/u.test(name);
  return {
    save: `${all ? "wa" : "w"} | ${range}${name}${rest}`,
    discard: `${range}${name}!${rest}`,
  };
}
