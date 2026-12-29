/**
 * The resize handle (`docs/design-language.md`, "The gap"): every boundary
 * that is dragged to resize what lies either side of it — the gap between
 * two panes (`pane/PaneSeam.tsx`), the Sidebar's edge, the subagents'
 * column and the panes in it. Its look is `.mac-sash`'s
 * (`styles/macos.css`); its place and size are the site's.
 *
 * It says how far the pointer has gone from where it took hold, never where
 * it is: what is dragged moves by exactly that, from the sizes it had, and
 * does not jump to the pointer at the first move. What is drawn when the
 * pointer lets go stays; a divider that goes while it is dragged (its panes
 * are gone, the layout is another) puts back what it moved.
 *
 * A press on it never moves the keys (`preventDefault`): resizing a pane is
 * not going anywhere.
 */

import {
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { followSash } from "../window/pointerDrag";
import { dividerLies, dividerStep } from "./dividerKeys";

/** What one drag does, by the sizes as they were when it took hold. */
export interface DividerDrag {
  /** The pointer is this many of its own pixels along from where it took hold. */
  readonly to: (delta: number) => void;
  /**
   * It ended after moving: what is drawn stays (`kept`), or is put back.
   * A press let go where it was moved nothing, and ends nothing.
   */
  readonly end?: (kept: boolean) => void;
}

export function Divider({
  axis,
  take,
  onStep,
  onKeyDown,
  className,
  ...rest
}: {
  /** How the two sides lie: side by side (`row`), or one over the other. */
  readonly axis: "row" | "column";
  readonly className: string;
  /** The pointer took hold: what this drag does. */
  readonly take: () => DividerDrag;
  /** The arrows across it move it too, by this many pixels (`dividerStep`): it is then reached by the keyboard. */
  readonly onStep?: (by: number) => void;
} & Omit<HTMLAttributes<HTMLDivElement>, "className" | "onPointerDown">) {
  const [dragging, setDragging] = useState(false);
  const giveUp = useRef<(() => void) | undefined>(undefined);
  useEffect(
    () => () => {
      giveUp.current?.();
    },
    [],
  );
  const press = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || giveUp.current !== undefined) return;
    event.preventDefault();
    const drag = take();
    setDragging(true);
    giveUp.current = followSash(event.nativeEvent, {
      on: event.currentTarget,
      axis,
      moved: drag.to,
      ended: ({ moved, kept }) => {
        giveUp.current = undefined;
        setDragging(false);
        if (moved) drag.end?.(kept);
      },
    });
  };
  const stepped = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const by = dividerStep(event, axis);
    if (by === undefined) return onKeyDown?.(event);
    event.preventDefault();
    onStep?.(by);
  };
  return (
    <div
      {...rest}
      {...(onStep === undefined
        ? { onKeyDown }
        : {
            role: "separator",
            "aria-orientation": dividerLies(axis),
            tabIndex: 0,
            onKeyDown: stepped,
          })}
      className={`mac-sash ${className}`}
      data-axis={axis}
      data-dragging={dragging ? "" : undefined}
      onPointerDown={press}
    />
  );
}
