/**
 * How what has an id is named by hand: by the id, by the name it goes by, or
 * by the first characters of the id. One reading for a command line, a link
 * and what DevHub remembers. Pure.
 */

/** The fewest first characters of an id that name it. */
export const ID_PREFIX_MIN = 4;

/** How many first characters an id is said in, where it is said short. */
const SHORT_ID = 8;

/** An id said short: what `named` takes for it. */
export function shortId(id: string): string {
  return id.slice(0, SHORT_ID);
}

/** Whether `text` can be an Agent's id, or the first characters of one. */
export function isIdOrPrefix(text: string): boolean {
  return text.length >= ID_PREFIX_MIN && /^[A-Za-z0-9-]{1,64}$/u.test(text);
}

/**
 * Those of `all` that `typed` names: by the whole id; where none has it, by
 * what each is `called`; and where none is, by the first characters of the
 * id. An id is read in either case. Several: the caller says that they are.
 */
export function named<T>(
  all: readonly T[],
  typed: string,
  idOf: (one: T) => string | undefined,
  called: (one: T) => boolean = () => false,
): readonly T[] {
  const lower = typed.toLowerCase();
  const whole = all.filter((one) => idOf(one)?.toLowerCase() === lower);
  if (whole.length > 0) return whole;
  const byName = all.filter(called);
  if (byName.length > 0 || typed.length < ID_PREFIX_MIN) return byName;
  return all.filter((one) => idOf(one)?.toLowerCase().startsWith(lower));
}

/** The one id's that `typed` names (`named`), its first in `all`; undefined: none, or several. */
export function onlyNamed<T>(
  all: readonly T[],
  typed: string,
  idOf: (one: T) => string | undefined,
  called?: (one: T) => boolean,
): T | undefined {
  const found = named(all, typed, idOf, called);
  return new Set(found.map(idOf)).size === 1 ? found[0] : undefined;
}
