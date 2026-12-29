/**
 * What stands over the window without asking a question: the layer a picker
 * and a wizard's wait hang in (`PanelLayer`), and a panel on it (`Panel`) that is read or acted
 * on and closed — the shortcut help, the notification history, an Agent's
 * MCP servers. What must be answered is a `Dialog`, and a choice from a
 * list a `Picker`.
 *
 * The layer is clear (a scrim is a dialog's alone) and takes the press
 * outside that closes what it holds. It hangs that under the title bar, or
 * from a control (`anchor`: the title bar's bell), where the panes keep
 * their mark: the float belongs to the control, not to the window.
 */

import { keepsTabWithin } from "../../accessibility/tabStops";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import type { LayoutRect } from "../../../model/geometry";
import { isImeComposing } from "../../../model/ime";
import { useInitialFocus } from "../../picker/initialFocus";
import { useKeysOffPanes } from "../../window/keysOffPanes";
import { useFloatHost } from "./floatHost";
import { leavesBy } from "./leavesBy";

export function PanelLayer({
  anchor,
  inPlace = false,
  onPressOutside,
  children,
}: {
  /** The control it hangs from; none, under the title bar. */
  readonly anchor?: LayoutRect | undefined;
  /** Drawn where it is mounted rather than in the window's float layer. */
  readonly inPlace?: boolean;
  readonly onPressOutside: () => void;
  readonly children: ReactNode;
}) {
  const host = useFloatHost();
  useKeysOffPanes(anchor === undefined);
  const layer = (
    <div
      className={`picker-layer mac${anchor === undefined ? "" : " is-popover"}`}
      role="presentation"
      // Where the anchor is, for the stylesheet to lay the float by
      // (`.picker.is-popover` in `macos.css`): its middle and its foot.
      style={
        anchor === undefined
          ? undefined
          : ({
              "--anchor-x": `${String(anchor.x + anchor.width / 2)}px`,
              "--anchor-bottom": `${String(anchor.y + anchor.height)}px`,
            } as CSSProperties)
      }
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onPressOutside();
      }}
    >
      {children}
    </div>
  );
  return inPlace ? layer : createPortal(layer, host);
}

/**
 * What a sheet on the layer is, a picker's list or a panel: a float with the
 * large corner, at the window's height, or a popover's from a control.
 */
export function panelSheet(anchor: LayoutRect | undefined, own: string) {
  return {
    className: `mac-float picker ${own}${anchor === undefined ? "" : " is-popover"}`,
    "data-shape": "panel",
    "data-height": anchor === undefined ? "modal" : undefined,
  };
}

export interface PanelProps {
  /** What it is called: its heading's id, or the words where it has none. */
  readonly name: { readonly labelledBy: string } | { readonly label: string };
  readonly describedBy?: string;
  /** The panel's own name in the stylesheet: its size and its bands. */
  readonly className: string;
  readonly anchor?: LayoutRect | undefined;
  /** Its own keys. Escape is the panel's. */
  readonly onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  /** Whether a press outside closes it too; not where what it shows goes on. */
  readonly pressCloses?: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/**
 * A panel. It takes the keys as it opens (nothing in it need be
 * focusable), and Escape or a press outside closes it.
 */
export function Panel({
  name,
  describedBy,
  className,
  anchor,
  onKeyDown,
  pressCloses = true,
  onClose,
  children,
}: PanelProps) {
  const panel = useInitialFocus<HTMLElement>();
  return (
    <PanelLayer
      anchor={anchor}
      onPressOutside={() => {
        if (pressCloses) onClose();
      }}
    >
      <section
        ref={panel}
        {...panelSheet(anchor, className)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={"labelledBy" in name ? name.labelledBy : undefined}
        aria-label={"label" in name ? name.label : undefined}
        aria-describedby={describedBy}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (isImeComposing(event.nativeEvent)) return;
          if (leavesBy(event)) {
            onClose();
            return;
          }
          if (keepsTabWithin(event)) return;
          onKeyDown?.(event);
        }}
      >
        {children}
      </section>
    </PanelLayer>
  );
}
