/** What was asked, or why it is refused. */
export type Result<T, E = string> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "refused"; readonly refusal: E };

export const ok = <const T>(value: T): Result<T, never> => ({
  kind: "ok",
  value,
});

export const refused = <const E>(refusal: E): Result<never, E> => ({
  kind: "refused",
  refusal,
});
