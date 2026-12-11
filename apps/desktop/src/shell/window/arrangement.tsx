/**
 * The window's arrangement, as the document lays itself out from it.
 *
 * Main says what the window holds (`WindowArrangementWire`: the model's
 * `LayoutState`, and which terminals, right areas and Editors are mounted);
 * the document knows its own size, and while a divider is dragged or the
 * compact Sidebar floats, what the pointer says (`LayoutPreview`). Every
 * rectangle is the same pure function of the three (`model/windowLayout.ts`),
 * so a drag moves every region it touches in the same frame, with no round
 * trip: main learns where the person let go, as an intent, and nothing else.
 */

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { OpenModal, WindowArrangementWire } from "../../ipc/contract";
import {
  sidebarOverlayHolds,
  windowRegions,
  type LayoutChild,
  type LayoutInput,
  type LayoutSize,
  type LayoutState,
} from "../../model/windowLayout";
import { clampSideShare } from "../../model/sideArea";
import { clampBoardShare, clampSplitRatio } from "../../ipc/appShell";
import { shellBridge } from "./bridge";
import { tooltipPlacement } from "../tooltip/tooltipState";

/**
 * What the pointer says while it says it: a divider being dragged, the
 * compact Sidebar floating. Each is the document's own until the person
 * lets go, when main is told the result and the preview goes.
 */
export interface LayoutPreview {
  readonly sidebarWidth?: number;
  readonly sidebarOverlay?: boolean;
  readonly splitRatio?: number;
  readonly boardShare?: number;
  readonly sideShare?: number;
}

export interface WindowLayout {
  readonly arrangement: WindowArrangementWire | undefined;
  readonly size: LayoutSize;
  /** The model's state with the preview over it: what is drawn now. */
  readonly state: LayoutState | undefined;
  /** Everything the rectangles are a function of. */
  readonly input: LayoutInput | undefined;
  /** Every region, in draw order (`windowRegions`). */
  readonly regions: readonly LayoutChild[];
  readonly modals: readonly OpenModal[];
  readonly preview: LayoutPreview;
}

const WindowLayoutContext = createContext<WindowLayout | undefined>(undefined);

export function useWindowLayout(): WindowLayout {
  const layout = useContext(WindowLayoutContext);
  if (layout === undefined)
    throw new Error("useWindowLayout outside the window's document");
  return layout;
}

function windowSize(): LayoutSize {
  return { width: window.innerWidth, height: window.innerHeight };
}

/** A part of the preview; `null` for a part ends it. */
export type LayoutPreviewChange = {
  readonly [K in keyof LayoutPreview]?: LayoutPreview[K] | null;
};

let preview: LayoutPreview = {};
const previewListeners = new Set<() => void>();

/**
 * What the pointer is saying now changes: a divider moved, the compact
 * Sidebar floated. Drawn in the same frame by every region it moves.
 */
export function previewLayout(change: LayoutPreviewChange): void {
  const next: Record<string, unknown> = { ...preview };
  for (const [key, value] of Object.entries(change))
    if (value === null || value === undefined || value === false)
      delete next[key];
    else next[key] = value;
  preview = next as LayoutPreview;
  for (const listener of [...previewListeners]) listener();
}

function watchPreview(listener: () => void): () => void {
  previewListeners.add(listener);
  return () => previewListeners.delete(listener);
}

function currentPreview(): LayoutPreview {
  return preview;
}

/** The layout as drawn now: what `sidebarPointer` measures against. */
let drawn: { size: LayoutSize; state: LayoutState } | undefined;
/** Where the pointer last was in the window; undefined once it left it. */
let pointer: { x: number; y: number } | undefined;

/**
 * Follow the pointer over the document. Over a `<webview>` the document
 * hears nothing, so the last point is the webview's edge: outside the
 * Sidebar, which is all `sidebarPointer` asks.
 */
export function installPointerWatch(): () => void {
  const moved = (event: PointerEvent) => {
    pointer = { x: event.clientX, y: event.clientY };
  };
  const out = (event: PointerEvent) => {
    if (event.relatedTarget === null) pointer = undefined;
  };
  document.addEventListener("pointermove", moved, true);
  document.addEventListener("pointerdown", moved, true);
  document.addEventListener("pointerout", out, true);
  return () => {
    document.removeEventListener("pointermove", moved, true);
    document.removeEventListener("pointerdown", moved, true);
    document.removeEventListener("pointerout", out, true);
  };
}

/**
 * Whether the pointer is somewhere the floating Sidebar belongs to (its
 * card, or the tooltip one of its rows raised), and whether the window is
 * in front: what the floating Sidebar asks when its grace is up
 * (`useSidebarOverlay.ts`).
 */
export function sidebarPointer(): { inside: boolean; active: boolean } {
  const active = document.hasFocus();
  if (drawn === undefined || pointer === undefined)
    return { inside: false, active };
  return {
    inside: sidebarOverlayHolds(
      pointer,
      drawn.size,
      drawn.state,
      tooltipPlacement(),
    ),
    active,
  };
}

/** Tests only. */
export function resetLayoutForTests(): void {
  preview = {};
  drawn = undefined;
  pointer = undefined;
  previewListeners.clear();
}

/** The state as drawn: the model's, with what the pointer is saying over it. */
export function previewed(
  state: LayoutState,
  preview: LayoutPreview,
): LayoutState {
  const surface =
    state.surface.kind === "split" && preview.splitRatio !== undefined
      ? { ...state.surface, ratio: clampSplitRatio(preview.splitRatio) }
      : state.surface;
  return {
    ...state,
    sidebar: {
      ...state.sidebar,
      ...(preview.sidebarWidth === undefined
        ? {}
        : { width: preview.sidebarWidth }),
      ...(preview.sidebarOverlay === true ? { overlay: true } : {}),
    },
    surface,
    ...(preview.boardShare === undefined
      ? {}
      : { boardShare: clampBoardShare(preview.boardShare) }),
    ...(state.side === undefined || preview.sideShare === undefined
      ? {}
      : { side: { ...state.side, share: clampSideShare(preview.sideShare) } }),
  };
}

export function WindowLayoutProvider({ children }: { children: ReactNode }) {
  const [arrangement, setArrangement] = useState<
    WindowArrangementWire | undefined
  >(undefined);
  const [size, setSize] = useState<LayoutSize>(windowSize);
  const [modals, setModals] = useState<readonly OpenModal[]>([]);
  const preview = useSyncExternalStore(watchPreview, currentPreview);

  useEffect(() => shellBridge().onWindowArrangement(setArrangement), []);
  useEffect(() => shellBridge().onModals(setModals), []);
  useEffect(() => {
    const resized = () => {
      setSize(windowSize());
    };
    window.addEventListener("resize", resized);
    return () => {
      window.removeEventListener("resize", resized);
    };
  }, []);

  const value = useMemo((): WindowLayout => {
    if (arrangement === undefined)
      return {
        arrangement,
        size,
        state: undefined,
        input: undefined,
        regions: [],
        modals,
        preview,
      };
    const state = previewed(arrangement.state, preview);
    const input: LayoutInput = {
      windowSize: size,
      state,
      picker: modals.length > 0,
      workspaceTerminals: arrangement.workspaceTerminals.map(
        (one) => one.editorKey,
      ),
      sides: arrangement.sides.map((one) => one.workspaceId),
      editors: arrangement.editors.map((one) => one.workspaceId),
    };
    return {
      arrangement,
      size,
      state,
      input,
      regions: windowRegions(input),
      modals,
      preview,
    };
  }, [arrangement, size, modals, preview]);

  useEffect(() => {
    drawn =
      value.state === undefined
        ? undefined
        : { size: value.size, state: value.state };
  }, [value]);

  return (
    <WindowLayoutContext.Provider value={value}>
      {children}
    </WindowLayoutContext.Provider>
  );
}
