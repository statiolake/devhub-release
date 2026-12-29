/**
 * The button that is one glyph, or as little as one: its name for a screen
 * reader and its tooltip (`named.ts`), a switch where it says whether it is
 * on, a fold where it says whether it is open. Whatever else a button may say
 * or hear (`disabled`, `data-*`, a ref, a pointer on it) it is given as a
 * button is.
 */

import type { ComponentProps, MouseEvent } from "react";
import { named } from "./named";

export interface IconButtonProps
  extends Omit<
    ComponentProps<"button">,
    | "type"
    | "title"
    | "aria-label"
    | "aria-pressed"
    | "aria-expanded"
    | "onClick"
  > {
  readonly label: string;
  /**
   * The tooltip, where it says less or more than the name; null: none of its
   * own, since what it stands in says it.
   */
  readonly tip?: string | null | undefined;
  /** The size of a row or a header; else a bar's. */
  readonly small?: boolean;
  /** A switch: whether it is on. */
  readonly pressed?: boolean;
  /** A fold: whether it is open. */
  readonly expanded?: boolean;
  /** It stands on something that is pressed itself: its press is not that one's too. */
  readonly onPressable?: boolean;
  /** Absent only of one that is off. */
  readonly onPress:
    | ((event: MouseEvent<HTMLButtonElement>) => void)
    | undefined;
}

export function IconButton({
  label,
  tip,
  small = false,
  className,
  pressed,
  expanded,
  onPressable = false,
  onPress,
  ...rest
}: IconButtonProps) {
  return (
    <button
      type="button"
      className={
        className === undefined
          ? "mac-icon-button"
          : `mac-icon-button ${className}`
      }
      data-size={small ? "small" : undefined}
      {...(tip === null ? { "aria-label": label } : named(label, tip))}
      aria-pressed={pressed}
      aria-expanded={expanded}
      {...rest}
      onClick={(event) => {
        if (onPressable) event.stopPropagation();
        onPress?.(event);
      }}
    />
  );
}
