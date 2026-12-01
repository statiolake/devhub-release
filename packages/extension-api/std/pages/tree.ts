import type {
  Action,
  ActionItem,
  EmptyNode,
  ListNode,
  ListRow,
} from "../../devhub.js";
import { FocusKeeper, resolveRows } from "./rows.js";

/** A file of the tree: its `path` is its row's id; the rest is the row's. */
export type TreeEntry = Omit<
  ListRow,
  "id" | "label" | "children" | "collapsed"
> & {
  /** `/`-separated, with no empty segment. */
  readonly path: string;
  /** The row's text; the last segment of the path when absent (the whole path in `paths` mode). */
  readonly label?: string;
};

export interface TreeModelOptions {
  readonly id: string;
  /** `tree` (folders, single-child ones folded to one row as `src/main`) or `paths` (flat rows, each its whole path). */
  readonly mode?: "tree" | "paths";
  /** Actions every row takes. */
  readonly actions?: readonly Action[];
  readonly emptyMessage?: string;
}

/**
 * The file list as a tree or as paths. A folder's row id is its path with a
 * trailing `/` (a file's id is its path, so the two never meet); a folded
 * folder's is its deepest folder's. Folders come before files, each sorted
 * by name (code units, so the order is the same everywhere).
 */
export interface TreeModel {
  set(entries: readonly TreeEntry[]): void;
  mode: "tree" | "paths";
  readonly focused: string | undefined;
  focus(id: string): void;
  apply(item: ActionItem): void;
  /** Collapses or expands a folder. */
  toggle(id: string): void;
  collapseAll(): void;
  expandAll(): void;
  render(): ListNode | EmptyNode;
}

interface Node {
  readonly name: string;
  readonly path: string;
  readonly children: Map<string, Node>;
  entry?: TreeEntry;
}

export function treeModel(options: TreeModelOptions): TreeModel {
  const state = new Map<string, boolean>();
  const focus = new FocusKeeper();
  let mode: "tree" | "paths" = options.mode ?? "tree";
  let entries: readonly TreeEntry[] = [];
  let folders: readonly string[] = [];
  let node: ListNode | EmptyNode = empty();

  function empty(): EmptyNode {
    return {
      type: "empty",
      id: options.id,
      message: options.emptyMessage ?? "Nothing to show.",
    };
  }

  function build(): void {
    const top =
      mode === "paths" ? pathRows(entries) : treeRows(buildTree(entries));
    const resolved = resolveRows(top, state, false);
    folders = resolved.folders;
    focus.reconcile(resolved.visible, resolved.parents);
    if (resolved.rows.length === 0) {
      node = empty();
      return;
    }
    node = {
      type: "list",
      id: options.id,
      rows: resolved.rows,
      ...(focus.id === undefined ? {} : { focus: focus.id }),
      ...(options.actions === undefined ? {} : { actions: options.actions }),
    };
  }

  return {
    set(next) {
      entries = next;
      build();
    },
    get mode() {
      return mode;
    },
    set mode(next) {
      mode = next;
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
      if (!folders.includes(id)) throw new Error(`no folder "${id}"`);
      state.set(id, !(state.get(id) ?? false));
      build();
    },
    collapseAll() {
      for (const id of folders) state.set(id, true);
      build();
    },
    expandAll() {
      state.clear();
      build();
    },
    render: () => node,
  };
}

function entryRow(entry: TreeEntry, label: string): ListRow {
  const { path, label: _label, ...rest } = entry;
  return { ...rest, id: path, label };
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function pathRows(entries: readonly TreeEntry[]): ListRow[] {
  const seen = new Set<string>();
  for (const entry of entries) {
    check(entry.path);
    if (seen.has(entry.path)) throw new Error(`duplicate path "${entry.path}"`);
    seen.add(entry.path);
  }
  return [...entries]
    .sort((a, b) => compare(a.path, b.path))
    .map((entry) => entryRow(entry, entry.label ?? entry.path));
}

function check(path: string): readonly string[] {
  const segments = path.split("/");
  if (segments.some((segment) => segment === "")) {
    throw new Error(`path "${path}" has an empty segment`);
  }
  return segments;
}

function buildTree(entries: readonly TreeEntry[]): Node {
  const root: Node = { name: "", path: "", children: new Map() };
  for (const entry of entries) {
    const segments = check(entry.path);
    let at = root;
    segments.forEach((name, i) => {
      if (at.entry !== undefined) {
        throw new Error(
          `"${at.path}" is a file and also a folder of "${entry.path}"`,
        );
      }
      let next = at.children.get(name);
      if (next === undefined) {
        next = {
          name,
          path: at.path === "" ? name : `${at.path}/${name}`,
          children: new Map(),
        };
        at.children.set(name, next);
      }
      at = next;
      if (i === segments.length - 1) {
        if (at.entry !== undefined || at.children.size > 0) {
          throw new Error(
            at.entry !== undefined
              ? `duplicate path "${entry.path}"`
              : `"${entry.path}" is a file and also a folder`,
          );
        }
        at.entry = entry;
      }
    });
  }
  return root;
}

function treeRows(parent: Node): ListRow[] {
  const kids = [...parent.children.values()].sort(
    (a, b) =>
      Number(a.entry !== undefined) - Number(b.entry !== undefined) ||
      compare(a.name, b.name),
  );
  return kids.map((kid) => {
    if (kid.entry !== undefined) {
      return entryRow(kid.entry, kid.entry.label ?? kid.name);
    }
    // A folder holding only a folder is folded into it.
    let deepest = kid;
    let label = kid.name;
    for (;;) {
      const only =
        deepest.children.size === 1
          ? [...deepest.children.values()][0]
          : undefined;
      if (only === undefined || only.entry !== undefined) break;
      deepest = only;
      label += `/${only.name}`;
    }
    return {
      id: `${deepest.path}/`,
      label,
      icon: "folder",
      children: treeRows(deepest),
    };
  });
}
