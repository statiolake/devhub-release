/**
 * The keys of a drawn `codeView` or `diffView` (`docs/editor-extensions.md`
 * "Code in a page"): the Editor's engine in its read-only view mode
 * (`core/view/mode.ts`) over the view's Monaco, one engine per side.
 *
 * - The page routes every key of a focused view here (`PageEffect` `view`)
 *   but `<Tab>`, `<S-Tab>` and `<D-c>`. In an Editor, `CTRL-W` and `:`
 *   typed with nothing pending are the Editor's (`isEditorKey`).
 * - The node's `actions` bind by `checkViewActions`; one taken comes back as
 *   `onAction(name, { node, view })`, the cursor and the visual range in the
 *   view's lines: an inline diff's with both numbers (`MergedLine`), a side
 *   by side diff's with its side and that side's number.
 * - A diff's composer is entered by `i`, `a`, `I` or `A` (changing keys,
 *   free in a view) unless the node's own action takes the key.
 * - Side by side, `CTRL-W h`/`CTRL-W l` (and `<C-h>`/`<C-l>`, `<Left>`/`<Right>`
 *   after it) move the keys between the sides, where `CTRL-W` is the page's
 *   (the right area).
 * - `/` and `?` wait for a line: `line` says so, and the view draws the
 *   one command line (`CommandLine.tsx`) under it, this engine its target
 *   (`lineContext`): what it finds is shown as it is typed, as in the
 *   Editor's windows (`lineSearch.ts`).
 * - A click or drag moves the engine's cursor or makes its visual selection
 *   (`listenMouse`), the first cursor alone, and gives the view the page's
 *   keys (`ExtensionPage.clickView`).
 */

import type {
  ActionItem,
  CodeViewNode,
  DiffViewNode,
  ViewPos,
  ViewSelection as WireSelection,
} from "../../../../../../packages/extension-api/devhub";
import { builtinRegistry } from "../../core/builtins";
import {
  cmdlineEnv,
  createEngine,
  EditorHub,
  StateStore,
  type Services,
} from "../../core/execute";
import { endIncsearch, type HighlightHost } from "../../core/actions/highlight";
import type { CmdlineKind } from "../../core/cmdline";
import type { LineContext, LineTarget } from "../CommandLine";
import type { LineNote } from "../controller";
import { previewLineSearch } from "../lineSearch";
import { personKeymap } from "../personKeymap";
import type { Engine, Message } from "../../core/engine";
import type { LineKind } from "../../core/parser";
import type { ContentChange, Disposable } from "../../core/buffer";
import type { Pos } from "../../core/types";
import {
  checkViewActions,
  viewPort,
  viewRegistry,
  type ViewAction,
  type ViewSelection,
} from "../../core/view/mode";
import { MonacoBuffer } from "../../monaco/buffer";
import type { monaco } from "../../monaco/load";
import { listenMouse } from "../../monaco/mouse";
import { MonacoView } from "../../monaco/view";
import type { MergedLine } from "../../../model/lineDiff";
import { isEditorKey, type Choice, type PageKey } from "./model";
import type { ExtensionPage, PageView } from "./surface";

/** The action name a composer key carries: no part's name has a NUL. */
const COMPOSE = "\u0000compose";
const COMPOSE_KEYS = ["i", "a", "I", "A"];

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
  /** The selection's text as drawn (`<D-c>`). */
  readonly selectedText: () => string;
  /** A diff's composer takes the keys. */
  readonly compose?: () => void;
}

/** Buffer ids of views: below the session's, which start at 1. */
let views = 0;

class ViewBuffer extends MonacoBuffer {
  private readonly listeners: Disposable[] = [];

  override onDidChangeContent(
    listener: (change: ContentChange) => void,
  ): Disposable {
    const subscription = super.onDidChangeContent(listener);
    this.listeners.push(subscription);
    return subscription;
  }

  dispose(): void {
    for (const one of this.listeners.splice(0)) one.dispose();
  }
}

interface SideEngine {
  readonly side: ViewSide;
  readonly buffer: ViewBuffer;
  readonly view: MonacoView;
  engine: Engine;
  readonly services: Services;
  mouse: monaco.IDisposable;
  /** The model's version the cursor was last known in. */
  version: number;
}

export class ViewKeys implements PageView {
  #node: CodeViewNode | DiffViewNode | undefined;
  #actions: readonly ViewAction[] = [];
  #engines: SideEngine[] = [];
  #focused = 0;
  #ctrlW = false;
  #line: LineKind | undefined;
  #version = 0;
  #message: Message | undefined;
  /** What the search line finds so far (`3/17`), at its end. */
  #lineNote: LineNote | undefined;
  /** Where the view was when the line opened: `<Esc>` scrolls back there. */
  #lineScroll: { readonly top: number; readonly left: number } | undefined;
  readonly #listeners = new Set<() => void>();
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
    const registry = viewRegistry(builtinRegistry(), actions);
    const old = this.#engines;
    this.#engines = this.options.sides.map((side, index) => {
      const before = old[index];
      before?.mouse.dispose();
      before?.buffer.dispose();
      const model = side.editor.getModel();
      if (model === null) throw new Error("view keys: the editor has no model");
      views -= 1;
      const buffer = new ViewBuffer(views, model);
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
      });
      const moved = listenMouse(side.editor, buffer, (places) => {
        const primary = places.cursors[places.primary];
        this.#focused = index;
        engine.handleViewCursors({ cursors: [primary], primary: 0 });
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
  }

  // ---- PageView ----------------------------------------------------------------

  selectedText(): string {
    return this.options.selectedText();
  }

  key(key: PageKey): "done" | "beep" | "editor" {
    const one = this.#engines[this.#focused] as SideEngine | undefined;
    if (one === undefined) return "beep";
    const engine = one.engine;
    const idle =
      !engine.pending && engine.awaitedLine === undefined && !this.#ctrlW;
    if (idle && isEditorKey(this.options.page.state.placement, key))
      return "editor";
    if (this.#ctrlW) {
      this.#ctrlW = false;
      const to = ["h", "<C-h>", "<Left>"].includes(key)
        ? 0
        : ["l", "<C-l>", "<Right>"].includes(key)
          ? 1
          : undefined;
      if (to === undefined) return "beep";
      this.#focus(to);
      return "done";
    }
    if (idle && key === "<C-w>" && this.#engines.length === 2) {
      this.#ctrlW = true;
      return "done";
    }
    engine.handleKey(key);
    this.#lineChanged(engine.awaitedLine);
    this.#messageChanged(engine.message);
    // A command part typed (`m`, `"a`) has not failed, whatever the last did.
    if (engine.pending || engine.awaitedLine !== undefined) return "done";
    return engine.lastFailed ? "beep" : "done";
  }

  // ---- the search line ---------------------------------------------------------------

  /** The line the focused engine waits for (`/`, `?`), or none. */
  get line(): LineKind | undefined {
    return this.#line;
  }

  /** The engine's last word (`E21: …`, a search not found): said under the view. */
  get message(): Message | undefined {
    return this.#message;
  }

  /** Changes when `line`, `message` or the refused actions do (`useSyncExternalStore`). */
  get version(): number {
    return this.#version;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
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
        this.#lineScroll = undefined;
        this.#setNote(undefined);
        one.engine.handleLine(text);
        this.#lineChanged(one.engine.awaitedLine);
        this.#messageChanged(one.engine.message);
      },
      cancelLine: () => {
        endIncsearch(this.#highlightHost(one));
        const scroll = this.#lineScroll;
        if (scroll !== undefined) {
          one.side.editor.setScrollPosition({
            scrollTop: scroll.top,
            scrollLeft: scroll.left,
          });
        }
        this.#lineScroll = undefined;
        this.#setNote(undefined);
        one.engine.cancelLine();
        this.#lineChanged(one.engine.awaitedLine);
      },
      lineOpen: () => one.engine.awaitedLine !== undefined,
      // A view gives no line its keys back: the keys going anywhere close it.
      keepsLineAt: () => false,
      // A view's keys go to the view: none comes to it while its line is open.
      lineOpened: () => {
        this.#lineScroll = {
          top: one.view.geometry.targetScrollTop(),
          left: one.side.editor.getScrollLeft(),
        };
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
    const { registers, options } = one.services;
    return {
      target,
      entries: () => Promise.resolve([]),
      editorCommands: [],
      history: cmdlineEnv(one.services, one.buffer).history(kind),
      cancel: () => undefined,
      commands: this.options.page.commands,
      shared: {
        registers,
        options,
        state: new StateStore(),
        hub: new EditorHub(),
      },
    };
  }

  /** The node's actions as `g?` lists them, the refused with why. */
  choices(): Choice[] {
    const node = this.#node;
    if (node === undefined) return [];
    const check = checkViewActions(builtinRegistry(), this.#actions);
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
            ? `${action.key} (Vim の ${overrides.join(" ")} を上書き)`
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
    for (const { action, why } of check.refused) {
      if (action.name === COMPOSE) continue;
      out.push({
        label: label(action.name),
        detail: action.key,
        unavailable: why,
      });
    }
    out.push(
      { label: "移動", detail: "h j k l w b e gg G {n}G % <C-d> <C-u>" },
      { label: "検索", detail: "/ ? n N * #" },
      { label: "選択とヤンク", detail: "v V <C-v> y" },
      { label: "マークとジャンプ", detail: "m ' ` <C-o> <C-i>" },
    );
    if (
      this.#engines.length === 2 &&
      this.options.page.state.placement !== "editor"
    ) {
      out.push({ label: "反対側", detail: "<C-w>h <C-w>l" });
    }
    return out;
  }

  /** The node's actions refused on this view, as "`name` (`key`): why". */
  refused(): string[] {
    return checkViewActions(builtinRegistry(), this.#actions)
      .refused.filter((r) => r.action.name !== COMPOSE)
      .map((r) => `${r.action.name} (${r.action.key}): ${r.why}`);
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

  #focus(index: number): void {
    this.#focused = index;
    const one = this.#engines[index];
    one.side.editor.focus();
    one.view.showCursors(one.engine.cursors, one.engine.mode);
  }

  #clamp(one: SideEngine): void {
    const version = one.buffer.getVersionId();
    if (version === one.version) return;
    one.version = version;
    const c = one.engine.cursors.cursors[one.engine.cursors.primary];
    const lines = one.buffer.getLineCount();
    const inside = (p: Pos): Pos => {
      const lineNumber = Math.min(p.lineNumber, lines);
      return {
        lineNumber,
        column: Math.min(p.column, one.buffer.getLineMaxColumn(lineNumber)),
      };
    };
    const head = inside(c.head);
    one.engine.handleViewCursors({
      cursors: [{ head, anchor: head }],
      primary: 0,
    });
  }

  #selection(): ViewSelection {
    const one = this.#engines[this.#focused];
    const c = one.engine.cursors.cursors[one.engine.cursors.primary];
    return { cursor: c.head };
  }

  #taken(index: number, name: string, selection: ViewSelection): void {
    if (name === COMPOSE) {
      this.options.compose?.();
      return;
    }
    this.options.page.act(name, this.#item(index, selection));
  }

  #help(): void {
    this.options.page.viewHelp(this.choices());
  }

  #item(index: number, selection: ViewSelection): ActionItem {
    const pos = (p: Pos) => this.#pos(index, p);
    const view: WireSelection = {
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
    const { options, state } = one.services;
    return {
      buffer: one.buffer,
      view: one.view,
      option: (ref) => options.get(ref.name, one.buffer) as never,
      get: (ref) => state.get(ref, one.buffer.id),
      set: (ref, value) => {
        state.set(ref, one.buffer.id, value);
      },
    };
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

  #messageChanged(message: Message | undefined): void {
    if (message === this.#message) return;
    this.#message = message;
    this.#changed();
  }

  #lineChanged(line: LineKind | undefined): void {
    if (line === this.#line) return;
    this.#line = line;
    this.#changed();
  }

  #changed(): void {
    this.#version += 1;
    for (const listener of [...this.#listeners]) listener();
  }
}
