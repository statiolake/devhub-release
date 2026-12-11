/**
 * The window's document as far as a browser draws in it, for
 * `browser-under-electron.mjs`: the browsers' pages in their layer under
 * everything (`shell/side/webviewLayer.ts`, as the window's document holds
 * it) and, for each Workspace whose right area is on screen, its page slot
 * with what is drawn over the page (`BrowserOverlay`). Where each slot is,
 * the test's main says (`window.testSlot`).
 */

import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  TerminalSeam,
  type TerminalSeamArea,
} from "../../src/shell/components/shell/SurfaceViewport";
import { BrowserOverlay } from "../../src/shell/side/BrowserOverlay";
import { WebviewLayer } from "../../src/shell/side/webviewLayer";
import { shellBridge } from "../../src/shell/window/bridge";
import "../../src/shell/styles/tokens.css";
import "../../src/shell/window/document.css";
import "../../src/shell/side/side.css";
import "../../src/shell/styles/shell.css";

interface Slot {
  readonly workspaceId: string;
  readonly rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

declare global {
  interface Window {
    testSlot?: (
      workspaceId: string,
      slot: Omit<Slot, "workspaceId"> | null,
    ) => void;
    /**
     * The right area's divider (`TerminalSeam`) at `seam`, with a
     * conversation's stand-in left of it, or neither (`null`). What it
     * previews and commits is kept in `seamMoves`.
     */
    testSeam?: (seam: TerminalSeamArea | null) => void;
    seamMoves?: { previews: number[]; commits: number[] };
  }
}

const layerElement = document.getElementById("webviews");
const root = document.getElementById("root");
if (layerElement === null || root === null)
  throw new Error("the browser's test document has no #webviews or #root");

const slots = new Map<string, Slot>();
const layer = new WebviewLayer(layerElement, { bridge: shellBridge() });

function SlotView({ slot }: { readonly slot: Slot }) {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    layer.slot(slot.workspaceId, element.current ?? undefined);
    return () => {
      layer.slot(slot.workspaceId, undefined);
    };
  }, [slot.workspaceId]);
  useLayoutEffect(() => {
    layer.place();
  });
  const { rect } = slot;
  return (
    <div
      ref={element}
      data-side-page=""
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
    </div>
  );
}

function Slots() {
  const [shown, setShown] = useState<readonly Slot[]>([]);
  useLayoutEffect(() => {
    window.testSlot = (workspaceId, slot) => {
      if (slot === null) slots.delete(workspaceId);
      else slots.set(workspaceId, { workspaceId, ...slot });
      setShown([...slots.values()]);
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
 * The right area's divider between a conversation and the page beside it:
 * the conversation's stand-in is selectable text, as a transcript is.
 */
function Seam() {
  const [seam, setSeam] = useState<TerminalSeamArea | null>(null);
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
          left: seam.extent.x,
          top: seam.extent.y,
          width: seam.x - seam.extent.x,
          height: seam.extent.height,
          overflow: "auto",
          background: "#fff",
        }}
      >
        {Array.from({ length: 60 }, (_, i) => (
          <p key={i}>A line of the conversation, number {i}.</p>
        ))}
      </div>
      <TerminalSeam
        seam={seam}
        onPreview={(share) => window.seamMoves?.previews.push(share)}
        onCommit={(share) => window.seamMoves?.commits.push(share)}
      />
    </>
  );
}

createRoot(root).render(
  <>
    <Slots />
    <Seam />
  </>,
);
