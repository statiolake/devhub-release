/**
 * What stands in a part's HTML where its sentence and its second line go:
 * `templates.tsx` draws them, `elements.ts` finds them.
 */
export const WORDS = "\u0001";
export const MORE = "\u0002";

export interface Templates {
  readonly status: Readonly<
    Record<string, { readonly word: string; readonly html: string }>
  >;
  readonly empty: string;
  readonly failure: string;
  readonly wait: string;
  readonly waitLine: string;
}
