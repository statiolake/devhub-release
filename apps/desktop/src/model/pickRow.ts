/** One row of a quick pick, whoever asks for it (`docs/native-picker.md`). */
export interface PickRow {
  readonly label: string;
  /**
   * Why the row cannot be chosen, when it cannot: it is listed, with the
   * reason under its name, and choosing it does nothing. A row the person
   * expects that is missing would take the reason with it.
   */
  readonly unavailable?: string;
  readonly detail?: string;
}

export type DetailedRow = Required<Pick<PickRow, "label" | "detail">>;
