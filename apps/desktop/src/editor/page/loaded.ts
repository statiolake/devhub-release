/**
 * A loaded buffer as the page holds it. `bufferTexts.ts` makes and drops them;
 * `bufferFiles.ts` reads and writes their files.
 */

import type { BufferId } from "../core/types";
import type { monaco } from "../monaco/load";
import { type SizeClass, sizeClass } from "../monaco/options";
import { type FileState, unwritable } from "./files";

/** A text as it was at one moment. */
export interface TextVersion {
  readonly gen: number;
  readonly alternative: number;
  /** How often `unsaved` had been called. */
  readonly unsaved: number;
}

export class Loaded {
  /**
   * The model's alternative version the text was read or written at;
   * `undefined`: no version of it is its file's.
   */
  private savedAt: number | undefined;
  private timesUnsaved = 0;

  constructor(
    readonly number: BufferId,
    private text: { readonly model: monaco.editor.ITextModel; gen: number },
    /** A text kept by hot exit is still to come back over its file's. */
    private readonly keeps: () => boolean,
    /** None for an untitled one. */
    public file?: FileState,
  ) {
    this.saved();
  }

  get model(): monaco.editor.ITextModel {
    return this.text.model;
  }

  /**
   * A buffer has a new model, and `gen`, after an unload and a load, and once
   * its file is read.
   */
  get gen(): number {
    return this.text.gen;
  }

  /**
   * The file is still being read, or was not opened: the model is an empty
   * stand-in. `undefined`: the text is here (a buffer of no file has its own).
   */
  get textAbsent(): string | undefined {
    return this.file && unwritable(this.file);
  }

  get beingRead(): boolean {
    return this.file?.status.kind === "loading";
  }

  /**
   * Kept to say later that it is what was saved (`saved`); an undo brings an
   * earlier one back.
   */
  get version(): TextVersion {
    return {
      gen: this.gen,
      alternative: this.model.getAlternativeVersionId(),
      unsaved: this.timesUnsaved,
    };
  }

  /** The person's changes would be lost with this buffer. */
  get modified(): boolean {
    return this.keeps() || this.version.alternative !== this.savedAt;
  }

  /**
   * A version from before `unsaved` or `renew`, whose write lands after it, is
   * not what the file is to have any more.
   */
  saved(version = this.version): void {
    if (version.gen === this.gen && version.unsaved === this.timesUnsaved)
      this.savedAt = version.alternative;
  }

  /**
   * The file was deleted (E211), is to be written in another encoding, or the
   * text was made again from one it was not saved at: it is modified until
   * written.
   */
  unsaved(): void {
    this.savedAt = undefined;
    this.timesUnsaved += 1;
  }

  /** `model` is made from the text its file has. */
  renew(model: monaco.editor.ITextModel, gen: number): void {
    this.text = { model, gen };
    this.saved();
  }
}

export function textClass(text: string): SizeClass {
  let lines = 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1))
    lines++;
  return sizeClass(lines, text.length);
}
