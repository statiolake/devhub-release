import type {
  ActionItem,
  Action,
  EmptyNode,
  ListNode,
  ListRow,
  ListSection,
} from "../../devhub.js";
import { FocusKeeper, resolveRows } from "./rows.js";

export interface SectionSpec {
  readonly id: string;
  readonly title: string;
  /** Shown on the heading; the number of its items when absent. */
  readonly badge?: string | number;
  readonly collapsed?: boolean;
}

/** A row, and the section it belongs to when the model has sections. */
export interface ListItem extends ListRow {
  readonly section?: string;
}

export interface ListModelOptions {
  /** The `list` node's id (an `empty` node answering for it has the same). */
  readonly id: string;
  /** Sections in the order shown; items name theirs with `section`. Without it the rows have no heading. */
  readonly sections?: readonly SectionSpec[];
  /** Actions every row takes. */
  readonly actions?: readonly Action[];
  /** What `render` says when there is no row (`Nothing to show.`). */
  readonly emptyMessage?: string;
}

/**
 * A `list` node's model: the items grouped into sections, the collapse of
 * sections and of rows with children, and the focused row, all kept while
 * `set` brings new items (see `FocusKeeper`).
 */
export interface ListModel {
  set(items: readonly ListItem[]): void;
  /** The focused row's id. */
  readonly focused: string | undefined;
  /** Focuses a row on screen; any other id is an error. */
  focus(id: string): void;
  /** Takes an action's row as the focus (`onAction`'s item); an item with no row is left alone. */
  apply(item: ActionItem): void;
  /** Collapses or expands a section or a row with children. */
  toggle(id: string): void;
  /** The `list` node, or `empty` with no rows. */
  render(): ListNode | EmptyNode;
}

export function listModel(options: ListModelOptions): ListModel {
  const specs = options.sections;
  if (specs !== undefined) {
    const seen = new Set<string>();
    for (const spec of specs) {
      if (seen.has(spec.id)) throw new Error(`duplicate section "${spec.id}"`);
      seen.add(spec.id);
    }
  }
  const rowState = new Map<string, boolean>();
  const sectionState = new Map<string, boolean>();
  const focus = new FocusKeeper();
  let items: readonly ListItem[] = [];
  let built: { node: ListNode | EmptyNode } = { node: empty() };

  function empty(): EmptyNode {
    return {
      type: "empty",
      id: options.id,
      message: options.emptyMessage ?? "Nothing to show.",
    };
  }

  function plain(item: ListItem): ListRow {
    const { section: _section, ...row } = item;
    return row;
  }

  function build(): void {
    const groups: { spec: SectionSpec | undefined; items: ListItem[] }[] =
      specs === undefined
        ? [{ spec: undefined, items: [...items] }]
        : specs.map((spec) => ({ spec, items: [] }));
    for (const item of items) {
      if (specs === undefined) {
        if (item.section !== undefined) {
          throw new Error(
            `row "${item.id}" names section "${item.section}" but the list has none`,
          );
        }
        continue;
      }
      const group = groups.find((g) => g.spec?.id === item.section);
      if (group === undefined) {
        throw new Error(
          `row "${item.id}" is in section "${item.section ?? ""}", which the list does not declare`,
        );
      }
      group.items.push(item);
    }
    const shown = groups.filter((g) => g.items.length > 0);
    const parents = new Map<string, string | undefined>();
    const visible: string[] = [];
    const sections: ListSection[] = [];
    let top: readonly ListRow[] = [];
    for (const group of shown) {
      const sectionCollapsed =
        group.spec === undefined
          ? false
          : (sectionState.get(group.spec.id) ?? group.spec.collapsed ?? false);
      const resolved = resolveRows(
        group.items.map(plain),
        rowState,
        false,
        parents,
        // Rows of a collapsed section are not on screen: resolved into a scratch order.
        sectionCollapsed ? [] : visible,
      );
      if (group.spec === undefined) {
        top = resolved.rows;
        continue;
      }
      sections.push({
        id: group.spec.id,
        title: group.spec.title,
        badge: group.spec.badge ?? group.items.length,
        collapsed: sectionCollapsed,
        rows: resolved.rows,
      });
    }
    focus.reconcile(visible, parents);
    if (shown.length === 0) {
      built = { node: empty() };
      return;
    }
    const node: ListNode = {
      type: "list",
      id: options.id,
      ...(specs === undefined ? { rows: top } : { sections }),
      ...(focus.id === undefined ? {} : { focus: focus.id }),
      ...(options.actions === undefined ? {} : { actions: options.actions }),
    };
    built = { node };
  }

  return {
    set(next) {
      items = next;
      build();
    },
    get focused() {
      return focus.id;
    },
    focus: (id) => focus.focus(id),
    apply(item) {
      if (item.row !== undefined) focus.focus(item.row);
    },
    toggle(id) {
      const section = specs?.find((spec) => spec.id === id);
      if (section !== undefined) {
        sectionState.set(
          id,
          !(sectionState.get(id) ?? section.collapsed ?? false),
        );
      } else {
        const row = findRow(built.node, id);
        if (row === undefined) throw new Error(`no row or section "${id}"`);
        rowState.set(id, !(row.collapsed ?? false));
      }
      build();
    },
    render: () => built.node,
  };
}

function findRow(node: ListNode | EmptyNode, id: string): ListRow | undefined {
  if (node.type !== "list") return undefined;
  const walk = (rows: readonly ListRow[]): ListRow | undefined => {
    for (const row of rows) {
      if (row.id === id) return row;
      const inner = row.children === undefined ? undefined : walk(row.children);
      if (inner !== undefined) return inner;
    }
    return undefined;
  };
  return (
    walk(node.rows ?? []) ??
    walk((node.sections ?? []).flatMap((section) => section.rows))
  );
}
