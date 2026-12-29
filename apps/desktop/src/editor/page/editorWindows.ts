/**
 * The Editor's windows as they are drawn (`docs/editor.md` "Buffers,
 * windows, tab pages", "The view: Monaco"): one Monaco editor with its
 * engine per window whose place the layout tree draws (its slot, `setSlot`),
 * and the current one.
 *
 * - **An engine exists while its window's editor does.** A place no longer
 *   drawn (its tab left) keeps its window's view state (`windowViews.ts`)
 *   and disposes its editor and engine; drawn again, they are made again
 *   from the session's cursors.
 * - **A window gets a new engine** when the buffer it shows changes, and
 *   when its buffer is unloaded and loaded again in one step (a new text
 *   model under the same number: `Loaded.gen`).
 * - **While a command runs** the engines on its call stack still use their
 *   editors: a window left then is unmounted once it is done
 *   (`unmountLeft`).
 *
 * How an engine is wired to the page is the controller's (`engine`).
 */

import type { BufferId } from "../core/types";
import { isSeen } from "../../shell/window/focusAt";
import type { Size } from "../../model/geometry";
import type { MonospaceFont } from "../../model/fontFamily";
import { invisibleMode } from "../monaco/invisibles";
import type { EditorSettingKey } from "../../model/editorSettings";
import type { EditorThemeWire } from "../../ipc/editor";
import { hasKeys } from "../../shell/window/paneKeys";
import { REDUCED_MOTION } from "../../shell/reducedMotion";
import type { MadeEngine } from "../core/createEngine";
import type { OptionStore } from "../core/optionStore";
import { EngineBuffer } from "../monaco/buffer";
import { editorFloats, monaco } from "../monaco/load";
import { editorOptions, fontOptions, windowOptions } from "../monaco/options";
import { THEME_NAME } from "../monaco/theme";
import { MonacoView } from "../monaco/view";
import { bufferOf, type Session, type WindowId } from "../session/model";
import { shownName } from "./frames";
import { addPathLine, writePathLine } from "./pathLine";
import { keepRestoredScroll, type WindowViews } from "./windowViews";
import type { EditorController } from "./controller";
import { hasNoArea, sameSize } from "../../model/geometry";

/** A window, and the buffer it shows. */
export interface ShownBuffer {
  readonly window: WindowId;
  readonly buffer: BufferId;
}

/** A window with its editor and engine: its place drawn, or current (`reconcile`). */
export interface Mounted extends MadeEngine, ShownBuffer {
  readonly gen: number;
  /** The window as drawn: its editor's host, moved into its place's slot. */
  readonly frame: HTMLDivElement;
  readonly host: HTMLDivElement;
  /** Where its menus are drawn (`editorFloats`). */
  readonly floats: HTMLElement;
  readonly editor: monaco.editor.IStandaloneCodeEditor;
  readonly view: MonacoView;
  readonly lines: EngineBuffer;
  readonly model: monaco.editor.ITextModel;
  readonly disposables: monaco.IDisposable[];
}

/** Whether `m` shows what its window shows in `session`: that buffer, and the text it has now (`Loaded.gen`). */
export function showsStill(
  m: Mounted,
  session: Session,
  texts: EditorController["texts"]["models"],
): boolean {
  return (
    session.windows.get(m.window)?.buffer === m.buffer &&
    texts.get(m.buffer)?.gen === m.gen
  );
}

/** What a window's engine is made with, and what goes with it. */
export type EngineParts = MadeEngine & Pick<Mounted, "disposables">;

/** A window's editor, for the engine made on it. */
export type WindowEditor = Omit<Mounted, keyof EngineParts>;

/** What the windows need of the controller (`EditorController.windowsTarget`). */
export interface EditorWindowsTarget
  extends Pick<EditorController, "session" | "texts" | "keysElsewhere"> {
  readonly options: OptionStore;
  /** A command is running: the engines on the call stack still use their editors. */
  readonly running: boolean;
  /** The engine of `on`'s window; `now` is the window once it is there. */
  engine(on: WindowEditor, now: () => Mounted | undefined): EngineParts;
  /** `m` is there now. */
  opened(m: Mounted): void;
  /** A slot's size changed: the windows are laid out again. */
  resized(): void;
}

export class EditorWindows {
  private readonly there = new Map<WindowId, Mounted>();
  /** Left while a command ran: unmounted once it is done. */
  private readonly left: Mounted[] = [];
  /** Each window's slot, while its place is drawn (`window/slots.ts`). */
  private readonly slots = new Map<WindowId, HTMLElement>();
  /** A slot resized: its window's editor laid out again. */
  private readonly slotSizes: ResizeObserver;
  /** The size a window's editor had when last drawn at a place: a window off screen keeps it. */
  private lastSize = { width: 800, height: 600 };
  /** What each editor was last given of its window's options (`applyOptions`). */
  private readonly optionsGiven = new WeakMap<Mounted, string>();
  /** The OS asks for reduced motion: scrolls never animate (`scrollanimation`). */
  private reducedMotion: boolean;
  /** The attached container's name, for a container file's breadcrumb and status (`api:`). */
  private container: string | undefined;

  constructor(
    /** Where a window whose place is not on screen is held out of sight. */
    private readonly holder: HTMLElement,
    private theme: EditorThemeWire,
    private readonly views: WindowViews,
    private readonly editor: EditorWindowsTarget,
  ) {
    // The OS's reduce-motion: no scroll animates while it is on
    // (`applyOptions`), followed as it changes.
    const motion =
      holder.ownerDocument.defaultView?.matchMedia?.(REDUCED_MOTION);
    this.reducedMotion = motion?.matches ?? false;
    motion?.addEventListener("change", (e) => {
      this.reducedMotion = e.matches;
      this.applyEveryOptions();
    });
    this.slotSizes = new ResizeObserver(() => {
      this.layout();
      this.editor.resized();
    });
  }

  /** The windows that have an editor now. */
  get mounted(): ReadonlyMap<WindowId, Mounted> {
    return this.there;
  }

  /** The current window's editor, if it has one now. */
  get current(): Mounted | undefined {
    const { current } = this.editor.session;
    return current === undefined ? undefined : this.there.get(current);
  }

  /** A window that shows `model`, if one does. */
  showing(model: monaco.editor.ITextModel): Mounted | undefined {
    for (const m of this.there.values()) if (m.model === model) return m;
    return undefined;
  }

  /** The window whose engine waits for the shell or a result: input is its, page-wide. */
  waiting(): Mounted | undefined {
    for (const m of this.there.values()) if (m.engine.waiting) return m;
    return undefined;
  }

  /** The window whose engine asks a question (`:s///c`): it has the keys, page-wide. */
  asking(): Mounted | undefined {
    for (const m of this.there.values())
      if (m.engine.question !== undefined) return m;
    return undefined;
  }

  /** The editor font the windows are drawn in. */
  get font(): MonospaceFont {
    return this.theme.font;
  }

  setTheme(theme: EditorThemeWire): void {
    this.theme = theme;
    for (const m of this.there.values())
      m.editor.updateOptions(fontOptions(theme.font));
  }

  get containerName(): string | undefined {
    return this.container;
  }

  /** The attached container is called `name` now; false when it was. */
  nameContainer(name: string | undefined): boolean {
    if (name === this.container) return false;
    this.container = name;
    for (const m of this.there.values()) this.writePath(m.window, m.frame);
    return true;
  }

  /** Whether `window` is drawn in its place. */
  drawn(window: WindowId): boolean {
    return this.slots.has(window);
  }

  /** Whether its place is drawn where it can be seen: a Workspace behind keeps its places, unseen. */
  visible(window: WindowId): boolean {
    const slot = this.slots.get(window);
    return slot === undefined || isSeen(slot);
  }

  /** Window `window`'s place was drawn (its slot) or went (undefined); false when that is so already. */
  setSlot(window: WindowId, element: HTMLElement | undefined): boolean {
    const old = this.slots.get(window);
    if (old === element) return false;
    if (old !== undefined) this.slotSizes.unobserve(old);
    if (element === undefined) this.slots.delete(window);
    else {
      this.slots.set(window, element);
      this.slotSizes.observe(element);
    }
    return true;
  }

  /** Make the editors match the session and the places drawn; `closed`: the windows that are gone. */
  reconcile(closed: ReadonlySet<WindowId>): void {
    const s = this.editor.session;
    // The windows whose places are drawn, and the current one wherever it
    // is: its engine takes the keys a command line or a notice sends.
    const wanted = [...s.windows.keys()].filter(
      (id) => this.slots.has(id) || id === s.current,
    );
    for (const [id, m] of [...this.there]) {
      const same = showsStill(m, s, this.editor.texts.models);
      if (same && wanted.includes(id)) continue;
      if (same && !closed.has(id)) this.views.keep(m);
      if (this.editor.running) {
        this.there.delete(m.window);
        this.left.push(m);
      } else {
        this.unmount(m);
      }
    }
    for (const id of wanted) {
      if (!this.there.has(id)) this.mount(id);
    }
  }

  /** The command is done: the windows left while it ran go. */
  unmountLeft(): void {
    for (const m of this.left.splice(0)) this.unmount(m);
  }

  private mount(window: WindowId): void {
    const win = this.editor.session.windows.get(window);
    if (!win) throw new Error(`editor page: no window ${String(window)}`);
    const loaded = this.editor.texts.models.get(win.buffer);
    if (!loaded) {
      throw new Error(
        `editor page: window ${String(window)} shows buffer ${String(win.buffer)}, which is not loaded`,
      );
    }
    const doc = this.holder.ownerDocument;
    const frame = doc.createElement("div");
    frame.className = "devhub-editor-frame devhub-editor-page";
    frame.dataset.window = String(window);
    // The keyboard placed on its place goes on to its editor
    // (`window/keyboard.ts`).
    frame.tabIndex = -1;
    frame.dataset["focusHome"] = "";
    addPathLine(frame);
    const host = doc.createElement("div");
    host.className = "devhub-editor-window";
    host.dataset.window = String(window);
    frame.append(host);
    // Laid out before it is created: the engine shows its cursors and
    // reveals the primary as it starts, and an editor of 0x0 renders none
    // of it until something else changes (a new window had no caret).
    const size = this.placeFrame(window, frame);
    const floats = editorFloats();
    floats.dataset.window = String(window);
    const editor = monaco.editor.create(host, {
      ...editorOptions(loaded.model),
      fixedOverflowWidgets: true,
      overflowWidgetsDomNode: floats,
      dimension: size,
      model: loaded.model,
      theme: THEME_NAME,
      ...fontOptions(this.theme.font),
    });
    const restored = this.views.take(window, loaded, editor);
    const on: WindowEditor = {
      window,
      buffer: win.buffer,
      gen: loaded.gen,
      frame,
      host,
      floats,
      editor,
      view: new MonacoView(editor),
      lines: new EngineBuffer(win.buffer, loaded.model),
      model: loaded.model,
    };
    const made: { m?: Mounted } = {};
    const m: Mounted = { ...on, ...this.editor.engine(on, () => made.m) };
    made.m = m;
    if (restored !== undefined)
      m.disposables.push(keepRestoredScroll(editor, restored));
    this.applyOptions(m);
    this.there.set(window, m);
    this.editor.opened(m);
    this.syncActive();
  }

  private unmount(m: Mounted): void {
    // A command of its waiting for an answer ends unanswered.
    m.engine.abandon();
    // One left mid-command (`left`) has its window's new editor in its place.
    if (this.there.get(m.window) === m) this.there.delete(m.window);
    for (const one of m.disposables) one.dispose();
    m.lines.dispose();
    m.editor.dispose();
    m.floats.remove();
    m.frame.remove();
  }

  /**
   * Which window draws the filled caret: the current one, while its pane
   * has the keys (`hasKeys`, the answer a terminal's cursor reads too: not
   * while the file tree, a picker, a command line or another pane has
   * them). The others draw it hollow (`MonacoView.showKeys`).
   */
  syncActive(): void {
    const { current } = this.editor.session;
    const elsewhere = this.editor.keysElsewhere();
    for (const m of this.there.values()) {
      m.view.showKeys(!elsewhere && m.window === current && hasKeys(m.frame));
    }
  }

  /** The window's options (`core/options/window.ts`) to its editor, when they changed. */
  private applyOptions(m: Mounted): void {
    const get = (name: EditorSettingKey) =>
      this.editor.options.get(name, m.lines, m.window);
    const options = windowOptions(get, this.reducedMotion);
    const marks = invisibleMode(get);
    const key = JSON.stringify([options, marks]);
    if (this.optionsGiven.get(m) === key) return;
    this.optionsGiven.set(m, key);
    m.editor.updateOptions(options);
    m.view.setInvisibles(marks);
  }

  /** `applyOptions` for every window: what the options say may have changed for any. */
  applyEveryOptions(): void {
    for (const m of this.there.values()) this.applyOptions(m);
  }

  /** Each window's frame in its place, and its editor as large as its room there. */
  layout(): void {
    for (const m of this.there.values()) {
      const size = this.placeFrame(m.window, m.frame);
      if (!sameSize(m.editor.getLayoutInfo(), size)) m.editor.layout(size);
    }
  }

  /**
   * Window `window`'s frame into its place's slot (else the page's hidden
   * holder: a current window off screen still runs its engine), and the
   * size its editor takes there: the slot's, less the status line.
   */
  private placeFrame(window: WindowId, frame: HTMLElement): Size {
    const slot = this.slots.get(window);
    const parent = slot ?? this.holder;
    if (frame.parentElement !== parent) parent.append(frame);
    frame.toggleAttribute(
      "data-current",
      this.editor.session.current === window,
    );
    this.writePath(window, frame);
    if (slot === undefined) return this.lastSize;
    // The editor's room is its host's: the slot less the path line.
    const host = frame.querySelector(":scope > .devhub-editor-window");
    const size = {
      width: host?.clientWidth ?? 0,
      height: host?.clientHeight ?? 0,
    };
    if (!hasNoArea(size)) this.lastSize = size;
    return size;
  }

  /** What the window shows, in its path line. */
  private writePath(window: WindowId, frame: HTMLElement): void {
    const s = this.editor.session;
    const win = s.windows.get(window);
    if (win === undefined) return;
    writePathLine(frame, shownName(s, bufferOf(s, win.buffer), this.container));
  }
}
