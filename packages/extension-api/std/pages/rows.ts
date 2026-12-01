import type { ListRow } from "../../devhub.js";

/**
 * What both row models share: collapse state kept by row id, the order of
 * the rows on screen, and the focused row kept across renders.
 */

export interface Resolved {
  /** The rows with `collapsed` set (on rows that have children). */
  readonly rows: readonly ListRow[];
  /** The ids of the rows on screen, top to bottom (a collapsed row's children are not). */
  readonly visible: readonly string[];
  /** Every row's parent, hidden rows included; top-level rows map to `undefined`. */
  readonly parents: ReadonlyMap<string, string | undefined>;
  /** The ids of the rows that have children. */
  readonly folders: readonly string[];
}

/**
 * Applies the collapse state: a row's is `state`'s, else its own
 * `collapsed`, else `byDefault`. A duplicate id is an error: ids are what
 * the page and the focus are kept by.
 */
export function resolveRows(
  rows: readonly ListRow[],
  state: ReadonlyMap<string, boolean>,
  byDefault: boolean,
  parents: Map<string, string | undefined> = new Map(),
  visible: string[] = [],
  folders: string[] = [],
  parent: string | undefined = undefined,
  shown = true,
): Resolved {
  const out: ListRow[] = rows.map((row) => {
    if (parents.has(row.id)) throw new Error(`duplicate row id "${row.id}"`);
    parents.set(row.id, parent);
    if (shown) visible.push(row.id);
    if (row.children === undefined || row.children.length === 0) return row;
    folders.push(row.id);
    const collapsed = state.get(row.id) ?? row.collapsed ?? byDefault;
    const inner = resolveRows(
      row.children,
      state,
      byDefault,
      parents,
      visible,
      folders,
      row.id,
      shown && !collapsed,
    );
    return { ...row, collapsed, children: inner.rows };
  });
  return { rows: out, visible, parents, folders };
}

/**
 * The focused row, kept while the rows change: a row that is still on
 * screen stays focused; one that is hidden by a collapsed ancestor moves
 * the focus to the nearest ancestor on screen; one that is gone moves it to
 * the next surviving row below it, else the nearest above.
 */
export class FocusKeeper {
  #id: string | undefined;
  #order: readonly string[] = [];

  get id(): string | undefined {
    return this.#id;
  }

  /** Focuses a row that is on screen; any other id is an error. */
  focus(id: string): void {
    if (!this.#order.includes(id)) {
      throw new Error(`cannot focus "${id}": it is not a row on screen`);
    }
    this.#id = id;
  }

  /** The rows changed: keeps or moves the focus; the first row when none was. */
  reconcile(
    visible: readonly string[],
    parents: ReadonlyMap<string, string | undefined>,
  ): void {
    const old = this.#order;
    const was = this.#id;
    this.#order = visible;
    if (was === undefined || visible.includes(was)) {
      this.#id ??= visible[0];
      if (visible.length === 0) this.#id = undefined;
      return;
    }
    for (let up = parents.get(was); up !== undefined; up = parents.get(up)) {
      if (visible.includes(up)) {
        this.#id = up;
        return;
      }
    }
    const at = old.indexOf(was);
    const alive = new Set(visible);
    const below = old.slice(at + 1).find((id) => alive.has(id));
    const above = old
      .slice(0, Math.max(at, 0))
      .reverse()
      .find((id) => alive.has(id));
    this.#id = below ?? above ?? visible[0];
  }
}
