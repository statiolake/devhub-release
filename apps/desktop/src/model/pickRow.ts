/** One row of a quick pick (`docs/native-picker.md`), whoever asks: a command of the Editor's, a page or main. */
export interface PickRow {
  readonly label: string;
  /**
   * Why the row cannot be chosen, when it cannot: it is listed, with the
   * reason under its name, and choosing it does nothing.
   */
  readonly unavailable?: string;
  /** The second line, dimmer: what the asker said about the row. */
  readonly detail?: string;
}
