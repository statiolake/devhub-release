import { keptUnlessFailed } from "../../model/keptUnlessFailed";

/**
 * A library that is a chunk of its own, not in the page until something asks
 * for it: imported the first time and kept. One that would not load is not
 * kept: what asks next tries again.
 */
export class Library<T> {
  readonly #loading = new Map<undefined, Promise<T>>();

  constructor(private readonly load: () => Promise<T>) {}

  get(): Promise<T> {
    return keptUnlessFailed(this.#loading, undefined, this.load);
  }

  /** Nothing asked for it yet, or it would not load. */
  get unloaded(): boolean {
    return this.#loading.size === 0;
  }
}
