/**
 * What DevHub draws over a browser page (`main/browser/tabViews.ts`, rule
 * e; `docs/browser.md`, "What is over a page"), in one box of the page's
 * overlay. Over a page an Agent operates the box is the page's whole place:
 * the guard, which takes every press, scroll and drag of the person's so
 * the page hears none, and shows, as the person reaches for the page, who
 * has it and the one way in (引き継ぐ, the take-over); over the tab in
 * front of its browser, the Agent's cursor and the person's comment pins
 * (`main/browser/agentCursor.ts`, `commentPins.ts`). Over a page no Agent
 * operates the box is one pin's mark and holds only that
 * (`model/pinMark.ts`): what it draws is where it is in the page's place,
 * so the same drawing is cut to the box.
 *
 * Main says what to draw (`onOverlay`); this only draws it, the cursor
 * gliding over `glideMs`, and says when it has drawn the cursor at the
 * glide's end ("arrived"): the Agent's act there waits for that, so the
 * cursor gets there first however late this page got the state or drew
 * the glide. The person's pointer moving over the page is said too
 * ("person-moved"): the cursor makes way for them.
 *
 * It never takes the keys: main hands them back if a press focused it.
 * Nothing here is reached by keys either: the take-over is also the
 * toolbar's and `Cmd+Q Cmd+T`.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CursorState, DrawnPin } from "../ipc/pageOverlay";
import type { PageOverlayApi, PageOverlayWire } from "../ipc/pageOverlay";
import { toAppError } from "../shell/failure";
import { pageBridge } from "../shell/bridge";
import type { Bridge } from "../ipc/calls";
import type { PAGE_CALLS } from "../ipc/page";
import { Hand } from "../shell/pageHost/browserIcons";
import { pinMark } from "../model/pinMark";
import "../shell/styles/tokens.css";
import "../shell/styles/macos.css";
import "../shell/pageHost/pageHost.css";
import "./pageOverlay.css";

/** How far the pointer moves before it is the person's, not a page redrawn under it at rest. */
const MOVED_PX = 3;

function raise(error: unknown): void {
  pageBridge<Bridge<typeof PAGE_CALLS>>("current").raiseFailure(
    toAppError(error),
  );
}

export function PageOverlayApp({
  client,
}: {
  readonly client: PageOverlayApi;
}): ReactNode {
  const [drawn, setDrawn] = useState<PageOverlayWire | undefined>();
  useEffect(() => {
    const off = client.onOverlay(setDrawn);
    // After the listener: what main holds is sent in answer to this.
    client.act({ kind: "listening" }).catch(raise);
    return off;
  }, [client]);
  // Where the pointer was last: a move is the person's once it went from there.
  const rest = useRef<{ x: number; y: number } | undefined>(undefined);
  if (drawn === undefined) return null;
  const over = drawn.over;
  if (over.kind === "mark")
    return (
      <div
        className="browser-overlay"
        aria-hidden="true"
        // The drawing moved to the box, not cut to its own box there: the
        // view's rectangle is what cuts it.
        style={{
          transform: `translate(${-over.at.x}px, ${-over.at.y}px)`,
          overflow: "visible",
        }}
      >
        {drawn.pins.map((pin) => (
          <PinMark key={pin.n} pin={pin} />
        ))}
      </div>
    );
  return (
    <div
      className="browser-guard"
      onPointerMove={(event) => {
        const was = rest.current;
        rest.current = { x: event.clientX, y: event.clientY };
        if (
          was !== undefined &&
          Math.hypot(event.clientX - was.x, event.clientY - was.y) > MOVED_PX
        )
          client.act({ kind: "person-moved" }).catch(raise);
      }}
      // Nothing of the page's is reached through it: no wheel, no menu.
      onWheel={(event) => {
        event.preventDefault();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
      }}
    >
      <div className="browser-overlay" aria-hidden="true">
        {drawn.pins.map((pin) => (
          <Pin key={pin.n} pin={pin} />
        ))}
        {drawn.cursor?.state.shown === true && (
          <Cursor
            client={client}
            state={drawn.cursor.state}
            glideMs={drawn.cursor.glideMs}
            glide={drawn.cursor.glide}
          />
        )}
      </div>
      <div className="browser-note browser-guard-note">
        <div className="browser-note-text">
          {over.actor} が操作中です。ページを操作するには引き継いでください。
        </div>
        <button
          type="button"
          className="mac-button"
          data-kind="primary"
          // A press on DevHub's own button, not a focus to keep.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            client.act({ kind: "take-over" }).catch(raise);
          }}
        >
          <Hand />
          引き継ぐ
        </button>
      </div>
    </div>
  );
}

/** A pin over an operated page: its outline round the element, and its mark. */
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
      <PinMark pin={pin} />
    </>
  );
}

/**
 * A pin's numbered mark, where `pinMark` says: the one place main lays a
 * box for it over a page no Agent operates.
 */
function PinMark({ pin }: { pin: DrawnPin }): ReactNode {
  const mark = pinMark(pin);
  return (
    <div
      className="browser-pin-mark"
      style={{ left: mark.x, top: mark.y, width: mark.width }}
    >
      {pin.n}
    </div>
  );
}

function Cursor({
  client,
  state,
  glideMs,
  glide,
}: {
  client: PageOverlayApi;
  state: CursorState;
  glideMs: number;
  glide: number;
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
        <Pointer
          client={client}
          at={state.cursor}
          glideMs={glideMs}
          glide={glide}
          typing={state.typing}
        />
      )}
    </>
  );
}

function Pointer({
  client,
  at,
  glideMs,
  glide,
  typing,
}: {
  client: PageOverlayApi;
  at: { readonly x: number; readonly y: number };
  glideMs: number;
  glide: number;
  typing: boolean;
}): ReactNode {
  const pointer = useRef<HTMLDivElement>(null);
  // Glide `glide` drawn to its end: its transition finished, or there was
  // none to run (Reduce Motion jumps). A transition cancelled is one turned
  // elsewhere midway; the glide that turned it says its own arrival.
  useEffect(() => {
    const element = pointer.current;
    if (glide === 0 || element === null) return;
    const gliding = element
      .getAnimations()
      .filter(
        (one) =>
          one instanceof CSSTransition &&
          one.transitionProperty === "transform",
      );
    void Promise.all(gliding.map((one) => one.finished)).then(
      () => {
        client.act({ kind: "arrived", glide }).catch(raise);
      },
      () => undefined,
    );
  }, [client, glide]);
  return (
    <div
      ref={pointer}
      className="browser-agent-cursor"
      style={{
        transform: `translate(${at.x - 3}px, ${at.y - 2}px)`,
        transitionDuration: `calc(${glideMs}ms * var(--motion-travel))`,
      }}
    >
      <svg width="22" height="22" viewBox="0 0 22 22">
        <path d="M3 2l14 8.2-6.3 1.4L7.4 18z" />
      </svg>
      {typing && <span className="browser-agent-typing">typing</span>}
    </div>
  );
}
