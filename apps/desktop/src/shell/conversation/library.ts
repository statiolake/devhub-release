/**
 * A library that is a chunk of its own, not in the page until something asks
 * for it: imported the first time and kept. One that would not load is not
 * kept: what asks next tries again.
 */
export class Library<T> {
  #loading: Promise<T> | undefined;

  constructor(private readonly load: () => Promise<T>) {}

  get(): Promise<T> {
    if (this.#loading === undefined) {
      this.#loading = this.load();
      this.#loading.catch(() => {
        this.#loading = undefined;
      });
    }
    return this.#loading;
  }

  /** Nothing asked for it yet, or it would not load. */
  get unloaded(): boolean {
    return this.#loading === undefined;
  }
}
