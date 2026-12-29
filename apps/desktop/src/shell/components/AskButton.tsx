/**
 * A button whose press asks something of the app that takes a moment: Busy
 * from the press until it is answered (`docs/design-language.md`, "A control
 * that was pressed"), and not asked again meanwhile. It is not disabled then,
 * which would drop the keyboard from it. What fails is `failed`'s to say.
 */

import { useRef, useState, type ComponentProps, type MouseEvent } from "react";
import { BusyGlyph } from "./BusyGlyph";
import { busyMarks } from "./busyMarks";
import { IconButton, type IconButtonProps } from "./IconButton";

export function AskButton({
  ask,
  failed,
  busy: underWay = false,
  icon,
  children,
  className,
  ...rest
}: Omit<ComponentProps<"button">, "onClick" | "type" | "aria-busy" | "ref"> & {
  readonly ask: () => Promise<unknown>;
  /** Absent: its caller says it, and `ask` does not fail. */
  readonly failed?: (error: unknown) => void;
  /** What it asks for is under way, whoever asked (another press, main). */
  readonly busy?: boolean;
} & (
    | { readonly icon?: undefined }
    | {
        /** Its face is a glyph alone, called so (`IconButton`). */
        readonly icon: Pick<IconButtonProps, "label" | "tip" | "small">;
        readonly title?: never;
        readonly "aria-label"?: never;
      }
  )) {
  const [busy, setBusy] = useState(false);
  const asking = useRef(false);
  const press = (event: MouseEvent<HTMLButtonElement>) => {
    // The press is the button's, whatever row it is in.
    event.preventDefault();
    event.stopPropagation();
    if (asking.current || underWay) return;
    asking.current = true;
    setBusy(true);
    void ask()
      .catch(failed)
      .finally(() => {
        asking.current = false;
        setBusy(false);
      });
  };
  const marks = busyMarks(busy || underWay);
  const face = <BusyGlyph>{children}</BusyGlyph>;
  return icon === undefined ? (
    <button
      type="button"
      className={
        className === undefined ? "mac-button" : `mac-button ${className}`
      }
      {...rest}
      {...marks}
      onClick={press}
    >
      {face}
    </button>
  ) : (
    <IconButton
      {...icon}
      className={className}
      {...rest}
      {...marks}
      onPress={press}
    >
      {face}
    </IconButton>
  );
}
