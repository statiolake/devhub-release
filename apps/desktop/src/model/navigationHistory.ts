/**
 * Back and Forward, as a browser has them, over the places DevHub has shown.
 *
 * DevHub's shell shows one thing at a time in its content area: a Workspace's
 * workbench, an Agent on its own, or the two side by side. That *selection*
 * (`AppModel.selection`) is the shell's notion of "where you are", and an
 * entry is it — with, on the Orchestrator row, what the row's pane shows (the
 * board, or an escalation open over it: `model/orchestratorView.ts`), because
 * opening an escalation is following a link — and, in a Workspace's tree,
 * the tab on screen: Back and Forward step through (Workspace, tab), never
 * between the panes of one tab, and the pane that had the keys in a tab
 * is how the entry was left (`NavigationPlace`). This module is generic over
 * the entry so that it stays a list and a cursor and nothing else: what makes
 * two entries the same, and whether one still names something, are questions
 * the model answers and hands in.
 *
 * The rules are the ones every browser has taught everyone, because a
 * history that behaves differently from that one is a history people stop
 * trusting:
 *
 * - **A visit after going back cuts off what was ahead.** Forward is "undo my
 *   Back", and once you have gone somewhere new there is nothing it could
 *   undo.
 * - **A place is somewhere you were, not somewhere you passed.** The model
 *   records a place when the person *does* something there — a key, a click,
 *   a scroll inside it — or arrives there on purpose (a new Agent, an opened
 *   Workspace, a click on a Sidebar row, the command line's `focus`: a
 *   selection with `reason: "explicit"`), never because the selection passed
 *   over it (`Cmd+Q N/P`, the Sidebar's keyboard). So the place on screen may be one history
 *   has no entry for (`here`, below): Back from it goes to the latest place
 *   recorded, which is the cursor's own entry, and Forward is what it was.
 * - **Going back or forward is not a visit.** The cursor moves, and the
 *   selection follows it; nothing is recorded.
 * - **The same place twice in a row is one entry.** Clicking the row you are
 *   on, or a revision that changed something other than the selection, is not
 *   somewhere to go back to.
 * - **A place that has gone is skipped, not refused.** A closed Agent or
 *   Workspace stays in the list — removing it would make the person's
 *   position jump under them — and Back steps over it to the nearest place
 *   that is still there. A button that is enabled only to do nothing would be
 *   a lie, so `canGoBack` answers the same question Back acts on.
 * - **An arrow is enabled exactly when pressing it changes the place on
 *   screen, and every press does.** Sameness is asked of the entries as
 *   they are on screen *now* (`same`, the model's `samePlace`), not as
 *   they were recorded: an entry that is the place on screen is never a
 *   step. A Workspace recorded before its first pane was laid out is the
 *   tab it shows now; it was once a second entry that Back landed on with
 *   nothing moving. A press that arrives
 *   where the window already was is a fault the model throws, not a
 *   silent nothing.
 * - **It is bounded.** The oldest entries fall off the front; a history
 *   nobody will step back through a hundred times is not worth keeping.
 *
 * It is not persisted. The state file says where the window was, and that is
 * where it opens; a history of Agents that may not come back after a restart
 * would mostly be entries to skip, so it starts again with every launch.
 */

/** How many entries are kept. The oldest goes first. */
export const NAVIGATION_HISTORY_LIMIT = 100;

export type NavigationDirection = "back" | "forward";

export interface NavigationHistoryOptions<T> {
  /** Whether two entries are the same place. */
  readonly same: (left: T, right: T) => boolean;
  readonly limit?: number;
}

export class NavigationHistory<T> {
  private entries: T[];
  /**
   * Each entry's identity, parallel to `entries`: what a page files the
   * state it restores under (a board's scroll, its folded lanes), the way a
   * browser keeps scroll and form state per entry rather than per URL. A
   * replace keeps it — the same entry, written over — and a visit makes a
   * new one, so a place visited twice is two entries, each as it was left.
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

  /** Where the cursor is: the place on screen, as far as history knows. */
  get current(): T {
    return this.entries[this.index];
  }

  /** The cursor's entry's identity (see `ids`). */
  get currentId(): number {
    return this.ids[this.index];
  }

  /**
   * What `of` reads in the entries, each once, the last one been to first:
   * what is ahead of the cursor was left to go back, so it is later than what
   * is behind.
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

  /** For tests and for reading: every entry, oldest first. */
  get list(): readonly T[] {
    return this.entries;
  }

  get position(): number {
    return this.index;
  }

  /**
   * Write `entry` over the cursor's entry when it is the same place, and
   * answer whether it was.
   *
   * An entry is a place *and* how the place was left — what `same` does not
   * compare (a popover open over the Orchestrator's diagram): the way a
   * browser's entry keeps its state as the page changes it. So the cursor's
   * entry always holds the place as it is on screen, Back and Forward bring
   * it back so, and writing it is neither a visit nor a replace: nothing
   * ahead is cut off and no other entry is touched.
   */
  keep(entry: T): boolean {
    if (!this.same(this.current, entry)) return false;
    this.entries[this.index] = entry;
    return true;
  }

  /**
   * Note that the selection is now `entry`.
   *
   * `replace` is for a move that is not a new place: the model passes it when
   * the selection changes within the same arrangement — the keyboard moving
   * between the halves of one split — so the entry is updated in place and
   * Back still means "the place before this split".
   *
   * The same place as the cursor's entry is no visit: it is kept (`keep`).
   *
   * Answers whether the place changed.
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
   * `entry` is the place now, and an entry of its own after the cursor's
   * whatever the cursor's is: for a place that is the cursor's *for now*
   * and will not always be (a Workspace recorded with nothing laid out,
   * and the first tab laid out in it — the model's `recordSelection`).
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
   * Start again from `entry`, with nothing behind or ahead.
   *
   * For the launch: the selection the state file restored is where history
   * begins, not a step after the Scratch the model is built on.
   */
  reset(entry: T): void {
    this.entries = [entry];
    this.ids = [this.nextId++];
    this.index = 0;
  }

  /**
   * The index Back or Forward would land on, or nothing.
   *
   * `here` is the place on screen. When it is not the cursor's entry — the
   * selection moved on without anything being done there — Back starts at the
   * cursor's own entry, the last place that was recorded.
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
      // A neighbour that is the place on screen is no move: two entries can
      // become the same once what was between them has been skipped.
      if (!exists(entry) || this.same(entry, here)) continue;
      return at;
    }
    return undefined;
  }

  /** Whether `go(direction)` would go anywhere. */
  can(
    direction: NavigationDirection,
    exists: (entry: T) => boolean,
    here: T = this.current,
  ): boolean {
    return this.target(direction, exists, here) !== undefined;
  }

  /**
   * Where `go(direction)` would land, without moving: for a control whose
   * meaning depends on it — an escalation's own "back to the board" is Back
   * when Back leads to that board (`AppModel.leaveOrchestratorView`).
   */
  peek(
    direction: NavigationDirection,
    exists: (entry: T) => boolean,
    here: T = this.current,
  ): T | undefined {
    const at = this.target(direction, exists, here);
    return at === undefined ? undefined : this.entries[at];
  }

  /**
   * Move the cursor, and say where to: the caller then selects it.
   *
   * Nothing when there is nowhere to go, and then the cursor has not moved.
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
