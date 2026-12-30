/**
 * For what has to walk at run time a union that is declared elsewhere:
 * `everyOf<Role>()(["ui", ...])` does not compile while it leaves one out.
 */
export const everyOf =
  <T extends string>() =>
  <const L extends readonly T[]>(
    list: [Exclude<T, L[number]>] extends [never] ? L : never,
  ): readonly T[] =>
    list;
