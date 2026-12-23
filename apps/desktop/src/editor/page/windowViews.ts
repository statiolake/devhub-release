/**
 * Where a window is scrolled while it has no editor (`docs/editor.md`
 * "Buffers, windows, tab pages", "Pages kept"): its Monaco view state, kept
 * from when its place is no longer drawn until it is again, copied to a
 * window split from it, and handed to the page that replaces this one.
 */

import type { EditorStartWire, EditorViewWire } from "../../ipc/editor";
import { monaco } from "../monaco/load";
import type { BufferNumber, WindowId } from "../session/model";
import type { Mounted } from "./editorWindows";
import type { Loaded } from "./loaded";

/** A window's view state, of the buffer and the model it was on. */
interface KeptView {
  readonly buffer: BufferNumber;
  readonly gen: number;
  readonly state: monaco.editor.ICodeEditorViewState | null;
}

export class WindowViews {
  private readonly kept = new Map<WindowId, KeptView>();
  /**
   * Each window's view as the page this one replaces went (`start.views`):
   * taken by the window when it first mounts on the same buffer.
   */
  private readonly restored = new Map<
    WindowId,
    { readonly buffer: BufferNumber; readonly state: unknown }
  >();

  constructor(before: EditorStartWire["views"]) {
    for (const view of before ?? []) this.restored.set(view.window, view);
  }

  /** `m`'s editor goes: its window's view is kept. */
  keep(m: Mounted): void {
    this.kept.set(m.window, viewOf(m));
  }

  /** `window` was split from `from` (`shown`: its editor, while it has one): it starts with its view. */
  copy(from: WindowId, window: WindowId, shown: Mounted | undefined): void {
    const view = shown ? viewOf(shown) : this.kept.get(from);
    if (view) this.kept.set(window, view);
  }

  /** `window` is gone. */
  closed(window: WindowId): void {
    this.kept.delete(window);
  }

  /** `buffer` is gone. */
  wiped(buffer: BufferNumber): void {
    for (const [window, kept] of this.kept)
      if (kept.buffer === buffer) this.kept.delete(window);
  }

  /**
   * `window`'s view to the editor made for it on `loaded`; the state, when
   * it is of the page this one replaced (`keepRestoredScroll`).
   */
  take(
    window: WindowId,
    loaded: Loaded,
    editor: monaco.editor.IStandaloneCodeEditor,
  ): monaco.editor.ICodeEditorViewState | undefined {
    const kept = this.kept.get(window);
    const restored = this.restored.get(window);
    this.kept.delete(window);
    this.restored.delete(window);
    if (kept && kept.buffer === loaded.number && kept.gen === loaded.gen) {
      editor.restoreViewState(kept.state);
      return undefined;
    }
    if (restored?.buffer !== loaded.number) return undefined;
    const state = restored.state as monaco.editor.ICodeEditorViewState;
    editor.restoreViewState(state);
    return state;
  }

  /**
   * Each window's view (scroll, and the cursor the session also has), for
   * the page that replaces this one: the shown windows', the hidden ones
   * kept, and those not mounted since this page was made.
   */
  all(mounted: ReadonlyMap<WindowId, Mounted>): EditorViewWire[] {
    const views = new Map<WindowId, EditorViewWire>();
    for (const [window, restored] of this.restored)
      views.set(window, { window, ...restored });
    for (const [window, kept] of this.kept)
      if (kept.state !== null)
        views.set(window, { window, buffer: kept.buffer, state: kept.state });
    for (const [window, m] of mounted) {
      const state = viewStateNow(m.editor);
      if (state !== null)
        views.set(window, { window, buffer: m.buffer, state });
    }
    return [...views.values()];
  }
}

const viewOf = (m: Mounted): KeptView => ({
  buffer: m.buffer,
  gen: m.gen,
  state: m.editor.saveViewState(),
});

/**
 * A window's view state as it is drawn now. Monaco's `saveViewState` takes
 * the scroll from where a smooth scroll is headed, which the engine's own
 * scrolling (scrolloff, its animation) can leave behind: the first line
 * drawn and how far it is scrolled past are read from the scroll now.
 */
function viewStateNow(
  editor: monaco.editor.IStandaloneCodeEditor,
): monaco.editor.ICodeEditorViewState | null {
  const state = editor.saveViewState();
  const first = editor.getVisibleRanges()[0]?.startLineNumber;
  if (state === null || first === undefined) return state;
  return {
    ...state,
    viewState: {
      ...state.viewState,
      firstPosition: { lineNumber: first, column: 1 },
      firstPositionDeltaTop:
        editor.getTopForLineNumber(first) - editor.getScrollTop(),
    },
  };
}

/**
 * A view restored from the page this one replaced is in lines (its first
 * line and how far past it), but Monaco keeps the scroll in pixels, and a
 * window is made before its lines have their height (the fonts measured,
 * the theme's size): each time the content's height changes, the same
 * lines are put back at the top, until the window is scrolled otherwise.
 */
export function keepRestoredScroll(
  editor: monaco.editor.IStandaloneCodeEditor,
  state: monaco.editor.ICodeEditorViewState,
): monaco.IDisposable {
  const { firstPosition, firstPositionDeltaTop } = state.viewState;
  let expected = editor.getScrollTop();
  const anchor = editor.onDidContentSizeChange((event) => {
    if (!event.contentHeightChanged) return;
    editor.setScrollTop(
      editor.getTopForLineNumber(firstPosition.lineNumber) -
        firstPositionDeltaTop,
      monaco.editor.ScrollType.Immediate,
    );
    expected = editor.getScrollTop();
  });
  // A scroll not of the content's height changing: the window's own.
  const scrolled = editor.onDidScrollChange((event) => {
    if (event.scrollHeightChanged || event.scrollTop === expected) return;
    anchor.dispose();
    scrolled.dispose();
  });
  return {
    dispose: () => {
      anchor.dispose();
      scrolled.dispose();
    },
  };
}
