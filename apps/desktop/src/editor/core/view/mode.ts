/**
 * The engine's read-only view mode (`docs/extensions.md` "Code
 * in a page"): the registry a page's `codeView` or `diffView` runs.
 *
 * - **Kept**: every motion (but git's `]c` `[c`) and text object (counts, `/ ? n N * #`, `gg G`,
 *   marks' `'` and `` ` ``), the scrolling, the visual modes and `y`, `m`,
 *   the jump list, `<Esc>`.
 * - **Changing** commands keep their keys and their shape (an operator still
 *   takes its motion, `r` its character) and only say
 *   `E21: Cannot make changes, 'modifiable' is off`. An alias that changes
 *   becomes such an action, never a re-fed key (`s` is not `cl`, which a page
 *   action on `c` would take). A key a page action takes is the action's:
 *   every changing binding equal to it, under it or over it goes.
 * - **Dropped** with no word: what is no change but has no place in a view
 *   (folds, windows, buffers, the language servers, git's changes, macros, `:`, the
 *   cursors after the first).
 * - **The page's actions** bind the keys this mode leaves free, or the view
 *   keys they name in `overrides` (`checkViewActions`). `g?` (Vim's rot13)
 *   is the page's list of keys.
 *
 * Every built-in action, alias and operator is in one of the lists below:
 * one that is not throws, so a new entry is classified when it is added.
 * The engine is also made `readOnly` (`CreateEngine.readOnly`), so a change
 * that got past the lists is refused all the same.
 */

import { sequenceId } from "../../../model/keySequence";
import { MODIFIABLE_OFF, type ChangeContext } from "../context";
import { parseKeys, printKeys } from "../keys";
import { RESERVED } from "../parser";
import { keyNotation } from "../entryKeys";
import {
  type ActionMode,
  defineAction,
  defineAlias,
  defineState,
  Registry,
  type ActionEntry,
  type Entry,
} from "../registry";
import { isVisual, type Key, type Pos } from "../types";

const KEEP_ACTIONS = new Set([
  "clearHighlights",
  "jumpOlder",
  "jumpNewer",
  "setMark",
  "scrollDown",
  "scrollUp",
  "scrollHalfDown",
  "scrollHalfUp",
  "scrollPageDown",
  "scrollPageUp",
  "scrollTop",
  "scrollCenter",
  "scrollBottom",
  "scrollTopFirstNonBlank",
  "scrollCenterFirstNonBlank",
  "scrollBottomFirstNonBlank",
  "visualChar",
  "visualLine",
  "visualBlock",
  "visualOtherEnd",
  "visualBlockOtherCorner",
  "reselectVisual",
  "visualYankLines",
  "selectMatchNext",
  "selectMatchPrevious",
  "guiSelectAll",
]);

const CHANGE_ACTIONS = new Set([
  "undo",
  "redo",
  "repeat",
  "increment",
  "decrement",
  "insertBefore",
  "appendAfter",
  "insertFirstNonBlank",
  "insertColumnOne",
  "insertAtLastStop",
  "appendAtEnd",
  "openBelow",
  "openAbove",
  "join",
  "joinRaw",
  "put",
  "putBefore",
  "putCursorEnd",
  "putBeforeCursorEnd",
  "putIndented",
  "putBeforeIndented",
  "replaceChar",
  "replaceMode",
  "tilde",
  "visualDeleteLines",
  "visualDeleteToEnd",
  "visualChangeToEnd",
  "visualReplaceLines",
  "guiCut",
  "repeatSubstitute",
  "repeatSubstituteAll",
  "deleteSurround",
  "changeSurround",
  "changeSurroundLines",
]);

/** Of a file and git: a view's text is neither, and the page's own changes are its to go between. */
const DROP_MOTIONS = new Set(["nextChange", "previousChange"]);

const DROP_ACTIONS = new Set([
  "putBackChange",
  "exCommandLine",
  "codeAction",
  "definitionJump",
  "definitionSplit",
  "declarationJump",
  "typeDefinition",
  "implementation",
  "diagnosticFloat",
  "diagnosticsList",
  "foldOpen",
  "foldOpenAll",
  "foldClose",
  "foldCloseAll",
  "foldToggle",
  "foldToggleAll",
  "foldView",
  "foldOpenEverything",
  "foldCloseEverything",
  "guiWrite",
  "hover",
  "macroRecord",
  "macroExecute",
  "macroExecuteLastRecorded",
  "macroExecuteVisual",
  "addCursorAtNextMatch",
  "addCursorsAtAllMatches",
  "addCursorBelow",
  "addCursorAbove",
  "references",
  "documentSymbols",
  "rename",
  "nextTabPage",
  "previousTabPage",
  "nextBuffer",
  "previousBuffer",
  "lastBuffer",
  "firstBuffer",
  "alternateBuffer",
  "nextWindow",
  "previousWindow",
  "lastAccessedWindow",
  "topWindow",
  "bottomWindow",
  "splitHorizontally",
  "splitVertically",
  "newWindow",
  "closeThisWindow",
  "equalWindows",
  "exchangeWindows",
  "rotateWindowsDown",
  "rotateWindowsUp",
  "windowToLeft",
  "windowToBottom",
  "windowToTop",
  "windowToRight",
  "windowToNewTab",
  "windowLeft",
  "windowDown",
  "windowUp",
  "windowRight",
  "increaseHeight",
  "decreaseHeight",
  "setHeight",
  "increaseWidth",
  "decreaseWidth",
  "setWidth",
  "writeQuit",
  "quitDiscard",
  "pickFiles",
  "pickBuffers",
  "pickResume",
]);

/** A view has no pickers: live grep's keys search the view (`/`), as a browser's find does. */
const VIEW_GREP = "pickGrep";

const KEEP_ALIASES = new Set(["guiSearch", "yankToLineEnd"]);

const CHANGE_ALIASES = new Set([
  "guiPaste",
  "deleteChar",
  "deleteSelection",
  "deleteCharBefore",
  "deleteKey",
  "deleteKeySelection",
  "substituteChar",
  "substituteSelection",
  "substituteLine",
  "changeToEnd",
  "deleteToEnd",
  "visualLowercase",
  "visualUppercase",
  "tildeVisual",
]);

/** The operators that change nothing; every other changes. */
const KEEP_OPERATORS = new Set([
  "yank",
  "visualSearch",
  "visualSearchBackward",
]);

/** Vim's rot13, whose key is the page's list of keys here. */
const HELP_OPERATOR = "rot13";
export const VIEW_HELP_KEY = "g?";

/** Keys of kept entries a view does not take: `<Tab>` goes between the page's regions. */
const PAGE_KEYS: readonly Key[] = ["<Tab>"];

// ---- what the page gives ----------------------------------------------------------

/** A page action on a view: its name, its key (Vim notation), the view keys it takes over. */
export interface ViewAction {
  readonly name: string;
  readonly key: string;
  readonly overrides?: readonly string[];
}

/** An action as bound: its key canonical, and the modes it binds in. */
export interface BoundViewAction extends ViewAction {
  readonly modes: readonly ActionMode[];
}

/** The cursor and the visual range an action is given, in the buffer's positions. */
export interface BufferSelection {
  readonly cursor: Pos;
  /** The visual range, `start` before `end`, both inclusive. */
  readonly range?: { readonly start: Pos; readonly end: Pos };
}

/** What a view's engine calls back: an action taken, `g?`. */
export interface ViewCallbacks {
  action(name: string, selection: BufferSelection): void;
  help(): void;
  /** The Editor's copy (`guiCopy`'s keys): the view's selection as drawn, the mouse's or the visual one. */
  copy(): void;
}

/** The Editor's copy, which in a view copies what the page draws selected (`ViewCallbacks.copy`). */
const COPY_ACTION = "guiCopy";

/** The engine's view port (`createViewEngine` sets it). */
export const viewPort = defineState<ViewCallbacks | undefined>({
  id: "view.port",
  scope: "engine",
  init: () => undefined,
});

function portOf(ctx: ChangeContext): ViewCallbacks {
  const port = ctx.get(viewPort);
  if (port === undefined)
    throw new Error("view mode: the engine has no view port");
  return port;
}

// ---- the free-key check ----------------------------------------------------------------

export interface ViewActionCheck {
  /** The actions bound, with their keys in canonical notation. */
  readonly bound: readonly BoundViewAction[];
  /** The actions refused, each with why: shown on the page, not bound. */
  readonly refused: readonly {
    readonly action: ViewAction;
    readonly reason: string;
  }[];
}

/** `a` is `b`, or one starts the other: the keymap could not tell them apart. */
function clash(a: readonly Key[], b: readonly Key[]): boolean {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** A key in the Editor's notation, in its canonical form (`<Space>` is `" "`). */
function canonical(notation: string): Key[] | undefined {
  try {
    const keys = parseKeys(notation);
    return keys.length > 0 ? keys : undefined;
  } catch {
    return undefined;
  }
}

/** The view mode's own registry and its normal and visual keys, before any action. */
interface Base {
  readonly entries: readonly Entry[];
  readonly keys: Readonly<Record<ActionMode, readonly (readonly Key[])[]>>;
}

const ACTION_MODES: readonly ActionMode[] = ["normal", "visual"];

const bases = new WeakMap<Registry, Base>();

function baseOf(builtins: Registry): Base {
  const known = bases.get(builtins);
  if (known) return known;
  const entries = builtins.entries.flatMap((entry) => classify(entry));
  const kept = new Registry(
    entries.filter((e) => !isStub(e)),
    builtins.platform,
  );
  const of = (table: ActionMode) =>
    kept
      .bindings()
      .filter((b) => b.table === table)
      .map((b) => b.keys);
  const keys = { normal: of("normal"), visual: of("visual") };
  const base = { entries, keys };
  bases.set(builtins, base);
  return base;
}

/**
 * Which of `actions` bind on a view: a key in canonical notation, not the
 * page's (`g?`, `<Tab>`), free of the view mode's keys unless the action
 * names each it takes in `overrides` (each a key the view mode binds), and
 * free of an earlier action's. It binds in normal and visual mode, or in
 * normal mode alone where its first key is the grammar's in visual mode
 * (`i`, `a`: the text objects; `parser.ts` `RESERVED`).
 */
export function checkViewActions(
  builtins: Registry,
  actions: readonly ViewAction[],
): ViewActionCheck {
  const base = baseOf(builtins);
  const bound: BoundViewAction[] = [];
  const refused: { action: ViewAction; reason: string }[] = [];
  const taken: Key[][] = [];
  for (const action of actions) {
    const keys = canonical(action.key);
    let modes: ActionMode[] = [];
    const why = ((): string | undefined => {
      if (keys === undefined)
        return `${action.key} はエディタの記法のキーではありません`;
      if ([VIEW_HELP_KEY, ...PAGE_KEYS].some((k) => clash(parseKeys(k), keys)))
        return `${action.key} はページのキーです`;
      modes = ACTION_MODES.filter((m) => !RESERVED[m].includes(keys[0]));
      if (modes.length === 0)
        return `${keys[0]} は文法のキーです (レジスタかカウント)`;
      const viewKeys = modes.flatMap((m) => base.keys[m]);
      const overrides: Key[][] = [];
      for (const o of action.overrides ?? []) {
        const okeys = canonical(o);
        if (
          okeys === undefined ||
          !viewKeys.some((k) => sequenceId(k) === sequenceId(okeys))
        )
          return `ビューのキーではない ${o} を上書きしています`;
        overrides.push(okeys);
      }
      const view = viewKeys.find(
        (k) =>
          clash(k, keys) &&
          !overrides.some((o) => sequenceId(o) === sequenceId(k)),
      );
      if (view !== undefined)
        return `${action.key} はビューの ${printKeys(view)} です。使うには overrides に指定してください`;
      if (taken.some((k) => clash(k, keys)))
        return `${action.key} は別のアクションのキーです`;
      return undefined;
    })();
    if (why !== undefined || keys === undefined) {
      refused.push({ action, reason: why ?? "" });
      continue;
    }
    taken.push(keys);
    bound.push({ ...action, key: printKeys(keys), modes });
  }
  return { bound, refused };
}

// ---- the registry ----------------------------------------------------------------------

const STUB = Symbol("view.stub");

function isStub(entry: Entry): boolean {
  return (entry as { [STUB]?: true })[STUB] === true;
}

function refuse(ctx: ChangeContext): void {
  if (isVisual(ctx.mode)) ctx.enterMode("normal");
  ctx.error(MODIFIABLE_OFF);
}

/**
 * A yank in a view goes to the clipboard too, as the Editor's `<D-c>` does
 * (`Registers.toClipboard`): a view has no put, so the clipboard is where
 * a yank is wanted. A named register's yank stays there alone.
 */
function toClipboard<C extends ChangeContext, A extends unknown[]>(
  run: (ctx: C, ...rest: A) => void,
): (ctx: C, ...rest: A) => void {
  return (ctx, ...rest) => {
    run(ctx, ...rest);
    if (ctx.register !== undefined) return;
    const value = ctx.registers.get(undefined);
    if (value !== undefined) ctx.registers.toClipboard(value);
  };
}

/** One built-in entry in the view mode: as it is, reshaped to refuse, or none. */
function classify(entry: Entry): Entry[] {
  const unclassified = (id: string) =>
    new Error(
      `view mode: the ${entry.kind} ${id} is not classified (core/view/mode.ts)`,
    );
  switch (entry.kind) {
    case "motion":
      return DROP_MOTIONS.has(entry.id) ? [] : [entry];
    case "textObject":
      return [entry];
    case "insert":
      return [];
    case "ex":
    case "option":
    case "hook":
      return [entry];
    case "operator":
      if (entry.id === HELP_OPERATOR) return [];
      if (entry.id === "yank")
        return [{ ...entry, run: toClipboard(entry.run) }];
      if (KEEP_OPERATORS.has(entry.id)) return [entry];
      return [
        Object.assign(
          { ...entry, run: (ctx: ChangeContext) => refuse(ctx) },
          { [STUB]: true },
        ),
      ];
    case "action":
      if (entry.id === COPY_ACTION)
        return [{ ...entry, run: (ctx: ChangeContext) => portOf(ctx).copy() }];
      if (KEEP_ACTIONS.has(entry.id)) {
        const keys = entry.keys.filter(
          (k) => !PAGE_KEYS.includes(keyNotation(k)),
        );
        const run =
          entry.id === "visualYankLines" ? toClipboard(entry.run) : entry.run;
        return [{ ...entry, keys, run }];
      }
      if (DROP_ACTIONS.has(entry.id)) return [];
      if (entry.id === VIEW_GREP)
        return [
          defineAlias({
            id: `view.${entry.id}`,
            title: "検索",
            english: "Search",
            keys: entry.keys,
            to: "/",
          }),
        ];
      if (CHANGE_ACTIONS.has(entry.id)) {
        return [
          Object.assign(
            {
              ...entry,
              repeatable: false,
              run: (ctx: ChangeContext) => refuse(ctx),
            },
            { [STUB]: true },
          ),
        ];
      }
      throw unclassified(entry.id);
    case "alias":
      if (KEEP_ALIASES.has(entry.id)) return [entry];
      if (CHANGE_ALIASES.has(entry.id)) {
        const stub: ActionEntry = defineAction({
          id: `view.${entry.id}`,
          title: entry.title,
          english: entry.english,
          keys: entry.keys,
          modes: entry.modes,
          when: entry.when,
          run: (ctx) => refuse(ctx),
        });
        return [Object.assign(stub, { [STUB]: true })];
      }
      throw unclassified(entry.id);
  }
}

const registries = new WeakMap<Registry, Map<string, Registry>>();

/**
 * The registry of a view with `actions` (checked by `checkViewActions`; the
 * refused are left out): the view mode over `builtins`, the keys the bound
 * actions take removed from the changing entries, the overridden from the
 * kept, and the actions and `g?` added. One per set of actions.
 */
export function viewRegistry(
  builtins: Registry,
  actions: readonly ViewAction[],
): Registry {
  const { bound } = checkViewActions(builtins, actions);
  const memoKey = JSON.stringify(bound);
  const memo = registries.get(builtins) ?? new Map<string, Registry>();
  registries.set(builtins, memo);
  const known = memo.get(memoKey);
  if (known) return known;

  const taken = bound.map((a) => parseKeys(a.key));
  const overridden = new Set(
    bound.flatMap((a) =>
      (a.overrides ?? []).map((o) => sequenceId(parseKeys(o))),
    ),
  );
  const entries: Entry[] = [];
  for (const entry of baseOf(builtins).entries) {
    if (
      entry.kind === "ex" ||
      entry.kind === "option" ||
      entry.kind === "hook"
    ) {
      entries.push(entry);
      continue;
    }
    const stub = isStub(entry);
    const keys = entry.keys.filter((one) => {
      const k = parseKeys(keyNotation(one));
      if (stub) return !taken.some((t) => clash(t, k));
      return !overridden.has(sequenceId(k));
    });
    if (keys.length === 0) continue;
    // A kept alias that would type a key an action now takes goes too.
    if (entry.kind === "alias") {
      const to = parseKeys(entry.to);
      if (taken.some((t) => clash(t, to.slice(0, t.length)))) continue;
    }
    entries.push(
      keys.length === entry.keys.length ? entry : { ...entry, keys },
    );
  }
  entries.push(
    defineAction({
      id: "view.help",
      title: "このビューのキーを一覧で表示",
      english: "List This View's Keys",
      keys: [VIEW_HELP_KEY],
      modes: ["normal", "visual"],
      run: (ctx) => {
        if (isVisual(ctx.mode)) ctx.enterMode("normal");
        portOf(ctx).help();
      },
    }),
    ...bound.map((action, index) =>
      defineAction({
        id: `view.action.${String(index)}`,
        title: action.name,
        english: action.name,
        keys: [action.key],
        modes: action.modes,
        run: (ctx) => {
          const selection = selectionOf(ctx);
          if (isVisual(ctx.mode)) ctx.enterMode("normal");
          portOf(ctx).action(action.name, selection);
        },
      }),
    ),
  );
  const registry = new Registry(entries, builtins.platform);
  memo.set(memoKey, registry);
  return registry;
}

/** The primary cursor, and the visual range as the mode selects it. */
export function selectionOf(ctx: {
  readonly mode: ChangeContext["mode"];
  readonly cursors: ChangeContext["cursors"];
  readonly buffer: ChangeContext["buffer"];
}): BufferSelection {
  const c = ctx.cursors.cursors[ctx.cursors.primary];
  if (!isVisual(ctx.mode)) return { cursor: c.head };
  const before =
    c.anchor.lineNumber < c.head.lineNumber ||
    (c.anchor.lineNumber === c.head.lineNumber &&
      c.anchor.column <= c.head.column);
  const [start, end] = before ? [c.anchor, c.head] : [c.head, c.anchor];
  if (ctx.mode === "visualLine") {
    const last = Math.max(1, ctx.buffer.getLineMaxColumn(end.lineNumber) - 1);
    return {
      cursor: c.head,
      range: {
        start: { lineNumber: start.lineNumber, column: 1 },
        end: { lineNumber: end.lineNumber, column: last },
      },
    };
  }
  return { cursor: c.head, range: { start, end } };
}
