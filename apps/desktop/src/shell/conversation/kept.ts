/**
 * What was made once at a cost and is drawn again: kept by what it was made
 * from, so many at most, the one unused the longest out first.
 */

import { useEffect, useState } from "react";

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
    this.#by.delete(key);
    this.#by.set(key, value);
    if (this.#by.size > this.most)
      this.#by.delete(this.#by.keys().next().value!);
  }

  delete(key: string): void {
    this.#by.delete(key);
  }
}

/**
 * Drawings a library makes later (Mermaid's, a chart, a deck), each made
 * once: the same block drawn again — the answer settling, the transcript
 * scrolled back — is the same promise, and starts as the picture when that
 * has arrived.
 */
export class KeptDrawings<T> {
  readonly #kept: KeptByKey<{ readonly made: Promise<T>; arrived?: T }>;

  constructor(most: number) {
    this.#kept = new KeptByKey(most);
  }

  /** The drawing of `key`, if it has arrived. */
  drawn(key: string): T | undefined {
    return this.#kept.get(key)?.arrived;
  }

  /**
   * The drawing of `key`, made with `make` unless it was. One that `again`
   * says is not to be kept (its library would not load) is made anew when it
   * is next asked for.
   */
  render(
    key: string,
    make: () => Promise<T>,
    again: (drawing: T) => boolean,
  ): Promise<T> {
    const hit = this.#kept.get(key);
    if (hit !== undefined) return hit.made;
    const entry: { readonly made: Promise<T>; arrived?: T } = { made: make() };
    this.#kept.set(key, entry);
    void entry.made.then((drawing) => {
      if (again(drawing)) this.#kept.delete(key);
      else entry.arrived = drawing;
    });
    return entry.made;
  }
}

/** What a drawing of `source` under `theme` is kept by. */
export function drawingKey(source: string, theme: unknown): string {
  return `${JSON.stringify(theme)}\n${source}`;
}

/** A library's drawings of a source, under a theme where it has one. */
export interface Renderer<T, Theme> {
  readonly render: (source: string, theme: Theme) => Promise<T>;
  /** The one that has arrived already. */
  readonly drawn: (source: string, theme: Theme) => T | undefined;
}

/**
 * `source` drawn by `renderer`, `undefined` until it arrives. A drawing in
 * the last theme stands until this one's arrives, so a theme change does not
 * flash the source; a drawing of another source is not this one. With no
 * renderer, never.
 */
export function useDrawn<T, Theme>(
  renderer: Renderer<T, Theme> | undefined,
  source: string,
  theme: Theme,
): T | undefined {
  const [held, setHeld] = useState<
    { readonly source: string; readonly drawing: T } | undefined
  >(() => {
    const drawing = renderer?.drawn(source, theme);
    return drawing === undefined ? undefined : { source, drawing };
  });
  useEffect(() => {
    if (renderer === undefined) return;
    let current = true;
    void renderer.render(source, theme).then((drawing) => {
      if (current) setHeld({ source, drawing });
    });
    return () => {
      current = false;
    };
  }, [renderer, source, theme]);
  return held?.source === source ? held.drawing : undefined;
}
