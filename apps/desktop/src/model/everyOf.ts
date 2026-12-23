/**
 * The list of every member of a union that is declared elsewhere, for what
 * has to walk it at run time: `everyOf<Role>()(["ui", ...])` does not compile
 * while it leaves one out. Pure, no import.
 */
export const everyOf =
  <T extends string>() =>
  <const L extends readonly T[]>(
    list: [Exclude<T, L[number]>] extends [never] ? L : never,
  ): readonly T[] =>
    list;
