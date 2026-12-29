/**
 * A loaded buffer as the page holds it: its text model, and what is known of
 * the version its file has. `bufferTexts.ts` makes and drops them; `bufferFiles.ts` reads and writes their files.
 */

import type { BufferId } from "../core/types";
import type { monaco } from "../monaco/load";
import { type SizeClass, sizeClass } from "../monaco/options";
import { type FileState, unwritable } from "./files";

/** A text as it was at one moment (`Loaded.version`), and what it was to be written as. */
export interface TextVersion {
  readonly gen: number;
  readonly alternative: number;
  /** How often no version had been its file's (`unsaved`). */
  readonly unsaved: number;
}

/** A buffer's text model, and whether its text is the one its file has. */
export class Loaded {
  /** The model's alternative version the text was read or written at; `undefined`: no version of it is (`unsaved`). */
  private savedAt: number | undefined;
  private timesUnsaved = 0;

  constructor(
    readonly number: BufferId,
    private text: { readonly model: monaco.editor.ITextModel; gen: number },
    /** A text kept for it (hot exit) is still to come back over its file's. */
    private readonly keeps: () => boolean,
    /** A file buffer's disk version (`files.ts`); none for an untitled one. */
    public file?: FileState,
  ) {
    this.saved();
  }

  /** A new one once its file is read (`renew`): Monaco decides a model's large-file mode when it makes it. */
  get model(): monaco.editor.ITextModel {
    return this.text.model;
  }

  /** Which model this is under its number: a new one after unload+load, and once its file is read. */
  get gen(): number {
    return this.text.gen;
  }

  /**
   * Why its text is not its file's to read or write yet, in words: the file
   * is still being read, or was not opened, and the model is an empty
   * stand-in. `undefined`: the text is here (a buffer of no file has its own).
   */
  get textAbsent(): string | undefined {
    return this.file && unwritable(this.file);
  }

  /** Its file is still being read. */
  get beingRead(): boolean {
    return this.file?.status.kind === "loading";
  }

  /** The text as it is now, to say later that it is what was saved (`saved`); an undo brings an earlier one back. */
  get version(): TextVersion {
    return {
      gen: this.gen,
      alternative: this.model.getAlternativeVersionId(),
      unsaved: this.timesUnsaved,
    };
  }

  /** The person's changes would be lost with this buffer: its text is not its file's. */
  get modified(): boolean {
    return this.keeps() || this.version.alternative !== this.savedAt;
  }

  /**
   * Its file has the text of `version` (as it is now, when none is given). A
   * version from before `unsaved` or `renew`, whose write lands after it, is
   * not what the file is to have any more.
   */
  saved(version = this.version): void {
    if (version.gen === this.gen && version.unsaved === this.timesUnsaved)
      this.savedAt = version.alternative;
  }

  /**
   * No version of this text is its file's: the file was deleted (E211), is
   * to be written in another encoding, or the text was made again from one
   * it was not saved at. It is modified until written.
   */
  unsaved(): void {
    this.savedAt = undefined;
    this.timesUnsaved += 1;
  }

  /** Another model, made from the text its file has. */
  renew(model: monaco.editor.ITextModel, gen: number): void {
    this.text = { model, gen };
    this.saved();
  }
}

/** The size class of a text (`sizeClass`), its lines counted. */
export function textClass(text: string): SizeClass {
  let lines = 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1))
    lines++;
  return sizeClass(lines, text.length);
}
