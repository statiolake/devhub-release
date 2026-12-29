import type {
  Action,
  ActionItem,
  EmptyNode,
  ListNode,
  ListRow,
} from "../../devhub.js";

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

export const duplicateRow = (id: string) =>
  new Error(`duplicate row id "${id}"`);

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
    if (parents.has(row.id)) throw duplicateRow(row.id);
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

export interface RowModelOptions {
  /** The `list` node's id (an `empty` node answering for it has the same). */
  readonly id: string;
  /** Actions every row takes. */
  readonly actions?: readonly Action[];
  /** What `render` says when there is no row (`Nothing to show.`). */
  readonly emptyMessage?: string;
}

/** What every model of a `list` node does, whatever its rows are made from. */
export interface RowModel {
  /** The focused row's id. */
  readonly focused: string | undefined;
  /** Focuses a row on screen; any other id is an error. */
  focus(id: string): void;
  /** Takes an action's row as the focus (`onAction`'s item); an item with no row is left alone. */
  apply(item: ActionItem): void;
  /** The `list` node, or `empty` with no rows. */
  render(): ListNode | EmptyNode;
}

/** A `RowModel`'s node and focus: `drawn` as its rows change, `with` its own members. */
export class Rows {
  readonly #focus = new FocusKeeper();
  readonly #options: RowModelOptions;
  #node: ListNode | EmptyNode;

  constructor(options: RowModelOptions) {
    this.#options = options;
    this.#node = this.#empty();
  }

  /** The node as it is drawn now. */
  get node(): ListNode | EmptyNode {
    return this.#node;
  }

  #empty(): EmptyNode {
    const { id, emptyMessage } = this.#options;
    return { type: "empty", id, message: emptyMessage ?? "Nothing to show." };
  }

  /** The rows are now `body`'s; undefined: there is none. */
  drawn(
    on: Pick<Resolved, "visible" | "parents">,
    body: Pick<ListNode, "rows" | "sections"> | undefined,
  ): void {
    this.#focus.reconcile(on.visible, on.parents);
    if (body === undefined) {
      this.#node = this.#empty();
      return;
    }
    const { id, actions } = this.#options;
    const focus = this.#focus.id;
    this.#node = {
      type: "list",
      id,
      ...body,
      ...(focus === undefined ? {} : { focus }),
      ...(actions === undefined ? {} : { actions }),
    };
  }

  /**
   * `own` with every `RowModel` member beside them. `Own` is `own`'s alone:
   * read from the type the caller answers with, it would ask `own` for the
   * members given here.
   */
  with<Own extends object>(own: Own): NoInfer<Own> & RowModel {
    const focus = this.#focus;
    const render = () => this.node;
    const shared: RowModel = {
      get focused() {
        return focus.id;
      },
      focus: (id) => focus.focus(id),
      apply(item) {
        if (item.row !== undefined) focus.focus(item.row);
      },
      render,
    };
    return Object.defineProperties(
      own,
      Object.getOwnPropertyDescriptors(shared),
    ) as NoInfer<Own> & RowModel;
  }
}
