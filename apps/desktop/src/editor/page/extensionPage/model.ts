/**
 * An extension's page, as DevHub holds it (`docs/editor-extensions.md`,
 * "The page"; XT6): the regions the `ui` part last rendered, and what the
 * person did to them that the part does not hold — which region has the
 * keys, each list's focused row, its filter, the rows opened or closed.
 * Pure: the keys and the trees in, the state and the effects out. The same
 * model serves both placements: a `page` buffer's window in an Editor and a
 * right-area tab (`side`).
 *
 * **The tree diff.** `render` takes the part's new regions and keeps the
 * person's state by node id and row id: a focused row still there stays
 * focused, a gone one gives the focus to the row now at its place; a row's
 * open state is the person's until the part changes that row's `collapsed`,
 * and then the part's. A list's `focus` moves the focus when the part
 * changes it. React draws what changed.
 *
 * **Keys.** On a list: `j k gg G <C-d> <C-u>` with counts, `/` to filter,
 * `<CR>`/`o` to activate (a row with children opens or closes; any other
 * row is the `activate` action), `za`, `l`, `h` to open and close, a row's
 * and the list's `actions` by their keys (before DevHub's). `<Tab>` and
 * `<S-Tab>` go between the regions that take keys. In the `editor`
 * placement `CTRL-W` and `:` are the Editor's (`engine`); in `side`
 * they are free for the page's actions. `q` is the page's own key in both:
 * no macro recording on a page, no close (decision 13). A row's `menu` (`m`, `<S-F10>`), `g?`
 * and the fields' `i` are XT7's and XT8's.
 */

import { parseKeys } from "../../core/keys";
import {
  EMPTY_FORM,
  clickField,
  diffForm,
  formKey,
  leaveField,
  typeInto,
  type FormState,
} from "./formModel";
import {
  EMPTY_TABLE,
  diffTable,
  sortBy,
  sortedRows,
  tableKey,
  type TableState,
} from "./tableModel";
import type {
  ActionItem,
  EmptyNode,
  ListNode,
  ListRow,
  PageNode,
  ToolbarNode,
} from "../../../../../../packages/extension-api/devhub";

/** A key in the Editor's notation (`j`, `<C-d>`, `<S-Tab>`). */
export type PageKey = string;

export type PagePlacement = "editor" | "side";

/** A region: one of the part's top-level nodes, by its id or its place. */
export function regionKey(node: PageNode, index: number): string {
  return node.id ?? `#${String(index)}`;
}

/** A pane of a `split`: its key is under the split's. */
export function childKey(
  parent: string,
  node: PageNode,
  index: number,
): string {
  return `${parent}/${node.id ?? `#${String(index)}`}`;
}

export interface Leaf {
  readonly key: string;
  readonly node: PageNode;
}

/** The nodes that are drawn whole, a `split`'s panes in its place, each with its key. */
export function leaves(regions: readonly PageNode[]): Leaf[] {
  const out: Leaf[] = [];
  const walk = (node: PageNode, key: string): void => {
    if (node.type === "split") {
      node.panes.forEach((pane, i) => {
        walk(pane, childKey(key, pane, i));
      });
    } else {
      out.push({ key, node });
    }
  };
  regions.forEach((node, i) => {
    walk(node, regionKey(node, i));
  });
  return out;
}

/** What the person did to one list that the part does not hold. */
export interface ListState {
  readonly focus: string | undefined;
  readonly filter: string;
  /** Rows the person opened (`true`) or closed (`false`), over the part's `collapsed`. */
  readonly open: ReadonlyMap<string, boolean>;
  /** The part's `collapsed` per row as last rendered: a change of it is the part's word. */
  readonly collapsed: ReadonlyMap<string, boolean>;
  /** The part's `focus` as last rendered. */
  readonly partFocus: string | undefined;
}

export interface PageState {
  readonly placement: PagePlacement;
  readonly regions: readonly PageNode[];
  /** The region with the keys. */
  readonly region: string | undefined;
  readonly lists: ReadonlyMap<string, ListState>;
  /** Each form's focused field, the field being typed in and its draft. */
  readonly forms: ReadonlyMap<string, FormState>;
  /** Each table's focused row, column and sort. */
  readonly tables: ReadonlyMap<string, TableState>;
  /** The focused item of each toolbar and `empty` region's buttons. */
  readonly strips: ReadonlyMap<string, number>;
  /** A count being typed. */
  readonly count: string;
  /** Keys typed toward a longer one (`g`, `z`, an action's `]c`). */
  readonly pending: readonly PageKey[];
  /** The filter's field has the keys (`/`). */
  readonly filtering: boolean;
  /** Rows a half page moves (`<C-d>`), from what the view shows. */
  readonly halfPage: number;
}

export type PageEffect =
  /** The part's `onAction(name, item)`. */
  | {
      readonly type: "action";
      readonly name: string;
      readonly item: ActionItem;
    }
  /** The Editor's key: `CTRL-W`, `:` in the `editor` placement. */
  | { readonly type: "engine"; readonly key: PageKey }
  /** The filter's field takes the keys. */
  | { readonly type: "filter" }
  /** A form field's input takes the keys (the field is `editing`). */
  | { readonly type: "field" }
  /** A question in the quick pick (a row's menu, `g?`, a select's options). */
  | { readonly type: "ask"; readonly question: Question }
  /** A code or diff view's selection to the clipboard (`<D-c>`): its text, never the numbers. */
  | { readonly type: "copy"; readonly region: string }
  /** A key for a code or diff view's read-only Vim (XV1, `viewKeys.ts`). */
  | { readonly type: "view"; readonly region: string; readonly key: PageKey }
  /** Into a web frame (XT14): it takes the keys until `<C-w>` or `<Esc><Esc>`. */
  | { readonly type: "frame"; readonly region: string };

/** A question for the quick pick: what is asked and what is chosen, each choice with its effect. */
export interface Question {
  readonly question: string;
  readonly choices: readonly Choice[];
}

export interface Choice {
  readonly label: string;
  readonly detail?: string;
  /** Why it cannot be taken now. */
  readonly unavailable?: string;
  /** What taking it does (none: the choice only informs). */
  readonly effect?: PageEffect;
}

export interface PageStep {
  readonly state: PageState;
  readonly effects: readonly PageEffect[];
  /** The key did nothing: the Editor's bell. */
  readonly beep?: true;
}

/** A list row as drawn: its depth, whether it has children and is open. */
export interface VisibleRow {
  readonly row: ListRow;
  readonly depth: number;
  readonly parent: boolean;
  readonly open: boolean;
  /** A section's heading (sticky), not a row of the part's. */
  readonly heading: boolean;
}

export function initialPage(placement: PagePlacement): PageState {
  return {
    placement,
    regions: [],
    region: undefined,
    lists: new Map(),
    strips: new Map(),
    forms: new Map(),
    tables: new Map(),
    count: "",
    pending: [],
    filtering: false,
    halfPage: 10,
  };
}

/** The nodes that take keys, in order: `<Tab>` goes between them. */
const FOCUSABLE = new Set<PageNode["type"]>([
  "list",
  "form",
  "table",
  "codeView",
  "diffView",
  "frame",
]);

function takesKeys(node: PageNode): boolean {
  if (node.type === "toolbar" || node.type === "empty") {
    return stripItems(node).length > 0;
  }
  return FOCUSABLE.has(node.type);
}

function focusable(regions: readonly PageNode[]): string[] {
  return leaves(regions).flatMap((leaf) =>
    takesKeys(leaf.node) ? [leaf.key] : [],
  );
}

/** What a toolbar's or `empty`'s keys move among and press. */
export type StripItem =
  | {
      readonly kind: "button";
      readonly action: string;
      readonly label: string;
      readonly key?: string;
      readonly icon?: string;
      readonly disabled?: string;
    }
  | {
      readonly kind: "select";
      readonly id: string;
      readonly label: string;
      readonly value: string;
      readonly options: readonly {
        readonly value: string;
        readonly label: string;
      }[];
      readonly key?: string;
    };

/** The items of a toolbar or an `empty`'s buttons that take keys (its plain text does not). */
export function stripItems(node: ToolbarNode | EmptyNode): StripItem[] {
  if (node.type === "empty") {
    return (node.buttons ?? []).map((button) => ({
      kind: "button",
      ...button,
    }));
  }
  return node.items.flatMap((item): StripItem[] =>
    item.kind === "text" ? [] : [item],
  );
}

/** The rows that are a section's heading, made by `listRows`. */
const HEADINGS = new WeakSet<ListRow>();
const SECTIONED = new WeakMap<ListNode, readonly ListRow[]>();

/** The id of a section's heading row (a row's own ids never start so). */
export const HEADING_PREFIX = "\u00a7";

export function isHeading(row: ListRow): boolean {
  return HEADINGS.has(row);
}

/**
 * The rows of a list. A section is a heading row (its title, badge and
 * `collapsed`) with the section's rows as its children, so the person's
 * open and closed sections, the focus and the filter are the rows' own.
 */
export function listRows(node: ListNode): readonly ListRow[] {
  if (node.rows !== undefined) return node.rows;
  let made = SECTIONED.get(node);
  if (made === undefined) {
    made = (node.sections ?? []).map((section): ListRow => {
      const heading: ListRow = {
        id: `${HEADING_PREFIX}${section.id}`,
        label: section.title,
        ...(section.badge === undefined ? {} : { badge: section.badge }),
        ...(section.collapsed === undefined
          ? {}
          : { collapsed: section.collapsed }),
        children: section.rows,
      };
      HEADINGS.add(heading);
      return heading;
    });
    SECTIONED.set(node, made);
  }
  return made;
}

const EMPTY_LIST: ListState = {
  focus: undefined,
  filter: "",
  open: new Map(),
  collapsed: new Map(),
  partFocus: undefined,
};

function isOpen(list: ListState, row: ListRow): boolean {
  return list.open.get(row.id) ?? !(row.collapsed ?? false);
}

function matches(row: ListRow, filter: string): boolean {
  if (filter === "") return true;
  const needle = filter.toLowerCase();
  return (
    row.label.toLowerCase().includes(needle) ||
    (row.description?.toLowerCase().includes(needle) ?? false)
  );
}

/**
 * The rows on screen, in order: an open row's children under it; with a
 * filter, the rows that match and the rows they are under, opened.
 */
export function visibleRows(node: ListNode, list: ListState): VisibleRow[] {
  const out: VisibleRow[] = [];
  const keep = (row: ListRow): boolean =>
    (!isHeading(row) && matches(row, list.filter)) ||
    (row.children ?? []).some(keep);
  const walk = (rows: readonly ListRow[], depth: number): void => {
    for (const row of rows) {
      if (list.filter !== "" && !keep(row)) continue;
      const parent = (row.children?.length ?? 0) > 0;
      const open = parent && (list.filter !== "" || isOpen(list, row));
      const heading = isHeading(row);
      out.push({ row, depth, parent, open, heading });
      // A section's rows stand at the heading's depth: the heading is not a parent in the tree.
      if (open) walk(row.children ?? [], heading ? depth : depth + 1);
    }
  };
  walk(listRows(node), 0);
  return out;
}

function everyRow(rows: readonly ListRow[]): ListRow[] {
  return rows.flatMap((row) => [row, ...everyRow(row.children ?? [])]);
}

/** The list's state carried to a newly rendered node (the tree diff). */
function diffList(
  node: ListNode,
  before: ListState | undefined,
  previous: ListNode | undefined,
): ListState {
  const was = before ?? EMPTY_LIST;
  const rows = everyRow(listRows(node));
  const collapsed = new Map(
    rows.map((row) => [row.id, row.collapsed ?? false]),
  );
  const open = new Map<string, boolean>();
  for (const [id, value] of was.open) {
    // Still there, and the part has not changed its word on it since.
    if (collapsed.has(id) && collapsed.get(id) === was.collapsed.get(id)) {
      open.set(id, value);
    }
  }
  let focus = was.focus;
  const partFocus = node.focus;
  if (partFocus !== undefined && partFocus !== was.partFocus) {
    focus = partFocus;
  }
  const next: ListState = { ...was, open, collapsed, partFocus, focus };
  const shown = visibleRows(node, next);
  if (shown.some((one) => one.row.id === focus)) return next;
  // Gone (or never set): the row now where it was, else the first.
  let index = 0;
  if (focus !== undefined && previous !== undefined) {
    const before = visibleRows(previous, was).findIndex(
      (one) => one.row.id === focus,
    );
    if (before >= 0) index = Math.min(before, shown.length - 1);
  }
  return { ...next, focus: shown[Math.max(0, index)]?.row.id };
}

/** The part rendered: its new regions, the person's state kept (the tree diff). */
export function renderPage(
  state: PageState,
  regions: readonly PageNode[],
): PageState {
  const previous = new Map(
    leaves(state.regions).map((leaf) => [leaf.key, leaf.node]),
  );
  const lists = new Map<string, ListState>();
  const forms = new Map<string, FormState>();
  const tables = new Map<string, TableState>();
  for (const { key, node } of leaves(regions)) {
    const before = previous.get(key);
    if (node.type === "list") {
      lists.set(
        key,
        diffList(
          node,
          state.lists.get(key),
          before?.type === "list" ? before : undefined,
        ),
      );
    } else if (node.type === "form") {
      forms.set(key, diffForm(node, state.forms.get(key)));
    } else if (node.type === "table") {
      tables.set(
        key,
        diffTable(
          node,
          state.tables.get(key),
          before?.type === "table" ? before : undefined,
        ),
      );
    }
  }
  const keys = focusable(regions);
  const region =
    state.region !== undefined && keys.includes(state.region)
      ? state.region
      : keys[0];
  const strips = new Map<string, number>();
  for (const { key, node } of leaves(regions)) {
    if (node.type !== "toolbar" && node.type !== "empty") continue;
    const count = stripItems(node).length;
    strips.set(
      key,
      Math.min(state.strips.get(key) ?? 0, Math.max(0, count - 1)),
    );
  }
  return {
    ...state,
    regions,
    lists,
    strips,
    forms,
    tables,
    region,
    filtering: state.filtering && region === state.region,
  };
}

/** The region with the keys, and its node. */
export function focusedRegion(state: PageState): Leaf | undefined {
  return leaves(state.regions).find((leaf) => leaf.key === state.region);
}

/** The keys an `Action` is typed as (`]c` is `]` then `c`, `<S-F10>` one). */
export function actionKeys(key: string): PageKey[] {
  // The Editor's notation, as the typed keys are named: `<Space>` is `" "`.
  // A spelling that is no key is no keys, so the action is refused and said.
  try {
    return parseKeys(key);
  } catch {
    return [];
  }
}

const step = (
  state: PageState,
  effects: readonly PageEffect[] = [],
): PageStep => ({ state, effects });
const beep = (state: PageState): PageStep => ({
  state,
  effects: [],
  beep: true,
});

/** The keys an Editor around the page keeps (`editor` placement). */
const ENGINE_KEYS = new Set<PageKey>(["<C-w>", ":"]);

/** Whether `key`, typed with nothing pending, is the Editor's around the page. */
export function isEditorKey(placement: PagePlacement, key: PageKey): boolean {
  return placement === "editor" && ENGINE_KEYS.has(key);
}

/**
 * Whether an action's key may be bound where the page is: never `<Esc>`
 * (it leaves a field and a filter), and in an Editor not the Editor's own
 * (`CTRL-W`, `:`). In the right area those are free.
 */
export function actionKeyAllowed(
  placement: PagePlacement,
  key: string,
): boolean {
  const first = actionKeys(key)[0];
  if (first === undefined || first === "<Esc>") return false;
  return placement !== "editor" || !ENGINE_KEYS.has(first);
}

/**
 * The actions of the regions whose keys are refused, as "`name` (`key`)":
 * not bound, and said on the page.
 */
export function refusedActions(state: PageState): string[] {
  const refused = new Set<string>();
  const check = (name: string, key: string | undefined): void => {
    if (key !== undefined && !actionKeyAllowed(state.placement, key)) {
      refused.add(`${name} (${key})`);
    }
  };
  for (const { node } of leaves(state.regions)) {
    if (node.type === "list") {
      for (const action of node.actions ?? []) check(action.name, action.key);
      for (const row of everyRow(listRows(node))) {
        for (const action of row.actions ?? []) check(action.name, action.key);
      }
    } else if (node.type === "table") {
      for (const row of node.rows) {
        for (const action of row.actions ?? []) check(action.name, action.key);
      }
    } else if (node.type === "form") {
      for (const field of node.fields) {
        if (field.kind === "button") check(field.action, field.key);
      }
    } else if (node.type === "toolbar" || node.type === "empty") {
      for (const item of stripItems(node)) {
        check(item.kind === "button" ? item.action : item.id, item.key);
      }
    }
  }
  return [...refused];
}

/** One key, with the page having the keys. */
export function pageKey(state: PageState, key: PageKey): PageStep {
  const pending = [...state.pending, key];
  const s: PageState = { ...state, pending: [] };
  const region = focusedRegion(s);

  // A code or diff view's keys are its read-only Vim's (XV1): its counts,
  // its `g` and `z`, its actions; `<Tab>` still goes between the regions.
  if (
    state.pending.length === 0 &&
    (region?.node.type === "codeView" || region?.node.type === "diffView") &&
    key !== "<Tab>" &&
    key !== "<S-Tab>"
  ) {
    return viewKey({ ...s, count: "" }, region.key, key);
  }

  // A count, unless a longer key is being typed.
  if (
    state.pending.length === 0 &&
    (/^[1-9]$/u.test(key) || (key === "0" && state.count !== ""))
  ) {
    return step({ ...s, count: state.count + key });
  }
  const count =
    state.count === "" ? undefined : Number.parseInt(state.count, 10);
  const c: PageState = { ...s, count: "" };

  // The Editor's keys around the page are its own, whatever the page binds.
  if (
    state.placement === "editor" &&
    state.pending.length === 0 &&
    ENGINE_KEYS.has(key)
  ) {
    return step(c, [{ type: "engine", key }]);
  }
  // The node's own actions come first, then the page's, then DevHub's keys.
  const actions = bindings(c);
  const exact = actions.find((one) => sameKeys(actionKeys(one.key), pending));
  if (exact !== undefined) {
    return exact.effect === undefined ? beep(c) : step(c, [exact.effect]);
  }
  const longer = actions.some((one) =>
    startsWith(actionKeys(one.key), pending),
  );
  const builtinPrefix =
    pending.length === 1 && ["g", "z", "<C-w>"].includes(key);
  if (longer || (builtinPrefix && !ENGINE_KEYS.has(key))) {
    return step({ ...c, count: state.count, pending });
  }

  if (state.placement === "editor" && ENGINE_KEYS.has(key)) {
    return pending.length === 1 ? step(c, [{ type: "engine", key }]) : beep(c);
  }
  switch (key) {
    case "<Tab>":
    case "<S-Tab>": {
      const keys = focusable(c.regions);
      if (keys.length === 0) return beep(c);
      const at = c.region === undefined ? -1 : keys.indexOf(c.region);
      const by = key === "<Tab>" ? 1 : -1;
      const next = keys[(at + by + keys.length) % keys.length];
      return step({ ...c, region: next });
    }
  }
  if (pending.join("") === "g?") {
    return step(c, [{ type: "ask", question: helpQuestion(c) }]);
  }
  // A web frame is entered by `<CR>` (or a click), never by being the
  // region: `<Esc><Esc>` out of it leaves the keys here.
  if (region?.node.type === "frame") {
    return key === "<CR>" && pending.length === 1
      ? step(c, [{ type: "frame", region: region.key }])
      : beep(c);
  }
  if (region?.node.type === "list") {
    return listKey(c, region.key, region.node, pending, count);
  }
  if (region?.node.type === "form") {
    const form = c.forms.get(region.key) ?? EMPTY_FORM;
    const out = formKey(region.node, form, pending, count);
    const forms = new Map(c.forms);
    forms.set(region.key, out.form);
    const next = { ...c, forms };
    return out.beep === true ? beep(next) : step(next, out.effects);
  }
  if (region?.node.type === "table") {
    const table = c.tables.get(region.key) ?? EMPTY_TABLE;
    const out = tableKey(region.node, table, pending, count, c.halfPage);
    const tables = new Map(c.tables);
    tables.set(region.key, out.table);
    const next = { ...c, tables };
    return out.beep === true ? beep(next) : step(next, out.effects);
  }
  if (region?.node.type === "toolbar" || region?.node.type === "empty") {
    return stripKey(c, region.key, region.node, pending);
  }
  return beep(c);
}

/**
 * A key in a `codeView` or `diffView`: `<D-c>` copies the selection as
 * drawn (the mouse's or the visual one, XT9); every other key is the view's
 * engine's (`viewKeys.ts`), which says whether it beeped or is the Editor's.
 */
function viewKey(state: PageState, region: string, key: PageKey): PageStep {
  if (key === "<D-c>") return step(state, [{ type: "copy", region }]);
  return step(state, [{ type: "view", region, key }]);
}

function sameKeys(a: readonly PageKey[], b: readonly PageKey[]): boolean {
  return a.length === b.length && a.every((key, i) => key === b[i]);
}

function startsWith(whole: readonly PageKey[], part: readonly PageKey[]) {
  return whole.length > part.length && part.every((key, i) => key === whole[i]);
}

/** A key bound to an effect (`effect` is none while its button is disabled). */
interface Binding {
  readonly key: string;
  readonly label: string;
  readonly effect?: PageEffect;
}

const nodeItem = (node: string | undefined): ActionItem =>
  node === undefined ? {} : { node };

/** What taking a strip item does: the button's action, or the select's options asked. */
function stripEffect(
  node: ToolbarNode | EmptyNode,
  item: StripItem,
): PageEffect | undefined {
  const base = nodeItem(node.id);
  if (item.kind === "button") {
    return item.disabled === undefined
      ? { type: "action", name: item.action, item: base }
      : undefined;
  }
  return {
    type: "ask",
    question: {
      question: item.label,
      choices: item.options.map((option) => ({
        label: option.label,
        ...(option.value === item.value ? { detail: "current" } : {}),
        effect: {
          type: "action",
          name: item.id,
          item: { ...base, field: { id: item.id, value: option.value } },
        },
      })),
    },
  };
}

/**
 * The keys the page binds now, first match first: the focused list row's
 * actions, the list's, then every toolbar's and `empty`'s buttons (a view's
 * title actions work wherever the keys are).
 */
function bindings(state: PageState): Binding[] {
  const out: Binding[] = [];
  const region = focusedRegion(state);
  if (region?.node.type === "list") {
    const node = region.node;
    const list = state.lists.get(region.key) ?? EMPTY_LIST;
    const row = visibleRows(node, list).find(
      (one) => one.row.id === list.focus,
    );
    if (row !== undefined && !row.heading) {
      const item: ActionItem = { node: node.id, row: row.row.id };
      for (const action of [
        ...(row.row.actions ?? []),
        ...(node.actions ?? []),
      ]) {
        if (
          action.key !== undefined &&
          actionKeyAllowed(state.placement, action.key)
        ) {
          out.push({
            key: action.key,
            label: action.label,
            effect: { type: "action", name: action.name, item },
          });
        }
      }
    }
  }
  if (region?.node.type === "table") {
    const node = region.node;
    const table = state.tables.get(region.key) ?? EMPTY_TABLE;
    const row = sortedRows(node, table).find((one) => one.id === table.focus);
    for (const action of row?.actions ?? []) {
      if (
        action.key !== undefined &&
        actionKeyAllowed(state.placement, action.key)
      ) {
        out.push({
          key: action.key,
          label: action.label,
          effect: {
            type: "action",
            name: action.name,
            item: { node: node.id, row: row?.id },
          },
        });
      }
    }
  }
  for (const { node } of leaves(state.regions)) {
    if (node.type === "form") {
      for (const field of node.fields) {
        if (
          field.kind !== "button" ||
          field.key === undefined ||
          !actionKeyAllowed(state.placement, field.key)
        ) {
          continue;
        }
        out.push({
          key: field.key,
          label: field.label,
          ...(field.disabled === undefined
            ? {
                effect: {
                  type: "action",
                  name: field.action,
                  item: { node: node.id },
                } as const,
              }
            : {}),
        });
      }
      continue;
    }
    if (node.type !== "toolbar" && node.type !== "empty") continue;
    for (const item of stripItems(node)) {
      if (
        item.key === undefined ||
        !actionKeyAllowed(state.placement, item.key)
      )
        continue;
      const effect = stripEffect(node, item);
      out.push({
        key: item.key,
        label: item.label,
        ...(effect === undefined ? {} : { effect }),
      });
    }
  }
  return out;
}

/** `g?`: the focused region's keys, the part's first, then DevHub's. */
export function helpQuestion(
  state: PageState,
  /** A focused view's own keys (`viewKeys.ts`): its actions, then read-only Vim's. */
  view?: readonly Choice[],
): Question {
  if (view !== undefined) {
    const around: Choice[] = [
      { label: "Copy the selection", detail: "<D-c>" },
      { label: "Next region", detail: "<Tab> <S-Tab>" },
    ];
    if (state.placement === "editor") {
      around.push({
        label: "The Editor's keys",
        detail: [...ENGINE_KEYS].join(" "),
      });
    }
    return { question: "Keys", choices: [...view, ...around] };
  }
  const own: Choice[] = bindings(state).map((one) => ({
    label: one.label,
    detail: one.key,
    ...(one.effect === undefined ? {} : { effect: one.effect }),
  }));
  const kind = focusedRegion(state)?.node.type;
  const known = (label: string, detail: string): Choice => ({ label, detail });
  const builtin: Choice[] = [];
  if (kind === "list") {
    builtin.push(
      known("Move", "j k gg G <C-d> <C-u>"),
      known("Open or close a row", "<CR> o za l h"),
      known("Filter", "/"),
      known("Row menu", "m <S-F10>"),
    );
  } else if (kind === "table") {
    builtin.push(
      known("Move", "j k gg G <C-d> <C-u>"),
      known("Column", "h l"),
      known("Sort by the column", "s"),
      known("Activate the row", "<CR> o"),
    );
  } else if (kind === "form") {
    builtin.push(
      known("Move between fields", "j k gg G"),
      known("Enter or press a field", "i a <CR>"),
      known("Leave a field", "<Esc>"),
    );
  } else if (kind === "toolbar" || kind === "empty") {
    builtin.push(known("Move between buttons", "h l"), known("Press", "<CR>"));
  }
  builtin.push(known("Next region", "<Tab> <S-Tab>"));
  if (state.placement === "editor") {
    builtin.push(known("The Editor's keys", "<C-w> :"));
  }
  return { question: "Keys", choices: [...own, ...builtin] };
}

function stripKey(
  state: PageState,
  key: string,
  node: ToolbarNode | EmptyNode,
  pending: readonly PageKey[],
): PageStep {
  const items = stripItems(node);
  const at = state.strips.get(key) ?? 0;
  const move = (to: number): PageStep => {
    if (to < 0 || to >= items.length) return beep(state);
    const strips = new Map(state.strips);
    strips.set(key, to);
    return step({ ...state, strips });
  };
  if (pending.length !== 1) return beep(state);
  switch (pending[0]) {
    case "h":
    case "<Left>":
      return move(at - 1);
    case "l":
    case "<Right>":
      return move(at + 1);
    case "<CR>":
    case " ":
    case "o": {
      const item = items[at];
      const effect = item === undefined ? undefined : stripEffect(node, item);
      return effect === undefined ? beep(state) : step(state, [effect]);
    }
  }
  return beep(state);
}

function listKey(
  state: PageState,
  key: string,
  node: ListNode,
  pending: readonly PageKey[],
  count: number | undefined,
): PageStep {
  const list = state.lists.get(key) ?? EMPTY_LIST;
  const rows = visibleRows(node, list);
  const index = rows.findIndex((one) => one.row.id === list.focus);
  const current = rows[index];
  const withList = (next: ListState): PageState => {
    const lists = new Map(state.lists);
    lists.set(key, next);
    return { ...state, lists };
  };
  const at = (i: number): PageStep => {
    const target = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (target === undefined) return beep(state);
    return step(withList({ ...list, focus: target.row.id }));
  };
  const setOpen = (row: ListRow, open: boolean): PageStep => {
    const next = new Map(list.open);
    next.set(row.id, open);
    return step(withList({ ...list, open: next, focus: row.id }));
  };
  const by = count ?? 1;
  const typed = pending.join("");
  switch (typed) {
    case "gg":
      return at((count ?? 1) - 1);
    case "za":
      return current?.parent === true
        ? setOpen(current.row, !current.open)
        : beep(state);
  }
  if (pending.length > 1) return beep(state);
  switch (pending[0]) {
    case "j":
    case "<Down>":
      return index + 1 < rows.length ? at(index + by) : beep(state);
    case "k":
    case "<Up>":
      return index > 0 ? at(index - by) : beep(state);
    case "G":
      return at(count === undefined ? rows.length - 1 : count - 1);
    case "<C-d>":
      return index + 1 < rows.length
        ? at(index + (count ?? state.halfPage))
        : beep(state);
    case "<C-u>":
      return index > 0 ? at(index - (count ?? state.halfPage)) : beep(state);
    case "l":
    case "<Right>":
      if (current === undefined || !current.parent) return beep(state);
      if (!current.open) return setOpen(current.row, true);
      return at(index + 1);
    case "h":
    case "<Left>": {
      if (current === undefined) return beep(state);
      if (current.open) return setOpen(current.row, false);
      // To the row it is under.
      for (let i = index - 1; i >= 0; i -= 1) {
        const above = rows[i];
        if (above === undefined) continue;
        // A section's rows are at its heading's depth: the heading is what they are under.
        if (
          above.depth < current.depth ||
          (above.heading && !current.heading)
        ) {
          return at(i);
        }
      }
      return beep(state);
    }
    case "<CR>":
    case "o":
      if (current === undefined) return beep(state);
      if (current.parent) return setOpen(current.row, !current.open);
      if (current.heading) return beep(state);
      return step(state, [
        {
          type: "action",
          name: "activate",
          item: { node: node.id, row: current.row.id },
        },
      ]);
    case "m":
    case "<S-F10>": {
      const menu = current?.row.menu;
      if (current === undefined || menu === undefined || menu.length === 0) {
        return beep(state);
      }
      const item: ActionItem = { node: node.id, row: current.row.id };
      return step(state, [
        {
          type: "ask",
          question: {
            question: current.row.label,
            choices: menu.map((entry) => ({
              label: entry.label,
              ...(entry.disabled === undefined
                ? { effect: { type: "action", name: entry.action, item } }
                : { unavailable: entry.disabled }),
            })),
          },
        },
      ]);
    }
    case "/":
      return step({ ...state, filtering: true }, [{ type: "filter" }]);
    case "<Esc>":
      return list.filter === ""
        ? beep(state)
        : step(withList({ ...list, filter: "" }));
  }
  return beep(state);
}

/** The filter's text, live (`/`). */
export function setFilter(state: PageState, text: string): PageState {
  const region = focusedRegion(state);
  if (region?.node.type !== "list") return state;
  const list = state.lists.get(region.key) ?? EMPTY_LIST;
  const lists = new Map(state.lists);
  const next = { ...list, filter: text };
  const shown = visibleRows(region.node, next);
  lists.set(region.key, {
    ...next,
    focus: shown.some((one) => one.row.id === list.focus)
      ? list.focus
      : shown[0]?.row.id,
  });
  return { ...state, lists };
}

/** The filter's field is done: `<CR>` keeps the filter, `<Esc>` clears it. */
export function endFilter(state: PageState, keep: boolean): PageState {
  const cleared = keep ? state : setFilter(state, "");
  return { ...cleared, filtering: false };
}

/** A row clicked: the focus there, its region the keys' (a parent opens or closes). */
export function clickRow(
  state: PageState,
  region: string,
  row: string,
): PageStep {
  const node = leaves(state.regions).find((leaf) => leaf.key === region)?.node;
  if (node?.type !== "list") return beep(state);
  const list = state.lists.get(region) ?? EMPTY_LIST;
  const lists = new Map(state.lists);
  lists.set(region, { ...list, focus: row });
  const focused = { ...state, region, lists };
  const shown = visibleRows(node, list).find((one) => one.row.id === row);
  if (shown?.parent === true) return pageKey(focused, "<CR>");
  return step(focused);
}

/** A toolbar's or `empty`'s item pressed: its region has the keys, the item is pressed as `<CR>` does. */
export function clickStrip(
  state: PageState,
  region: string,
  index: number,
): PageStep {
  const node = leaves(state.regions).find((leaf) => leaf.key === region)?.node;
  if (node?.type !== "toolbar" && node?.type !== "empty") return beep(state);
  const strips = new Map(state.strips);
  strips.set(region, index);
  return stripKey({ ...state, region, strips }, region, node, ["<CR>"]);
}

/** A form field clicked: it has the keys, and is pressed or entered as `<CR>` does. */
export function clickFormField(
  state: PageState,
  region: string,
  index: number,
): PageStep {
  const node = leaves(state.regions).find((leaf) => leaf.key === region)?.node;
  if (node?.type !== "form") return beep(state);
  const out = clickField(node, state.forms.get(region) ?? EMPTY_FORM, index);
  const forms = new Map(state.forms);
  forms.set(region, out.form);
  return step({ ...state, region, forms }, out.effects);
}

/** The form's input typed in (live). */
export function typeIntoField(state: PageState, text: string): PageState {
  const region = focusedRegion(state);
  if (region?.node.type !== "form") return state;
  const forms = new Map(state.forms);
  forms.set(
    region.key,
    typeInto(state.forms.get(region.key) ?? EMPTY_FORM, text),
  );
  return { ...state, forms };
}

/** `<Esc>` or `<CR>` in the form's input: leave it, a change reported. */
export function endField(state: PageState): PageStep {
  const region = focusedRegion(state);
  if (region?.node.type !== "form") return beep(state);
  const out = leaveField(
    region.node,
    state.forms.get(region.key) ?? EMPTY_FORM,
  );
  const forms = new Map(state.forms);
  forms.set(region.key, out.form);
  const next = { ...state, forms };
  return out.beep === true ? beep(next) : step(next, out.effects);
}

/** A table row clicked. */
/** A press in a code or diff view (XV1): that view has the keys. */
export function clickView(state: PageState, region: string): PageState {
  return state.region === region
    ? state
    : { ...state, region, count: "", pending: [] };
}

export function clickTableRow(
  state: PageState,
  region: string,
  row: string,
): PageState {
  const tables = new Map(state.tables);
  tables.set(region, {
    ...(state.tables.get(region) ?? EMPTY_TABLE),
    focus: row,
  });
  return { ...state, region, tables };
}

/** A table's heading clicked: sort by that column. */
export function clickTableHeading(
  state: PageState,
  region: string,
  column: number,
): PageStep {
  const node = leaves(state.regions).find((leaf) => leaf.key === region)?.node;
  if (node?.type !== "table") return beep(state);
  const out = sortBy(node, state.tables.get(region) ?? EMPTY_TABLE, column);
  const tables = new Map(state.tables);
  tables.set(region, out.table);
  const next = { ...state, region, tables };
  return out.beep === true ? beep(next) : step(next);
}

/** Move the focus to a row (`page.reveal`), opening the rows it is under. */
export function revealRow(
  state: PageState,
  node: string,
  row: string,
): PageState {
  const leaf = leaves(state.regions).find(
    (one) => one.node.type === "list" && one.node.id === node,
  );
  const found = leaf?.node;
  if (leaf === undefined || found?.type !== "list") return state;
  const key = leaf.key;
  const list = state.lists.get(key) ?? EMPTY_LIST;
  const open = new Map(list.open);
  const path = (rows: readonly ListRow[]): ListRow[] | undefined => {
    for (const one of rows) {
      if (one.id === row) return [];
      const below = path(one.children ?? []);
      if (below !== undefined) return [one, ...below];
    }
    return undefined;
  };
  const above = path(listRows(found));
  if (above === undefined) return state;
  for (const one of above) open.set(one.id, true);
  const lists = new Map(state.lists);
  lists.set(key, { ...list, open, focus: row, filter: "" });
  return { ...state, lists, region: key };
}
