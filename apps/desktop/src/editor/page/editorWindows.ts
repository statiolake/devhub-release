/**
 * The Editor's windows as they are drawn (`docs/editor.md` "Buffers, windows,
 * tab pages", "The view: Monaco"): one Monaco editor with its engine per window
 * whose place the layout tree draws (its slot, `setSlot`), and the current one.
 *
 * While a command runs the engines on its call stack still use their editors: a
 * window left then is unmounted once it is done (`unmountLeft`).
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
import { bufferOf, type Session } from "../session/model";
import type { PageId } from "../../model/ids";
import { shownName } from "./frames";
import { addPathLine, writePathLine } from "./pathLine";
import { keepRestoredScroll, type WindowViews } from "./windowViews";
import type { EditorController } from "./controller";
import { hasNoArea, sameSize } from "../../model/geometry";
import { selectionTarget } from "../core/targets";
import type { TypedRange } from "../core/context";
import type { Cursor, VisualMode } from "../core/types";

export interface ShownBuffer {
  readonly windowId: PageId;
  readonly bufferId: BufferId;
}

/** A window with its editor and engine. */
export interface Mounted extends MadeEngine, ShownBuffer {
  readonly gen: number;
  /** Moved into its place's slot. */
  readonly frame: HTMLDivElement;
  readonly host: HTMLDivElement;
  readonly floats: HTMLElement;
  readonly editor: monaco.editor.IStandaloneCodeEditor;
  readonly view: MonacoView;
  readonly lines: EngineBuffer;
  readonly model: monaco.editor.ITextModel;
  readonly disposables: monaco.IDisposable[];
}

export const selectedIn = (
  { model }: Pick<Mounted, "model">,
  cursor: Cursor,
  mode: VisualMode,
): TypedRange =>
  selectionTarget(model, cursor, mode, model.getOptions().tabSize);

/** That buffer, and the text it has now. */
export function showsStill(
  m: Mounted,
  session: Session,
  texts: EditorController["texts"]["models"],
): boolean {
  return (
    session.windows.get(m.windowId)?.bufferId === m.bufferId &&
    texts.get(m.bufferId)?.gen === m.gen
  );
}

/** What a window's engine is made with, and what goes with it. */
export type EngineParts = MadeEngine & Pick<Mounted, "disposables">;

/** A window's editor, for the engine made on it. */
export type WindowEditor = Omit<Mounted, keyof EngineParts>;

export interface EditorWindowsTarget
  extends Pick<EditorController, "session" | "texts" | "keysElsewhere"> {
  readonly options: OptionStore;
  readonly running: boolean;
  /** `now` is the window once it is there. */
  engine(on: WindowEditor, now: () => Mounted | undefined): EngineParts;
  opened(m: Mounted): void;
  resized(): void;
}

export class EditorWindows {
  private readonly there = new Map<PageId, Mounted>();
  /** Left while a command ran. */
  private readonly left: Mounted[] = [];
  /** Each window's slot, while its place is drawn (`window/slots.ts`). */
  private readonly slots = new Map<PageId, HTMLElement>();
  private readonly slotSizes: ResizeObserver;
  /** The size a window's editor had when last drawn at a place: a window off screen keeps it. */
  private lastSize = { width: 800, height: 600 };
  /** What each editor was last given (`applyOptions`). */
  private readonly optionsGiven = new WeakMap<Mounted, string>();
  /** Scrolls never animate then (`scrollanimation`). */
  private reducedMotion: boolean;
  private container: string | undefined;

  constructor(
    /**
     * Where the current window is held out of sight while its place is not
     * drawn.
     */
    private readonly holder: HTMLElement,
    private theme: EditorThemeWire,
    private readonly views: WindowViews,
    private readonly editor: EditorWindowsTarget,
  ) {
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

  get mounted(): ReadonlyMap<PageId, Mounted> {
    return this.there;
  }

  get current(): Mounted | undefined {
    const { current } = this.editor.session;
    return current === undefined ? undefined : this.there.get(current);
  }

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

  /** False when it was called so already. */
  nameContainer(name: string | undefined): boolean {
    if (name === this.container) return false;
    this.container = name;
    for (const m of this.there.values()) this.writePath(m.windowId, m.frame);
    return true;
  }

  drawn(windowId: PageId): boolean {
    return this.slots.has(windowId);
  }

  /** Whether its place is drawn where it can be seen: a Workspace behind keeps its places, unseen. */
  visible(windowId: PageId): boolean {
    const slot = this.slots.get(windowId);
    return slot === undefined || isSeen(slot);
  }

  /** False when that is so already. */
  setSlot(windowId: PageId, element: HTMLElement | undefined): boolean {
    const old = this.slots.get(windowId);
    if (old === element) return false;
    if (old !== undefined) this.slotSizes.unobserve(old);
    if (element === undefined) this.slots.delete(windowId);
    else {
      this.slots.set(windowId, element);
      this.slotSizes.observe(element);
    }
    return true;
  }

  reconcile(closed: ReadonlySet<PageId>): void {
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
        this.there.delete(m.windowId);
        this.left.push(m);
      } else {
        this.unmount(m);
      }
    }
    for (const id of wanted) {
      if (!this.there.has(id)) this.mount(id);
    }
  }

  unmountLeft(): void {
    for (const m of this.left.splice(0)) this.unmount(m);
  }

  private mount(windowId: PageId): void {
    const win = this.editor.session.windows.get(windowId);
    if (!win) throw new Error(`editor page: no window ${String(windowId)}`);
    const loaded = this.editor.texts.models.get(win.bufferId);
    if (!loaded) {
      throw new Error(
        `editor page: window ${String(windowId)} shows buffer ${String(win.bufferId)}, which is not loaded`,
      );
    }
    const doc = this.holder.ownerDocument;
    const frame = doc.createElement("div");
    frame.className = "devhub-editor-frame devhub-editor-page";
    frame.dataset.window = String(windowId);
    // The keyboard placed on its place goes on to its editor
    // (`window/keyboard.ts`).
    frame.tabIndex = -1;
    frame.dataset["focusHome"] = "";
    addPathLine(frame);
    const host = doc.createElement("div");
    host.className = "devhub-editor-window";
    host.dataset.window = String(windowId);
    frame.append(host);
    // Laid out before it is created: the engine shows its cursors and
    // reveals the primary as it starts, and an editor of 0x0 renders none
    // of it until something else changes (a new window had no caret).
    const size = this.placeFrame(windowId, frame);
    const floats = editorFloats();
    floats.dataset.window = String(windowId);
    const editor = monaco.editor.create(host, {
      ...editorOptions(loaded.model),
      fixedOverflowWidgets: true,
      overflowWidgetsDomNode: floats,
      dimension: size,
      model: loaded.model,
      theme: THEME_NAME,
      ...fontOptions(this.theme.font),
    });
    const restored = this.views.take(windowId, loaded, editor);
    const on: WindowEditor = {
      windowId,
      bufferId: win.bufferId,
      gen: loaded.gen,
      frame,
      host,
      floats,
      editor,
      view: new MonacoView(editor),
      lines: new EngineBuffer(win.bufferId, loaded.model),
      model: loaded.model,
    };
    const made: { m?: Mounted } = {};
    const m: Mounted = { ...on, ...this.editor.engine(on, () => made.m) };
    made.m = m;
    if (restored !== undefined)
      m.disposables.push(keepRestoredScroll(editor, restored));
    this.applyOptions(m);
    this.there.set(windowId, m);
    this.editor.opened(m);
    this.syncActive();
  }

  private unmount(m: Mounted): void {
    // A command of its waiting for an answer ends unanswered.
    m.engine.abandon();
    // One left mid-command (`left`) has its window's new editor in its place.
    if (this.there.get(m.windowId) === m) this.there.delete(m.windowId);
    for (const one of m.disposables) one.dispose();
    m.lines.dispose();
    m.editor.dispose();
    m.floats.remove();
    m.frame.remove();
  }

  /**
   * The current window draws the filled caret, while its pane has the keys
   * (`hasKeys`, the answer a terminal's cursor reads too); the others draw it
   * hollow.
   */
  syncActive(): void {
    const { current } = this.editor.session;
    const elsewhere = this.editor.keysElsewhere();
    for (const m of this.there.values()) {
      m.view.showKeys(!elsewhere && m.windowId === current && hasKeys(m.frame));
    }
  }

  private applyOptions(m: Mounted): void {
    const get = (name: EditorSettingKey) =>
      this.editor.options.get(name, m.lines, m.windowId);
    const options = windowOptions(get, this.reducedMotion);
    const marks = invisibleMode(get);
    const key = JSON.stringify([options, marks]);
    if (this.optionsGiven.get(m) === key) return;
    this.optionsGiven.set(m, key);
    m.editor.updateOptions(options);
    m.view.setInvisibles(marks);
  }

  applyEveryOptions(): void {
    for (const m of this.there.values()) this.applyOptions(m);
  }

  layout(): void {
    for (const m of this.there.values()) {
      const size = this.placeFrame(m.windowId, m.frame);
      if (!sameSize(m.editor.getLayoutInfo(), size)) m.editor.layout(size);
    }
  }

  /**
   * Window `window`'s frame into its place's slot (else the hidden holder), and
   * the size its editor takes there: the slot's less the path line.
   */
  private placeFrame(windowId: PageId, frame: HTMLElement): Size {
    const slot = this.slots.get(windowId);
    const parent = slot ?? this.holder;
    if (frame.parentElement !== parent) parent.append(frame);
    frame.toggleAttribute(
      "data-current",
      this.editor.session.current === windowId,
    );
    this.writePath(windowId, frame);
    if (slot === undefined) return this.lastSize;
    const host = frame.querySelector(":scope > .devhub-editor-window");
    const size = {
      width: host?.clientWidth ?? 0,
      height: host?.clientHeight ?? 0,
    };
    if (!hasNoArea(size)) this.lastSize = size;
    return size;
  }

  private writePath(windowId: PageId, frame: HTMLElement): void {
    const s = this.editor.session;
    const win = s.windows.get(windowId);
    if (win === undefined) return;
    writePathLine(
      frame,
      shownName(s, bufferOf(s, win.bufferId), this.container),
    );
  }
}
