import { useEffect, useRef, useState } from "react";
import {
  heldArrangement,
  sameArrangement,
  type Arrangement,
} from "./orchestratorLanes";

/** How long a change has to stand before a row moves for it. */
export const SETTLE_MS = 600;

function arrangementKey(arrangement: Arrangement): string {
  return [...arrangement].map(([key, lane]) => `${key}=${lane}`).join("|");
}

function withoutGone(steady: Arrangement, live: Arrangement): Arrangement {
  if ([...steady.keys()].every((key) => live.has(key))) return steady;
  return new Map([...steady].filter(([key]) => live.has(key)));
}

/**
 * How long the pointer rests in the group before a change it is holding back is
 * drawn.
 */
export const POINTER_IDLE_MS = 1500;

/**
 * What the Orchestrator row's group draws of `live`: a lane change, and a new
 * item, wait until they stand and while the pointer is using the group
 * (`docs/orchestrator.md`, "The orchestrator's work in the Sidebar"). An item
 * that has gone is never held. The keyboard holds nothing back: focus follows
 * the moved row by its id.
 */
export function useSettledArrangement(
  live: Arrangement,
  /**
   * Whether the board has been read: until it has, every item's lane is a
   * guess, and the first reading is drawn at once.
   */
  ready = true,
): {
  readonly drawn: Arrangement;
  readonly pointerHandlers: {
    readonly onPointerEnter: () => void;
    readonly onPointerMove: () => void;
    readonly onPointerLeave: () => void;
    readonly onPointerDown: () => void;
    readonly onPointerUp: () => void;
    readonly onPointerCancel: () => void;
  };
} {
  const [steady, setSteady] = useState<Arrangement>(live);
  const latest = useRef(live);
  const liveKey = arrangementKey(live);
  if (!ready && !sameArrangement(steady, live)) setSteady(live);
  useEffect(() => {
    latest.current = live;
    // Set from a timer, never synchronously: the change has to have stood.
    const timer = setTimeout(() => {
      setSteady((value) =>
        sameArrangement(value, latest.current) ? value : latest.current,
      );
    }, SETTLE_MS);
    return () => {
      clearTimeout(timer);
    };
    // `liveKey` is `live`, said as a string: a new Map with the same rows is
    // not a change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveKey]);
  const settled = withoutGone(steady, live);
  const [holding, setHolding] = useState(false);
  // What was drawn when the hold began: kept up with what has settled while
  // nothing is held (the state-from-props pattern, set while rendering).
  const [shown, setShown] = useState<Arrangement>(settled);
  if (!holding && !sameArrangement(shown, settled)) setShown(settled);
  const pressed = useRef(false);
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const stopIdle = () => {
    if (idle.current !== undefined) clearTimeout(idle.current);
    idle.current = undefined;
  };
  const restartIdle = () => {
    stopIdle();
    idle.current = setTimeout(() => {
      idle.current = undefined;
      if (!pressed.current) setHolding(false);
    }, POINTER_IDLE_MS);
  };
  useEffect(() => stopIdle, []);

  const drawn = holding ? heldArrangement(shown, settled) : settled;

  const inUse = () => {
    setHolding(true);
    restartIdle();
  };
  const released = () => {
    pressed.current = false;
    restartIdle();
  };
  return {
    drawn,
    pointerHandlers: {
      onPointerEnter: inUse,
      onPointerMove: inUse,
      onPointerLeave: () => {
        pressed.current = false;
        stopIdle();
        setHolding(false);
      },
      onPointerDown: () => {
        pressed.current = true;
        inUse();
      },
      onPointerUp: released,
      onPointerCancel: released,
    },
  };
}
