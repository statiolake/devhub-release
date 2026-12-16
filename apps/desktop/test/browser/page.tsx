/**
 * The window's document as far as a browser draws in it, for
 * `browser-under-electron.mjs`: the browsers' pages in their layer under
 * everything (`shell/pageHost/webviewLayer.ts`, as the window's document holds
 * it) and, for each Workspace with a pane on screen, the page slot of the
 * tab that pane shows, with what is drawn over the page
 * (`BrowserOverlay`). Where each slot is and which tab it shows, the test's
 * main says (`window.testSlot`, `window.testFront`).
 */

import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { PixelSeam } from "../../src/model/layoutTree";
import { STATUS_BAR_HEIGHT } from "../../src/model/windowLayout";
import { PaneSeam } from "../../src/shell/pane/PaneSeam";
import { BrowserOverlay } from "../../src/shell/pageHost/BrowserOverlay";
import { OperatedGuard } from "../../src/shell/pageHost/BrowserPage";
import { documentModel } from "../../src/shell/model/documentModel";
import { WebviewLayer } from "../../src/shell/pageHost/webviewLayer";
import { shellBridge } from "../../src/shell/window/bridge";
import "../../src/shell/styles/tokens.css";
import "../../src/shell/window/document.css";
import "../../src/shell/pageHost/pageHost.css";
import "../../src/shell/pane/panePage.css";
import "../../src/shell/styles/shell.css";

interface Slot {
  readonly workspaceId: string;
  /** Who operates the tab it shows: its pane lies a guard over the page. */
  readonly actor: string | undefined;
  /** The tab its pane shows: the browser's tab in front, as main says. */
  readonly tab: number | undefined;
  readonly rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

declare global {
  interface Window {
    testSlot?: (workspaceId: string, slot: Pick<Slot, "rect"> | null) => void;
    /** The tab a Workspace's pane shows, or none. */
    testFront?: (workspaceId: string, tab: number | null) => void;
    /** Who operates the tab a Workspace's pane shows, by name, or nobody. */
    testOperator?: (workspaceId: string, actor: string | null) => void;
    /**
     * A tree's seam (`PaneSeam`) at `seam`, with a conversation's stand-in
     * left of it, or neither (`null`). The first share of what it previews
     * and commits is kept in `seamMoves`.
     */
    testSeam?: (seam: PixelSeam | null) => void;
    seamMoves?: { previews: number[]; commits: number[] };
  }
}

const layerElement = document.getElementById("webviews");
const root = document.getElementById("root");
if (layerElement === null || root === null)
  throw new Error("the browser's test document has no #webviews or #root");

// This document has no snapshot of main's (the keys a tooltip names are
// the defaults): its Model asks main for none.
documentModel().seed({ snapshot: undefined });

const slots = new Map<string, Pick<Slot, "rect">>();
const fronts = new Map<string, number>();
const operators = new Map<string, string>();
const layer = new WebviewLayer(layerElement, {
  bridge: shellBridge(),
  // As the window's document: the ground is the content area, which stops
  // over the band the status bar stands in (`surfaceRect`, with no title
  // bar and no Sidebar here).
  ground: () => ({
    x: 0,
    y: 0,
    width: window.innerWidth,
    height: window.innerHeight - STATUS_BAR_HEIGHT,
  }),
});
// The window's size is the layout's: every page is placed again.
window.addEventListener("resize", () => {
  layer.place();
});

function SlotView({ slot }: { readonly slot: Slot }) {
  const element = useRef<HTMLDivElement>(null);
  const { workspaceId, tab } = slot;
  useLayoutEffect(() => {
    if (tab === undefined) return undefined;
    layer.slot(workspaceId, tab, element.current ?? undefined);
    return () => {
      layer.slot(workspaceId, tab, undefined);
    };
  }, [workspaceId, tab]);
  useLayoutEffect(() => {
    layer.place();
  });
  const { rect } = slot;
  return (
    <div
      ref={element}
      data-page-host-page=""
      data-workspace={slot.workspaceId}
      style={{
        position: "absolute",
        // As the right area's region (`document.css`): the pointer goes
        // through the slot to the page under it.
        pointerEvents: "none",
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
      }}
    >
      <BrowserOverlay workspaceId={slot.workspaceId} />
      {/* As the pane draws it over a page an Agent operates (`BrowserPane`). */}
      {slot.actor === undefined ? null : (
        <OperatedGuard actor={slot.actor} act={() => undefined} />
      )}
    </div>
  );
}

function Slots() {
  const [shown, setShown] = useState<readonly Slot[]>([]);
  useLayoutEffect(() => {
    const drawn = () =>
      [...slots].map(([workspaceId, slot]) => ({
        workspaceId,
        tab: fronts.get(workspaceId),
        actor: operators.get(workspaceId),
        ...slot,
      }));
    window.testSlot = (workspaceId, slot) => {
      if (slot === null) slots.delete(workspaceId);
      else slots.set(workspaceId, slot);
      setShown(drawn());
    };
    window.testFront = (workspaceId, tab) => {
      if (tab === null) fronts.delete(workspaceId);
      else fronts.set(workspaceId, tab);
      setShown(drawn());
    };
    window.testOperator = (workspaceId, actor) => {
      if (actor === null) operators.delete(workspaceId);
      else operators.set(workspaceId, actor);
      setShown(drawn());
    };
  }, []);
  return (
    <>
      {shown.map((slot) => (
        <SlotView key={slot.workspaceId} slot={slot} />
      ))}
    </>
  );
}

/**
 * A tree's seam between a conversation and a page beside it: the
 * conversation's stand-in is selectable text, as a transcript is.
 */
function Seam() {
  const [seam, setSeam] = useState<PixelSeam | null>(null);
  useLayoutEffect(() => {
    window.testSeam = (next) => {
      window.seamMoves = { previews: [], commits: [] };
      setSeam(next);
    };
  }, []);
  if (seam === null) return null;
  return (
    <>
      <div
        id="conversation-stand-in"
        style={{
          position: "absolute",
          left: seam.split.x,
          top: seam.split.y,
          width: seam.line.x - seam.split.x,
          height: seam.split.height,
          overflow: "auto",
          background: "#fff",
        }}
      >
        {Array.from({ length: 60 }, (_, i) => (
          <p key={i}>A line of the conversation, number {i}.</p>
        ))}
      </div>
      {/* As the tree's region holds its seams: over the regions. */}
      <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
        <div style={{ pointerEvents: "auto" }}>
          <PaneSeam
            seam={seam}
            dragging={false}
            least={0}
            onPreview={(shares) => window.seamMoves?.previews.push(shares[0]!)}
            onCommit={(shares) => window.seamMoves?.commits.push(shares[0]!)}
            onCancel={() => undefined}
            onEqualize={() => undefined}
          />
        </div>
      </div>
    </>
  );
}

createRoot(root).render(
  <>
    <Slots />
    <Seam />
  </>,
);
