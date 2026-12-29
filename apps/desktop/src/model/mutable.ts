/** A `T` while it is put together: the same fields, each still to be set. */
export type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };

/** `T`, a type put together of parts, as one object of its fields. */
export type Flat<T> = { [Key in keyof T]: T[Key] };
