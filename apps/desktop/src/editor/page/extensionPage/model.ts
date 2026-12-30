/**
 * An extension's page, as DevHub holds it (`docs/extensions.md`, "Drawing a
 * page, and its surfaces"): the regions the `ui` part last rendered, and what
 * the person did to them that the part does not hold. Pure: the keys and the
 * trees in, the state and the effects out.
 */

import type { TableRow } from "../../../../../../packages/extension-api/std/pages/table";
import { hasTypedWords } from "../../../model/listFilter";
import { clamp } from "../../../model/clamp";
import { ringPlace } from "../../../model/ringPlace";
import type { PickRow } from "../../../model/pickRow";
import { typedOf } from "../../../model/keySequence";
import {
  actOf,
  beginsRowKey,
  focusKept,
  countOf,
  countTyped,
  FOLD_KEYS,
  MOVE_KEYS,
  rowStep,
  type KeyRow,
  type FoldingRow,
  type TypedKeys,
} from "../rowKeys";
import { actionOf, activation } from "./activation";
import { sideBySide } from "./diffModel";
import { parseKeys } from "../../core/keys";
import type { Key } from "../../core/types";
import { VIEW_HELP_KEY } from "../../core/view/mode";
import { draftOf, rendered, said, typed, unsaid, type Draft } from "./draft";
import {
  EMPTY_FORM,
  FORM_KEYS,
  askOptions,
  buttonEffect,
  clickField,
  diffForm,
  formKey,
  itemOf,
  leaveField,
  tellField,
  typeInto,
  type FormState,
} from "./formModel";
import {
  focusedRowAt,
  EMPTY_TABLE,
  TABLE_KEYS,
  diffTable,
  sortBy,
  sortedRows,
  tableKey,
  type TableState,
} from "./tableModel";
import type {
  Action,
  ActionItem,
  DiffViewNode,
  EmptyNode,
  ListNode,
  ListRow,
  PageNode,
  ToolbarNode,
  ToolbarItem,
  Composer,
} from "../../../../../../packages/extension-api/devhub";

/** By the node's id or its place. */
export function regionKey(node: PageNode, index: number): string {
  return node.id ?? `#${String(index)}`;
}

/**
 * The DOM id of row or field `index` of a region, for what is said of it
 * (`aria-*`).
 */
export const partId = (
  page: { readonly id: string },
  region: string,
  index: number,
): string => `devhub-page-${page.id}-${region}-${String(index)}`;

/** Two buttons side by side may do one action. */
export const buttonKey = (action: string, index: number): string =>
  `${action}-${String(index)}`;

export function childKey(
  parent: string,
  node: PageNode,
  index: number,
): string {
  return `${parent}/${regionKey(node, index)}`;
}

export interface Leaf {
  readonly key: string;
  readonly node: PageNode;
}

/** The nodes that are drawn whole, a `split`'s panes in its place. */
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
  /**
   * Rows the person opened (`true`) or closed (`false`), over the part's
   * `collapsed`.
   */
  readonly open: ReadonlyMap<string, boolean>;
  /** As the part last rendered it: a change of it is the part's word. */
  readonly collapsed: ReadonlyMap<string, boolean>;
  /** As the part last rendered it. */
  readonly partFocus: string | undefined;
}

export interface ComposerState extends Pick<Composer, "id" | "value"> {
  readonly draft: Draft;
}

/** `count`, `pending`: toward a longer key (`g`, `z`, an action's `]c`). */
export interface ExtensionPageState extends TypedKeys {
  readonly regions: readonly PageNode[];
  /** The region with the keys. */
  readonly region: string | undefined;
  readonly lists: ReadonlyMap<string, ListState>;
  readonly forms: ReadonlyMap<string, FormState>;
  /** The comment being written in each diff that has one. */
  readonly composers: ReadonlyMap<string, ComposerState>;
  readonly tables: ReadonlyMap<string, TableState>;
  /** The focused item of each toolbar and `empty` region's buttons. */
  readonly strips: ReadonlyMap<string, number>;
  /** The filter's field has the keys. */
  readonly filtering: boolean;
  /** Rows a half page moves, from what the view shows. */
  readonly halfPage: number;
}

export type PageEffect =
  | {
      readonly type: "action";
      readonly name: string;
      readonly item: ActionItem;
    }
  /** The filter's field takes the keys. */
  | { readonly type: "filter" }
  /** A form field's input takes the keys. */
  | { readonly type: "field" }
  | { readonly type: "ask"; readonly question: QuickPickQuestion }
  | { readonly type: "view"; readonly region: string; readonly key: Key }
  /** Into a web frame: it takes the keys until `<Esc><Esc>`. */
  | { readonly type: "frame"; readonly region: string };

export interface QuickPickQuestion {
  readonly question: string;
  readonly choices: readonly Choice[];
}

export interface Choice extends PickRow {
  /** None: the choice only informs. */
  readonly effect?: PageEffect;
}

/** What came of a key beside the new state of the page, or of its table or form. */
export interface StepOutcome {
  readonly effects: readonly PageEffect[];
  /** The key did nothing: the Editor's bell. */
  readonly beep?: true;
}

export interface PageStep extends StepOutcome {
  readonly state: ExtensionPageState;
}

export interface VisibleRow extends FoldingRow {
  readonly row: ListRow;
  /** A section's heading, not a row of the part's. */
  readonly heading: boolean;
}

export function initialPage(): ExtensionPageState {
  return {
    regions: [],
    region: undefined,
    lists: new Map(),
    strips: new Map(),
    forms: new Map(),
    composers: new Map(),
    tables: new Map(),
    count: "",
    pending: [],
    filtering: false,
    halfPage: 10,
  };
}

/** `<Tab>` goes between the nodes that take keys. */
const FOCUSABLE = new Set<PageNode["type"]>([
  "list",
  "form",
  "table",
  "codeView",
  "diffView",
  "frame",
]);

/** Which button of the strip `key` the keys are on. */
export const stripAt = (
  state: Pick<ExtensionPageState, "strips">,
  key: string,
): number => state.strips.get(key) ?? 0;

export const hasComposer = (
  node: PageNode | undefined,
): node is DiffViewNode & { readonly composer: Composer } =>
  node?.type === "diffView" && node.composer !== undefined;

/** Its keys move among buttons side by side. */
const isStrip = (node: PageNode | undefined): node is ToolbarNode | EmptyNode =>
  node?.type === "toolbar" || node?.type === "empty";

function takesKeys(node: PageNode): boolean {
  if (isStrip(node)) return stripItems(node).length > 0;
  return FOCUSABLE.has(node.type);
}

function focusable(regions: readonly PageNode[]): string[] {
  return leaves(regions).flatMap((leaf) =>
    takesKeys(leaf.node) ? [leaf.key] : [],
  );
}

/** What a toolbar's or `empty`'s keys move among and press. */
export type StripItem = Exclude<ToolbarItem, { readonly kind: "text" }>;

export function stripItems(node: ToolbarNode | EmptyNode): StripItem[] {
  if (node.type === "empty") {
    // A wait has nothing to press.
    if (node.state === "waiting") return [];
    return (node.buttons ?? []).map((button) => ({
      kind: "button",
      ...button,
    }));
  }
  return node.items.flatMap((item): StripItem[] =>
    item.kind === "text" ? [] : [item],
  );
}

const HEADINGS = new WeakSet<ListRow>();
const SECTIONED = new WeakMap<ListNode, readonly ListRow[]>();

/** A row's own ids never start so. */
export const HEADING_PREFIX = "\u00a7";

export function isHeading(row: ListRow): boolean {
  return HEADINGS.has(row);
}

/** A section is a heading row with the section's rows as its children. */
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

/** As one just drawn, until something is done to it. */
export const listIn = (
  { lists }: Pick<ExtensionPageState, "lists">,
  key: string,
): ListState => lists.get(key) ?? EMPTY_LIST;
export const tableIn = (
  { tables }: Pick<ExtensionPageState, "tables">,
  key: string,
): TableState => tables.get(key) ?? EMPTY_TABLE;
export const formIn = (
  { forms }: Pick<ExtensionPageState, "forms">,
  key: string,
): FormState => forms.get(key) ?? EMPTY_FORM;

/** -1: none of the rows shown has the focus. */
export const focusedAt = (
  rows: readonly VisibleRow[],
  list: ListState | undefined,
): number => rows.findIndex((one) => one.row.id === list?.focus);

function isOpen(list: ListState, row: ListRow): boolean {
  return list.open.get(row.id) ?? !(row.collapsed ?? false);
}

function matches(row: ListRow, filter: string): boolean {
  return hasTypedWords(filter, row.label, row.description);
}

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
      if (open) walk(row.children ?? [], heading ? depth : depth + 1);
    }
  };
  walk(listRows(node), 0);
  return out;
}

function everyRow(rows: readonly ListRow[]): ListRow[] {
  return rows.flatMap((row) => [row, ...everyRow(row.children ?? [])]);
}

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
  const stood = previous === undefined ? [] : visibleRows(previous, was);
  return {
    ...next,
    focus: focusKept(
      focus,
      stood.map((one) => one.row.id),
      shown.map((one) => one.row.id),
    ),
  };
}

export function renderPage(
  state: ExtensionPageState,
  regions: readonly PageNode[],
): ExtensionPageState {
  const previous = new Map(
    leaves(state.regions).map((leaf) => [leaf.key, leaf.node]),
  );
  const lists = new Map<string, ListState>();
  const forms = new Map<string, FormState>();
  const composers = new Map<string, ComposerState>();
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
      forms.set(
        key,
        diffForm(
          node,
          state.forms.get(key),
          before?.type === "form" ? before : undefined,
        ),
      );
    } else if (hasComposer(node)) {
      const { id, value } = node.composer;
      const was = state.composers.get(key);
      composers.set(key, {
        id,
        value,
        draft:
          was?.id === id
            ? rendered(was.draft, was.value, value)
            : draftOf(value),
      });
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
  // The keys' region stays the keys'; one that is gone leaves them to the one
  // that now stands in its place, as a list's row does.
  const region =
    state.region === undefined
      ? keys[0]
      : keys.includes(state.region)
        ? state.region
        : keys[
            clamp(
              focusable(state.regions).indexOf(state.region),
              0,
              keys.length - 1,
            )
          ];
  const strips = new Map<string, number>();
  for (const { key, node } of leaves(regions)) {
    if (!isStrip(node)) continue;
    const count = stripItems(node).length;
    strips.set(key, Math.min(stripAt(state, key), Math.max(0, count - 1)));
  }
  return {
    ...state,
    regions,
    lists,
    strips,
    forms,
    composers,
    tables,
    region,
    filtering: state.filtering && region === state.region,
  };
}

function nodeOf(
  state: ExtensionPageState,
  region: string,
): PageNode | undefined {
  return leaves(state.regions).find((leaf) => leaf.key === region)?.node;
}

export function focusedRegion(state: ExtensionPageState): Leaf | undefined {
  return leaves(state.regions).find((leaf) => leaf.key === state.region);
}

/** `]c` is `]` then `c`, `<S-F10>` one. */
export function actionKeys(key: string): Key[] {
  // In the Editor's notation, as the typed keys are named: `<Space>` is `" "`.
  // A spelling that is no key is no keys, so the action is refused and said.
  try {
    return parseKeys(key);
  } catch {
    return [];
  }
}

function withEntry<V>(
  map: ReadonlyMap<string, V>,
  key: string,
  value: V,
): ReadonlyMap<string, V> {
  return new Map(map).set(key, value);
}

const step = (
  state: ExtensionPageState,
  effects: readonly PageEffect[] = [],
): PageStep => ({ state, effects });
const beep = (state: ExtensionPageState): PageStep => ({
  state,
  effects: [],
  beep: true,
});
const ended = (state: ExtensionPageState, out: StepOutcome): PageStep =>
  out.beep === true ? beep(state) : step(state, out.effects);

/** Never `<Esc>`: it leaves a field and a filter. */
export function actionKeyAllowed(key: string): boolean {
  const first = actionKeys(key)[0];
  return first !== undefined && first !== "<Esc>";
}

/** `effect` is undefined while its button is disabled. */
interface DeclaredKey extends Required<Pick<Action, "name" | "key" | "label">> {
  readonly effect: PageEffect | undefined;
}

/**
 * First match first: the keys of `rows` (of a list or a table), then a list's
 * own, which act on the first of them.
 */
function declaredKeys(
  node: PageNode,
  rows: readonly (ListRow | TableRow)[],
): DeclaredKey[] {
  const onRow = (
    actions: readonly Action[] | undefined,
    row: string | undefined,
  ): DeclaredKey[] =>
    (actions ?? []).flatMap(({ name, key, label }) =>
      key === undefined
        ? []
        : [
            {
              name,
              key,
              label,
              effect: actionOf(name, { node: node.id, row }),
            },
          ],
    );
  switch (node.type) {
    case "list":
    case "table":
      return [
        ...rows.flatMap((row) => onRow(row.actions, row.id)),
        ...(node.type === "list" ? onRow(node.actions, rows[0]?.id) : []),
      ];
    case "form":
      return node.fields.flatMap((field) =>
        field.kind !== "button" || field.key === undefined
          ? []
          : [
              {
                name: field.action,
                key: field.key,
                label: field.label,
                effect: buttonEffect(node, field),
              },
            ],
      );
    case "toolbar":
    case "empty":
      return stripItems(node).flatMap((item) =>
        item.key === undefined
          ? []
          : [
              {
                name: item.kind === "button" ? item.action : item.id,
                key: item.key,
                label: item.label,
                effect: stripEffect(node, item),
              },
            ],
      );
    default:
      return [];
  }
}

/** As "`name` (`key`)". */
export function refusedActions(state: ExtensionPageState): string[] {
  const refused = leaves(state.regions)
    .flatMap(({ node }) =>
      declaredKeys(
        node,
        node.type === "list"
          ? everyRow(listRows(node))
          : node.type === "table"
            ? node.rows
            : [],
      ),
    )
    .filter(({ key }) => !actionKeyAllowed(key));
  return [...new Set(refused.map(({ name, key }) => `${name}（${key}）`))];
}

const BETWEEN_REGIONS = "領域間を移動";
const BETWEEN_BUTTONS = "ボタン間を移動";

const REGION_KEYS = [
  { act: "next", keys: ["<Tab>"], label: BETWEEN_REGIONS },
  { act: "previous", keys: ["<S-Tab>"], label: BETWEEN_REGIONS },
] as const satisfies readonly KeyRow[];

const FRAME_KEYS: readonly KeyRow[] = [
  { act: "enter", keys: ["<CR>"], label: "フレームに入る" },
];

const STRIP_KEYS = [
  { act: "previous", keys: ["h", "<Left>"], label: BETWEEN_BUTTONS },
  { act: "next", keys: ["l", "<Right>"], label: BETWEEN_BUTTONS },
  { act: "press", keys: ["<CR>", "<Space>", "o"], label: "押す" },
] as const satisfies readonly KeyRow[];

/** A list's own, beside the ones of every list (`rowKeys.ts`). */
const LIST_KEYS = [
  { act: "filter", keys: ["/"], label: "絞り込み" },
  { act: "clear", keys: ["<Esc>"], label: "絞り込みを解除" },
  { act: "menu", keys: ["m", "<S-F10>"], label: "行のメニュー" },
] as const satisfies readonly KeyRow[];

/**
 * DevHub's keys in each kind of region, for the help: the tables its keys are
 * read by.
 */
const KEYS_IN: Partial<Record<PageNode["type"], readonly KeyRow[]>> = {
  list: [...MOVE_KEYS, ...FOLD_KEYS, ...LIST_KEYS],
  table: [...MOVE_KEYS, ...TABLE_KEYS],
  form: [
    ...MOVE_KEYS,
    ...FORM_KEYS,
    // The field's own input hears it (`Form.tsx`).
    { act: "leave", keys: ["<Esc>"], label: "フィールドを離れる" },
  ],
  toolbar: STRIP_KEYS,
  empty: STRIP_KEYS,
  frame: FRAME_KEYS,
};

function helpOf(rows: readonly KeyRow[]): Choice[] {
  const lines = new Map<string, string[]>();
  for (const { label, keys } of rows)
    lines.set(label, [...(lines.get(label) ?? []), ...keys]);
  return [...lines].map(([label, keys]) => ({ label, detail: keys.join(" ") }));
}

export function pageKey(state: ExtensionPageState, key: Key): PageStep {
  const pending = [...state.pending, key];
  const s: ExtensionPageState = { ...state, pending: [] };
  const region = focusedRegion(s);

  // A code or diff view's keys are its read-only Vim's, its counts and its `g`
  // too; `<Tab>` still goes between the regions, except in a side by side diff,
  // where it goes to the other side.
  if (
    state.pending.length === 0 &&
    (region?.node.type === "codeView" || region?.node.type === "diffView") &&
    (key !== "<Tab>" ||
      (region.node.type === "diffView" && sideBySide(region.node))) &&
    key !== "<S-Tab>"
  ) {
    return viewKey({ ...s, count: "" }, region.key, key);
  }

  // A count, unless a longer key is being typed.
  const digits = countTyped(state, key);
  if (digits !== undefined) return step({ ...s, count: digits });
  const count = countOf(state.count);
  const c: ExtensionPageState = { ...s, count: "" };

  const actions = bindings(c);
  const exact = actions.find(
    (one) => typedOf(actionKeys(one.key), pending) === "all",
  );
  if (exact !== undefined) {
    return exact.effect === undefined ? beep(c) : step(c, [exact.effect]);
  }
  const longer = actions.some(
    (one) => typedOf(actionKeys(one.key), pending) === "beginning",
  );
  const builtinPrefix = beginsRowKey(pending);
  if (longer || builtinPrefix) {
    return step({ ...c, count: state.count, pending });
  }
  const to = actOf<(typeof REGION_KEYS)[number]["act"]>(REGION_KEYS, pending);
  if (to !== undefined) {
    const keys = focusable(c.regions);
    if (keys.length === 0) return beep(c);
    const at = c.region === undefined ? -1 : keys.indexOf(c.region);
    const by = to === "next" ? 1 : -1;
    const next = keys[ringPlace(at + by, keys.length)];
    return step({ ...c, region: next });
  }
  if (pending.join("") === VIEW_HELP_KEY) {
    return step(c, [{ type: "ask", question: helpQuestion(c) }]);
  }
  // From inside the page a web frame is entered by `<CR>` or a click. The keys
  // given to the page from outside go into it (`Frame.tsx`).
  if (region?.node.type === "frame") {
    return actOf(FRAME_KEYS, pending) !== undefined
      ? step(c, [{ type: "frame", region: region.key }])
      : beep(c);
  }
  if (region?.node.type === "list") {
    return listKey(c, region.key, region.node, pending, count);
  }
  if (region?.node.type === "form") {
    const form = formIn(c, region.key);
    const out = formKey(region.node, form, pending, count, c.halfPage);
    const forms = withEntry(c.forms, region.key, out.form);
    const next = { ...c, forms };
    return ended(next, out);
  }
  if (region?.node.type === "table") {
    const table = tableIn(c, region.key);
    const out = tableKey(region.node, table, pending, count, c.halfPage);
    const tables = withEntry(c.tables, region.key, out.table);
    const next = { ...c, tables };
    return ended(next, out);
  }
  if (region !== undefined && isStrip(region.node)) {
    return stripKey(c, region.key, region.node, pending);
  }
  return beep(c);
}

/** The view's engine says whether it beeped. */
function viewKey(
  state: ExtensionPageState,
  region: string,
  key: Key,
): PageStep {
  return step(state, [{ type: "view", region, key }]);
}

function stripEffect(
  node: ToolbarNode | EmptyNode,
  item: StripItem,
): PageEffect | undefined {
  if (item.kind === "button") return buttonEffect(node, item);
  return askOptions(item, item.value, (value) =>
    actionOf(item.id, itemOf(node, { id: item.id, value })),
  );
}

/**
 * The keys the page binds now, first match first: a toolbar's and `empty`'s
 * buttons last, a view's title actions, which work wherever the keys are.
 */
function bindings(state: ExtensionPageState): DeclaredKey[] {
  const region = focusedRegion(state);
  const row =
    region === undefined
      ? undefined
      : focusedRow(state, region.key, region.node);
  return [
    ...(region === undefined || row === undefined
      ? []
      : declaredKeys(region.node, [row])),
    ...leaves(state.regions).flatMap(({ node }) =>
      node.type === "list" || node.type === "table"
        ? []
        : declaredKeys(node, []),
    ),
  ].filter(({ key }) => actionKeyAllowed(key));
}

/** Never a section's heading. */
function focusedRow(
  state: ExtensionPageState,
  key: string,
  node: PageNode,
): ListRow | TableRow | undefined {
  if (node.type === "list") {
    const list = listIn(state, key);
    const rows = visibleRows(node, list);
    const at = rows[focusedAt(rows, list)];
    return at === undefined || at.heading ? undefined : at.row;
  }
  if (node.type === "table") {
    const table = tableIn(state, key);
    const rows = sortedRows(node, table);
    return rows[focusedRowAt(rows, table)];
  }
  return undefined;
}

export function helpQuestion(
  state: ExtensionPageState,
  /**
   * A focused view's own keys (`viewKeys.ts`): its actions, then read-only
   * Vim's.
   */
  view?: readonly Choice[],
): QuickPickQuestion {
  const asked = (choices: readonly Choice[]): QuickPickQuestion => ({
    question: "キー",
    choices,
  });
  if (view !== undefined) return asked([...view, ...helpOf(REGION_KEYS)]);
  const own: Choice[] = bindings(state).map((one) => ({
    label: one.label,
    detail: one.key,
    ...(one.effect === undefined ? {} : { effect: one.effect }),
  }));
  const kind = focusedRegion(state)?.node.type;
  const builtin = helpOf([
    ...((kind === undefined ? undefined : KEYS_IN[kind]) ?? []),
    ...REGION_KEYS,
  ]);
  return asked([...own, ...builtin]);
}

function stripKey(
  state: ExtensionPageState,
  key: string,
  node: ToolbarNode | EmptyNode,
  pending: readonly Key[],
): PageStep {
  const items = stripItems(node);
  const at = stripAt(state, key);
  const move = (to: number): PageStep => {
    if (to < 0 || to >= items.length) return beep(state);
    const strips = withEntry(state.strips, key, to);
    return step({ ...state, strips });
  };
  switch (actOf<(typeof STRIP_KEYS)[number]["act"]>(STRIP_KEYS, pending)) {
    case "previous":
      return move(at - 1);
    case "next":
      return move(at + 1);
    case "press": {
      const item = items[at];
      const effect = item === undefined ? undefined : stripEffect(node, item);
      return effect === undefined ? beep(state) : step(state, [effect]);
    }
  }
  return beep(state);
}

function listKey(
  state: ExtensionPageState,
  key: string,
  node: ListNode,
  pending: readonly Key[],
  count: number | undefined,
): PageStep {
  const list = listIn(state, key);
  const rows = visibleRows(node, list);
  const index = focusedAt(rows, list);
  const current = rows[index];
  const withList = (next: ListState): ExtensionPageState => {
    const lists = withEntry(state.lists, key, next);
    return { ...state, lists };
  };
  const at = (i: number): PageStep => {
    const target = rows[i];
    if (target === undefined) return beep(state);
    return step(withList({ ...list, focus: target.row.id }));
  };
  const setOpen = (row: ListRow, open: boolean): PageStep => {
    const next = new Map(list.open);
    next.set(row.id, open);
    return step(withList({ ...list, open: next, focus: row.id }));
  };
  const moved = rowStep(pending, count, rows, index, state.halfPage);
  switch (moved?.kind) {
    case "to":
    case "up":
      return at(moved.to);
    case "open":
    case "close":
      return current === undefined
        ? beep(state)
        : setOpen(current.row, moved.kind === "open");
    case "activate":
      if (current === undefined || current.heading) return beep(state);
      return step(state, [activation(node.id, current.row.id)]);
    case "into":
    case "beep":
      return beep(state);
  }
  switch (actOf<(typeof LIST_KEYS)[number]["act"]>(LIST_KEYS, pending)) {
    case "menu": {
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
                ? { effect: actionOf(entry.action, item) }
                : { unavailable: entry.disabled }),
            })),
          },
        },
      ]);
    }
    case "filter":
      return step({ ...state, filtering: true }, [{ type: "filter" }]);
    case "clear":
      return list.filter === ""
        ? beep(state)
        : step(withList({ ...list, filter: "" }));
  }
  return beep(state);
}

export function setFilter(
  state: ExtensionPageState,
  text: string,
): ExtensionPageState {
  const region = focusedRegion(state);
  if (region?.node.type !== "list") return state;
  const list = listIn(state, region.key);
  const next = { ...list, filter: text };
  const shown = visibleRows(region.node, next);
  const lists = withEntry(state.lists, region.key, {
    ...next,
    focus: focusedAt(shown, list) >= 0 ? list.focus : shown[0]?.row.id,
  });
  return { ...state, lists };
}

export function endFilter(
  state: ExtensionPageState,
  keep: boolean,
): ExtensionPageState {
  const cleared = keep ? state : setFilter(state, "");
  return { ...cleared, filtering: false };
}

const shownRow = (
  node: Parameters<typeof visibleRows>[0],
  list: Parameters<typeof visibleRows>[1],
  id: string,
) => visibleRows(node, list).find((one) => one.row.id === id);

export function clickRow(
  state: ExtensionPageState,
  region: string,
  row: string,
): PageStep {
  const node = nodeOf(state, region);
  if (node?.type !== "list") return beep(state);
  const list = listIn(state, region);
  const lists = withEntry(state.lists, region, { ...list, focus: row });
  const focused = { ...state, region, lists };
  const shown = shownRow(node, list, row);
  if (shown?.parent === true) return pageKey(focused, "<CR>");
  return step(focused);
}

/**
 * Activated as `<CR>` does, but for one with rows under it and a heading, which
 * its clicks have opened and closed.
 */
export function activateRow(
  state: ExtensionPageState,
  region: string,
  row: string,
): PageStep {
  const node = nodeOf(state, region);
  if (node?.type === "table") return step(state, [activation(node.id, row)]);
  if (node?.type !== "list") return beep(state);
  const shown = shownRow(node, listIn(state, region), row);
  return shown === undefined || shown.parent || shown.heading
    ? step(state)
    : step(state, [activation(node.id, row)]);
}

export function clickStrip(
  state: ExtensionPageState,
  region: string,
  index: number,
): PageStep {
  const node = nodeOf(state, region);
  if (!isStrip(node)) return beep(state);
  const strips = withEntry(state.strips, region, index);
  return stripKey({ ...state, region, strips }, region, node, ["<CR>"]);
}

export function clickFormField(
  state: ExtensionPageState,
  region: string,
  index: number,
): PageStep {
  const node = nodeOf(state, region);
  if (node?.type !== "form") return beep(state);
  const out = clickField(node, formIn(state, region), index);
  const forms = withEntry(state.forms, region, out.form);
  return ended({ ...state, region, forms }, out);
}

export function typeIntoField(
  state: ExtensionPageState,
  text: string,
): ExtensionPageState {
  const region = focusedRegion(state);
  if (region?.node.type !== "form") return state;
  const forms = withEntry(
    state.forms,
    region.key,
    typeInto(formIn(state, region.key), text),
  );
  return { ...state, forms };
}

export function typingIn(
  state: ExtensionPageState,
  region: string,
  index: number,
): boolean {
  const form = state.forms.get(region);
  return form?.draft !== undefined && form.focus === index;
}

export function typing(state: ExtensionPageState): boolean {
  return [...state.forms.values()].some((form) => form.draft !== undefined);
}

const writtenSaid = (written: ComposerState): ComposerState => ({
  ...written,
  draft: said(written.draft),
});

/**
 * Every way of leaving a field is this, before what the person does next.
 * `leave`: the forms' fields are left too.
 */
export function tellWritten(
  state: ExtensionPageState,
  leave: boolean,
): PageStep {
  let { forms, composers } = state;
  const effects: PageEffect[] = [];
  let beeped = false;
  for (const { key, node } of leaves(state.regions)) {
    if (node.type === "form") {
      const form = forms.get(key);
      if (form?.draft === undefined) continue;
      const out = (leave ? leaveField : tellField)(node, form);
      forms = withEntry(forms, key, out.form);
      effects.push(...out.effects);
      beeped ||= out.beep === true;
    } else if (hasComposer(node)) {
      const written = composers.get(key);
      if (written === undefined || !unsaid(written.draft)) continue;
      composers = withEntry(composers, key, writtenSaid(written));
      effects.push(
        composerEffect(node, node.composer.change, written.draft.text),
      );
    }
  }
  const next = { ...state, forms, composers };
  return beeped ? { ...beep(next), effects } : step(next, effects);
}

/**
 * The changes of what was being written in `before` and has no field in
 * `after`.
 */
export function writtenAndGone(
  before: ExtensionPageState,
  after: ExtensionPageState,
): readonly PageEffect[] {
  return tellWritten(
    {
      ...before,
      forms: new Map(
        [...before.forms].filter(
          ([key]) => after.forms.get(key)?.draft === undefined,
        ),
      ),
      composers: new Map(
        [...before.composers].filter(
          ([key, { id }]) => after.composers.get(key)?.id !== id,
        ),
      ),
    },
    false,
  ).effects;
}

function composerEffect(
  node: DiffViewNode,
  name: string,
  value: string,
): PageEffect {
  return actionOf(name, {
    node: node.id,
    field: { id: node.composer?.id ?? "", value },
  });
}

export function typeIntoComposer(
  state: ExtensionPageState,
  region: string,
  text: string,
): ExtensionPageState {
  const written = state.composers.get(region);
  if (written === undefined) return state;
  const composers = withEntry(state.composers, region, {
    ...written,
    draft: typed(written.draft, text),
  });
  return { ...state, composers };
}

export type ComposerEnd = "submit" | "cancel";

/** A text given up is no change to tell. */
export function endComposer(
  state: ExtensionPageState,
  region: string,
  how: ComposerEnd,
): PageStep {
  const node = nodeOf(state, region);
  const written = state.composers.get(region);
  if (!hasComposer(node) || written === undefined) return beep(state);
  const { composer } = node;
  const { text } = written.draft;
  const composers = withEntry(state.composers, region, writtenSaid(written));
  return step({ ...state, composers }, [
    ...(how === "submit" && unsaid(written.draft)
      ? [composerEffect(node, composer.change, text)]
      : []),
    composerEffect(node, composer[how].name, text),
  ]);
}

export function clickView(
  state: ExtensionPageState,
  region: string,
): ExtensionPageState {
  return state.region === region
    ? state
    : { ...state, region, count: "", pending: [] };
}

export function clickTableRow(
  state: ExtensionPageState,
  region: string,
  row: string,
): ExtensionPageState {
  const tables = withEntry(state.tables, region, {
    ...tableIn(state, region),
    focus: row,
  });
  return { ...state, region, tables };
}

export function clickTableHeading(
  state: ExtensionPageState,
  region: string,
  column: number,
): PageStep {
  const node = nodeOf(state, region);
  if (node?.type !== "table") return beep(state);
  const out = sortBy(node, tableIn(state, region), column);
  const tables = withEntry(state.tables, region, out.table);
  const next = { ...state, region, tables };
  return ended(next, out);
}

/** Opens the rows it is under. */
export function revealRow(
  state: ExtensionPageState,
  node: string,
  row: string,
): ExtensionPageState {
  const leaf = leaves(state.regions).find(
    (one) => one.node.type === "list" && one.node.id === node,
  );
  const found = leaf?.node;
  if (leaf === undefined || found?.type !== "list") return state;
  const key = leaf.key;
  const list = listIn(state, key);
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
  const lists = withEntry(state.lists, key, {
    ...list,
    open,
    focus: row,
    filter: "",
  });
  return { ...state, lists, region: key };
}
