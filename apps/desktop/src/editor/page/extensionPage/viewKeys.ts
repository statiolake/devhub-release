/**
 * The keys of a drawn `codeView` or `diffView`: the Editor's engine in its
 * read-only view mode, one per side (`docs/extensions.md` "A view's keys: the
 * view mode").
 */

import type { NodeViewProps } from "./surface";
import { firstHolding } from "../../../model/firstHolding";
import { sameJson } from "../../../model/jsonValue";
import { clampPos } from "../../core/cursors";
import { alone, primaryOf, oneCaret } from "../../core/types";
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
import {
  cmdlineEnv,
  createEngine,
  type MadeEngine,
} from "../../core/createEngine";
import { lineServicesOf } from "../../core/services";
import {
  activeSearchCount,
  endIncsearch,
  highlightHost,
  type HighlightHost,
} from "../../core/actions/highlight";
import type { CmdlineKind } from "../../core/cmdline";
import type { LineContext, LineNote } from "../CommandLine";
import { isUnsaid } from "../feedback";
import { firstSaid } from "../../../model/cutText";
import {
  previewLineSearch,
  scrollBack,
  searchLineContext,
} from "../lineSearch";
import { keysOf, personKeymap } from "../personKeymap";
import type { Engine } from "../../core/engine";
import { saysError, type EngineMessage, errorOf } from "../../core/engineCore";
import type { Key, Pos } from "../../core/types";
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
import { actionOf } from "./activation";
import type { DiffSide } from "./diffModel";
import type { Choice } from "./model";
import type { PageView, ViewStatus, KeyOutcome } from "./surface";
import { hasComposer } from "./model";

/** The action name a composer key carries: no part's name has a NUL. */
const COMPOSE = "\u0000compose";
const COMPOSE_KEYS = ["i", "a", "I", "A"];

/**
 * What `g?` says of the view mode's own keys: each command's first key, as it
 * is bound now.
 */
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

export interface ViewSide {
  readonly editor: monaco.editor.ICodeEditor;
  /** A side by side diff's side. */
  readonly side?: DiffSide;
  /** An inline diff's merged lines, as drawn now. */
  readonly merged?: () => readonly MergedLine[];
}

export interface ViewKeysOptions
  extends Pick<NodeViewProps<unknown>, "page" | "region"> {
  readonly sides: readonly ViewSide[];
  readonly selectedText: () => string;
  /** A diff's composer takes the keys. */
  readonly compose?: () => void;
}

interface SideEngine extends MadeEngine {
  readonly side: ViewSide;
  readonly buffer: EngineBuffer;
  readonly view: MonacoView;
  engine: Engine;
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
  #lineNote: LineNote | undefined;
  /** Puts the view back where it was when the line opened (`<Esc>`). */
  #scrollBack: (() => void) | undefined;
  readonly #listeners = new Listeners<() => void>();
  readonly #detach: () => void;

  constructor(private readonly options: ViewKeysOptions) {
    // Side by side, the new side has the keys first.
    this.#focused = options.sides.length - 1;
    this.#detach = options.page.attachView(options.region, this);
  }

  /** The node as drawn now. */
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
    if (hasComposer(node)) {
      for (const key of COMPOSE_KEYS) actions.push({ name: COMPOSE, key });
    }
    if (this.#engines.length > 0 && sameJson(actions, this.#actions)) return;
    this.#actions = actions;
    this.#changed();
    const registry = this.#registry();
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
        cursors: before && alone(primaryOf(before.engine.cursors)),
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
        this.#focused = index;
        this.#showKeys();
        engine.handleViewCursors(alone(primaryOf(places)));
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

  /** None before the node is drawn. */
  get #withKeys(): SideEngine | undefined {
    return this.#engines[this.#focused];
  }

  get #twoSided(): boolean {
    return this.#engines.length === 2;
  }

  key(key: Key): KeyOutcome {
    const one = this.#withKeys;
    if (one === undefined) return "beep";
    const engine = one.engine;
    // To what is drawn beside the cursor on the other side.
    if (!engine.inCommand && key === "<Tab>" && this.#twoSided) {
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

  does(f: (engine: Engine) => void): KeyOutcome {
    const one = this.#withKeys;
    if (one === undefined) return "beep";
    const { engine } = one;
    f(engine);
    this.#acted(engine);
    // A command part typed (`m`, `"a`) has not failed, whatever the last did.
    if (engine.inCommand) return "done";
    return engine.lastFailed ? "beep" : "done";
  }

  status(): ViewStatus | undefined {
    const one = this.#withKeys;
    if (one === undefined) return undefined;
    const { cursors } = one.engine;
    const { head } = primaryOf(cursors);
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

  get lineNote(): LineNote | undefined {
    return this.#lineNote;
  }

  /** `focus` gives the page its keys back. */
  lineContext(kind: CmdlineKind, focus: () => void): LineContext {
    const one = this.#withKeys;
    if (one === undefined) throw new Error("view keys: a line with no engine");
    /** What was shown while the line was typed is over. */
    const ended = (): void => {
      endIncsearch(this.#highlightHost(one));
      this.#scrollBack = undefined;
      this.#setNote(undefined);
    };
    const target: Parameters<typeof searchLineContext>[0] = {
      handleLine: (text) => {
        ended();
        one.engine.handleLine(text);
        this.#acted(one.engine);
      },
      cancelLine: () => {
        const back = this.#scrollBack;
        ended();
        back?.();
        one.engine.cancelLine();
        this.#acted(one.engine);
      },
      lineOpen: () => one.engine.awaitedLine !== undefined,
      // A view's keys go to the view: none comes to it while its line is open.
      lineOpened: () => {
        this.#scrollBack = scrollBack(one.side.editor, one.view);
        return () => undefined;
      },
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
            primaryOf(set).head,
          ),
        );
      },
      focus,
    };
    return searchLineContext(target, {
      history: cmdlineEnv(one.services, one.buffer).history(kind),
      commands: this.options.page.commands,
      shared: lineServicesOf(one.services),
    });
  }

  /** As `g?` lists them. */
  choices(): Choice[] {
    const node = this.#node;
    if (node === undefined) return [];
    const check = this.#checked();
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
        effect: actionOf(
          action.name,
          this.#item(this.#focused, this.#selection()),
        ),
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
    const registry = this.#registry();
    for (const [label, entries] of HELP) {
      const keys = entries.flatMap(
        ({ kind, id }) => keysOf(registry, kind, id)[0] ?? [],
      );
      if (keys.length > 0) out.push({ label, detail: keys.join(" ") });
    }
    if (this.#twoSided) {
      out.push({ label: "反対側", detail: "<Tab>" });
    }
    return out;
  }

  /** As "`name` (`key`): why". */
  refused(): string[] {
    return this.#checked()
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

  #registry() {
    return viewRegistry(builtinRegistry(hostPlatform()), this.#actions);
  }

  #checked() {
    return checkViewActions(builtinRegistry(hostPlatform()), this.#actions);
  }

  #acted(engine: Engine): void {
    this.options.page.viewMoved();
    this.#lineChanged(engine.awaitedLine);
    this.#messageChanged(engine.message);
  }

  /**
   * The sides are laid out line by line: the line beside is the one at the same
   * height.
   */
  #across(from: SideEngine, to: SideEngine): void {
    const { cursors } = from.engine;
    const { head } = primaryOf(cursors);
    const top = from.side.editor.getTopForLineNumber(head.lineNumber);
    // The line before the first one drawn lower.
    const lineNumber =
      firstHolding(
        2,
        to.buffer.getLineCount() + 1,
        (line) => to.side.editor.getTopForLineNumber(line) > top,
      ) - 1;
    to.engine.handleViewCursors(
      oneCaret(
        clampPos(to.buffer, { lineNumber, column: head.column }, "normal"),
      ),
    );
  }

  setKeys(has: boolean): void {
    this.#keys = has;
    this.#showKeys();
  }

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
    const c = primaryOf(one.engine.cursors);
    one.engine.handleViewCursors(
      oneCaret(clampPos(one.buffer, c.head, "normal")),
    );
  }

  #selection(): BufferSelection {
    const one = this.#engines[this.#focused];
    const c = primaryOf(one.engine.cursors);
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
   * As the Editor's windows say theirs (`feedback.ts`): a key that cannot do
   * anything (a search that found nothing) says nothing.
   */
  #messageChanged(message: EngineMessage | undefined): void {
    if (message === this.#message) return;
    this.#message = message;
    if (message === undefined || message.text === "") return;
    if (!saysError(message)) {
      this.options.page.say({ summary: message.text, level: "info" });
      return;
    }
    if (isUnsaid(errorOf(message))) return;
    this.options.page.say({
      summary: firstSaid(message.text),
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
