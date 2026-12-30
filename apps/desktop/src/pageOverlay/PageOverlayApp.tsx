/**
 * What DevHub draws over a browser page, in one box of the page's overlay
 * (`docs/browser.md`, "What is over a page").
 *
 * Nothing here is reached by keys: the take-over is also the toolbar's and
 * `browser_take_over`.
 */

import type { Point } from "../model/geometry";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PageOverlayApi, PageOverlayWire } from "../ipc/pageOverlay";
import { raise } from "../shell/failure";
import { pageBridge } from "../shell/bridge";
import type { Bridge } from "../ipc/calls";
import type { PAGE_CALLS } from "../ipc/page";
import { Hand } from "../shell/pageHost/browserIcons";
import { operatedBy } from "../shell/pageHost/pageName";
import { pinMark, type DrawnPin } from "../model/pinMark";
import "../shell/styles/tokens.css";
import "../shell/styles/macos.css";
import "../shell/pageHost/pageHost.css";
import "./pageOverlay.css";
import { TAKE_OVER_LABEL } from "../model/noticeWords";

/** How far the pointer moves before it is the person's, not a page redrawn under it at rest. */
const MOVED_PX = 3;

const raised = (error: unknown): void => {
  raise(pageBridge<Bridge<typeof PAGE_CALLS>>("current"), error);
};

export function PageOverlayApp({
  client,
}: {
  readonly client: PageOverlayApi;
}): ReactNode {
  const [drawn, setDrawn] = useState<PageOverlayWire | undefined>();
  useEffect(() => {
    const off = client.onOverlay(setDrawn);
    // After the listener: what main holds is sent in answer to this.
    client.act({ kind: "listening" }).catch(raised);
    return off;
  }, [client]);
  const rest = useRef<Point | undefined>(undefined);
  if (drawn === undefined) return null;
  const over = drawn.over;
  if (over.kind === "mark")
    return (
      <div
        className="browser-overlay"
        aria-hidden="true"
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
          client.act({ kind: "person-moved" }).catch(raised);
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
          {operatedBy(over.actor)}です。ページを操作するには引き継いでください。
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
            client.act({ kind: "take-over" }).catch(raised);
          }}
        >
          <Hand />
          {TAKE_OVER_LABEL}
        </button>
      </div>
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
      <PinMark pin={pin} />
    </>
  );
}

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
}: { client: PageOverlayApi } & NonNullable<
  PageOverlayWire["cursor"]
>): ReactNode {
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
  at: Point;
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
        client.act({ kind: "arrived", glide }).catch(raised);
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
      {typing && <span className="browser-agent-typing">入力中</span>}
    </div>
  );
}
