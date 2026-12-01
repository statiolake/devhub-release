/**
 * The host's copy of one document's text, kept from `doc/open` through each
 * `doc/change`: a server that is started again (a crash, `:lsp restart`) is
 * given each of its documents whole as they are now, and `prepareRename`'s
 * placeholder is read from it when the server names only a range.
 *
 * Positions are the page's (`DocPos`: from 1, UTF-16 columns); a line ends
 * at `\n`, `\r\n` or `\r`, as Monaco's and LSP's do.
 */

import type {
  DocPos,
  DocRange,
  DocTextChange,
} from "../../ipc/extensionHost.js";

export class DocText {
  #text: string;
  #starts: number[] | undefined;

  constructor(text: string) {
    this.#text = text;
  }

  get text(): string {
    return this.#text;
  }

  /** The changes in order, each in the text the ones before it left. */
  apply(changes: readonly DocTextChange[]): void {
    for (const change of changes) {
      if (change.range === undefined) {
        this.#text = change.text;
      } else {
        const start = this.offset({
          lineNumber: change.range.startLineNumber,
          column: change.range.startColumn,
        });
        const end = this.offset({
          lineNumber: change.range.endLineNumber,
          column: change.range.endColumn,
        });
        this.#text =
          this.#text.slice(0, start) + change.text + this.#text.slice(end);
      }
      this.#starts = undefined;
    }
  }

  textIn(range: DocRange): string {
    return this.#text.slice(
      this.offset({
        lineNumber: range.startLineNumber,
        column: range.startColumn,
      }),
      this.offset({ lineNumber: range.endLineNumber, column: range.endColumn }),
    );
  }

  /** The word (letters, digits, `_`) under `pos`, or `null`. */
  wordAt(pos: DocPos): { range: DocRange; text: string } | null {
    const at = this.offset(pos);
    const word = /[\p{L}\p{N}_]/u;
    let start = at;
    let end = at;
    while (start > 0 && word.test(this.#text[start - 1] ?? "")) start--;
    while (end < this.#text.length && word.test(this.#text[end] ?? "")) end++;
    if (start === end) return null;
    return {
      range: {
        startLineNumber: pos.lineNumber,
        startColumn: pos.column - (at - start),
        endLineNumber: pos.lineNumber,
        endColumn: pos.column + (end - at),
      },
      text: this.#text.slice(start, end),
    };
  }

  /** A position's offset, clamped into its line and the text. */
  offset(pos: DocPos): number {
    const starts = this.#lineStarts();
    const line = Math.min(Math.max(pos.lineNumber, 1), starts.length) - 1;
    const start = starts[line] ?? 0;
    const next = starts[line + 1];
    let lineEnd = next ?? this.#text.length;
    if (next !== undefined) {
      if (this.#text[lineEnd - 1] === "\n") lineEnd--;
      if (this.#text[lineEnd - 1] === "\r") lineEnd--;
    }
    return Math.min(start + Math.max(pos.column - 1, 0), lineEnd);
  }

  #lineStarts(): number[] {
    if (this.#starts !== undefined) return this.#starts;
    const starts = [0];
    const text = this.#text;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 10) starts.push(i + 1);
      else if (c === 13) {
        if (text.charCodeAt(i + 1) === 10) i++;
        starts.push(i + 1);
      }
    }
    this.#starts = starts;
    return starts;
  }
}
