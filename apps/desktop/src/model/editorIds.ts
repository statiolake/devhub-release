/** The number the Editor gives a buffer in one session (Vim's): given once, never reused. */
export type BufferId = number;

/** The buffer a window is to show. */
export type BufferStart =
  | { readonly kind: "buffer"; readonly bufferId: BufferId }
  /** A new empty one, with no name (`:tabnew`). */
  | { readonly kind: "new" };
