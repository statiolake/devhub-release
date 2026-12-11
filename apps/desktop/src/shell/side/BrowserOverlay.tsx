/**
 * What is drawn over a Workspace's browser page in front: the Agent's
 * cursor while it drives the page, or the person's comment pins
 * (`main/browser/agentCursor.ts`, `commentPins.ts`).
 *
 * Plain DOM in the right area's page slot, over the `<webview>` the slot
 * places, taking no input (`pointer-events: none`), so every press reaches
 * the page and the page can neither see nor break what is drawn over it.
 * Main says what to draw (`onBrowserOverlay`); the document only draws it,
 * the cursor gliding over the `glideMs` main waits before it acts.
 */
import { useRef, useSyncExternalStore, type ReactNode } from "react";
import type { CursorState, DrawnPin } from "../../ipc/contract";
import { shellBridge } from "../window/bridge";

interface Drawn {
  readonly cursor?: { readonly state: CursorState; readonly glideMs: number };
  readonly pins: readonly DrawnPin[];
}

/**
 * What main said last for each Workspace, kept for the document's life: the
 * overlay comes and goes with the browser tab in front, and is drawn again
 * as it was when it comes back.
 */
const drawnFor = new Map<string, Drawn>();
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | undefined;

function subscribe(listener: () => void): () => void {
  unsubscribe ??= shellBridge().onBrowserOverlay((overlay) => {
    const before = drawnFor.get(overlay.workspaceId) ?? NOTHING;
    drawnFor.set(
      overlay.workspaceId,
      "pins" in overlay
        ? { ...before, pins: overlay.pins }
        : {
            ...before,
            cursor: { state: overlay.cursor, glideMs: overlay.glideMs },
          },
    );
    for (const changed of listeners) changed();
  });
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const NOTHING: Drawn = { pins: [] };

export function BrowserOverlay({
  workspaceId,
}: {
  workspaceId: string;
}): ReactNode {
  const drawn = useSyncExternalStore(
    subscribe,
    () => drawnFor.get(workspaceId) ?? NOTHING,
  );
  return (
    <div className="browser-overlay" aria-hidden="true">
      {drawn.pins.map((pin) => (
        <Pin key={pin.n} pin={pin} />
      ))}
      {drawn.cursor?.state.shown === true && (
        <Cursor state={drawn.cursor.state} glideMs={drawn.cursor.glideMs} />
      )}
    </div>
  );
}

function Pin({ pin }: { pin: DrawnPin }): ReactNode {
  const { rect } = pin;
  return (
    <>
      <div
        className="browser-pin-outline"
        style={{
          left: rect.x - 2,
          top: rect.y - 2,
          width: rect.width + 4,
          height: rect.height + 4,
        }}
      />
      <div
        className="browser-pin-mark"
        style={{ left: Math.max(9, rect.x), top: Math.max(9, rect.y) }}
      >
        {pin.n}
      </div>
    </>
  );
}

function Cursor({
  state,
  glideMs,
}: {
  state: CursorState;
  glideMs: number;
}): ReactNode {
  const box = state.box;
  // Ripples and frames are for presses and reads from now on, not for the
  // count the overlay first hears.
  const seen = useRef({ presses: state.presses, looks: state.looks });
  return (
    <>
      {state.looks !== seen.current.looks && (
        <div key={state.looks} className="browser-agent-look" />
      )}
      {box !== undefined && (
        <div
          className="browser-agent-box"
          style={{
            left: box.x - 3,
            top: box.y - 3,
            width: box.width + 6,
            height: box.height + 6,
          }}
        >
          {box.label !== "" && (
            <span
              className="browser-agent-box-label"
              data-below={box.y < 28 ? "" : undefined}
            >
              {box.label}
            </span>
          )}
        </div>
      )}
      {state.cursor !== undefined && state.presses !== seen.current.presses && (
        <div
          key={state.presses}
          className="browser-agent-ripple"
          style={{ left: state.cursor.x, top: state.cursor.y }}
        />
      )}
      {state.cursor !== undefined && (
        <Pointer at={state.cursor} glideMs={glideMs} typing={state.typing} />
      )}
    </>
  );
}

function Pointer({
  at,
  glideMs,
  typing,
}: {
  at: { readonly x: number; readonly y: number };
  glideMs: number;
  typing: boolean;
}): ReactNode {
  return (
    <div
      className="browser-agent-cursor"
      style={{
        transform: `translate(${at.x - 3}px, ${at.y - 2}px)`,
        transitionDuration: `${glideMs}ms`,
      }}
    >
      <svg width="22" height="22" viewBox="0 0 22 22">
        <path d="M3 2l14 8.2-6.3 1.4L7.4 18z" />
      </svg>
      {typing && <span className="browser-agent-typing">typing</span>}
    </div>
  );
}
