/**
 * What stands over the window without asking a question: the layer a picker and
 * a wizard's wait hang in (`PanelLayer`), and a panel on it (`Panel`) that is
 * read or acted on and closed.
 *
 * The layer is clear: a scrim is a dialog's alone. Hung from a control
 * (`anchor`: the title bar's bell), it leaves the panes their mark: the float
 * belongs to the control, not to the window.
 */

import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import type { LayoutRect } from "../../../model/geometry";
import { useInitialFocus } from "../../picker/initialFocus";
import { useKeysOffPanes } from "../../window/keysOffPanes";
import { useFloatHost } from "./floatHost";
import { overKeys } from "./overKeys";

const popover = (anchor: LayoutRect | undefined): string =>
  anchor === undefined ? "" : " is-popover";

export function PanelLayer({
  anchor,
  inPlace = false,
  onPressOutside,
  children,
}: {
  /** None: it hangs under the title bar. */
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
      className={`picker-layer mac${popover(anchor)}`}
      role="presentation"
      // For the stylesheet to lay the float by (`.picker.is-popover` in
      // `macos.css`).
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

export function panelSheet(anchor: LayoutRect | undefined, own: string) {
  return {
    className: `mac-float picker ${own}${popover(anchor)}`,
    "data-shape": "panel",
    "data-height": anchor === undefined ? "modal" : undefined,
  };
}

export interface PanelProps {
  /** What it is called: its heading's id, or the words where it has none. */
  readonly name: { readonly labelledBy: string } | { readonly label: string };
  readonly describedBy?: string;
  readonly className: string;
  readonly anchor?: LayoutRect | undefined;
  /** Its own keys. Escape is the panel's. */
  readonly onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  /** Whether a press outside closes it too; not where what it shows goes on. */
  readonly pressCloses?: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/** It takes the keys as it opens: nothing in it need be focusable. */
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
          overKeys(event, onClose, onKeyDown);
        }}
      >
        {children}
      </section>
    </PanelLayer>
  );
}
