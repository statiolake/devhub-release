/**
 * What a page is sent of a shape the model owns: the fields named, no other.
 *
 * The model declares a shape once (`model/agent.ts`, `model/appModel.ts`);
 * a list of its fields beside the wire's types (`ipc/appShell.ts`) says what
 * leaves of it, and both halves come from that list: the type a page reads
 * (`Sent`) and the value main sends it (`sent`). A field the model gains
 * stays in main until somebody adds it to the list, for a page and for a
 * phone alike, and a field the model renames or drops is one the compiler
 * finds. A variant the model gains crosses with what is listed of it, and
 * the page's own switches say where it is not drawn yet.
 */

/** A value with no fields of its own. */
type Plain = string | number | boolean | undefined;

/** Every field of every variant. */
type FieldName<T> = T extends unknown ? keyof T : never;
type FieldOf<T, K> = T extends unknown
  ? K extends keyof T
    ? T[K]
    : never
  : never;

/**
 * Which fields of `T` leave: `true` for a plain value, a list of them or a
 * map to them by any name, and for an object the list of its own — never an
 * object whole. A list of
 * objects is not to be named here: its projection maps it, one by one.
 */
export type SentFields<T> = {
  readonly [K in FieldName<T>]?: FieldsOf<Exclude<FieldOf<T, K>, Plain>>;
};
/** Plain values by names nobody declared (what a link is called, by the link). */
type PlainMap = Readonly<Record<string, Plain>>;
type IsMap<V> = string extends keyof V
  ? V extends PlainMap
    ? true
    : false
  : false;
type FieldsOf<V> = [V] extends [readonly Plain[]]
  ? true
  : true extends IsMap<V>
    ? true
    : [V] extends [readonly unknown[]]
      ? never
      : SentFields<V>;

/** `T` as a page is sent it: the fields `F` names, each of the type it has there: an id is that thing's id in a page too. */
export type Sent<T, F extends SentFields<T>> = T extends unknown
  ? { [K in keyof T as K extends keyof F ? K : never]: SentField<T[K], F, K> }
  : never;
type SentField<V, F, K> = V extends Plain | readonly Plain[]
  ? V
  : IsMap<V> extends true
    ? V
    : K extends keyof F
      ? F[K] extends SentFields<V>
        ? Sent<V, F[K]>
        : never
      : never;

/** `value` as a page is sent it: its fields named in `fields`, in its own order. */
export function sent<T extends object, const F extends SentFields<T>>(
  value: T,
  fields: F,
): Sent<T, F> {
  const listed = fields as Readonly<Record<string, true | SentFields<object>>>;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([name]) => Object.hasOwn(listed, name))
      .map(([name, inner]: [string, unknown]) => {
        const own = listed[name];
        return [
          name,
          own === true || typeof inner !== "object" || inner === null
            ? inner
            : sent(inner, own as SentFields<object>),
        ];
      }),
  ) as Sent<T, F>;
}
