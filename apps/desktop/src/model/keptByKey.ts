import { setCapped } from "./setCapped.js";

/** So many at most, by key: the one unused the longest goes first. */
export class KeptByKey<T> {
  readonly #by = new Map<string, T>();

  constructor(private readonly most: number) {}

  get(key: string): T | undefined {
    const value = this.#by.get(key);
    if (value !== undefined) {
      // Used again: newest.
      this.#by.delete(key);
      this.#by.set(key, value);
    }
    return value;
  }

  set(key: string, value: T): void {
    setCapped(this.#by, key, value, this.most);
  }

  delete(key: string): void {
    this.#by.delete(key);
  }

  clear(): void {
    this.#by.clear();
  }
}
