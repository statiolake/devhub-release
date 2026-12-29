/**
 * A value that is only what it was made as: the id of one kind of thing is not
 * taken where another's is meant, nor any text or number for either. It is told
 * apart by the compiler alone; at run time it is the plain value.
 */

declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };
