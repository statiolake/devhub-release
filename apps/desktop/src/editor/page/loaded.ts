/**
 * A loaded buffer as the page holds it: its text model, and what is known of
 * the version its file has. `bufferTexts.ts` makes and drops them; `bufferFiles.ts` reads and writes their files.
 */

import type { monaco } from "../monaco/load";
import { sizeClass } from "../monaco/options";
import type { BufferNumber } from "../session/model";
import type { FileState } from "./files";

/** A buffer's text model, and whether its text is the one its file has. */
export class Loaded {
  /** The model's alternative version the text was read or written at; `undefined`: no version of it is (`unsaved`). */
  private savedAt: number | undefined;

  constructor(
    readonly number: BufferNumber,
    private text: { readonly model: monaco.editor.ITextModel; gen: number },
    /** A text kept for it (hot exit) is still to come back over its file's. */
    private readonly keeps: () => boolean,
    /** A file buffer's disk version (`files.ts`); none for an untitled one. */
    public file?: FileState,
  ) {
    this.savedAt = this.version;
  }

  /** A new one once its file is read (`renew`): Monaco decides a model's large-file mode when it makes it. */
  get model(): monaco.editor.ITextModel {
    return this.text.model;
  }

  /** Which model this is under its number: a new one after unload+load, and once its file is read. */
  get gen(): number {
    return this.text.gen;
  }

  /** The text as it is now, to say later that it is what was saved (`saved`); an undo brings an earlier one back. */
  get version(): number {
    return this.model.getAlternativeVersionId();
  }

  /** The person's changes would be lost with this buffer: its text is not its file's. */
  get modified(): boolean {
    return this.keeps() || this.version !== this.savedAt;
  }

  /** Its file has the text of `version` (as it is now, when none is given). */
  saved(version = this.version): void {
    this.savedAt = version;
  }

  /**
   * No version of this text is its file's: the file was deleted (E211), is
   * to be written in another encoding, or the text was made again from one
   * it was not saved at. It is modified until written.
   */
  unsaved(): void {
    this.savedAt = undefined;
  }

  /** Another model, made from the text its file has. */
  renew(model: monaco.editor.ITextModel, gen: number): void {
    this.text = { model, gen };
    this.saved();
  }
}

/** The size class of a text (`sizeClass`), its lines counted. */
export function textClass(text: string): "large" | "simple" | "advanced" {
  let lines = 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1))
    lines++;
  return sizeClass(lines, text.length);
}

/** Whether Monaco made `model` in its large-file mode (`docs/editor.md` "Large files"). */
export function isLargeModel(model: monaco.editor.ITextModel): boolean {
  return (
    model as unknown as { isTooLargeForTokenization(): boolean }
  ).isTooLargeForTokenization();
}
