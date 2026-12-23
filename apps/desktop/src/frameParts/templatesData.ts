/**
 * What stands in a part's HTML where the frame's own words go: its sentence
 * and its second line. `templates.tsx` draws them, `elements.ts` finds them.
 */
export const WORDS = "\u0001";
export const MORE = "\u0002";

/** The HTML of the parts drawn at the build (`templates.tsx`), as the frame has it. */
export interface Templates {
  /** Each state's mark with its word, and the word. */
  readonly status: Readonly<
    Record<string, { readonly word: string; readonly html: string }>
  >;
  readonly empty: string;
  readonly failure: string;
  readonly wait: string;
  readonly waitLine: string;
}
