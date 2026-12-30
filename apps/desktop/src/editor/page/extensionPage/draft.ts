/**
 * What the person writes in a field of a page (a form's text or number, a
 * diff's comment), and how much of it the page's part has been told
 * (`docs/extensions.md`, "What the person writes").
 */

export interface Draft {
  readonly text: string;
  /** The text the part has, as told to it or as it gave it. */
  readonly told: string;
}

export const draftOf = (value: string): Draft => ({ text: value, told: value });

export const typed = (draft: Draft, text: string): Draft => ({
  ...draft,
  text,
});

export const unsaid = (draft: Draft): boolean => draft.text !== draft.told;

export const said = (draft: Draft): Draft => draftOf(draft.text);

/**
 * The part rendered `value` where it had rendered `was`. While the person is in
 * the middle of writing, a changed value may be the echo of what they wrote
 * before.
 */
export function rendered(draft: Draft, was: string, value: string): Draft {
  if (value === was) return draft;
  return unsaid(draft) ? { ...draft, told: value } : draftOf(value);
}
