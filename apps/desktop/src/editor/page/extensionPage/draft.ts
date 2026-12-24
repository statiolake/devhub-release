/**
 * What the person writes in a field of a page (a form's text or number, a
 * diff's comment), and how much of it the page's part has been told. It is
 * told when the person leaves the field or does anything else on the page
 * (`tellWritten`, `model.ts`), not on each key; what could not be told stays
 * a draft (`ExtensionPage`, `surface.ts`).
 */

export interface Draft {
  /** The text in the field. */
  readonly text: string;
  /** The text the part has, as told to it or as it gave it. */
  readonly told: string;
}

export const draftOf = (value: string): Draft => ({ text: value, told: value });

export const typed = (draft: Draft, text: string): Draft => ({
  ...draft,
  text,
});

/** Whether the part has yet to be told of it. */
export const unsaid = (draft: Draft): boolean => draft.text !== draft.told;

export const said = (draft: Draft): Draft => draftOf(draft.text);

/**
 * The part rendered `value` where it had rendered `was`: a changed value is
 * its word, and is taken unless the person is in the middle of writing (it
 * may be the echo of what they wrote before).
 */
export function rendered(draft: Draft, was: string, value: string): Draft {
  if (value === was) return draft;
  return unsaid(draft) ? { ...draft, told: value } : draftOf(value);
}
