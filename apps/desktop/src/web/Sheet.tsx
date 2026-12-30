/**
 * A sheet of the phone, from the bottom edge over the page: a menu, a question,
 * the pane's status items.
 */

import { keysBack } from "../shell/window/focusAt";
import { useBackdropPress } from "../shell/components/shell/backdropPress";
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { overKeys } from "../shell/components/shell/overKeys";

export function Sheet({
  role = "dialog",
  label,
  className,
  onKeyDown,
  onClose,
  children,
}: {
  readonly role?: "dialog" | "menu";
  readonly label?: string;
  readonly className: string;
  /** Escape is the sheet's. */
  readonly onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const back = keysBack();
    (
      sheet.current?.querySelector<HTMLElement>("button:not(:disabled)") ??
      sheet.current
    )?.focus();
    return back;
  }, []);
  return (
    <div className="web-sheet-backdrop" {...useBackdropPress(onClose)}>
      <div
        ref={sheet}
        className={`web-sheet ${className}`}
        role={role}
        aria-modal={role === "dialog" ? true : undefined}
        aria-label={label}
        tabIndex={-1}
        onKeyDown={(event) => {
          overKeys(event, onClose, onKeyDown);
        }}
      >
        {children}
      </div>
    </div>
  );
}
