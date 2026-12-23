/**
 * The window's arrangement, as the document lays itself out from it.
 *
 * Main says what the window holds (`WindowArrangementWire`: the model's
 * `LayoutState`, and which terminals, page hosts and Editors are mounted);
 * the document knows its own size, and while a divider is dragged or the
 * compact Sidebar floats, what the pointer says (`LayoutPreview`). Every
 * rectangle is the same pure function of the three (`model/windowLayout.ts`),
 * so a drag moves every region it touches in the same frame, with no round
 * trip: main learns where the person let go, as an intent, and nothing else.
 *
 * All three are parts of the document's Model (`model/documentModel.ts`);
 * the layout is derived from them once per change, whoever reads it, and a
 * reader takes only its own part of it (`useWindowLayout`).
 */

import type { OpenModal } from "../../ipc/modals";
import type { WindowArrangementWire } from "../../ipc/window";
import type { Size } from "../../model/geometry";
import {
  regionKey,
  sidebarOverlayHolds,
  windowRegions,
  type PlacedChild,
  type LayoutInput,
  type LayoutState,
} from "../../model/windowLayout";
import {
  documentModel,
  useModel,
  type LayoutPreview,
  type Model,
  type DocumentPart,
} from "../model/documentModel";
import { shareStructure } from "../model/sharedStructure";
import { tooltipPlacement } from "../tooltip/tooltipState";

export interface WindowLayout {
  readonly arrangement: WindowArrangementWire | undefined;
  readonly size: Size;
  /** The model's state with the preview over it: what is drawn now. */
  readonly state: LayoutState | undefined;
  /** Everything the rectangles are a function of. */
  readonly input: LayoutInput | undefined;
  /** Every region, in draw order (`windowRegions`). */
  readonly regions: readonly PlacedChild[];
  readonly modals: readonly OpenModal[];
  readonly preview: LayoutPreview;
}

/** The parts of the Model the layout is a function of. */
export const LAYOUT_PARTS: readonly DocumentPart[] = [
  "arrangement",
  "modals",
  "size",
  "preview",
];

/**
 * The regions, each the last one's object where it did not move: matched
 * by what it is (`regionKey`), so a region that came or went renews no
 * other.
 */
function shareRegions(
  previous: readonly PlacedChild[],
  next: readonly PlacedChild[],
): readonly PlacedChild[] {
  const byKey = new Map(
    previous.map((child) => [regionKey(child.identity), child]),
  );
  let same = previous.length === next.length;
  const out = next.map((child, index) => {
    const shared = shareStructure(byKey.get(regionKey(child.identity)), child);
    if (shared !== previous[index]) same = false;
    return shared;
  });
  return same ? previous : out;
}

let laid:
  | {
      readonly from: Pick<Model, "arrangement" | "modals" | "size" | "preview">;
      readonly layout: WindowLayout;
    }
  | undefined;

/**
 * The window's layout, from the Model: derived once per change of what it
 * is a function of, whoever asks, and every region the last one's object
 * where it did not move.
 */
export function windowLayout(model: Model): WindowLayout {
  const { arrangement, modals, size, preview } = model;
  if (
    laid !== undefined &&
    laid.from.arrangement === arrangement &&
    laid.from.modals === modals &&
    laid.from.size === size &&
    laid.from.preview === preview
  )
    return laid.layout;
  let layout: WindowLayout;
  if (arrangement === undefined) {
    layout = {
      arrangement,
      size,
      state: undefined,
      input: undefined,
      regions: [],
      modals,
      preview,
    };
  } else {
    const state = previewed(arrangement.state, preview);
    const input: LayoutInput = {
      windowSize: size,
      state,
      picker: modals.length > 0,
      trees: arrangement.trees,
      ...(preview.dividing === undefined ? {} : { dividing: preview.dividing }),
      editors: arrangement.editors.map((one) => one.workspaceId),
    };
    layout = {
      arrangement,
      size,
      state,
      input,
      regions: shareRegions(laid?.layout.regions ?? [], windowRegions(input)),
      modals,
      preview,
    };
  }
  laid = { from: { arrangement, modals, size, preview }, layout };
  return layout;
}

/**
 * A view of the window's layout: the caller is drawn again only when what
 * `select` derives from it changes (`useModel`).
 */
export function useWindowLayout<T>(select: (layout: WindowLayout) => T): T {
  return useModel(LAYOUT_PARTS, (model) => select(windowLayout(model)));
}

/** A part of the preview; `null` for a part ends it. */
export type LayoutPreviewChange = {
  readonly [K in keyof LayoutPreview]?: LayoutPreview[K] | null;
};

/**
 * What the pointer is saying now changes: a divider moved, the compact
 * Sidebar floated. Drawn in the same frame by every region it moves.
 */
export function previewLayout(change: LayoutPreviewChange): void {
  documentModel().preview(change);
}

/**
 * What the pointer said of `part` is main's from here: drawn until main's
 * answer is (`DocumentModel.previewUntil`).
 */
export function previewUntil(
  part: keyof LayoutPreview,
  answered: Promise<unknown>,
): void {
  documentModel().previewUntil(part, answered);
}

/** Where the pointer last was in the window; undefined once it left it. */
let pointer: { x: number; y: number } | undefined;

/**
 * Follow the pointer over the document. Over a browser tab's view the
 * document hears nothing, so the last point is the view's edge: outside the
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
  const { size, state } = windowLayout(documentModel().get());
  if (state === undefined || pointer === undefined)
    return { inside: false, active };
  return {
    inside: sidebarOverlayHolds(pointer, size, state, tooltipPlacement()),
    active,
  };
}

/** The state as drawn: the model's, with what the document says over it. */
export function previewed(
  state: LayoutState,
  preview: LayoutPreview,
): LayoutState {
  const editorKey = preview.here?.editorKey;
  return {
    ...state,
    ...(editorKey === undefined
      ? {}
      : { surface: { kind: "editor", editorKey } }),
    sidebar: {
      ...state.sidebar,
      ...(preview.sidebarWidth === undefined
        ? {}
        : { width: preview.sidebarWidth }),
      ...(preview.sidebarOverlay === true ? { overlay: true } : {}),
    },
  };
}
