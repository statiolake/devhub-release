/**
 * The keys of a drawn `codeView` or `diffView` (`docs/extensions.md`
 * "Code in a page"): the Editor's engine in its read-only view mode
 * (`core/view/mode.ts`) over the view's Monaco, one engine per side.
 *
 * - The page routes every key of a focused view here (`PageEffect` `view`)
 *   but `<S-Tab>` and, unless the view has two sides, `<Tab>`. The Editor's
 *   copy (its keys for the platform: `<D-c>` on the Mac) copies the
 *   selection as drawn, the mouse's or the visual one (`ViewPort.copy`).
 * - The node's `actions` bind by `checkViewActions`; one taken comes back as
 *   `onAction(name, { node, view })`, the cursor and the visual range in the
 *   view's lines: an inline diff's with both numbers (`MergedLine`), a side
 *   by side diff's with its side and that side's number.
 * - A diff's composer is entered by `i`, `a`, `I` or `A` (changing keys,
 *   free in a view) unless the node's own action takes the key.
 * - Side by side, `<Tab>` moves the keys to the other side.
 * - `/` and `?` wait for a line: `line` says so, and the view draws the
 *   one command line (`CommandLine.tsx`) under it, this engine its target
 *   (`lineContext`): what it finds is shown as it is typed, as in the
 *   Editor's windows (`lineSearch.ts`).
 * - A click or drag moves the engine's cursor or makes its visual selection
 *   (`listenMouse`), the first cursor alone, and gives the view the page's
 *   keys (`ExtensionPage.clickView`).
 */

import { clampPos } from "../../core/cursors";
import { oneCaret } from "../../core/types";
import { Listeners } from "../../../model/listeners";
import type {
  ActionItem,
  CodeViewNode,
  DiffViewNode,
  ViewPos,
  ViewSelection,
} from "../../../../../../packages/extension-api/devhub";
import { guiCopy } from "../../core/actions/gui";
import { builtinRegistry } from "../../core/builtins";
import { jumpNewer, jumpOlder } from "../../core/actions/jumps";
import { setMark } from "../../core/actions/marks";
import { scrollHalfDown, scrollHalfUp } from "../../core/actions/scroll";
import { visualChar, visualLine } from "../../core/actions/visual";
import { visualBlock } from "../../core/actions/visualBlock";
import { matchPair } from "../../core/motions/bracket";
import { down, left, right, up } from "../../core/motions/char";
import { fileEnd, fileStart } from "../../core/motions/file";
import { markExact, markLine } from "../../core/motions/mark";
import {
  searchBackward,
  searchForward,
  searchNext,
  searchPrevious,
} from "../../core/motions/search";
import {
  searchWordBackward,
  searchWordForward,
} from "../../core/motions/searchWord";
import {
  wordBackward,
  wordEndForward,
  wordForward,
} from "../../core/motions/word";
import { yankOperator } from "../../core/operators/yank";
import type { KeyedKind } from "../../core/personBindings";
import { hostPlatform } from "../../../model/keyNotation";
import { cmdlineEnv, createEngine } from "../../core/createEngine";
import { lineServicesOf, type ExecutorServices } from "../../core/services";
import {
  activeSearchCount,
  endIncsearch,
  highlightHost,
  type HighlightHost,
} from "../../core/actions/highlight";
import type { CmdlineKind } from "../../core/cmdline";
import type { LineContext, LineNote, LineTarget } from "../CommandLine";
import { feedbackOf, plainText } from "../feedback";
import { previewLineSearch, scrollBack } from "../lineSearch";
import { keysOf, personKeymap } from "../personKeymap";
import type { Engine } from "../../core/engine";
import { saysError, type EngineMessage } from "../../core/engineCore";
import type { Pos } from "../../core/types";
import {
  checkViewActions,
  viewPort,
  viewRegistry,
  type ViewAction,
  type BufferSelection,
} from "../../core/view/mode";
import { EngineBuffer, outsideBufferId } from "../../monaco/buffer";
import type { monaco } from "../../monaco/load";
import { listenMouse } from "../../monaco/mouse";
import { MonacoView } from "../../monaco/view";
import type { MergedLine } from "../../../model/lineDiff";
import type { Choice, PageKey } from "./model";
import type { ExtensionPage, PageView, ViewStatus } from "./surface";

/** The action name a composer key carries: no part's name has a NUL. */
const COMPOSE = "\u0000compose";
const COMPOSE_KEYS = ["i", "a", "I", "A"];

/** What `g?` says of the view mode's own keys: each command's first key, as it is bound now. */
const HELP: readonly (readonly [
  label: string,
  entries: readonly { readonly kind: KeyedKind; readonly id: string }[],
])[] = [
  [
    "移動",
    [
      left,
      down,
      up,
      right,
      wordForward,
      wordBackward,
      wordEndForward,
      fileStart,
      fileEnd,
      matchPair,
      scrollHalfDown,
      scrollHalfUp,
    ],
  ],
  [
    "検索",
    [
      searchForward,
      searchBackward,
      searchNext,
      searchPrevious,
      searchWordForward,
      searchWordBackward,
    ],
  ],
  ["選択とヤンク", [visualChar, visualLine, visualBlock, yankOperator]],
  // A yank copies too, and is the copy where no chord is (Windows, Linux).
  ["選択範囲をコピー", [guiCopy, yankOperator]],
  ["マークとジャンプ", [setMark, markLine, markExact, jumpOlder, jumpNewer]],
];

/** One side of a view: its editor, and how its lines are numbered for an action. */
export interface ViewSide {
  readonly editor: monaco.editor.ICodeEditor;
  /** A side by side diff's side. */
  readonly side?: "old" | "new";
  /** An inline diff's merged lines, as drawn now. */
  readonly merged?: () => readonly MergedLine[];
}

export interface ViewKeysOptions {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly sides: readonly ViewSide[];
  /** The selection's text as drawn (the Editor's copy). */
  readonly selectedText: () => string;
  /** A diff's composer takes the keys. */
  readonly compose?: () => void;
}

interface SideEngine {
  readonly side: ViewSide;
  readonly buffer: EngineBuffer;
  readonly view: MonacoView;
  engine: Engine;
  readonly services: ExecutorServices;
  mouse: monaco.IDisposable;
  /** The model's version the cursor was last known in. */
  version: number;
}

export class ViewKeys implements PageView {
  #node: CodeViewNode | DiffViewNode | undefined;
  #actions: readonly ViewAction[] = [];
  #engines: SideEngine[] = [];
  #focused = 0;
  /** The page's keys act on this view. */
  #keys = false;
  #line: CmdlineKind | undefined;
  #version = 0;
  #message: EngineMessage | undefined;
  /** What the search line finds so far (`3/17`), at its end. */
  #lineNote: LineNote | undefined;
  /** The view back where it was when the line opened (`<Esc>`). */
  #scrollBack: (() => void) | undefined;
  readonly #listeners = new Listeners<() => void>();
  readonly #detach: () => void;

  constructor(private readonly options: ViewKeysOptions) {
    // Side by side, the new side has the keys first.
    this.#focused = options.sides.length - 1;
    this.#detach = options.page.attachView(options.region, this);
  }

  /** The node as drawn now: its actions (re)bind when they changed. */
  update(node: CodeViewNode | DiffViewNode): void {
    this.#node = node;
    // The part gave new text (a file read again): each cursor back into it.
    for (const one of this.#engines) this.#clamp(one);
    const actions: ViewAction[] = (node.actions ?? []).flatMap((a) =>
      a.key === undefined
        ? []
        : [
            {
              name: a.name,
              key: a.key,
              ...(a.overrides ? { overrides: a.overrides } : {}),
            },
          ],
    );
    if (node.type === "diffView" && node.composer !== undefined) {
      for (const key of COMPOSE_KEYS) actions.push({ name: COMPOSE, key });
    }
    if (
      this.#engines.length > 0 &&
      JSON.stringify(actions) === JSON.stringify(this.#actions)
    )
      return;
    this.#actions = actions;
    this.#changed();
    const registry = viewRegistry(builtinRegistry(hostPlatform()), actions);
    const old = this.#engines;
    this.#engines = this.options.sides.map((side, index) => {
      const before = old[index];
      before?.mouse.dispose();
      before?.buffer.dispose();
      const model = side.editor.getModel();
      if (model === null) throw new Error("view keys: the editor has no model");
      const buffer = new EngineBuffer(outsideBufferId(), model);
      const view = before?.view ?? new MonacoView(side.editor);
      const { engine, services } = createEngine({
        buffer,
        view,
        registry,
        keymap: personKeymap(registry),
        commands: this.options.page.commands,
        readOnly: true,
        cursors: before
          ? {
              cursors: [
                before.engine.cursors.cursors[before.engine.cursors.primary],
              ],
              primary: 0,
            }
          : undefined,
        clipboard: {
          read: () => "",
          write: (text) => {
            this.options.page.writeClipboard(text);
          },
        },
      });
      services.state.set(viewPort, buffer.id, {
        action: (name, selection) => {
          this.#taken(index, name, selection);
        },
        help: () => {
          this.#help();
        },
        copy: () => {
          const text = this.options.selectedText();
          // Nothing selected leaves the clipboard as it was.
          if (text !== "") this.options.page.writeClipboard(text);
        },
      });
      const moved = listenMouse(side.editor, buffer, (places) => {
        const primary = places.cursors[places.primary];
        this.#focused = index;
        this.#showKeys();
        engine.handleViewCursors({ cursors: [primary], primary: 0 });
        this.options.page.viewMoved();
      });
      // A press in the view gives it the page's keys, as a row's click does.
      const pressed = side.editor.onMouseDown(() => {
        this.options.page.clickView(this.options.region);
      });
      const mouse = {
        dispose: () => {
          moved.dispose();
          pressed.dispose();
        },
      };
      return {
        side,
        buffer,
        view,
        engine,
        services,
        mouse,
        version: buffer.getVersionId(),
      };
    });
    this.#showKeys();
    this.options.page.viewMoved();
  }

  // ---- PageView ----------------------------------------------------------------

  key(key: PageKey): "done" | "beep" {
    const one = this.#engines[this.#focused] as SideEngine | undefined;
    if (one === undefined) return "beep";
    const engine = one.engine;
    // A view of two sides: `<Tab>` goes to the other one, to what is drawn
    // beside the cursor.
    const idle = !engine.pending && engine.awaitedLine === undefined;
    if (idle && key === "<Tab>" && this.#engines.length === 2) {
      const index = this.#focused === 0 ? 1 : 0;
      this.#across(one, this.#engines[index]);
      this.#focus(index);
      this.options.page.viewMoved();
      return "done";
    }
    return this.does((keys) => {
      keys.handleKey(key);
    });
  }

  does(f: (engine: Engine) => void): "done" | "beep" {
    const one = this.#engines[this.#focused] as SideEngine | undefined;
    if (one === undefined) return "beep";
    const { engine } = one;
    f(engine);
    this.options.page.viewMoved();
    this.#lineChanged(engine.awaitedLine);
    this.#messageChanged(engine.message);
    // A command part typed (`m`, `"a`) has not failed, whatever the last did.
    if (engine.pending || engine.awaitedLine !== undefined) return "done";
    return engine.lastFailed ? "beep" : "done";
  }

  /** The side with the keys: its cursor, and its search but while the line that says it is open. */
  status(): ViewStatus | undefined {
    const one = this.#engines[this.#focused] as SideEngine | undefined;
    if (one === undefined) return undefined;
    const { cursors } = one.engine;
    const { head } = cursors.cursors[cursors.primary];
    const search =
      one.engine.awaitedLine === undefined
        ? activeSearchCount(this.#highlightHost(one), head)
        : undefined;
    return {
      mode: one.engine.mode,
      line: head.lineNumber,
      column: head.column,
      ...(one.side.side === undefined ? {} : { side: one.side.side }),
      ...(search === undefined ? {} : { search }),
    };
  }

  // ---- the search line ---------------------------------------------------------------

  /** The line the focused engine waits for (`/`, `?`), or none. */
  get line(): CmdlineKind | undefined {
    return this.#line;
  }

  /** Changes when `line` or the refused actions do (`useSyncExternalStore`). */
  get version(): number {
    return this.#version;
  }

  subscribe(listener: () => void): () => void {
    return this.#listeners.add(listener);
  }

  /** What the search line finds so far, said at its end. */
  get lineNote(): LineNote | undefined {
    return this.#lineNote;
  }

  /**
   * What the one command line (`CommandLine.tsx`) is opened with here: this
   * view's engine is what it runs in; `focus` gives the page its keys back.
   * A view has no `:` line, no DevHub commands to run and nothing of the
   * Editor's to complete.
   */
  lineContext(kind: CmdlineKind, focus: () => void): LineContext {
    const one = this.#engines[this.#focused] as SideEngine | undefined;
    if (one === undefined) throw new Error("view keys: a line with no engine");
    const target: LineTarget = {
      handleLine: (text) => {
        endIncsearch(this.#highlightHost(one));
        this.#scrollBack = undefined;
        this.#setNote(undefined);
        one.engine.handleLine(text);
        this.#lineChanged(one.engine.awaitedLine);
        this.#messageChanged(one.engine.message);
        this.options.page.viewMoved();
      },
      cancelLine: () => {
        endIncsearch(this.#highlightHost(one));
        this.#scrollBack?.();
        this.#scrollBack = undefined;
        this.#setNote(undefined);
        one.engine.cancelLine();
        this.#lineChanged(one.engine.awaitedLine);
        this.options.page.viewMoved();
      },
      lineOpen: () => one.engine.awaitedLine !== undefined,
      // A view gives no line its keys back: the keys going anywhere close it.
      keepsLineAt: () => false,
      // A view's keys go to the view: none comes to it while its line is open.
      lineOpened: () => {
        this.#scrollBack = scrollBack(one.side.editor, one.view);
        return () => undefined;
      },
      lineEdited: () => undefined,
      previewSearch: (kind, text) => {
        if (kind === ":") return;
        const set = one.engine.cursors;
        this.#setNote(
          previewLineSearch(
            this.#highlightHost(one),
            (pos) => {
              one.view.reveal(pos, "centerIfOutside");
            },
            kind,
            text,
            set.cursors[set.primary].head,
          ),
        );
      },
      focus,
    };
    return {
      target,
      entries: () => Promise.resolve([]),
      editorCommands: [],
      history: cmdlineEnv(one.services, one.buffer).history(kind),
      cancel: () => undefined,
      commands: this.options.page.commands,
      shared: lineServicesOf(one.services),
    };
  }

  /** The node's actions as `g?` lists them, the refused with why. */
  choices(): Choice[] {
    const node = this.#node;
    if (node === undefined) return [];
    const check = checkViewActions(
      builtinRegistry(hostPlatform()),
      this.#actions,
    );
    const label = (name: string) =>
      name === COMPOSE
        ? "コメントを書く"
        : ((node.actions ?? []).find((a) => a.name === name)?.label ?? name);
    const out: Choice[] = [];
    const composeKeys = check.bound
      .filter((a) => a.name === COMPOSE)
      .map((a) => a.key);
    for (const action of check.bound) {
      if (action.name === COMPOSE) continue;
      const overrides = action.overrides ?? [];
      out.push({
        label: label(action.name),
        detail:
          overrides.length > 0
            ? `${action.key}（Vim の ${overrides.join(" ")} を上書き）`
            : action.key,
        effect: {
          type: "action",
          name: action.name,
          item: this.#item(this.#focused, this.#selection()),
        },
      });
    }
    if (composeKeys.length > 0) {
      out.push({ label: label(COMPOSE), detail: composeKeys.join(" ") });
    }
    for (const { action, reason: why } of check.refused) {
      if (action.name === COMPOSE) continue;
      out.push({
        label: label(action.name),
        detail: action.key,
        unavailable: why,
      });
    }
    const registry = viewRegistry(
      builtinRegistry(hostPlatform()),
      this.#actions,
    );
    for (const [label, entries] of HELP) {
      const keys = entries.flatMap(
        ({ kind, id }) => keysOf(registry, kind, id)[0] ?? [],
      );
      if (keys.length > 0) out.push({ label, detail: keys.join(" ") });
    }
    if (this.#engines.length === 2) {
      out.push({ label: "反対側", detail: "<Tab>" });
    }
    return out;
  }

  /** The node's actions refused on this view, as "`name` (`key`): why". */
  refused(): string[] {
    return checkViewActions(builtinRegistry(hostPlatform()), this.#actions)
      .refused.filter((r) => r.action.name !== COMPOSE)
      .map((r) => `${r.action.name}（${r.action.key}）: ${r.reason}`);
  }

  dispose(): void {
    this.#detach();
    for (const one of this.#engines) {
      one.mouse.dispose();
      one.buffer.dispose();
    }
    this.#engines = [];
    this.#listeners.clear();
  }

  // ---- inside ----------------------------------------------------------------------

  /** `to`'s cursor on its line drawn beside `from`'s: the sides are laid out line by line, so at the same height. */
  #across(from: SideEngine, to: SideEngine): void {
    const { cursors } = from.engine;
    const { head } = cursors.cursors[cursors.primary];
    const top = from.side.editor.getTopForLineNumber(head.lineNumber);
    let low = 1;
    let high = to.buffer.getLineCount();
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (to.side.editor.getTopForLineNumber(middle) <= top) low = middle;
      else high = middle - 1;
    }
    to.engine.handleViewCursors(
      oneCaret(
        clampPos(to.buffer, { lineNumber: low, column: head.column }, "normal"),
      ),
    );
  }

  /** Whether the page's keys act on this view: its one caret is filled then. */
  setKeys(has: boolean): void {
    this.#keys = has;
    this.#showKeys();
  }

  /** The caret of the side the keys act on is filled; the other's is hollow. */
  #showKeys(): void {
    for (const [index, one] of this.#engines.entries())
      one.view.showKeys(this.#keys && index === this.#focused);
  }

  #focus(index: number): void {
    this.#focused = index;
    this.#showKeys();
    const one = this.#engines[index];
    one.side.editor.focus();
    one.view.showCursors(one.engine.cursors, one.engine.mode);
  }

  #clamp(one: SideEngine): void {
    const version = one.buffer.getVersionId();
    if (version === one.version) return;
    one.version = version;
    const c = one.engine.cursors.cursors[one.engine.cursors.primary];
    one.engine.handleViewCursors(
      oneCaret(clampPos(one.buffer, c.head, "normal")),
    );
  }

  #selection(): BufferSelection {
    const one = this.#engines[this.#focused];
    const c = one.engine.cursors.cursors[one.engine.cursors.primary];
    return { cursor: c.head };
  }

  #taken(index: number, name: string, selection: BufferSelection): void {
    if (name === COMPOSE) {
      this.options.compose?.();
      return;
    }
    this.options.page.act(name, this.#item(index, selection));
  }

  #help(): void {
    this.options.page.viewHelp(this.choices());
  }

  #item(index: number, selection: BufferSelection): ActionItem {
    const pos = (p: Pos) => this.#pos(index, p);
    const view: ViewSelection = {
      cursor: pos(selection.cursor),
      ...(selection.range
        ? {
            range: {
              start: pos(selection.range.start),
              end: pos(selection.range.end),
            },
          }
        : {}),
    };
    return { node: this.#node?.id, view };
  }

  #pos(index: number, p: Pos): ViewPos {
    const side = this.#engines[index].side;
    const at = { line: p.lineNumber, column: p.column };
    if (side.side !== undefined) {
      return { ...at, [side.side]: p.lineNumber, side: side.side };
    }
    const merged = side.merged?.()[p.lineNumber - 1];
    if (merged === undefined) return at;
    return {
      ...at,
      ...(merged.old === undefined ? {} : { old: merged.old }),
      ...(merged.new === undefined ? {} : { new: merged.new }),
    };
  }

  #highlightHost(one: SideEngine): HighlightHost {
    return highlightHost(one.services, one.buffer, one.view);
  }

  #setNote(note: LineNote | undefined): void {
    if (
      note?.text === this.#lineNote?.text &&
      note?.error === this.#lineNote?.error
    )
      return;
    this.#lineNote = note;
    this.#changed();
  }

  /**
   * The engine's last word, when it is a new one, said as the Editor's
   * windows say theirs (`feedback.ts`): a key that cannot do anything (a
   * search that found nothing) says nothing; another error is a notice
   * in its words without Vim's code (a change in the read-only view);
   * anything else is an info notice (a search that went round).
   */
  #messageChanged(message: EngineMessage | undefined): void {
    if (message === this.#message) return;
    this.#message = message;
    if (message === undefined || message.text === "") return;
    if (!saysError(message)) {
      this.options.page.say({ summary: message.text, level: "info" });
      return;
    }
    if (feedbackOf(message.text, "keys").kind === "none") return;
    this.options.page.say({
      summary: plainText(message.text),
      level: "error",
    });
  }

  #lineChanged(line: CmdlineKind | undefined): void {
    if (line === this.#line) return;
    this.#line = line;
    this.#changed();
  }

  #changed(): void {
    this.#version += 1;
    this.#listeners.tell();
  }
}
