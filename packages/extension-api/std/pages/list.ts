import type {
  EmptyNode,
  ListNode,
  ListRow,
  ListSection,
} from "../../devhub.js";
import {
  resolveRows,
  type RowModel,
  type RowModelOptions,
  Rows,
} from "./rows.js";

export type SectionSpec = Omit<ListSection, "rows">;

/** A row, and the section it belongs to when the model has sections. */
export interface ListItem extends ListRow {
  readonly section?: string;
}

export interface ListModelOptions extends RowModelOptions {
  /** Sections in the order shown; items name theirs with `section`. Without it the rows have no heading. */
  readonly sections?: readonly SectionSpec[];
}

/**
 * A `list` node's model: the items grouped into sections, the collapse of
 * sections and of rows with children, and the focused row, all kept while
 * `set` brings new items (see `FocusKeeper`).
 */
export interface ListModel extends RowModel {
  set(items: readonly ListItem[]): void;
  /** Collapses or expands a section or a row with children. */
  toggle(id: string): void;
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
  const drawn = new Rows(options);
  let items: readonly ListItem[] = [];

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
    drawn.drawn(
      { visible, parents },
      shown.length === 0
        ? undefined
        : specs === undefined
          ? { rows: top }
          : { sections },
    );
  }

  return drawn.with({
    set(next: readonly ListItem[]) {
      items = next;
      build();
    },
    toggle(id: string) {
      const section = specs?.find((spec) => spec.id === id);
      if (section !== undefined) {
        sectionState.set(
          id,
          !(sectionState.get(id) ?? section.collapsed ?? false),
        );
      } else {
        const row = findRow(drawn.node, id);
        if (row === undefined) throw new Error(`no row or section "${id}"`);
        rowState.set(id, !(row.collapsed ?? false));
      }
      build();
    },
  });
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
