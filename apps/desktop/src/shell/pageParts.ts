/**
 * What the parts of a page declare, said as one page's: its status items
 * (`statusBar/registry.ts`), its notices (`pageNotices/registry.ts`). A page
 * drawn by several components has a set from each, in the order they came; a
 * set replaces the one its part declared before, and an empty one is none.
 * Two of a page's with one id are a mistake, and say so.
 */
export class PageParts<T> {
  readonly #parts = new Map<string, Map<string, readonly T[]>>();
  readonly #pages = new Map<string, readonly T[]>();
  readonly #none: readonly T[] = [];

  /** `what` they are, for the error; `idOf` one. */
  constructor(
    private readonly what: string,
    private readonly idOf: (one: T) => string,
  ) {}

  /** `items` are what `part` of `page` declares now. */
  declare(page: string, part: string, items: readonly T[]): void {
    const own = this.#parts.get(page) ?? new Map<string, readonly T[]>();
    if (items.length === 0) own.delete(part);
    else own.set(part, items);
    if (own.size === 0) {
      this.#parts.delete(page);
      this.#pages.delete(page);
      return;
    }
    this.#parts.set(page, own);
    const all = [...own.values()].flat();
    if (new Set(all.map(this.idOf)).size !== all.length)
      throw new Error(`${this.what} of ${page} share an id`);
    this.#pages.set(page, all);
  }

  /** What `part` of `page` declared last. */
  declared(page: string, part: string): readonly T[] {
    return this.#parts.get(page)?.get(part) ?? this.#none;
  }

  /** Every part's of `page`: the same array until one declares again. */
  of(page: string | undefined): readonly T[] {
    return page === undefined
      ? this.#none
      : (this.#pages.get(page) ?? this.#none);
  }

  /** Every page that has any, and its. */
  get pages(): ReadonlyMap<string, readonly T[]> {
    return this.#pages;
  }

  clear(): void {
    this.#parts.clear();
    this.#pages.clear();
  }
}
