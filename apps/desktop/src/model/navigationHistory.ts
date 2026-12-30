/**
 * Back and Forward over the places DevHub has shown, by a browser's rules
 * (`docs/window-and-pages.md`, "Back and Forward"): a history that behaves
 * differently from that one is a history people stop trusting. An entry is
 * `NavigationPlace` (`model/appModel.ts`); this module is generic over it so
 * that it stays a list and a cursor and nothing else.
 *
 * The place on screen may be one history has no entry for (`here`, below).
 * Whether two places are the same is asked of the entries as they are on screen
 * *now*, not as they were recorded: a Workspace recorded before its first pane
 * was laid out is the tab it shows now.
 *
 * It is not persisted: a history of Agents that may not come back after a
 * restart would mostly be entries to skip.
 */

/** The oldest goes first. */
export const NAVIGATION_HISTORY_LIMIT = 100;

export type NavigationDirection = "back" | "forward";

export interface NavigationHistoryOptions<T> {
  readonly same: (left: T, right: T) => boolean;
  readonly limit?: number;
}

export class NavigationHistory<T> {
  private entries: T[];
  /**
   * Each entry's identity, parallel to `entries`: what a page files the state
   * it restores under (a board's scroll, its folded lanes), the way a browser
   * keeps scroll and form state per entry rather than per URL. A place visited
   * twice is two entries, each as it was left.
   */
  private ids: number[];
  private nextId = 1;
  private index: number;
  private readonly same: (left: T, right: T) => boolean;
  private readonly limit: number;

  constructor(initial: T, options: NavigationHistoryOptions<T>) {
    this.same = options.same;
    this.limit = Math.max(1, options.limit ?? NAVIGATION_HISTORY_LIMIT);
    this.entries = [initial];
    this.ids = [this.nextId++];
    this.index = 0;
  }

  /** The place on screen, as far as history knows. */
  get current(): T {
    return this.entries[this.index];
  }

  get currentId(): number {
    return this.ids[this.index];
  }

  /**
   * What `of` reads in the entries, each once: what is ahead of the cursor was
   * left to go back, so it is later than what is behind.
   */
  latestFirst<P>(
    of: (entry: T) => P,
    same: (left: P, right: P) => boolean,
  ): readonly P[] {
    const found: P[] = [];
    for (let at = this.entries.length - 1; at >= 0; at -= 1) {
      const place = of(this.entries[at]);
      if (!found.some((one) => same(one, place))) found.push(place);
    }
    return found;
  }

  /** Oldest first. */
  get list(): readonly T[] {
    return this.entries;
  }

  get position(): number {
    return this.index;
  }

  /**
   * Write `entry` over the cursor's entry when it is the same place, and answer
   * whether it was.
   *
   * An entry is a place *and* how the place was left, what `same` does not
   * compare (a popover open over the Orchestrator's diagram), so that Back and
   * Forward bring it back as it was. Neither a visit nor a replace: nothing
   * ahead is cut off.
   */
  keep(entry: T): boolean {
    if (!this.same(this.current, entry)) return false;
    this.entries[this.index] = entry;
    return true;
  }

  /**
   * For what an entry names that goes by another name now: whether one is
   * another than it was. No visit: the entries, their ids and the cursor stay.
   */
  rewrite(next: (entry: T) => T): boolean {
    const were = this.entries;
    this.entries = were.map(next);
    return this.entries.some((entry, at) => entry !== were[at]);
  }

  /**
   * Note that the selection is now `entry`, and answer whether the place
   * changed.
   *
   * `replace` is for a move that is not a new place: the entry is updated in
   * place, and Back still leads where it did.
   */
  visit(entry: T, replace = false): boolean {
    if (this.keep(entry)) return false;
    if (replace) {
      this.entries[this.index] = entry;
      return true;
    }
    this.add(entry);
    return true;
  }

  /**
   * `entry` is an entry of its own whatever the cursor's is: for a place that
   * is the cursor's *for now* and will not always be (a Workspace recorded with
   * nothing laid out, and the first tab laid out in it).
   */
  add(entry: T): void {
    this.entries.splice(this.index + 1);
    this.ids.splice(this.index + 1);
    this.entries.push(entry);
    this.ids.push(this.nextId++);
    if (this.entries.length > this.limit) {
      const over = this.entries.length - this.limit;
      this.entries.splice(0, over);
      this.ids.splice(0, over);
    }
    this.index = this.entries.length - 1;
  }

  /**
   * For the launch: the selection the state file restored is where history
   * begins, not a step after the Scratch the model is built on.
   */
  reset(entry: T): void {
    this.entries = [entry];
    this.ids = [this.nextId++];
    this.index = 0;
  }

  /**
   * The index Back or Forward would land on. When `here`, the place on screen,
   * is not the cursor's entry, Back starts at the cursor's own entry, the last
   * place that was recorded.
   */
  private target(
    direction: NavigationDirection,
    exists: (entry: T) => boolean,
    here: T,
  ): number | undefined {
    const step = direction === "back" ? -1 : 1;
    const start =
      direction === "back" && !this.same(this.current, here)
        ? this.index
        : this.index + step;
    for (let at = start; at >= 0 && at < this.entries.length; at += step) {
      const entry = this.entries[at];
      // Two entries can become the same place once what was between them has
      // been skipped.
      if (!exists(entry) || this.same(entry, here)) continue;
      return at;
    }
    return undefined;
  }

  can(
    direction: NavigationDirection,
    exists: (entry: T) => boolean,
    here: T = this.current,
  ): boolean {
    return this.target(direction, exists, here) !== undefined;
  }

  /** Without moving: for a control whose meaning depends on it. */
  peek(
    direction: NavigationDirection,
    exists: (entry: T) => boolean,
    here: T = this.current,
  ): T | undefined {
    const at = this.target(direction, exists, here);
    return at === undefined ? undefined : this.entries[at];
  }

  /**
   * The caller then selects it. Nothing when there is nowhere to go, and then
   * the cursor has not moved.
   */
  go(
    direction: NavigationDirection,
    exists: (entry: T) => boolean,
    here: T = this.current,
  ): T | undefined {
    const at = this.target(direction, exists, here);
    if (at === undefined) return undefined;
    this.index = at;
    return this.entries[at];
  }
}
