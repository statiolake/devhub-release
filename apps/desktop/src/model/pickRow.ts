/** One row of a quick pick (`docs/native-picker.md`), whoever asks: a command of the Editor's, a page or main. */
export interface PickRow {
  readonly label: string;
  /**
   * Why the row cannot be chosen, when it cannot: it is listed, with the
   * reason under its name, and choosing it does nothing. A row the person
   * expects that is missing would take the reason with it.
   */
  readonly unavailable?: string;
  /** The second line, dimmer: what the asker said about the row. */
  readonly detail?: string;
}

/** A row that says more than its name: a theme and where it comes from, a thing closed and when. */
export type DetailedRow = Required<Pick<PickRow, "label" | "detail">>;
