/**
 * The host's copy of one document's text, kept from `doc/open` through each
 * `doc/change`: a server that is started again (a crash, `:lsp restart`) is
 * given each of its documents whole as they are now, and `prepareRename`'s
 * placeholder is read from it when the server names only a range.
 *
 * Positions are the page's (`Pos`: from 1, UTF-16 columns); a line ends
 * at `\n`, `\r\n` or `\r`, as Monaco's and LSP's do.
 */

import { nameAt } from "../../model/nameAt.js";
import type { DocTextChange } from "../../ipc/extensionHost.js";
import type {
  Pos,
  Range,
} from "../../../../../packages/extension-api/devhub.js";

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

  textIn(range: Range): string {
    return this.#text.slice(
      this.offset({
        lineNumber: range.startLineNumber,
        column: range.startColumn,
      }),
      this.offset({ lineNumber: range.endLineNumber, column: range.endColumn }),
    );
  }

  /** The name at `pos` (`nameAt`), or `null`. */
  wordAt({ lineNumber, column }: Pos): { range: Range; text: string } | null {
    const lineRange = (startColumn: number, endColumn: number): Range => ({
      startLineNumber: lineNumber,
      startColumn,
      endLineNumber: lineNumber,
      endColumn,
    });
    const line = this.textIn(lineRange(1, Infinity));
    const name = nameAt(line, column - 1);
    return name === undefined
      ? null
      : { range: lineRange(name.start + 1, name.end + 1), text: name.text };
  }

  /** A position's offset, clamped into its line and the text. */
  offset(pos: Pos): number {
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
