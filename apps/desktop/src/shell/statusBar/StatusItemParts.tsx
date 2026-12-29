/**
 * What a status item is, wherever it is drawn: its glyph, words and count,
 * its set of choices, and what kind of control it is to a screen reader. The
 * window's bar (`StatusBar.tsx`) and the phone's sheet (`web/StatusSheet.tsx`)
 * lay it out, each in its own classes, and say where its card opens.
 */

import type { ReactNode } from "react";
import { Count } from "../motion";
import type { StatusItem } from "./registry";

/** The classes an item is drawn in, by where it is: `status-bar`, `web-status`. */
type Place = "status-bar" | "web-status";

interface PartProps {
  readonly item: StatusItem;
  readonly place: Place;
}

export function StatusGlyph({ item, place }: PartProps): ReactNode {
  return item.icon === undefined ? null : (
    <span
      className={`status-item-icon ${place}-icon`}
      data-tone={item.tone}
      aria-hidden="true"
    >
      {item.icon}
    </span>
  );
}

export function StatusWords({ item, place }: PartProps): ReactNode {
  return (
    <>
      <StatusGlyph item={item} place={place} />
      {item.text === undefined ? null : <span>{item.text}</span>}
      {item.count === undefined ? null : (
        <Count className={`${place}-count`} text={String(item.count)} />
      )}
    </>
  );
}

/** Whether a press on the item does anything: else it is only read. */
export function isPressable(item: StatusItem): boolean {
  return (
    item.press !== undefined || item.on !== undefined || item.card !== undefined
  );
}

/** What kind of control a pressable item is, and whether its card (`open`) is. */
export function controlOf(
  item: StatusItem,
  open: boolean,
): {
  readonly role?: "switch";
  readonly "aria-checked"?: boolean;
  readonly "aria-expanded"?: boolean;
} {
  return {
    ...(item.on === undefined
      ? {}
      : { role: "switch" as const, "aria-checked": item.on }),
    ...(item.card === undefined ? {} : { "aria-expanded": open }),
  };
}
