/** A button of an extension's page: a toolbar's, a form's, a composer's or a thread's. */

import type { ButtonHTMLAttributes, PointerEvent } from "react";
import { displayKeys } from "../../../model/keyNotation";
import type { PressButton } from "./formModel";

/** The page keeps the keys where they are; the press is the model's. */
export const KEEPS_KEYS = {
  onPointerDown: (event: PointerEvent) => {
    event.preventDefault();
  },
};

/** The face is the action's name; its key, and why it cannot be pressed now, are the tooltip's. */
export function PageButton({
  action: { label, key, disabled },
  ...button
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  /** `disabled`: why it cannot be pressed now. */
  readonly action: Pick<PressButton, "label" | "key" | "disabled">;
}) {
  return (
    <button
      type="button"
      className="mac-button"
      aria-disabled={disabled === undefined ? undefined : true}
      title={
        disabled ??
        (key === undefined ? undefined : `${label}（${displayKeys(key)}）`)
      }
      {...KEEPS_KEYS}
      {...button}
    >
      {button.children ?? label}
    </button>
  );
}
