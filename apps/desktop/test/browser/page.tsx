/**
 * The window's document as far as a browser draws in it, for
 * `browser-under-electron.mjs`: where the browsers' pages are laid and their
 * stills (`shell/pageHost/browserPlaces.ts`, as the window's document holds
 * it) and, for each Workspace with a pane on screen, the page slot of the
 * tab that pane shows, with what a page's overlay draws over an operated
 * page (`PageOverlayApp`, drawn here in the slot rather than in a view of
 * its own). Where each slot is and which tab it shows, the test's main says
 * (`window.testSlot`, `window.testFront`).
 */

import type { BrowserTabId } from "../../src/model/browserTabId";
import type { WorkspaceId } from "../../src/model/ids";
import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { PixelSeam } from "../../src/model/layoutPlaces";
import { PaneSeam } from "../../src/shell/pane/PaneSeam";
import { PageOverlayApp } from "../../src/pageOverlay/PageOverlayApp";
import type {
  PageOverlayAct,
  PageOverlayApi,
  PageOverlayWire,
} from "../../src/ipc/pageOverlay";
import { documentModel } from "../../src/shell/model/documentModel";
import { BrowserPlaces } from "../../src/shell/pageHost/browserPlaces";
import { shellBridge } from "../../src/shell/window/bridge";
import "../../src/shell/styles/tokens.css";
import "../../src/shell/window/document.css";
import "../../src/shell/pageHost/pageHost.css";
import "../../src/shell/pane/panePage.css";
import "../../src/shell/styles/shell.css";

interface Slot {
  readonly workspaceId: WorkspaceId;
  /** Who operates the tab it shows: its pane lies a guard over the page. */
  readonly actor: string | undefined;
  /** The tab its pane shows: the browser's tab in front, as main says. */
  readonly tab: BrowserTabId | undefined;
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
      workspaceId: WorkspaceId,
      slot: Pick<Slot, "rect"> | null,
    ) => void;
    /** The tab a Workspace's pane shows, or none. */
    testFront?: (workspaceId: WorkspaceId, tab: BrowserTabId | null) => void;
    /** Who operates the tab a Workspace's pane shows, by name, or nobody. */
    testOperator?: (workspaceId: WorkspaceId, actor: string | null) => void;
    /**
     * A tree's seam (`PaneSeam`) at `seam`, with a conversation's stand-in
     * left of it, or neither (`null`). The first share of what it previews
     * and commits is kept in `seamMoves`.
     */
    testSeam?: (seam: PixelSeam | null) => void;
    seamMoves?: { previews: number[]; commits: number[] };
    /** What the standalone browsers' overlay draws and says (`preload.cjs`). */
    devhubPageOverlayTest?: {
      onOverlay(
        listener: (
          part: { readonly workspaceId: WorkspaceId } & (
            | { readonly pins: PageOverlayWire["pins"] }
            | {
                readonly cursor: NonNullable<
                  PageOverlayWire["cursor"]
                >["state"];
                readonly glideMs: number;
                readonly glide: number;
              }
          ),
        ) => void,
      ): () => void;
      act(workspaceId: WorkspaceId, act: PageOverlayAct): Promise<void>;
    };
  }
}

/** What main said last of each Workspace's overlay, and who hears it. */
const overlays = new Map<string, Pick<PageOverlayWire, "cursor" | "pins">>();
const overlayListeners = new Set<() => void>();
window.devhubPageOverlayTest?.onOverlay((part) => {
  const before = overlays.get(part.workspaceId) ?? { pins: [] };
  overlays.set(
    part.workspaceId,
    "pins" in part
      ? { ...before, pins: part.pins }
      : {
          ...before,
          cursor: {
            state: part.cursor,
            glideMs: part.glideMs,
            glide: part.glide,
          },
        },
  );
  for (const listener of overlayListeners) listener();
});

/**
 * A page overlay's bridge for one Workspace's slot: operated by `actor`,
 * the guard; operated by nobody, the pins' marks, drawn where each mark's
 * box would cut them (`over.at` the slot's corner: every mark at its place).
 */
function overlayClient(
  workspaceId: WorkspaceId,
  actor: string | undefined,
): PageOverlayApi {
  return {
    onOverlay: (listener) => {
      const say = () => {
        listener({
          over:
            actor === undefined
              ? { kind: "mark", at: { x: 0, y: 0 } }
              : { kind: "guard", actor },
          ...(overlays.get(workspaceId) ?? { pins: [] }),
        });
      };
      overlayListeners.add(say);
      say();
      return () => {
        overlayListeners.delete(say);
      };
    },
    act: async (act) => {
      if (act.kind === "listening") return;
      await window.devhubPageOverlayTest?.act(workspaceId, act);
    },
  };
}

const layerElement = document.getElementById("browser-stills");
const root = document.getElementById("root");
if (layerElement === null || root === null)
  throw new Error(
    "the browser's test document has no #browser-stills or #root",
  );

// This document has no snapshot of main's (the keys a tooltip names are
// the defaults): its Model asks main for none.
documentModel().seed({ snapshot: undefined });

const slots = new Map<WorkspaceId, Pick<Slot, "rect">>();
const fronts = new Map<WorkspaceId, BrowserTabId>();
const operators = new Map<WorkspaceId, string>();
const layer = new BrowserPlaces(layerElement, {
  bridge: shellBridge(),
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
    layer.slot({ workspaceId, tab }, element.current ?? undefined);
    return () => {
      layer.slot({ workspaceId, tab }, undefined);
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
      {/* As the page's overlay draws it: over a page an Agent operates
          the whole place, over any other its pins' marks. */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          pointerEvents: slot.actor === undefined ? "none" : "auto",
        }}
      >
        <PageOverlayApp
          key={slot.actor ?? ""}
          client={overlayClient(slot.workspaceId, slot.actor)}
        />
      </div>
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
 * A tree's seam between a conversation and a page beside it, laid where a
 * drag asks for it, as the tree lays it: the conversation's stand-in is
 * selectable text, as a transcript is.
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
  const left = seam.line.x - seam.sizes[0]!;
  return (
    <>
      <div
        id="conversation-stand-in"
        style={{
          position: "absolute",
          left,
          top: seam.line.y,
          width: seam.sizes[0],
          height: seam.line.height,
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
            least={0}
            onPreview={(sizes) => {
              window.seamMoves?.previews.push(sizes[0]!);
              setSeam({
                ...seam,
                sizes,
                line: { ...seam.line, x: left + sizes[0]! },
              });
            }}
            onCommit={(sizes) => window.seamMoves?.commits.push(sizes[0]!)}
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
